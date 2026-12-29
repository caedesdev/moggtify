// Checks the parts of runtime/convert.js that work without a browser's
// decoders: reading MP4 files (ordinary ones, in fragments, turned, trimmed,
// cut off, broken) and bare AAC, writing WebM, and how big a picture gets.
// The whole way, from an MP4 to a WebM, is TestConvertForReal in
// src/convert_windows_test.go.
//
//   node tools/check-convert.mjs
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const at = (p) => resolve(dirname(fileURLToPath(import.meta.url)), "..", p);
globalThis.window = { Moggtify: {} };
(0, eval)(fs.readFileSync(at("runtime/convert.js"), "utf8"));
const { read, webm, sizeUp, WAYS } = window.Moggtify.convert;
const clip = fs.readFileSync(at("src/testdata/clip.mp4"));
console.warn = () => {}; // broken files are meant to be broken

let failed = 0;
const check = (what, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok   " : "FAIL "} ${what}${ok || !more ? "" : ": " + more}`); };
const open = (b) => read(new Blob([b]));
const show = (t) => (t ? JSON.stringify({ codec: t.codec, count: t.count, seconds: t.seconds, turn: t.turn, shift: t.shift, until: t.until }) : "nothing");
const near = (a, b, by = 0.06) => Math.abs(a - b) <= by;

/* ---- an ordinary MP4 ---- */

const tracks = await open(clip), video = tracks.find((t) => t.kind === "video"), audio = tracks.find((t) => t.kind === "audio");
check("an MP4 has its picture", !!video && /^avc1\.64/.test(video.codec) && video.width === 160 && video.height === 96 && video.count === 50 && near(video.seconds, 2) && video.turn === 0 && video.description.length > 10, show(video));
check("…and its sound", !!audio && audio.codec === "mp4a.40.2" && audio.rate === 48000 && audio.channels === 2 && audio.count === 94 && near(audio.seconds, 2), show(audio));
check("two pictures stand on their own", video.samples.key.filter(Boolean).length === 2 && video.samples.key[0] && video.samples.key[25]);
const sample = (b, t, i) => b.subarray(t.samples.off[i], t.samples.off[i] + t.samples.size[i]);
// In an MP4, a picture is a row of parts with their length in front.
const whole = (b, t) => t.samples.off.every((_, i) => { const s = sample(b, t, i); let p = 0; while (p + 4 <= s.length) p += 4 + s.readUInt32BE(p); return p === s.length && s.length > 4; });
check("every picture is where the table says", whole(clip, video));

/* ---- the same in fragments, written from scratch ---- */

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const box = (type, ...inside) => { const body = Buffer.concat(inside.map((x) => (typeof x === "number" ? u32(x) : typeof x === "string" ? Buffer.from(x, "latin1") : Buffer.from(x)))); return Buffer.concat([u32(8 + body.length), Buffer.from(type, "latin1"), body]); };
const grab = (type, from = 0) => { const i = clip.indexOf(type, from, "latin1") - 4; return clip.subarray(i, i + clip.readUInt32BE(i)); };
const kinds = [["vide", video], ["soun", audio]], ONE = 0x10000;
const matrix = (a = ONE, b = 0, c = 0, d = ONE) => [a, b, 0, c, d, 0, 0, 0, 0x40000000];
const trackOf = ([kind, t], id, { turn = matrix(), edits = null } = {}) => box("trak",
  box("tkhd", 7, 0, 0, id, 0, 0, 0, 0, 0, 0, ...turn, (t.width || 0) << 16, (t.height || 0) << 16),
  ...(edits ? [box("edts", box("elst", 0, edits.length, ...edits.flatMap(([long, from]) => [long, from, ONE])))] : []),
  box("mdia", box("mdhd", 0, 0, 0, t.scale, 0, 0), box("hdlr", 0, 0, kind, 0, 0, 0, "x\0"),
    box("minf", box("stbl", grab("stsd", clip.indexOf(kind, 0, "latin1")), box("stts", 0, 0), box("stsc", 0, 0), box("stsz", 0, 0, 0), box("stco", 0, 0)))));
function fragments(how = []) {
  const out = [box("ftyp", "iso5", 0, "iso5"), box("moov", box("mvhd", 0, 0, 0, 1000, 0), ...kinds.map((k, i) => trackOf(k, i + 1, how[i])), box("mvex", ...kinds.map((_, i) => box("trex", 0, i + 1, 1, 0, 0, 0x01010000))))];
  for (const [k, [, t]] of kinds.entries()) {
    for (let from = 0; from < t.count; from += 20) {
      const n = Math.min(20, t.count - from), s = t.samples, rows = [];
      for (let i = from; i < from + n; i++) rows.push((s.dts[i + 1] ?? 2 * s.dts[i] - s.dts[i - 1]) - s.dts[i], s.size[i], s.key[i] ? 0x02000000 : 0x01010000, s.cts[i] - s.dts[i]);
      const moof = (off) => box("moof", box("mfhd", 0, 1), box("traf", box("tfhd", 0x00020000, k + 1), box("tfdt", 0, s.dts[from]), box("trun", 0x01000f01, n, off, ...rows)));
      out.push(moof(moof(0).length + 8), box("mdat", ...Array.from({ length: n }, (_, i) => sample(clip, t, from + i))));
    }
  }
  return Buffer.concat(out);
}
const inPieces = fragments(), got = await open(inPieces);
for (const [name, t] of [["picture", video], ["sound", audio]]) {
  const f = got.find((x) => x.kind === t.kind);
  check(`in fragments: the ${name} is the same`, !!f && f.count === t.count && f.codec === t.codec && near(f.seconds, t.seconds) && t.samples.off.every((_, i) => sample(clip, t, i).equals(sample(inPieces, f, i)) && f.samples.cts[i] === t.samples.cts[i] && f.samples.key[i] === t.samples.key[i]), show(f));
}

/* ---- turned, trimmed, cut off ---- */

for (const [turn, m] of [[90, matrix(0, ONE, -ONE, 0)], [180, matrix(-ONE, 0, 0, -ONE)], [270, matrix(0, -ONE, ONE, 0)]]) {
  const [v] = await open(fragments([{ turn: m }]));
  check(`filmed sideways: ${turn} degrees`, v.turn === turn, show(v));
}
let [v, a] = await open(fragments([{ edits: [[1500, 0.25 * video.scale]] }, { edits: [[300, -1], [1200, 1024]] }]));
check("trimmed: starts later and ends sooner", near(v.shift, -0.25, 0.001) && near(v.until, 1.55, 0.01), show(v));
check("a pause first, and what the encoder put in front is skipped", near(a.shift, 0.3 - 1024 / 48000, 0.001) && near(a.until, 1.55, 0.01), show(a));
const half = await open(inPieces.subarray(0, Math.floor(inPieces.length * 0.45)));
check("cut off: what's there is what there is", half.length === 2 && half[0].count + half[1].count < 144 && half.every((t) => t.samples.off.slice(0, t.count).every((o, i) => o + t.samples.size[i] <= inPieces.length * 0.45)), half.map(show).join(" "));

/* ---- bare AAC ---- */

const adts = Buffer.concat(audio.samples.off.map((_, i) => { const s = sample(clip, audio, i), n = s.length + 7; return Buffer.concat([Buffer.from([0xff, 0xf1, (1 << 6) | (3 << 2), (2 << 6) | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc]), s]); }));
const [bare] = await open(adts), [tagged] = await open(Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 20]), Buffer.alloc(20), adts]));
check("an .aac file", bare.count === audio.count && bare.codec === "mp4a.40.2" && bare.rate === 48000 && bare.channels === 2 && Buffer.from(bare.description).equals(Buffer.from(audio.description).subarray(0, 2)) && sample(adts, bare, 40).equals(sample(clip, audio, 40)), show(bare));
check("…with a tag in front", tagged.count === audio.count && tagged.codec === bare.codec, show(tagged));

