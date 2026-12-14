// Checks Moggtify Web: the userscript's metadata, and that the loader and the
// runtime inside it are valid JavaScript (compiled, not run).
//   go run . --dump-userscript dist/moggtify.user.js
//   node tools/check-userscript.mjs dist/moggtify.user.js
import { readFileSync } from "node:fs";
import vm from "node:vm";

const file = process.argv[2] || "dist/moggtify.user.js";
const fail = (msg) => { console.error("FAIL " + file + ": " + msg); process.exit(1); };
const s = readFileSync(file, "utf8");

const block = /^\/\/ ==UserScript==\n([\s\S]*?)\n\/\/ ==\/UserScript==\n/.exec(s);
if (!block) fail("no metadata block at the top");
const meta = {};
for (const line of block[1].split("\n")) {
  const m = /^\/\/ @([\w-]+)(?:\s+(.*))?$/.exec(line);
  if (!m) fail("odd metadata line: " + line);
  (meta[m[1]] = meta[m[1]] || []).push(m[2] || "");
}
for (const key of ["name", "version", "match", "grant", "updateURL", "downloadURL"]) {
  if (!meta[key]) fail("missing @" + key);
}
if (!/^\d+\.\d+\.\d+$/.test(meta.version[0])) fail("@version isn't x.y.z: " + meta.version[0]);

try { new vm.Script(s, { filename: file }); } catch (e) { fail("loader: " + e.message); }
const inner = /var CODE = (".*?");\n  var KEY/s.exec(s);
if (!inner) fail("no runtime inside");
let code;
try { code = JSON.parse(inner[1]); } catch (e) { fail("runtime string: " + e.message); }
try { new vm.Script(code, { filename: "moggtify-web-runtime.js" }); } catch (e) { fail("runtime: " + e.message); }

console.log(`PASS ${file}: Moggtify Web ${meta.version[0]}, ${Math.round(s.length / 1024)} KB`);
