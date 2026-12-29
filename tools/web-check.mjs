// Tries Moggtify Web on open.spotify.com in a headless Edge or Chrome with a
// temporary profile. The userscript goes in at document start, the way a
// userscript manager does it; then the Hub, a design and (optionally) a lobby
// are tested. No login, nothing is played.
//
//   node tools/web-check.mjs dist/moggtify.user.js [--isolated] [--lobby] [--out dist/web-check]
//
// --isolated  runs the userscript in a separate world, like a manager's
//             sandbox, so only the loader's own way into the page can work.
// --lobby     starts a lobby on the real lobby server, sends a song and a
//             queue entry through Spotify's player API, then leaves.
// MOGG_BROWSER=<path> picks the browser.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--out") || "dist/moggtify.user.js";
const isolated = args.includes("--isolated");
const lobby = args.includes("--lobby");
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : "dist/web-check";
const browser = [process.env.MOGG_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
if (!browser) { console.error("No Edge or Chrome found. Set MOGG_BROWSER to its path."); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "moggtify-web-check-"));
mkdirSync(out, { recursive: true });
const proc = spawn(browser, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1400,900",
  "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "--lang=en-US",
  // a normal user agent: some pages treat "Headless" ones differently
  "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  "about:blank"], { stdio: "ignore" });

let ws, seq = 0, failed = 0;
const pending = new Map(), errors = [], warnings = [];
const ok = (cond, what, detail) => {
  console.log((cond ? "ok    " : "FAIL  ") + what + (detail !== undefined ? ": " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""));
  if (!cond) failed++;
  return cond;
};
const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => {
  const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return m.result?.result?.value ?? null;
};
const shot = async (name) => {
  const m = await send("Page.captureScreenshot", { format: "png" });
  if (m.result) writeFileSync(join(out, name + ".png"), Buffer.from(m.result.data, "base64"));
};
const panel = (n) => ev(`(() => { const p = document.querySelector(".mogg-panel"); return p ? p.innerText.replace(/\\s+/g, " ").slice(0, ${n}) : ""; })()`);
const press = (re) => ev(`(() => { const b = [...document.querySelectorAll(".mogg-ui button")].find((x) => ${re}.test(x.textContent.trim())); if (b) b.click(); return !!b; })()`);

async function run() {
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = +readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { await sleep(100); }
  }
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page"); } catch { /* not up yet */ }
    if (!page) await sleep(200);
  }
  if (!ok(!!page, "browser started", browser)) return;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
      (m.params.type === "error" ? errors : warnings).push(m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 400));
    }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  await send("Runtime.enable");
  await send("Page.enable");
  const source = readFileSync(file, "utf8");
  await send("Page.addScriptToEvaluateOnNewDocument", isolated ? { source, worldName: "userscript-sandbox" } : { source });
  await send("Page.navigate", { url: "https://open.spotify.com/" });

  let version = null;
  for (let i = 0; i < 80 && !version; i++) { await sleep(500); version = await ev(`document.documentElement.getAttribute("data-moggtify")`); }
  if (!ok(!!version, "Moggtify started" + (isolated ? " (from a sandbox)" : ""), version || "not within 40 s")) { await shot("0-failed"); return; }
  await sleep(4000); // extras start, the button finds the top bar
  await ev(`(() => { const b = document.getElementById("onetrust-reject-all-handler"); if (b) b.click(); })()`); // cookie banner: reject all
  await sleep(600);
  const f = await ev(`(() => { const S = window.Spicetify, b = document.querySelector(".mogg-web-btn");
    const lists = S && S.Platform.RootlistAPI;
    return { player: !!(S && S.Platform.PlayerAPI), history: !!(S && S.Platform.History), lists: !!lists && typeof lists.getContents === "function", gql: S ? Object.keys(S.GraphQL.Definitions).length : 0,
      button: b ? (b.classList.contains("floating") ? "floating" : "top bar") : "" }; })()`);
  ok(f.player && f.history, "Spotify's player and history found");
  ok(f.lists, "Spotify's playlists found");
  ok(f.gql > 0, "GraphQL queries found", String(f.gql));
  ok(f.button === "top bar", "Moggtify button in the top bar", f.button || "missing");
  await shot("1-home");

  await ev(`document.querySelector(".mogg-web-btn") && document.querySelector(".mogg-web-btn").click()`);
  await sleep(900);
  const tabs = await ev(`[...document.querySelectorAll(".mogg-hubview .mogg-tab")].map((t) => t.textContent)`) || [];
  ok(tabs.includes("Designs") && tabs.includes("Together") && !tabs.includes("Marketplace"), "Hub opens, without the Marketplace", tabs.join(", "));
  await shot("2-hub");
  const bg = () => ev(`getComputedStyle(document.querySelector(".encore-dark-theme") || document.body).getPropertyValue("--background-base").trim()`);
  const before = await bg();
  const picked = await ev(`(() => { const b = [...document.querySelectorAll(".mogg-design")].find((x) => x.getAttribute("aria-pressed") !== "true"); if (b) b.click(); return b ? b.title : ""; })()`);
  await sleep(900);
  const after = await bg();
  ok(!!picked && before !== after, "a design recolors the page", `${before} → ${after}`);
  await ev(`window.Moggtify.hub.close()`);
  await sleep(600);
  await shot("3-design");
  await ev(`window.Moggtify.hub.open("designs")`); // back to Spotify's own colors for the next run
  await ev(`(() => { const b = document.querySelector(".mogg-design"); if (b) b.click(); })()`);

  if (lobby) {
    await ev(`window.Moggtify.hub.open("together")`);
    await sleep(700);
    await press("/^start lobby/i");
    let code = "";
    for (let i = 0; i < 20 && !code; i++) { await sleep(500); code = (/LOBBY CODE (\S+)/i.exec(await panel(80)) || [])[1] || ""; }
    if (ok(!!code, "lobby started", code || "no code")) {
      // One after the other, like a person: an add into an empty lobby starts right away.
      await ev(`Spicetify.Platform.PlayerAPI.play({ uri: "spotify:track:4cOdK2wGLETKBW3PvgPWqT" }, {}, {}), 0`);
      let text = "";
      for (let i = 0; i < 16 && !/Never Gonna Give You Up/.test(text); i++) { await sleep(500); text = await panel(400); }
      ok(/Never Gonna Give You Up/.test(text), "a song played in Spotify goes to the lobby");
      await ev(`Spicetify.Platform.PlayerAPI.addToQueue([{ uri: "spotify:track:3n3Ppam7vgaVa1iaRUc9Lp" }]), 0`);
      for (let i = 0; i < 16 && !/Mr\. Brightside/.test(text); i++) { await sleep(500); text = await panel(400); }
      ok(/Mr\. Brightside/.test(text), "Add to queue goes to the lobby");
      await shot("4-lobby");
      await press("/^leave$/i");
      await sleep(1000);
      ok(/start a lobby/i.test(await panel(200)), "left the lobby");
    }
  }
  const ours = errors.filter((e) => /mogg/i.test(e));
  ok(!ours.length, "no Moggtify errors in the console", ours.slice(0, 3).join(" | ") || undefined);
  const notes = warnings.filter((w) => /mogg/i.test(w));
  if (failed && notes.length) console.log("\nMoggtify warnings:\n  " + notes.slice(0, 12).join("\n  "));
}

try { await run(); } catch (e) { ok(false, "run", e.message); }
finally {
  try { ws && ws.close(); } catch { /* closed */ }
  proc.kill();
  await sleep(700);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may hold it a moment longer */ }
}
console.log(failed ? `\n${failed} check(s) failed. Screenshots: ${out}` : `\nPASS – screenshots: ${out}`);
process.exit(failed ? 1 : 0);