/* ---- broken ones: an error, and soon ---- */

let seed = 11;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const noise = Buffer.from(Array.from({ length: 200000 }, () => Math.floor(random() * 256)));
const broken = { "an empty file": Buffer.alloc(0), noise, "a header without an end": clip.subarray(0, clip.indexOf("stsd", 0, "latin1") + 30), "boxes without a size": Buffer.concat([clip.subarray(0, 24), Buffer.alloc(5000)]), "text": Buffer.from("this is not a video ".repeat(500)) };
for (const [what, b] of Object.entries(broken)) {
  const from = performance.now(), r = await open(b).then((t) => "read " + t.length, (e) => (e instanceof Error && e.message ? "" : "no reason"));
  check(what + " ends in an error", r === "" && performance.now() - from < 1500, r + " " + Math.round(performance.now() - from) + " ms");
}
let worst = 0;
for (let i = 0; i < 150; i++) { // damaged anywhere in the header: it may work or not, but it ends
  const b = Buffer.from(clip), moov = b.indexOf("moov", 0, "latin1");
  for (let k = 0; k < 6; k++) b[moov + Math.floor(random() * 2500)] = Math.floor(random() * 256);
  const from = performance.now();
  await open(b).catch(() => {});
  worst = Math.max(worst, performance.now() - from);
}
check("a damaged header never takes long", worst < 3000, Math.round(worst) + " ms");

