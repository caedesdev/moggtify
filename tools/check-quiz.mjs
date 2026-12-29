// Checks the song quiz and "Undo" in Listen together, the way listeners get
// them. runtime/together.js runs for several people at once, with the lobby
// server's own rules (together/src/room.js), a made-up Spotify and a clock that
// doesn't wait.
//   node tools/check-quiz.mjs
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { dirname, join as path } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { apply, createRoom, join, makeCode, publicState, setOffline, tick } from "../together/src/room.js";

const source = readFileSync(path(dirname(fileURLToPath(import.meta.url)), "../runtime/together.js"), "utf8");
let bad = 0;

/* ---- the clock ---- */

const clock = { now: 1_800_000_000_000, timers: [], n: 0 };
class Now extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } }
const later = (fn, ms, every = 0) => { clock.timers.push({ id: ++clock.n, at: clock.now + Math.max(0, Number(ms) || 0), every, fn }); return clock.n; };
const never = (id) => { clock.timers = clock.timers.filter((t) => t.id !== id); };
const turn = () => new Promise((r) => setImmediate(r)); // whatever was promised comes first
async function pass(seconds, until = () => false) {
  const end = clock.now + seconds * 1000;
  for (;;) {
    await turn();
    if (until()) return;
    const t = clock.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!t) break;
    clock.now = Math.max(clock.now, t.at);
    if (t.every) t.at = clock.now + t.every; else never(t.id);
    t.fn();
  }
  clock.now = end;
}

/* ---- the lobby server ---- */

const lobbies = new Map(), server = { features: ["files", "autoplay", "invites", "quiz", "undo"] };
class Line { // a WebSocket to it
  constructor(url) {
    this.readyState = 0;
    const [, what, code] = /\/v1\/(create|join\/(\w+))$/.exec(url);
    this.code = code || makeCode();
    if (what === "create") lobbies.set(this.code, { room: createRoom(this.code, clock.now), lines: new Map() });
    later(() => { this.readyState = 1; this.onopen(); }, 5);
  }
  get lobby() { return lobbies.get(this.code); }
  hears(msg) { const data = JSON.stringify(msg); later(() => { if (this.readyState === 1) this.onmessage({ data }); }, 5); }
  send(data) { if (typeof data === "string") later(() => { if (this.readyState === 1) this.said(JSON.parse(data)); }, 5); }
  said(msg) {
    const { room, lines } = this.lobby;
    if (msg.type === "ping") { this.hears({ type: "pong", t: msg.t, s: clock.now }); return; }
    if (msg.type === "hello") {
      const { member } = join(room, msg, clock.now);
      lines.set(this, member.id);
      this.hears({ type: "welcome", you: member.id, protocol: 4, features: server.features, state: publicState(room, true) });
      tellAll(this.lobby, this);
      return;
    }
    if (!lines.has(this)) return;
    const r = apply(room, lines.get(this), msg, clock.now);
    if (r.error) { this.hears({ type: "error", code: r.error, for: msg.type }); return; }
    if (r.added != null) this.hears({ type: "added", count: r.added, dropped: r.dropped || 0 });
    if (r.removed && server.features.includes("undo")) this.hears({ type: "removed", ...r.removed, qid: msg.qid, g: msg.g });
    if (r.changed) tellAll(this.lobby);
  }
  close() { this.drop(false); }
  drop(tell) { // the connection is gone
    const { room, lines } = this.lobby, id = lines.get(this);
    this.readyState = 3;
    lines.delete(this);
    if (id && setOffline(room, id, clock.now)) tellAll(this.lobby);
    if (tell) this.onclose({ code: 1006 });
  }
}
function tellAll(lobby, but) { for (const line of lobby.lines.keys()) if (line !== but) line.hears({ type: "state", state: publicState(lobby.room, true) }); }
later(() => { for (const lobby of lobbies.values()) if (tick(lobby.room, clock.now).changed) tellAll(lobby); }, 100, 100);

/* ---- one person's Spotify ---- */

