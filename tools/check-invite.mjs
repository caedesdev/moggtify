// Checks that an invite link leads to its lobby: takes the links the invite
// page hands out (together/src/invite.js) and looks at what Moggtify
// (runtime/together.js) makes of them.
//   node tools/check-invite.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { appLink, webLink } from "../together/src/invite.js";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../runtime/together.js"), "utf8");
const CODE = "K7QM2P", SAVED = "ABC234";
let bad = 0;

// Spotify opens "spotify:app:a:b" as its page /a/b.
const pageOf = (link) => "/" + link.split(":").slice(2).join("/");

// Moggtify in a Spotify that shows the page `at`, or in a web player whose
// address ends in `hash`. `saved`: the lobby it was in before a restart.
async function start({ at = "/", hash = "", saved = "" }) {
  const seen = { joined: [], tab: "", notices: [] };
  const followers = [], store = new Map(saved ? [["moggtify:together", JSON.stringify({ code: saved, at: Date.now() })]] : []);
  const history = { location: { pathname: at }, listen: (fn) => followers.push(fn) };
  history.push = history.replace = (pathname) => { history.location = { pathname }; for (const fn of followers) fn(history.location); };
  const location = { hash, pathname: "/", search: "" };
  const node = () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, append() {}, remove() {}, setAttribute() {} });
  const window = {
    Spicetify: { Platform: { History: history } },
    history: { state: null, replaceState: (_, __, url) => { location.hash = new URL(url, "https://open.spotify.com").hash; } },
    addEventListener() {}, removeEventListener() {},
  };
  window.Moggtify = {
    el: node, icons: {}, cfg: { together: { server: "wss://lobby.test" } }, page: { path: "/moggtify" },
    hub: { addTab() {}, refresh() {}, isOpen: () => false, open: (tab) => { seen.tab = tab; } },
    toast: (text) => seen.notices.push(text), style() {}, on() {}, copy() {},
    player: { api: () => ({}) }, sleep: () => new Promise(() => {}),
  };
  vm.runInNewContext(source, {
    window, location, URL, Blob, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    document: { body: node(), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }, navigator: {},
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    WebSocket: class { constructor(url) { seen.joined.push(url.replace("wss://lobby.test/v1/join/", "")); } close() {} },
  });
  await settle();
  return { ...seen, seen, history, location };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

function check(what, got, want) {
  const a = JSON.stringify(got), ok = a === JSON.stringify(want);
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what + ": " + a);
}

const page = pageOf(appLink(CODE));
let m = await start({ at: page });
check("Spotify starts with the link", [m.joined, m.tab, m.history.location.pathname], [[CODE], "together", "/moggtify"]);

m = await start({});
check("no link, no lobby", [m.joined, m.tab], [[], ""]);
m.history.push(page);
await settle();
check("the link while Spotify is open", [m.seen.joined, m.seen.tab, m.history.location.pathname], [[CODE], "together", "/moggtify"]);

m = await start({ at: page, saved: SAVED });
check("the link counts more than the last lobby", m.joined, [CODE]);
m = await start({ saved: SAVED });
check("without one it's the last lobby", m.joined, [SAVED]);

m = await start({ hash: new URL(webLink(CODE)).hash });
check("the web player's link", [m.joined, m.tab, m.location.hash], [[CODE], "together", ""]);

m = await start({ at: "/moggtify/join/K7Q" });
check("half a link joins nothing and says so", [m.joined, m.tab, m.notices.length], [[], "together", 1]);

console.log(bad ? `\n${bad} failed` : "\nall good");
process.exit(bad ? 1 : 0);
