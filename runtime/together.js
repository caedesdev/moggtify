/*!
 * Moggtify – Listen together
 * Everyone in a lobby hears the same song at the same moment, each in their
 * own Spotify (Free works on desktop). A small lobby server only keeps what's
 * on, where it is and what comes next in step: Spotify's music never leaves
 * anyone's PC. Your own music and videos, also songs from Spotify's Local
 * Files, can play for the lobby too: they go to the others through the lobby
 * server, which passes them on and keeps nothing. What Spotify can't play is
 * converted on your PC first. While a file is on, Spotify's player shows it
 * like any other song.
 *
 * While you're in a lobby, Spotify's own buttons steer the lobby: clicking a
 * song plays it for everyone, "Add to queue" adds to the lobby's queue, and
 * pause, skip and seek go to everyone (if the host lets guests do that).
 * When nobody picked anything more, similar songs keep the music going.
 *
 * A lobby can play a song quiz, too: everyone hears the same seconds of a song
 * and picks its title from four.
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.together) return;
  const el = M.el;
  const spice = () => window.Spicetify || null;
  const warn = (...a) => console.warn("[moggtify] together:", ...a);

  const SERVER_KEY = "moggtify:together-server"; // a different lobby server (development)
  const ID_KEY = "moggtify:together-id";          // who you are to the lobby server (random)
  const LOBBY_KEY = "moggtify:together";          // the lobby to go back to after a restart
  const FILES_KEY = "moggtify:together-files";    // your Local Files in that lobby: which file is where
  const QUIZ_KEY = "moggtify:together-quiz";      // the list your last quiz was made from
  const PROTOCOL = 4; // 2: plays files, 3: finds similar songs, 4: plays along in a quiz
  const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const TRACK = /^spotify:track:[A-Za-z0-9]{22}$/;
  const LOCAL = /^spotify:local:/; // a song in Spotify's Local Files: a file on this PC
  const ORIGIN = { featureIdentifier: "moggtify_together", referrerIdentifier: "moggtify" };
  const DRIFT = 1200;      // ms apart before we jump to where everyone is
  const SEEK_GAP = 3000;   // ms between two such jumps
  const LEAD = 150;        // ms head start for a song that still has to load
  const END_GUARD = 350;   // stop this close to the end, so Spotify's autoplay can't cut in
  const REJOIN_MS = 6 * 3600 * 1000;
  const MAX_ADD = 150;
  const CONTEXT_MAX = 100;
  const GUESS_MS = 20000;  // how long you may guess in a quiz, until the lobby server says it exactly
  const QUIZ_MIN = 35000;  // ms a song needs for a round
  const QUIZ_SONGS = 60;   // songs of your list it gets to choose from
  const UNDO_MS = 7000;    // how long "Undo" is there (two of these are less than the lobby server's 15 seconds)
  const FILE = /^moggtify:file:([A-Za-z0-9]{12,32})$/;
  const FILE_MAX = 40 * 1024 * 1024; // the lobby server takes no bigger file
  const RAW_MAX = 100 * 1024 * 1024; // WAV and FLAC files may be bigger: they're packed for the trip
  const PACK_MIN = 8 * 1024 * 1024;  // …from this size on
  const TURN_MAX = 2 * 1024 * 1024 * 1024; // MP4 files even bigger, if the helper can convert them
  const PIECE = 128 * 1024;          // files travel in pieces this big
  const WINDOW = 16;                 // pieces on their way, per send
  const RATE = 10 * 1024 * 1024;     // bytes a second you send at most: the lobby server refuses more than 12 MB
  const BURST = 20 * 1024 * 1024;    // …after a first burst this big (the server allows 24 MB)
  const ACK_EVERY = 4;               // a download confirms every few pieces
  const AUDIO_TYPES = "audio/*,video/mp4,video/webm,video/quicktime,.mp3,.m4a,.aac,.mp4,.m4v,.mov,.ogg,.oga,.opus,.wav,.flac,.webm";
  const AUDIO_EXT = /\.(mp3|m4a|aac|mp4|m4v|mov|ogg|oga|opus|wav|flac|webm)$/i;
  const MIME_BY_EXT = {
    mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", mp4: "video/mp4",
    m4v: "video/mp4", mov: "video/quicktime",
    ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", wav: "audio/wav",
    flac: "audio/flac", webm: "video/webm",
  };
  const EXT_BY_MIME = {
    "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
    "audio/aac": "aac", "audio/ogg": "ogg", "audio/opus": "opus", "audio/wav": "wav",
    "audio/x-wav": "wav", "audio/flac": "flac", "audio/webm": "webm",
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
  };
  function mimeOf(name, type) {
    if (type) return type;
    const m = /\.([a-z0-9]+)$/i.exec(name || "");
    return (m && MIME_BY_EXT[m[1].toLowerCase()]) || "";
  }
  function extOf(type) {
    const clean = String(type || "").split(";")[0].trim().toLowerCase();
    return EXT_BY_MIME[clean] || "";
  }
  function safeFileName(t, blob) {
    const fid = fidOf(t);
    const own = mine.get(fid);
    let base = own && own.name ? own.name : [t && t.artists, t && t.name].filter(Boolean).join(" - ") || "moggtify-file";
    base = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "") || "moggtify-file";
    if (!/\.(mp3|m4a|aac|mp4|m4v|mov|ogg|oga|opus|wav|flac|webm)$/i.test(base)) {
      const ext = extOf((blob && blob.type) || "");
      base += "." + (ext || "mp3");
    }
    return base;
  }
  // Reads duration (ms) and codec hints (picture, sound) from an ISO BMFF (MP4 / M4V / MOV) moov/mvhd box.
  async function mp4Info(file) {
    const read = async (at, n) => new Uint8Array(await file.slice(at, Math.min(file.size, at + n)).arrayBuffer());
    const fourcc = (b, i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    const hasTag = (b, tag) => {
      const t0 = tag.charCodeAt(0), t1 = tag.charCodeAt(1), t2 = tag.charCodeAt(2), t3 = tag.charCodeAt(3);
      for (let i = 0; i + 4 <= b.length; i++) if (b[i] === t0 && b[i + 1] === t1 && b[i + 2] === t2 && b[i + 3] === t3) return true;
      return false;
    };
    try {
      let at = 0;
      for (let guard = 0; guard < 128 && at + 8 <= file.size; guard++) {
        const h = await read(at, 16), v = new DataView(h.buffer, h.byteOffset, h.byteLength);
        let box = v.getUint32(0), head = 8;
        const type = fourcc(h, 4);
        if (box === 1 && h.length >= 16) { box = Number(v.getBigUint64(8)); head = 16; }
        else if (box === 0) box = file.size - at;
        if (box < head) break;
        if (type === "moov") {
          const moov = await read(at + head, Math.min(box - head, 4 * 1024 * 1024));
          const codec = hasTag(moov, "hvc1") || hasTag(moov, "hev1") ? "HEVC" : hasTag(moov, "avc1") || hasTag(moov, "avc3") ? "H.264" : hasTag(moov, "av01") ? "AV1" : hasTag(moov, "vp09") ? "VP9" : "";
          const sound = hasTag(moov, "mp4a") ? "AAC" : hasTag(moov, "ac-3") || hasTag(moov, "ec-3") ? "AC-3" : "";
          let p = 0;
          while (p + 8 <= moov.length) {
            const mv = new DataView(moov.buffer, moov.byteOffset + p, moov.length - p);
            let sz = mv.getUint32(0), hd = 8;
            const tp = fourcc(moov, p + 4);
            if (sz === 1 && p + 16 <= moov.length) { sz = Number(mv.getBigUint64(8)); hd = 16; }
            else if (sz === 0) sz = moov.length - p;
            if (sz < hd) break;
            if (tp === "mvhd" && p + hd + 20 <= moov.length) {
              const ver = mv.getUint8(hd);
              const scale = ver === 1 && p + hd + 32 <= moov.length ? mv.getUint32(hd + 20) : mv.getUint32(hd + 12);
              const dur = ver === 1 && p + hd + 32 <= moov.length ? Number(mv.getBigUint64(hd + 24)) : mv.getUint32(hd + 16);
              return { ms: scale ? Math.round((dur / scale) * 1000) : 0, codec, sound };
            }
            p += sz;
          }
          return { ms: 0, codec, sound };
        }
        at += box;
      }
    } catch (_) {}
    return { ms: 0, codec: "", sound: "" };
  }
  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: filename, style: { display: "none" } });
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
  }

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  const pad2 = (n) => String(n).padStart(2, "0");
  const fmtTime = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return Math.floor(s / 60) + ":" + pad2(s % 60); };
  const fmtCode = (c) => (c && c.length === 6 ? c.slice(0, 3) + "-" + c.slice(3) : c || "");
  function normCode(v) {
    const s = String(v == null ? "" : v).toUpperCase().replace(/[\s-]/g, "");
    return s.length === 6 && [...s].every((c) => CODE_CHARS.includes(c)) ? s : "";
  }
  // The code on its own, or anywhere in an invite link (see "Invite links").
  function codeIn(v) {
    const m = /(?:\/j\/|\/join\/|:join:|[#&]moggtify=)([^/?#&\s]+)/.exec(String(v == null ? "" : v));
    return normCode(m ? m[1] : v);
  }
  function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } }
  function writeJSON(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  const toast = (m, ms) => { if (m) M.toast(m, ms); };
  const strip = (t) => ({ uri: t.uri, name: t.name || "", artists: t.artists || "", image: t.image || "", duration: t.duration || 0, ...(t.size ? { size: t.size } : null) });
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const within = (p, ms) => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error("took too long")), ms);
    Promise.resolve(p).then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
  });
  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
  }

  function serverURL() {
    let u = "";
    try { u = localStorage.getItem(SERVER_KEY) || ""; } catch (_) {}
    if (!u) u = (M.cfg && M.cfg.together && M.cfg.together.server) || "";
    u = String(u).trim().replace(/\/+$/, "").replace(/^http(s?):\/\//i, "ws$1://");
    return /^wss?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(u) ? u : "";
  }

  function myKey() {
    let k = "";
    try { k = localStorage.getItem(ID_KEY) || ""; } catch (_) {}
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(k)) {
      const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const a = new Uint8Array(32);
      crypto.getRandomValues(a);
      k = Array.from(a, (b) => abc[b & 63]).join("");
      try { localStorage.setItem(ID_KEY, k); } catch (_) {}
    }
    return k;
  }

  /* ---- Spotify's data ---- */

  const toHttp = (url) => { const m = /^spotify:image:([a-f0-9]+)$/i.exec(url || ""); return m ? "https://i.scdn.co/image/" + m[1] : String(url || ""); };
  function pickImage(list, want = 300) {
    const imgs = (Array.isArray(list) ? list : []).map((i) => (typeof i === "string" ? { url: i } : i)).filter((i) => i && i.url);
    if (!imgs.length) return "";
    const label = { small: 64, standard: 300, large: 640, xlarge: 640 };
    const size = (i) => i.width || i.height || label[String(i.label || "").toLowerCase()] || 0;
    return toHttp(imgs.slice().sort((a, b) => Math.abs(size(a) - want) - Math.abs(size(b) - want))[0].url);
  }
  function names(v) {
    if (!v) return [];
    if (typeof v === "string") return [v];
    if (Array.isArray(v)) return v.flatMap(names);
    if (Array.isArray(v.items)) return v.items.flatMap(names);
    if (v.profile && v.profile.name) return [v.profile.name];
    return v.name ? [String(v.name)] : [];
  }
  // A song from any of the shapes Spotify hands out (player, playlists,
  // GraphQL, Web API) in the lobby's shape.
  function toTrack(x, cover) {
    if (x && x.track && typeof x.track === "object" && !TRACK.test(x.uri || "")) x = x.track;
    if (!x || !TRACK.test(x.uri || "")) return null;
    const md = x.metadata || {};
    const art = (x.album && (x.album.images || (x.album.coverArt && x.album.coverArt.sources)))
      || (x.albumOfTrack && x.albumOfTrack.coverArt && x.albumOfTrack.coverArt.sources) || x.images || (x.coverArt && x.coverArt.sources);
    const d = x.duration;
    const duration = (d && (d.milliseconds || d.totalMilliseconds)) || x.duration_ms || (typeof d === "number" ? d : 0) || Number(md.duration) || 0;
    const artists = Array.from(new Set([...names(x.artists), ...names(x.firstArtist), ...names(x.otherArtists)]));
    return {
      uri: x.uri,
      name: String(x.name || md.title || ""),
      artists: artists.join(", ") || String(md.artist_name || ""),
      image: pickImage(art) || toHttp(md.image_url || md.image_large_url || "") || cover || "",
      duration: Math.round(duration) || 0,
    };
  }
  // A song in Local Files, or just its link, which says the most important
  // things itself: spotify:local:artist:album:title:seconds.
  const unlink = (v) => { try { return decodeURIComponent(v.replace(/\+/g, " ")); } catch (_) { return v; } };
  function toLocal(x) {
    if (x && x.track && typeof x.track === "object" && !LOCAL.test(x.uri || "")) x = x.track;
    const uri = typeof x === "string" ? x : String((x && x.uri) || "");
    if (!LOCAL.test(uri)) return null;
    const [artist, , title, seconds] = uri.split(":").slice(2).map(unlink);
    const by = names(x.artists).join(", ") || artist || "";
    const named = by ? { artist: by, title: x.name || title } : fromName(x.name || title);
    return { uri, name: named.title || "Audio file", artists: named.artist, image: "", duration: (x.duration && x.duration.milliseconds) || (Number(seconds) || 0) * 1000 };
  }
  const playable = (it) => !!it && it.isPlayable !== false
    && !(it.playability && it.playability.playable === false)
    && !(it.track && it.track.playability && it.track.playability.playable === false);

  const cache = new Map();
  function remember(t) {
    if (t && t.name) {
      cache.set(t.uri, t);
      if (cache.size > 3000) cache.delete(cache.keys().next().value);
    }
    return t;
  }
  async function gql(name, vars) {
    const S = spice(), G = S && S.GraphQL;
    if (!G || !G.Definitions || !G.Definitions[name] || typeof G.Request !== "function") throw new Error("no " + name);
    const r = await G.Request(G.Definitions[name], vars);
    if (!r || (r.errors && !r.data)) throw new Error(name + " failed");
    return r.data;
  }
  async function web(url) {
    const S = spice();
    if (!S || !S.CosmosAsync) throw new Error("no CosmosAsync");
    return S.CosmosAsync.get(url);
  }

  // Names, artists, covers and lengths for song links.
  async function lookup(uris) {
    const local = uris.filter((u) => LOCAL.test(u) && !cache.has(u));
    if (local.length) {
      try { Object.values(await spice().Platform.LocalFilesAPI.getTracksByUri(local)).forEach((t) => remember(toLocal(t))); } catch (_) {}
    }
    let need = Array.from(new Set(uris.filter((u) => TRACK.test(u) && !cache.has(u))));
    for (let i = 0; i < need.length; i += 50) {
      try {
        const d = await gql("decorateContextTracks", { uris: need.slice(i, i + 50) });
        for (const t of (d && d.tracks) || []) remember(toTrack(t));
      } catch (_) { break; }
    }
    need = need.filter((u) => !cache.has(u));
    for (let i = 0; i < need.length; i += 50) {
      try {
        const r = await web("https://api.spotify.com/v1/tracks?ids=" + need.slice(i, i + 50).map((u) => u.slice(14)).join(","));
        for (const t of (r && r.tracks) || []) remember(toTrack(t));
      } catch (_) { break; }
    }
    need = need.filter((u) => !cache.has(u));
    await pool(need.slice(0, 40), 4, async (u) => {
      try { const d = await gql("getTrack", { uri: u }); remember(toTrack(Object.assign({}, d && d.trackUnion, { uri: u }))); } catch (_) {}
    });
    return uris.filter(isSong).map((u) => cache.get(u) || toLocal(u) || { uri: u, name: "", artists: "", image: "", duration: 0 });
  }

  function typeOf(uri) {
    uri = String(uri || "");
    if (TRACK.test(uri)) return "track";
    if (/^spotify:album:[A-Za-z0-9]{22}$/.test(uri)) return "album";
    if (/^spotify:(user:[^:]+:)?playlist:[A-Za-z0-9]{22}$/.test(uri)) return "playlist";
    if (/^spotify:(collection(:tracks)?|user:[^:]+:collection)$/.test(uri)) return "liked";
    if (/^spotify:artist:[A-Za-z0-9]{22}$/.test(uri)) return "artist";
    if (LOCAL.test(uri)) return "local";
    if (/^spotify:(collection:|internal:)?local-files$/.test(uri)) return "localfiles";
    return "";
  }
  const isSong = (uri) => /^(track|local)$/.test(typeOf(uri));
  const isList = (uri) => !!typeOf(uri) && !isSong(uri);
  function rows(items, cover) {
    const out = [];
    for (const it of Array.isArray(items) ? items : []) {
      if (!playable(it)) continue;
      const t = remember(toTrack(it, cover) || toLocal(it));
      if (t) out.push(Object.assign({}, t, { uid: it.uid || (it.track && it.track.uid) || "" }));
    }
    return out;
  }
  // The songs of a playlist, album, artist (top songs), Liked Songs or Local
  // Files, with the list's name and cover.
  async function listOf(uri, opts = {}) {
    const P = (spice() || {}).Platform || {};
    const offset = opts.offset || 0, limit = opts.limit || MAX_ADD;
    switch (typeOf(uri)) {
      case "playlist": {
        const r = await P.PlaylistAPI.getContents(uri, { offset, limit });
        let name = "", image = "";
        try { const m = await P.PlaylistAPI.getMetadata(uri); name = m && m.name; image = pickImage(m && m.images); } catch (_) {}
        return { name: name || "Playlist", image, tracks: rows(r && r.items), total: (r && r.totalLength) || 0 };
      }
      case "album": {
        try {
          const a = ((await gql("getAlbum", { uri, locale: "", offset: 0, limit: 50 })) || {}).albumUnion || {};
          const list = a.tracksV2 || a.tracks || {};
          const image = pickImage(a.coverArt && a.coverArt.sources);
          return { name: a.name || "Album", image, tracks: rows(list.items, image) };
        } catch (_) {
          const a = (await web("https://api.spotify.com/v1/albums/" + uri.split(":")[2])) || {};
          const image = pickImage(a.images);
          return { name: a.name || "Album", image, tracks: rows(a.tracks && a.tracks.items, image) };
        }
      }
      case "liked": {
        const r = await P.LibraryAPI.getTracks({ offset, limit });
        return { name: "Liked Songs", image: "", tracks: rows(r && r.items), total: (r && r.totalLength) || 0 };
      }
      case "artist": {
        const a = ((await gql("queryArtistOverview", { uri, locale: "", includePrerelease: false })) || {}).artistUnion || {};
        const top = (a.discography && a.discography.topTracks && a.discography.topTracks.items) || [];
        const image = pickImage(a.visuals && a.visuals.avatarImage && a.visuals.avatarImage.sources);
        return { name: ((a.profile && a.profile.name) || "Artist") + " · Top songs", image, tracks: rows(top) };
      }
      case "localfiles":
        return { name: "Local Files", image: "", tracks: rows(await P.LocalFilesAPI.getTracks()).slice(offset, offset + limit) };
      case "track": case "local":
        return { name: "", image: "", tracks: (await lookup([uri])).filter((t) => t.name) };
      default:
        return { name: "", image: "", tracks: [] };
    }
  }

  /* ---- similar songs ---- */
  // Nobody picked anything more: the lobby server asks one listener for songs
  // that go with the last ones. They come from Spotify itself: the song's
  // radio, the same as "Go to song radio". Without one it's the artist and
  // artists like them, then your Liked Songs, so the music doesn't just stop.

  const ENOUGH = 15;       // songs that will do
  const FIND_MS = 15000;   // looking takes this long at most (the lobby server waits 20 seconds)

  async function radio(uri) {
    const host = "https://spclient.wg.spotify.com/inspiredby-mix/v2", path = "/seed_to_playlist/";
    let body = null;
    try {
      const r = await spice().Platform.RequestBuilder.build().withHost(host).withPath(path + uri)
        .withQueryParameters({ "response-format": "json" }).withoutMarket().withEndpointIdentifier(path + "{uri}").send();
      body = r && r.body;
    } catch (_) {}
    if (!body || !Array.isArray(body.mediaItems)) body = await web(host + path + uri + "?response-format=json");
    const list = ((body && body.mediaItems) || []).map((i) => (i && i.uri) || "").find((u) => typeOf(u) === "playlist");
    return list ? (await listOf(list, { limit: 60 })).tracks : [];
  }

  // Top songs of the song's artist and of a few artists like them.
  async function fromArtists(uri) {
    const artists = (v) => ((v && v.items) || []).map((i) => (i && i.uri) || "").filter((u) => typeOf(u) === "artist");
    const t = ((await gql("getTrack", { uri })) || {}).trackUnion || {};
    const first = artists(t.firstArtist)[0] || artists(t.artists)[0];
    if (!first) return [];
    const a = ((await gql("queryArtistOverview", { uri: first, locale: "", includePrerelease: false })) || {}).artistUnion || {};
    const like = shuffle(artists(a.relatedContent && a.relatedContent.relatedArtists)).slice(0, 4);
    return (await Promise.all([first, ...like].map((u) => listOf(u).then((l) => l.tracks, () => [])))).flat();
  }

  // The Spotify song a file is, or one with a similar name.
  async function findSong(text) {
    const first = (v, deep = 0) => {
      if (!v || typeof v !== "object" || deep > 12) return "";
      if (TRACK.test(v.uri || "")) return v.uri;
      for (const k of Object.keys(v)) { const u = first(v[k], deep + 1); if (u) return u; }
      return "";
    };
    for (const search of [
      () => gql("searchModalResults", { searchTerm: text, offset: 0, limit: 10, numberOfTopResults: 10, includeAuthors: false }),
      () => web("https://api.spotify.com/v1/search?type=track&limit=5&q=" + encodeURIComponent(text)),
    ]) {
      try { const uri = first(await within(search(), 4000)); if (uri) return uri; } catch (_) {}
    }
    return "";
  }

  // seeds: the songs to go by, the most important one first.
  async function similar(seeds) {
    const until = Date.now() + FIND_MS, found = new Map(), songs = [], vague = [];
    for (const s of seeds.slice(0, 3)) {
      if (TRACK.test(s.uri || "")) songs.push(s.uri);
      else if (s.name && s.artists) songs.push(await findSong(s.artists + " " + s.name)); // someone's own file
      else if (s.name) vague.push(s.name);
    }
    if (!songs.some(Boolean)) for (const v of vague) songs.push(await findSong(v));
    const from = Array.from(new Set(songs.filter(Boolean)));
    const ways = [
      ...from.map((u) => () => radio(u)),
      ...from.slice(0, 2).map((u) => () => fromArtists(u)),
      async () => (found.size ? [] : (await listOf("spotify:collection:tracks", { limit: 200 })).tracks),
    ];
    for (const way of ways) {
      const left = until - Date.now();
      if (found.size >= ENOUGH || left < 500) break;
      try { for (const t of await within(way(), Math.min(6000, left))) if (t.name && TRACK.test(t.uri) && !from.includes(t.uri)) found.set(t.uri, strip(t)); } catch (e) { warn("similar", e); }
    }
    return shuffle(Array.from(found.values())).slice(0, 40);
  }

  let asked = 0; // the lobby server's last question for similar songs we took on
  async function onAsk(ask) {
    if (!ask || ask.to !== T.you || ask.id === asked) return;
    asked = ask.id;
    const still = () => steering() && !!T.room.ask && T.room.ask.id === ask.id;
    await M.sleep(600); // while someone clicks through songs, only the last question counts
    if (!still()) return;
    let tracks = [];
    try { tracks = await similar(Array.isArray(ask.seeds) ? ask.seeds : []); } catch (e) { warn("similar", e); }
    if (still()) send({ type: "suggest", id: ask.id, tracks }); // none: the next listener is asked
  }

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  const T = {
    status: "idle", // idle | connecting | live | reconnecting
    room: null,     // what the lobby server said last (queue and list kept between updates)
    you: "",
    code: "",
    note: "",       // why the last lobby ended, or joining didn't work
    sync: "",       // ok | loading | ad | hold | unavailable | file | waiting | blocked
    files: false,   // the lobby server passes files on
    autoplay: false, // …and goes on with similar songs
    invites: false,  // …and has a page for invite links
    quiz: false,     // …and plays song quizzes
    undo: false,     // …and puts back what you just removed
  };
  const diary = (text) => { if (M.report) M.report.note(text); }; // for "Report a problem"
  const views = new Set();
  function emit(kind = "state") {
    badge();
    for (const fn of Array.from(views)) { try { fn(kind); } catch (e) { warn("view", e); } }
  }

  let ws = null, retryTimer = 0, retries = 0, welcomed = false, creating = false, rejoining = false;
  let pingTimer = 0, loopTimer = 0, endTimer = 0, kickTimer = 0, connectTimer = 0, lastPing = 0, lastPong = 0;
  let offset = 0, samples = [], clockReady = false;
  let hold = false, pending = null, lastSeek = 0, adopt = null, lastQid = null, settle = null, armed = null, lastMenu = null;
  const adds = []; // what to say when the lobby confirms an add, oldest first
  const openGroups = new Set(); // playlists in the queue you opened up
  const failed = new Set(), told = new Set();
  const removing = new Map(); // what you clicked away -> its name, until the lobby confirms it
  const removed = [];         // …and what can come back: { id, count, name, at }
  let closeUndo = () => {};
  let answered = null; // { quiz, round, i }: what you just picked in a quiz
  let closed = 0;      // the quiz whose result you've put away
  let quizzing = false; // the songs for a quiz are being read

  const isHost = () => !!T.room && T.room.host === T.you;
  const canControl = () => !!T.room && (isHost() || !!(T.room.settings && T.room.settings.guestsControl));
  const serverNow = () => Date.now() + offset;
  // While a quiz is on, it says what plays. Until the reveal, which song that is
  // stays a secret.
  const quizOn = () => T.status === "live" && !!T.room && !!T.room.quiz && T.room.quiz.phase !== "done";
  const guessing = () => quizOn() && T.room.quiz.phase !== "reveal";
  function expected(r) {
    if (!r || !r.now) return 0;
    const p = r.play.paused ? r.play.pos : r.play.pos + (serverNow() - r.play.at);
    const d = r.now.duration;
    return Math.max(0, d ? Math.min(p, d) : p);
  }

  /* ------------------------------------------------------------------ */
  /* Talking to the lobby server                                         */
  /* ------------------------------------------------------------------ */

  let me = null;
  async function profile() {
    if (me) return me;
    try {
      const P = (spice() || {}).Platform;
      const u = P && P.UserAPI ? await P.UserAPI.getUser() : null;
      if (u && (u.displayName || u.username)) me = { name: String(u.displayName || u.username).slice(0, 40), avatar: pickImage(u.images, 120) };
    } catch (_) {}
    return me || { name: "Listener", avatar: "" };
  }

  function send(msg) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch (_) { return false; }
  }
  function command(msg) {
    if (send(msg)) return true;
    toast("Not connected to the lobby right now");
    return false;
  }

  function open(path) {
    const base = serverURL();
    if (!base) { end("no_server"); return; }
    clearTimeout(retryTimer);
    let sock;
    try { sock = new WebSocket(base + path); } catch (e) { warn("socket", e); end("offline"); return; }
    ws = sock;
    sock.binaryType = "arraybuffer"; // pieces of files
    clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      if (ws !== sock || T.status === "live") return;
      ws = null;
      try { sock.close(); } catch (_) {}
      onClosed(1006);
    }, 10000);
    sock.onopen = () => {
      if (ws !== sock) return;
      profile().then((p) => { if (ws === sock) send({ type: "hello", key: myKey(), name: p.name, avatar: p.avatar, v: PROTOCOL }); });
    };
    sock.onmessage = (e) => { if (ws === sock) { if (typeof e.data === "string") onMessage(e.data); else onPiece(e.data); } };
    sock.onclose = (e) => { if (ws === sock) onClosed(e.code); };
    sock.onerror = () => {}; // the close that follows says what happened
  }

  function create() {
    if (T.status !== "idle") return;
    Object.assign(T, { note: "", status: "connecting", code: "" });
    welcomed = false; retries = 0; creating = true; rejoining = false;
    emit();
    open("/v1/create");
  }
  function join(code, quiet) {
    const c = codeIn(code);
    if (!c) { T.note = "That code doesn't look right: it's 6 letters and numbers, like K7Q-M2P."; emit(); return false; }
    if (T.status !== "idle") return false;
    Object.assign(T, { note: "", status: quiet ? "reconnecting" : "connecting", code: c });
    welcomed = false; retries = 0; creating = false; rejoining = !!quiet;
    emit();
    open("/v1/join/" + c);
    return true;
  }
  function leave() {
    if (T.status === "idle") return;
    send({ type: "leave" });
    end("left");
    const t = tied();
    toast("You left the lobby" + (t ? ". " + t.note : ""), t ? 5000 : 2400);
  }

  /* ---- Invite links ---- */
  // <lobby server>/j/<code> is a small web page (together/src/invite.js). It
  // opens Spotify at Moggtify's page /moggtify/join/<code>, or the web player
  // with #moggtify=<code>. Either way you end up in that lobby.

  let invite = ""; // the lobby a link leads to, while you're still in another one
  let linked = null; // the code of a link this page was opened with ("": a broken one)
  const inviteLink = () => serverURL().replace(/^ws/i, "http") + "/j/" + T.room.code;
  const router = () => { const P = (spice() || {}).Platform; return (P && P.History) || null; };

  function openInvite(code) {
    M.hub.open("together");
    if (!code) { toast("That invite link isn't complete. Ask your friend to copy it again.", 4000); return; }
    if (T.code === code && T.status !== "idle") { if (T.status === "live") toast("You're already in this lobby"); return; }
    if (T.status === "live") { invite = code; emit(); return; } // you choose, see inviteView
    if (T.status !== "idle") end("left");
    join(code);
  }
  // The address turns back into the plain page at once: going back or
  // reloading must not join again.
  function followLink() {
    const H = router(), at = String((H && H.location && H.location.pathname) || "");
    if (at.startsWith(M.page.path + "/join/")) {
      linked = codeIn(at);
      try { H.replace(M.page.path); } catch (e) { warn("address", e); }
    }
    if (linked == null) return false;
    const code = linked;
    linked = null;
    openInvite(code);
    return true;
  }
  if (/[#&]moggtify=/.test(location.hash)) { // read before the web player looks at its address
    linked = codeIn(location.hash);
    try { window.history.replaceState(window.history.state, "", location.pathname + location.search); } catch (_) {}
  }

  function onMessage(data) {
    let m;
    try { m = JSON.parse(data); } catch (_) { return; }
    if (!m || typeof m !== "object") return;
    switch (m.type) {
      case "welcome": onWelcome(m); break;
      case "state": setRoom(m.state); break;
      case "pong": onPong(m); break;
      case "added": {
        const n = m.count || 0, d = m.dropped || 0;
        const a = adds.shift() || {};
        const said = a.note || (a.name ? "Added “" + a.name + "” (" + n + (n === 1 ? " song)" : " songs)") : n === 1 ? "Added to the lobby's queue" : "Added " + n + " songs to the lobby's queue");
        toast(said + (d ? " · " + d + " didn't fit" : "") + (a.lost ? " · " + a.lost + " couldn't be read" : ""));
        break;
      }
      case "removed": onRemoved(m); break;
      case "get": onGet(m); break;
      case "got": onGot(m); break;
      case "nofile": onNoFile(m); break;
      case "error": onError(m); break;
      case "kicked": end("kicked"); break;
      case "closed": end("closed"); break;
    }
  }

  function onWelcome(m) {
    clearTimeout(connectTimer);
    const fresh = !welcomed;
    diary(fresh ? "in a lobby" : "back in the lobby");
    welcomed = true; retries = 0;
    T.you = String(m.you || "");
    T.status = "live";
    T.note = "";
    const can = Array.isArray(m.features) ? m.features : [];
    T.files = can.includes("files");
    T.autoplay = can.includes("autoplay");
    T.invites = can.includes("invites");
    T.quiz = can.includes("quiz");
    T.undo = can.includes("undo");
    asked = 0;
    if (answered && !((m.state && m.state.quiz && m.state.quiz.answered) || []).includes(T.you)) answered = null; // it never got there
    resetTransfers(); // what was on its way when the line dropped is lost: asked for again
    // Clock: a few quick pings now, then one every 15 seconds.
    samples = []; clockReady = false; lastPing = 0; lastPong = Date.now();
    [0, 350, 900, 1700].forEach((ms) => setTimeout(ping, ms));
    clearInterval(pingTimer); pingTimer = setInterval(heartbeat, 15000);
    setTimeout(() => { if (!clockReady) { clockReady = true; sync(); } }, 2000);
    engage();
    if (!mine.size) for (const x of [].concat(readJSON(FILES_KEY) || [])) if (x && x.fid && LOCAL.test(x.uri)) mine.set(x.fid, x); // back after a restart
    setRoom(m.state, true);
    dropStale();
    T.code = (T.room && T.room.code) || T.code;
    writeJSON(LOBBY_KEY, { code: T.code, at: Date.now() });
    clearInterval(loopTimer); loopTimer = setInterval(() => sync(), 1000);
    if (fresh) {
      if (creating) {
        toast("Lobby " + fmtCode(T.code) + " is open: invite your friends", 3500);
        setTimeout(adoptLocal, 400); // what you were listening to keeps going, now for everyone
      } else toast((rejoining ? "Back in lobby " : "You're in lobby ") + fmtCode(T.code));
    }
    creating = false; rejoining = false;
  }

  function setRoom(s, welcome) {
    if (!s || typeof s !== "object" || !Array.isArray(s.members)) return;
    const prev = T.room;
    if (!s.lists) { s.queue = prev ? prev.queue : []; s.context = prev ? prev.context : null; s.groups = prev ? prev.groups : {}; s.auto = prev ? prev.auto : []; }
    s.queue = Array.isArray(s.queue) ? s.queue : [];
    s.auto = Array.isArray(s.auto) ? s.auto : [];
    s.groups = s.groups && typeof s.groups === "object" ? s.groups : {};
    const q = s.quiz;
    s.quiz = q && s.now && Array.isArray(q.answers) && Array.isArray(q.answered) && q.picks && q.scores ? q : null;
    for (const g of Array.from(openGroups)) if (!s.groups[g]) openGroups.delete(g);
    T.room = s;
    if (prev && isFile(prev.now) && (!s.now || s.now.qid !== prev.now.qid)) {
      recent.unshift(fidOf(prev.now));
      recent.length = Math.min(recent.length, 3);
    }
    if (prev && !welcome) announce(prev, s);
    const saved = readJSON(LOBBY_KEY);
    if (T.status === "live" && (!saved || Date.now() - (saved.at || 0) > 60000)) writeJSON(LOBBY_KEY, { code: s.code, at: Date.now() });
    if (clockReady) sync();
    onAsk(s.ask);
    emit();
  }

  function announce(a, b) {
    const before = new Set(a.members.map((m) => m.id));
    const after = new Set(b.members.map((m) => m.id));
    for (const m of b.members) if (!before.has(m.id) && m.id !== T.you) toast(m.name + " joined the lobby");
    for (const m of a.members) if (!after.has(m.id) && m.id !== T.you) toast(m.name + " left the lobby");
    if (b.host === T.you && a.host !== T.you) toast("You're the host now");
    announceQuiz(a, b);
    // Somebody paused it for everyone: say who, or it looks like a fault.
    const by = pausedBy(b);
    if (by && by !== T.you && !pausedBy(a)) toast((who(b, by) || "Someone") + " paused the music", 4000);
    if (isFile(b.now) && b.now.by !== T.you && (!a.now || a.now.qid !== b.now.qid)) {
      const m = b.members.find((x) => x.id === b.now.by);
      toast("“" + b.now.name + "” · a file from " + (m ? m.name : "the lobby"));
    }
    if (b.host !== T.you && a.settings && b.settings && a.settings.guestsControl !== b.settings.guestsControl) {
      toast(b.settings.guestsControl ? "Everyone can control playback now" : "Only the host controls playback now");
    }
  }

  const ERRORS = {
    not_allowed: "Only the host controls playback in this lobby",
    host_only: "Only the host can do that",
    queue_full: "The lobby's queue is full",
    no_tracks: "Couldn't add that: no songs found",
    slow_down: "Easy, slow down a little",
    bad_track: "That can't be played in a lobby",
    quiz: "Not while the song quiz is on",
    quiz_songs: "That list has too few songs for a quiz",
  };
  function onError(m) {
    const c = String(m.code || "");
    if (m.for === "piece") { // sending a file: wait a moment, or stop for now
      if (c === "files_busy") { sends.length = 0; toast("This lobby passed on a lot of files this hour. Try again later.", 4000); }
      else sendPause = Date.now() + 1000;
      return;
    }
    if (["not_found", "kicked", "full", "bad_key"].includes(c)) { end(c); return; } // joining was refused
    if (m.for === "add") adds.shift();
    toast(m.for === "undo" && c === "gone" ? "That can't be undone any more" : ERRORS[c] || "");
  }

  const CLOSE = { 4000: "elsewhere", 4400: "bad_key", 4403: "kicked", 4404: "not_found", 4409: "full", 4410: "closed", 4503: "busy" };
  function onClosed(code) {
    ws = null;
    if (CLOSE[code]) { end(CLOSE[code]); return; }
    if (T.status === "idle") return;
    if (!welcomed && retries >= 2) { end(rejoining ? "expired_offline" : "offline"); return; }
    // Dropped: try again. The lobby keeps your spot for two minutes.
    clearInterval(pingTimer); clearInterval(loopTimer); clearTimeout(endTimer);
    if (welcomed && T.status === "live") diary("the line to the lobby dropped");
    if (welcomed) T.status = "reconnecting";
    // A short drop doesn't give a quiz's song away.
    setTimeout(() => { if (T.status !== "live" && shown && shown.secret) hideFile(); }, 6000);
    emit();
    const delay = Math.min(15000, 1000 * Math.pow(2, retries++)) + Math.floor(Math.random() * 400);
    retryTimer = setTimeout(() => {
      if (T.status === "reconnecting" || T.status === "connecting") open(T.code ? "/v1/join/" + T.code : "/v1/create");
    }, delay);
  }

  const NOTES = {
    kicked: "The host removed you from the lobby.",
    closed: "The lobby has closed.",
    not_found: "There's no lobby with that code. Check it and try again.",
    full: "That lobby is full.",
    bad_key: "Couldn't join. Try again.",
    elsewhere: "This lobby was opened somewhere else.",
    busy: "Couldn't open a lobby. Try again in a moment.",
    offline: "Can't reach the lobby server right now. Try again in a moment.",
    no_server: "Listen together isn't set up in this version yet.",
  };
  function end(reason) {
    if (reason === "not_found" && welcomed) reason = "closed";
    else if (reason === "not_found" && rejoining) reason = "expired"; // last time's lobby is gone
    const wasIn = welcomed;
    if (wasIn) diary("out of the lobby (" + reason + ")");
    const song = T.room && T.room.now && !isFile(T.room.now) ? T.room.now.uri : "", starting = !!pending;
    clearInterval(pingTimer); clearInterval(loopTimer); clearTimeout(endTimer); clearTimeout(retryTimer); clearTimeout(connectTimer);
    const sock = ws;
    ws = null;
    if (sock) { try { sock.close(1000, "bye"); } catch (_) {} }
    disengage();
    Object.assign(T, { status: "idle", room: null, you: "", code: "", sync: "", note: NOTES[reason] || "" });
    clearTimeout(armed && armed.timer); armed = null;
    welcomed = false; creating = false; rejoining = false; invite = ""; hold = false; pending = null; adopt = null; lastQid = null; settle = null; lastMenu = null; adds.length = 0; openGroups.clear();
    failed.clear(); told.clear();
    resetTransfers();
    dropJobs();
    dropAudio();
    hideFile();
    for (const fid of Array.from(have.keys())) forget(fid);
    mine.clear(); missing.clear(); blobs.clear(); videos.clear(); wantSave.clear();
    gains.clear(); measuring.clear(); removing.clear(); removed.length = 0; closeUndo(); answered = null; closed = 0;
    recent.length = 0; T.files = false; T.autoplay = false; T.invites = false; T.quiz = false; T.undo = false; asked = 0; readyFor = null; blocked = false;
    if (reason !== "expired_offline") { writeJSON(LOBBY_KEY, null); writeJSON(FILES_KEY, null); }
    if (wasIn && (reason === "left" || reason === "kicked")) hush(song, starting);
    wasTogether = wasIn;
    if (wasIn && (reason === "kicked" || reason === "closed")) toast(T.note, 4000);
    emit();
  }

  // You're out: the lobby's song stops here too, or both of you would go on
  // hearing the same as if you were still connected. An ad plays out first,
  // and a song that's just starting is stopped once it's on.
  function hush(uri, starting) {
    const until = Date.now() + 5000, adUntil = Date.now() + 120000;
    const look = () => {
      const L = uri && T.status === "idle" ? local() : null;
      if (!L) return;
      if (L.ad ? Date.now() < adUntil : L.uri !== uri && starting && Date.now() < until) setTimeout(look, 500);
      else if (!L.ad && L.uri === uri && !L.paused) call("pause");
    };
    look();
  }

  // Spotify itself can tie you to someone as well: in a Jam, or when one
  // account is used on two PCs (then Spotify plays on only one of them, and
  // each steers the other). That goes on without the lobby, so the tab says
  // so and offers the way out. Speakers and TVs are fine: you picked them.
  let wasTogether = false;
  function tied() {
    const P = (spice() || {}).Platform || {};
    try {
      const j = P.SocialConnectAPI && P.SocialConnectAPI.getCurrentSession();
      const others = j ? (j.sessionMembers || []).filter((m) => m && !m.isCurrentUser) : [];
      if (others.length) {
        const mate = others.length === 1 && others[0].displayName;
        const own = !!j.isSessionOwner;
        return {
          key: "jam " + own + others.length,
          text: "You're in a Spotify Jam with " + (mate || others.length + " others") + ". That's Spotify's own and goes on without the lobby.",
          note: "You're still in a Spotify Jam: end it in the Together tab.",
          button: own ? "End the Jam" : "Leave the Jam",
          free: () => (own ? P.SocialConnectAPI.deleteSession() : P.SocialConnectAPI.leaveSession()),
        };
      }
    } catch (e) { warn("jam", e); }
    try {
      const st = P.ConnectAPI && P.ConnectAPI.getState(), d = st && st.activeDevice;
      const here = ((st && st.devices) || []).find((x) => x.isLocal);
      if (d && !d.isLocal && here && /^(computer|smartphone|tablet)$/i.test(d.type)) {
        return {
          key: "device " + d.id,
          text: "Spotify plays on “" + d.name + "”, not here. One account plays on one device at a time.",
          note: "Spotify still plays on “" + d.name + "”: change that in the Together tab.",
          button: "Play here",
          free: () => P.ConnectAPI.transferPlayback(here.id, {}),
        };
      }
    } catch (e) { warn("device", e); }
    return null;
  }

  function ping() { send({ type: "ping", t: Date.now() }); }
  // Every 15 seconds. The line is dead when the previous heartbeat's ping
  // never got its pong. (Not "no pong for N seconds": a minimized Spotify may
  // run this only once a minute.)
  function heartbeat() {
    if (T.status === "live" && ws && lastPing && lastPong < lastPing && Date.now() - lastPing > 10000) {
      const sock = ws;
      ws = null;
      try { sock.close(); } catch (_) {}
      onClosed(1006);
      return;
    }
    lastPing = Date.now();
    ping();
  }
  function onPong(m) {
    lastPong = Date.now();
    const now = Date.now(), rtt = now - Number(m.t), s = Number(m.s);
    if (!(rtt >= 0 && rtt < 15000) || !Number.isFinite(s)) return;
    samples.push({ rtt, off: s + rtt / 2 - now });
    if (samples.length > 10) samples.shift();
    offset = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
    if (!clockReady) { clockReady = true; sync(); }
  }

  /* ------------------------------------------------------------------ */
  /* The player: keep yours where the lobby is                          */
  /* ------------------------------------------------------------------ */

  const api = () => { try { return M.player.api(); } catch (_) { return null; } };
  function isAd(item) {
    if (!item) return false;
    const md = item.metadata || {};
    return item.type === "ad" || item.provider === "ad" || /^spotify:ad:/.test(item.uri || "") || md.is_advertisement === "true" || md.is_advertisement === true;
  }
  function local() {
    const a = api();
    let st = null;
    try { st = a && typeof a.getState === "function" ? a.getState() : null; } catch (_) {}
    if (made.has(st)) st = real; // it shows a file: what's behind it?
    if (!st) return null;
    const item = st.item || null;
    const paused = !!st.isPaused || !item;
    const base = Number(st.positionAsOfTimestamp) || 0;
    const pos = paused ? base : base + Math.max(0, Date.now() - (Number(st.timestamp) || Date.now())) * (Number(st.speed) || 1);
    const d = (item && item.duration && (item.duration.milliseconds || item.duration.totalMilliseconds)) || Number(st.duration) || 0;
    return { item, uri: (item && item.uri) || "", paused, pos: Math.max(0, pos), duration: d, ad: isAd(item), buffering: !!st.isBuffering, shuffle: !!st.shuffle };
  }

  // While you're in a lobby, Spotify's own play, pause, skip, seek and "Add to
  // queue" (also dragging songs into the queue) go to the lobby. The originals
  // stay at hand for what we do ourselves.
  const PATCH = ["play", "pause", "resume", "skipToNext", "skipToPrevious", "skipTo", "seekTo", "seekBy", "addToQueue", "insertIntoQueue", "getQueue"];
  let patched = null;
  function engage() {
    const a = api();
    if (!a) return false;
    if (patched && patched.api === a) return true;
    disengage();
    const saved = {}, orig = {};
    for (const n of PATCH) {
      if (typeof a[n] !== "function") continue;
      saved[n] = Object.prototype.hasOwnProperty.call(a, n) ? { own: a[n] } : null;
      orig[n] = a[n].bind(a);
      a[n] = function (...args) { return route(n, args); };
    }
    patched = { api: a, saved, orig, untap: tap(a) };
    return true;
  }
  function disengage() {
    if (!patched) return;
    const { api: a, saved, untap } = patched;
    if (untap) untap();
    for (const n of Object.keys(saved)) {
      try { if (saved[n]) a[n] = saved[n].own; else delete a[n]; } catch (_) {}
    }
    patched = null;
  }
  function call(n, ...args) {
    try {
      const f = patched && patched.orig[n];
      const a = api();
      const r = f ? f(...args) : a && typeof a[n] === "function" ? a[n](...args) : undefined;
      if (r && typeof r.catch === "function") r.catch((e) => warn(n, e));
      return r;
    } catch (e) { warn(n, e); return undefined; }
  }

  const steering = () => T.status === "live" && !!T.room;
  function route(n, args) {
    if (n === "getQueue") return discreet(call(n));
    if (!steering()) return shown && !/queue/i.test(n) ? offline(n, args) : call(n, ...args);
    // Adding goes to the lobby even while an ad plays here.
    if (n === "addToQueue" || n === "insertIntoQueue") { addFromSpotify(args[0]).catch((e) => warn(n, e)); return done(); }
    const L = local();
    if (L && L.ad) return call(n, ...args);
    try {
      switch (n) {
        case "play": return onPlay(args[0] || {}, args[1], args[2] || {});
        case "pause": return onPause();
        case "resume": return onResume();
        case "skipToNext": return onNext();
        case "skipToPrevious": return onPrev();
        case "skipTo": return onSkipTo(args[0]);
        case "seekTo": return !isFile(T.room.now) ? onSeek(Number(args[0])) : shown ? fileSeek(Number(args[0])) : done();
        case "seekBy": return isFile(T.room.now) ? fileSeek(expected(T.room) + Number(args[0])) : onSeek((L ? L.pos : 0) + Number(args[0]));
      }
    } catch (e) { warn(n, e); }
    return call(n, ...args);
  }
  const done = () => Promise.resolve();
  function deny() { toast("Only the host controls playback in this lobby"); return done(); }

  // The line to the lobby is down for a moment, but its file goes on here.
  function offline(n, args) {
    if (n === "play" || n === "skipTo" || shown.secret) { stopFile(); hideFile(); return call(n, ...args); }
    if (n === "pause" || n === "resume") {
      hold = n === "pause";
      showFile(enforceFile(T.room, local()));
    } else toast("Not connected to the lobby right now");
    return done();
  }

  // A quiz plays its own songs, one after the other.
  function notNow() { if (shown) tellFile(); toast(ERRORS.quiz); return done(); }

  function onPause() {
    if (!T.room.now) return call("pause");
    if (!canControl() || quizOn()) {
      // Guests can still take a break: just for them, the lobby goes on.
      hold = true;
      call("pause");
      sync();
      emit();
      toast("Paused just for you. Press play to catch up");
      return done();
    }
    call("pause");
    command({ type: "pause" });
    return done();
  }
  function onResume() {
    const r = T.room;
    if (hold) { hold = false; lastSeek = 0; emit(); sync(true); return done(); }
    if (quizOn()) { sync(true); return done(); }
    if (!r.now) {
      // Nothing on in the lobby: what you start becomes everyone's.
      const res = call("resume");
      if (canControl()) setTimeout(adoptLocal, 500);
      return res || done();
    }
    if (isFile(r.now)) {
      if (blocked) { unblock(); return done(); }
      if (!r.play.paused) { // for everyone it's playing already
        if (!shown) return onPause(); // Spotify shows its own song, so its button always says play
        sync(true);
        if (T.sync === "unavailable") toast(syncTip(T.sync), 5000);
        return done();
      }
      if (!canControl()) return deny();
      command({ type: "resume" });
      return done();
    }
    if (!canControl()) return deny();
    if (r.play.paused) { call("resume"); command({ type: "resume" }); } else sync(true);
    return done();
  }
  function onNext() { if (!canControl()) return deny(); if (guessing()) return notNow(); command({ type: "next" }); return done(); }
  function onPrev() { if (!canControl()) return deny(); if (quizOn()) return notNow(); command({ type: "prev" }); return done(); }
  function onSeek(ms) {
    if (!Number.isFinite(ms)) return done();
    const pos = Math.max(0, Math.round(ms));
    if (!T.room.now) return call("seekTo", pos);
    if (quizOn()) return notNow();
    if (!canControl()) return deny();
    lastSeek = Date.now();
    call("seekTo", pos);
    command({ type: "seek", pos });
    return done();
  }
  function onSkipTo(item) {
    const uri = item && (item.uri || (item.track && item.track.uri));
    return isSong(uri) ? onPlay({ uri }, ORIGIN, {}) : call("skipTo", item);
  }
  const uriList = (items) => (Array.isArray(items) ? items : [items])
    .map((i) => (typeof i === "string" ? i : i && (i.uri || (i.track && i.track.uri))))
    .filter((u) => typeof u === "string" && u);

  // What did they click? The song, and the songs after it in its list.
  async function resolvePlay(context, options) {
    const uri = String(context.uri || "");
    const skip = options.skipTo || {};
    const type = typeOf(uri);
    const one = async (u) => { const [t] = await lookup([u]); return t && t.name ? { track: strip(t) } : null; };
    if (isSong(uri)) return one(uri);
    if (!type) return isSong(skip.uri) ? one(skip.uri) : null;
    const picked = !!(skip.uid || skip.uri);
    const want = (t) => (skip.uid ? t.uid === skip.uid : t.uri === skip.uri);
    const paged = type === "playlist" || type === "liked";
    const index = Number(skip.index);
    let list = null, at = -1;
    if (picked && paged && Number.isInteger(index) && index > 0) {
      try { list = await listOf(uri, { offset: index, limit: CONTEXT_MAX + 1 }); at = list.tracks.findIndex(want); } catch (_) { list = null; }
      if (at < 0) list = null;
    }
    if (!list) {
      list = await listOf(uri, { offset: 0, limit: paged || type === "localfiles" ? 500 : 100 });
      at = picked ? list.tracks.findIndex(want) : 0;
      if (at < 0 && skip.uid && skip.uri) at = list.tracks.findIndex((t) => t.uri === skip.uri);
    }
    if (at < 0 || !list.tracks[at]) return isSong(skip.uri) ? one(skip.uri) : null;
    let first = list.tracks[at];
    let rest = list.tracks.slice(at + 1);
    const L = local();
    if (L && L.shuffle) {
      if (picked) rest = shuffle(rest);
      else { const all = shuffle(list.tracks.slice()); first = all[0]; rest = all.slice(1); }
    }
    return {
      track: strip(first),
      fromList: true,
      context: rest.length ? { uri, name: list.name, tracks: rest.slice(0, CONTEXT_MAX).map(strip) } : null,
    };
  }

  async function onPlay(context, origins, options) {
    let r = null;
    try { r = await resolvePlay(context, options); } catch (e) { warn("resolve", e); }
    if (!steering()) return;
    if (!r) {
      // Something we can't read (radio, a podcast …): it starts here, and its
      // first song becomes everyone's.
      if (!canControl()) return deny();
      if (quizOn()) return notNow();
      const a = adopt = { until: Date.now() + 12000, from: (local() || {}).uri || "" };
      const p = call("play", context, origins, options);
      if (p && typeof p.then === "function") p.then(null, () => { if (adopt === a) { adopt = null; sync(); } }); // it can't be played: back to the lobby's song
      return p;
    }
    const quiz = quizOn(), can = canControl() && !quiz;
    const got = await share(can && r.context ? [r.track, ...r.context.tracks] : [r.track]);
    if (!steering()) return;
    const [track, ...rest] = got.tracks;
    if (!track) { explain(got); return; }
    if (!can) { sendAdd([track], null, quiz ? "The quiz is on, so it's in the queue" : "Only the host picks what plays, so it's in the queue"); return; }
    const msg = { type: "play", track };
    if (r.fromList) { // null clears the old list
      const tracks = rest.filter(Boolean);
      msg.context = tracks.length ? { uri: r.context.uri, name: r.context.name, tracks } : null;
    }
    adopt = null; // you picked something else in the meantime
    command(msg);
  }

  // One add for the lobby. `from` names the playlist or album the songs came
  // from: the lobby shows them as one entry that opens up, not as a long list.
  function sendAdd(tracks, from, note, lost) {
    if (!tracks.length) { toast("Couldn't add that: no songs found"); return false; }
    const msg = { type: "add", tracks: tracks.slice(0, MAX_ADD) };
    if (from && from.name && msg.tracks.length > 1) msg.from = { uri: from.uri || "", name: from.name, image: from.image || "" };
    if (!command(msg)) return false;
    adds.push({ note: note || "", name: msg.from ? msg.from.name : "", lost: lost || 0 });
    return true;
  }
  async function addSongs(tracks, from) {
    const got = await share(tracks.slice(0, MAX_ADD));
    if (!steering()) return;
    const ok = got.tracks.filter(Boolean);
    if (ok.length) sendAdd(ok, from, "", got.lost);
    else explain(got);
  }

  // Songs, and whole playlists, albums, artists or Local Files ("Add to lobby").
  async function addUris(uris) {
    if (!uris.length) return;
    const lists = uris.filter(isList), songs = uris.filter(isSong);
    if (lists.length || songs.length > 10) toast("Adding to the lobby …", 1500);
    try {
      for (const u of lists.slice(0, 5)) {
        try {
          const list = await listOf(u, { limit: MAX_ADD });
          await addSongs(list.tracks, { uri: u, name: list.name, image: list.image });
        } catch (e) { warn("list", u, e); toast("Couldn't add that"); }
      }
      if (songs.length) {
        const tracks = await lookup(songs.slice(0, MAX_ADD));
        await addSongs(tracks, loose(tracks));
      }
    } catch (e) { warn("add", e); toast("Couldn't add that"); }
  }

  // Many songs at once with nothing to say where they're from (a selection):
  // still one entry, named after its first song.
  function loose(tracks) {
    if (tracks.length < 5) return null;
    const first = tracks.find((t) => t.name) || {};
    return { name: (first.name || "Songs") + " + " + (tracks.length - 1) + " more", image: first.image || "" };
  }

  // Spotify's own "Add to queue". For a playlist or album, Spotify reads it
  // and hands over its songs one by one; the right-click menu that was just
  // open says which list they are from.
  async function addFromSpotify(items) {
    const all = uriList(items).filter(isSong), uris = all.filter((u) => !standIn(u));
    if (!uris.length) { toast(!all.length ? "That can't be played in a lobby" : guessing() ? ERRORS.quiz : "That file is already in the lobby"); return; }
    const menu = lastMenu && Date.now() - lastMenu.at < 120000 ? lastMenu : null;
    const src = menu && menu.uris.length === 1 && isList(menu.uris[0]) ? menu.uris[0] : "";
    if (src && uris.length > 1) {
      if (uris.length > 10) toast("Adding to the lobby …", 1500);
      try {
        const list = await listOf(src, { limit: MAX_ADD });
        const known = new Map(list.tracks.map((t) => [t.uri, t]));
        if (uris.filter((u) => known.has(u)).length >= uris.length * 0.8) {
          lastMenu = null;
          const missing = new Map((await lookup(uris.filter((u) => !known.has(u)))).map((t) => [t.uri, t]));
          const tracks = uris.map((u) => known.get(u) || missing.get(u)).filter(Boolean);
          await addSongs(tracks, { uri: src, name: list.name, image: list.image });
          return;
        }
      } catch (e) { warn("list", src, e); }
    }
    return addUris(uris);
  }

  // Clicked away by mistake? For a moment it can come back, to where it was.
  // Several in a row come back together.
  const removalKey = (m) => (m.qid != null ? "song " + m.qid : m.g != null ? "list " + m.g : "all");
  function remove(what, name) {
    if (command({ type: what.qid != null || what.g != null ? "remove" : "clear", ...what }) && T.undo) removing.set(removalKey(what), name);
  }
  function onRemoved(m) {
    const key = removalKey(m), name = removing.get(key);
    if (!removing.delete(key)) return; // nobody clicked: a file of yours that's gone
    const now = Date.now();
    removed.splice(0, removed.length, ...removed.filter((x) => now - x.at < UNDO_MS), { id: m.id, count: m.count || 1, name, at: now });
    const songs = removed.reduce((n, x) => n + x.count, 0), one = removed.length === 1 && name;
    closeUndo();
    closeUndo = M.toast("Removed " + (one ? "“" + one + "”" + (songs > 1 ? " (" + songs + " songs)" : "") : songs + (songs === 1 ? " song" : " songs")), UNDO_MS,
      { label: "Undo", run: () => { for (const x of removed.splice(0).reverse()) command({ type: "undo", id: x.id }); } }); // the last one first
  }

  // "Add to lobby" in Spotify's right-click menu, while you're in a lobby.
  const MENU_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15.5V12a8 8 0 0 1 16 0v3.5"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.7"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.7"/></svg>';
  let menuReady = false;
  function addMenu() {
    const S = spice();
    if (menuReady || !S || !S.ContextMenu || typeof S.ContextMenu.Item !== "function") return menuReady;
    try {
      new S.ContextMenu.Item("Add to lobby", (uris) => { lastMenu = null; addUris(Array.isArray(uris) ? uris : []); }, (uris) => {
        const list = Array.isArray(uris) ? uris : [];
        lastMenu = { uris: list.slice(0, 5), at: Date.now() };
        return steering() && list.some((u) => typeOf(u) && !standIn(u) && (T.files || !/^local/.test(typeOf(u))));
      }, MENU_ICON).register();
      menuReady = true;
    } catch (e) { warn("menu", e); }
    return menuReady;
  }

  // Take what's playing here as the lobby's song (lobby started while you
  // were listening, or you pressed play with nothing on).
  function adoptLocal() {
    if (!steering() || T.room.now || !canControl()) return false;
    const L = local();
    if (!L || L.ad || L.paused || !isSong(L.uri)) return false;
    if (LOCAL.test(L.uri)) { onPlay({ uri: L.uri }, ORIGIN, {}); return true; }
    const t = toTrack(L.item);
    return !!t && send({ type: "play", track: strip(t), pos: Math.round(L.pos) });
  }

  function setSync(s) { if (T.sync !== s) { T.sync = s; emit("sync"); } }

  const nudge = () => { if (T.status === "live") { clearTimeout(kickTimer); kickTimer = setTimeout(() => sync(), 60); } };

  function sync(force) {
    clearTimeout(endTimer);
    if (!steering() || !clockReady) return;
    if (!patched) engage();
    fileSync();
    const L = local();
    const fileOn = isFile(T.room.now), secret = guessing();
    if (!fileOn) { stopFile(); if (!secret) hideFile(true); }
    if (L && L.ad) { stopFile(); hideFile(); setSync("ad"); return; } // ads play out, the file waits
    if (L && adopt) {
      if (Date.now() < adopt.until) { stopFile(); hideFile(); follow(L); setSync("loading"); return; }
      adopt = null;
    }
    if (fileOn) { showFile(enforceFile(T.room, L)); return; }
    if (secret) showSecret(); // first, so the song's title never shows up
    if (L) setSync(enforce(T.room, L, force));
  }

  // Something we couldn't read started here: once its first song is on, it's
  // the lobby's song.
  function follow(L) {
    if (!L.uri || L.uri === adopt.from || !isSong(L.uri)) return;
    adopt = null;
    if (T.room.now && T.room.now.uri === L.uri) return;
    if (LOCAL.test(L.uri)) { onPlay({ uri: L.uri }, ORIGIN, {}); return; }
    const t = toTrack(L.item);
    if (t) send({ type: "play", track: strip(t), pos: Math.round(L.pos) });
  }

  function enforce(r, L, force) {
    const now = r.now;
    if (!now) {
      // The lobby ran out of songs: stop what we were playing for it, once.
      if (lastQid != null) { lastQid = null; if (!L.paused) call("pause"); }
      pending = null;
      return "";
    }
    if (lastQid !== now.qid) { lastQid = now.qid; pending = null; settle = null; }
    if (hold) return "hold";
    if (failed.has(now.qid)) { if (!L.paused && L.uri !== now.uri) call("pause"); return "unavailable"; }
    const exp = expected(r);
    const dur = now.duration || (L.uri === now.uri ? L.duration : 0);
    const left = dur ? dur - exp : Infinity;

    if (L.uri !== now.uri) {
      // Nearly over anyway: wait for the lobby's next song.
      if (!r.play.paused && left < 1200) { if (!L.paused) call("pause"); return ""; }
      if (pending && pending.qid === now.qid && Date.now() - pending.at < 4500) return "loading";
      if (pending && pending.qid === now.qid && pending.tries >= 2) {
        failed.add(now.qid);
        if (!L.paused) call("pause");
        toast((quizOn() ? "This song" : "“" + now.name + "”") + " can't play for you. You'll be back with the next song", 4500);
        return "unavailable";
      }
      pending = { qid: now.qid, at: Date.now(), tries: (pending && pending.qid === now.qid ? pending.tries : 0) + 1 };
      const opts = { seekTo: Math.max(0, Math.round(exp + (r.play.paused ? 0 : LEAD))) };
      if (r.play.paused) opts.paused = true;
      lastSeek = Date.now();
      const p = call("play", { uri: now.uri }, ORIGIN, opts);
      // Refused (not available here): try once more right away, then give up.
      const qid = now.qid;
      if (p && typeof p.then === "function") p.then(null, () => { if (pending && pending.qid === qid) { pending.at = 0; setTimeout(() => sync(), 300); } });
      return "loading";
    }
    pending = null;
    if (L.buffering) return "loading";
    if (!settle || settle.qid !== now.qid) settle = { qid: now.qid, at: Date.now(), done: false };

    if (r.play.paused) {
      if (!L.paused) call("pause");
    } else if (left < END_GUARD + 150) {
      // The end: stop here, the lobby starts the next song for everyone.
      if (!L.paused) call("pause");
      return "ok";
    } else if (L.paused) {
      call("resume");
    }
    const drift = L.pos - exp;
    // A song that just started took a moment to load: one finer correction.
    if (!settle.done && !r.play.paused && !L.paused && Date.now() - settle.at > 1200) {
      settle.done = true;
      if (Math.abs(drift) > 250 && left > 2500) {
        lastSeek = Date.now();
        call("seekTo", Math.max(0, Math.round(exp + LEAD / 2)));
        return "loading";
      }
    }
    const off = Math.abs(drift) > DRIFT || (force && Math.abs(drift) > 400);
    if (off && left > 2500 && (force || Date.now() - lastSeek > SEEK_GAP)) {
      lastSeek = Date.now();
      call("seekTo", Math.max(0, Math.round(exp + (r.play.paused ? 0 : LEAD / 2))));
    }
    // The lobby didn't know how long this song is: now it does.
    if (!now.duration && L.duration >= 1000 && !told.has(now.qid)) {
      told.add(now.qid);
      send({ type: "duration", qid: now.qid, duration: Math.round(L.duration) });
    }
    // Stop right before the end, before Spotify's autoplay or your own queue
    // gets in first.
    if (!r.play.paused && dur && left < 4000) {
      const qid = now.qid, uri = now.uri;
      endTimer = setTimeout(() => {
        const l = local();
        if (steering() && T.room.now && T.room.now.qid === qid && l && !l.ad && l.uri === uri && !l.paused) call("pause");
      }, Math.max(0, left - END_GUARD));
    }
    return Math.abs(drift) > DRIFT ? "loading" : "ok";
  }

  /* ------------------------------------------------------------------ */
  /* Your own files                                                      */
  /* ------------------------------------------------------------------ */
  // Add an audio file from your PC and it plays for the whole lobby: pick or
  // drop it, or add songs from Spotify's Local Files. It stays on your PC:
  // whoever needs it asks for it and gets it from you, in pieces, through the
  // lobby server, which passes them on and keeps nothing.
  // The others keep it in memory only, while it's on or coming up. A file
  // that comes on waits until everyone has loaded it, then starts for all
  // at the same moment. Spotify itself is paused meanwhile.

  const isFile = (t) => !!t && FILE.test(t.uri || "");
  const fidOf = (t) => { const m = FILE.exec((t && t.uri) || ""); return m ? m[1] : ""; };
  // fid -> what you added: { name, size, type, file }. One from Local Files has
  // { uri, path } instead of the file, which is only read while it's needed.
  const mine = new Map();
  const have = new Map();    // fid -> object URL: ready to play here
  const blobs = new Map();   // fid -> Blob: kept so anyone can download the file
  const videos = new Set();  // fids that carry a video track (e.g. MP4)
  const covers = new Map();  // fid -> object URL: the cover in the file, if it has one
  const loading = new Map(); // fid -> a download: { by, size, of, type, parts, got, bytes, at, acked, asked, drawn }
  const missing = new Map(); // fid -> { why: "gone" | "away", at }: couldn't be had
  const wantSave = new Set();// fids a listener clicked Download on while still loading
  const sends = [];          // { fid, file, of, next, to: Map(member -> { acked, at }) }
  const asks = new Map();    // fid -> { to: Set, timer }: asks a moment apart get the same pieces
  const recent = [];         // files that were on lately (for "previous")
  const jobs = [];           // files of yours on their way into the lobby: { id, name, video, p, ctl }
  const turning = new Map(); // fid -> { p, ctl }: in the lobby, and being made playable here
  let audio = null, readyFor = null, blocked = false, pumping = false, pumpAgain = false, pumpTimer = 0, volTimer = 0, sendPause = 0, tokens = BURST, tokensAt = 0;

  function newFid() {
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => abc[b % abc.length]).join("");
  }

  // A piece: two bytes with the length of a small JSON header, the header,
  // then the bytes (the lobby server checks the header and passes it on).
  function makePiece(head, body) {
    const h = new TextEncoder().encode(JSON.stringify(head));
    const out = new Uint8Array(2 + h.length + body.length);
    out[0] = h.length >> 8;
    out[1] = h.length & 255;
    out.set(h, 2);
    out.set(body, 2 + h.length);
    return out;
  }
  function readPiece(buf) {
    const b = new Uint8Array(buf);
    if (b.length < 2) return null;
    const n = (b[0] << 8) | b[1];
    if (n < 2 || 2 + n > b.length) return null;
    try { return { head: JSON.parse(new TextDecoder().decode(b.subarray(2, 2 + n))), body: b.subarray(2 + n) }; } catch (_) { return null; }
  }

  // Title and artist: from the file's tags, else from its name ("Artist -
  // Title"). The time stamp some downloads start with isn't one.
  function fromName(name) {
    const base = String(name || "").replace(/_/g, " ").replace(/^\d{10,}[\s-]+(?=\S)/, "").replace(/\s+/g, " ").trim();
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
    return m ? { artist: m[1], title: m[2] } : { artist: "", title: base };
  }

  // The file is here: ready to play, and its cover follows. Everyone finds it
  // in their own copy of the file. came: how it got here, if that's not how it
  // plays.
  function take(fid, blob, came = blob) {
    const url = URL.createObjectURL(blob);
    have.set(fid, url);
    blobs.set(fid, came);
    level(fid, blob);
    if (/^video\//i.test(blob.type || "")) videos.add(fid);
    M.readTags(came).then((t) => {
      if (t && t.cover) addCover(fid, t.cover);
      else if (videos.has(fid)) captureVideoCover(fid, url);
    });
  }
  // Somebody else's file is here, all of it.
  function arrived(fid, blob) {
    if (wantSave.delete(fid)) {
      const r = T.room, item = r && [r.now, ...comingUp(r)].find((x) => fidOf(x) === fid);
      saveBlob(blob, safeFileName(item || { uri: "moggtify:file:" + fid, name: "file" }, blob));
      toast("Saved “" + ((item && item.name) || "file") + "”");
    }
    const done = (b) => { take(fid, b, blob); sync(); emit(); };
    if (!turnable("", blob.type)) { done(blob); return; }
    blobs.set(fid, blob); // it can be saved already
    fit(fid, blob, "").then(done, () => { if (!have.has(fid)) blobs.delete(fid); });
  }
  function captureVideoCover(fid, url) {
    if (!have.has(fid) || covers.has(fid)) return;
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute("src");
      try { v.load(); } catch (_) {}
    };
    const timer = setTimeout(cleanup, 6000);
    v.addEventListener("loadeddata", () => {
      if (v.videoWidth > 0) {
        videos.add(fid);
        try { v.currentTime = Math.min(0.5, (v.duration || 0) / 4); } catch (_) {}
      } else cleanup();
    }, { once: true });
    v.addEventListener("seeked", () => {
      try {
        if (v.videoWidth > 0 && have.has(fid) && !covers.has(fid)) {
          const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
          const c = new OffscreenCanvas(Math.max(1, Math.round(v.videoWidth * k)), Math.max(1, Math.round(v.videoHeight * k)));
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          c.convertToBlob({ type: "image/webp", quality: 0.84 }).then((pic) => {
            if (!pic || !have.has(fid) || covers.has(fid)) return;
            covers.set(fid, URL.createObjectURL(pic));
            if (steering() && fidOf(T.room.now) === fid) sync();
            emit();
          }).catch(() => {});
        }
      } catch (_) {}
      cleanup();
    }, { once: true });
    v.addEventListener("error", cleanup, { once: true });
    v.src = url;
  }
  async function addCover(fid, raw) {
    try {
      const pic = raw && await M.opus.cover(raw);
      if (!pic || !have.has(fid) || covers.has(fid)) return;
      covers.set(fid, URL.createObjectURL(pic));
      if (steering() && fidOf(T.room.now) === fid) sync();
      emit();
    } catch (_) {} // not a picture then
  }
  function forget(fid) {
    for (const m of [have, covers]) { if (m.has(fid)) URL.revokeObjectURL(m.get(fid)); m.delete(fid); }
    blobs.delete(fid);
    gains.delete(fid);
    videos.delete(fid);
    wantSave.delete(fid);
  }
  const isVideoFid = (fid) => videos.has(fid);
  async function downloadFile(t) {
    if (!isFile(t)) return;
    const fid = fidOf(t);
    if (mine.has(fid)) {
      try {
        const b = await fileOf(fid);
        saveBlob(b, safeFileName(t, b));
        toast("Saved “" + t.name + "”");
      } catch (e) { warn("download", e); toast("“" + t.name + "” couldn't be read", 3500); }
      return;
    }
    if (blobs.has(fid)) {
      saveBlob(blobs.get(fid), safeFileName(t, blobs.get(fid)));
      toast("Saved “" + t.name + "”");
      return;
    }
    if (wantSave.has(fid)) { toast("Already downloading “" + t.name + "” …", 2000); return; }
    const r = T.room, owner = r && r.members.find((x) => x.id === t.by);
    if (!owner || !owner.online) { toast("The listener who added “" + t.name + "” is away or left the lobby.", 3500); return; }
    wantSave.add(fid);
    if (!loading.has(fid)) {
      missing.delete(fid);
      loading.set(fid, { by: t.by, size: Number(t.size) || 0, of: 0, type: "", parts: [], got: 0, bytes: 0, at: Date.now(), acked: Date.now(), asked: Date.now(), drawn: 0 });
      send({ type: "get", fid });
    }
    toast("Downloading “" + t.name + "” …", 2500);
    emit();
  }

  // Can Spotify play it here, how long is it (ms, 0 if not), and does it have video?
  function probe(url) {
    return new Promise((resolve) => {
      const a = document.createElement("video");
      let over = false;
      const finish = (info) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        a.removeAttribute("src");
        try { a.load(); } catch (_) {}
        resolve(info);
      };
      const timer = setTimeout(() => finish({ ms: 0, video: false }), 10000);
      a.preload = "metadata";
      a.muted = true;
      a.onloadedmetadata = () => finish({ ms: Number.isFinite(a.duration) ? a.duration * 1000 : 0, video: a.videoWidth > 0 && a.videoHeight > 0 });
      a.onerror = () => finish({ ms: 0, video: false });
      a.src = url;
    });
  }

  /* ---- files that Spotify can't play ---- */
  // Its browser has no H.264, HEVC or AAC, so most MP4 and M4A files need
  // something else first: Moggtify's helper makes WebM or Ogg of them
  // (convert.js), one at a time. A file of yours joins the lobby after that,
  // and the queue shows how far it is. One that's in the lobby already, from
  // Local Files or from somebody whose browser plays it, is turned over here.

  const turnable = (name, type) => /\.(mp4|m4v|mov|m4a|aac)$/i.test(name || "") || /mp4|m4a|quicktime|aac/i.test(type || "");
  let hasAAC = true; // without it, an MP4 with a picture Spotify knows would play in silence
  try { hasAAC = !!document.createElement("video").canPlayType('audio/mp4; codecs="mp4a.40.2"'); } catch (_) {}

  // Does it play here the way it is, picture and sound?
  async function check(file, name, type, url) {
    const info = await probe(url), meta = turnable(name, type) ? await mp4Info(file) : { ms: 0, codec: "", sound: "" };
    return { ms: info.ms, video: info.video, meta, ok: info.ms >= 1000 && !(meta.codec && !info.video) && !(meta.sound && !hasAAC) };
  }

  const stop = () => Object.assign(new Error("not wanted any more"), { stopped: true });
  let line = Promise.resolve();
  function turn(file, x) {
    const run = () => {
      if (x.ctl.signal.aborted) throw stop();
      x.p = 0;
      emit("sync");
      return M.helper.convert(file, { most: FILE_MAX, signal: x.ctl.signal, progress: (p) => { x.p = p; emit("sync"); } });
    };
    const out = line.then(run);
    line = out.catch(() => {});
    return out;
  }
  const turned = (x) => (x.p < 0 ? "Waiting …" : "Getting it ready …" + (x.p >= 0.01 ? " " + Math.min(99, Math.floor(x.p * 100)) + "%" : ""));

  // A file that's in the lobby, as this Spotify can play it. Where that's not
  // possible it stays what it is.
  async function fit(fid, blob, name) {
    if (!turnable(name, blob.type)) return blob;
    const x = { p: -1, ctl: new AbortController() }, url = URL.createObjectURL(blob);
    turning.set(fid, x);
    try {
      const got = await check(blob, name, blob.type, url);
      if (!got.ok && await M.helper.canConvert()) return (await turn(blob, x)).blob;
    } catch (e) { if (!x.ctl.signal.aborted) warn("convert", e); } finally {
      URL.revokeObjectURL(url);
      if (turning.get(fid) === x) turning.delete(fid);
    }
    if (x.ctl.signal.aborted) throw stop();
    return blob;
  }

  // A file of yours on its way into the lobby.
  async function addJob(f, mime, meta) {
    const named = fromName(f.name.replace(/\.[^.]+$/, "")), x = { id: newFid(), name: named.title || f.name, video: !!meta.codec, p: -1, ctl: new AbortController() };
    jobs.push(x);
    emit();
    const here = () => jobs.includes(x);
    try {
      const { blob, note } = await turn(f, x);
      const url = URL.createObjectURL(blob), info = await probe(url), tags = await M.readTags(f);
      URL.revokeObjectURL(url);
      if (!(info.ms >= 1000)) throw new Error("Spotify can't play what came out");
      while (here() && !steering()) await M.sleep(500); // the line dropped: it's back in a moment
      if (!here()) return;
      const name = f.name.replace(/\.[^.]+$/, "") + (info.video ? ".webm" : ".ogg");
      const t = own({ name: tags.title || named.title || (info.video ? "Video file" : "Audio file"), artists: tags.artist || named.artist || "", duration: info.ms }, { name, size: blob.size, type: blob.type, file: blob });
      take(fidOf(t), blob, f);
      jobs.splice(jobs.indexOf(x), 1);
      sendAdd([t], null, "Added “" + t.name + "”" + (note === "too-long" ? ", just the sound: with a picture it's 20 minutes at most"
        : note === "no-picture" ? ", just the sound: this PC can't read " + (meta.codec || "the picture") + (meta.codec === "HEVC" ? ". It may need the “HEVC Video Extensions” from the Microsoft Store" : "")
        : note === "no-sound" ? " without sound: this PC can't read it" : ""));
    } catch (e) {
      if (!here()) return; // you didn't want it any more
      jobs.splice(jobs.indexOf(x), 1);
      warn("convert", e);
      if (x.video && !tooBig({ name: f.name, size: f.size, type: mime }) && steering()) addAsIs(f, mime, meta);
      else toast("“" + f.name + "” can't be played: " + ((e && e.message) || "it couldn't be converted"), 5000);
    }
    emit();
  }
  function dropJob(x) {
    x.ctl.abort();
    const i = jobs.indexOf(x);
    if (i >= 0) jobs.splice(i, 1);
    emit();
  }
  function dropJobs() {
    for (const x of jobs.splice(0).concat(Array.from(turning.values()))) x.ctl.abort();
    turning.clear();
  }
  // Nobody here can convert it: whoever has another player can still have it.
  async function addAsIs(f, mime, meta) {
    const tags = await M.readTags(f), named = fromName(f.name.replace(/\.[^.]+$/, ""));
    if (!steering()) return;
    const t = own({ name: tags.title || named.title || "Video file", artists: tags.artist || named.artist || "", duration: meta.ms >= 1000 ? meta.ms : 15000 }, { name: f.name, size: f.size, type: mime, file: f }), fid = fidOf(t);
    have.set(fid, URL.createObjectURL(f));
    blobs.set(fid, f);
    videos.add(fid);
    missing.set(fid, { why: "broken", codec: meta.codec, at: Date.now() });
    if (tags.cover) addCover(fid, tags.cover);
    sendAdd([t], null, "Added “" + f.name + "”" + (meta.codec ? " (" + meta.codec + ")" : "") + " — Spotify Desktop can't play this codec directly, so others can download it or watch in Moggtify Web.");
  }

  async function addFiles(list) {
    if (!steering()) return;
    if (!T.files) { toast("This lobby can't play files yet"); return; }
    const files = Array.from(list || []).filter((f) => f && (/^(audio|video)\//i.test(f.type || "") || AUDIO_EXT.test(f.name || "")));
    if (!files.length) { toast("That's not an audio or video file. MP3, M4A, OGG, WAV, FLAC, WebM, MP4 and MOV work.", 3500); return; }
    if (files.length > 1) toast("Adding " + Math.min(files.length, 20) + " files …", 1500);
    const tracks = [];
    for (const f of files.slice(0, 20)) {
      const mime = mimeOf(f.name, f.type), helps = turnable(f.name, mime) && await M.helper.canConvert();
      const big = helps ? (f.size > TURN_MAX ? "2 GB at most" : "") : tooBig(f);
      if (big) { toast("“" + f.name + "” is too big: " + big, 3500); continue; }
      const isVid = /^video\//i.test(mime) || /\.(mp4|m4v|mov|webm)$/i.test(f.name || "");
      const url = URL.createObjectURL(f), got = await check(f, f.name, mime, url);
      if (!steering()) { URL.revokeObjectURL(url); return; }
      if (helps && (!got.ok || tooBig(f))) {
        URL.revokeObjectURL(url);
        if (files.length === 1) toast("Getting “" + f.name + "” ready for Spotify …", 2500);
        addJob(f, mime, got.meta);
        continue;
      }
      if (!(got.ms >= 1000)) {
        URL.revokeObjectURL(url);
        if (isVid) await addAsIs(f, mime, got.meta);
        else toast("“" + f.name + "” can't be played here", 3500);
        continue;
      }
      const tags = await M.readTags(f), named = fromName(f.name.replace(/\.[^.]+$/, ""));
      const t = own({ name: tags.title || named.title || (got.video || isVid ? "Video file" : "Audio file"), artists: tags.artist || named.artist || "", duration: got.ms }, { name: f.name, size: f.size, type: mime, file: f });
      const fid = fidOf(t);
      have.set(fid, url);
      blobs.set(fid, f);
      level(fid, f, got.ms);
      if (got.video || isVid) videos.add(fid);
      if (tags.cover) addCover(fid, tags.cover);
      else if (got.video || isVid) captureVideoCover(fid, url);
      tracks.push(t);
    }
    if (!tracks.length || !steering()) return;
    sendAdd(tracks, null, tracks.length === 1 ? "Added “" + tracks[0].name + "”" : "Added " + tracks.length + " files");
  }

  let picker = null;
  function pickFiles() {
    if (!picker) {
      picker = el("input", { type: "file", accept: AUDIO_TYPES, multiple: true, tabindex: "-1", "aria-hidden": "true", style: { display: "none" } });
      picker.addEventListener("change", () => { const list = Array.from(picker.files || []); picker.value = ""; addFiles(list); });
      document.body.appendChild(picker);
    }
    picker.click();
  }

  // A file of yours in the lobby's shape. What it weighs is what goes out: a
  // guess for one that's still to be packed.
  function own(t, m) {
    const old = m.uri && Array.from(mine).find(([, x]) => x.uri === m.uri && x.path === m.path && x.size === m.size); // added before
    const fid = old ? old[0] : newFid();
    if (!old) mine.set(fid, m);
    const size = packs(m) ? Math.min(m.size, FILE_MAX, Math.round((t.duration * PACK_RATE) / 8000) + 65536) : Math.min(m.size, FILE_MAX);
    return { uri: "moggtify:file:" + fid, name: t.name.slice(0, 120), artists: t.artists.slice(0, 120), image: "", duration: Math.round(t.duration), size };
  }
  const tooBig = (m) => (packs(m) ? (m.size > RAW_MAX ? "100 MB at most" : "") : m.size > FILE_MAX ? "40 MB at most" : "");

  // Where a song in Local Files is, if Spotify says so. If not, Moggtify's
  // helper looks in the list Spotify keeps.
  async function pathOf(uri) {
    try {
      const r = await within(spice().Platform.LocalFilesAPI._client.getLocalFilePath({ uri }), 1500);
      return String((r && r.filePath) || "");
    } catch (_) { return ""; }
  }

  // Songs on their way to the lobby. The ones in Local Files become files of
  // yours: a page can't read them, so Moggtify's helper says what they are,
  // and hands them over once they're needed. Where that fails there's null.
  async function share(tracks) {
    const out = { tracks: tracks.map((t) => (LOCAL.test(t.uri) ? null : strip(t))), lost: 0, why: "", name: "" };
    const local = tracks.map((t, i) => ({ t, i })).filter(({ i }) => !out.tracks[i]);
    const lose = ({ t }, why) => { if (!out.lost++) Object.assign(out, { why, name: t.name }); };
    if (!local.length) return out;
    if (!T.files) { local.forEach((x) => lose(x, "lobby")); return out; }
    const refs = local.map(({ t }) => ({ uri: t.uri, path: "" }));
    let info = [], helps = false;
    try {
      await within(pool(refs, 8, async (r) => { r.path = await pathOf(r.uri); }), 3000).catch(() => {});
      info = await M.helper.files(refs);
      helps = await M.helper.canConvert();
    } catch (e) { warn("helper", e); local.forEach((x) => lose(x, "helper")); return out; }
    local.forEach((x, k) => {
      const m = { name: x.t.name, size: 0, ...info[k], ...refs[k] };
      if (!(m.size > 0)) lose(x, m.error || "it can't be read");
      else if (tooBig(m) && !(helps && turnable(m.path, m.type))) lose(x, tooBig(m));
      else out.tracks[x.i] = own(x.t, m);
    });
    writeJSON(FILES_KEY, Array.from(mine).filter(([, m]) => m.uri).map(([fid, m]) => ({ fid, name: m.name, size: m.size, type: m.type, uri: m.uri, path: m.path })));
    return out;
  }
  function explain(got) {
    if (got.why === "helper") {
      toast(M.cfg.platform === "web" ? "Local Files can't be read in the browser. Pick the files here instead."
        : "Moggtify's helper isn't running, so it can't read Local Files. Open the Moggtify app and click Repair, or pick the files here.", 7000);
      pickFiles();
    } else if (got.why === "lobby") toast("This lobby can't play files yet");
    else if (got.lost > 1) toast(got.lost + " files couldn't be read", 4000);
    else toast(got.lost ? "“" + got.name + "” can't be added: " + got.why : "Couldn't add that: no songs found", 4500);
  }

  // The file itself.
  function fileOf(fid) {
    const m = mine.get(fid);
    if (!m) return Promise.reject(new Error("not here"));
    if (m.file) return Promise.resolve(m.file);
    if (!m.reading) {
      m.reading = Promise.resolve(M.helper.read({ uri: m.uri, path: m.path }))
        .then((b) => fit(fid, b, m.path)) // Spotify plays M4A from there, but not on a page
        .then((b) => { m.file = b; return b; })
        .finally(() => { m.reading = null; });
    }
    return m.reading;
  }
  // One of your Local Files that's on or next: read it, so it's there in time.
  function readAhead(fid) {
    const m = mine.get(fid);
    if (!m || m.ahead) return;
    m.ahead = true;
    fileOf(fid).then((b) => {
      if (mine.get(fid) !== m || have.has(fid)) return;
      take(fid, b);
      sync();
    }).catch((e) => { if (e.stopped) return; warn("file", e); dropMine(fid, "couldn't be read. Was it moved?"); }).finally(() => { m.ahead = false; });
  }
  // A file of yours that can't be had any more leaves the lobby, so nobody
  // sits through the silence.
  function dropMine(fid, why) {
    const m = mine.get(fid), r = T.room;
    mine.delete(fid);
    if (m && why) toast("“" + m.name + "” " + why, 4500);
    if (!r) return;
    for (const t of [r.now, ...comingUp(r)]) if (t && t.by === T.you && fidOf(t) === fid) send({ type: "remove", qid: t.qid });
  }
  const comingUp = (r) => r.queue.concat((r.context && r.context.tracks) || []);

  // After a restart files you picked are no longer at hand: they leave the
  // queue. One that's on plays out for whoever has it already.
  async function dropStale() {
    const r = T.room;
    if (!r || !T.files) return;
    for (const t of comingUp(r).filter((x) => x.by === T.you && isFile(x) && !mine.has(fidOf(x)))) {
      if (!send({ type: "remove", qid: t.qid })) return;
      await M.sleep(140); // the lobby server takes eight messages a second
    }
  }

  /* ---- packing big files ---- */
  // A song as WAV has 40 MB and is on its way for a while. For the trip, WAV
  // and FLAC become Opus with 192 kbit/s: about a seventh of the size, and it
  // sounds the same. You keep hearing the original. If this Spotify can't do
  // that, they go out as they are.

  const PACK_RATE = 192000;
  const OPUS = { codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: PACK_RATE };
  let canPack = false;
  try { AudioEncoder.isConfigSupported(OPUS).then((r) => { canPack = !!r.supported; }, () => {}); } catch (_) {}
  const packs = (m) => canPack && m.size > PACK_MIN && (/wav|flac/i.test(m.type || "") || /\.(wav|flac)$/i.test(m.name || ""));

  // What goes out for a file of yours. One is packed at a time, so the song
  // that's asked for first, the one that's on, is ready first.
  let packing = Promise.resolve();
  function outgoing(fid) {
    const m = mine.get(fid);
    if (m.out) return m.out;
    const get = async () => {
      const file = await fileOf(fid);
      if (packs(m)) {
        try { const small = await within(pack(file), 60000); if (small.size < file.size) return small; } catch (e) { warn("pack", e); }
      }
      if (file.size > FILE_MAX) throw Object.assign(new Error("too big"), { why: "is too big for the others: 40 MB at most" });
      return file;
    };
    const out = m.out = packs(m) ? (packing = packing.then(get, get)) : get();
    out.catch(() => { if (m.out === out) m.out = null; });
    return out;
  }
  async function pack(file) {
    const rate = OPUS.sampleRate, { cover } = await M.readTags(file);
    const pic = cover && await M.opus.cover(cover).then((b) => b.arrayBuffer()).catch(() => null);
    const pcm = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await file.arrayBuffer());
    const left = pcm.getChannelData(0), right = pcm.getChannelData(pcm.numberOfChannels > 1 ? 1 : 0);
    const packets = [];
    let head = null, failed = null, wake = null;
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        const b = new Uint8Array(chunk.byteLength);
        chunk.copyTo(b);
        packets.push(b);
        const d = meta && meta.decoderConfig && meta.decoderConfig.description;
        if (d) head = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d.slice(0));
      },
      error: (e) => { failed = e; if (wake) wake(); },
    });
    enc.ondequeue = () => { if (wake) wake(); };
    enc.configure(OPUS);
    for (let i = 0; i < left.length && !failed; i += rate) { // a second at a time
      const n = Math.min(rate, left.length - i), data = new Float32Array(2 * n);
      data.set(left.subarray(i, i + n));
      data.set(right.subarray(i, i + n), n);
      const a = new AudioData({ format: "f32-planar", sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / rate) * 1e6), data });
      enc.encode(a);
      a.close();
      if (enc.encodeQueueSize > 8) await new Promise((r) => { wake = r; });
      wake = null;
    }
    if (!failed) await enc.flush();
    if (enc.state !== "closed") enc.close();
    if (failed || !packets.length) throw failed || new Error("nothing came out");
    return new Blob(M.opus.file(head, packets, left.length, pic && new Uint8Array(pic)), { type: "audio/ogg" });
  }

  /* ---- as loud as Spotify's songs ---- */
  // Spotify makes all songs about equally loud ("Volume normalization" in its
  // settings). A file is as loud as it was made, and mostly a good deal louder
  // than that. So every file is measured once it's here, the way Spotify
  // measures songs (loudness.js), and played at the same level.

  const LEVELS = [-19, -14, -11];  // in LUFS: "Quiet", "Normal" and "Loud" in Spotify's settings
  const HEAR = 16000;              // samples a second: enough to tell, and small in memory
  const HEAR_MAX = 10 * 60 * 1000; // a longer file would still take too much of it
  const HEAR_WAIT = 4000;          // ms a file's start waits for this at most
  const gains = new Map();         // fid -> how much louder (or quieter) it plays
  const measuring = new Map();     // fid -> since when
  let eased = 1;                   // the gain right now, on its way to the file's own

  async function wanted() {
    try {
      const q = spice().Platform.SettingsAPI.quality;
      if (await within(q.normalizeVolume.getValue(), 1500) === false) return 0; // switched off in Spotify
      return LEVELS[await within(q.volumeLevel.getValue(), 1500)] || LEVELS[1];
    } catch (_) { return LEVELS[1]; }
  }
  async function level(fid, blob, ms) {
    const t = T.room && [T.room.now, ...comingUp(T.room)].find((x) => fidOf(x) === fid);
    const long = ms || (t && t.duration) || 0;
    if (gains.has(fid) || measuring.has(fid) || !(long > 0 && long <= HEAR_MAX)) return;
    measuring.set(fid, Date.now());
    try {
      const want = await wanted();
      if (!want) return;
      const pcm = await new OfflineAudioContext(2, 1, HEAR).decodeAudioData(await blob.arrayBuffer());
      const gain = Math.pow(10, (want - await M.loudness(pcm)) / 20);
      if (have.has(fid) && gain > 0) gains.set(fid, Math.min(4, Math.max(0.05, gain)));
    } catch (e) { warn("loudness", e); } finally {
      measuring.delete(fid);
      if (steering() && fidOf(T.room.now) === fid) sync();
    }
  }

  // How loud the file plays: Spotify's volume, and what brings it to its level.
  // If that's only known once it plays, it gets there little by little.
  function setVolume(a, playing) {
    const want = gains.get(a.dataset.fid) || 1;
    eased = playing && Math.abs(want - eased) > 0.02 ? eased + (want - eased) * 0.3 : want;
    a.volume = Math.min(1, volume() * eased);
  }

  function resetTransfers() {
    for (const a of asks.values()) clearTimeout(a.timer);
    asks.clear();
    sends.length = 0;
    loading.clear();
    clearTimeout(pumpTimer);
    readyFor = null;
  }

  /* ---- sending your files ---- */

  // Someone wants one of your files. Everyone who asks within a moment gets
  // the same pieces, so the file goes out once.
  function onGet(m) {
    const fid = String(m.fid || ""), to = String(m.from || "");
    if (!to) return;
    if (!mine.has(fid)) { send({ type: "nofile", fid, to }); return; }
    const at = Math.max(0, Math.floor(Number(m.at) || 0));
    if (at) { startSend(fid, [to], at); return; }
    let a = asks.get(fid);
    if (!a) {
      a = { to: new Set(), timer: setTimeout(() => { asks.delete(fid); startSend(fid, Array.from(a.to), 0); }, 250) };
      asks.set(fid, a);
    }
    a.to.add(to);
  }
  async function startSend(fid, to, at) {
    if (!mine.has(fid) || !to.length) return;
    let file;
    try { file = await outgoing(fid); } catch (e) { unreadable(fid, to, e); return; }
    if (!steering() || !mine.has(fid)) return;
    for (const s of sends) if (s.fid === fid) for (const id of to) s.to.delete(id); // asked again: a fresh start
    const of = Math.max(1, Math.ceil(file.size / PIECE)), first = Math.min(at, of - 1), now = Date.now();
    sends.push({ fid, file, of, next: first, to: new Map(to.map((id) => [id, { acked: first - 1, at: now }])) });
    pump();
  }
  function onGot(m) {
    const seq = Number(m.seq), now = Date.now();
    for (const s of sends) {
      const t = s.fid === m.fid ? s.to.get(m.from) : null;
      if (t && Number.isFinite(seq)) { t.acked = Math.max(t.acked, seq); t.at = now; }
    }
    pump();
  }
  // Sends pieces while there's room: at most WINDOW past what the slowest
  // listener of a send has confirmed, and only as fast as the line takes them.
  async function pump() {
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    clearTimeout(pumpTimer);
    try {
      for (let more = true; more || pumpAgain;) {
        more = pumpAgain = false;
        const now = Date.now();
        for (const s of sends.slice()) {
          for (const [id, t] of s.to) if (now - t.at > 20000) s.to.delete(id); // stopped answering
          const low = s.to.size ? Math.min(...Array.from(s.to.values(), (t) => t.acked)) : Infinity;
          if (low >= s.of - 1) { sends.splice(sends.indexOf(s), 1); continue; } // everyone has it (or nobody's left)
          if (s.next >= s.of || s.next - low > WINDOW) continue;
          const sock = ws;
          if (!sock || sock.readyState !== 1 || now < sendPause) { pumpTimer = setTimeout(pump, 300); return; }
          if (sock.bufferedAmount > 2 * WINDOW * PIECE) { pumpTimer = setTimeout(pump, 40); return; }
          tokens = Math.min(BURST, tokens + (now - tokensAt) * RATE / 1000);
          tokensAt = now;
          if (tokens < PIECE) { pumpTimer = setTimeout(pump, Math.ceil((PIECE - tokens) * 1000 / RATE)); return; }
          const at = s.next * PIECE;
          let body;
          try { body = new Uint8Array(await s.file.slice(at, Math.min(s.file.size, at + PIECE)).arrayBuffer()); } catch (e) { sends.splice(sends.indexOf(s), 1); unreadable(s.fid, s.to.keys(), e); continue; }
          if (ws !== sock || !s.to.size || !sends.includes(s)) continue;
          sock.send(makePiece({ fid: s.fid, to: Array.from(s.to.keys()), seq: s.next, of: s.of, size: s.file.size, type: mimeOf((mine.get(s.fid) || {}).name, s.file.type || "") }, body));
          tokens -= body.length;
          s.next++;
          more = true;
        }
      }
    } finally { pumping = false; }
  }
  // Moved or deleted on your PC, or too big: nobody can get it.
  function unreadable(fid, to, e) {
    warn("file", e);
    for (const id of to) send({ type: "nofile", fid, to: id });
    if (e && e.stopped) return; // it has left the queue
    dropMine(fid, (e && e.why) || "couldn't be read. Was it moved?");
  }

  /* ---- getting the others' files ---- */

  // What to load: the files that are on or come up next (three at most);
  // what to forget: files that aren't on, coming up or just played any more.
  function fileSync() {
    const r = T.room;
    if (!r || !T.files) return;
    const now = Date.now();
    const files = [r.now, ...comingUp(r)].filter(isFile);
    const soon = new Set(files.slice(0, 3).map(fidOf)), next = new Set(files.slice(0, 2).map(fidOf));
    // Yours from Local Files: only what's on or next is kept in memory, and
    // what the others may still ask for.
    for (const fid of next) if (mine.has(fid) && !have.has(fid)) readAhead(fid);
    for (const [fid, m] of mine) if (m.uri && !soon.has(fid)) m.file = m.out = null;
    for (const t of files.slice(0, 3)) {
      const fid = fidOf(t);
      if (t.by === T.you || have.has(fid) || loading.has(fid) || turning.has(fid)) continue;
      const miss = missing.get(fid);
      if (miss && (miss.why === "gone" || now - miss.at < 5000)) continue;
      const owner = r.members.find((x) => x.id === t.by);
      if (!owner || !owner.online) continue; // back when they are
      missing.delete(fid);
      loading.set(fid, { by: t.by, size: Number(t.size) || 0, of: 0, type: "", parts: [], got: 0, bytes: 0, at: now, acked: now, asked: now, drawn: 0 });
      send({ type: "get", fid });
    }
    for (const [fid, d] of loading) {
      if (now - d.at > 20000) { loading.delete(fid); continue; } // stuck: asked for again next time
      if (d.got && now - d.at > 2000 && now - d.acked > 2000) { d.acked = now; send({ type: "got", fid, seq: d.got - 1 }); } // in case a confirmation got lost
      if (now - d.at > 4000 && now - d.asked > 4000) { d.asked = now; send({ type: "get", fid, at: d.got }); } // …or the request, or a piece: ask again from there
    }
    const keep = new Set(files.map(fidOf).concat(recent, Array.from(wantSave)));
    for (const fid of Array.from(have.keys())) {
      const m = mine.get(fid);
      if (m ? !m.uri || next.has(fid) : keep.has(fid)) continue;
      if (audio && audio.dataset.fid === fid) dropAudio();
      forget(fid);
    }
    for (const fid of loading.keys()) if (!keep.has(fid)) loading.delete(fid);
    for (const [fid, x] of turning) if (!keep.has(fid)) { turning.delete(fid); x.ctl.abort(); }
  }
  function onPiece(buf) {
    const p = readPiece(buf);
    const h = p && p.head;
    const d = h && loading.get(h.fid);
    if (!d) return;
    const now = Date.now();
    if (!d.of) { d.of = Math.max(1, Number(h.of) || 1); d.size = Number(h.size) || d.size; d.type = String(h.type || ""); }
    if (h.seq !== d.got) {
      // A piece went missing on the way: ask again from there.
      if (h.seq > d.got && now - d.asked > 3000) { d.asked = now; send({ type: "get", fid: h.fid, at: d.got }); }
      return;
    }
    d.parts.push(p.body);
    d.got++;
    d.bytes += p.body.length;
    d.at = now;
    if (d.got % ACK_EVERY === 0 || d.got === d.of) { d.acked = now; send({ type: "got", fid: h.fid, seq: d.got - 1 }); }
    if (d.got < d.of) { if (now - d.drawn > 300) { d.drawn = now; emit("sync"); } return; }
    loading.delete(h.fid);
    arrived(h.fid, new Blob(d.parts, { type: d.type || "audio/mpeg" }));
    emit();
  }
  function onNoFile(m) {
    const fid = String(m.fid || "");
    loading.delete(fid);
    if (wantSave.delete(fid)) {
      const r = T.room, item = r && [r.now, ...comingUp(r)].find((x) => fidOf(x) === fid);
      toast("“" + ((item && item.name) || "This file") + "” isn't available anymore.", 3500);
    }
    missing.set(fid, { why: m.away ? "away" : "gone", at: Date.now() });
    if (T.room && fidOf(T.room.now) === fid) sync();
    emit();
  }

  /* ---- playing a file ---- */

  function player() {
    if (audio) return audio;
    audio = document.createElement("video");
    audio.className = "mogg-tg-video";
    audio.playsInline = true;
    audio.preload = "auto";
    audio.addEventListener("loadedmetadata", () => {
      const fid = audio.dataset.fid;
      if (fid && audio.videoWidth > 0 && !videos.has(fid)) {
        videos.add(fid);
        if (have.has(fid) && !covers.has(fid)) captureVideoCover(fid, have.get(fid));
        emit();
      }
    });
    audio.addEventListener("canplay", () => { if (steering()) sync(); });
    audio.addEventListener("error", () => {
      const fid = audio.dataset.fid;
      if (!fid || !audio.getAttribute("src")) return;
      warn("can't play the file", audio.error && audio.error.code);
      missing.set(fid, { why: "broken", at: Date.now() }); // this Spotify can't play that kind of file
      dropAudio();
      // Keep shared videos in the lobby so listeners can still download them or watch in a browser.
      if (mine.has(fid) && !videos.has(fid)) dropMine(fid, "can't be played here");
      if (steering()) sync();
    });
    return audio;
  }
  function stopFile() {
    clearInterval(volTimer);
    volTimer = 0;
    if (audio && !audio.paused) audio.pause();
  }
  function dropAudio() {
    stopFile();
    if (!audio) return;
    audio.remove();
    audio.removeAttribute("src");
    delete audio.dataset.fid;
    try { audio.load(); } catch (_) {}
  }
  // Spotify's volume, for the file too (squared: closer to how loud it sounds).
  function volume() {
    const S = spice();
    let v = NaN;
    try { v = Number(S.Player.getVolume()); } catch (_) {}
    if (!(v >= 0 && v <= 1)) { try { v = Number(S.Platform.PlaybackAPI._volume); } catch (_) {} }
    return v >= 0 && v <= 1 ? v * v : 1;
  }
  // The browser wants a click before it plays sound: this is it.
  function unblock() {
    const a = audio;
    if (!a) { blocked = false; return; }
    const p = a.play();
    if (p && p.then) p.then(() => { blocked = false; sync(); }, () => {});
  }
  function fileSeek(ms) {
    if (!canControl()) { if (shown) tellFile(); return deny(); } // Spotify's time bar jumps back
    if (Number.isFinite(ms)) command({ type: "seek", pos: Math.max(0, Math.round(ms)) });
    return done();
  }

  function enforceFile(r, L) {
    const now = r.now, fid = fidOf(now);
    if (lastQid !== now.qid) { lastQid = now.qid; pending = null; settle = null; blocked = false; }
    if (L && !L.paused) call("pause"); // Spotify keeps quiet while a file plays
    const url = missing.has(fid) && missing.get(fid).why === "broken" ? "" : have.get(fid);
    const a = url ? player() : null;
    if (a && a.dataset.fid !== fid) { a.dataset.fid = fid; a.src = url; a.playbackRate = 1; }
    // Loaded: tell the lobby, it may be waiting for us.
    const soon = measuring.has(fid) && Date.now() - measuring.get(fid) < HEAR_WAIT;
    if (a && a.readyState >= 2 && !soon && r.wait && r.wait.qid === now.qid && readyFor !== now.qid && !(r.wait.ready || []).includes(T.you)) {
      readyFor = now.qid;
      send({ type: "ready", qid: now.qid });
    }
    // Spotify knows the length of a local file only roughly: its owner says exactly.
    if (a && a.readyState >= 1 && now.by === T.you && Number.isFinite(a.duration) && Math.abs(a.duration * 1000 - now.duration) > 50 && !told.has(now.qid)) {
      told.add(now.qid);
      send({ type: "duration", qid: now.qid, duration: Math.round(a.duration * 1000) });
    }
    if (hold) { stopFile(); return "hold"; }
    if (!a) {
      stopFile();
      if (now.by === T.you && mine.has(fid)) return "loading"; // being read
      const owner = r.members.find((m) => m.id === now.by);
      return missing.has(fid) || !owner || owner.id === T.you || (!owner.online && !loading.has(fid)) ? "unavailable" : "file";
    }
    if (a.readyState < 2 || a.seeking) return "loading";
    if (a.paused) setVolume(a);
    const exp = expected(r) / 1000, end = (now.duration || a.duration * 1000 || 0) / 1000;
    if (r.play.paused) {
      stopFile();
      if (Math.abs(a.currentTime - exp) > 0.25) a.currentTime = exp;
      return r.wait && r.wait.qid === now.qid ? "waiting" : "ok";
    }
    if (end && exp >= end - 0.1) { stopFile(); return "ok"; }
    if (blocked) return "blocked";
    if (!volTimer) volTimer = setInterval(() => { if (audio && !audio.paused) setVolume(audio, true); }, 300);
    if (a.paused) {
      a.currentTime = exp;
      a.playbackRate = 1;
      const p = a.play();
      if (p && p.catch) p.catch((e) => { if (e && e.name === "NotAllowedError") { blocked = true; if (T.room) showFile("blocked"); } });
      return "loading";
    }
    // In step: far off, jump; a little off, run a touch faster or slower.
    const drift = a.currentTime - exp;
    if (Math.abs(drift) > 0.3) { a.currentTime = exp + 0.03; a.playbackRate = 1; return "loading"; }
    a.playbackRate = Math.abs(drift) > 0.04 ? (drift > 0 ? 0.97 : 1.03) : 1;
    return "ok";
  }

  /* ---- a file in Spotify's player ---- */
  // While a file is on, Spotify itself is paused and would go on showing its
  // last song. So its player hears about the file instead, as a song from Local
  // Files: the bar, the big view next to the page, themes and add-ons all get
  // the title, artist, cover and time, and their buttons steer the file. What
  // Spotify really does stays in `real`, for us.

  const PIC = "spotify:localfileimage:"; // where Spotify looks for covers of Local Files: this and the song's link
  const made = new WeakSet();            // the states that aren't Spotify's own
  let shown = null, real = null, queue = null, readied = false, eyes = [], noCover = "", mark = "";

  const STEER = {
    canPause: true, canResume: true, canSeek: true, canSkipPrevious: true, canSkipNext: true,
    disallowPausingReasons: [], disallowResumingReasons: [], disallowSeekingReasons: [], disallowSkippingPreviousReasons: [], disallowSkippingNextReasons: [],
  };
  // Before it played anything, Spotify's player has no state at all. This is
  // one with every part that its own views ask for.
  const BLANK = {
    sessionId: "", playbackId: null, item: null, context: { uri: "", metadata: {} }, index: { pageURI: null, pageIndex: null, itemIndex: null },
    timestamp: 0, positionAsOfTimestamp: 0, duration: 0, speed: 1, speedEsperanto: 1, hasContext: false, isPaused: true, isBuffering: false,
    shuffle: false, smartShuffle: false, repeat: 0, previousItems: [], nextItems: [], signals: [], mediaPlaybackMode: "audio",
    playbackQuality: { bitrateLevel: 0, strategy: 0, targetBitrateLevel: 0, targetBitrateAvailable: false, losslessStatus: 0 },
    restrictions: {
      ...STEER, canToggleRepeatContext: true, canToggleRepeatTrack: true, canToggleShuffle: true, canToggleSmartShuffle: true,
      disallowSettingPlaybackSpeedReasons: [], disallowTogglingRepeatContextReasons: [], disallowTogglingRepeatTrackReasons: [], disallowTogglingShuffleReasons: [],
      disallowTransferringPlaybackReasons: [], disallowAddToQueueReasons: [], disallowSetQueueReasons: [], disallowSignals: {},
    },
  };

  // Spotify's player tells everyone what's new through its events. While a
  // file is shown, they hear about the file and only we get the real news.
  // Gives back how to let go, or null for a Spotify that works differently:
  // that one goes on showing its own song.
  function tap(a) {
    let ev = null;
    try { ev = a.getEvents(); real = a.getState(); } catch (_) {}
    if (!ev || typeof ev.emit !== "function") return null;
    const own = Object.prototype.hasOwnProperty.call(ev, "emit"), emit = ev.emit;
    const ours = ev.emit = function (name, state, ...rest) {
      if (name === "queue_update") { queue = state; state = discreet(state); }
      if (name === "update" && !made.has(state)) {
        real = state;
        if (!shown && guessing() && !isAd(state && state.item)) showSecret(); // the ad is over
        if (shown) {
          nudge(); // a media key can start Spotify's own song
          if (!isAd(state && state.item)) state = fileState();
        }
      }
      return emit.call(this, name, state, ...rest);
    };
    return () => { if (ev.emit !== ours) return; if (own) ev.emit = emit; else delete ev.emit; };
  }
  // Once, before the first file.
  function ready() {
    if (readied) return;
    readied = true;
    // The web player has no Local Files and says so with an error, where its
    // views wait for a list.
    const lf = M.cfg.platform === "web" && spice().Platform.LocalFilesAPI;
    if (lf && lf.getTracks) { const get = lf.getTracks; lf.getTracks = (...a) => get.apply(lf, a).catch(() => []); }
    const mini = window.documentPictureInPicture; // the miniplayer is a page of its own
    if (mini) mini.addEventListener("enter", (e) => { if (shown) watch(e.window.document); });
  }
  function fileState() {
    const f = shown;
    const st = {
      ...BLANK, ...real, item: f.item, context: { uri: "spotify:internal:local-files", url: "context://spotify:internal:local-files", metadata: {} }, index: BLANK.index,
      positionAsOfTimestamp: Math.round(f.pos), timestamp: f.at, duration: f.ms, speed: 1, speedEsperanto: 1, hasContext: true, isPaused: f.paused, isBuffering: f.buffering,
      signals: [], mediaPlaybackMode: "audio", playbackQuality: BLANK.playbackQuality, restrictions: { ...BLANK.restrictions, ...(real && real.restrictions), ...STEER },
    };
    made.add(st);
    return st;
  }
  function tell(state, name = "update") {
    try {
      const p = api().getEvents().emit(name, state);
      if (p && p.catch) p.catch((e) => warn("player", e));
    } catch (e) { warn("player", e); }
  }
  // Where the bar is by now. Told again, Spotify only moves it if that's new.
  const barAt = (f) => f.pos + (f.paused || f.buffering ? 0 : Date.now() - f.at);
  function tellFile() {
    shown.pos = barAt(shown);
    shown.at = Date.now();
    tell(fileState());
  }

  // Its link says artist, title and length: that's where Spotify's own views
  // get them from. One from your Local Files keeps its own link if it says the
  // same, so adding it to a playlist adds the real one.
  function fileItem(t, pic, ms) {
    const part = (v) => encodeURIComponent(String(v).replace(/\p{Surrogate}/gu, "")).replace(/%20/g, "+");
    const own = (mine.get(fidOf(t)) || {}).uri || "", [artist, , title] = own.split(":").slice(2).map(unlink);
    const uri = own && artist === t.artists && title === t.name ? own : "spotify:local:" + [t.artists, "", t.name, Math.round(ms / 1000)].map(part).join(":");
    const images = ["small", "standard", "large", "xlarge"].map((label) => ({ url: pic, label }));
    return {
      type: "track", uri, uid: "moggtify", name: t.name,
      artists: [{ type: "artist", uri: "", name: t.artists }], album: { type: "album", uri: "", name: "", images }, images, duration: { milliseconds: ms },
      mediaType: "audio", provider: "context", isLocal: true, isExplicit: false, is19PlusOnly: false, hasAssociatedVideo: false,
      metadata: { title: t.name, artist_name: t.artists, album_title: "", duration: String(ms), image_small_url: pic, image_url: pic, image_large_url: pic, image_xlarge_url: pic },
    };
  }
  const standIn = (uri) => !!shown && uri === shown.item.uri && uri !== (mine.get(shown.fid) || {}).uri; // no real song

  // Paused, for all or just for you. A file that waits for everyone isn't: it's
  // about to start.
  const stopped = (r) => hold || blocked || (r.play.paused && !(r.wait && r.now && r.wait.qid === r.now.qid));

  // The file that's on, the way it goes for you. state: what enforceFile said.
  function showFile(state) {
    setSync(state);
    if (!patched || !patched.untap) return;
    const r = T.room, t = r.now, fid = fidOf(t), ms = t.duration || 0;
    const paused = stopped(r) || state === "unavailable", buffering = !paused && (r.play.paused || !have.has(fid));
    const same = !!shown && shown.qid === t.qid && shown.paused === paused && shown.buffering === buffering;
    // Where it is: where the lobby is, or where it stopped just for you.
    let pos = expected(r);
    if (!r.play.paused && (paused || buffering)) pos = same ? shown.pos : audio && audio.dataset.fid === fid ? audio.currentTime * 1000 : pos;
    const pic = covers.get(fid) || (noCover = noCover || URL.createObjectURL(new Blob([NOTE], { type: "image/svg+xml" })));
    present({ qid: t.qid, fid, ms, paused, buffering, pos, pic }, t);
  }
  // Spotify's player shows this from now on, unless it does already.
  function present(next, t) {
    ready();
    const old = shown, now = Date.now(), st = api().getState();
    if (old && ["qid", "ms", "paused", "buffering", "pic"].every((k) => old[k] === next[k]) && (made.has(st) || now - old.at < 300)) {
      const bar = barAt(old);
      if (Math.abs(Math.min(bar, next.ms || bar) - next.pos) < 400) return; // Spotify's time bar is right
    }
    shown = { ...next, at: now, item: fileItem(t, next.pic, next.ms), over: 0 };
    if (!old) for (const d of pages()) watch(d);
    else if (old.pic !== next.pic) for (const d of pages()) for (const i of d.images) if (i.getAttribute("src") === old.pic) i.src = next.pic;
    tellFile();
  }

  // In a quiz Spotify's player mustn't tell which song is on. It shows a
  // question mark instead, and its time bar how long you still have. (The
  // title is still in Windows' own media controls: nobody has to look there.)
  function showSecret() {
    if (!patched || !patched.untap) return;
    const q = T.room.quiz, on = q.phase === "guess", ms = on ? q.until - q.began : GUESS_MS;
    mark = mark || URL.createObjectURL(new Blob([MARK], { type: "image/svg+xml" }));
    const still = hold && shown && shown.secret && shown.paused;
    present({ qid: T.room.now.qid, fid: "", ms, paused: hold, buffering: !hold && !on, pos: still ? shown.pos : on ? serverNow() - q.began : 0, pic: mark, secret: true },
      { name: "Song " + q.round + " of " + q.of, artists: "Which song is this?" });
  }
  // Spotify's queue names the song that's on, too.
  const discreet = (list) => (list && list.current && shown && shown.secret ? { ...list, current: shown.item } : list);
  // Something else is on. Spotify's player keeps the file until the lobby's
  // next song is there, or its old one would show up in between.
  function hideFile(soon) {
    if (!shown) return;
    const next = T.room && T.room.now, L = soon && next ? local() : null;
    if (L && L.uri !== next.uri && !hold && !failed.has(next.qid)) {
      shown.over = shown.over || Date.now();
      if (Date.now() - shown.over < 3000) return;
    }
    for (const eye of eyes) eye.disconnect();
    eyes = [];
    const secret = shown.secret;
    shown = null;
    tell(real || BLANK);
    if (secret && queue) tell(queue, "queue_update");
  }

  // The cover: Spotify looks for one under the song's link. It only has those
  // of its own Local Files, so ours goes in wherever it asks for this one.
  const NOTE = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 64 64"><path fill="#282828" d="M0 0h64v64H0z"/><g transform="translate(20 20)" fill="none" stroke="#8a8a8a" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/></g></svg>';
  const MARK = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 64 64"><path fill="#282828" d="M0 0h64v64H0z"/><g fill="none" stroke="#b3b3b3" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M24.5 25.5a7.5 7.5 0 1 1 11.6 6.3c-2.7 1.800-4.100 3.300-4.100 6.200"/><path d="M32 46h.01"/></g></svg>';
  const pages = () => { const mini = window.documentPictureInPicture; return [document].concat((mini && mini.window && mini.window.document) || []); };
  function paint(img) {
    const src = img.getAttribute("src") || "";
    if (src.startsWith(PIC) && unlink(src.slice(PIC.length)) === unlink(shown.item.uri.slice(14))) img.src = shown.pic;
  }
  function watch(doc) {
    const eye = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "attributes") paint(m.target);
        else for (const n of m.addedNodes) if (n.localName === "img") paint(n); else if (n.firstElementChild) for (const i of n.getElementsByTagName("img")) paint(i);
      }
    });
    eye.observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
    eyes.push(eye);
    for (const i of doc.images) paint(i);
  }

  /* ------------------------------------------------------------------ */
  /* The song quiz                                                       */
  /* ------------------------------------------------------------------ */
  // Whoever controls the lobby picks one of their lists. The lobby server gets
  // some of its songs, asks and counts. Everyone's Spotify plays the song and
  // keeps its title to itself until the answer is out.

  const LIKED = { uri: "spotify:collection:tracks", name: "Liked Songs" };
  async function myLists() {
    const lists = [LIKED];
    const dig = (items) => {
      for (const x of items || []) {
        if (x && x.type === "folder") dig(x.items);
        else if (x && x.name && typeOf(x.uri) === "playlist") lists.push({ uri: x.uri, name: String(x.name) });
      }
    };
    try { dig((await spice().Platform.RootlistAPI.getContents()).items); } catch (e) { warn("playlists", e); }
    return lists;
  }

  // From the start of the list, and if it's a long one also from further down.
  async function startQuiz(uri) {
    if (quizzing || !steering()) return;
    quizzing = true;
    emit();
    try {
      const list = await within(listOf(uri, { limit: 200 }), 15000);
      const more = list.total > 200 ? await within(listOf(uri, { offset: 200 + Math.floor(Math.random() * Math.max(1, list.total - 400)), limit: 200 }), 15000) : { tracks: [] };
      const songs = list.tracks.concat(more.tracks).filter((t) => TRACK.test(t.uri) && t.name && !(t.duration && t.duration < QUIZ_MIN));
      if (steering()) command({ type: "quiz", name: list.name, tracks: shuffle(songs).slice(0, QUIZ_SONGS).map(strip) });
    } catch (e) { warn("quiz", e); toast("Couldn't read that list"); }
    quizzing = false;
    emit();
  }

  // What you picked this time. -1: something, but only the lobby server knows what.
  function picked(q) {
    if (answered && answered.quiz === q.id && answered.round === q.round) return answered.i;
    const p = q.picks[T.you];
    return p ? p.i : q.answered.includes(T.you) ? -1 : null;
  }
  function pick(i) {
    const q = T.room && T.room.quiz;
    if (!q || q.phase !== "guess" || picked(q) !== null) return false;
    if (command({ type: "pick", quiz: q.id, round: q.round, i })) { answered = { quiz: q.id, round: q.round, i }; emit(); }
    return true;
  }

  // Everyone's points, the best first.
  const standings = (r) => r.members.filter((m) => r.quiz.scores[m.id] != null).map((m) => ({ m, points: Number(r.quiz.scores[m.id]) || 0 })).sort((a, b) => b.points - a.points);
  function verdict(r) {
    const all = standings(r), best = all.filter((x) => x.points && x.points === all[0].points);
    return best.length > 1 ? "It's a draw!" : !best.length ? "The quiz is over" : best[0].m.id === T.you ? "You won!" : best[0].m.name + " won!";
  }
  function announceQuiz(a, b) {
    const was = a.quiz, q = b.quiz;
    if (q && q.phase !== "done" && (!was || was.id !== q.id)) { // it's played in the tab
      if (q.by !== T.you) toast((who(b, q.by) || "Someone") + " started a song quiz", 3500);
      M.hub.open("together");
    } else if (was && was.phase !== "done" && (!q || q.phase === "done") && (!q || !views.size)) toast(q ? verdict(b) + " The song quiz is over." : "The song quiz is over", 4000);
  }

  /* ------------------------------------------------------------------ */
  /* The Together tab                                                    */
  /* ------------------------------------------------------------------ */

  // Puts these into a box, for what's in it now. What was in there already
  // stays where it is: taken out for a moment, its animation would start over
  // and a click get lost. The old ones go last, or the page would be short for
  // a moment and jump to its top. (And without overflow-anchor: none, the
  // browser would scroll down to where they were pushed.)
  function place(box, nodes) {
    const want = nodes.filter(Boolean);
    let at = box.firstChild;
    for (const n of want) if (n.parentNode === box) at = n.nextSibling; else box.insertBefore(n, at);
    for (const n of Array.from(box.childNodes)) if (!want.includes(n)) n.remove();
  }

  const SVG = (d, extra) => '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"' + (extra ? " " + extra : "") + ">" + d + "</svg>";
  const FILL = 'fill="currentColor" stroke="none"';
  const IC = {
    together: SVG('<path d="M4 15.5V12a8 8 0 0 1 16 0v3.5"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.7"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.7"/>'),
    play: SVG('<path d="M8 5.8v12.4c0 .8.9 1.3 1.6.8l9.3-6.2a1 1 0 0 0 0-1.6L9.6 5c-.7-.5-1.6 0-1.6.8z" ' + FILL + "/>"),
    pause: SVG('<rect x="6.5" y="5" width="4" height="14" rx="1.2" ' + FILL + '/><rect x="13.5" y="5" width="4" height="14" rx="1.2" ' + FILL + "/>"),
    next: SVG('<path d="M5.5 6.2v11.6c0 .8.9 1.2 1.5.8l8.2-5.8a1 1 0 0 0 0-1.6L7 5.4c-.6-.4-1.5 0-1.5.8z" ' + FILL + '/><path d="M18.5 5.5v13" stroke-width="2.4"/>'),
    prev: SVG('<path d="M18.5 6.2v11.6c0 .8-.9 1.2-1.5.8l-8.2-5.8a1 1 0 0 1 0-1.6L17 5.4c.6-.4 1.5 0 1.5.8z" ' + FILL + '/><path d="M5.5 5.5v13" stroke-width="2.4"/>'),
    crown: SVG('<path d="M4 8.5l4.2 3.8L12 6l3.8 6.3L20 8.5l-1.6 9.5H5.6z"/>'),
    leave: SVG('<path d="M14.5 4.5h3.5a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-3.5"/><path d="M10 8l-4 4 4 4M6 12h9.5"/>'),
    note: SVG('<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>'),
    list: SVG('<path d="M4 6.5h11M4 11.5h11M4 16.5h6.5"/><path d="M17.5 19V9.5l3-1"/><circle cx="15.5" cy="19" r="2"/>'),
    chev: SVG('<path d="M9 6l6 6-6 6"/>'),
    file: SVG('<path d="M13.5 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8.5z"/><path d="M13.5 3.5v5h5"/><path d="M11.2 17.2v-5.4l3.3-.9"/><circle cx="9.7" cy="17.2" r="1.6"/>'),
    video: SVG('<rect x="3" y="5.5" width="13.5" height="13" rx="2"/><path d="M16.5 10l4.5-2.8v9.6L16.5 14"/>'),
    download: SVG('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4.5 16.5v2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2"/>'),
    fullscreen: SVG('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    plus: SVG('<path d="M12 5.5v13M5.5 12h13"/>'),
    x: M.icons.close,
    copy: M.icons.copy,
  };

  const control = {
    pause: () => steering() && onPause(),
    resume: () => steering() && onResume(),
    next: () => steering() && onNext(),
    prev: () => steering() && onPrev(),
    seek: (ms) => steering() && (isFile(T.room.now) ? fileSeek(ms) : onSeek(ms)),
  };

  const SYNC_TEXT = {
    ok: "In sync",
    loading: "Catching up …",
    ad: "Ad playing",
    hold: "Paused for you",
    unavailable: "Not available for you",
    waiting: "Waiting for everyone …",
    blocked: "Click play to listen",
  };
  const SYNC_TIP = {
    ad: "Free listeners still get Spotify's ads. You catch up right after.",
    hold: "The lobby goes on. Press play to catch up.",
    unavailable: "This song can't be played in your Spotify. You're back with the next one.",
    file: "The file comes from the listener who added it.",
    waiting: "The file starts for everyone once all have loaded it.",
  };
  function syncText(s) {
    if (s === "ok" && pausedBy(T.room)) { const p = who(T.room, T.room.play.by); return p ? "Paused by " + p : "Paused"; }
    const t = T.room && T.room.now, x = t && turning.get(fidOf(t));
    if (x && (s === "file" || s === "loading")) return turned(x);
    if (s !== "file") return SYNC_TEXT[s] || "";
    const d = t && loading.get(fidOf(t)), size = (d && d.size) || (t && t.size) || 0;
    return "Getting the file …" + (d && d.bytes && size ? " " + Math.min(99, Math.floor((d.bytes / size) * 100)) + "%" : "");
  }
  function syncTip(s) {
    const t = T.room && T.room.now;
    if (s === "unavailable" && isFile(t)) {
      const miss = missing.get(fidOf(t));
      if (miss && miss.why === "broken") return "Your Spotify can't play this kind of file.";
      return t.by === T.you ? "Spotify restarted since you added it: add the file again to hear it." : "The listener who added this file is away or left the lobby.";
    }
    if (t && turning.has(fidOf(t))) return "Spotify can't play this kind of file, so Moggtify turns it into one that it can.";
    return SYNC_TIP[s] || "";
  }

  const iconBtn = (icon, label, onclick, extra) => el("button", Object.assign({ type: "button", class: "mogg-tg-ic", "aria-label": label, title: label, html: icon, onclick }, extra || {}));
  function cover(url, cls, icon) {
    return url
      ? el("img", { class: cls, src: url, alt: "", loading: "lazy", draggable: "false", referrerpolicy: "no-referrer" })
      : el("span", { class: cls + " none", html: icon || IC.note });
  }
  function face(m) {
    if (m.avatar) return el("img", { class: "mogg-tg-face", src: m.avatar, alt: "", title: m.name, draggable: "false", referrerpolicy: "no-referrer" });
    let h = 0;
    for (const ch of m.name || "?") h = (h * 31 + ch.charCodeAt(0)) % 360;
    return el("span", { class: "mogg-tg-face", title: m.name, style: { background: "hsl(" + h + " 62% 62%)" } }, (m.name || "?").trim().charAt(0).toUpperCase() || "?");
  }
  // Whoever pressed pause for everyone, while it's paused.
  const pausedBy = (r) => (r && r.now && r.play && r.play.paused && r.play.by) || "";
  const who = (r, id) => { const m = r.members.find((x) => x.id === id); return m ? (m.id === T.you ? "you" : m.name) : ""; };

  // Two clicks for things that are hard to take back. Which button waits for
  // its second click is kept in `armed`, so a redraw in between doesn't reset it.
  function confirmClick(key, run) {
    const again = !!armed && armed.key === key;
    clearTimeout(armed && armed.timer);
    armed = again ? null : { key, timer: setTimeout(() => { armed = null; emit(); }, 3000) };
    if (again) run();
    emit();
  }
  const isArmed = (key) => !!armed && armed.key === key;
  function confirmBtn(key, icon, label, ask, run) {
    const b = iconBtn(icon, label, () => confirmClick(key, run));
    if (isArmed(key)) { b.classList.add("ask"); b.textContent = ask; }
    return b;
  }

  function copyCode() {
    if (!T.room) return;
    M.copy(fmtCode(T.room.code));
    toast("Code copied: " + fmtCode(T.room.code));
  }
  function copyInvite() {
    if (!T.room) return;
    M.copy(inviteLink());
    toast("Invite link copied. Send it to your friends.", 3500);
  }

  // A link was clicked while you're in a lobby: that one doesn't just go.
  function inviteView() {
    if (!invite) return null;
    const answer = (go) => { const code = invite; invite = ""; if (go) { leave(); join(code); } else emit(); };
    return el("div", { class: "mogg-cfg-warn mogg-tg-tied" }, el("span", { html: M.icons.info }),
      el("span", null, "You opened an invite to lobby " + fmtCode(invite) + ". Leave this lobby and go there?"),
      el("button", { type: "button", class: "mogg-btn mogg-cfg-main", onclick: () => answer(true) }, "Switch"),
      el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost", onclick: () => answer(false) }, "Stay"));
  }

  function tiedView() {
    const t = tied();
    return t && el("div", { class: "mogg-cfg-warn mogg-tg-tied" }, el("span", { html: M.icons.info }), el("span", null, t.text),
      el("button", {
        type: "button", class: "mogg-btn mogg-cfg-main",
        onclick: async (e) => { e.currentTarget.disabled = true; try { await t.free(); } catch (x) { warn("free", x); toast("That didn't work. Use Spotify's own device menu.", 4000); } setTimeout(emit, 600); },
      }, t.button));
  }

  function idleView(input) {
    const server = !!serverURL();
    const busy = T.status !== "idle";
    if (T.status === "reconnecting" && T.code) {
      return el("div", { class: "mogg-tg" },
        el("div", { class: "mogg-tg-head" },
          el("div", null,
            el("span", { class: "mogg-tg-k" }, "Reconnecting …"),
            el("span", { class: "mogg-tg-code static" }, fmtCode(T.code))),
          el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost mogg-tg-leave", onclick: leave }, el("span", { class: "i", html: IC.leave }), "Leave")));
    }
    const go = (e) => { e.preventDefault(); join(input.value); };
    return el("div", { class: "mogg-tg" },
      el("div", { class: "mogg-hero" },
        el("span", { class: "mogg-hero-ico", html: IC.together }),
        el("div", { class: "txt" },
          el("h3", null, "Listen together"),
          el("p", null, "Same song, same second, for everyone in the lobby. Spotify Free works too."))),
      T.note ? el("div", { class: "mogg-cfg-warn bad", role: "alert" }, el("span", { html: M.icons.info }), el("span", null, T.note)) : null,
      wasTogether ? tiedView() : null, // you left, but Spotify itself still ties you to someone
      el("div", { class: "mogg-tg-start" },
        el("div", { class: "mogg-tg-card" },
          el("b", null, "Start a lobby"),
          el("p", null, "You get a link to share with your friends."),
          el("button", { type: "button", class: "mogg-btn primary", disabled: !server || busy, onclick: create }, creating ? "Opening …" : "Start lobby")),
        el("form", { class: "mogg-tg-card", onsubmit: go },
          el("b", null, "Join a lobby"),
          el("p", null, "Click your friend's link, or enter the code here."),
          el("div", { class: "mogg-tg-join" }, input,
            el("button", { type: "submit", class: "mogg-btn mogg-cfg-main", disabled: !server || busy }, T.status === "connecting" && !creating ? "Joining …" : "Join")))),
      el("p", { class: "mogg-tg-foot" }, "Everyone in the lobby needs Moggtify. Free listeners still hear Spotify's ads and jump back in right after."));
  }

  function nowView(r) {
    const t = r.now;
    if (!t) {
      return el("section", { class: "mogg-tg-now" },
        el("span", { class: "mogg-tg-cover none", html: IC.note }),
        el("div", { class: "mogg-tg-now-txt" },
          el("b", null, r.ask ? "Finding similar songs …" : "Nothing playing yet"),
          el("p", { class: "wrap" }, "Click any song in Spotify to play it for everyone, or right-click a song or playlist and choose " + addWord() + "." + (T.files ? " Or play a file from your PC." : ""))));
    }
    const can = canControl();
    const by = who(r, t.by);
    const grp = t.g != null && r.groups ? r.groups[t.g] : null;
    const paused = stopped(r);
    const file = isFile(t), fid = fidOf(t), video = file && isVideoFid(fid);
    const bar = el("div", {
      class: "mogg-tg-bar", role: "slider", "aria-label": "Song position", "aria-valuemin": "0", "aria-valuemax": String(Math.round((t.duration || 0) / 1000)),
      "aria-disabled": can ? null : "true",
      onclick: (e) => {
        if (!can) { deny(); return; }
        const d = t.duration || 0, rect = bar.getBoundingClientRect();
        if (d && rect.width) control.seek(Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * d));
      },
    }, el("i"));
    const miss = file ? missing.get(fid) : null;
    const brokenVideo = video && miss && miss.why === "broken";
    const stage = video && have.has(fid) ? (brokenVideo ? el("div", { class: "mogg-tg-video-wrap mogg-tg-video-fallback" },
      el("span", { class: "i", html: IC.video }),
      el("p", null, "Spotify Desktop can't decode this video" + (miss.codec ? " (" + miss.codec + ")" : "") + " directly."),
      el("button", { type: "button", class: "mogg-btn mogg-cfg-main", onclick: () => downloadFile(t) }, el("span", { class: "i", html: IC.download }), "Download video"))
    : (() => {
      const slot = el("div", { class: "mogg-tg-video-wrap" });
      const v = player();
      const wasPlaying = !v.paused;
      if (v.dataset.fid !== fid) { v.dataset.fid = fid; v.src = have.get(fid); v.playbackRate = 1; }
      v.onclick = () => { if (blocked) unblock(); else if (can) (stopped(r) ? control.resume() : control.pause()); };
      slot.appendChild(v);
      if (wasPlaying && v.paused) v.play().catch(() => {});
      slot.appendChild(el("button", {
        type: "button", class: "mogg-tg-video-fs", "aria-label": "Fullscreen", title: "Fullscreen", html: IC.fullscreen,
        onclick: (e) => { e.stopPropagation(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else if (v.requestFullscreen) v.requestFullscreen().catch(() => {}); },
      }));
      return slot;
    })()) : null;
    const dlLabel = wantSave.has(fid) && loading.has(fid)
      ? "Downloading …" + (loading.get(fid).bytes && (loading.get(fid).size || t.size) ? " " + Math.min(99, Math.floor((loading.get(fid).bytes / (loading.get(fid).size || t.size)) * 100)) + "%" : "")
      : "Download file";
    return el("section", { class: "mogg-tg-now" + (stage ? " has-video" : "") },
      stage,
      el("div", { class: "mogg-tg-now-main" },
        cover(t.image || covers.get(fid), "mogg-tg-cover", file ? (video ? IC.video : IC.file) : null),
        el("div", { class: "mogg-tg-now-txt" },
          el("b", { title: t.name }, t.name),
          el("p", null, t.artists || (file ? (video ? "Video file" : "Audio file") : "")),
          el("div", { class: "mogg-tg-prog" }, el("span", { class: "mogg-tg-t0" }, fmtTime(expected(r))), bar, el("span", { class: "mogg-tg-t1" }, t.duration ? fmtTime(t.duration) : "")),
          el("div", { class: "mogg-tg-ctl" },
            iconBtn(IC.prev, "Previous", control.prev, { disabled: !can }),
            iconBtn(paused ? IC.play : IC.pause, paused ? "Play" : "Pause", paused ? control.resume : control.pause, { class: "mogg-tg-ic main" }),
            iconBtn(IC.next, "Next", control.next, { disabled: !can }),
            file ? iconBtn(IC.download, dlLabel, () => downloadFile(t)) : null,
            el("span", { class: "mogg-tg-sync" }),
            t.auto ? el("span", { class: "mogg-tg-by", title: "Nobody picked anything more, so similar songs keep the music going." }, "Autoplay")
              : file ? el("span", { class: "mogg-tg-by" }, t.by === T.you ? (video ? "Your video" : "Your file") : by ? (video ? "A video from " : "A file from ") + by : (video ? "A video" : "A file"))
              : grp ? el("span", { class: "mogg-tg-by", title: grp.name }, "From " + grp.name + (by ? " · " + by : ""))
              : by ? el("span", { class: "mogg-tg-by" }, "Added by " + by) : null))));
  }

  function trackRow(r, t, i, acts) {
    const file = isFile(t), fid = fidOf(t), video = file && isVideoFid(fid);
    return el("li", { class: "mogg-tg-row" },
      el("span", { class: "mogg-tg-n" }, String(i + 1)),
      cover(t.image || covers.get(fid), "mogg-tg-thumb", file ? (video ? IC.video : IC.file) : null),
      el("div", { class: "mogg-tg-row-txt" }, el("b", { title: t.name }, t.name), el("span", null, t.artists || (file ? (video ? "Video file" : "Audio file") : ""))),
      el("span", { class: "mogg-tg-who" }, who(r, t.by)),
      acts ? el("div", { class: "mogg-tg-acts" }, acts) : el("span"));
  }

  // A file of yours that isn't in the lobby yet.
  function jobRow(x) {
    return el("li", { class: "mogg-tg-row" },
      el("span", { class: "mogg-tg-n" }),
      cover("", "mogg-tg-thumb", x.video ? IC.video : IC.file),
      el("div", { class: "mogg-tg-row-txt" }, el("b", { title: x.name }, x.name), el("span", { "data-job": x.id }, turned(x))),
      el("span", { class: "mogg-tg-who" }, "you"),
      el("div", { class: "mogg-tg-acts" }, iconBtn(IC.x, "Cancel", () => dropJob(x))));
  }

  const addWord = () => (menuReady ? "Add to lobby" : "Add to queue");

  // A playlist or album in the queue: one row with its cover and name; a
  // click opens it up to show its songs.
  function groupRow(r, grp, songs, at, acts) {
    const can = canControl(), open = openGroups.has(grp.id);
    const toggle = () => { if (open) openGroups.delete(grp.id); else openGroups.add(grp.id); emit(); };
    const by = who(r, grp.by);
    return el("li", { class: "mogg-tg-grp" + (open ? " open" : "") },
      el("div", {
        class: "mogg-tg-row head", role: "button", tabindex: "0", "aria-expanded": String(open), title: open ? "Hide the songs" : "Show the songs",
        onclick: (e) => { if (!e.target.closest(".mogg-tg-acts")) toggle(); },
        onkeydown: (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) { e.preventDefault(); toggle(); } },
      },
        el("span", { class: "mogg-tg-n chev", html: IC.chev }),
        cover(grp.image, "mogg-tg-thumb", IC.list),
        el("div", { class: "mogg-tg-row-txt" }, el("b", { title: grp.name }, grp.name), el("span", null, songs.length + " songs")),
        el("span", { class: "mogg-tg-who" }, by),
        el("div", { class: "mogg-tg-acts" },
          can ? iconBtn(IC.play, "Play now", () => command({ type: "play", g: grp.id })) : null,
          can || grp.by === T.you ? confirmBtn("grp:" + grp.id, IC.x, "Remove all " + songs.length + " songs", "Remove?", () => remove({ g: grp.id }, grp.name)) : null)),
      open ? el("ol", { class: "mogg-tg-list sub" }, songs.map((t, k) => trackRow(r, t, at + k, acts(t)))) : null);
  }

  function queueView(r) {
    const can = canControl(), host = isHost();
    const acts = (t) => {
      const fid = fidOf(t);
      const dl = isFile(t) ? iconBtn(IC.download, wantSave.has(fid) ? "Downloading …" : "Download file", () => downloadFile(t)) : null;
      return [
        dl,
        can ? iconBtn(IC.play, "Play now", () => command({ type: "play", qid: t.qid })) : null,
        can || t.by === T.you ? iconBtn(IC.x, "Remove", () => remove({ qid: t.qid }, t.name)) : null,
      ];
    };
    // Songs of one playlist that sit next to each other in the queue become one row.
    const rows = [];
    for (let i = 0; i < r.queue.length;) {
      const t = r.queue[i], grp = t.g != null ? r.groups[t.g] : null;
      let j = i + 1;
      while (grp && j < r.queue.length && r.queue[j].g === t.g) j++;
      if (grp && j - i > 1) rows.push(groupRow(r, grp, r.queue.slice(i, j), i, acts));
      else { rows.push(trackRow(r, t, i, acts(t))); j = i + 1; }
      i = j;
    }
    rows.push(...jobs.map(jobRow));
    const c = r.context, before = r.queue.length + (c ? c.total || 0 : 0);
    return el("section", { class: "mogg-tg-sec" },
      el("div", { class: "mogg-tg-sec-h" },
        el("h3", null, "Up next", r.queue.length ? el("span", null, String(r.queue.length)) : null),
        el("div", { class: "mogg-tg-sec-acts" },
          T.files ? el("button", { type: "button", class: "mogg-tg-text", title: "Play an audio or video file from your PC for everyone. You can also drop files here.", onclick: pickFiles }, el("span", { class: "i", html: IC.plus }), "Add a file") : null,
          host && (r.queue.length || c) ? el("button", { type: "button", class: "mogg-tg-text" + (isArmed("clear") ? " ask" : ""), onclick: () => confirmClick("clear", () => remove({})) }, isArmed("clear") ? "Clear everything?" : "Clear all") : null)),
      rows.length
        ? el("ol", { class: "mogg-tg-list" }, rows)
        : el("p", { class: "mogg-tg-empty" }, "The queue is empty. Right-click a song, album or playlist in Spotify and choose " + addWord() + (T.files ? ", or add a file from your PC." : ".")),
      c && c.tracks && c.tracks.length ? el("div", { class: "mogg-tg-ctx" },
        el("div", { class: "mogg-tg-ctx-h" }, "Then from ", el("b", null, c.name), " · " + c.total + (c.total === 1 ? " song" : " songs")),
        el("ol", { class: "mogg-tg-list dim" }, c.tracks.slice(0, 5).map((t, i) => trackRow(r, t, r.queue.length + i, null))),
        c.total > 5 ? el("p", { class: "mogg-tg-more" }, "+ " + (c.total - 5) + " more") : null) : null,
      r.auto.length ? el("div", { class: "mogg-tg-ctx" },
        el("div", { class: "mogg-tg-ctx-h" }, "Then ", el("b", null, "similar songs")),
        el("ol", { class: "mogg-tg-list dim" }, r.auto.slice(0, 3).map((t, i) => trackRow(r, t, before + i, null)))) : null);
  }

  /* ---- the quiz in it ---- */

  function scoreList(r, final) {
    const q = r.quiz, all = standings(r);
    return el("ul", { class: "mogg-tg-people" }, all.map(({ m, points }) => {
      const p = q.picks[m.id];
      return el("li", { class: "mogg-tg-person" + (m.online ? "" : " off") },
        final ? el("span", { class: "mogg-tg-n" }, String(1 + all.filter((x) => x.points > points).length)) : null,
        face(m),
        el("b", { title: m.name }, m.name + (m.id === T.you ? " (you)" : "")),
        p && p.points ? el("span", { class: "mogg-tg-plus" }, "+" + p.points)
          : q.phase === "guess" && q.answered.includes(m.id) ? el("span", { class: "mogg-tg-plus", title: "Has picked something", html: M.icons.check }) : null,
        el("span", { class: "mogg-tg-points" }, points.toLocaleString("en-US")));
    }), r.members.filter((m) => m.old && m.online).map((m) => el("li", { class: "mogg-tg-person off", title: m.name + " needs the newest Moggtify to play along" },
      face(m), el("b", null, m.name), el("span", { class: "mogg-tg-away" }, "older Moggtify"))));
  }

  // The question that's on. Only what has changed is made anew.
  function quizView() {
    const node = el("section"), parts = {};
    let seen = 0;
    const part = (name, state, make) => {
      const key = JSON.stringify(state);
      if (!parts[name] || parts[name].key !== key) parts[name] = { key, node: make() };
      return parts[name].node;
    };
    const says = (q) => {
      if (q.phase === "ready") return q.round === 1 ? "Listen and pick the title. The faster you are, the more points you get." : "Get ready …";
      if (q.phase === "guess") return "Which song is this?";
      const p = q.picks[T.you];
      return !p ? "Time's up" : p.points ? "Right! +" + p.points : "Not that one";
    };
    const time = (q) => {
      const style = { animationDuration: q.until - q.began + "ms", animationDelay: q.began - serverNow() + "ms" };
      return el("div", { class: "mogg-tg-time " + q.phase }, q.phase === "reveal" ? null : el("i", { style }));
    };
    const answers = (q, mine) => el("div", { class: "mogg-tg-answers" }, (q.answers.length ? q.answers : [null, null, null, null]).map((a, i) => {
      const open = q.phase === "reveal", right = open && i === q.right, wrong = open && !right && i === mine;
      const how = right ? " right" : wrong ? " wrong" : i === mine ? " mine" : !a || open || mine !== null ? " dim" : "";
      return el("button", { type: "button", class: "mogg-tg-answer" + how, disabled: q.phase !== "guess" || mine !== null, title: a && a.name, onclick: () => pick(i) },
        right || wrong ? el("span", { class: "k", html: right ? M.icons.check : IC.x }) : el("span", { class: "k" }, String(i + 1)),
        a ? el("span", { class: "t" }, el("b", null, a.name), el("span", null, a.artists)) : null);
    }));
    return (r) => {
      const q = r.quiz, mine = picked(q), round = [q.id, q.round, q.phase];
      node.className = "mogg-tg-now mogg-tg-quiz " + q.phase;
      if (seen !== q.id) { // you may have been further down when it started
        seen = q.id;
        setTimeout(() => { for (let n = node.parentElement; n; n = n.parentElement) if (n.scrollTop) n.scrollTop = 0; }, 0);
      }
      place(node, [
        part("head", [round, mine, canControl(), isArmed("quiz")], () => el("div", { class: "mogg-tg-quiz-h" },
          q.phase === "reveal" ? cover(r.now.image, "mogg-tg-cover") : el("span", { class: "mogg-tg-cover none" }, "?"),
          el("div", { class: "mogg-tg-now-txt" },
            el("b", null, "Song " + q.round + " of " + q.of),
            el("p", { class: "wrap" }, says(q), el("span", { class: "mogg-tg-sync" }))),
          canControl() ? el("button", { type: "button", class: "mogg-tg-text" + (isArmed("quiz") ? " ask" : ""), onclick: () => confirmClick("quiz", () => command({ type: "quiz-end" })) }, isArmed("quiz") ? "End it for everyone?" : "End quiz") : null)),
        part("time", [round, clockReady], () => time(q)),
        part("answers", [round, mine], () => answers(q, mine)),
        scoreList(r),
      ]);
      return node;
    };
  }

  function resultView(r) {
    const q = r.quiz;
    return el("section", { class: "mogg-tg-now mogg-tg-quiz" },
      el("div", { class: "mogg-tg-now-txt" }, el("b", null, verdict(r)), el("p", null, q.of + (q.of === 1 ? " song" : " songs") + (q.name ? " from " + q.name : ""))),
      scoreList(r, true),
      el("div", { class: "mogg-tg-quiz-go" },
        canControl() ? el("button", { type: "button", class: "mogg-btn mogg-cfg-main", disabled: quizzing, onclick: () => startQuiz(readJSON(QUIZ_KEY) || LIKED.uri) }, quizzing ? "Getting songs …" : "Play again") : null,
        el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost", onclick: () => { closed = q.id; emit(); } }, "Close")));
  }

  // Where one starts: which list, and go.
  function quizStart() {
    const select = el("select", { class: "mogg-input mogg-tg-select", "aria-label": "Songs for the quiz", onchange: () => writeJSON(QUIZ_KEY, select.value) });
    const go = el("button", { type: "button", class: "mogg-btn mogg-cfg-main", onclick: () => startQuiz(select.value) });
    const node = el("section", { class: "mogg-tg-sec" },
      el("div", { class: "mogg-tg-sec-h" }, el("h3", null, "Song quiz")),
      el("p", { class: "mogg-tg-hint" }, "Everyone hears the same song and picks its title. The faster you are, the more points you get."),
      el("div", { class: "mogg-tg-quiz-go" }, select, go));
    const fill = (lists) => {
      select.replaceChildren(...lists.map((l) => el("option", { value: l.uri }, l.name)));
      const last = readJSON(QUIZ_KEY);
      if (lists.some((l) => l.uri === last)) select.value = last;
    };
    let filled = false;
    return () => {
      if (!filled) { filled = true; fill([LIKED]); myLists().then(fill); }
      go.disabled = quizzing;
      go.textContent = quizzing ? "Getting songs …" : "Start quiz";
      return node;
    };
  }

  function peopleView(r) {
    const host = isHost();
    const setting = (key, on, label) => el("div", { class: "mogg-tg-set" },
      el("button", {
        type: "button", role: "switch", class: "mogg-switch", "aria-checked": String(on), "aria-labelledby": "mogg-tg-set-" + key,
        onclick: () => command({ type: "setting", key, value: !on }),
      }),
      el("span", { id: "mogg-tg-set-" + key }, label));
    return el("section", { class: "mogg-tg-sec" },
      el("div", { class: "mogg-tg-sec-h" }, el("h3", null, "Listeners", el("span", null, String(r.members.length)))),
      el("ul", { class: "mogg-tg-people" }, r.members.map((m) => el("li", { class: "mogg-tg-person" + (m.online ? "" : " off") },
        face(m),
        el("b", { title: m.name }, m.name + (m.id === T.you ? " (you)" : "")),
        m.id === r.host ? el("span", { class: "mogg-tg-crown", title: "Host", html: IC.crown }) : null,
        m.online ? null : el("span", { class: "mogg-tg-away" }, "away"),
        host && m.id !== T.you ? el("div", { class: "mogg-tg-acts" },
          iconBtn(IC.crown, "Make " + m.name + " the host", () => command({ type: "host", member: m.id })),
          confirmBtn("kick:" + m.id, IC.x, "Remove " + m.name + " from the lobby", "Remove?", () => command({ type: "kick", member: m.id }))) : null))),
      host && T.autoplay ? setting("autoplay", r.settings.autoplay !== false, "Keep playing similar songs when the queue is empty") : null,
      host
        ? setting("guestsControl", !!r.settings.guestsControl, "Everyone can play, pause and skip")
        : el("p", { class: "mogg-tg-hint" }, r.settings.guestsControl ? "Everyone can play, pause and skip." : "Only the host controls playback. You can still add songs to the queue."));
  }

  function lobbyView(r, quiz, start) {
    const online = r.members.filter((m) => m.online), q = r.quiz;
    const head = [
      el("section", { class: "mogg-tg-head" },
        el("div", null,
          el("span", { class: "mogg-tg-k" }, T.status === "live" ? "Lobby code" : "Reconnecting …"),
          el("button", { type: "button", class: "mogg-tg-code", title: "Copy the code", onclick: copyCode }, fmtCode(r.code), el("span", { class: "i", html: IC.copy }))),
        el("div", { class: "mogg-tg-faces" },
          el("span", { class: "mogg-tg-stack" }, online.slice(0, 5).map(face)),
          el("span", null, online.length <= 1 ? "Just you so far" : online.length + " listening")),
        T.invites ? el("button", { type: "button", class: "mogg-btn mogg-cfg-main mogg-tg-invite", onclick: copyInvite }, "Copy invite link") : null,
        el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost mogg-tg-leave", onclick: leave }, el("span", { class: "i", html: IC.leave }), "Leave")),
      inviteView(),
      tiedView(),
    ];
    if (q && q.phase !== "done") return [inviteView(), tiedView(), quiz(r), head[0]]; // nothing else matters now
    return [...head, q && q.id !== closed ? resultView(r) : null, nowView(r), queueView(r), T.quiz && canControl() ? start() : null, peopleView(r)];
  }

  function renderTab() {
    const root = el("div", { class: "mogg-tg-root" }), lobby = el("div", { class: "mogg-tg" }), quiz = quizView(), start = quizStart();
    // Audio files dropped on the tab play for the lobby.
    const carriesFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    root.addEventListener("dragover", (e) => {
      if (!carriesFiles(e) || !T.files || T.status !== "live") return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      root.classList.add("drop");
    });
    root.addEventListener("dragleave", (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove("drop"); });
    root.addEventListener("drop", (e) => {
      root.classList.remove("drop");
      if (!carriesFiles(e) || !T.files || T.status !== "live") return;
      e.preventDefault();
      addFiles(e.dataTransfer.files);
    });
    const input = el("input", {
      class: "mogg-input", type: "text", maxlength: "7", placeholder: "ABC-123", spellcheck: "false", autocomplete: "off", "aria-label": "Lobby code",
      oninput: () => {
        const v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
        const f = v.length > 3 ? v.slice(0, 3) + "-" + v.slice(3) : v;
        if (input.value !== f) input.value = f;
      },
      onpaste: (e) => { // a whole invite link works too
        const c = codeIn(e.clipboardData && e.clipboardData.getData("text"));
        if (c) { e.preventDefault(); input.value = fmtCode(c); }
      },
    });
    let tie = "";
    const progress = () => {
      const t = tied(), key = t ? t.key : "";
      if (key !== tie) { tie = key; draw(); return; }
      const r = T.room;
      if (!r || !r.now) return;
      const p = expected(r), d = r.now.duration;
      const t0 = root.querySelector(".mogg-tg-t0"), bar = root.querySelector(".mogg-tg-bar > i");
      if (t0) t0.textContent = fmtTime(p);
      if (bar) bar.style.width = d ? Math.min(100, (p / d) * 100).toFixed(2) + "%" : "0%";
    };
    const syncChip = () => {
      for (const n of root.querySelectorAll("[data-job]")) { const x = jobs.find((j) => j.id === n.dataset.job); if (x) n.textContent = turned(x); }
      const chip = root.querySelector(".mogg-tg-sync");
      if (!chip) return;
      const s = hold ? "hold" : T.sync;
      chip.className = "mogg-tg-sync " + (s === "ok" && pausedBy(T.room) ? "paused" : s);
      chip.textContent = syncText(s);
      chip.title = syncTip(s);
    };
    const draw = (kind) => {
      if (kind === "sync") { syncChip(); return; }
      const focused = document.activeElement === input;
      if (T.room && (T.status === "live" || T.status === "reconnecting")) { place(lobby, lobbyView(T.room, quiz, start)); place(root, [lobby]); } else place(root, [idleView(input)]);
      if (focused) input.focus();
      progress();
      syncChip();
    };
    views.add(draw);
    const timer = setInterval(progress, 500);
    const keys = [0, 1, 2, 3].map((i) => M.hotkey(String(i + 1), () => pick(i)));
    draw();
    return { node: root, dispose() { views.delete(draw); clearInterval(timer); keys.forEach((off) => off()); } };
  }

  // The Moggtify link in Spotify's top bar shows how many are listening.
  function badge() {
    const n = T.status === "live" && T.room ? T.room.members.filter((m) => m.online).length : 0;
    for (const b of document.querySelectorAll(".custom-navlink")) {
      if (!/moggtify/i.test(b.getAttribute("aria-label") || "")) continue;
      if (n) { if (b.getAttribute("data-mogg-live") !== String(n)) b.setAttribute("data-mogg-live", String(n)); }
      else if (b.hasAttribute("data-mogg-live")) b.removeAttribute("data-mogg-live");
    }
  }

  const CSS = `
.custom-navlink[data-mogg-live]{position:relative;overflow:visible}
.custom-navlink[data-mogg-live]::after{content:attr(data-mogg-live);position:absolute;top:-3px;right:-5px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:99px;background:var(--spice-button-active,#1ed760);color:var(--mogg-accent-text,#000);font-size:10px;font-weight:800;line-height:16px;text-align:center;box-shadow:0 0 0 2px var(--spice-main,#121212);pointer-events:none}

.mogg-tg{display:flex;flex-direction:column;gap:22px}
.mogg-tg-root{overflow-anchor:none}
.mogg-tg-start{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px}
.mogg-tg-card{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin:0;padding:18px;border-radius:12px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-tg-card b{font-size:15px;font-weight:800;color:var(--mh-text)}
.mogg-tg-card p{margin:0 0 8px;font-size:13px;line-height:1.45;color:var(--mh-sub)}
.mogg-tg-card .mogg-btn.primary{height:40px;font-size:14px}
.mogg-tg-join{display:flex;gap:8px;width:100%}
.mogg-tg-join .mogg-input{margin:0;flex:1;min-width:0;font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:15px;font-weight:700;letter-spacing:.14em}
.mogg-tg-join .mogg-btn{height:38px}
.mogg-tg-foot{margin:0;font-size:12.5px;line-height:1.5;color:var(--mh-sub)}
.mogg-tg .mogg-cfg-warn{margin:0}
.mogg-tg-tied>span+span{flex:1 1 170px;min-width:0}
.mogg-tg-tied .mogg-btn{flex:none;margin-left:auto}
.mogg-tg-tied .mogg-btn+.mogg-btn{margin-left:0}

.mogg-tg-head{display:flex;align-items:center;gap:18px;flex-wrap:wrap;padding:16px 18px;border-radius:14px;background:linear-gradient(115deg,rgba(var(--mh-accent-rgb),.18),rgba(var(--mh-accent-rgb),.04) 60%,var(--mh-fill));box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.22)}
.mogg-tg-k{display:block;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mh-sub)}
.mogg-tg-code{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:10px;margin-top:2px;border-radius:6px;font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:26px;font-weight:800;letter-spacing:.06em;white-space:nowrap;color:var(--mh-text)}
.mogg-tg-code.static{cursor:default;display:block}
.mogg-tg-code:focus-visible{outline:2px solid var(--mh-accent);outline-offset:3px}
.mogg-tg-code .i{display:grid;color:var(--mh-sub);transition:color .15s ease}
.mogg-tg-code:hover .i{color:var(--mh-accent)}
.mogg-tg-code .i svg{width:18px;height:18px}
.mogg-tg-faces{display:flex;align-items:center;gap:10px;margin-left:auto;font-size:13px;font-weight:600;color:var(--mh-sub)}
.mogg-tg-stack{display:flex}
.mogg-tg-stack .mogg-tg-face{margin-left:-8px;box-shadow:0 0 0 2px var(--mh-base)}
.mogg-tg-stack .mogg-tg-face:first-child{margin-left:0}
.mogg-tg-face{flex:none;width:28px;height:28px;border-radius:50%;object-fit:cover;display:grid;place-items:center;font-size:12px;font-weight:800;color:#0b0b0b;background:var(--mh-fill3)}
.mogg-tg-leave{margin-left:4px}
.mogg-tg-leave .i,.mogg-tg-leave .i svg{width:16px;height:16px;display:grid}

.mogg-tg-now{display:flex;gap:18px;align-items:center;padding:16px;border-radius:14px;background:var(--mh-fill)}
.mogg-tg-now.has-video{flex-direction:column;align-items:stretch;gap:14px}
.mogg-tg-now-main{display:flex;gap:18px;align-items:center;min-width:0;flex:1}
.mogg-tg-video-wrap{position:relative;width:100%;max-height:380px;border-radius:10px;overflow:hidden;background:#000;display:grid;place-items:center}
.mogg-tg-video-fallback{min-height:150px;padding:24px 20px;gap:10px;text-align:center;color:var(--mh-sub);background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(0,0,0,.35));box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-tg-video-fallback>.i{display:grid;color:var(--mh-accent)}
.mogg-tg-video-fallback>.i svg{width:30px;height:30px}
.mogg-tg-video-fallback p{margin:0;font-size:13px;max-width:440px;line-height:1.45}
.mogg-tg-video-fallback .mogg-btn{display:inline-flex;align-items:center;gap:7px;height:36px}
.mogg-tg-video-fallback .mogg-btn .i,.mogg-tg-video-fallback .mogg-btn .i svg{width:15px;height:15px;display:grid}
.mogg-tg-video{display:block;width:100%;max-height:380px;object-fit:contain;background:#000;cursor:pointer}
.mogg-tg-video-fs{all:unset;box-sizing:border-box;cursor:pointer;position:absolute;right:10px;bottom:10px;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;color:#fff;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);transition:background-color .15s ease,transform .1s ease}
.mogg-tg-video-fs:hover{background:rgba(0,0,0,.8);transform:scale(1.06)}
.mogg-tg-video-fs svg{width:17px;height:17px}
.mogg-tg-cover{flex:none;width:96px;height:96px;border-radius:8px;object-fit:cover;background:var(--mh-fill2);box-shadow:0 8px 24px rgba(0,0,0,.35)}
.mogg-tg-cover.none,.mogg-tg-thumb.none{display:grid;place-items:center;color:var(--mh-sub);box-shadow:none}
.mogg-tg-cover.none svg{width:34px;height:34px}
.mogg-tg-thumb.none svg{width:18px;height:18px}
.mogg-tg-now-txt{flex:1;min-width:0}
.mogg-tg-now-txt>b{display:block;font-size:18px;font-weight:800;letter-spacing:-.01em;color:var(--mh-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-now-txt>p{margin:2px 0 0;font-size:13.5px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-now-txt>p.wrap{white-space:normal;line-height:1.45}
.mogg-tg-prog{display:flex;align-items:center;gap:10px;margin-top:12px;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--mh-sub)}
.mogg-tg-prog>span{min-width:30px}
.mogg-tg-prog>span:last-child{text-align:right}
.mogg-tg-bar{position:relative;flex:1;height:4px;border-radius:99px;background:var(--mh-fill3);cursor:pointer}
.mogg-tg-bar::before{content:"";position:absolute;left:0;right:0;top:-8px;bottom:-8px}
.mogg-tg-bar[aria-disabled]{cursor:default}
.mogg-tg-bar>i{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:inherit;background:var(--mh-text);transition:width .5s linear}
.mogg-tg-bar:hover>i{background:var(--mh-accent)}
.mogg-tg-ctl{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:10px;min-width:0}
.mogg-tg-ic{all:unset;box-sizing:border-box;cursor:pointer;flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:var(--mh-sub);transition:color .15s ease,background-color .15s ease,transform .1s ease}
.mogg-tg-ic:hover{color:var(--mh-text);background:var(--mh-fill2)}
.mogg-tg-ic:active{transform:scale(.94)}
.mogg-tg-ic:focus-visible{outline:2px solid var(--mh-accent);outline-offset:1px}
.mogg-tg-ic[disabled]{opacity:.35;cursor:default;background:none;color:var(--mh-sub);transform:none}
.mogg-tg-ic svg{width:18px;height:18px}
.mogg-tg-ic.main{width:38px;height:38px;margin:0 2px;background:var(--mh-text);color:var(--mh-base)}
.mogg-tg-ic.main:hover{background:var(--mh-text);color:var(--mh-base);transform:scale(1.05)}
.mogg-tg-ic.ask{width:auto;padding:0 10px;border-radius:99px;font-size:12px;font-weight:700;color:#fff;background:rgba(226,33,52,.85)}
.mogg-tg-sync{display:inline-flex;align-items:center;gap:7px;margin-left:10px;min-width:0;font-size:12px;font-weight:600;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-sync.ok::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--mh-accent);box-shadow:0 0 0 3px rgba(var(--mh-accent-rgb),.2)}
.mogg-tg-sync.ad,.mogg-tg-sync.unavailable,.mogg-tg-sync.blocked{color:#f5a623}
.mogg-tg-by{max-width:100%;margin-left:auto;padding-left:10px;box-sizing:border-box;font-size:12px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.mogg-tg-quiz{flex-direction:column;align-items:stretch;gap:16px}
.mogg-tg-quiz-h{display:flex;align-items:center;gap:18px;min-width:0}
.mogg-tg-quiz-h .mogg-tg-text{flex:none;align-self:flex-start}
.mogg-tg-quiz .mogg-tg-cover.none{font-size:44px;font-weight:800}
.mogg-tg-quiz .mogg-tg-sync.ok,.mogg-tg-quiz.ready .mogg-tg-sync.loading{display:none}
.mogg-tg-time{height:4px;border-radius:99px;overflow:hidden;background:var(--mh-fill3)}
.mogg-tg-time.reveal{visibility:hidden}
.mogg-tg-time i{display:block;height:100%;border-radius:inherit;background:var(--mh-text);transform-origin:0 50%;animation:mogg-tg-time linear both}
.mogg-tg-time.ready i{background:var(--mh-sub);animation-direction:reverse}
@keyframes mogg-tg-time{to{transform:scaleX(0)}}
.mogg-tg-answers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,max(150px,34%)),1fr));gap:8px}
.mogg-tg-answer{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:14px;min-width:0;min-height:82px;padding:12px 16px;border-radius:10px;background:var(--mh-fill2);color:var(--mh-text);transition:background-color .15s ease,opacity .15s ease}
.mogg-tg-answer:hover{background:var(--mh-fill3)}
.mogg-tg-answer:focus-visible{outline:2px solid var(--mh-accent);outline-offset:2px}
.mogg-tg-answer[disabled]{cursor:default;background:var(--mh-fill2)}
.mogg-tg-answer .k{flex:none;display:grid;place-items:center;width:18px;font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;opacity:.6}
.mogg-tg-answer .k svg{width:18px;height:18px}
.mogg-tg-answer .t{min-width:0}
.mogg-tg-answer b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:15px;font-weight:700;line-height:1.25;overflow-wrap:anywhere}
.mogg-tg-answer .t span{display:block;margin-top:2px;font-size:12.5px;line-height:1.3;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-answer.dim{opacity:.4}
.mogg-tg-answer.mine{box-shadow:inset 0 0 0 2px var(--mh-text)}
.mogg-tg-answer.right{background:var(--mh-accent);color:var(--mh-on-accent)}
.mogg-tg-answer.wrong{background:rgba(226,33,52,.85);color:#fff}
.mogg-tg-answer.right .k,.mogg-tg-answer.wrong .k{opacity:1}
.mogg-tg-plus{display:grid;font-size:12.5px;font-weight:700;color:var(--mh-accent)}
.mogg-tg-plus svg{width:15px;height:15px}
.mogg-tg-points{font-size:13.5px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--mh-text)}
.mogg-tg-quiz-go{display:flex;flex-wrap:wrap;gap:8px}
.mogg-tg-quiz-go .mogg-btn{height:38px}
.mogg-tg-hint+.mogg-tg-quiz-go{margin-top:12px}
.mogg-input.mogg-tg-select{flex:0 1 320px;min-width:0;width:auto;margin:0;line-height:38px;padding-right:34px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a8a8a' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 10l5 5 5-5'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:18px}
.mogg-tg-select option{background-color:var(--mh-base);color:var(--mh-text)}
@media (max-width:860px),(max-height:680px){
.mogg-tg-quiz{gap:12px}
.mogg-tg-quiz .mogg-tg-cover{width:56px;height:56px}
.mogg-tg-quiz .mogg-tg-cover.none{font-size:28px}
.mogg-tg-answer{min-height:62px;padding:8px 12px;gap:10px}
.mogg-tg-answer b{font-size:14px}
}
@media (prefers-reduced-motion:reduce){.mogg-tg-time i{animation-timing-function:steps(20)}}

.mogg-tg-sec-h{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px}
.mogg-tg-sec-h h3{margin:0;font-size:16px;font-weight:800;color:var(--mh-text)}
.mogg-tg-sec-h h3 span{margin-left:8px;font-size:12px;font-weight:700;color:var(--mh-sub)}
.mogg-tg-text{all:unset;cursor:pointer;font-size:12.5px;font-weight:700;color:var(--mh-sub)}
.mogg-tg-text:hover{color:var(--mh-text);text-decoration:underline}
.mogg-tg-text .i{display:inline-grid;vertical-align:-3px;margin-right:5px}
.mogg-tg-text .i svg{width:15px;height:15px}
.mogg-tg-sec-acts{display:flex;align-items:center;gap:16px}
.mogg-tg-root.drop .mogg-tg{outline:2px dashed var(--mh-accent);outline-offset:8px;border-radius:14px}
.mogg-tg-text.ask,.mogg-tg-text.ask:hover{padding:4px 10px;border-radius:99px;color:#fff;background:rgba(226,33,52,.85);text-decoration:none}
.mogg-tg-list{list-style:none;margin:0;padding:0}
.mogg-tg-row{display:grid;grid-template-columns:22px 40px minmax(0,1fr) auto 94px;align-items:center;gap:12px;padding:6px 8px;border-radius:8px}
.mogg-tg-row:hover{background:var(--mh-fill2)}
.mogg-tg-n{font-size:12.5px;color:var(--mh-sub);text-align:right;font-variant-numeric:tabular-nums}
.mogg-tg-thumb{width:40px;height:40px;border-radius:4px;object-fit:cover;background:var(--mh-fill2)}
.mogg-tg-row-txt{min-width:0}
.mogg-tg-row-txt b{display:block;font-size:14px;font-weight:600;color:var(--mh-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-row-txt span{display:block;font-size:12.5px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-who{max-width:120px;font-size:12px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-acts{display:flex;justify-content:flex-end;gap:2px;opacity:0;transition:opacity .15s ease}
.mogg-tg-row:hover .mogg-tg-acts,.mogg-tg-person:hover .mogg-tg-acts,.mogg-tg-acts:focus-within{opacity:1}
.mogg-tg-acts .mogg-tg-ic{width:28px;height:28px}
.mogg-tg-acts .mogg-tg-ic svg{width:15px;height:15px}
.mogg-tg-empty{margin:0;padding:14px 16px;border-radius:10px;background:var(--mh-fill);font-size:13px;line-height:1.45;color:var(--mh-sub)}
.mogg-tg-ctx{margin-top:14px}
.mogg-tg-ctx-h{padding:0 8px 6px;font-size:12.5px;color:var(--mh-sub)}
.mogg-tg-ctx-h b{font-weight:700;color:var(--mh-text)}
.mogg-tg-list.dim .mogg-tg-row{opacity:.72}
.mogg-tg-row.head{cursor:pointer}
.mogg-tg-row.head:focus-visible{outline:2px solid var(--mh-accent);outline-offset:-2px}
.mogg-tg-n.chev{display:grid;justify-items:end;color:var(--mh-sub)}
.mogg-tg-n.chev svg{width:16px;height:16px;transition:transform .15s ease}
.mogg-tg-grp.open .mogg-tg-n.chev svg{transform:rotate(90deg)}
.mogg-tg-row.head:hover .mogg-tg-n.chev{color:var(--mh-text)}
.mogg-tg-list.sub{margin:2px 0 6px 22px;padding-left:12px;border-left:2px solid var(--mh-fill2)}
@media (prefers-reduced-motion:reduce){.mogg-tg-n.chev svg{transition:none}}
.mogg-tg-more{margin:0;padding:4px 8px 0 42px;font-size:12px;color:var(--mh-sub)}

.mogg-tg-people{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:6px}
.mogg-tg-person{display:flex;align-items:center;gap:10px;min-height:46px;padding:8px 10px;border-radius:10px;background:var(--mh-fill)}
.mogg-tg-person.off{opacity:.5}
.mogg-tg-person>b{flex:1;min-width:0;font-size:13.5px;font-weight:600;color:var(--mh-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tg-crown{display:grid;color:#f5c518}
.mogg-tg-crown svg{width:15px;height:15px}
.mogg-tg-away{font-size:11.5px;color:var(--mh-sub)}
.mogg-tg-set{display:flex;align-items:center;gap:12px;margin-top:12px;font-size:13.5px;color:var(--mh-text)}
.mogg-tg p.mogg-tg-hint{margin:10px 0 0;font-size:12.5px;color:var(--mh-sub)}
@media (max-width:640px){.mogg-tg-who{display:none}.mogg-tg-row{grid-template-columns:22px 40px minmax(0,1fr) 94px}.mogg-tg-cover{width:72px;height:72px}}
`;

  /* ------------------------------------------------------------------ */
  /* Start                                                               */
  /* ------------------------------------------------------------------ */

  // Smart Skip and other add-ons call the player too: they ask first.
  M.together = {
    active: () => T.status !== "idle",
    live: () => T.status === "live",
    status: () => T.status,
    sync: () => T.sync,
    room: () => T.room,
    create,
    join: (code) => join(code),
    leave,
    open: () => M.hub.open("together"),
  };

  async function start() {
    for (let i = 0; i < 120 && !api(); i++) await M.sleep(500);
    const S = spice();
    if (S && S.Player && typeof S.Player.addEventListener === "function") {
      S.Player.addEventListener("onplaypause", nudge);
      S.Player.addEventListener("songchange", nudge);
    }
    setInterval(badge, 3000);
    (async () => { for (let i = 0; i < 60 && !addMenu(); i++) await M.sleep(1000); })(); // Spicetify may add its menu API a little later
    // An invite link counts first, then last time's lobby after a restart.
    const H = router();
    if (H && typeof H.listen === "function") { try { H.listen(() => setTimeout(followLink, 0)); } catch (e) { warn("links", e); } }
    const saved = readJSON(LOBBY_KEY);
    if (followLink()) return;
    if (saved && normCode(saved.code) && Date.now() - (saved.at || 0) < REJOIN_MS && serverURL()) join(saved.code, true);
    else if (saved) writeJSON(LOBBY_KEY, null);
  }

  // A build without a lobby server has nothing to offer here: no tab.
  if (serverURL()) {
    M.hub.addTab({
      id: "together",
      label: "Together",
      sub: "Listen with friends: same song, same second. No Premium needed.",
      before: "config",
      aliases: ["lobby", "jam"],
      render: renderTab,
    });
    M.style("together", CSS);
    start();
  }
})();