/* ---- WebM ---- */

const head = Buffer.from("4f707573486561640102380180bb0000000000", "hex"), put = (ts, key, n) => ({ ts, key, data: new Uint8Array(n).fill(key ? 1 : 2) });
const pictures = Array.from({ length: 300 }, (_, i) => put(Math.round(i * 1e6 / 30), i % 120 === 0, 100 + i)), sounds = Array.from({ length: 500 }, (_, i) => put(i * 20000 - 6500, true, 60));
const file = Buffer.from(await webm({ id: "V_VP8", width: 854, height: 480, colour: { matrix: "smpte170m", transfer: "bt709", primaries: "bt709", fullRange: false }, chunks: pictures }, { head, chunks: sounds }, 10).arrayBuffer());
function* elements(b, from, to) {
  for (let p = from; p < to;) {
    let w = 1; while (!(b[p] & (0x80 >> (w - 1)))) w++;
    const id = b.readUIntBE(p, w); p += w;
    w = 1; while (!(b[p] & (0x80 >> (w - 1)))) w++;
    let n = b[p] & (0xff >> w); for (let i = 1; i < w; i++) n = n * 256 + b[p + i];
    p += w;
    yield { id, at: p, end: p + n, from: p - w };
    p += n;
  }
}
const number = (e) => (e.end - e.at > 6 ? Number(file.readBigUInt64BE(e.at)) : file.readUIntBE(e.at, e.end - e.at));
const kids = (e, id) => [...elements(file, e.at, e.end)].filter((x) => x.id === id);
const inside = (e, ...ids) => ids.reduce((x, id) => x && kids(x, id)[0], e);
const top = [...elements(file, 0, file.length)], seg = top[1], names = [...elements(file, seg.at, seg.end)].map((e) => e.id);
check("a WebM: all of it adds up", top.length === 2 && top[0].id === 0x1a45dfa3 && seg.id === 0x18538067 && seg.end === file.length && names.slice(0, 3).join() === [0x1549a966, 0x1654ae6b, 0x1c53bb6b].join() && names.slice(3).every((n) => n === 0x1f43b675), names.map((n) => n.toString(16)).join(" "));
check("it's ten seconds long", file.readDoubleBE(inside(seg, 0x1549a966, 0x4489).at) === 10000);
const screen = inside(seg, 0x1654ae6b, 0xae, 0xe0), dye = inside(screen, 0x55b0);
check("the picture's size and colours", number(inside(screen, 0xb0)) === 854 && number(inside(screen, 0xba)) === 480 && number(inside(dye, 0x55b1)) === 6 && number(inside(dye, 0x55b9)) === 1 && number(inside(dye, 0x55ba)) === 1 && number(inside(dye, 0x55bb)) === 1);
const clusters = kids(seg, 0x1f43b675), blocks = clusters.flatMap((c) => kids(c, 0xa3).map((b) => ({ n: file[b.at] & 127, t: number(inside(c, 0xe7)) + file.readInt16BE(b.at + 1), key: !!(file[b.at + 3] & 0x80), size: b.end - b.at - 4 })));
const seen = blocks.filter((b) => b.n === 1), heard = blocks.filter((b) => b.n === 2);
check("every picture and all the sound, in order", seen.length === 300 && heard.length === 500 && seen.every((b, i) => b.size === 100 + i && Math.abs(b.t - i * 1000 / 30) <= 1 && b.key === (i % 120 === 0)) && blocks.every((b, i) => !i || b.t >= blocks[i - 1].t));
const cues = kids(inside(seg, 0x1c53bb6b), 0xbb).map((c) => ({ t: number(inside(c, 0xb3)), at: number(inside(c, 0xb7, 0xf1)) }));
check("a jump lands on a picture that stands on its own", cues.length === 3 && cues.every((c, i) => { const to = [...elements(file, seg.at + c.at, seg.end)][0]; return c.t === i * 4000 && to.id === 0x1f43b675 && number(inside(to, 0xe7)) === c.t; }), JSON.stringify(cues));

