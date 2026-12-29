// Checks Slowed & Sped up (runtime/extensions/speed.js) with a made-up Spotify
// whose player has the same methods, news and habits as the real one, and with
// a clock that only moves when it's told to:
//   node tools/check-speed.mjs [part of a check's name]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const code = readFileSync(join(root, "runtime/extensions/speed.js"), "utf8");

/* ---- a clock ---- */

function makeClock() {
  let now = 1_800_000_000_000, id = 0;
  const timers = new Map();
  const settle = () => new Promise((r) => setImmediate(r)); // every promise gets its turn
  const add = (fn, ms, args, every) => { timers.set(++id, { id, fn, args, every, at: now + Math.max(0, Number(ms) || 0) }); return id; };
  return {
    now: () => now,
    setTimeout: (fn, ms, ...args) => add(fn, ms, args),
    setInterval: (fn, ms, ...args) => add(fn, ms, args, ms),
    clear: (n) => { timers.delete(n); },
    async run(ms) {
      const end = now + ms;
      await settle();
      for (;;) {
        let next = null;
        for (const t of timers.values()) if (t.at <= end && (!next || t.at < next.at)) next = t;
        if (!next) break;
        now = Math.max(now, next.at);
        if (next.every) next.at += next.every; else timers.delete(next.id);
        next.fn(...next.args);
        await settle();
      }
      now = end;
    },
  };
}

/* ---- Spotify ---- */

// Every check runs twice. lag: ms until a command counts, news: until the page
// hears of it, load: until a song is there, late: until its playlist is.
const PACES = [{ name: "a quick Spotify", lag: 40, news: 0, load: 150, late: 0 }, { name: "a slow Spotify", lag: 250, news: 80, load: 500, late: 700 }];
let pace = PACES[0];

const song = (n, more) => ({ uri: "spotify:track:" + String(n).padStart(22, "0"), uid: "u" + n, type: "track", mediaType: "audio", ms: 60000, metadata: {}, ...more });
const songs = (from, to, more) => Array.from({ length: to - from + 1 }, (_, i) => song(from + i, more));
const number = (it) => Number(it.uri.split(":")[2]);
const AD = { uri: "spotify:ad:1", uid: "ad", type: "ad", provider: "ad", mediaType: "audio", ms: 5000, metadata: { is_advertisement: "true" } };
const podcast = { uri: "spotify:episode:1", uid: "e1", type: "episode", mediaType: "audio", ms: 600000, metadata: {} };
const LISTS = {
  "spotify:playlist:long": songs(1, 120),
  "spotify:playlist:short": songs(201, 204),
  "spotify:playlist:quick": songs(301, 420, { ms: 14000 }),
  "spotify:playlist:mixed": [song(501), podcast, song(502), { ...song(503), uri: "spotify:local:a:b:c:60" }, song(504)],
  "spotify:playlist:altered": songs(601, 610, { metadata: { "item.speed": "1.1" } }), // Spotify has such lists, too
  "spotify:album:one": songs(701, 712),
  "spotify:search:once": songs(801, 806), // can't be opened a second time
};

