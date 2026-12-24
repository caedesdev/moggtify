// Checks how Moggtify reads title, artist and cover from audio files
// (runtime/tags.js), with small files made up here: every kind of tag, and
// broken ones, which must neither throw nor take long.
//
//   node tools/check-tags.mjs
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

globalThis.window = { Moggtify: {} };
(0, eval)(fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../runtime/tags.js"), "utf8"));
const read = globalThis.window.Moggtify.readTags;

let failed = 0;
const check = (what, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok   " : "FAIL "} ${what}${ok || !more ? "" : ": " + more}`); };
async function expect(what, bytes, title, artist, cover) {
  const got = await read(new Blob([bytes])), pic = got.cover ? Buffer.from(await got.cover.arrayBuffer()) : null;
  const same = got.title === title && got.artist === artist && (cover ? !!pic && pic.equals(cover) : !pic);
  check(what, same, JSON.stringify({ title: got.title, artist: got.artist, cover: pic && pic.length + " bytes" }));
}

/* ---- building blocks ---- */

const cat = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));
const be32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
const le32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const be24 = (v) => be32(v).subarray(1);
const u28 = (v) => [(v >> 21) & 127, (v >> 14) & 127, (v >> 7) & 127, v & 127];
const wide = (s) => cat([0xff, 0xfe], Buffer.from(s, "utf16le"));
// Looks like a JPEG, with the bytes that make trouble in tags.
let seed = 7;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const jpeg = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = Math.floor(random() * 224); b.set([0xff, 0xd8, 0xff, 0xe0], 0); for (let i = 40; i + 1 < n; i += 97) b.set([0xff, 0x00], i); return b; };
const front = jpeg(3000), back = jpeg(900), big = jpeg(700_000);
const music = Buffer.alloc(400, 0x55);

/* ---- MP3 ---- */

const unsync = (b) => { const out = []; for (let i = 0; i < b.length; i++) { out.push(b[i]); if (b[i] === 255 && (b[i + 1] === 0 || b[i + 1] >= 224 || i + 1 === b.length)) out.push(0); } return Buffer.from(out); };
const frame3 = (id, body, flags = 0) => cat(id, be32(body.length), [0, flags], body);
const frame4 = (id, body, flags = 0) => cat(id, u28(body.length), [0, flags], body);
const frame2 = (id, body) => cat(id, be24(body.length), body);
const id3 = (version, frames, flags = 0) => { const body = cat(...frames, Buffer.alloc(50)); return cat("ID3", [version, 0, flags], u28(body.length), body, music); };
const apic = (kind, pic, how = 0, note = "") => cat([how], "image/jpeg\0", [kind], how === 1 ? cat(wide(note), [0, 0]) : note + "\0", pic);

await expect("MP3, ID3 2.3", id3(3, [frame3("TIT2", cat([0], "Caf\xe9")), frame3("TPE1", cat([1], wide("Björk ✦"))), frame3("APIC", apic(3, front, 1, "Cover é"))]), "Café", "Björk ✦", front);
await expect("MP3, ID3 2.4 with two artists", id3(4, [frame4("TPE1", cat([3], "A\0B")), frame4("TIT2", cat([3], Buffer.from("Söng ✦\0"))), frame4("APIC", apic(3, front, 3, "x"))]), "Söng ✦", "A, B", front);
await expect("MP3, ID3 2.2", id3(2, [frame2("TT2", cat([0], "Old")), frame2("TP1", cat([0], "Older")), frame2("PIC", cat([0], "JPG", [3], "\0", front))]), "Old", "Older", front);
await expect("the front cover wins", id3(3, [frame3("APIC", apic(4, back)), frame3("APIC", apic(3, front)), frame3("APIC", apic(3, back)), frame3("TIT2", cat([0], "T"))]), "T", "", front);
await expect("any picture is better than none", id3(3, [frame3("APIC", apic(0, back)), frame3("TIT2", cat([0], "T"))]), "T", "", back);
{
  const frames = unsync(cat(frame3("TIT2", cat([1], wide("Ünsync"))), frame3("APIC", apic(3, front)), Buffer.alloc(50)));
  await expect("zeros after every 255, the whole tag", cat("ID3", [3, 0, 0x80], u28(frames.length), frames, music), "Ünsync", "", front);
}
await expect("zeros after every 255, one entry", id3(4, [frame4("APIC", cat(u28(apic(3, front).length), unsync(apic(3, front))), 3), frame4("TIT2", cat([3], "After"))]), "After", "", front);
await expect("it says zeros, but there are none", id3(4, [frame4("APIC", apic(3, front), 2), frame4("TIT2", cat([3], "After"))]), "After", "", front);
await expect("ID3 2.4 with the sizes of 2.3", id3(4, [frame3("APIC", apic(3, front)), frame3("TIT2", cat([3], "After"))]), "After", "", front);
await expect("no tags", music, "", "", null);

/* ---- FLAC and Ogg ---- */

const lines = (...list) => cat(le32(4), "test", le32(list.length), ...list.map((s) => cat(le32(Buffer.byteLength(s)), Buffer.from(s))));
const pic = (kind, data) => cat(be32(kind), be32(10), "image/jpeg", be32(3), "abc", be32(1), be32(1), be32(24), be32(0), be32(data.length), data);
const flac = (...blocks) => cat("fLaC", ...blocks.map(([type, body], i) => cat([type | (i === blocks.length - 1 ? 128 : 0)], be24(body.length), body)), music);
const info = [0, Buffer.alloc(34)], words = [4, lines("TITLE=Flac Song", "artist=Flac Ärtist", "ALBUM=x")];
await expect("FLAC", flac(info, words, [6, pic(3, front)]), "Flac Song", "Flac Ärtist", front);
await expect("FLAC, a big cover before the names", flac(info, [6, pic(3, big)], [1, Buffer.alloc(8192)], words), "Flac Song", "Flac Ärtist", big);
await expect("FLAC behind an ID3 tag", cat(id3(3, [frame3("TIT2", cat([0], "First"))]).subarray(0, -music.length), flac(info, words, [6, pic(3, front)])), "First", "Flac Ärtist", front);

