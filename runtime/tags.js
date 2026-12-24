/*!
 * Moggtify – what an audio file says about itself
 * Title, artist and cover from the tags in MP3 (ID3), FLAC, M4A, Ogg and WAV
 * files. For Listen together: a file travels with its tags, so everyone in the
 * lobby reads the cover from their own copy.
 *
 *   const { title, artist, cover } = await Moggtify.readTags(blob);
 *
 * cover is a Blob or null. Files come from other people: whatever is in them,
 * this ends soon and never throws.
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.readTags) return;

  const MOST = 16 * 1024 * 1024; // no more than this is read, not even for a cover
  const STEPS = 2000;            // …and after this many entries it's enough

  const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
  const utf8 = (b) => new TextDecoder().decode(b).trim();
  const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const le32 = (b, i) => ((b[i + 3] << 24) | (b[i + 2] << 16) | (b[i + 1] << 8) | b[i]) >>> 0;
  const u28 = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127); // ID3 leaves the top bits out

  // The front cover (kind 3) wins over other pictures, any picture over none.
  function picture(out, kind, data) {
    if (data.length < 32 || (out.cover && (kind !== 3 || out.front))) return;
    out.cover = new Blob([data]);
    out.front = kind === 3;
  }

  /* ---- ID3: MP3, now and then WAV ---- */

  // The first byte says how it's written. Several values are a list.
  function text(b) {
    if (!b.length) return "";
    const how = b[0], data = b.subarray(1);
    const label = how === 0 ? "latin1" : how === 2 ? "utf-16be" : how === 1 ? (data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-16le") : "utf-8";
    return new TextDecoder(label).decode(data).replace(/^\ufeff/, "").split("\0").map((x) => x.trim()).filter(Boolean).join(", ");
  }
  // Some tags have a zero after every 255, so that no player takes them for
  // music: out with it. (Some only say so.)
  function resync(b) {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) {
      out[n++] = b[i];
      if (b[i] !== 255) continue;
      if (b[i + 1] >= 224) return b;
      if (b[i + 1] === 0) i++;
    }
    return out.subarray(0, n);
  }
  function id3(b, out) {
    const v = b[3], old = v === 2, head = old ? 6 : 10; // 2.2 has shorter names and sizes
    if (v < 2 || v > 4) return;
    let t = b.subarray(10, 10 + u28(b, 6));
    if (v < 4 && b[5] & 128) t = resync(t);
    let i = !old && b[5] & 64 ? (v === 4 ? u28(t, 0) : u32(t, 0) + 4) : 0; // skip an extended header
    for (let k = 0; k < STEPS && i + head < t.length; k++) {
      const id = ascii(t, i, old ? 3 : 4), flags = old ? 0 : t[i + 9];
      if (!/^[A-Z0-9]+$/.test(id)) break; // only padding from here
      let size = old ? u32(t, i + 2) & 0xffffff : v === 4 ? u28(t, i + 4) : u32(t, i + 4);
      if (v === 4) { // some programs write 2.4 with the sizes of 2.3
        const fits = (n) => i + head + n >= t.length || /^([A-Z0-9]{4}|\0)/.test(ascii(t, i + head + n, 4));
        if (!fits(size) && fits(u32(t, i + 4))) size = u32(t, i + 4);
      }
      let d = t.subarray(i + head, i + head + size);
      i += head + size;
      if (flags & (v === 4 ? 0x0c : 0xc0)) continue; // compressed or encrypted
      if (flags & (v === 4 ? 0x40 : 0x20)) d = d.subarray(1);
      if (v === 4 && flags & 1) d = d.subarray(4);
      if (v === 4 && (flags & 2 || b[5] & 128)) d = resync(d);
      if (id === "TIT2" || id === "TT2") out.title = out.title || text(d);
      else if (id === "TPE1" || id === "TP1") out.artist = out.artist || text(d);
      else if (id === "APIC" || id === "PIC") {
        // How the text is written, the type ("image/jpeg", or three letters in
        // 2.2), the kind of picture, a description, the picture.
        let p = old ? 4 : d.indexOf(0, 1) + 1;
        const kind = d[p++];
        if (d[0] === 1 || d[0] === 2) { while (p + 1 < d.length && (d[p] || d[p + 1])) p += 2; p += 2; } else p = d.indexOf(0, p) + 1;
        picture(out, kind, d.subarray(p));
      }
    }
  }

  /* ---- FLAC and Ogg ---- */

  // Kind, type, description, four numbers about the picture, the picture.
  function block(b, out) {
    let p = 8 + u32(b, 4);
    p += 4 + u32(b, p) + 16;
    picture(out, u32(b, 0), b.subarray(p + 4, p + 4 + u32(b, p)));
  }
  // "NAME=value" lines; Ogg files have the cover as one of them.
  function comments(b, out) {
    let i = 4 + le32(b, 0);
    const n = Math.min(le32(b, i), STEPS);
    i += 4;
    for (let k = 0; k < n && i + 4 <= b.length; k++) {
      const len = le32(b, i), line = utf8(b.subarray(i + 4, i + 4 + len));
      i += 4 + len;
      const eq = line.indexOf("="), name = line.slice(0, Math.max(0, eq)).toUpperCase(), value = line.slice(eq + 1).trim();
      if (name === "TITLE") out.title = out.title || value;
      else if (name === "ARTIST") out.artist = out.artist || value;
      else if (name === "METADATA_BLOCK_PICTURE") {
        try {
          const s = atob(value), d = new Uint8Array(s.length);
          for (let j = 0; j < s.length; j++) d[j] = s.charCodeAt(j);
          block(d, out);
        } catch (_) {}
      }
    }
  }
  async function flac(read, at, out) {
    for (let k = 0, i = at + 4; k < 128; k++) {
      const h = await read(i, 4), type = h[0] & 127, size = u32(h, 0) & 0xffffff;
      if (h.length < 4) return;
      if (type === 4) comments(await read(i + 4, size), out);
      if (type === 6) block(await read(i + 4, size), out);
      if (h[0] & 128) return; // that was the last one before the music
      i += 4 + size;
    }
  }
  // The comments are the second packet, over as many pages as it takes.
  async function ogg(read, out) {
    const parts = [];
    let packet = 0, got = 0;
    for (let k = 0, i = 0; k < STEPS && got < MOST; k++) {
      const h = await read(i, 27 + 255);
      if (ascii(h, 0, 4) !== "OggS") return;
      const lace = h.subarray(27, 27 + h[26]), size = lace.reduce((a, n) => a + n, 0);
      const body = await read(i + 27 + lace.length, size);
      let p = 0;
      for (const n of lace) {
        if (packet === 1) { parts.push(body.subarray(p, p + n)); got += n; }
        p += n;
        if (n < 255 && packet++ === 1) {
          const b = new Uint8Array(await new Blob(parts).arrayBuffer());
          if (ascii(b, 0, 8) === "OpusTags") comments(b.subarray(8), out);
          else if (ascii(b, 1, 6) === "vorbis") comments(b.subarray(7), out);
          return;
        }
      }
      i += 27 + lace.length + size;
    }
  }

  /* ---- M4A ---- */

  // Boxes in boxes: moov > udta > meta > ilst has the tags.
  async function m4a(read, size, out) {
    const find = async (name, from, to) => {
      for (let k = 0, i = from; k < STEPS && i + 8 <= to; k++) {
        const h = await read(i, 16);
        let n = u32(h, 0), head = 8;
        if (n === 1) { n = u32(h, 8) * 2 ** 32 + u32(h, 12); head = 16; } // a big one
        if (n === 0) n = to - i; // the rest of the file
        if (n < head) break;
        if (ascii(h, 4, 4) === name) return [i + head, Math.min(to, i + n)];
        i += n;
      }
      throw new Error("no " + name);
    };
    let at = await find("moov", 0, size);
    at = await find("udta", ...at);
    at = await find("meta", ...at);
    if (ascii(await read(at[0] + 4, 4), 0, 4) !== "hdlr") at[0] += 4; // a version comes first
    at = await find("ilst", ...at);
    const b = await read(at[0], at[1] - at[0]);
    for (let k = 0, i = 0; k < STEPS && i + 24 <= b.length; k++) {
      const n = u32(b, i), name = ascii(b, i + 4, 4);
      if (n < 8) return;
      if (ascii(b, i + 12, 4) === "data") {
        const d = b.subarray(i + 24, i + 8 + u32(b, i + 8));
        if (name === "\xa9nam") out.title = out.title || utf8(d);
        else if (name === "\xa9ART") out.artist = out.artist || utf8(d);
        else if (name === "covr") picture(out, 3, d);
      }
      i += n;
    }
  }

  /* ---- WAV ---- */

  async function wav(read, out) {
    for (let k = 0, i = 12; k < 100; k++) {
      const h = await read(i, 8), size = le32(h, 4);
      if (h.length < 8) return;
      if (/^id3 $/i.test(ascii(h, 0, 4))) { id3(await read(i + 8, size), out); return; }
      i += 8 + size + (size & 1);
    }
  }

  M.readTags = async (file) => {
    const out = { title: "", artist: "", cover: null, front: false };
    const read = async (at, n) => new Uint8Array(await file.slice(at, at + Math.min(n, MOST)).arrayBuffer());
    try {
      const h = await read(0, 12), kind = ascii(h, 0, 4);
      if (kind.startsWith("ID3")) {
        const end = 10 + u28(h, 6);
        id3(await read(0, end), out);
        if (ascii(await read(end, 4), 0, 4) === "fLaC") await flac(read, end, out);
      } else if (kind === "fLaC") await flac(read, 0, out);
      else if (kind === "OggS") await ogg(read, out);
      else if (kind === "RIFF") await wav(read, out);
      else if (ascii(h, 4, 4) === "ftyp") await m4a(read, file.size, out);
    } catch (_) {} // what was found so far has to do
    return { title: out.title, artist: out.artist, cover: out.cover };
  };
})();