// The part behind the page: plays, counts and decides what comes next.
class Native {
  constructor(clock, quirks) {
    // notes: goes along with them | ignored | dropped; position: true | counted | none
    this.q = { notes: "on", position: "true", refuse: false, autoplay: false, ...pace, ...quirks };
    Object.assign(this, { clock, list: [], i: -1, item: null, pos: 0, at: 0, paused: true, loading: 0, speed: 1, pitch: 1, shuffle: false, smart: false, repeat: 0, queue: [], past: [], ctx: null, plays: 0, heard: [], timer: 0, ad: false, tell: () => {} });
  }
  // What you hear comes a little later than what's announced.
  where() { return this.item ? Math.min(this.item.ms, this.pos + (this.paused || this.loading ? 0 : Math.max(0, this.clock.now() - this.at - 20) * this.speed)) : 0; }
  put(pos, paused) {
    this.pos = pos; this.at = this.clock.now(); this.paused = paused;
    this.clock.clear(this.timer);
    if (this.item && !paused && !this.loading) this.timer = this.clock.setTimeout(() => this.next(true), Math.max(1, Math.ceil((this.item.ms - pos) / this.speed)));
  }
  // by itself: without a gap, and the pitch is lost on the way
  begin(item, pos, paused, byItself) {
    this.item = item;
    const n = this.q.notes === "on" ? item.metadata : {};
    this.speed = Number(n["item.speed"]) || 1;
    this.pitch = byItself ? 1 : Number(n["audio.pitch_factor"]) || 1;
    this.clock.clear(this.loading);
    this.loading = 0;
    if (byItself) { this.put(pos, paused); this.tell(); return; }
    this.loading = this.clock.setTimeout(() => { this.loading = 0; this.put(pos, paused); this.tell(); }, this.q.load);
    this.put(pos, paused);
    this.tell();
  }
  mix() { // the song that's on first, the others after it in another order
    const on = this.list[this.i], rest = this.list.filter((x) => x !== on).sort((a, b) => (number(a) * 7919) % 101 - (number(b) * 7919) % 101);
    this.list = [on, ...rest]; this.i = 0;
  }
  async play({ uri, url, pages }, { skipTo, seekTo, paused, shuffle, repeat } = {}) {
    await new Promise((r) => this.clock.setTimeout(r, this.q.lag));
    if (this.q.refuse && pages) throw new Error("Command failed with code 7");
    if (uri === "spotify:search:once" && !pages && this.once) throw new Error("Command failed with code 3");
    if (uri === "spotify:search:once") this.once = true;
    const items = pages ? pages.flatMap((p) => p.items).map((x) => {
      for (const v of Object.values(x.metadata || {})) if (typeof v !== "string") throw new Error("metadata has to be text");
      const known = Object.values(LISTS).flat().find((k) => k.uri === x.uri) || song(number(x));
      return { ...known, uid: x.uid || "", metadata: { ...(this.q.notes === "dropped" ? {} : x.metadata) } };
    }) : url && url.includes("?") ? LISTS[uri].slice().reverse() : LISTS[uri] || (/^spotify:track:/.test(uri) ? [Object.values(LISTS).flat().find((k) => k.uri === uri) || song(number({ uri }))] : null);
    if (!items) throw new Error("Command failed with code 404");
    this.plays++;
    this.ctx = { uri, url: url || "context://" + uri, metadata: { context_description: "Name of " + uri } };
    this.list = items.map((x) => ({ ...x, provider: "context" }));
    this.i = skipTo ? Math.max(0, this.list.findIndex((x) => x.uri === skipTo.uri)) : 0;
    this.past = this.list.slice(0, this.i);
    this.shuffle = !!shuffle; this.smart = false;
    if (repeat !== undefined) this.repeat = repeat;
    if (this.shuffle) { this.mix(); this.past = []; }
    this.ready = pages ? 0 : this.clock.now() + this.q.late;
    if (this.q.late && !pages) this.clock.setTimeout(() => this.tell(), this.q.late);
    this.begin(this.list[this.i], seekTo || 0, !!paused);
  }
  next(byItself) {
    if (this.item && this.item.type !== "ad" && this.item.provider === "context") this.past.push(this.item);
    if (byItself && this.item) this.heard.push(this.item.type === "ad" ? "ad" : number(this.item) + "@" + this.speed + "/" + this.pitch);
    if (this.ad) { this.ad = false; this.begin(AD, 0, false, true); return; }
    if (this.queue.length) { this.begin({ ...this.queue.shift(), provider: "queue", metadata: {} }, 0, false, byItself); return; }
    if (byItself && this.repeat === 2) { this.begin(this.item, 0, false, true); return; }
    if (this.i + 1 >= this.list.length) {
      if (this.repeat === 1) this.i = -1;
      else if (this.q.autoplay) this.list.push(song(900 + this.list.length, { provider: "autoplay" }));
      else { this.i = 0; this.begin(this.list[0], 0, true); return; }
    }
    this.begin(this.list[++this.i], 0, false, byItself);
  }
  previous() {
    if (this.where() > 3000 || this.i <= 0) { this.put(0, this.paused); this.tell(); return; }
    this.past.pop();
    this.begin(this.list[--this.i], 0, false);
  }
  // guess: the position isn't looked up, only counted on
  state(guess) {
    const it = this.item, show = (x, provider) => ({ uri: x.uri, uid: x.uid, type: x.type, mediaType: x.mediaType, provider: x.provider || provider, metadata: { ...x.metadata } });
    const rest = this.list.slice(this.i + 1).map((x) => show(x));
    const ahead = [...this.queue.map((x) => show({ ...x, uid: "q" + number(x), provider: "queue" })), ...rest];
    ahead.push({ uri: "spotify:delimiter", uid: "delimiter", type: "unknown", provider: "context", metadata: { hidden: "true" } });
    if (this.repeat === 1) for (let k = 0; k < 60; k++) ahead.push(show(this.list[k % this.list.length]));
    const st = {
      timestamp: this.clock.now(), context: { ...this.ctx }, index: { pageURI: null, pageIndex: 0, itemIndex: this.i }, item: it && show(it),
      shuffle: this.shuffle, smartShuffle: this.smart, repeat: this.repeat, speed: this.q.says ? this.speed : 1, speedEsperanto: 1,
      positionAsOfTimestamp: guess ? this.base.pos + this.clock.now() - this.base.at : Math.round(this.where()), duration: it ? it.ms : null, hasContext: !!it, isPaused: this.paused, isBuffering: !!this.loading,
      previousItems: this.past.slice(-1).map((x) => show(x)), nextItems: this.loading || this.clock.now() < this.ready ? [] : ahead.slice(0, 50),
      mediaPlaybackMode: undefined, restrictions: {}, playbackId: "p" + this.plays,
    };
    this.told = st;
    this.base = { pos: st.positionAsOfTimestamp, at: st.timestamp, still: this.paused || !!this.loading };
    return st;
  }
}