const page = (flags, body, open) => { const lace = [...Array(Math.floor(body.length / 255)).fill(255), ...(open ? [] : [body.length % 255])]; return cat("OggS", [0, flags], Buffer.alloc(20), [lace.length], lace, body); };
const ogg = (head, tags) => { const pages = [page(2, head)]; for (let i = 0; ; i += 65025) { const part = tags.subarray(i, i + 65025), open = part.length === 65025; pages.push(page(i ? 1 : 0, part, open)); if (!open) break; } return cat(...pages, page(4, music)); };
const inline = (data) => "METADATA_BLOCK_PICTURE=" + pic(3, data).toString("base64");
await expect("Ogg Opus", ogg(cat("OpusHead", Buffer.alloc(11)), cat("OpusTags", lines("title=Opus", "ARTIST=O", inline(front)))), "Opus", "O", front);
await expect("Ogg Vorbis, the cover goes over many pages", ogg(cat([1], "vorbis", Buffer.alloc(23)), cat([3], "vorbis", lines("TITLE=Vorbis", inline(big), "ARTIST=V"))), "Vorbis", "V", big);
{
  let tags = cat("OpusTags", lines("TITLE=Exact"));
  tags = cat(tags, Buffer.alloc(65025 - tags.length)); // ends right at the end of a page
  await expect("Ogg, a full page of comments", ogg(cat("OpusHead", Buffer.alloc(11)), tags), "Exact", "", null);
}

/* ---- M4A and WAV ---- */

const box = (name, ...body) => { const b = cat(...body); return cat(be32(b.length + 8), name, b); };
const value = (name, type, data) => box(name, box("data", be32(type), be32(0), data));
const ilst = box("ilst", value("\xa9nam", 1, Buffer.from("Äpple")), value("\xa9ART", 1, "Someone"), box("----", box("mean", "x")), value("covr", 13, front));
const moov = (meta) => box("moov", box("mvhd", Buffer.alloc(100)), box("trak", Buffer.alloc(300)), box("udta", meta));
const ftyp = box("ftyp", "M4A ", be32(0)), hdlr = box("hdlr", Buffer.alloc(25));
await expect("M4A", cat(ftyp, moov(box("meta", be32(0), hdlr, ilst)), box("mdat", music)), "Äpple", "Someone", front);
await expect("M4A, the tags at the end, a big box before", cat(ftyp, be32(1), "mdat", be32(0), be32(16 + music.length), music, moov(box("meta", hdlr, ilst))), "Äpple", "Someone", front);
const chunk = (name, body) => cat(name, le32(body.length), body, body.length & 1 ? [0] : []);
const tag = id3(3, [frame3("TIT2", cat([0], "Wave")), frame3("APIC", apic(3, front))]);
await expect("WAV with an ID3 tag", cat("RIFF", le32(0), "WAVE", chunk("fmt ", Buffer.alloc(16)), chunk("data", Buffer.alloc(1001)), chunk("id3 ", tag)), "Wave", "", front);

/* ---- broken files ---- */

const samples = [
  id3(3, [frame3("TIT2", cat([1], wide("x"))), frame3("APIC", apic(3, back, 1, "y"))]), id3(4, [frame4("APIC", unsync(apic(3, back)), 2), frame4("TIT2", cat([3], "z"))]), id3(2, [frame2("PIC", cat([0], "JPG", [3], "\0", back))]),
  flac(info, words, [6, pic(3, back)]), ogg(cat("OpusHead", Buffer.alloc(11)), cat("OpusTags", lines("TITLE=t", inline(back)))),
  cat(ftyp, moov(box("meta", be32(0), hdlr, ilst))), cat("RIFF", le32(0), "WAVE", chunk("id3 ", tag)),
];
let runs = 0, slowest = 0, wrong = "";
const attempt = async (bytes) => {
  const t = performance.now();
  try { const r = await read(new Blob([bytes])); if (typeof r.title !== "string" || typeof r.artist !== "string") wrong = "not text"; } catch (e) { wrong = String(e); }
  slowest = Math.max(slowest, performance.now() - t);
  runs++;
};
for (const s of samples) {
  for (let i = 0; i < 60; i++) await attempt(s.subarray(0, Math.floor(random() * s.length)));
  for (let i = 0; i < 250; i++) { const b = Buffer.from(s); for (let k = 0; k < 6; k++) b[Math.floor(random() * Math.min(b.length, 400))] = [0, 255, 127, 128, Math.floor(random() * 256)][Math.floor(random() * 5)]; await attempt(b); }
}
check(`${runs} broken files are no problem`, !wrong, wrong);
// Nothing but empty entries, millions of them.
await attempt(cat("ID3", [3, 0, 0], u28(15 << 20), Buffer.alloc(15 << 20, frame3("TXXX", Buffer.alloc(0)))));
await attempt(cat(ftyp, Buffer.alloc(15 << 20, box("free"))));
await attempt(cat("fLaC", Buffer.alloc(1 << 20)));
check("none of them takes long", slowest < 1500 && !wrong, Math.round(slowest) + " ms");

console.log(failed ? `\n${failed} failed` : "\nAll good.");
process.exit(failed ? 1 : 0);