/* ---- how big the picture gets ---- */

const hd = (seconds, more) => ({ width: 1920, height: 1080, wide: 1, turn: 0, count: 30 * seconds, length: seconds, scale: 1, ...more });
const [av1, vp8] = WAYS, bits = (minutes) => 40 * 1048576 * 0.9 * 8 / (minutes * 60) - 134000, tall = (way, minutes, more) => { const s = sizeUp(hd(minutes * 60, more), way, bits(minutes)); return s; };
check("a song's video has 720 lines", tall(av1, 4).height === 720 && tall(av1, 4).width === 1280 && tall(vp8, 3).height === 720, JSON.stringify([tall(av1, 4), tall(vp8, 3)]));
check("a longer one gets smaller, step by step", [4, 8, 12, 20].map((m) => tall(vp8, m).height).every((h, i, all) => !i || h < all[i - 1] || h === 270), JSON.stringify([4, 8, 12, 20].map((m) => tall(vp8, m).height)));
check("it never takes more bits than there are", [1, 4, 8, 12, 20].every((m) => [av1, vp8].every((w) => tall(w, m).bitrate <= Math.ceil(bits(m)))));
check("turned: higher than wide", tall(av1, 2, { turn: 90 }).width === 720 && tall(av1, 2, { turn: 90 }).height === 1280);
check("a small picture isn't blown up", tall(av1, 1, { width: 480, height: 360 }).height === 360);
check("pixels that aren't square", tall(av1, 1, { width: 720, height: 576, wide: 64 / 45 }).width === 1024);

/* ---- the window's page ---- */

const html = fs.readFileSync(at("runtime/convert.html"), "utf8"), go = fs.readFileSync(at("src/convert_windows.go"), "utf8");
for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) check(`the page finds ${src}`, fs.existsSync(at("runtime/" + src)) && go.includes(`"${src}"`));
for (const [, to] of html.matchAll(/(?:fetch|post)\("([a-z]+)/g)) check(`the helper knows "${to}"`, go.includes(`case "${to}":`));

console.log(failed ? `\n${failed} failed` : "\nall good");
process.exit(failed ? 1 : 0);