class Events {
  constructor() { this.all = {}; }
  addListener(name, fn) { (this.all[name] = this.all[name] || []).push(fn); return () => { this.all[name] = this.all[name].filter((x) => x !== fn); }; }
  emit(name, data) { for (const fn of (this.all[name] || []).slice()) fn({ data }); }
}
class PlayerAPI {
  constructor(native, modes) {
    Object.assign(this, { native, modes, _state: null, _events: new Events(), _queue: { _queue: null } });
    this._events.addListener("update", ({ data }) => { this._state = data; });
    native.tell = (guess) => {
      this._queue._queue = { track: null, nextTracks: [], prevTracks: native.past.map((x) => ({ contextTrack: { uri: x.uri, uid: x.uid, metadata: {} }, provider: "context", removed: [] })) };
      const st = native.state(guess);
      if (native.q.news) native.clock.setTimeout(() => this._events.emit("update", st), native.q.news); else this._events.emit("update", st);
    };
    if (native.q.position !== "none") this._contextPlayer = { getPositionState: async () => {
      const now = BigInt(native.clock.now()), b = native.base, guess = b.pos + (b.still ? 0 : native.clock.now() - b.at);
      return { error: 0, timestamp: now, position: BigInt(Math.round(native.q.position === "counted" ? guess : native.where())), playbackSpeed: native.q.says ? native.speed : 1 };
    } };
  }
  getState() { return this._state; }
  getEvents() { return this._events; }
  async play(ctx, origin, options = {}) {
    if (!origin || typeof origin !== "object") throw new TypeError("no origin");
    if (options.seekTo !== undefined) BigInt(options.seekTo); // has to be whole
    const o = { ...options };
    if (/^spotify:playlist:/.test(ctx.uri)) o.shuffle = (this.modes.get(ctx.uri) || 0) > 0; // Spotify keeps that per playlist
    return this.native.play(ctx, o);
  }
  async pause() { const n = this.native; n.put(n.where(), true); n.tell(); }
  async resume() { const n = this.native; n.put(n.where(), false); n.tell(); }
  async seekTo(ms) { const n = this.native; n.put(Number(BigInt(ms)), n.paused); n.tell(); }
  async skipToNext() { this.native.next(false); }
  async skipToPrevious() { this.native.previous(); }
  async addToQueue(list, guess) { this.native.queue.push(...list); this.native.tell(guess); }
}

/* ---- the page around it ---- */

class El {
  constructor(tag) { Object.assign(this, { tag, kids: [], attrs: {}, on: {}, parent: null, style: { setProperty() {} }, names: new Set(), hidden: false, disabled: false, value: "", textContent: "" }); }
  get classList() { const n = this.names; return { add: (c) => n.add(c), toggle: (c, on) => (on ? n.add(c) : n.delete(c)), contains: (c) => n.has(c) }; }
  get isConnected() { return !!this.root || (!!this.parent && this.parent.isConnected); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "value") this.value = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  append(...kids) { for (const k of kids) { if (k instanceof El) { k.remove(); k.parent = this; this.kids.push(k); } else this.textContent += k; } }
  prepend(k) { k.remove(); k.parent = this; this.kids.unshift(k); }
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter((x) => x !== this); this.parent = null; }
  contains(n) { return n === this || this.kids.some((k) => k.contains(n)); }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
  querySelector(q) { return this.all().find((n) => (q === "input" ? n.tag === q : n.attrs["aria-pressed"] === "true")) || null; }
  getBoundingClientRect() { return { left: 900, top: 740, width: 32, height: 32 }; }
  focus() {}
  fire(type, e = {}) { for (const fn of this.on[type] || []) fn({ stopPropagation() {}, target: this, ...e }); }
}
function el(tag, attrs, ...kids) {
  const node = new El(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids.flat().filter((k) => k != null && k !== false));
  return node;
}

/* ---- Listen together: puts itself in front of the player, the way runtime/together.js does ---- */

function makeLobby(clock, api) {
  const proto = Object.getPrototypeOf(api), own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const L = { status: "idle", room: null, asked: [], untap: null, loop: 0 };
  const expected = () => L.room.pos + (clock.now() - L.room.at);
  function follow() {
    const now = L.room && L.room.now, st = api.getState();
    if (!now || !st || !st.item) return;
    if (st.item.uri !== now.uri) { if (clock.now() - (L.tried || 0) > 4500) { L.tried = clock.now(); proto.play.call(api, { uri: now.uri }, {}, { seekTo: Math.round(expected()) }); } return; }
    if (st.isBuffering) return;
    const pos = st.positionAsOfTimestamp + clock.now() - st.timestamp;
    if (Math.abs(pos - expected()) > 1500) { L.seeks = (L.seeks || 0) + 1; proto.seekTo.call(api, Math.round(expected())); }
  }
  L.join = async (now, pos, wait = 120) => {
    L.status = "connecting"; L.room = null; L.tried = 0;
    await clock.run(wait);
    L.status = "live"; L.room = { now, pos, at: clock.now() };
    for (const n of ["play", "pause", "resume", "seekTo", "skipToNext", "skipToPrevious", "addToQueue"]) api[n] = async (...a) => { L.asked.push([n, ...a]); };
    const ev = api.getEvents(), had = own(ev, "emit"), emit = ev.emit;
    const ours = ev.emit = function (name, st, ...rest) { return emit.call(this, name, st, ...rest); };
    L.untap = () => { if (ev.emit !== ours) return; if (had) ev.emit = emit; else delete ev.emit; };
    L.loop = clock.setInterval(follow, 300);
    follow();
  };
  L.leave = () => {
    clock.clear(L.loop); L.untap(); L.status = "idle"; L.room = null;
    for (const n of ["play", "pause", "resume", "seekTo", "skipToNext", "skipToPrevious", "addToQueue"]) delete api[n];
  };
  return L;
}

