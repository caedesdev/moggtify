/*!
 * Moggtify – makes files playable in Spotify
 * Spotify's browser has no H.264, HEVC or AAC, so nearly every MP4, MOV and
 * M4A file stays silent in a lobby. This turns them into something it plays:
 * WebM with AV1 or VP8 and Opus, or an Ogg file with Opus where there's no
 * picture. It runs in a window of the helper that nobody sees (convert.html,
 * src/convert_windows.go): Edge's engine can read what Spotify's can't.
 *
 *   const { blob, note } = await Moggtify.convert(file, { most, progress });
 *
 * file: a Blob, or something with a Blob's size and slice(). most: how many
 * bytes may come out. note: "no-picture", "too-long" (both: just the sound),
 * "no-sound" or "". Files come from other people: a broken one ends in an
 * error, not in an endless loop.
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.convert) return;

  const PICTURE_MAX = 20 * 60;       // seconds: a longer video would look too bad in so few bytes
  const SOUND_MAX = 3 * 3600;        // …and this much sound still fits
  const TALL = [720, 576, 480, 360, 270]; // the shorter side of the picture, the first that gets enough bits
  const APART = 28300;               // µs between two pictures: 30 a second at most
  const KEY_EVERY = 4e6;             // µs between pictures that stand on their own, for jumping
  const READ = 8 * 1024 * 1024;      // read this much at once
  const HEADER_MAX = 96 * 1024 * 1024;
  const STUCK = 20000;               // ms without anything coming out: it won't go on
  const SAMPLES_MAX = 4e6;

  /* ------------------------------------------------------------------ */
  /* Reading: MP4, MOV, M4A and bare AAC                                 */
  /* ------------------------------------------------------------------ */
  // A track: { kind, codec, description, scale, … } and for each sample where
  // it is in the file (off, size), when it's decoded and shown (dts, cts, in
  // the track's own time scale) and whether it stands on its own (key).

  const view = async (file, at, n) => new DataView(await file.slice(at, Math.min(file.size, at + n)).arrayBuffer());
  const word = (v, at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  const big = (v, at) => Number(v.getBigUint64(at));
  const copy = (v, at, end) => new Uint8Array(v.buffer.slice(v.byteOffset + at, v.byteOffset + end));

  // The boxes between two places: { type, at, end } of what's inside each.
  function* boxes(v, at, end) {
    while (at + 8 <= end) {
      let size = v.getUint32(at), head = 8;
      if (size === 1) { size = big(v, at + 8); head = 16; } else if (size === 0) size = end - at;
      if (size < head || at + size > end) return;
      yield { type: word(v, at + 4), at: at + head, end: at + size };
      at += size;
    }
  }
  function find(v, box, ...path) {
    for (const type of path) {
      let hit = null;
      for (const b of boxes(v, box.at, box.end)) if (b.type === type) { hit = b; break; }
      if (!hit) return null;
      box = hit;
    }
    return box;
  }

  async function readMP4(file) {
    let moov = null;
    const parts = [];
    for (let at = 0, n = 0; at + 16 <= file.size && n < 200000; n++) {
      const v = await view(file, at, 16);
      let size = v.getUint32(0), head = 8;
      const type = word(v, 4);
      if (size === 1) { size = big(v, 8); head = 16; } else if (size === 0) size = file.size - at;
      if (size < head) break;
      if (type === "moov" || type === "moof") {
        if (size > HEADER_MAX) throw new Error("it's damaged");
        const box = { at, v: await view(file, at + head, size - head) };
        if (type === "moof") parts.push(box);
        else if (!moov) moov = box.v;
      }
      at += size;
    }
    if (!moov) throw new Error("it's damaged or not complete");
    const all = { at: 0, end: moov.byteLength }, movie = find(moov, all, "mvhd");
    const movieScale = movie ? moov.getUint32(movie.at + (moov.getUint8(movie.at) ? 20 : 12)) : 1000;
    const tracks = [];
    for (const b of boxes(moov, 0, moov.byteLength)) {
      if (b.type !== "trak") continue;
      try { const t = readTrack(moov, b, movieScale); if (t) tracks.push(t); } catch (e) { console.warn("[moggtify] track", e); }
    }
    if (parts.length) readFragments(moov, tracks, parts);
    for (const t of tracks) {
      const s = t.samples;
      t.count = s.off.length;
      for (let i = 0; i < t.count; i++) if (s.off[i] + s.size[i] > file.size) t.count = i; // the file was cut off here
      t.length = 0;
      for (let i = 0; i < t.count; i++) t.length = Math.max(t.length, s.cts[i] + (i + 1 < t.count ? s.dts[i + 1] - s.dts[i] : i ? s.dts[i] - s.dts[i - 1] : 0));
      t.seconds = Math.min(t.until, t.length / t.scale + t.shift);
    }
    return tracks.filter((t) => t.count);
  }

  function readTrack(v, trak, movieScale) {
    const mdia = find(v, trak, "mdia"), kind = word(v, find(v, mdia, "hdlr").at + 8);
    if (kind !== "vide" && kind !== "soun") return null;
    const mdhd = find(v, mdia, "mdhd"), stbl = find(v, mdia, "minf", "stbl"), stsd = find(v, stbl, "stsd"), tkhd = find(v, trak, "tkhd");
    const t = { kind: kind === "vide" ? "video" : "audio", scale: v.getUint32(mdhd.at + (v.getUint8(mdhd.at) ? 20 : 12)) || 1000, codec: "", shift: 0, until: Infinity };
    t.id = v.getUint32(tkhd.at + (v.getUint8(tkhd.at) ? 20 : 12));
    const entry = boxes(v, stsd.at + 8, stsd.end).next().value;
    if (!entry) return null;
    t.name = entry.type;
    if (t.kind === "video") {
      // Phones film sideways and say how to turn it.
      const m = tkhd.at + (v.getUint8(tkhd.at) ? 52 : 40), a = v.getInt32(m), b = v.getInt32(m + 4);
      t.turn = Math.abs(a) >= Math.abs(b) ? (a < 0 ? 180 : 0) : b > 0 ? 90 : 270;
      picture(v, entry, t);
    } else sound(v, entry, t);

    const list = (name) => { const b = find(v, stbl, name); return b ? { n: v.getUint32(b.at + 4), at: b.at + 8, end: b.end } : { n: 0, at: 0, end: 0 }; };
    const s = t.samples = { off: [], size: [], dts: [], cts: [], key: [] };
    const sizes = find(v, stbl, "stsz"), same = sizes ? v.getUint32(sizes.at + 4) : 0, count = sizes ? v.getUint32(sizes.at + 8) : 0;
    if (count > SAMPLES_MAX) throw new Error("it's damaged");
    for (let i = 0; i < count; i++) s.size.push(same || v.getUint32(sizes.at + 12 + i * 4));
    const wide = !find(v, stbl, "stco"), chunks = list(wide ? "co64" : "stco"), per = list("stsc");
    for (let c = 0, r = 0, i = 0; c < chunks.n && i < count; c++) {
      while (r + 1 < per.n && v.getUint32(per.at + (r + 1) * 12) <= c + 1) r++;
      let off = wide ? big(v, chunks.at + c * 8) : v.getUint32(chunks.at + c * 4);
      for (let k = v.getUint32(per.at + r * 12 + 4); k > 0 && i < count; k--) { s.off.push(off); off += s.size[i++]; }
    }
    s.size.length = s.off.length;
    const total = s.off.length, times = list("stts"), late = list("ctts"), keys = list("stss");
    for (let k = 0, at = 0; k < times.n && s.dts.length < total; k++) {
      const step = v.getUint32(times.at + k * 8 + 4);
      for (let n = v.getUint32(times.at + k * 8); n > 0 && s.dts.length < total; n--) { s.dts.push(at); at += step; }
    }
    while (s.dts.length < total) s.dts.push(s.dts.length ? s.dts[s.dts.length - 1] + 1 : 0);
    for (let k = 0; k < late.n && s.cts.length < total; k++) {
      const by = v.getInt32(late.at + k * 8 + 4);
      for (let n = v.getUint32(late.at + k * 8); n > 0 && s.cts.length < total; n--) s.cts.push(s.dts[s.cts.length] + by);
    }
    while (s.cts.length < total) s.cts.push(s.dts[s.cts.length]);
    s.key = new Array(total).fill(!keys.n);
    for (let k = 0; k < keys.n; k++) { const i = v.getUint32(keys.at + k * 4) - 1; if (i < total) s.key[i] = true; }

    // The edit list says where the track starts, and where a trimmed one ends.
    const edits = find(v, trak, "edts", "elst");
    if (edits) {
      const wideEdits = v.getUint8(edits.at) === 1, n = Math.min(v.getUint32(edits.at + 4), 1000);
      for (let k = 0, at = edits.at + 8; k < n; k++, at += wideEdits ? 20 : 12) {
        const long = (wideEdits ? big(v, at) : v.getUint32(at)) / movieScale, from = wideEdits ? Number(v.getBigInt64(at + 8)) : v.getInt32(at + 4);
        if (from < 0) { t.shift += long; continue; } // a pause first
        const pause = t.shift;
        t.shift -= from / t.scale;
        if (k === n - 1 && long > 0) t.until = pause + long + 0.05;
        break;
      }
    }
    return t;
  }

  // Recorders write MP4 files in fragments: each says what's in it.
  function readFragments(moov, tracks, parts) {
    const usual = new Map(), next = new Map(), mvex = find(moov, { at: 0, end: moov.byteLength }, "mvex");
    if (mvex) for (const b of boxes(moov, mvex.at, mvex.end)) if (b.type === "trex") usual.set(moov.getUint32(b.at + 4), { step: moov.getUint32(b.at + 12), size: moov.getUint32(b.at + 16), flags: moov.getUint32(b.at + 20) });
    for (const { at: start, v } of parts) {
      for (const traf of boxes(v, 0, v.byteLength)) {
        if (traf.type !== "traf") continue;
        const head = find(v, traf, "tfhd");
        if (!head) continue;
        const id = v.getUint32(head.at + 4), has = v.getUint32(head.at) & 0xffffff, t = tracks.find((x) => x.id === id), u = { step: 0, size: 0, flags: 0, ...usual.get(id) };
        if (!t) continue;
        let p = head.at + 8, base = start;
        if (has & 1) { base = big(v, p); p += 8; }
        if (has & 2) p += 4;
        if (has & 8) { u.step = v.getUint32(p); p += 4; }
        if (has & 16) { u.size = v.getUint32(p); p += 4; }
        if (has & 32) u.flags = v.getUint32(p);
        const when = find(v, traf, "tfdt"), s = t.samples;
        let dts = when ? (v.getUint8(when.at) ? big(v, when.at + 4) : v.getUint32(when.at + 4)) : next.get(id) || 0, off = base;
        for (const run of boxes(v, traf.at, traf.end)) {
          if (run.type !== "trun") continue;
          const says = v.getUint32(run.at) & 0xffffff, n = v.getUint32(run.at + 4);
          if (s.off.length + n > SAMPLES_MAX) throw new Error("it's damaged");
          let q = run.at + 8, first = null;
          if (says & 1) { off = base + v.getInt32(q); q += 4; }
          if (says & 4) { first = v.getUint32(q); q += 4; }
          for (let i = 0; i < n; i++) {
            let step = u.step, size = u.size, flags = i === 0 && first !== null ? first : u.flags, by = 0;
            if (says & 0x100) { step = v.getUint32(q); q += 4; }
            if (says & 0x200) { size = v.getUint32(q); q += 4; }
            if (says & 0x400) { flags = v.getUint32(q); q += 4; }
            if (says & 0x800) { by = v.getInt32(q); q += 4; }
            s.off.push(off); s.size.push(size); s.dts.push(dts); s.cts.push(dts + by); s.key.push(!(flags & 0x10000));
            off += size;
            dts += step;
          }
        }
        next.set(id, dts);
      }
    }
  }

  const hex = (n) => n.toString(16).toUpperCase().padStart(2, "0");
  function picture(v, entry, t) {
    t.width = v.getUint16(entry.at + 24);
    t.height = v.getUint16(entry.at + 26);
    t.wide = 1; // how wide a pixel is
    for (const b of boxes(v, entry.at + 78, entry.end)) {
      const u8 = (i) => v.getUint8(b.at + i);
      if (b.type === "avcC") { t.description = copy(v, b.at, b.end); t.codec = "avc1." + hex(u8(1)) + hex(u8(2)) + hex(u8(3)); t.label = "H.264"; }
      else if (b.type === "hvcC") {
        // hvc1.<profile>.<what it's compatible with, bits turned around>.<tier and level>.<limits>
        t.description = copy(v, b.at, b.end);
        t.label = "HEVC";
        let flags = 0, limits = "";
        for (let i = 0, c = v.getUint32(b.at + 2); i < 32; i++, c >>>= 1) flags = ((flags << 1) | (c & 1)) >>> 0;
        for (let i = 11; i >= 6; i--) if (u8(i) || limits) limits = "." + u8(i).toString(16).toUpperCase() + limits;
        t.codec = "hvc1." + ["", "A", "B", "C"][u8(1) >> 6] + (u8(1) & 31) + "." + flags.toString(16).toUpperCase() + "." + (u8(1) & 32 ? "H" : "L") + u8(12) + limits;
        t.deep = (u8(1) & 31) !== 1; // more than 8 bits, HDR as phones film it
      } else if (b.type === "av1C") { t.codec = `av01.${u8(1) >> 5}.${String(u8(1) & 31).padStart(2, "0")}${u8(2) & 128 ? "H" : "M"}.${u8(2) & 64 ? "10" : "08"}`; t.label = "AV1"; t.deep = !!(u8(2) & 64); }
      else if (b.type === "vpcC") { t.codec = `${entry.type}.${String(u8(4)).padStart(2, "0")}.${String(u8(5)).padStart(2, "0")}.${String(u8(6) >> 4).padStart(2, "0")}`; t.label = "VP9"; t.deep = u8(6) >> 4 > 8; }
      else if (b.type === "pasp") { const h = v.getUint32(b.at), w = v.getUint32(b.at + 4); if (h && w && h / w > 0.2 && h / w < 5) t.wide = h / w; }
    }
    if (!t.label) t.label = entry.type.trim();
  }

  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function sound(v, entry, t) {
    const version = v.getUint16(entry.at + 8);
    t.channels = v.getUint16(entry.at + 16) || 2;
    t.rate = v.getUint32(entry.at + 24) >>> 16 || 48000;
    t.label = { mp4a: "AAC", "ac-3": "AC-3", "ec-3": "E-AC-3", alac: "ALAC" }[entry.type] || entry.type.trim();
    let esds = null;
    for (const b of boxes(v, entry.at + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0), entry.end)) {
      if (b.type === "esds") esds = b;
      else if (b.type === "wave") esds = find(v, b, "esds") || esds; // QuickTime's way
      else if (b.type === "dfLa") { t.codec = "flac"; t.description = new Uint8Array([0x66, 0x4c, 0x61, 0x43, ...copy(v, b.at + 4, b.end)]); }
    }
    if (entry.type === "Opus") { t.codec = "opus"; t.rate = 48000; }
    if (entry.type === "ac-3" || entry.type === "ec-3") t.codec = entry.type;
    if (!esds) return;
    // Descriptions in descriptions, each with a tag and its length.
    let p = esds.at + 4, kind = 0;
    const size = () => { let n = 0, b; do { b = v.getUint8(p++); n = (n << 7) | (b & 127); } while (b & 128); return n; };
    while (p + 2 <= esds.end) {
      const tag = v.getUint8(p++), n = size();
      if (tag === 3) { const f = v.getUint8(p + 2); p += 3 + (f & 128 ? 2 : 0) + (f & 64 ? 1 + v.getUint8(p + 3) : 0) + (f & 32 ? 2 : 0); }
      else if (tag === 4) { kind = v.getUint8(p); p += 13; }
      else if (tag === 5) { t.description = copy(v, p, Math.min(esds.end, p + n)); break; }
      else p += n;
    }
    if (kind === 0x6b || kind === 0x69) { t.codec = "mp3"; t.label = "MP3"; delete t.description; }
    else if (t.description && t.description.length >= 2) {
      const d = t.description, type = d[0] >> 3;
      t.codec = "mp4a.40." + (type === 31 ? 32 + (((d[0] & 7) << 3) | (d[1] >> 5)) : type);
    }
  }

  // .aac: one packet after the other, each with a small header (ADTS).
  async function readAAC(file) {
    const t = { kind: "audio", name: "aac", label: "AAC", codec: "", shift: 0, until: Infinity, samples: { off: [], size: [], dts: [], cts: [], key: [] } }, s = t.samples;
    let buf = new Uint8Array(0), from = 0, at = 0;
    const first = await view(file, 0, 10);
    if (first.byteLength === 10 && word(first, 0).startsWith("ID3")) at = 10 + ((first.getUint8(6) & 127) << 21 | (first.getUint8(7) & 127) << 14 | (first.getUint8(8) & 127) << 7 | (first.getUint8(9) & 127));
    while (at + 7 <= file.size && s.off.length < SAMPLES_MAX) {
      if (at < from || at + 9 > from + buf.length) { buf = new Uint8Array(await file.slice(at, Math.min(file.size, at + READ)).arrayBuffer()); from = at; if (buf.length < 7) break; }
      const b = buf.subarray(at - from);
      if (b[0] !== 0xff || (b[1] & 0xf6) !== 0xf0) { if (!s.off.length || ++t.lost > 65536) break; at++; continue; }
      const long = ((b[3] & 3) << 11) | (b[4] << 3) | (b[5] >> 5), head = b[1] & 1 ? 7 : 9;
      if (long <= head) break;
      if (!t.codec) {
        const type = (b[2] >> 6) + 1, rate = (b[2] >> 2) & 15, ch = ((b[2] & 1) << 2) | (b[3] >> 6);
        t.scale = t.rate = RATES[rate] || 44100;
        t.channels = ch === 7 ? 8 : ch || 2;
        t.codec = "mp4a.40." + type;
        t.description = new Uint8Array([(type << 3) | (rate >> 1), ((rate & 1) << 7) | (ch << 3)]);
        t.lost = 0;
      }
      s.off.push(at + head); s.size.push(long - head); s.dts.push(s.dts.length * 1024); s.cts.push(s.cts.length * 1024); s.key.push(true);
      at += long;
    }
    t.count = s.off.length;
    t.seconds = t.count * 1024 / (t.scale || 1);
    return t.count ? [t] : [];
  }

  async function read(file) {
    const v = await view(file, 0, 16);
    if (v.byteLength < 16) throw new Error("it's empty");
    const bare = (v.getUint8(0) === 0xff && (v.getUint8(1) & 0xf6) === 0xf0) || word(v, 0).startsWith("ID3");
    const tracks = bare ? await readAAC(file) : await readMP4(file);
    if (!tracks.length) throw new Error("there's nothing to play in it");
    return tracks;
  }

  /* ------------------------------------------------------------------ */
  /* Writing: WebM                                                       */
  /* ------------------------------------------------------------------ */
  // Elements in elements: a number that says what it is, its length, what's in it.

  const num = (n, w) => { const b = new Uint8Array(w); for (let i = w - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); } return b; };
  const uint = (n) => { let w = 1; while (n >= 256 ** w) w++; return num(n, w); };
  const float = (x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return b; };
  const text = (s) => new TextEncoder().encode(s);
  const weigh = (list) => list.reduce((n, b) => n + b.length, 0);
  const length = (n) => { const b = num(n, 8); b[0] = 1; return b; };
  const el = (id, ...inside) => { const body = inside.flat(); return [uint(id), length(weigh(body)), ...body]; };

  const COLOUR = {
    matrix: { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 },
    transfer: { bt709: 1, smpte170m: 6, linear: 8, "iec61966-2-1": 13, pq: 16, hlg: 18 },
    primaries: { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 },
  };
  function colour(c) {
    if (!c || !(c.matrix in COLOUR.matrix)) return [];
    const out = [el(0x55b1, uint(COLOUR.matrix[c.matrix])), el(0x55b9, uint(c.fullRange ? 2 : 1))];
    if (c.transfer in COLOUR.transfer) out.push(el(0x55ba, uint(COLOUR.transfer[c.transfer])));
    if (c.primaries in COLOUR.primaries) out.push(el(0x55bb, uint(COLOUR.primaries[c.primaries])));
    return el(0x55b0, ...out);
  }

  // video: { id, width, height, colour, chunks }, audio: { head, chunks }; a
  // chunk is { data, ts, key } with ts in µs.
  function webm(video, audio, seconds) {
    const about = el(0x1549a966, el(0x2ad7b1, uint(1000000)), el(0x4489, float(seconds * 1000)), el(0x4d80, text("Moggtify")), el(0x5741, text("Moggtify")));
    const tracks = el(0x1654ae6b,
      el(0xae, el(0xd7, uint(1)), el(0x73c5, uint(1)), el(0x9c, uint(0)), el(0x83, uint(1)), el(0x86, text(video.id)),
        el(0xe0, el(0xb0, uint(video.width)), el(0xba, uint(video.height)), colour(video.colour))),
      audio ? el(0xae, el(0xd7, uint(2)), el(0x73c5, uint(2)), el(0x9c, uint(0)), el(0x83, uint(2)), el(0x86, text("A_OPUS")), el(0x63a2, audio.head),
        el(0x56aa, uint(Math.round((audio.head[10] | (audio.head[11] << 8)) * 1e9 / 48000))), el(0x56bb, uint(80000000)), // what to skip first, and to decode before a jump
        el(0xe1, el(0xb5, float(48000)), el(0x9f, uint(audio.head[9])))) : []);

    // A cluster for every picture that stands on its own: that's where a jump lands.
    const all = [...video.chunks.map((c) => ({ ...c, n: 1 })), ...(audio ? audio.chunks : []).map((c) => ({ ...c, n: 2, key: true }))].sort((a, b) => a.ts - b.ts || b.n - a.n);
    const clusters = [];
    let now = null;
    for (const c of all) {
      const t = Math.max(0, Math.round(c.ts / 1000)), lands = c.n === 1 && c.key;
      if (!now || (lands && t > now.t) || t - now.t > 20000) clusters.push(now = { t, blocks: [], lands: false });
      if (lands && t === now.t) now.lands = true;
      const at = t - now.t;
      now.blocks.push(uint(0xa3), length(c.data.length + 4), new Uint8Array([0x80 | c.n, at >> 8, at & 255, c.key ? 0x80 : 0]), c.data);
    }
    const bodies = clusters.map((c) => el(0x1f43b675, el(0xe7, uint(c.t)), c.blocks));
    const index = (at) => el(0x1c53bb6b, ...clusters.map((c, i) => {
      const here = at;
      at += weigh(bodies[i]);
      return c.lands ? el(0xbb, el(0xb3, num(c.t, 8)), el(0xb7, el(0xf7, uint(1)), el(0xf1, num(here, 8)))) : [];
    }));
    const inside = [...about, ...tracks, ...index(weigh(about) + weigh(tracks) + weigh(index(0))), ...bodies.flat()];
    return new Blob([
      ...el(0x1a45dfa3, el(0x4286, uint(1)), el(0x42f7, uint(1)), el(0x42f2, uint(4)), el(0x42f3, uint(8)), el(0x4282, text("webm")), el(0x4287, uint(4)), el(0x4285, uint(2))),
      uint(0x18538067), length(weigh(inside)), ...inside], { type: "video/webm" });
  }

  /* ------------------------------------------------------------------ */
  /* From one to the other                                               */
  /* ------------------------------------------------------------------ */

  const setup = (t) => t.kind === "video"
    ? { codec: t.codec, codedWidth: t.width, codedHeight: t.height, ...(t.description ? { description: t.description } : null) }
    : { codec: t.codec, sampleRate: t.rate, numberOfChannels: t.channels, ...(t.description ? { description: t.description } : null) };
  const can = async (Kind, config) => { try { return !!(await Kind.isConfigSupported(config)).supported; } catch (_) { return false; } };

  // Two ways to write the picture. A graphics card that does AV1 is by far the
  // fastest and looks best. Every processor manages VP8, and then it's quicker
  // to read the file without the graphics card, too.
  const WAYS = [
    { id: "V_AV1", codec: "av01.0.08M.08", hardwareAcceleration: "prefer-hardware", rate: 1.5e6, bits: 0.018, read: ["no-preference"] },
    { id: "V_VP8", codec: "vp8", hardwareAcceleration: "prefer-software", rate: 2.2e6, bits: 0.05, read: ["prefer-software", "no-preference"] },
  ];

  // How big the picture gets: the bytes that may come out decide.
  function sizeUp(t, way, rate) {
    const fps = Math.min(30, t.count / Math.max(0.1, t.length / t.scale)), across = t.turn % 180 !== 0;
    const w0 = t.width * t.wide, W = across ? t.height : w0, H = across ? w0 : t.height;
    let out = null;
    for (const tall of TALL) {
      const k = Math.min(1, tall / Math.min(W, H));
      out = { width: Math.max(16, Math.round(W * k / 2) * 2), height: Math.max(16, Math.round(H * k / 2) * 2), framerate: Math.max(1, Math.round(fps)) };
      const pixels = out.width * out.height * fps;
      out.bitrate = Math.round(Math.min(rate, way.rate * Math.max(0.15, pixels / (1280 * 720 * 30))));
      if (out.bitrate / pixels >= way.bits) break;
    }
    return out;
  }

  // Surround sound becomes stereo, with the center and the back mixed in.
  function stereo(a) {
    const n = a.numberOfFrames, ch = a.numberOfChannels, k = Math.SQRT1_2, out = new Float32Array(2 * n), d = new Float32Array(n);
    const share = ch >= 5 ? 1 / (1 + 2 * k) : 1 / (1 + k);
    for (let c = 0; c < ch; c++) {
      if (c === 3 && ch >= 6) continue; // the subwoofer
      a.copyTo(d, { planeIndex: c, format: "f32-planar" });
      const middle = c === 2 || (c === 3 && ch === 4), left = middle || c % 2 === (c < 3 || ch >= 6 ? 0 : 1), right = middle || !left, by = (c < 2 ? 1 : k) * share;
      for (let i = 0; i < n; i++) { if (left) out[i] += d[i] * by; if (right) out[n + i] += d[i] * by; }
    }
    const mixed = new AudioData({ format: "f32-planar", sampleRate: a.sampleRate, numberOfFrames: n, numberOfChannels: 2, timestamp: a.timestamp, data: out });
    a.close();
    return mixed;
  }

  // One pass through the file, in the order it's stored: read, decode, encode.
  async function pass(file, video, audio, plan, progress) {
    const open = [], out = { video: null, audio: null, frames: 0 };
    let failed = null, wake = null, giveUp, alive = performance.now();
    const broken = new Promise((_, no) => { giveUp = no; });
    broken.catch(() => {});
    const nudge = () => { if (wake) { const w = wake; wake = null; w(); } };
    const fail = (e) => { failed = failed || e || new Error("it stopped"); giveUp(failed); nudge(); };
    const make = (Kind, output) => { const c = new Kind({ output: (...a) => { alive = performance.now(); output(...a); }, error: fail }); c.ondequeue = nudge; open.push(c); return c; };
    const watch = setInterval(() => { if (performance.now() - alive > STUCK) fail(new Error("it got stuck")); }, 1000);
    const bytes = (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); return b; };
    const given = (d) => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d.slice(0)));
    let readV = null, writeV = null, readA = null, writeA = null;

    if (video) {
      const { way, size } = plan, v = out.video = { id: way.id, width: size.width, height: size.height, colour: null, chunks: [] };
      writeV = make(VideoEncoder, (chunk, meta) => {
        const c = meta && meta.decoderConfig && meta.decoderConfig.colorSpace;
        if (c && !v.colour) v.colour = { matrix: c.matrix, transfer: c.transfer, primaries: c.primaries, fullRange: c.fullRange };
        v.chunks.push({ data: bytes(chunk), ts: chunk.timestamp, key: chunk.type === "key" });
      });
      writeV.configure({ codec: way.codec, hardwareAcceleration: way.hardwareAcceleration, latencyMode: "realtime", ...size });
      // Turned or HDR pictures are drawn first: upright, in everyday colours.
      const draw = video.turn || video.deep ? new OffscreenCanvas(size.width, size.height).getContext("2d", { alpha: false }) : null;
      const across = video.turn % 180 !== 0, w = across ? size.height : size.width, h = across ? size.width : size.height;
      let due = -Infinity, key = -Infinity;
      readV = make(VideoDecoder, (frame) => {
        const ts = frame.timestamp;
        if (failed || ts < 0 || ts < due || ts >= video.until * 1e6) { frame.close(); return; }
        due = ts + APART;
        let f = frame;
        try {
          if (draw) {
            draw.setTransform(1, 0, 0, 1, size.width / 2, size.height / 2);
            draw.rotate(video.turn * Math.PI / 180);
            draw.drawImage(frame, -w / 2, -h / 2, w, h);
            f = new VideoFrame(draw.canvas, { timestamp: ts });
            frame.close();
          }
          const alone = ts >= key;
          if (alone) key = ts + KEY_EVERY;
          writeV.encode(f, { keyFrame: alone });
          out.frames++;
        } catch (e) { fail(e); }
        f.close();
      });
      readV.configure({ ...setup(video), hardwareAcceleration: plan.read });
    }

    if (audio) {
      const a = out.audio = { head: null, chunks: [], samples: 0 };
      writeA = make(AudioEncoder, (chunk, meta) => {
        const d = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (d && !a.head) a.head = given(d);
        a.chunks.push({ data: bytes(chunk), ts: chunk.timestamp });
      });
      readA = make(AudioDecoder, (data) => {
        if (failed || data.timestamp + data.duration <= 0 || data.timestamp >= audio.until * 1e6) { data.close(); return; }
        try {
          const d = data.numberOfChannels > 2 ? stereo(data) : data;
          if (writeA.state === "unconfigured") writeA.configure({ codec: "opus", sampleRate: d.sampleRate, numberOfChannels: d.numberOfChannels, bitrate: plan.sound });
          writeA.encode(d);
          a.samples += d.numberOfFrames * 48000 / d.sampleRate;
          d.close();
        } catch (e) { fail(e); }
      });
      readA.configure(setup(audio));
    }

    try {
      const lines = [[video, readV], [audio, readA]].filter(([t]) => t).map(([t, dec]) => ({ t, dec, i: 0 })), total = lines.reduce((n, l) => n + l.t.count, 0);
      const busy = () => (readV && (readV.decodeQueueSize > 12 || writeV.encodeQueueSize > 12)) || (readA && (readA.decodeQueueSize > 200 || writeA.encodeQueueSize > 400));
      let buf = null, from = 0, told = 0;
      for (let n = 0; n < total; n++) {
        // Whichever comes first in the file.
        const line = lines.filter((l) => l.i < l.t.count).reduce((a, b) => (b.t.samples.off[b.i] < a.t.samples.off[a.i] ? b : a));
        const { t, dec } = line, i = line.i++, s = t.samples, off = s.off[i], size = s.size[i];
        if (!size) continue;
        if (!buf || off < from || off + size > from + buf.byteLength) { buf = await file.slice(off, Math.min(file.size, off + Math.max(READ, size))).arrayBuffer(); from = off; }
        while (!failed && busy()) await new Promise((r) => { wake = r; });
        if (failed) break;
        const Chunk = t.kind === "video" ? EncodedVideoChunk : EncodedAudioChunk;
        dec.decode(new Chunk({ type: s.key[i] ? "key" : "delta", timestamp: Math.round((s.cts[i] / t.scale + t.shift) * 1e6), data: new Uint8Array(buf, off - from, size) }));
        if (progress && performance.now() - told > 250) { told = performance.now(); progress(n / total); }
      }
      if (failed) throw failed;
      for (const c of [readV, writeV, readA, writeA]) if (c && c.state === "configured") await Promise.race([c.flush(), broken]);
      if (failed) throw failed;
    } finally { clearInterval(watch); for (const c of open) try { if (c.state !== "closed") c.close(); } catch (_) {} }
    if (video && !out.video.chunks.length) throw new Error("no picture came out");
    if (out.audio && !out.audio.chunks.length) out.audio = null;
    if (!video && !out.audio) throw new Error("no sound came out");
    return out;
  }

  async function convert(file, { most = 40 * 1024 * 1024, progress = null } = {}) {
    const tracks = await read(file), playable = async (kind, Kind) => { for (const t of tracks) if (t.kind === kind && t.codec && await can(Kind, setup(t))) return t; return null; };
    const video = await playable("video", VideoDecoder), audio = await playable("audio", AudioDecoder);
    const hasPicture = tracks.some((t) => t.kind === "video" && t.count > 1), hasSound = tracks.some((t) => t.kind === "audio");
    if (!video && !audio) throw new Error("this PC can't read " + tracks.map((t) => t.label).join(" and "));
    const seconds = Math.max(video ? video.seconds : 0, audio ? audio.seconds : 0);
    if (!(seconds > 0.2) || seconds > SOUND_MAX) throw new Error(seconds > SOUND_MAX ? "it's longer than three hours" : "it's too short");
    const room = most * 0.9 * 8 / seconds; // bits a second that fit
    let last = null;

    if (video && video.count > 1 && seconds <= PICTURE_MAX) {
      const sound = audio ? (room > 7e5 ? 128000 : room > 3.5e5 ? 96000 : 64000) : 0;
      for (const way of WAYS) {
        for (const reading of way.read) {
          for (let part = 1, n = 0; n < 3; n++) {
            const size = sizeUp(video, way, Math.max(60000, (room - sound - 6000) * part));
            if (!await can(VideoEncoder, { codec: way.codec, hardwareAcceleration: way.hardwareAcceleration, latencyMode: "realtime", ...size }) || !await can(VideoDecoder, { ...setup(video), hardwareAcceleration: reading })) break;
            try {
              const got = await pass(file, video, audio, { way, size, read: reading, sound }, progress), blob = webm(got.video, got.audio, seconds);
              if (blob.size <= most) return { blob, note: hasSound && !got.audio ? "no-sound" : "", how: `${video.label} -> ${way.id} ${size.width}x${size.height}, ${got.frames} pictures` };
              part *= 0.8 * most / blob.size; // came out too big: once more with less
            } catch (e) { last = e; console.warn("[moggtify]", way.id, e); break; }
          }
        }
      }
    }
    if (!audio) throw last || new Error("it has no sound, and videos can have 20 minutes at most");
    const got = await pass(file, null, audio, { sound: Math.round(Math.min(192000, Math.max(16000, room - 4000))) }, progress);
    const { cover } = M.readTags ? await M.readTags(file) : {}, pic = cover && await M.opus.cover(cover).then((b) => b.arrayBuffer()).catch(() => null);
    const blob = new Blob(M.opus.file(got.audio.head, got.audio.chunks.map((c) => c.data), Math.round(got.audio.samples), pic && new Uint8Array(pic)), { type: "audio/ogg" });
    if (blob.size > most) throw new Error("it's still too big");
    return { blob, note: !hasPicture ? "" : video && seconds > PICTURE_MAX ? "too-long" : "no-picture", how: audio.label + " -> Opus" };
  }

  M.convert = convert;
  Object.assign(M.convert, { read, webm, sizeUp, WAYS }); // for tests
})();
