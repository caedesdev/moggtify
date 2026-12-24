// Checks Wheel Volume (runtime/extensions/wheelvolume.js) with the events a
// mouse, a touchpad and a finely stepped wheel send:
//   node tools/check-wheel.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let now = 1000, volume = 0, calls = 0, wheel = null, extension = null, bad = 0;

const node = () => ({ isConnected: true, style: {}, classList: { add() {}, remove() {} }, querySelector: node, append() {}, remove() {} });
vm.runInNewContext(readFileSync(join(root, "runtime/extensions/wheelvolume.js"), "utf8"), {
  Date: { now: () => now },
  setTimeout: () => 0, clearTimeout() {},
  document: { body: node() },
  window: { addEventListener: (type, fn) => { if (type === "wheel") wheel = fn; }, removeEventListener() {} },
  Moggtify: { extension: (x) => { extension = x; } },
});
extension.start({
  // Spotify keeps the volume in 65536 steps.
  M: { el: node, icons: {}, Player: { getVolume: () => volume, setVolume: (v) => { calls++; volume = Math.floor(v * 65535) / 65535; } } },
  style() {}, onDispose() {},
});

// Sends `count` events `gap` ms apart, after a pause. Returns the volume in %.
function send(from, count, event, gap = 12) {
  if (from != null) volume = from / 100;
  now += 1000; calls = 0;
  let taken = 0;
  for (let i = 0; i < count; i++) {
    now += gap;
    const e = { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, target: { closest: () => ({}) }, preventDefault() { taken++; }, stopPropagation() {}, ...event };
    if (e.wheelDeltaY === undefined) e.wheelDeltaY = -3 * e.deltaY; // what Chromium says for a touchpad
    wheel(e);
  }
  return { volume: Math.round(volume * 100), taken };
}
function check(what, got, want) {
  const ok = typeof want === "function" ? want(got) : got === want;
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what + ": " + got + (typeof got === "number" ? " %" : ""));
}

const down = { deltaY: 100, wheelDeltaY: -120 }, up = { deltaY: -100, wheelDeltaY: 120 };
check("mouse, one notch down from 60 %", send(60, 1, down).volume, 56);
check("mouse, three notches up from 60 %", send(60, 3, up, 90).volume, 72);
check("mouse, turned all the way down in one go", send(60, 20, down, 30).volume, 0);
check("mouse, three notches in one event", send(60, 1, { deltaY: 300, wheelDeltaY: -360 }).volume, 48);
check("Firefox, one notch of three lines down", send(60, 1, { deltaMode: 1, deltaY: 3, wheelDeltaY: 0 }).volume, 56);
check("fine wheel, one notch in four parts", send(60, 4, { deltaY: 25, wheelDeltaY: -30 }).volume, 56);
check("touchpad, a short swipe down from 60 %", send(60, 40, { deltaY: 6 }).volume, (v) => v >= 48 && v < 60);
check("touchpad, a hard swipe down from 60 %", send(60, 80, { deltaY: 38 }).volume, 40);
check("touchpad, a hard swipe down from 15 % isn't silent", send(15, 80, { deltaY: 38 }).volume, 4);
check("touchpad, the next one is", send(null, 80, { deltaY: 38 }).volume, 0);
check("touchpad, a hard swipe up from 20 %", send(20, 80, { deltaY: -38 }).volume, 40);
check("touchpad, sets the volume once per percent", (send(60, 80, { deltaY: 38 }), calls <= 20), true);
for (const x of [12, -12]) {
  const r = send(60, 40, { deltaX: x, wheelDeltaY: 0 });
  check("touchpad, sideways " + (x > 0 ? "right" : "left"), r.volume, 60);
  check("  and it's left to the page", r.taken, 0);
}
check("Ctrl and the wheel zoom", send(60, 5, { ...down, ctrlKey: true }).volume, 60);

console.log(bad ? "\nFAIL: " + bad : "\nAll good.");
process.exit(bad ? 1 : 0);