// One Spotify with the extra in it. disk: what survives a restart.
function open(quirks = {}, disk = new Map(), native = null) {
  const clock = native ? native.clock : makeClock(), modes = native ? native.modes : new Map();
  const n = native || new Native(clock, quirks);
  n.modes = modes;
  const api = new PlayerAPI(n, modes), shuffleEvents = new Events(), toasts = [], sections = [], docks = [];
  const body = new El("body"), right = new El("div"), page = new El("div");
  body.root = right.root = page.root = true;
  const get = () => { const st = api._state; return (st.isPaused ? 0 : clock.now() - st.timestamp) + st.positionAsOfTimestamp; }; // Spicetify's: knows no speed
  const Spicetify = {
    Player: { origin: api, getProgress: get },
    Platform: {
      PlayerAPI: api,
      ContextualShuffleAPI: { getContextualShuffleMode: async (uri) => modes.get(uri) || 0, setContextualShuffleMode: async (uri, mode) => { modes.set(uri, mode); } },
      ShuffleAPI: {
        getEvents: () => shuffleEvents,
        async setShuffle(uri, mode) {
          if (api.getState().context.uri === uri) { n.shuffle = mode > 0; if (mode) n.mix(); n.tell(); }
          modes.set(uri, mode);
          shuffleEvents.emit("update_complete", { contextURI: uri, shuffleMode: mode });
        },
      },
    },
  };
  if (!quirks.plain) Spicetify.Playbar = { Button: class { constructor(label, icon, onClick) { this.element = new El("button"); this.element.addEventListener("click", () => onClick(this)); this.label = label; docks.push(this); } } };
  const lobby = makeLobby(clock, api);
  let def = null, disposers = [];
  const M = {
    el, icons: { speed: "<svg/>" }, toast: (t) => toasts.push(t), sleep: (ms) => new Promise((r) => clock.setTimeout(r, ms)), player: { api: () => api },
    together: { active: () => lobby.status !== "idle", room: () => lobby.room },
  };
  const window = { Spicetify, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  const document = {
    body, documentElement: { clientWidth: 1200 }, addEventListener() {}, removeEventListener() {},
    querySelector: (q) => (q.startsWith(".main-nowPlayingBar-right") ? right : null),
  };
  const localStorage = { getItem: (k) => (disk.has(k) ? disk.get(k) : null), setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k) };
  vm.runInNewContext(code, {
    window, document, localStorage, console, Date: { now: clock.now }, setTimeout: clock.setTimeout, clearTimeout: clock.clear,
    Moggtify: { extension: (d) => { def = d; }, hub: { addSection: (s) => sections.push(s) } },
  });
  let control = null;
  const W = {
    clock, native: n, api, modes, disk, lobby, toasts, right, body, Spicetify, get, run: (ms) => clock.run(ms),
    async until(test) { for (let i = 0; i < 1000 && !test(); i++) await clock.run(200); await clock.run(200); },
    on() {
      const ctx = { M, style() {}, hotkey() {}, interval: (fn, ms) => { const h = clock.setInterval(fn, ms); disposers.push(() => clock.clear(h)); }, onDispose: (fn) => disposers.push(fn) };
      def.start(ctx);
      page.kids = [];
      page.append(control = sections[0].render({ el }));
    },
    off() { while (disposers.length) disposers.pop()(); },
    word(rate) { return control.all().find((x) => x.attrs["data-rate"] === String(rate)); },
    pick(rate) { const w = W.word(rate); if (!w.disabled) w.fire("click"); },
    slide(...rates) { const s = control.querySelector("input"); for (const r of rates) { s.value = String(r); s.fire("input"); } s.fire("change"); },
    says: () => control.kids[2].textContent,
    lit: () => right.kids.length === 1 && right.kids[0].classList.contains("on"),
    // Is everyone told the truth? The time bar, add-ons and lyrics.
    drift: () => { const st = api.getState(), bar = st.positionAsOfTimestamp + (st.isPaused ? 0 : clock.now() - st.timestamp) * st.speed; return Math.max(Math.abs(bar - n.where()), Math.abs(Spicetify.Player.getProgress() - n.where())); },
    ahead: (k) => api.getState().nextItems.filter((x) => /^spotify:(track|episode|local):/.test(x.uri)).slice(0, k).map(number),
  };
  api.addNews = () => n.tell();
  return W;
}
async function listening(uri, { at = 0, wait = 20000, url, ...quirks } = {}) {
  const W = open(quirks);
  if (quirks.shuffle) W.modes.set(uri, 1);
  await Promise.all([W.api.play({ uri, url }, {}, at ? { skipTo: LISTS[uri][at] } : {}), W.run(1000)]);
  W.on();
  await W.run(wait);
  return W;
}

/* ---- the checks ---- */

