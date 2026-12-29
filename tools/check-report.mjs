// Checks "Report a problem" (runtime/report.js): its log knows who or what
// stopped the music, and nothing private gets into it.
//   node tools/check-report.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../runtime/report.js"), "utf8");
const PAGE = "https://xpui.app.spotify.com/", OURS = PAGE + "extensions/moggtify.js";
let bad = 0;
function check(what, got, want = true) {
  const a = JSON.stringify(got), b = JSON.stringify(want), ok = a === b;
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what + (ok ? "" : "\n        got  " + a + "\n        want " + b));
}

const clock = { now: new Date(2026, 11, 29, 14, 0, 0).getTime(), timers: [], n: 0 };
class Now extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } }
async function pass(ms) {
  await new Promise((r) => setImmediate(r));
  clock.now += ms;
  const due = clock.timers.filter((t) => t.at <= clock.now);
  clock.timers = clock.timers.filter((t) => t.at > clock.now);
  for (const t of due) t.fn();
  await new Promise((r) => setImmediate(r));
}

// One start of Spotify.
function start({ store = new Map(), agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/146.0.0.0 Spotify/1.3.14.3042", platform = "windows", lobby = null, repo = "https://github.com/caedesdev/moggtify" } = {}) {
  const on = {}, player = {}, heard = {}, printed = [];
  let state = null;
  const api = {
    getState: () => state,
    getEvents: () => ({ addListener: (n, fn) => { (player[n] = player[n] || []).push(fn); } }),
    play() { return Promise.resolve(); }, pause() { return Promise.resolve(); }, resume() { return Promise.resolve(); },
    skipToNext() { return Promise.reject(new Error("skip_to_next_restricted")); }, skipToPrevious() { return Promise.resolve(); },
  };
  const el = (tag, attrs, ...kids) => Object.assign({ tag, attrs: attrs || {}, kids: kids.flat().filter(Boolean), hidden: !!(attrs && attrs.hidden) }, {
    setAttribute(k, v) { this.attrs[k] = v; }, replaceChildren(...all) { this.kids = all.filter(Boolean); }, scrollIntoView() {}, set textContent(t) { this.kids = [t]; },
  });
  const copied = [];
  const M = {
    el, version: "1.13.0", icons: {}, style() {}, toast() {}, copy: (t) => { copied.push(t); return true; },
    cfg: { platform, version: "1.12.0", repo, extensions: [], apps: [] },
    on: (n, fn) => { (on[n] = on[n] || []).push(fn); },
    config: { build: () => ({ design: "midnight", accent: "", extras: { speed: true, stage: false } }) },
    updates: { info: () => ({ via: "bridge", mode: "auto", error: "" }) },
    player: { api: () => api }, Player: { getVolume: () => 0.6 },
    Platform: { version: "1.3.14.3042", PlatformData: { os_version: "10.0.26300" }, ConnectAPI: { getState: () => ({ activeDevice: { isLocal: true, type: "computer", name: "MAX-PC" } }) } },
    together: { room: () => lobby, active: () => !!lobby, status: () => "live", sync: () => "ok" },
  };
  const window = {
    Moggtify: M, addEventListener: (n, fn) => { heard[n] = fn; },
    Spicetify: { Config: { version: "2.46.7", current_theme: "marketplace", extensions: ["trashbin.js", "moggtify.js"], custom_apps: ["lyrics-plus", "moggtify"] } },
  };
  const context = vm.createContext({
    window, api, Date: Now, URLSearchParams, navigator: { userAgent: agent, userActivation: { isActive: false } },
    console: { log() {}, warn: (...a) => printed.push(a), error: (...a) => printed.push(a) },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    setTimeout: (fn, ms) => { clock.timers.push({ id: ++clock.n, at: clock.now + ms, fn }); return clock.n; },
    clearTimeout: (id) => { clock.timers = clock.timers.filter((t) => t.id !== id); },
  });
  vm.runInContext(source, context, { filename: OURS });
  for (const fn of on.platform) fn();
  return {
    M, store, heard, copied, printed, context,
    // code in one of Spotify's files, on its own (so nobody else is in its stack)
    async run(file, code) { vm.runInContext("Promise.resolve().then(function sync() { " + code + " })", context, { filename: file }); await pass(0); },
    says(d) { state = d; for (const fn of player.update) fn({ data: d }); },
    fails(code) { for (const fn of player.error) fn({ data: { code } }); },
    text: () => M.report.text(), log: () => M.report.text().split("\n").filter((l) => /^\d\d:/.test(l)).map((l) => l.slice(9)),
  };
}
const song = (n, more) => ({ item: { uri: "spotify:track:" + n, name: "Secret Song", artists: [{ name: "Some Band" }], duration: { milliseconds: 200_000 } }, isPaused: false, positionAsOfTimestamp: 0, timestamp: clock.now, ...more });

/* ---- who stopped the music ---- */

let s = start();
await s.run(PAGE + "xpui-modules.js", "navigator.userActivation.isActive = true; api.play({})");
await pass(4000);
s.says(song(1));
check("a click starts a song, even when it takes a while", s.log().at(-1), "song of 3:20, by a click or key");
await pass(80_000);
s.says(song(1, { isPaused: true, positionAsOfTimestamp: 80_000 }));
check("a media key, a headset or another device", s.log().at(-1), "paused at 1:20, not from this window");
await s.run(PAGE + "xpui-modules.js", "api.resume()");
s.says(song(1, { positionAsOfTimestamp: 80_000 }));
check("a click goes on", s.log().at(-1), "goes on at 1:20, by a click or key");
await s.run(PAGE + "extensions/trashbin.js", "api.pause()");
s.says(song(1, { isPaused: true, positionAsOfTimestamp: 80_000 }));
check("another extension", s.log().at(-1), "paused at 1:20, by trashbin.js:1:" + s.log().at(-1).split(":").at(-1));
await s.run("https://cdn.jsdelivr.net/gh/someone/things/skipper.js", "api.resume()");
s.says(song(1, { positionAsOfTimestamp: 80_000 }));
check("one from the Marketplace", /by skipper\.js/.test(s.log().at(-1)));
await s.run(OURS, "(function call() { api.pause(); })()");
s.says(song(1, { isPaused: true, positionAsOfTimestamp: 80_000 }));
check("Moggtify itself, and which part of it", s.log().at(-1), "paused at 1:20, by Moggtify (sync)");
await s.run(PAGE + "extensions/moggtify-1.13.0.js".replace("extensions/", ""), "api.resume()");
s.says(song(1, { positionAsOfTimestamp: 80_000 }));
check("also after an update that the page loaded", s.log().at(-1), "goes on at 1:20, by Moggtify (sync)");
await s.run(PAGE + "xpui-modules.js", "navigator.userActivation.isActive = false; api.pause()");
s.says(song(1, { isPaused: true, positionAsOfTimestamp: 80_000 }));
check("Spotify without anyone touching it", s.log().at(-1), "paused at 1:20, by Spotify");
await pass(60_000);
s.says(song(1, { positionAsOfTimestamp: 80_000 }));
await pass(120_000);
const lines = s.log().length;
s.says(song(2));
check("one song after the other", s.log().at(-1), "song of 3:20");
await pass(30_000);
s.says(song(3));
check("a song that's cut off", s.log().at(-1), "song of 3:20, the one before was cut off at 0:30 of 3:20, not from this window");
s.says(song(5, { speed: 1.25 }));
await pass(160_000);
s.says(song(3));
check("a faster song is over sooner", s.log().at(-1), "song of 3:20");
await pass(1000);
s.says(song(3, { isBuffering: true, positionAsOfTimestamp: 1000 }));
await pass(6000);
check("one that doesn't load", s.log().at(-1), "still loading at 0:01");
s.says({ item: { uri: "spotify:ad:1", type: "ad", duration: { milliseconds: 15_000 } }, positionAsOfTimestamp: 0, timestamp: clock.now });
check("an ad", /^ad of 0:15/.test(s.log().at(-1)));
s.says(song(4, { isPaused: true, positionAsOfTimestamp: 199_900 }));
s.says(song(4, { positionAsOfTimestamp: 199_000 }));
s.says(song(4, { isPaused: true, positionAsOfTimestamp: 199_900 }));
check("nothing left to play", s.log().at(-1), "paused at 3:19, its end, not from this window");
s.fails("playback_stuck");
s.heard.offline();
await s.run(PAGE + "xpui-modules.js", "api.skipToNext().catch(() => {})");
check("what Spotify's player complains about", s.log().slice(-3), ["! Spotify's player: playback_stuck", "no internet", "! skipToNext didn't work: Error: skip_to_next_restricted"]);
check("the log goes on", s.log().length > lines);

const lobby = { code: "K7QM2P", members: [{ name: "Max" }], now: null, queue: [], quiz: { phase: "guess" } };
const ownFile = (n, ms, more) => ({ item: { uri: "spotify:local:a:b:c:" + n, duration: { milliseconds: ms } }, isPaused: false, positionAsOfTimestamp: 0, timestamp: clock.now, ...more });
s = start({ lobby });
s.says(ownFile(1, 20_000));
check("a song that a quiz keeps secret", s.log().at(-1), "quiz song of 0:20, by Moggtify");
await pass(3000);
s.says(song(1, { positionAsOfTimestamp: 60_000 }));
check("…and shows then: nothing was cut off", s.log().at(-1), "song of 3:20, by Moggtify");
lobby.quiz = null;
s.says(ownFile(2, 90_000));
await pass(5000);
s.says(ownFile(2, 90_000, { isPaused: true, positionAsOfTimestamp: 5000 }));
check("a file in a lobby", s.log().slice(-2), ["own file of 1:30, by Moggtify", "paused at 0:05, by Moggtify"]);
s = start();
s.says(ownFile(3, 90_000));
s.says(ownFile(3, 90_000, { isPaused: true, positionAsOfTimestamp: 1000 }));
check("one of Spotify's Local Files without a lobby", s.log().slice(-2), ["own file of 1:30", "paused at 0:01, not from this window"]);

/* ---- problems ---- */

s = start();
for (let i = 0; i < 3; i++) await s.run(OURS, "console.warn('[moggtify] together:', 'similar', new TypeError('x is not a function'))");
check("a problem of our own, counted", /^! together: similar TypeError: x is not a function \(moggtify\.js:1:\d+\) \(3 times\)$/.test(s.log().at(-1)));
check("it's still in the console", s.printed.length, 3);
await s.run(PAGE + "xpui-modules.js", "console.warn('not ours')");
check("Spotify's own warnings aren't in it", s.log().length, 1);
for (let i = 0; i < 30; i++) s.heard.error({ message: "Uncaught Error: number " + "abcdefghijklmnopqrstuvwxyzäöüß"[i], error: null });
check("errors of others, but not all of them", s.log().length, 9);
s.heard.unhandledrejection({ reason: Object.assign(new Error("The operation was aborted"), { name: "AbortError" }) });
s.heard.error({ message: "ResizeObserver loop completed with undelivered notifications." });
check("noise isn't", s.log().length, 9);

/* ---- nothing private ---- */

s = start({ lobby: {
  code: "K7QM2P", members: [{ name: "Max Mustermann" }, { name: "Erika" }], now: { name: "Secret Song", artists: "Some Band" },
  queue: [{ name: "Hidden Track", artists: "Nobody", from: { name: "Moms Playlist" } }],
} });
const words = ["Max", "max", "Muster", "muster", "Erika", "Secret", "Band", "Hidden", "Nobody", "Moms", "K7Q", "M2P", "BQC4", "4uLU6", "MAX-PC", "192.168", "Music", "swordfish"];
const texts = [
  "ENOENT: C:\\Users\\Max Mustermann\\Music\\Some Band - Secret Song.mp3",
  "couldn't open /home/max/Music/Secret Song.flac",
  "file:///C:/Users/Max%20Mustermann/Music/Secret%20Song.mp3 failed",
  "\\\\MAX-PC\\Music\\Secret.mp3 is gone", "~/Music/Secret Song.ogg", "Some Band - Secret Song.m4a couldn't be read",
  "spotify:local:Some+Band:Moms:Secret+Song:123 and spotify:user:max.mustermann:playlist:4uLU6hMCjMI75M1A2tKUQC",
  "GET https://open.spotify.com/user/max.mustermann?si=4uLU6hMCjMI75M1A2tKUQC 404",
  "wss://max:swordfish@moggtify-together.example.dev/v1/join/K7QM2P closed", "https://lobby.example/j/K7QM2P", "lobby K7Q-M2P", "lobby K7QM2P",
  "mail max@mustermann.example", "Bearer BQC4fJ2kLm9_pQrStUvWxYz0123456789", "4uLU6hMCjMI75M1A2tKUQC", "“Secret Song” couldn't be read", "Hidden Track by Nobody", "http://192.168.178.20:8080/x",
];
for (const [i, t] of texts.entries()) { await s.run(OURS, "console.warn('[moggtify] test " + "abcdefghijklmnopqrstuvwxyz"[i] + "', new Error(" + JSON.stringify(t) + "))"); }
const all = s.text() + JSON.stringify([...s.store]);
check("no names, songs, folders, codes or tokens", words.filter((w) => all.includes(w)), []);
check("every one of them was noticed", s.log().filter((l) => /^! test \w Error/.test(l)).length, texts.length);
check("what helps stays", ["https://open.spotify.com/user/…", "wss://moggtify-together.example.dev/v1/join/…", "ENOENT: <path>", "<file>.m4a couldn't be read"].map((t) => s.text().includes(t)), [true, true, true, true]);
check("a function's name and a version stay", ["getTrackNameAndDurations", "2.46.7"].map((t) => { s.M.report.note("x"); vm.runInContext("console.warn('[moggtify] keep', " + JSON.stringify(t) + ")", s.context); return s.text().includes("keep " + t); }), [true, true]);

/* ---- the report ---- */

s = start();
check("versions first", s.text().split("\n")[0], "Moggtify 1.13.0, Spotify 1.3.14.3042, Spicetify 2.46.7, Windows 11 (10.0.26300)");
check("what's switched on", ["Installed: 1.12.0", "Extras: speed", "Extensions: trashbin.js", "Apps: lyrics-plus", "Helper: runs, updates auto"].filter((l) => !s.text().split("\n").includes(l)), []);
for (let i = 0; i < 90; i++) { await s.run(PAGE + "extensions/some-long-extension-name.js", "api.play({})"); s.says(song(i, { isPaused: i % 2 === 1 })); await pass(9000); }
const card = s.M.report.card(), find = (n, test) => (n && n.kids ? (test(n) ? n : n.kids.map((k) => find(k, test)).find(Boolean)) : null);
const button = find(card, (n) => n.tag === "button");
button.attrs.onclick();
const shown = find(card, (n) => n.tag === "pre").kids[0], link = new URL(find(card, (n) => n.tag === "a").attrs.href);
check("you read all of what GitHub gets", link.searchParams.get("more"), "```text\n" + shown + "\n```");
check("the link isn't too long, also not when signing in first", [link.href.length <= 5000, encodeURIComponent(link.href).length < 8000], [true, true]);
check("the newest lines are in it", shown.split("\n").at(-1).slice(9), s.log().at(-1));
check("the form's other fields", ["template", "windows", "spotify", "moggtify"].map((k) => link.searchParams.get(k)), ["bug_report.yml", "Windows 11 (10.0.26300)", "1.3.14.3042", "1.13.0"]);
const form = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../.github/ISSUE_TEMPLATE/bug_report.yml"), "utf8");
check("the form has all of them", [...link.searchParams.keys()].filter((k) => k !== "template" && !new RegExp("^    id: " + k + "$", "m").test(form)), []);
check("and that place", form.includes("- " + link.searchParams.get("area") + "\n"));
find(card, (n) => n.tag === "button" && n.kids[0] === "Copy report").attrs.onclick();
check("copying it", s.copied, [shown]);
button.attrs.onclick();
check("closing it", [find(card, (n) => n.tag === "pre"), button.kids[0]], [undefined, "Report a problem"]);

await pass(2000);
const again = start({ store: s.store });
check("the time before a restart is in it", [again.text().includes("The time before that\n"), again.text().split("\n").at(-1).slice(9)], [true, s.log().at(-1)]);
clock.now += 3 * 864e5;
check("but not after days", start({ store: s.store }).text().includes("The time before that"), false);

const web = start({ platform: "web", agent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" });
check("in the browser", web.text().split("\n")[0].startsWith("Moggtify 1.13.0 (web), Spotify 1.3.14.3042, Linux (10.0.26300), Firefox 140"));
const bare = start({ repo: "" }).M.report.card();
find(bare, (n) => n.tag === "button").attrs.onclick();
check("a copy of Moggtify without its page on GitHub", [!!find(bare, (n) => n.tag === "a"), !!find(bare, (n) => n.kids[0] === "Copy report")], [false, true]);

console.log(bad ? `\n${bad} failed` : "\nall good");
process.exit(bad ? 1 : 0);