const uri = (n) => "spotify:track:" + String(n).padStart(2, "0").padEnd(22, "x");
const list = (n) => "spotify:playlist:" + String(n).padEnd(22, "p");
const TITLES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima"];
const SONGS = TITLES.map((name, i) => ({
  uri: uri(i + 1), type: "track", name, artists: [{ name: name + " Band" }], duration: { milliseconds: 200_000 }, isPlayable: true,
  album: { images: [{ url: "spotify:image:ab67616d0000b27" + String(i).padStart(2, "0") }] },
}));
const AD = { uri: "spotify:ad:1", type: "ad", name: "Advertisement", artists: [], duration: { milliseconds: 5000 } };

function spotify() {
  let s = { item: null, paused: true, pos: 0, at: 0 }, state = null, ad = false, load = 0;
  const on = {}, heard = [];
  const events = {
    addListener(name, fn) { (on[name] = on[name] || []).push(fn); }, removeListener() {},
    async emit(name, data) { for (const fn of on[name] || []) fn({ data }); },
  };
  events.addListener("update", ({ data }) => { state = data; });
  const at = () => (s.item ? s.pos + (s.paused ? 0 : clock.now - s.at) : 0);
  const set = (item, paused, pos) => {
    const fresh = item !== s.item;
    s = { item, paused, pos, at: clock.now };
    if (fresh) events.emit("queue_update", { current: item, queued: [], nextUp: [] });
    events.emit("update", { item, isPaused: paused, isBuffering: false, positionAsOfTimestamp: pos, timestamp: clock.now, duration: item ? item.duration.milliseconds : 0, context: { uri: "" } });
  };
  set(null, true, 0); // nothing played yet
  const does = (name, ...args) => heard.push([name, ...args]);
  return {
    heard, really: () => ({ name: s.item && s.item.name, paused: s.paused, pos: at() }),
    adNext() { ad = true; }, // before the next song
    getState: () => state, getEvents: () => events, getQueue: () => ({ current: s.item, queued: [], nextUp: [] }),
    async play(what, _, how = {}) { // it loads for a moment
      does("play", what.uri);
      const song = SONGS.find((x) => x.uri === what.uri);
      if (!song) throw new Error("can't play that");
      const go = () => set(song, !!how.paused, how.seekTo || 0);
      never(load);
      load = later(() => {
        if (!ad) { go(); return; }
        ad = false;
        set(AD, false, 0);
        load = later(go, 5000);
      }, 300);
    },
    async pause() { does("pause"); if (!s.paused) set(s.item, true, at()); },
    async resume() { does("resume"); if (s.paused) set(s.item, false, at()); },
    async seekTo(ms) { does("seekTo", ms); set(s.item, s.paused, ms); },
    async skipToNext() { does("skipToNext"); }, async skipToPrevious() { does("skipToPrevious"); }, async skipTo() {}, async seekBy() {}, async addToQueue() {}, async insertIntoQueue() {},
  };
}

/* ---- a page, as much of one as it takes ---- */