let bad = 0, count = 0;
const only = process.argv[2] || "";
async function check(name, fn) {
  if (!name.toLowerCase().includes(only.toLowerCase())) return;
  count++;
  const wrong = [];
  for (pace of PACES) {
  const is = (what, got, want) => {
    const ok = typeof want === "function" ? want(got) : JSON.stringify(got) === JSON.stringify(want);
    if (!ok) wrong.push(pace.name + ": " + what + " is " + JSON.stringify(got) + (typeof want === "function" ? "" : ", not " + JSON.stringify(want)));
  };
  try { await fn(is); } catch (e) { wrong.push(pace.name + ": " + e.stack); }
  }
  if (wrong.length) bad++;
  console.log((wrong.length ? "FAIL  " : "ok    ") + name + wrong.map((w) => "\n        " + w).join(""));
}
const about = (want, room) => (got) => Math.abs(got - want) <= room;
const lost = () => pace.lag + pace.load; // starting a song takes that long
const LONG = "spotify:playlist:long", SHORT = "spotify:playlist:short", QUICK = "spotify:playlist:quick", ALBUM = "spotify:album:one";
// The song, its speed and pitch, and the list Spotify's page believes it's in.
function on(is, W, n, rate, uri) {
  is("the song", number(W.native.item), n);
  is("its speed", W.native.speed, rate);
  is("its pitch", W.native.pitch, rate);
  if (uri) is("the list shown", W.api.getState().context.uri, uri);
  is("the time shown is off by", W.drift(), about(0, 60));
}

