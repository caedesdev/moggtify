/*
 * A fake Spotify player for the preview, mainly for Listen together.
 * Only on with ?who=<name> or ?player=1:
 *   ?who=Alice      one person per tab (each gets its own localStorage)
 *   ?lobby=local    use the lobby server from `wrangler dev` (ws://127.0.0.1:8787)
 *   ?ads=60         an ad (5 s) at the next song change once 60 s have played
 *   ?blocked=3      song 3 can't be played here
 *   ?radio=off      no song radio, so similar songs come from the artists
 *   ?helper=off     Moggtify's helper isn't running: Local Files can't be read
 *   ?convert=8      Spotify can't play MP4 and M4A files, and the helper takes
 *                   8 seconds to turn one into something else
 *   ?device=Laptop  Spotify plays on another computer
 *   ?jam=Max        you're in a Spotify Jam with Max
 *   ?normalize=off  "Volume normalization" is off in Spotify's settings
 *   ?speed=off      this Spotify can't play songs slower or faster
 * PlayerAPI has the real method names, so Moggtify can steer it the way it
 * steers Spotify, and passes its news on like the real one: everyone, the bar
 * included, only knows what an "update" said. The left sidebar becomes two
 * clickable playlists and Local Files; right-click a list or song for Spotify's
 * "Add to queue" and items extensions registered with Spicetify.ContextMenu.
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
    // Only the radio and the artists' pages know these.
    ["Night Bus", "Nova Lane", 32000], ["Glass City", "Nova Lane", 28000], ["Low Battery", "Ferro", 37000],
    ["Slow Motion", "Ferro", 33000], ["Rooftops", "Mina Sol", 30000], ["Parallel", "Mina Sol", 35000],
    ["Dial Tone", "Nova Lane", 29000], ["Blue Hour", "Ferro", 31000], ["Ghost Notes", "Mina Sol", 36000],
    ["Runaway Lights", "Nova Lane", 34000], ["Undertow", "Ferro", 38000], ["Last Train", "Mina Sol", 27000],
    // And these are only in "Quiz Night", which isn't in the sidebar.
    ["Everything I Never Told You About the Summer We Spent Driving Nowhere (feat. Nova Lane) - Extended Version", "The Moggers, Nova Lane, Mina Sol, Juno Park, Sora Vale", 41000],
    ["17", "Kite Club", 39000], ["Donaudampfschifffahrtsgesellschaftskapitänsmütze", "Kapelle Blau", 40000],
  ].map(([name, artist, ms], i) => ({
    type: "track", uri: "spotify:track:" + id22(i + 1), uid: "row" + (i + 1), name,
    artists: [{ name: artist }], album: { name: "Mock", images: [] }, duration: { milliseconds: ms }, isPlayable: true,
  }));
  const KNOWN = SONGS.slice(0, 12); // what your playlists have
  const ARTISTS = Array.from(new Set(SONGS.map((s) => s.artists[0].name)));
  const artistUri = (name) => "spotify:artist:" + id22(60 + ARTISTS.indexOf(name));

  // Local Files: sounds made up here. The stand-in for Moggtify's helper reads them.
  const enc = (v) => encodeURIComponent(v).replace(/%20/g, "+");
  const LOCAL = [["Kitchen Session", "Demo Tapes", "Alice", 21, 330], ["1766000000000_My_first_beat", "", "", 14, 220], ["Voice Memo", "", "", 9, 440], ["Broken File", "", "", 12, 0]]
    .map(([name, album, artist, sec, hz], i) => ({
      type: "track", uri: "spotify:local:" + [artist, album, name, sec].map((v) => enc(String(v))).join(":"), uid: "loc" + (i + 1), name,
      artists: [{ name: artist }], album: { name: album, images: [] }, duration: { milliseconds: sec * 1000 }, isLocal: true, isPlayable: true, hz, sec: sec + 0.4,
    }));
  function wav(hz, sec) {
    const rate = 44100, n = Math.round(rate * sec), b = new DataView(new ArrayBuffer(44 + n * 4));
    const text = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    text(0, "RIFF"); b.setUint32(4, 36 + n * 4, true); text(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 2, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 4, true); b.setUint16(32, 4, true); b.setUint16(34, 16, true); text(36, "data"); b.setUint32(40, n * 4, true);
    for (let i = 0; i < n; i++) { const v = Math.sin(2 * Math.PI * hz * i / rate) * 6000 * (i % rate < rate / 2 ? 1 : 0.3); b.setInt16(44 + i * 4, v, true); b.setInt16(46 + i * 4, v, true); }
    return new Blob([b.buffer], { type: "audio/wav" });
  }
  const sounds = new Map();
  const sound = (uri) => { const t = LOCAL.find((x) => x.uri === uri); if (!t || !t.hz) return null; if (!sounds.has(uri)) sounds.set(uri, wav(t.hz, t.sec)); return sounds.get(uri); };
  const helperOn = () => { if (q.get("helper") === "off") throw new Error("mock: no helper"); };
  window.__mockHelper = {
    async files(list) { await sleep(40); helperOn(); return list.map((f) => { const b = sound(f.uri); return b ? { size: b.size, type: b.type } : { error: "the file isn't there any more" }; }); },
    async read(f) { await sleep(120); helperOn(); const b = sound(f.uri); if (!b) throw new Error("not found"); return b; },
    async canConvert() { return q.get("helper") !== "off" && Number(q.get("convert")) > 0; },
    convert: (file, { progress, signal }) => new Promise((done, no) => {
      const from = Date.now(), timer = setInterval(() => {
        const p = (Date.now() - from) / (Number(q.get("convert")) * 1000);
        if (p < 1 && !signal.aborted) { progress(p); return; }
        clearInterval(timer);
        if (signal.aborted) no(new Error("mock: stopped")); else done({ blob: file, note: "" });
      }, 250);
    }),
  };
  if (q.get("convert")) {
    const can = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) { return /mp4a|avc1|hvc1/.test(type) ? "" : can.call(this, type); };
  }

  const BY_URI = Object.fromEntries([...SONGS, ...LOCAL].map((s) => [s.uri, s]));
  const blocked = q.get("blocked") ? "spotify:track:" + id22(Number(q.get("blocked"))) : "";
  const PLAYLISTS = {
    ["spotify:playlist:" + id22(90)]: { name: "Moggers Mix", items: KNOWN.slice(0, 8) },
    ["spotify:playlist:" + id22(91)]: { name: "Late Night", items: KNOWN.slice(6) },
  };
  const QUIZ_NIGHT = "spotify:playlist:" + id22(92);
  const LOCAL_FILES = "spotify:collection:local-files";
  const RADIO = "spotify:playlist:" + id22(95); // what "Go to song radio" would open
  const AD = { type: "ad", uri: "spotify:ad:" + id22(99), name: "Advertisement", artists: [{ name: "Spotify" }], duration: { milliseconds: 5000 }, metadata: { is_advertisement: "true" } };

  const S = window.Spicetify;
  const listeners = {};
  const fire = (n) => (listeners[n] || []).slice().forEach((f) => { try { f({ data: S.Player.data }); } catch (e) { console.error(e); } });

  class Events {
    constructor() { this._all = {}; }
    addListener(n, f) { (this._all[n] = this._all[n] || []).push(f); return () => this.removeListener(n, f); }
    removeListener(n, f) { this._all[n] = (this._all[n] || []).filter((x) => x !== f); }
    async emit(n, data) { await null; for (const f of (this._all[n] || []).slice()) f({ data }); }
  }

  const progress = (st) => (st ? st.positionAsOfTimestamp + (st.isPaused || st.isBuffering ? 0 : (Date.now() - st.timestamp) * (st.speed || 1)) : 0);
  // Slowed & Sped up: a song can carry a note with its speed. The state only ever says 1.
  const speedOf = (it) => (q.get("speed") !== "off" && it && it.metadata && Number(it.metadata["item.speed"])) || 1;

  class PlayerAPI {
    constructor() {
      this._state = null;
      this._events = new Events();
      this._events.addListener("update", ({ data }) => { this._state = data; });
      this._s = { list: [], idx: -1, queue: [], item: null, paused: true, pos: 0, at: Date.now(), loading: 0, ad: null, then: null, played: 0 };
      this.calls = [];
      this._contextPlayer = { getPositionState: async () => ({ error: 0, timestamp: BigInt(Date.now()), position: BigInt(Math.max(0, Math.round(this._now()) - 20)), playbackSpeed: 1 }) };
      setInterval(() => this._tick(), 100);
    }
    _now() { const s = this._s; return s.paused ? s.pos : s.pos + (Date.now() - s.at) * speedOf(this._item()); }
    _item() { return this._s.ad || this._s.item; }
    getEvents() { return this._events; }
    getState() { return this._state; }
    getQueue() { const s = this._s; return { current: this._item(), queued: s.queue.slice(), nextUp: s.list.slice(s.idx + 1) }; }
    _publish() {
      const s = this._s, item = this._item();
      if (item !== this._told) { this._told = item; this._events.emit("queue_update", this.getQueue()); }
      this._events.emit("update", {
        item, context: s.ctx || { uri: "", metadata: {} }, hasContext: !!item, isPaused: s.paused, isBuffering: !!s.loading, speed: 1, shuffle: false, repeat: 0,
        positionAsOfTimestamp: Math.round(this._now()), timestamp: Date.now(), duration: item ? item.duration.milliseconds : 0,
        previousItems: s.idx > 0 ? [s.list[s.idx - 1]] : [], nextItems: [...s.queue, ...s.list.slice(s.idx + 1), { uri: "spotify:delimiter", uid: "delimiter", metadata: { hidden: "true" } }],
      });
    }
    // Starting a song takes a moment, like the real thing. An ad may come first.
    _load(track, pos, paused) {
      const s = this._s;
      clearTimeout(s.loading);
      if (this._adDue()) { s.then = { track, pos: 0, paused }; this._startAd(); return; }
      s.loading = setTimeout(() => {
        s.loading = 0;
        s.item = track; s.pos = Math.max(0, Math.min(pos || 0, track.duration.milliseconds)); s.at = Date.now(); s.paused = !!paused;
        this._publish();
      }, 150 + Math.random() * 250);
      this._publish();
    }
    _adDue() { const every = Number(q.get("ads")) * 1000; return every > 0 && this._s.played >= every; }
    _startAd() {
      const s = this._s;
      s.played = 0; s.ad = AD; s.pos = 0; s.at = Date.now(); s.paused = false;
      this._publish();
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
        if (t) { s.item = t.track; s.pos = 0; s.at = Date.now(); s.paused = !!t.paused; this._publish(); }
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
      if (!next) { s.list = []; s.idx = -1; next = { ...KNOWN[Math.floor(Math.random() * KNOWN.length)], provider: "autoplay" }; console.log("[mock] autoplay", next.name); }
      this._load(next, 0, false);
    }
    async play(ctx, origins, opts = {}) {
      this.calls.push(["play", ctx && ctx.uri, opts]);
      if (!origins || typeof origins !== "object") throw new TypeError("origins must be an object");
      if (opts.seekTo !== undefined && !Number.isInteger(opts.seekTo)) throw new RangeError("seekTo must be a whole number (BigInt)");
      const uri = ctx && ctx.uri;
      let list = [], idx = 0;
      if (ctx && ctx.pages) { // a list made up by whoever calls
        list = ctx.pages.flatMap((p) => p.items).filter((t) => BY_URI[t.uri]).map((t) => ({ ...BY_URI[t.uri], ...t }));
        idx = Math.max(0, list.findIndex((t) => t.uri === (opts.skipTo || {}).uri));
      } else if (BY_URI[uri]) list = [BY_URI[uri]];
      else if (/^spotify:station:/.test(uri)) list = [SONGS[13]]; // a radio: nobody can look up what it plays
      else if (PLAYLISTS[uri] || uri === LOCAL_FILES) {
        list = uri === LOCAL_FILES ? LOCAL : PLAYLISTS[uri].items;
        const sk = opts.skipTo || {};
        idx = Math.max(0, list.findIndex((t) => (sk.uid ? t.uid === sk.uid : t.uri === sk.uri)));
      } else throw new Error("mock: can't play " + uri);
      if (list[idx].uri === blocked) throw new Error("mock: this song isn't available");
      this._s.list = list; this._s.idx = idx; this._s.ctx = { uri, url: "context://" + uri, metadata: {} };
      this._load(list[idx], opts.seekTo || 0, !!opts.paused);
    }
    async pause() { const s = this._s; this.calls.push(["pause"]); if (s.paused) return; s.pos = this._now(); s.at = Date.now(); s.paused = true; this._publish(); }
    async resume() { const s = this._s; this.calls.push(["resume"]); if (!s.paused || !this._item()) return; s.at = Date.now(); s.paused = false; this._publish(); }
    async seekTo(ms) {
      this.calls.push(["seekTo", ms]);
      if (!Number.isInteger(ms)) throw new RangeError("seekTo must be a whole number (BigInt)");
      const s = this._s, it = this._item();
      if (!it || s.ad) return;
      s.pos = Math.max(0, Math.min(ms, it.duration.milliseconds)); s.at = Date.now();
      this._publish();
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
      for (const i of items) if (BY_URI[i.uri]) this._s.queue.push({ ...BY_URI[i.uri], provider: "queue" });
    }
  }
  const api = new PlayerAPI();

  // Spotify's request builder, for the one address Moggtify asks: a song's radio.
  const RequestBuilder = {
    build() {
      let path = "";
      const r = {
        withHost: () => r, withPath: (p) => { path = p; return r; }, withQueryParameters: () => r, withoutMarket: () => r, withEndpointIdentifier: () => r,
        async send() {
          await sleep(120);
          console.log("[mock] radio", path);
          if (q.get("radio") === "off" || !BY_URI[path.replace("/seed_to_playlist/", "")]) throw new Error("mock: no radio");
          return { status: 200, body: { total: 1, mediaItems: [{ uri: RADIO }] } };
        },
      };
      return r;
    },
  };
  // Where Spotify plays, and with whom.
  const HERE = { id: "here", name: "This computer", type: "computer", isLocal: true };
  let device = q.get("device") ? { id: "there", name: q.get("device"), type: "computer", isLocal: false } : HERE;
  let jam = q.get("jam") ? { active: true, sessionId: "jam1", isSessionOwner: false, sessionMembers: [{ id: "1", displayName: who || "You", isCurrentUser: true }, { id: "2", displayName: q.get("jam"), isCurrentUser: false }] } : null;

  Object.assign(S.Platform, {
    RequestBuilder,
    ConnectAPI: {
      getState: () => ({ connectionStatus: "connected", activeDevice: device, devices: device === HERE ? [HERE] : [HERE, device] }),
      async transferPlayback(id) { api.calls.push(["transferPlayback", id]); if (id === HERE.id) device = HERE; },
    },
    SocialConnectAPI: {
      getCurrentSession: () => jam,
      async leaveSession() { api.calls.push(["leaveSession"]); jam = null; return true; },
      async deleteSession() { api.calls.push(["deleteSession"]); jam = null; return true; },
    },
    LocalFilesAPI: {
      async getTracks() { await sleep(30); return LOCAL.map((t) => ({ ...t })); },
      async getTracksByUri(uris) { return Object.fromEntries(uris.filter((u) => BY_URI[u]).map((u) => [u, BY_URI[u]])); },
      _client: { async getLocalFilePath({ uri }) { await sleep(10); return { filePath: "C:\\Music\\" + (BY_URI[uri] || {}).name + ".wav" }; } },
    },
    PlayerAPI: api,
    UserAPI: { async getUser() { await sleep(30); return { displayName: who || "You", username: (who || "you").toLowerCase(), images: [] }; } },
    PlaylistAPI: {
      async getContents(uri, { offset = 0, limit = 100 } = {}) {
        await sleep(40);
        const pl = uri === RADIO ? { items: [...KNOWN.slice(0, 5), ...SONGS.slice(12, 24)] } : uri === QUIZ_NIGHT ? { items: SONGS } : PLAYLISTS[uri];
        if (!pl) throw new Error("no such playlist");
        return { items: pl.items.slice(offset, offset + limit).map((t) => JSON.parse(JSON.stringify(t))), totalLength: pl.items.length, offset, limit };
      },
      async getMetadata(uri) { return { name: uri === QUIZ_NIGHT ? "Quiz Night" : (PLAYLISTS[uri] || {}).name || "" }; },
    },
    RootlistAPI: {
      async getContents() {
        await sleep(200);
        const [a, b] = Object.entries(PLAYLISTS).map(([uri, pl]) => ({ type: "playlist", uri, name: pl.name }));
        return { type: "folder", items: [a, { type: "folder", name: "Party", items: [b, { type: "playlist", uri: QUIZ_NIGHT, name: "Quiz Night" }] }, { type: "placeholder", uri: "" }] };
      },
    },
    SettingsAPI: { quality: { normalizeVolume: { getValue: async () => q.get("normalize") !== "off" }, volumeLevel: { getValue: async () => 1 } } },
    LibraryAPI: { async getTracks({ offset = 0, limit = 50 } = {}) { const items = KNOWN.slice(2, 10); return { items: items.slice(offset, offset + limit), totalLength: items.length }; } },
  });
  const gqlTrack = (t) => ({ __typename: "Track", uri: t.uri, name: t.name, duration: { totalMilliseconds: t.duration.milliseconds }, artists: { items: t.artists.map((a) => ({ uri: artistUri(a.name), profile: { name: a.name } })) }, albumOfTrack: { coverArt: { sources: [] } } });
  S.GraphQL = {
    Definitions: Object.fromEntries(["decorateContextTracks", "getTrack", "queryArtistOverview", "searchModalResults"].map((name) => [name, { name }])),
    async Request(def, vars) {
      await sleep(50);
      if (def.name === "decorateContextTracks") return { data: { tracks: vars.uris.map((u) => (BY_URI[u] ? gqlTrack(BY_URI[u]) : { __typename: "NotFound" })) } };
      if (def.name === "getTrack") {
        const t = BY_URI[vars.uri];
        return { data: { trackUnion: t ? { ...gqlTrack(t), firstArtist: gqlTrack(t).artists } : { __typename: "NotFound" } } };
      }
      if (def.name === "queryArtistOverview") {
        const name = ARTISTS.find((a) => artistUri(a) === vars.uri);
        if (!name) return { data: { artistUnion: { __typename: "NotFound" } } };
        return { data: { artistUnion: {
          uri: vars.uri, profile: { name },
          discography: { topTracks: { items: SONGS.filter((s) => s.artists[0].name === name).map((s) => ({ uid: s.uid, track: gqlTrack(s) })) } },
          relatedContent: { relatedArtists: { items: ARTISTS.filter((a) => a !== name).map((a) => ({ uri: artistUri(a), profile: { name: a } })) } },
        } } };
      }
      if (def.name === "searchModalResults") {
        const words = String(vars.searchTerm).toLowerCase().split(/\s+/);
        const hit = SONGS.find((s) => words.some((w) => w.length > 3 && s.name.toLowerCase().includes(w))) || SONGS[3];
        console.log("[mock] search", vars.searchTerm, "→", hit.name);
        return { data: { searchV2: { topResultsV2: { itemsV2: [{ item: { __typename: "ArtistResponseWrapper", data: { uri: artistUri("Lumen") } } }, { item: { __typename: "TrackResponseWrapper", data: gqlTrack(hit) } }] } } } };
      }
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
    getProgress: () => { const st = api.getState(); return st ? progress({ ...st, speed: 1 }) : 0; }, // Spicetify's doesn't know about speeds
    getDuration: () => api.getState().duration,
    isPlaying: () => !api.getState().isPaused,
    playUri(uri, ctx = {}, opts = {}) { return api.play({ uri }, ctx, opts); },
  });
  // What Spicetify makes of the player's news.
  api.getEvents().addListener("update", ({ data: st }) => {
    const it = st.item, was = S.Player.data, now = it ? { ...st, item: { ...it, metadata: { title: it.name, artist_name: it.artists[0].name, image_url: window.__mockCover, ...it.metadata } } } : null;
    S.Player.data = now;
    if ((was && was.item.uri) !== (now && now.item.uri)) fire("songchange");
    if ((was && was.isPaused) !== (now && now.isPaused)) fire("onplaypause");
  });
  S.Player.data = null;
  api._publish();
  window.__mockPlayer = api;

  // The left sidebar: two playlists and Local Files, like Spotify's own lists.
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
    for (const [uri, pl] of [...Object.entries(PLAYLISTS), [LOCAL_FILES, { name: "Local Files", items: LOCAL }]]) {
      const head = document.createElement("div");
      head.className = "mock-pl";
      head.innerHTML = "<b></b><button class=go title='Play'>▶</button><button title='Add to queue'>+ queue</button>";
      head.querySelector("b").textContent = pl.name;
      head.querySelector(".go").onclick = () => api.play({ uri }, { featureIdentifier: "playlist" }, {});
      // Spotify's "Add to queue" on a playlist: reads it, then queues every song.
      const queueList = async () => {
        const items = uri === LOCAL_FILES ? await S.Platform.LocalFilesAPI.getTracks() : (await S.Platform.PlaylistAPI.getContents(uri, { limit: 100 })).items;
        api.addToQueue(items.map((i) => ({ uri: i.uri, uid: null })));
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
        row.querySelector(":scope > div > span").textContent = (t.artists[0].name || "Unknown") + " · " + fmt(t.duration.milliseconds);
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

  // The now playing bar, driven by what the fake player says.
  let shownPic = null;
  function bar() {
    const st = api.getState(), it = st && st.item;
    if (!st) return;
    const $ = (s) => document.querySelector(s);
    const link = it && it.uri.startsWith("spotify:local:") ? it.uri.split(":").slice(2).map((v) => decodeURIComponent(v.replace(/\+/g, " "))) : null;
    const title = $('[data-testid="context-item-info-title"]'), artist = $('[data-testid="context-item-info-artist"]');
    if (title) title.textContent = link ? link[2] : it ? it.name : "Nothing playing";
    if (artist) artist.textContent = link ? link[0] : it ? it.artists[0].name : "";
    const pic = link ? it.uri.replace("spotify:local:", "spotify:localfileimage:") : window.__mockCover || "", img = $('[data-testid="cover-art-image"]');
    if (img && pic !== shownPic) img.src = shownPic = pic; // like Spotify's: only when it changes
    const pos = $('[data-testid="playback-position"]'), dur = $('[data-testid="playback-duration"]'), prog = $(".prog i");
    const at = Math.min(progress(st), st.duration);
    if (pos) pos.textContent = fmt(at);
    if (dur) dur.textContent = fmt(st.duration);
    if (prog) prog.style.width = st.duration ? (100 * at / st.duration).toFixed(1) + "%" : "0%";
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
