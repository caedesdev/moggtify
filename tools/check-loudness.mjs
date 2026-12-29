// Checks the loudness meter (runtime/loudness.js) with the test sounds of EBU
// Tech 3341: every loudness meter has to read them right to a tenth.
//   node tools/check-loudness.mjs
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

globalThis.window = { Moggtify: { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) } };
globalThis.document = { hidden: true }; // no pauses
(0, eval)(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../runtime/loudness.js"), "utf8"));
const { loudness } = window.Moggtify;

// A tone of 1 kHz: [its peak in dB, seconds], ...
function tone(rate, channels, ...parts) {
  const data = new Float32Array(parts.reduce((n, [, sec]) => n + Math.round(sec * rate), 0));
  let at = 0;
  for (const [db, sec] of parts) {
    const peak = Math.pow(10, db / 20);
    for (let i = 0; i < Math.round(sec * rate); i++, at++) data[at] = peak * Math.sin((2 * Math.PI * 1000 * at) / rate);
  }
  return { sampleRate: rate, length: data.length, numberOfChannels: channels, getChannelData: () => data };
}

let bad = 0;
async function check(what, sound, want) {
  const got = await loudness(sound), ok = Number.isNaN(want) ? Number.isNaN(got) : Math.abs(got - want) <= 0.1;
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what + ": " + got.toFixed(2) + (ok ? "" : ", should be " + want));
}

for (const rate of [16000, 44100, 48000]) { // Listen together measures at 16000
  await check(rate + " Hz, a steady tone", tone(rate, 2, [-23, 20]), -23);
  await check(rate + " Hz, a quieter one", tone(rate, 2, [-33, 20]), -33);
  await check(rate + " Hz, quiet at the start and end", tone(rate, 2, [-36, 10], [-23, 60], [-36, 10]), -23);
  await check(rate + " Hz, nearly silent at the start and end", tone(rate, 2, [-72, 10], [-36, 10], [-23, 60], [-36, 10], [-72, 10]), -23);
  await check(rate + " Hz, louder in the middle", tone(rate, 2, [-26, 20], [-20, 20.1], [-26, 20]), -23);
}
await check("one channel sounds like the same on both sides", tone(16000, 1, [-23, 20]), -23);
await check("silence", tone(16000, 2, [-200, 5]), NaN);
await check("shorter than a block", tone(16000, 2, [-23, 0.2]), NaN);

console.log(bad ? `\n${bad} failed` : "\nall good");
process.exit(bad ? 1 : 0);