await check("slowed: the song goes on where it was", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native, from = n.where();
  is("lit", W.lit(), false);
  W.pick(0.85);
  await W.run(5000);
  on(is, W, 5, 0.85, LONG);
  is("the position", n.where(), about(from + (5000 - lost()) * 0.85, 150));
  is("starts", n.plays, 2);
  is("what comes next", W.ahead(3), [6, 7, 8]);
  is("what was before", number(W.api.getState().previousItems[0]), 4);
  is("the word", W.word(0.85).attrs["aria-pressed"], "true");
  is("lit", W.lit(), true);
  is("toasts", W.toasts, []);
  await W.run(20000);
  is("starts later", n.plays, 2);
});
await check("another speed, then normal: the playlist is back", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  W.pick(1.25); await W.run(4000);
  on(is, W, 5, 1.25, LONG);
  const from = n.where();
  W.pick(1); await W.run(4000);
  on(is, W, 5, 1, LONG);
  is("the list that's really on", [n.ctx.uri, n.list.length, n.i], [LONG, 120, 4]);
  is("the position", n.where(), about(from + 4000 - lost(), 150));
  is("starts", n.plays, 4);
  is("left on disk", W.disk.size, 0);
  is("lit", W.lit(), false);
});
await check("the slider: counts once it's let go", async (is) => {
  const W = await listening(ALBUM), n = W.native;
  W.slide(0.95, 0.9, 0.85, 0.8, 0.75); await W.run(200);
  is("starts before", n.plays, 1);
  W.slide(0.7); await W.run(4000);
  on(is, W, 701, 0.7, ALBUM);
  is("starts", n.plays, 2);
});
await check("clicking around: the last one counts", async (is) => {
  const W = await listening(LONG), n = W.native;
  W.pick(0.85); await W.run(20); W.pick(1.25); await W.run(30); W.pick(1); await W.run(30); W.pick(1.25);
  await W.run(5000);
  on(is, W, 1, 1.25, LONG);
  is("starts", n.plays, (x) => x <= 4);
});
await check("shuffle: same songs ahead, and still on afterwards", async (is) => {
  const W = await listening(LONG, { shuffle: true }), n = W.native, ahead = W.ahead(5);
  is("shuffled at first", ahead, (x) => JSON.stringify(x) !== "[2,3,4,5,6]");
  W.pick(0.85); await W.run(4000);
  on(is, W, 1, 0.85, LONG);
  is("ahead", W.ahead(5), ahead);
  is("shuffle shown", W.api.getState().shuffle, true);
  W.pick(1); await W.run(4000);
  on(is, W, 1, 1, LONG);
  is("shuffle", [n.shuffle, W.modes.get(LONG), n.list.length], [true, 1, 120]);
  const A = await listening(ALBUM); // albums don't have a shuffle of their own
  A.api.play({ uri: ALBUM }, {}, { shuffle: true }); await A.run(9000);
  A.pick(0.85); await A.run(4000); A.pick(1); await A.run(4000);
  is("the album", [A.native.ctx.uri, A.native.shuffle], [ALBUM, true]);
});
await check("shuffle pressed while slowed: the whole playlist is mixed", async (is) => {
  const W = await listening(LONG, { at: 2 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  W.Spicetify.Platform.ShuffleAPI.setShuffle(LONG, 1); await W.run(5000);
  on(is, W, 3, 0.85, LONG);
  is("shuffle shown", W.api.getState().shuffle, true);
  is("songs from further down", W.ahead(20).some((x) => x > 60), true);
  const starts = n.plays;
  W.Spicetify.Platform.ShuffleAPI.setShuffle(LONG, 0); await W.run(5000);
  on(is, W, 3, 0.85, LONG);
  is("in order again", [W.api.getState().shuffle, W.ahead(3)], [false, [4, 5, 6]]);
  is("starts for that", n.plays - starts, 2);
});
await check("next and previous stay slowed without another start", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  await W.api.skipToNext(); await W.run(1000);
  on(is, W, 6, 0.85, LONG);
  await W.api.skipToPrevious(); await W.run(500); await W.api.skipToPrevious(); await W.run(1000);
  on(is, W, 4, 0.85, LONG);
  is("starts", n.plays, 2);
});
await check("the next song by itself: slowed, with the right pitch", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(52000);
  on(is, W, 6, 0.85, LONG);
  is("starts", n.plays, 3);
});
await check("our songs run out: the playlist goes on", async (is) => {
  const W = await listening(QUICK, { wait: 500 }), n = W.native;
  W.pick(1.25); await W.run(70 * 14000 / 1.25);
  is("songs heard", n.heard.map((x) => parseInt(x, 10)), n.heard.map((_, i) => 301 + i));
  is("how many", n.heard.length, (x) => x > 60);
  is("all of them sped up", n.heard.filter((x) => !x.endsWith("@1.25/1.25")), []);
  is("starts per song", n.plays / n.heard.length, (x) => x < 1.2);
  is("toasts", W.toasts, []);
});
await check("the end of the playlist: stops like before, or autoplay goes on slowed", async (is) => {
  let W = await listening(SHORT, { at: 2, wait: 500 }), n = W.native;
  W.pick(0.85); await W.run(150000);
  is("heard", n.heard, ["203@0.85/0.85", "204@0.85/0.85"]);
  is("paused", n.paused, true);
  W = await listening(SHORT, { at: 3, wait: 500, autoplay: true }); n = W.native;
  W.pick(0.85); await W.run(75000);
  is("autoplay", [n.item.uri.length, n.speed, n.pitch, n.paused], [36, 0.85, 0.85, false]);
  const it = number(n.item), starts = n.plays;
  W.pick(1); await W.run(4000);
  on(is, W, it, 1);
  await W.run(60000);
  is("speed later", n.speed, 1);
  is("starts for that", n.plays - starts, 1);
});
await check("repeat: once around and on, one song over and over", async (is) => {
  const W = await listening(SHORT, { at: 1, wait: 500 }), n = W.native;
  n.repeat = 1; n.tell(); await W.run(200);
  W.pick(1.25); await W.run(4000);
  is("our list", n.list.length, 4);
  await W.run(8 * 48500);
  is("heard", n.heard.map((x) => parseInt(x, 10)).slice(0, 7), [202, 203, 204, 201, 202, 203, 204]);
  is("all sped up", n.heard.every((x) => x.endsWith("@1.25/1.25")), true);
  is("repeat", W.api.getState().repeat, 1);
  n.repeat = 2; n.tell(); n.heard = [];
  await W.run(3 * 48500);
  is("the same song", new Set(n.heard).size, 1);
  is("sped up", n.heard[0].endsWith("@1.25/1.25"), true);
});
await check("a sorted playlist: is still sorted afterwards", async (is) => {
  const W = await listening(LONG, { at: 4, url: "context://" + LONG + "?sorted" }), n = W.native;
  is("ahead", W.ahead(3), [4, 3, 2]);
  W.pick(0.85); await W.run(4000);
  is("ahead", W.ahead(3), [4, 3, 2]);
  W.pick(1); await W.run(4000);
  on(is, W, 5, 1, LONG);
  is("ahead", W.ahead(3), [4, 3, 2]);
});
await check("another playlist while slowed: slowed as well, and the way back leads there", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  W.api.play({ uri: ALBUM }, {}, { skipTo: LISTS[ALBUM][3] }); await W.run(3000);
  on(is, W, 704, 0.85, ALBUM);
  is("ahead", W.ahead(3), [705, 706, 707]);
  is("starts", n.plays, 4);
  W.pick(1); await W.run(3000);
  on(is, W, 704, 1, ALBUM);
  is("the list that's really on", [n.ctx.uri, n.i], [ALBUM, 3]);
  const L = await listening(LONG, { late: 700, lag: 200 }); // everything takes a little longer
  L.pick(0.85); await L.run(4000);
  L.api.play({ uri: ALBUM }, {}, {}); await L.run(5000);
  on(is, L, 701, 0.85, ALBUM);
  is("ahead", L.ahead(3), [702, 703, 704]);
});
await check("paused stays paused", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  await W.api.pause(); await W.run(1000);
  const at = n.where();
  W.pick(0.85); await W.run(5000);
  is("paused at", [n.paused, n.where()], [true, Math.round(at)]);
  await W.api.resume(); await W.run(5000);
  on(is, W, 5, 0.85, LONG);
  await W.api.pause(); await W.run(500);
  W.pick(1); await W.run(4000);
  is("paused", [n.paused, n.ctx.uri, number(n.item)], [true, LONG, 5]);
  is("toasts", W.toasts, []);
});
await check("your queue: plays slowed in between, then the list goes on", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  await W.api.addToQueue([song(50), song(51)]); await W.api.skipToNext(); await W.run(2000);
  on(is, W, 50, 0.85, LONG);
  is("ahead", W.ahead(3), [51, 6, 7]);
  await W.api.skipToNext(); await W.run(2000);
  W.pick(1); await W.run(4000); // in the middle of a queued song
  on(is, W, 51, 1, LONG);
  is("ahead", W.ahead(3), [6, 7, 8]);
  await W.api.skipToNext(); await W.run(3000);
  on(is, W, 6, 1, LONG);
  is("the list that's really on", [n.ctx.uri, n.i], [LONG, 5]);
});
await check("a list that can't be opened again: the same songs go on", async (is) => {
  const W = await listening("spotify:search:once", { at: 1 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  on(is, W, 802, 0.85, "spotify:search:once");
  W.pick(1); await W.run(4000);
  on(is, W, 802, 1);
  is("ahead", W.ahead(3), [803, 804, 805]);
  is("left on disk", W.disk.size, 0);
});

for (const [what, quirks, wait] of [
  ["the notes, and keeps them", { notes: "ignored" }, 9000],
  ["the notes, and drops them", { notes: "dropped" }, 6000],
  ["them, and only counts on from the last news", { notes: "ignored", position: "counted" }, 0],
  ["them, and can't be asked for the position", { notes: "ignored", position: "none" }, 0],
]) await check("a Spotify that ignores " + what, async (is) => {
  const W = await listening(LONG, { at: 4, ...quirks }), n = W.native;
  W.pick(0.85);
  if (wait) await W.run(wait);
  else { await W.run(9000); is("toasts so far", W.toasts, []); await W.api.pause(); await W.run(500); await W.api.resume(); await W.run(5000); }
  is("toasts", W.toasts, ["Your Spotify doesn't play songs at another speed."]);
  is("the control says", W.says(), W.toasts[0]);
  is("lit", W.lit(), false);
  on(is, W, 5, 1, LONG);
  is("the list that's really on", n.ctx.uri, LONG);
  is("starts", n.plays, 3);
  await W.run(100000);
  is("starts later", n.plays, 3);
  is("toasts later", W.toasts.length, 1);
});
for (const [what, quirks] of [["counts on from its last news", { position: "counted" }], ["can't be asked for the position", { position: "none" }], ["says the speed itself", { says: true }]]) {
  await check("no false alarm: a Spotify that " + what, async (is) => {
    const W = await listening(LONG, { at: 4, ...quirks });
    W.pick(0.85); await W.run(9000);
    await W.api.pause(); await W.run(3000); await W.api.resume(); await W.run(9000); await W.api.seekTo(2000); await W.run(9000);
    on(is, W, 5, 0.85, LONG);
    is("toasts", W.toasts, []);
  });
}
await check("no false alarm: news about something else, with a position that's only counted on", async (is) => {
  const W = await listening(LONG, { at: 4, position: "none" }), n = W.native;
  W.pick(0.85); await W.run(6000);
  await W.api.addToQueue([song(50)], true); await W.run(3000);
  is("its speed", [n.speed, n.plays], [0.85, 2]);
  is("toasts", W.toasts, []);
});
await check("a Spotify that refuses such lists: nothing happens to the song", async (is) => {
  const W = await listening(LONG, { at: 4, refuse: true }), n = W.native, from = n.where();
  W.pick(0.85); await W.run(10000);
  on(is, W, 5, 1, LONG);
  is("starts", n.plays, 1);
  is("toasts", W.toasts.length, 1);
  is("position", n.where(), about(from + 10000, 5));
});

const lobbySong = song(77, { ms: 200000 });
for (const first of ["the extra", "the lobby"]) await check("a lobby with another song (" + first + " was first)", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  if (first === "the lobby") { W.off(); await W.run(500); await W.lobby.join(null, 0); W.on(); await W.run(1000); W.lobby.leave(); await W.run(1000); }
  W.pick(0.85); await W.run(4000);
  is("slowed before", n.speed, 0.85);
  await W.lobby.join(lobbySong, 40000, 120); await W.run(4000);
  on(is, W, 77, 1);
  is("position", n.where(), about(44000 - lost(), 150));
  is("asked of the lobby", W.lobby.asked, []);
  is("the control says", W.says(), "Normal speed in a lobby, so everyone hears the same.");
  is("the words", W.word(0.85).disabled, true);
  W.pick(0.85); await W.run(3000);
  is("speed", n.speed, 1);
  W.lobby.leave(); await W.run(3000);
  on(is, W, 77, 1);
  is("the words later", [W.word(0.85).disabled, W.word(1).attrs["aria-pressed"], W.says(), W.lit()], [false, "true", "", false]);
  W.pick(1.25); await W.run(3000);
  on(is, W, 77, 1.25);
  for (const wait of [60, 130, 200, 270]) { // whenever the lobby's song comes in between
    const V = await listening(LONG, { at: 4, lag: 300 });
    V.pick(0.85); await V.run(4000);
    await V.lobby.join(lobbySong, 40000, wait); await V.run(3000);
    on(is, V, 77, 1);
  }
});
await check("a lobby that takes over your song: normal speed, no jumping", async (is) => {
  for (const wait of [40, 700]) {
    const W = await listening(LONG, { at: 4 }), n = W.native;
    W.pick(0.85); await W.run(4000);
    await W.lobby.join(song(5), n.where(), wait); await W.run(6000);
    on(is, W, 5, 1);
    is("jumps", W.lobby.seeks || 0, (x) => x <= 1);
    is("asked of the lobby", W.lobby.asked, []);
  }
});
await check("a new lobby without a song: yours goes on at normal speed", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  const from = n.where();
  await W.lobby.join(null, 0); await W.run(3000);
  on(is, W, 5, 1, LONG);
  is("position", n.where(), about(from + 3000 - lost(), 250));
  is("the list that's really on", [n.ctx.uri, n.paused], [LONG, false]);
});
await check("switched off while slowed: normal, and nothing of ours is left", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native, ev = W.api.getEvents();
  W.pick(0.85); await W.run(4000);
  W.off(); await W.run(3000);
  on(is, W, 5, 1, LONG);
  is("in front of Spotify", [Object.keys(ev).includes("emit"), W.Spicetify.Player.getProgress === W.get, ev.all.update.length], [false, true, 1]);
  is("in the bar", W.right.kids.length, 0);
  is("left on disk", W.disk.size, 0);
  W.on(); W.pick(1.25); await W.run(3000); W.off(); W.on(); await W.run(3000); // off and on again right away
  on(is, W, 5, 1, LONG);
  W.pick(0.85); await W.run(3000);
  on(is, W, 5, 0.85, LONG);
});
await check("switched off in a lobby: the lobby's part stays untouched", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native, ev = W.api.getEvents();
  W.pick(0.85); await W.run(4000);
  await W.lobby.join(lobbySong, 40000); await W.run(4000);
  const front = ev.emit, starts = n.plays;
  W.off(); await W.run(3000);
  is("the lobby's is still in front", ev.emit === front, true);
  on(is, W, 77, 1);
  is("starts", n.plays, starts);
  W.lobby.leave(); await W.run(500);
  W.api.play({ uri: ALBUM }, {}, {}); await W.run(3000);
  on(is, W, 701, 1, ALBUM);
  W.on(); await W.run(500); W.pick(0.85); await W.run(3000);
  on(is, W, 701, 0.85, ALBUM);
  W.off(); await W.run(3000);
  is("ours is gone", Object.keys(ev).includes("emit"), false);
});

