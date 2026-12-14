/*
 * A fake Spotify player for the preview, mainly for Listen together.
 * Only on with ?who=<name> or ?player=1:
 *   ?who=Alice      one person per tab (each gets its own localStorage)
 *   ?lobby=local    use the lobby server from `wrangler dev` (ws://127.0.0.1:8787)
 *   ?ads=60         an ad (5 s) at the next song change once 60 s have played
 *   ?blocked=3      song 3 can't be played here
 * PlayerAPI has the real method names, so Moggtify can steer it the way it
 * steers Spotify. The left sidebar becomes two clickable playlists; right-click
 * a playlist or song for Spotify's "Add to queue" and items extensions
 * registered with Spicetify.ContextMenu.
 */
(function () {
  const q = new URLSearchParams(location.search);
  const who = q.get("who");
  if (!who && !q.get("player")) return;

  // Each person gets their own storage in the same browser.
  if (who) {
    const pre = "who:" + who + ":";
    const P = Storage.prototype, get = P.getItem, set = P.setItem, rem = P.removeItem;
    P.getItem = function (k) { return get.call(this, pre + k); };
    P.setItem = function (k, v) { return set.call(this, pre + k, v); };
    P.removeItem = function (k) { return rem.call(this, pre + k); };
    document.title = who + " · Moggtify preview";
  }
  if (q.get("lobby") === "local") localStorage.setItem("moggtify:together-server", "ws://127.0.0.1:8787");
  // Tests can cut the lobby connection the way a network drop would: __sockets.at(-1).close(3000)
  const NativeWS = window.WebSocket;
  window.__sockets = [];
  window.WebSocket = class extends NativeWS { constructor(...a) { super(...a); window.__sockets.push(this); } };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const id22 = (n) => ("mock" + String(n).padStart(2, "0")).padEnd(22, "x");
  const SONGS = [
    ["Midnight Drive", "The Moggers", 38000], ["Neon Rain", "The Moggers", 31000], ["After Hours", "Lumen", 44000],
    ["Paper Planes", "Sora Vale", 27000], ["Golden Hour", "Kite Club", 35000], ["Static Hearts", "Lumen", 29000],
    ["Lowlight", "Juno Park", 41000], ["Satellite", "Kite Club", 33000], ["Tidal", "Sora Vale", 36000],
    ["Overdrive", "The Moggers", 30000], ["Echo Park", "Juno Park", 39000], ["Afterglow", "Lumen", 34000],
  ].map(([name, artist, ms], i) => ({
    type: "track", uri: "spotify:track:" + id22(i + 1), uid: "row" + (i + 1), name,
    artists: [{ name: artist }], album: { name: "Mock", images: [] }, duration: { milliseconds: ms }, isPlayable: true,
  }));
  const BY_URI = Object.fromEntries(SONGS.map((s) => [s.uri, s]));
  const blocked = q.get("blocked") ? "spotify:track:" + id22(Number(q.get("blocked"))) : "";
  const PLAYLISTS = {
    ["spotify:playlist:" + id22(90)]: { name: "Moggers Mix", items: SONGS.slice(0, 8) },
    ["spotify:playlist:" + id22(91)]: { name: "Late Night", items: SONGS.slice(6) },
  };
  const AD = { type: "ad", uri: "spotify:ad:" + id22(99), name: "Advertisement", artists: [{ name: "Spotify" }], duration: { milliseconds: 5000 }, metadata: { is_advertisement: "true" } };

  const S = window.Spicetify;
  const listeners = {};
  const fire = (n) => (listeners[n] || []).slice().forEach((f) => { try { f({ data: S.Player.data }); } catch (e) { console.error(e); } });

  class PlayerAPI {
    constructor() {
      this._s = { list: [], idx: -1, queue: [], item: null, paused: true, pos: 0, at: Date.now(), loading: 0, ad: null, then: null, played: 0 };
      this.calls = [];
      setInterval(() => this._tick(), 100);
    }
    _now() { const s = this._s; return s.paused ? s.pos : s.pos + (Date.now() - s.at); }
    _item() { return this._s.ad || this._s.item; }
    getState() {
      const s = this._s, item = this._item();
      return { item, isPaused: s.paused, isBuffering: !!s.loading, positionAsOfTimestamp: Math.round(this._now()), timestamp: Date.now(), duration: item ? item.duration.milliseconds : 0, shuffle: false };
    }
    _publish(song) {
      const it = this._item(), s = this._s;
      S.Player.data = {
        isPaused: s.paused, positionAsOfTimestamp: Math.round(this._now()), timestamp: Date.now(),
        item: it ? { uri: it.uri, type: it.type, metadata: { title: it.name, artist_name: it.artists[0].name, image_url: window.__mockCover }, duration: it.duration } : null,
      };
      if (song) fire("songchange");
      fire("onplaypause");
    }
    // Starting a song takes a moment, like the real thing. An ad may come first.
    _load(track, pos, paused) {
      const s = this._s;
      clearTimeout(s.loading);
      if (this._adDue()) { s.then = { track, pos: 0, paused }; this._startAd(); return; }
      s.loading = setTimeout(() => {
        s.loading = 0;
        s.item = track; s.pos = Math.max(0, Math.min(pos || 0, track.duration.milliseconds)); s.at = Date.now(); s.paused = !!paused;
        this._publish(true);
      }, 150 + Math.random() * 250);
    }
    _adDue() { const every = Number(q.get("ads")) * 1000; return every > 0 && this._s.played >= every; }
    _startAd() {
      const s = this._s;
      s.played = 0; s.ad = AD; s.pos = 0; s.at = Date.now(); s.paused = false;
      this._publish(true);
    }
    _tick() {
      const s = this._s;
      if (s.paused || s.loading) return;
      if (!s.ad && s.item) s.played += 100;
      const it = this._item();
      if (!it || this._now() < it.duration.milliseconds) return;
      if (s.ad) { // the ad is over: on with what was next
        s.ad = null;
        const t = s.then; s.then = null;
        if (t) { s.item = t.track; s.pos = 0; s.at = Date.now(); s.paused = !!t.paused; this._publish(true); }
        else this._advance();
        return;
      }
      this._advance();
    }
    // At the end of a song: your queue, then the list, then "autoplay".
    _advance() {
      const s = this._s;
      let next = s.queue.shift();
      if (!next && s.idx >= 0 && s.idx + 1 < s.list.length) next = s.list[++s.idx];
      if (!next) { s.list = []; s.idx = -1; next = SONGS[Math.floor(Math.random() * SONGS.length)]; console.log("[mock] autoplay", next.name); }
      this._load(next, 0, false);
    }
    async play(ctx, origins, opts = {}) {
      this.calls.push(["play", ctx && ctx.uri, opts]);
      if (!origins || typeof origins !== "object") throw new TypeError("origins must be an object");
      if (opts.seekTo !== undefined && !Number.isInteger(opts.seekTo)) throw new RangeError("seekTo must be a whole number (BigInt)");
      const uri = ctx && ctx.uri;
      let list = [], idx = 0;
      if (BY_URI[uri]) list = [BY_URI[uri]];
      else if (PLAYLISTS[uri]) {
        list = PLAYLISTS[uri].items;
        const sk = opts.skipTo || {};
        idx = Math.max(0, list.findIndex((t) => (sk.uid ? t.uid === sk.uid : t.uri === sk.uri)));
      } else throw new Error("mock: can't play " + uri);
      if (list[idx].uri === blocked) throw new Error("mock: this song isn't available");
      this._s.list = list; this._s.idx = idx;
      this._load(list[idx], opts.seekTo || 0, !!opts.paused);
    }
    async pause() { const s = this._s; this.calls.push(["pause"]); if (s.paused) return; s.pos = this._now(); s.at = Date.now(); s.paused = true; this._publish(false); }
    async resume() { const s = this._s; this.calls.push(["resume"]); if (!s.paused || !this._item()) return; s.at = Date.now(); s.paused = false; this._publish(false); }
    async seekTo(ms) {
      this.calls.push(["seekTo", ms]);
      if (!Number.isInteger(ms)) throw new RangeError("seekTo must be a whole number (BigInt)");
      const s = this._s, it = this._item();
      if (!it || s.ad) return;
      s.pos = Math.max(0, Math.min(ms, it.duration.milliseconds)); s.at = Date.now();
      this._publish(false);
    }
    async seekBy(d) { return this.seekTo(Math.round(this._now() + d)); }
    async skipToNext() { this.calls.push(["skipToNext"]); this._advance(); }
    async skipToPrevious() {
      this.calls.push(["skipToPrevious"]);
      const s = this._s;
      if (this._now() > 3000 || s.idx <= 0) return this.seekTo(0);
      this._load(s.list[--s.idx], 0, false);
    }
    async skipTo(item) { this.calls.push(["skipTo", item && item.uri]); if (item && BY_URI[item.uri]) this._load(BY_URI[item.uri], 0, false); }
    async addToQueue(items) {
      this.calls.push(["addToQueue", items.length]);
      for (const i of items) if (BY_URI[i.uri]) this._s.queue.push(BY_URI[i.uri]);
    }
  }
  const api = new PlayerAPI();

  Object.assign(S.Platform, {
    PlayerAPI: api,
    UserAPI: { async getUser() { await sleep(30); return { displayName: who || "You", username: (who || "you").toLowerCase(), images: [] }; } },
    PlaylistAPI: {
      async getContents(uri, { offset = 0, limit = 100 } = {}) {
        await sleep(40);
        const pl = PLAYLISTS[uri];
        if (!pl) throw new Error("no such playlist");
        return { items: pl.items.slice(offset, offset + limit).map((t) => JSON.parse(JSON.stringify(t))), totalLength: pl.items.length, offset, limit };
      },
      async getMetadata(uri) { return { name: (PLAYLISTS[uri] || {}).name || "" }; },
    },
    LibraryAPI: { async getTracks({ offset = 0, limit = 50 } = {}) { const items = SONGS.slice(2, 10); return { items: items.slice(offset, offset + limit), totalLength: items.length }; } },
  });
  const gqlTrack = (t) => ({ __typename: "Track", uri: t.uri, name: t.name, duration: { totalMilliseconds: t.duration.milliseconds }, artists: { items: t.artists.map((a) => ({ profile: { name: a.name } })) }, albumOfTrack: { coverArt: { sources: [] } } });
  S.GraphQL = {
    Definitions: { decorateContextTracks: { name: "decorateContextTracks" }, getTrack: { name: "getTrack" } },
    async Request(def, vars) {
      await sleep(50);
      if (def.name === "decorateContextTracks") return { data: { tracks: vars.uris.map((u) => (BY_URI[u] ? gqlTrack(BY_URI[u]) : { __typename: "NotFound" })) } };
      if (def.name === "getTrack") return { data: { trackUnion: BY_URI[vars.uri] ? gqlTrack(BY_URI[vars.uri]) : { __typename: "NotFound" } } };
      throw new Error("mock: no " + def.name);
    },
  };
  S.CosmosAsync = { async get() { throw new Error("429 Too Many Requests"); } }; // the Web API is often rate limited
  // Spicetify.ContextMenu: items extensions add to the right-click menu.
  const menuItems = new Set();
  S.ContextMenu = {
    Item: class {
      constructor(name, onClick, shouldAdd = () => true, icon) { Object.assign(this, { name, onClick, shouldAdd, icon }); }
      register() { menuItems.add(this); }
      deregister() { menuItems.delete(this); }
    },
  };
  Object.assign(S.Player, {
    origin: api,
    addEventListener(n, f) { (listeners[n] = listeners[n] || []).push(f); },
    removeEventListener(n, f) { listeners[n] = (listeners[n] || []).filter((x) => x !== f); },
    togglePlay() { return api.getState().isPaused ? api.resume() : api.pause(); },
    play() { return api.resume(); }, pause() { return api.pause(); },
    next() { return api.skipToNext(); }, back() { return api.skipToPrevious(); },
    seek(p) { const d = api.getState().duration; return api.seekTo(Math.round(p <= 1 ? p * d : p)); },
    getProgress: () => api.getState().positionAsOfTimestamp,
    getDuration: () => api.getState().duration,
    isPlaying: () => !api.getState().isPaused,
    playUri(uri, ctx = {}, opts = {}) { return api.play({ uri }, ctx, opts); },
  });
  api._publish(false);
  window.__mockPlayer = api;

  // The left sidebar: two playlists to click, like Spotify's own lists.
  const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const css = document.createElement("style");
  css.textContent = `
.mock-lib{display:flex;flex-direction:column;gap:2px;overflow:auto;max-height:100%}
.mock-pl{display:flex;align-items:center;gap:8px;margin:14px 0 4px}
.mock-pl b{flex:1}
.mock-pl button,.mock-song button{border:0;border-radius:99px;background:#2a2a2a;color:#fff;font:600 12px/1 inherit;padding:6px 10px;cursor:pointer}
.mock-pl button.go{background:#1ed760;color:#000}
.mock-song{display:grid;grid-template-columns:18px 1fr auto;gap:8px;align-items:center;padding:6px 8px;border-radius:6px;cursor:pointer}
.mock-song:hover{background:#2a2a2a}
.mock-song.on b{color:#1ed760}
.mock-song span{color:#a7a7a7;font-size:12px}
.mock-song button{opacity:0}.mock-song:hover button{opacity:1}
.mock-menu{position:fixed;z-index:20;display:flex;flex-direction:column;min-width:180px;padding:4px;border-radius:6px;background:#282828;box-shadow:0 16px 24px rgba(0,0,0,.5)}
.mock-menu button{all:unset;padding:10px 12px;border-radius:3px;color:#eee;font:500 14px/1 system-ui;cursor:pointer}
.mock-menu button:hover{background:#3e3e3e}
.mock-who{position:fixed;left:8px;bottom:84px;z-index:5;padding:4px 10px;border-radius:99px;background:#7c5cff;color:#fff;font:700 12px/1.6 system-ui}`;
  document.head.append(css);
  function sidebar() {
    const lib = document.querySelector(".main-yourLibraryX-entryPoints");
    if (!lib) return;
    lib.textContent = "";
    lib.classList.add("mock-lib");
    const h = document.createElement("b"); h.textContent = "Your Library"; lib.append(h);
    for (const [uri, pl] of Object.entries(PLAYLISTS)) {
      const head = document.createElement("div");
      head.className = "mock-pl";
      head.innerHTML = "<b></b><button class=go title='Play'>▶</button><button title='Add to queue'>+ queue</button>";
      head.querySelector("b").textContent = pl.name;
      head.querySelector(".go").onclick = () => api.play({ uri }, { featureIdentifier: "playlist" }, {});
      // Spotify's "Add to queue" on a playlist: reads it, then queues every song.
      const queueList = async () => {
        const r = await S.Platform.PlaylistAPI.getContents(uri, { limit: 100 });
        api.addToQueue(r.items.map((i) => ({ uri: i.uri, uid: null })));
      };
      head.querySelector("button:last-child").onclick = queueList;
      head.oncontextmenu = (e) => openMenu(e, [uri], [], "", queueList);
      lib.append(head);
      pl.items.forEach((t, index) => {
        const row = document.createElement("div");
        row.className = "mock-song";
        row.dataset.uri = t.uri;
        row.innerHTML = "<span></span><div><b></b><br><span></span></div><button title='Add to queue'>+</button>";
        row.firstChild.textContent = String(index + 1);
        row.querySelector("b").textContent = t.name;
        row.querySelector(":scope > div > span").textContent = t.artists[0].name + " · " + fmt(t.duration.milliseconds);
        row.oncontextmenu = (e) => openMenu(e, [t.uri], [t.uid], uri, () => api.addToQueue([{ uri: t.uri, uid: null }]));
        row.onclick = (e) => {
          if (e.target.closest("button")) { api.addToQueue([{ uri: t.uri }]); return; }
          api.play({ uri }, { featureIdentifier: "playlist" }, { skipTo: { uid: t.uid, uri: t.uri, index } });
        };
        lib.append(row);
      });
    }
  }
  // A right-click menu like Spotify's: its own "Add to queue", then what
  // extensions registered (shown when their shouldAdd says so).
  function openMenu(e, uris, uids, contextUri, addToQueue) {
    e.preventDefault();
    document.querySelectorAll(".mock-menu").forEach((m) => m.remove());
    const menu = document.createElement("div");
    menu.className = "mock-menu";
    menu.setAttribute("role", "menu");
    const item = (label, run) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.textContent = label;
      b.onclick = () => { menu.remove(); run(); };
      menu.append(b);
    };
    item("Add to queue", addToQueue);
    for (const it of menuItems) { try { if (it.shouldAdd(uris, uids, contextUri)) item(it.name, () => it.onClick(uris, uids, contextUri)); } catch (err) { console.error(err); } }
    menu.style.left = e.clientX + "px";
    menu.style.top = e.clientY + "px";
    document.body.append(menu);
    setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }), 0);
  }

  // The now playing bar, driven by the fake player.
  function bar() {
    const st = api.getState(), it = st.item;
    const $ = (s) => document.querySelector(s);
    const title = $('[data-testid="context-item-info-title"]'), artist = $('[data-testid="context-item-info-artist"]');
    if (title) title.textContent = it ? it.name : "Nothing playing";
    if (artist) artist.textContent = it ? it.artists[0].name : "";
    const pos = $('[data-testid="playback-position"]'), dur = $('[data-testid="playback-duration"]'), prog = $(".prog i");
    if (pos) pos.textContent = fmt(st.positionAsOfTimestamp);
    if (dur) dur.textContent = fmt(st.duration);
    if (prog) prog.style.width = st.duration ? (100 * st.positionAsOfTimestamp / st.duration).toFixed(1) + "%" : "0%";
    const pp = $('[data-testid="control-button-playpause"]');
    if (pp) { pp.setAttribute("aria-label", st.isPaused ? "Play" : "Pause"); pp.textContent = st.isPaused ? "▶" : "❚❚"; }
    document.querySelectorAll(".mock-song").forEach((r) => r.classList.toggle("on", !!it && r.dataset.uri === it.uri));
  }
  function wire() {
    const $ = (s) => document.querySelector(s);
    const on = (s, f) => { const n = $(s); if (n) n.addEventListener("click", f); };
    on('[data-testid="control-button-playpause"]', () => (api.getState().isPaused ? api.resume() : api.pause()));
    on('[data-testid="control-button-skip-forward"]', () => api.skipToNext());
    on('[data-testid="control-button-skip-back"]', () => api.skipToPrevious());
    const prog = $(".prog");
    if (prog) {
      prog.style.cursor = "pointer";
      prog.addEventListener("click", (e) => { const r = prog.getBoundingClientRect(), d = api.getState().duration; if (d) api.seekTo(Math.round((e.clientX - r.left) / r.width * d)); });
    }
    if (who) { const tag = document.createElement("div"); tag.className = "mock-who"; tag.textContent = who; document.body.append(tag); }
    sidebar();
    setInterval(bar, 250);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire); else wire();
})();
