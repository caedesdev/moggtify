// Checks updates from inside Spotify: the file a release carries for them, and
// how the copy on disk starts such an update (runtime/boot.js).
//
//   go run . --dump-extension dist/moggtify.js
//   go run . --dump-update dist/moggtify-runtime.js
//   node tools/check-update.mjs dist/moggtify.js dist/moggtify-runtime.js
import fs from "node:fs";
import vm from "node:vm";

const [diskFile = "dist/moggtify.js", updateFile = "dist/moggtify-runtime.js"] = process.argv.slice(2);
const disk = fs.readFileSync(diskFile, "utf8");
const update = fs.readFileSync(updateFile, "utf8");
const KEY = "moggtify:runtime", TRIES = KEY + "-tries", BAD = KEY + "-bad";
let failed = 0;
const check = (what, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok   " : "FAIL "} ${what}${ok || !more ? "" : ": " + more}`); };

/* ---- the update file ---- */

try { new vm.Script(update); check("the update file is valid JavaScript", true); } catch (e) { check("the update file is valid JavaScript", false, e.message); }
const settings = update.slice(0, update.indexOf("\n", update.indexOf("\nwindow.__MOGG_EXTENSIONS=") + 1)); // config, designs, extras
check("it carries nothing that belongs to one PC", !/"(bridge|token|rev|platform|download|page)":/.test(settings.split("\n")[1]));

const page = (storage, config) => {
  const data = new Map(Object.entries(storage));
  const ctx = vm.createContext({
    console: { error() {}, log() {}, warn() {} },
    localStorage: { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) },
  });
  ctx.window = ctx;
  if (config) ctx.__MOGG_CONFIG = config;
  return { ctx, data };
};

const own = { version: "1.0.0", platform: "windows", download: "https://example.com/Moggtify.exe", page: "/moggtify", rev: 7, bridge: { token: "secret", ports: [1] }, extras: { vibe: true, wheelvolume: false } };
{
  const { ctx } = page({}, own);
  vm.runInContext(settings, ctx);
  const c = ctx.__MOGG_CONFIG;
  check("this PC's settings stay", c.bridge.token === "secret" && c.platform === "windows" && c.rev === 7 && c.download === own.download);
  check("the chosen extras stay, new ones get their default", c.extras.vibe === true && c.extras.wheelvolume === false && c.extras.stage === false, JSON.stringify(c.extras));
  check("version and catalog are the new ones", c.version !== own.version && c.catalog.extensions.length > 0 && ctx.__MOGG_THEMES && ctx.__MOGG_EXTENSIONS.length > 0);
}

/* ---- starting it: the copy on disk up to where its own runtime begins ---- */

const from = "if(!window.Moggtify){\n";
const at = disk.indexOf(from);
check("the copy on disk looks for an update first", at > 0 && disk.indexOf(KEY) < at && disk.indexOf(from, at + 1) < 0);
const start = (storage, running) => {
  const p = page(storage);
  if (running) p.ctx.Moggtify = running;
  vm.runInContext(disk.slice(0, at) + 'if(!window.Moggtify){window.Moggtify={from:"disk"}}', p.ctx);
  return { ran: p.ctx.Moggtify && p.ctx.Moggtify.from, config: p.ctx.__MOGG_CONFIG, data: p.data };
};
const version = start({}).config.version;
const [major, minor, patch] = version.split(".").map(Number);
const next = `${major}.${minor}.${patch + 1}`, far = `${major}.${minor + 1}.0`, older = `${major}.${Math.max(0, minor - 1)}.99`;
const good = 'window.__MOGG_CONFIG=Object.assign({},window.__MOGG_CONFIG,{mark:"new"});window.Moggtify={from:"update"};';

let r = start({});
check("nothing loaded: the copy on disk runs", r.ran === "disk" && r.data.size === 0);
r = start({ [KEY]: next + "\n" + good });
check("a newer one runs instead of the copy on disk", r.ran === "update" && r.config.mark === "new" && r.data.get(TRIES) === "1");
r = start({ [KEY]: far + "\n" + good });
check("also across a minor version", r.ran === "update");
for (const v of [version, older]) {
  r = start({ [KEY]: v + "\n" + good, [TRIES]: "1" });
  check(`${v === version ? "the same version" : "an older one"} is thrown away`, r.ran === "disk" && r.data.size === 0);
}
r = start({ [KEY]: next + "\nthis is no code" });
check("damaged code: the copy on disk runs, and that version isn't tried again", r.ran === "disk" && !r.data.has(KEY) && r.data.get(BAD) === next && !r.config.mark);
r = start({ [KEY]: next + '\nwindow.__MOGG_CONFIG={mark:"broken"};throw new Error("x")' });
check("a crash while starting: the copy on disk runs with its own settings", r.ran === "disk" && r.config.version === version && r.data.get(BAD) === next);
r = start({ [KEY]: next + "\nvar nothing = 1;" });
check("code that starts nothing: the copy on disk runs", r.ran === "disk" && r.data.get(BAD) === next);
r = start({ [KEY]: next + "\n" + good, [TRIES]: "2" });
check("a third try is fine", r.ran === "update" && r.data.get(TRIES) === "3");
r = start({ [KEY]: next + "\n" + good, [TRIES]: "3" });
check("three starts that never finished: back to the copy on disk", r.ran === "disk" && !r.data.has(KEY) && r.data.get(BAD) === next);
r = start({ [KEY]: next + "\n" + good + 'throw new Error("a part of it")' });
check("one broken part doesn't stop the rest of the update", r.ran === "update" && r.data.has(KEY) && !r.data.has(BAD));
r = start({ [KEY]: next + "\n" + good }, { from: "earlier" });
check("nothing starts twice", r.ran === "earlier" && !r.data.has(TRIES));
r = start({ [KEY]: "garbage" });
check("garbage in the storage does no harm", r.ran === "disk" && !r.data.has(KEY));

console.log(failed ? `\nFAIL: ${failed}` : `\nPASS: updates from inside Spotify, ${(update.length / 1024).toFixed(0)} KB`);
process.exit(failed ? 1 : 0);