await check("podcasts, your own files and videos stay as they are", async (is) => {
  const W = await listening("spotify:playlist:mixed", { at: 1 }), n = W.native;
  is("the control says", W.says(), "Only songs can change their speed.");
  W.pick(0.85); await W.run(3000);
  is("starts, speed", [n.plays, n.speed], [1, 1]);
  await W.api.skipToNext(); await W.run(3000);
  on(is, W, 502, 0.85, "spotify:playlist:mixed");
  is("the control says", W.says(), "");
  const starts = n.plays;
  await W.api.skipToNext(); await W.run(3000);
  is("your own file", [n.item.uri.startsWith("spotify:local:"), n.speed, n.plays], [true, 1, starts]);
  await W.api.skipToNext(); await W.run(3000);
  on(is, W, 504, 0.85, "spotify:playlist:mixed");
  is("starts", n.plays, starts);
  const V = await listening(ALBUM);
  V.native.item.mediaType = "video"; V.native.tell(); await V.run(200); V.pick(0.85); await V.run(3000);
  is("a video's starts", V.native.plays, 1);
});
await check("ads stay as they are", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  n.ad = true; await W.until(() => n.item.type === "ad");
  is("speed and starts during the ad", [n.speed, n.plays], [1, 2]);
  await W.run(7000);
  on(is, W, 6, 0.85, LONG);
  n.ad = true; await W.until(() => n.item.type === "ad");
  const starts = n.plays;
  W.pick(1); await W.run(1000);
  is("starts during the ad", n.plays, starts);
  await W.run(7000);
  on(is, W, 7, 1, LONG);
  is("the list that's really on", n.ctx.uri, LONG);
});
await check("after a restart it's normal again, and paused", async (is) => {
  const W = await listening(LONG, { at: 4 }), n = W.native;
  W.pick(0.85); await W.run(4000);
  await W.api.skipToNext(); await W.run(9000);
  n.put(n.where(), true); // Spotify closes, and brings back what was on
  const at = n.where(), R = open({}, W.disk, n);
  R.on(); n.tell(); await R.run(3000);
  is("paused at", [n.paused, about(at, 5)(n.where())], [true, true]);
  is("the list that's really on", [n.ctx.uri, number(n.item), n.speed], [LONG, 6, 1]);
  is("the word", R.word(1).attrs["aria-pressed"], "true");
  is("left on disk", R.disk.size, 0);
});
await check("Spotify's own lists with another speed are left alone", async (is) => {
  const W = await listening("spotify:playlist:altered"), n = W.native;
  is("starts, speed", [n.plays, n.speed], [1, 1.1]);
  W.pick(0.85); await W.run(4000);
  on(is, W, 601, 0.85, "spotify:playlist:altered");
  W.pick(1); await W.run(4000);
  is("speed", n.speed, 1.1);
});
await check("without Spicetify's button there's one of ours, and it comes back", async (is) => {
  const W = await listening(ALBUM, { plain: true });
  is("in the bar", [W.right.kids.length, W.right.kids[0].attrs["aria-label"]], [1, "Speed"]);
  W.right.kids[0].remove(); await W.run(600);
  is("in the bar again", W.right.kids.length, 1);
  W.right.kids[0].fire("click");
  is("a popover", [W.body.kids.length, W.right.kids[0].attrs["aria-expanded"]], [1, "true"]);
  W.right.kids[0].fire("click");
  is("closed", [W.body.kids.length, W.right.kids[0].attrs["aria-expanded"]], [0, "false"]);
});

console.log(bad ? `\nFAIL: ${bad} of ${count}` : `\nAll good: ${count}.`);
process.exit(bad ? 1 : 0);
