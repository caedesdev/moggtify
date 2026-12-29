/*!
 * Moggtify – Opus files with a cover
 * For Listen together: a song that's made smaller for the trip (together.js),
 * or that Spotify couldn't play as it was (convert.js), becomes an Ogg file
 * with Opus in it. Its cover travels inside.
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.opus) return;

  // 640 pixels are plenty for a cover, on the screen and for the trip.
  async function scaled(pic) {
    const img = await createImageBitmap(pic), k = Math.min(1, 640 / Math.max(img.width, img.height));
    const size = { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) };
    img.close();
    if (k === 1 && pic.size < 200 * 1024) return pic;
    const small = await createImageBitmap(pic, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" });
    const c = new OffscreenCanvas(size.width, size.height);
    c.getContext("2d", { willReadFrequently: true }).drawImage(small, 0, 0);
    small.close();
    return c.convertToBlob({ type: "image/webp", quality: 0.86 });
  }

  // An Ogg file around Opus packets (RFC 7845): a page that says what it is,
  // the tags with the cover, then half a second a page. frames: the song's
  // length in samples, so the padding at the end isn't played.
  const CRC = Uint32Array.from({ length: 256 }, (_, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; return r >>> 0; });
  function oggOpus(head, packets, frames, pic) {
    const FRAME = 960, PER_PAGE = 25; // 20 ms a packet
    const FULL = 255 * 255;           // more doesn't fit on a page
    const text = (v) => new TextEncoder().encode(v);
    if (!head || head.length < 19) { head = new Uint8Array(19); head.set(text("OpusHead")); head.set([1, 2, 56, 1, 128, 187], 8); } // stereo, 312 samples to skip, 48 kHz
    const skip = head[10] | (head[11] << 8);
    const tags = opusTags(pic);
    const pages = [], serial = Math.floor(Math.random() * 2 ** 32);
    const page = (flags, granule, list) => {
      const lace = list.flatMap((p) => [...new Array(Math.floor(p.length / 255)).fill(255), p.length % 255]).slice(0, 255);
      const b = new Uint8Array(27 + lace.length + list.reduce((n, p) => n + p.length, 0)), v = new DataView(b.buffer);
      b.set(text("OggS"));
      b[5] = flags;
      v.setUint32(6, granule % 2 ** 32, true);
      v.setUint32(10, Math.floor(granule / 2 ** 32), true);
      v.setUint32(14, serial, true);
      v.setUint32(18, pages.length, true);
      b[26] = lace.length;
      b.set(lace, 27);
      let at = 27 + lace.length;
      for (const p of list) { b.set(p, at); at += p.length; }
      let crc = 0;
      for (let i = 0; i < b.length; i++) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ b[i]) & 255]) >>> 0;
      v.setUint32(22, crc, true);
      pages.push(b);
    };
    page(2, 0, [head]);
    for (let i = 0; i <= tags.length; i += FULL) page(i ? 1 : 0, tags.length - i < FULL ? 0 : -1, [tags.subarray(i, i + FULL)]);
    for (let i = 0; i < packets.length; i += PER_PAGE) {
      const last = i + PER_PAGE >= packets.length;
      page(last ? 4 : 0, Math.min(Math.min(i + PER_PAGE, packets.length) * FRAME, last ? skip + frames : Infinity), packets.slice(i, i + PER_PAGE));
    }
    return pages;
  }

  // A cover in an Ogg file is a line of text: METADATA_BLOCK_PICTURE= and
  // FLAC's block for pictures (kind, type, description, four numbers, the
  // picture) in base64.
  function opusTags(pic) {
    const text = (v) => new TextEncoder().encode(v);
    const le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
    const parts = [text("OpusTags"), le(8), text("Moggtify"), le(pic ? 1 : 0)];
    if (pic) {
      const front = new Uint8Array(32), v = new DataView(front.buffer);
      v.setUint32(0, 3); // the front cover
      v.setUint32(28, pic.length);
      let s = String.fromCharCode(...front);
      for (let i = 0; i < pic.length; i += 8192) s += String.fromCharCode(...pic.subarray(i, i + 8192));
      const line = text("METADATA_BLOCK_PICTURE=" + btoa(s));
      parts.push(le(line.length), line);
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  M.opus = { file: oggOpus, cover: scaled };
})();