class Part {
  constructor(tag) { Object.assign(this, { tag, childNodes: [], parentNode: null, attrs: {}, on: {}, style: {}, dataset: {}, className: "", value: "", disabled: false }); }
  get parentElement() { return this.parentNode; }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { const all = this.parentNode ? this.parentNode.childNodes : []; return all[all.indexOf(this) + 1] || null; }
  get textContent() { return this.childNodes.map((n) => (n instanceof Part ? n.textContent : n)).join(""); }
  set textContent(v) { this.replaceChildren(String(v)); }
  get classList() { const own = () => this.className.split(/\s+/).filter(Boolean); return { contains: (c) => own().includes(c), add: (c) => { if (!own().includes(c)) this.className += " " + c; }, remove: (c) => { this.className = own().filter((x) => x !== c).join(" "); } }; }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this); this.parentNode = null; this.moved = (this.moved || 0) + 1; }
  insertBefore(n, at) { if (n instanceof Part) { if (n.parentNode) n.remove(); n.parentNode = this; } const i = at ? this.childNodes.indexOf(at) : this.childNodes.length; this.childNodes.splice(i, 0, n); }
  append(...all) { for (const n of all) this.insertBefore(n, null); }
  appendChild(n) { this.append(n); }
  replaceChildren(...all) { for (const n of this.childNodes.slice()) if (n instanceof Part) n.remove(); this.childNodes = []; this.append(...all); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  all() { return this.childNodes.filter((n) => n instanceof Part).flatMap((n) => [n, ...n.all()]); }
  querySelectorAll(sel) { return sel.startsWith(".") && !sel.includes(" ") ? this.all().filter((n) => n.classList.contains(sel.slice(1))) : []; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(type, fn) { this.on[type] = fn; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  focus() {}
  getBoundingClientRect() { return { left: 0, width: 100 }; }
  click() { if (!this.disabled && this.on.click) this.on.click({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
}
function el(tag, attrs, ...kids) { // like the runtime's own
  const n = new Part(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "style") Object.assign(n.style, v);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "html") n.html = v;
    else if (k === "disabled" || k === "value") n[k] = v;
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Part ? c : String(c));
  return n;
}

// Somebody with Moggtify. `shown` and `queued`: the titles their Spotify showed.
function person(name) {
  const api = spotify(), store = new Map(), lines = [], toasts = [], keys = new Map(), hub = { opened: 0, view: null };
  const p = { name, api, toasts, hub, shown: [], queued: [], notes: [] };
  api.getEvents().addListener("update", ({ data }) => p.shown.push(data.item && data.item.name));
  api.getEvents().addListener("queue_update", ({ data }) => p.queued.push(data.current && data.current.name));
  const window = {
    Spicetify: { Platform: {
      UserAPI: { getUser: async () => ({ displayName: name }) },
      LibraryAPI: { getTracks: async () => ({ items: SONGS.slice(0, 3), totalLength: 3 }) },
      PlaylistAPI: { getContents: async () => ({ items: SONGS, totalLength: SONGS.length }), getMetadata: async () => ({ name: "Party" }) },
      RootlistAPI: { getContents: async () => ({ items: [{ type: "folder", name: "Stuff", items: [{ type: "playlist", uri: list(1), name: "Party" }] }] }) },
    } },
    addEventListener() {}, removeEventListener() {}, history: { replaceState() {} },
  };
  let tab = null;
  window.Moggtify = {
    el, icons: { check: "check", close: "x" }, cfg: { together: { server: "wss://lobby.test" } }, page: { path: "/moggtify" },
    hub: { addTab(t) { tab = t; }, refresh() {}, isOpen: () => !!hub.view, open() { hub.opened++; if (!hub.view) hub.view = tab.render(); } },
    toast(text, ms, action) { const t = { text, action, gone: false }; toasts.push(t); later(() => { t.gone = true; }, ms || 2400); return () => { t.gone = true; }; },
    hotkey(key, fn) { keys.set(key, fn); return () => keys.delete(key); },
    style() {}, on() {}, copy() {}, player: { api: () => api }, sleep: (ms) => new Promise((r) => later(r, ms)),
    helper: { files: async () => [], canConvert: async () => false },
  };
  vm.runInNewContext(source, {
    window, URL, Blob, console: { log() {}, error: console.error, warn: (...a) => p.notes.push(a.map(String).join(" ")) }, Date: Now, crypto: webcrypto, navigator: {},
    location: { hash: "", pathname: "/", search: "" },
    setTimeout: later, setInterval: (fn, ms) => later(fn, ms, Math.max(1, ms)), clearTimeout: never, clearInterval: never,
    document: { body: new Part("body"), images: [], createElement: (t) => new Part(t), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    MutationObserver: class { observe() {} disconnect() {} },
    WebSocket: class extends Line { constructor(url) { super(url); lines.push(this); } },
  });
  const T = window.Moggtify.together, find = (test) => (hub.view ? hub.view.node.all().filter(test) : []);
  return Object.assign(p, {
    create: () => T.create(), join: (code) => T.join(code), leave: () => T.leave(), room: () => T.room(), line: () => lines.at(-1),
    openTab: () => window.Moggtify.hub.open(), closeTab: () => { hub.view.dispose(); hub.view = null; },
    node: (cls) => find((n) => n.classList.contains(cls))[0], nodes: (cls) => find((n) => n.classList.contains(cls)),
    button: (text) => find((n) => n.tag === "button" && (n.textContent === text || n.attrs["aria-label"] === text))[0],
    says: (text) => !!hub.view && hub.view.node.textContent.includes(text),
    key: (k) => (keys.has(k) ? keys.get(k)() : false),
    look: () => { const st = api.getState(); return { name: st.item && st.item.name, paused: st.isPaused, queue: api.getQueue().current && api.getQueue().current.name }; },
    said: (text) => toasts.some((t) => t.text.includes(text)),
  });
}

function check(what, got, want = true) {
  const a = JSON.stringify(got), b = JSON.stringify(want), ok = a === b;
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what + (ok ? "" : "\n        got  " + a + "\n        want " + b));
}

/* ---- a quiz ---- */

const ana = person("Ana"), ben = person("Ben");
await pass(1);
ana.create();
await pass(3);
ben.join(ana.room().code);
await pass(3);
const lobby = lobbies.get(ana.room().code), quiz = () => lobby.room.quiz;
apply(lobby.room, "m1", { type: "setting", key: "autoplay", value: false }, clock.now);
const answer = () => quiz().rounds[quiz().at].track.name;
const until = (phase, song) => pass(600, () => quiz() && quiz().phase === phase && (song == null || quiz().at === song));
const secret = (list) => !list.some((n) => TITLES.includes(n));

ana.openTab();
await pass(1);
const select = ana.node("mogg-tg-select");
check("your lists to choose from", select.childNodes.map((o) => o.textContent), ["Liked Songs", "Party"]);
check("Ben controls the lobby too, but hasn't opened the tab", [ben.hub.opened, ben.toasts.length > 0], [0, true]);
select.value = "spotify:collection:tracks";
ana.button("Start quiz").click();
await pass(1);
check("three songs aren't enough", [ana.said("too few songs"), quiz()], [true, null]);
select.value = list(1);
select.on.change();
for (const p of [ana, ben]) { p.shown.length = 0; p.queued.length = 0; }
ana.button("Start quiz").click();
await until("ready");
await pass(1);
check("it opens for Ben, who hears who started it", [ben.hub.opened, ben.said("Ana started a song quiz")], [1, true]);
check("everyone has the song, paused", [ana, ben].map((p) => [p.api.really().name === answer(), p.api.really().paused]), [[true, true], [true, true]]);
check("four places, nothing to click yet", ben.nodes("mogg-tg-answer").map((b) => b.disabled), [true, true, true, true]);
await until("guess");
await pass(1);
check("it plays, for both at the same place", [ana, ben].map((p) => !p.api.really().paused && Math.abs(p.api.really().pos - ana.api.really().pos) < 100), [true, true]);
check("Spotify's player shows no title", [ana, ben].map((p) => p.look()), Array(2).fill({ name: "Song 1 of 10", paused: false, queue: "Song 1 of 10" }));
check("and never did, nor did its queue", [ana, ben].map((p) => [secret(p.shown), secret(p.queued)]), [[true, true], [true, true]]);
check("nor what the lobby server says", secret([ben.room().now.name, ben.room().now.artists, ben.room().now.image]));

const choice = (p, right) => p.nodes("mogg-tg-answer").find((b) => (b.childNodes[1].childNodes[0].textContent === answer()) === right);
const bar = ben.node("mogg-tg-time"), first = ben.nodes("mogg-tg-answer")[0], moves = [bar.moved, first.moved];
choice(ana, true).click();
await pass(1);
check("Ana has answered: a check mark for all, nothing more", [ben.nodes("mogg-tg-plus").length, ben.room().quiz.right, ben.room().quiz.picks], [1, -1, {}]);
check("Ben's answers and time bar weren't touched", [ben.node("mogg-tg-time") === bar, ben.nodes("mogg-tg-answer")[0] === first, [bar.moved, first.moved]], [true, true, moves]);
check("Ana can't change it", ana.nodes("mogg-tg-answer").every((b) => b.disabled) && ana.key("2") === false);
const wrong = ben.nodes("mogg-tg-answer").indexOf(choice(ben, false));
check("Ben takes the keyboard", ben.key(String(wrong + 1)));
await pass(1);
check("all have answered: the answer", [quiz().phase, ben.says("Not that one"), ana.says("Right! +")], ["reveal", true, true]);
check("one right and one wrong for Ben, only a right one for Ana", [ben, ana].map((p) => [p.nodes("right").length, p.nodes("wrong").length]), [[1, 1], [1, 0]]);
check("now Spotify says it as well", [ana, ben].map((p) => [p.look().name === answer(), p.look().queue === answer(), p.queued.at(-1) === answer()]), Array(2).fill([true, true, true]));
check("points", [quiz().scores.m1 > 900, quiz().scores.m2], [true, 0]);

/* ---- Spotify's buttons meanwhile ---- */

ana.api.skipToNext();
await pass(0.5);
check("skipping to the next song once it's told", [quiz().at, quiz().phase], [1, "ready"]);
await until("guess", 1);
await pass(1);
const heard = ana.api.heard.length;
ana.api.skipToNext(); ana.api.skipToPrevious(); ana.api.seekTo(1000);
await pass(1);
check("not before", [quiz().at, quiz().phase, ana.api.heard.length - heard, ana.said("Not while the song quiz is on")], [1, "guess", 0, true]);
ben.api.pause();
await pass(1);
check("pause is only for you", [ben.api.really().paused, ben.look().paused, ana.api.really().paused, ben.says("Paused for you")], [true, true, false, true]);
ben.api.resume();
await pass(1);
check("and you catch up", [ben.api.really().paused, Math.abs(ben.api.really().pos - ana.api.really().pos) < 500, ben.look().name], [false, true, "Song 2 of 10"]);
ana.api.play({ uri: uri(5) }, {}, {});
await pass(1);
check("a song you click waits in the queue", [quiz().phase, lobby.room.queue.map((t) => t.name), ana.said("it's in the queue")], ["guess", ["Echo"], true]);

/* ---- ads, and a line that drops ---- */

ben.api.adNext();
await until("ready", 2);
ben.shown.length = 0;
await pass(2);
check("an ad is an ad", [ben.look().name, ben.says("Ad playing")], ["Advertisement", true]);
await until("guess", 2);
await pass(4);
check("after it the song is a secret again", [ben.api.really().name === answer(), ben.look().name, secret(ben.shown)], [true, "Song 3 of 10", true]);
const picks = ben.nodes("mogg-tg-answer").indexOf(choice(ben, true));
ben.key(String(picks + 1));
await pass(0.5);
ben.shown.length = 0;
ben.line().drop(true);
await pass(3);
check("back after a short drop, with the answer Ben gave", [ben.room().quiz.answered.includes("m2"), ben.nodes("mine").length, secret(ben.shown)], [true, 1, true]);
await until("reveal", 2);
await pass(0.5);
check("and with its points", ben.says("Right! +"));

/* ---- the end ---- */

ben.closeTab();
await until("done");
await pass(1);
check("who won", [ana.says("You won!") || ana.says("Ben won!"), ben.said(quiz().scores.m1 > quiz().scores.m2 ? "Ana won! The song quiz is over." : "Ben won! The song quiz is over.")], [true, true]);
check("the last song goes on, named", [ana.look().name, ana.room().now.name === ana.look().name], [ana.api.really().name, true]);
ana.button("Close").click();
await pass(0.5);
check("put away", [ana.says("won!"), !!quiz()], [false, true]);
await pass(400, () => lobby.room.now && lobby.room.now.name === "Echo");
await pass(1);
check("then the queue", [ana.api.really().name, ana.look().name], ["Echo", "Echo"]);

const old = join(lobby.room, { key: "old-old-old-old-old", name: "Olga", v: 3 }, clock.now).member;
ana.button("Start quiz").click();
await until("guess");
await pass(0.5);
check("somebody with an older Moggtify", [old.id in quiz().scores, ana.says("older Moggtify")], [false, true]);
ana.button("End quiz").click();
await pass(0.5);
check("ending it takes two clicks", [quiz().phase, !!ana.button("End it for everyone?")], ["guess", true]);
ana.button("End it for everyone?").click();
await pass(1);
check("nobody had a point: no result", [quiz(), ana.look().name === ana.api.really().name, TITLES.includes(ana.look().name)], [null, true, true]);

ana.button("Start quiz").click();
await until("guess");
await pass(0.5);
ben.shown.length = 0;
ben.leave();
await pass(1);
check("leaving: Spotify is itself again, and quiet", [ben.look().name === ben.api.really().name, ben.api.really().paused, ben.api.getQueue().current.name === ben.api.really().name], [true, true, true]);
lobby.room.quiz = null;

/* ---- undo ---- */

const names = () => lobby.room.queue.map((t) => t.name), undo = () => ana.toasts.filter((t) => t.action && !t.gone);
const add = (from, ...n) => apply(lobby.room, "m1", { type: "add", tracks: n.map((i) => ({ uri: uri(i), name: TITLES[i - 1], artists: "Band", duration: 200_000 })), from }, clock.now);
const x = (n) => ana.nodes("mogg-tg-row")[n].all().find((b) => b.attrs["aria-label"] === "Remove").click();
apply(lobby.room, "m1", { type: "clear" }, clock.now);
add(null, 1); add(null, 2); add(null, 3); add(null, 4);
tellAll(lobby);
await pass(1);
x(1);
await pass(0.5);
check("a song is gone", [names(), undo().map((t) => t.text)], [["Alpha", "Charlie", "Delta"], ["Removed “Bravo”"]]);
undo()[0].action.run();
await pass(0.5);
check("and back where it was", names(), ["Alpha", "Bravo", "Charlie", "Delta"]);
x(1);
await pass(2);
x(1);
await pass(0.5);
check("two in a row: one note for both", [names(), undo().map((t) => t.text)], [["Alpha", "Delta"], ["Removed 2 songs"]]);
undo()[0].action.run();
await pass(0.5);
check("both back", names(), ["Alpha", "Bravo", "Charlie", "Delta"]);
add({ name: "Party", uri: list(1) }, 6, 7, 8);
tellAll(lobby);
await pass(1);
ana.button("Remove all 3 songs").click();
ana.button("Remove all 3 songs").click();
await pass(0.5);
check("a whole playlist", [names().length, undo().at(-1).text], [4, "Removed “Party” (3 songs)"]);
undo().at(-1).action.run();
await pass(0.5);
check("is one again", [names().length, ana.nodes("mogg-tg-grp").length], [7, 1]);
ana.button("Clear all").click();
ana.button("Clear everything?").click();
await pass(0.5);
check("everything", [names(), undo().at(-1).text], [[], "Removed 7 songs"]);
const last = undo().at(-1);
await pass(8);
check("for seven seconds", undo().length, 0);
await pass(8);
last.action.run();
await pass(0.5);
check("too late", [names(), ana.said("That can't be undone any more")], [[], true]);
ana.toasts.length = 0;
add(null, 1, 2);
apply(lobby.room, "m1", { type: "remove", qid: lobby.room.queue[0].qid }, clock.now);
ana.line().hears({ type: "removed", id: 99, count: 1, qid: 12345 });
await pass(1);
check("what you didn't click away isn't offered", ana.toasts.length, 0);

/* ---- a lobby server from before ---- */

server.features = ["files", "autoplay", "invites"];
const cai = person("Cai");
await pass(1);
cai.create();
cai.openTab();
await pass(3);
check("an older lobby server: no quiz, no undo", [cai.button("Start quiz"), cai.says("Song quiz")], [undefined, false]);

check("no complaints", [ana, ben, cai].flatMap((p) => p.notes), []);

console.log(bad ? `\n${bad} failed` : "\nall good");
process.exit(bad ? 1 : 0);
