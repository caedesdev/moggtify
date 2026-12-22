/*!
 * Moggtify – Listen together
 * Everyone in a lobby hears the same song at the same moment, each in their
 * own Spotify (Free works on desktop). A small lobby server only keeps what's
 * on, where it is and what comes next in step: Spotify's music never leaves
 * anyone's PC. Your own audio files can play for the lobby too: they go to
 * the others through the lobby server, which passes them on and keeps nothing.
 *
 * While you're in a lobby, Spotify's own buttons steer the lobby: clicking a
 * song plays it for everyone, "Add to queue" adds to the lobby's queue, and
 * pause, skip and seek go to everyone (if the host lets guests do that).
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
  const PROTOCOL = 2; // 2: plays files
  const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const TRACK = /^spotify:track:[A-Za-z0-9]{22}$/;
  const ORIGIN = { featureIdentifier: "moggtify_together", referrerIdentifier: "moggtify" };
  const DRIFT = 1200;      // ms apart before we jump to where everyone is
  const SEEK_GAP = 3000;   // ms between two such jumps
  const LEAD = 150;        // ms head start for a song that still has to load
  const END_GUARD = 350;   // stop this close to the end, so Spotify's autoplay can't cut in
  const REJOIN_MS = 6 * 3600 * 1000;
  const MAX_ADD = 150;
  const CONTEXT_MAX = 100;
  const FILE = /^moggtify:file:([A-Za-z0-9]{12,32})$/;
  const FILE_MAX = 40 * 1024 * 1024; // the lobby server takes no bigger file
  const PIECE = 128 * 1024;          // files travel in pieces this big
  const WINDOW = 16;                 // pieces on their way, per send
  const RATE = 10 * 1024 * 1024;     // bytes a second you send at most: the lobby server refuses more than 12 MB
  const BURST = 20 * 1024 * 1024;    // …after a first burst this big (the server allows 24 MB)
  const ACK_EVERY = 4;               // a download confirms every few pieces
  const AUDIO_TYPES = "audio/*,.mp3,.m4a,.aac,.ogg,.oga,.opus,.wav,.flac,.webm";
  const AUDIO_EXT = /\.(mp3|m4a|aac|mp4|ogg|oga|opus|wav|flac|webm)$/i;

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
  function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } }
  function writeJSON(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  const toast = (m, ms) => { if (m) M.toast(m, ms); };
  const strip = (t) => ({ uri: t.uri, name: t.name || "", artists: t.artists || "", image: t.image || "", duration: t.duration || 0 });
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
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
    return uris.filter((u) => TRACK.test(u)).map((u) => cache.get(u) || { uri: u, name: "", artists: "", image: "", duration: 0 });
  }

  function typeOf(uri) {
    uri = String(uri || "");
    if (TRACK.test(uri)) return "track";
    if (/^spotify:album:[A-Za-z0-9]{22}$/.test(uri)) return "album";
    if (/^spotify:(user:[^:]+:)?playlist:[A-Za-z0-9]{22}$/.test(uri)) return "playlist";
    if (/^spotify:(collection(:tracks)?|user:[^:]+:collection)$/.test(uri)) return "liked";
    if (/^spotify:artist:[A-Za-z0-9]{22}$/.test(uri)) return "artist";
    return "";
  }
  function rows(items, cover) {
    const out = [];
    for (const it of Array.isArray(items) ? items : []) {
      if (!playable(it)) continue;
      const t = remember(toTrack(it, cover));
      if (t) out.push(Object.assign({}, t, { uid: it.uid || (it.track && it.track.uid) || "" }));
    }
    return out;
  }
  // The songs of a playlist, album, artist (top songs) or Liked Songs, with
  // the list's name and cover.
  async function listOf(uri, opts = {}) {
    const P = (spice() || {}).Platform || {};
    const offset = opts.offset || 0, limit = opts.limit || MAX_ADD;
    switch (typeOf(uri)) {
      case "playlist": {
        const r = await P.PlaylistAPI.getContents(uri, { offset, limit });
        let name = "", image = "";
        try { const m = await P.PlaylistAPI.getMetadata(uri); name = m && m.name; image = pickImage(m && m.images); } catch (_) {}
        return { name: name || "Playlist", image, tracks: rows(r && r.items) };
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
        return { name: "Liked Songs", image: "", tracks: rows(r && r.items) };
      }
      case "artist": {
        const a = ((await gql("queryArtistOverview", { uri, locale: "", includePrerelease: false })) || {}).artistUnion || {};
        const top = (a.discography && a.discography.topTracks && a.discography.topTracks.items) || [];
        const image = pickImage(a.visuals && a.visuals.avatarImage && a.visuals.avatarImage.sources);
        return { name: ((a.profile && a.profile.name) || "Artist") + " · Top songs", image, tracks: rows(top) };
      }
      case "track":
        return { name: "", image: "", tracks: (await lookup([uri])).filter((t) => t.name) };
      default:
        return { name: "", image: "", tracks: [] };
    }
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
  };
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

  const isHost = () => !!T.room && T.room.host === T.you;
  const canControl = () => !!T.room && (isHost() || !!(T.room.settings && T.room.settings.guestsControl));
  const serverNow = () => Date.now() + offset;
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
    const c = normCode(code);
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
    toast("You left the lobby");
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
        toast(said + (d ? " · " + d + " didn't fit" : ""));
        break;
      }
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
    welcomed = true; retries = 0;
    T.you = String(m.you || "");
    T.status = "live";
    T.note = "";
    T.files = Array.isArray(m.features) && m.features.includes("files");
    resetTransfers(); // what was on its way when the line dropped is lost: asked for again
    // Clock: a few quick pings now, then one every 15 seconds.
    samples = []; clockReady = false; lastPing = 0; lastPong = Date.now();
    [0, 350, 900, 1700].forEach((ms) => setTimeout(ping, ms));
    clearInterval(pingTimer); pingTimer = setInterval(heartbeat, 15000);
    setTimeout(() => { if (!clockReady) { clockReady = true; sync(); } }, 2000);
    engage();
    setRoom(m.state, true);
    dropStale();
    T.code = (T.room && T.room.code) || T.code;
    writeJSON(LOBBY_KEY, { code: T.code, at: Date.now() });
    clearInterval(loopTimer); loopTimer = setInterval(() => sync(), 1000);
    if (fresh) {
      if (creating) {
        toast("Lobby " + fmtCode(T.code) + " is open: share the code", 3500);
        setTimeout(adoptLocal, 400); // what you were listening to keeps going, now for everyone
      } else toast((rejoining ? "Back in lobby " : "You're in lobby ") + fmtCode(T.code));
    }
    creating = false; rejoining = false;
  }

  function setRoom(s, welcome) {
    if (!s || typeof s !== "object" || !Array.isArray(s.members)) return;
    const prev = T.room;
    if (!s.lists) { s.queue = prev ? prev.queue : []; s.context = prev ? prev.context : null; s.groups = prev ? prev.groups : {}; }
    s.queue = Array.isArray(s.queue) ? s.queue : [];
    s.groups = s.groups && typeof s.groups === "object" ? s.groups : {};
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
    emit();
  }

  function announce(a, b) {
    const before = new Set(a.members.map((m) => m.id));
    const after = new Set(b.members.map((m) => m.id));
    for (const m of b.members) if (!before.has(m.id) && m.id !== T.you) toast(m.name + " joined the lobby");
    for (const m of a.members) if (!after.has(m.id) && m.id !== T.you) toast(m.name + " left the lobby");
    if (b.host === T.you && a.host !== T.you) toast("You're the host now");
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
    toast(ERRORS[c] || "");
  }

  const CLOSE = { 4000: "elsewhere", 4400: "bad_key", 4403: "kicked", 4404: "not_found", 4409: "full", 4410: "closed", 4503: "busy" };
  function onClosed(code) {
    ws = null;
    if (CLOSE[code]) { end(CLOSE[code]); return; }
    if (T.status === "idle") return;
    if (!welcomed && retries >= 2) { end(rejoining ? "expired_offline" : "offline"); return; }
    // Dropped: try again. The lobby keeps your spot for two minutes.
    clearInterval(pingTimer); clearInterval(loopTimer); clearTimeout(endTimer);
    if (welcomed) T.status = "reconnecting";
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
    clearInterval(pingTimer); clearInterval(loopTimer); clearTimeout(endTimer); clearTimeout(retryTimer); clearTimeout(connectTimer);
    const sock = ws;
    ws = null;
    if (sock) { try { sock.close(1000, "bye"); } catch (_) {} }
    disengage();
    Object.assign(T, { status: "idle", room: null, you: "", code: "", sync: "", note: NOTES[reason] || "" });
    clearTimeout(armed && armed.timer); armed = null;
    welcomed = false; creating = false; rejoining = false; hold = false; pending = null; adopt = null; lastQid = null; settle = null; lastMenu = null; adds.length = 0; openGroups.clear();
    failed.clear(); told.clear();
    resetTransfers();
    dropAudio();
    for (const url of have.values()) URL.revokeObjectURL(url);
    have.clear(); mine.clear(); missing.clear();
    recent.length = 0; T.files = false; readyFor = null; blocked = false;
    if (reason !== "expired_offline") writeJSON(LOBBY_KEY, null);
    if (wasIn && (reason === "kicked" || reason === "closed")) toast(T.note, 4000);
    emit();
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
    if (!st) return null;
    const item = st.item || null;
    const paused = !!st.isPaused || !item;
    const base = Number(st.positionAsOfTimestamp) || 0;
    const pos = paused ? base : base + Math.max(0, Date.now() - (Number(st.timestamp) || Date.now()));
    const d = (item && item.duration && (item.duration.milliseconds || item.duration.totalMilliseconds)) || Number(st.duration) || 0;
    return { item, uri: (item && item.uri) || "", paused, pos: Math.max(0, pos), duration: d, ad: isAd(item), buffering: !!st.isBuffering, shuffle: !!st.shuffle };
  }

  // While you're in a lobby, Spotify's own play, pause, skip, seek and "Add to
  // queue" (also dragging songs into the queue) go to the lobby. The originals
  // stay at hand for what we do ourselves.
  const PATCH = ["play", "pause", "resume", "skipToNext", "skipToPrevious", "skipTo", "seekTo", "seekBy", "addToQueue", "insertIntoQueue"];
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
    patched = { api: a, saved, orig };
    return true;
  }
  function disengage() {
    if (!patched) return;
    const { api: a, saved } = patched;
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
    if (!steering()) return call(n, ...args);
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
        case "seekTo": return isFile(T.room.now) ? done() : onSeek(Number(args[0])); // Spotify's bar shows its own song, not the file
        case "seekBy": return isFile(T.room.now) ? fileSeek(expected(T.room) + Number(args[0])) : onSeek((L ? L.pos : 0) + Number(args[0]));
      }
    } catch (e) { warn(n, e); }
    return call(n, ...args);
  }
  const done = () => Promise.resolve();
  function deny() { toast("Only the host controls playback in this lobby"); return done(); }

  function onPause() {
    if (!T.room.now) return call("pause");
    if (!canControl()) {
      // Guests can still take a break: just for them, the lobby goes on.
      hold = true;
      call("pause");
      T.sync = "hold";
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
    if (!r.now) {
      // Nothing on in the lobby: what you start becomes everyone's.
      const res = call("resume");
      if (canControl()) setTimeout(adoptLocal, 500);
      return res || done();
    }
    if (isFile(r.now)) {
      if (blocked) { unblock(); return done(); }
      // Spotify's own button shows play while a file plays: it's play and pause for the file.
      if (!r.play.paused) return onPause();
      if (!canControl()) return deny();
      command({ type: "resume" });
      return done();
    }
    if (!canControl()) return deny();
    if (r.play.paused) { call("resume"); command({ type: "resume" }); } else sync(true);
    return done();
  }
  function onNext() { if (!canControl()) return deny(); command({ type: "next" }); return done(); }
  function onPrev() { if (!canControl()) return deny(); command({ type: "prev" }); return done(); }
  function onSeek(ms) {
    if (!Number.isFinite(ms)) return done();
    const pos = Math.max(0, Math.round(ms));
    if (!T.room.now) return call("seekTo", pos);
    if (!canControl()) return deny();
    lastSeek = Date.now();
    call("seekTo", pos);
    command({ type: "seek", pos });
    return done();
  }
  function onSkipTo(item) {
    const uri = item && (item.uri || (item.track && item.track.uri));
    return TRACK.test(uri || "") ? onPlay({ uri }, ORIGIN, {}) : call("skipTo", item);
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
    if (type === "track") return one(uri);
    if (!type) return TRACK.test(skip.uri || "") ? one(skip.uri) : null;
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
      list = await listOf(uri, { offset: 0, limit: paged ? 500 : 100 });
      at = picked ? list.tracks.findIndex(want) : 0;
      if (at < 0 && skip.uid && skip.uri) at = list.tracks.findIndex((t) => t.uri === skip.uri);
    }
    if (at < 0 || !list.tracks[at]) return TRACK.test(skip.uri || "") ? one(skip.uri) : null;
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
      adopt = { until: Date.now() + 12000, from: (local() || {}).uri || "" };
      return call("play", context, origins, options);
    }
    if (!canControl()) {
      sendAdd([r.track], null, "Only the host picks what plays, so it's in the queue");
      return;
    }
    const msg = { type: "play", track: r.track };
    if (r.fromList) msg.context = r.context; // null clears the old list
    command(msg);
  }

  // One add for the lobby. `from` names the playlist or album the songs came
  // from: the lobby shows them as one entry that opens up, not as a long list.
  function sendAdd(tracks, from, note) {
    if (!tracks.length) { toast("Couldn't add that: no songs found"); return false; }
    const msg = { type: "add", tracks: tracks.slice(0, MAX_ADD) };
    if (from && from.name && msg.tracks.length > 1) msg.from = { uri: from.uri || "", name: from.name, image: from.image || "" };
    if (!command(msg)) return false;
    adds.push({ note: note || "", name: msg.from ? msg.from.name : "" });
    return true;
  }

  // Songs, and whole playlists, albums or artists ("Add to lobby").
  async function addUris(uris) {
    if (!uris.length) return;
    const lists = uris.filter((u) => typeOf(u) && typeOf(u) !== "track");
    const songs = uris.filter((u) => TRACK.test(u));
    if (lists.length || songs.length > 10) toast("Adding to the lobby …", 1500);
    try {
      for (const u of lists.slice(0, 5)) {
        try {
          const list = await listOf(u, { limit: MAX_ADD });
          sendAdd(list.tracks.map(strip), { uri: u, name: list.name, image: list.image });
        } catch (e) { warn("list", u, e); toast("Couldn't add that"); }
      }
      if (songs.length) {
        const tracks = (await lookup(songs.slice(0, MAX_ADD))).map(strip);
        sendAdd(tracks, loose(tracks));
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
    const uris = uriList(items).filter((u) => TRACK.test(u));
    if (!uris.length) { toast("That can't be played in a lobby"); return; }
    const menu = lastMenu && Date.now() - lastMenu.at < 120000 ? lastMenu : null;
    const src = menu && menu.uris.length === 1 && typeOf(menu.uris[0]) && typeOf(menu.uris[0]) !== "track" ? menu.uris[0] : "";
    if (src && uris.length > 1) {
      if (uris.length > 10) toast("Adding to the lobby …", 1500);
      try {
        const list = await listOf(src, { limit: MAX_ADD });
        const known = new Map(list.tracks.map((t) => [t.uri, t]));
        if (uris.filter((u) => known.has(u)).length >= uris.length * 0.8) {
          lastMenu = null;
          const missing = new Map((await lookup(uris.filter((u) => !known.has(u)))).map((t) => [t.uri, t]));
          const tracks = uris.map((u) => known.get(u) || missing.get(u)).filter(Boolean).map(strip);
          sendAdd(tracks, { uri: src, name: list.name, image: list.image });
          return;
        }
      } catch (e) { warn("list", src, e); }
    }
    return addUris(uris);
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
        return steering() && list.some((u) => typeOf(u));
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
    if (!L || L.ad || L.paused || !TRACK.test(L.uri)) return false;
    const t = toTrack(L.item);
    return !!t && send({ type: "play", track: strip(t), pos: Math.round(L.pos) });
  }

  function setSync(s) { if (T.sync !== s) { T.sync = s; emit("sync"); } }

  function sync(force) {
    clearTimeout(endTimer);
    if (!steering() || !clockReady) return;
    if (!patched) engage();
    fileSync();
    const L = local();
    const fileOn = isFile(T.room.now);
    if (!fileOn) stopFile();
    if (L && L.ad) { stopFile(); setSync("ad"); return; } // ads play out, the file waits
    if (fileOn) { setSync(enforceFile(T.room, L)); return; }
    if (!L) return;
    if (adopt) {
      if (Date.now() < adopt.until) { follow(L); setSync("loading"); return; }
      adopt = null;
    }
    setSync(enforce(T.room, L, force));
  }

  // Something we couldn't read started here: once its first song is on, it's
  // the lobby's song.
  function follow(L) {
    if (!L.uri || L.uri === adopt.from || !TRACK.test(L.uri)) return;
    adopt = null;
    if (T.room.now && T.room.now.uri === L.uri) return;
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
        toast("“" + now.name + "” can't play for you. You'll be back with the next song", 4500);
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
  // Add an audio file from your PC and it plays for the whole lobby. It
  // stays on your PC: whoever needs it asks for it and gets it from you, in
  // pieces, through the lobby server, which passes them on and keeps nothing.
  // The others keep it in memory only, while it's on or coming up. A file
  // that comes on waits until everyone has loaded it, then starts for all
  // at the same moment. Spotify itself is paused meanwhile.

  const isFile = (t) => !!t && FILE.test(t.uri || "");
  const fidOf = (t) => { const m = FILE.exec((t && t.uri) || ""); return m ? m[1] : ""; };
  const mine = new Map();    // fid -> File: what you added (it stays on your PC)
  const have = new Map();    // fid -> object URL: ready to play here
  const loading = new Map(); // fid -> a download: { by, size, of, type, parts, got, bytes, at, acked, asked, drawn }
  const missing = new Map(); // fid -> { why: "gone" | "away", at }: couldn't be had
  const sends = [];          // { fid, file, of, next, to: Map(member -> { acked, at }) }
  const asks = new Map();    // fid -> { to: Set, timer }: asks a moment apart get the same pieces
  const recent = [];         // files that were on lately (for "previous")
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

  // Title and artist: from the file's tags (MP3, FLAC), else from its name
  // ("Artist - Title.mp3").
  function fromName(name) {
    const base = String(name || "").replace(/\.[^.]+$/, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
    return m ? { artist: m[1], title: m[2] } : { artist: "", title: base };
  }
  function tagText(b) {
    if (!b.length) return "";
    const enc = b[0], data = b.subarray(1);
    const label = enc === 0 ? "latin1" : enc === 2 ? "utf-16be" : enc === 1 ? (data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-16le") : "utf-8";
    try { return new TextDecoder(label).decode(data).replace(/^\ufeff/, "").split("\0").map((x) => x.trim()).filter(Boolean).join(", "); } catch (_) { return ""; }
  }
  function vorbisTags(b, out) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let i = 4 + dv.getUint32(0, true);
    const n = dv.getUint32(i, true);
    i += 4;
    for (let k = 0; k < n && i + 4 <= b.length; k++) {
      const len = dv.getUint32(i, true);
      const line = new TextDecoder().decode(b.subarray(i + 4, i + 4 + len));
      i += 4 + len;
      const eq = line.indexOf("=");
      const key = line.slice(0, eq).toUpperCase(), val = line.slice(eq + 1).trim();
      if (eq > 0 && key === "TITLE" && !out.title) out.title = val;
      if (eq > 0 && key === "ARTIST" && !out.artist) out.artist = val;
    }
  }
  async function readTags(file) {
    const out = { title: "", artist: "" };
    try {
      const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
      const ascii = (b, a, n) => String.fromCharCode(...b.subarray(a, a + n));
      const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
      const safe = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127);
      if (ascii(head, 0, 3) === "ID3" && (head[3] === 3 || head[3] === 4)) {
        const v4 = head[3] === 4;
        const tag = new Uint8Array(await file.slice(10, 10 + Math.min(safe(head, 6), 512 * 1024)).arrayBuffer());
        let i = head[5] & 0x40 ? (v4 ? safe(tag, 0) : u32(tag, 0) + 4) : 0; // skip an extended header
        while (i + 10 <= tag.length && !(out.title && out.artist)) {
          const id = ascii(tag, i, 4);
          if (!/^[A-Z0-9]{4}$/.test(id)) break;
          const size = v4 ? safe(tag, i + 4) : u32(tag, i + 4);
          const body = tag.subarray(i + 10, i + 10 + size);
          if (id === "TIT2" && !out.title) out.title = tagText(body);
          if (id === "TPE1" && !out.artist) out.artist = tagText(body);
          i += 10 + size;
        }
      } else if (ascii(head, 0, 4) === "fLaC") {
        const b = new Uint8Array(await file.slice(4, 4 + 512 * 1024).arrayBuffer());
        for (let i = 0; i + 4 <= b.length;) {
          const last = b[i] & 128, type = b[i] & 127, size = (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
          if (type === 4) { vorbisTags(b.subarray(i + 4, i + 4 + size), out); break; }
          if (last) break;
          i += 4 + size;
        }
      }
    } catch (_) {} // no tags then: the file name it is
    return out;
  }

  // Can Spotify play it here, and how long is it (ms, 0 if not)?
  function probe(url) {
    return new Promise((resolve) => {
      const a = new Audio();
      let over = false;
      const finish = (ms) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        a.removeAttribute("src");
        try { a.load(); } catch (_) {}
        resolve(ms);
      };
      const timer = setTimeout(() => finish(0), 10000);
      a.preload = "metadata";
      a.onloadedmetadata = () => finish(Number.isFinite(a.duration) ? a.duration * 1000 : 0);
      a.onerror = () => finish(0);
      a.src = url;
    });
  }

  async function addFiles(list) {
    if (!steering()) return;
    if (!T.files) { toast("This lobby can't play files yet"); return; }
    const files = Array.from(list || []).filter((f) => f && (/^audio\//i.test(f.type || "") || AUDIO_EXT.test(f.name || "")));
    if (!files.length) { toast("That's not an audio file. MP3, M4A, OGG, WAV and FLAC work.", 3500); return; }
    if (files.length > 1) toast("Adding " + Math.min(files.length, 20) + " files …", 1500);
    const tracks = [];
    for (const f of files.slice(0, 20)) {
      if (f.size > FILE_MAX) { toast("“" + f.name + "” is too big: 40 MB at most", 3500); continue; }
      const url = URL.createObjectURL(f);
      const ms = await probe(url);
      if (!(ms >= 1000)) { URL.revokeObjectURL(url); toast("“" + f.name + "” can't be played here", 3500); continue; }
      const tags = await readTags(f), named = fromName(f.name);
      const fid = newFid();
      mine.set(fid, f);
      have.set(fid, url);
      tracks.push({
        uri: "moggtify:file:" + fid,
        name: (tags.title || named.title || "Audio file").slice(0, 120),
        artists: (tags.artist || named.artist || "").slice(0, 120),
        image: "",
        duration: Math.round(ms),
        size: f.size,
      });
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

  // After a restart your queued files are no longer at hand: they leave the
  // queue. One that's on plays out for whoever has it already.
  function dropStale() {
    const r = T.room;
    if (!r || !T.files) return;
    for (const t of r.queue) if (t.by === T.you && isFile(t) && !mine.has(fidOf(t))) send({ type: "remove", qid: t.qid });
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
  function startSend(fid, to, at) {
    const file = mine.get(fid);
    if (!file || !to.length) return;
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
          try { body = new Uint8Array(await s.file.slice(at, Math.min(s.file.size, at + PIECE)).arrayBuffer()); } catch (e) { unreadable(s, e); continue; }
          if (ws !== sock || !s.to.size || !sends.includes(s)) continue;
          sock.send(makePiece({ fid: s.fid, to: Array.from(s.to.keys()), seq: s.next, of: s.of, size: s.file.size, type: s.file.type || "" }, body));
          tokens -= body.length;
          s.next++;
          more = true;
        }
      }
    } finally { pumping = false; }
  }
  // Moved or deleted on your PC: nobody can get it now.
  function unreadable(s, e) {
    warn("file", e);
    if (sends.includes(s)) sends.splice(sends.indexOf(s), 1);
    for (const id of s.to.keys()) send({ type: "nofile", fid: s.fid, to: id });
    if (mine.delete(s.fid)) toast("Couldn't read “" + s.file.name + "” any more. Was it moved?", 4000);
  }

  /* ---- getting the others' files ---- */

  // What to load: the files that are on or come up next (three at most);
  // what to forget: files that aren't on, coming up or just played any more.
  function fileSync() {
    const r = T.room;
    if (!r || !T.files) return;
    const now = Date.now();
    const files = [r.now, ...r.queue].filter(isFile);
    for (const t of files.slice(0, 3)) {
      const fid = fidOf(t);
      if (t.by === T.you || have.has(fid) || loading.has(fid)) continue;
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
    const keep = new Set(files.map(fidOf).concat(recent));
    for (const [fid, url] of have) {
      if (keep.has(fid) || mine.has(fid)) continue;
      if (audio && audio.dataset.fid === fid) dropAudio();
      URL.revokeObjectURL(url);
      have.delete(fid);
    }
    for (const fid of loading.keys()) if (!keep.has(fid)) loading.delete(fid);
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
    have.set(h.fid, URL.createObjectURL(new Blob(d.parts, { type: d.type || "audio/mpeg" })));
    sync();
    emit();
  }
  function onNoFile(m) {
    const fid = String(m.fid || "");
    loading.delete(fid);
    missing.set(fid, { why: m.away ? "away" : "gone", at: Date.now() });
    if (T.room && fidOf(T.room.now) === fid) sync();
    emit();
  }

  /* ---- playing a file ---- */

  function player() {
    if (audio) return audio;
    audio = new Audio();
    audio.preload = "auto";
    audio.addEventListener("canplay", () => { if (steering()) sync(); });
    audio.addEventListener("error", () => {
      const fid = audio.dataset.fid;
      if (!fid || !audio.getAttribute("src")) return;
      warn("can't play the file", audio.error && audio.error.code);
      missing.set(fid, { why: "broken", at: Date.now() }); // this Spotify can't play that kind of file
      dropAudio();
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
    if (!canControl()) return deny();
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
    if (a && a.readyState >= 2 && r.wait && r.wait.qid === now.qid && readyFor !== now.qid && !(r.wait.ready || []).includes(T.you)) {
      readyFor = now.qid;
      send({ type: "ready", qid: now.qid });
    }
    if (hold) { stopFile(); return "hold"; }
    if (!a) {
      stopFile();
      const owner = r.members.find((m) => m.id === now.by);
      return missing.has(fid) || !owner || owner.id === T.you || (!owner.online && !loading.has(fid)) ? "unavailable" : "file";
    }
    if (a.readyState < 2 || a.seeking) return "loading";
    a.volume = volume();
    const exp = expected(r) / 1000, end = (now.duration || a.duration * 1000 || 0) / 1000;
    if (r.play.paused) {
      stopFile();
      if (Math.abs(a.currentTime - exp) > 0.25) a.currentTime = exp;
      return r.wait && r.wait.qid === now.qid ? "waiting" : "ok";
    }
    if (end && exp >= end - 0.1) { stopFile(); return "ok"; }
    if (blocked) return "blocked";
    if (!volTimer) volTimer = setInterval(() => { if (audio && !audio.paused) audio.volume = volume(); }, 300);
    if (a.paused) {
      a.currentTime = exp;
      a.playbackRate = 1;
      const p = a.play();
      if (p && p.catch) p.catch((e) => { if (e && e.name === "NotAllowedError") { blocked = true; setSync("blocked"); } });
      return "loading";
    }
    // In step: far off, jump; a little off, run a touch faster or slower.
    const drift = a.currentTime - exp;
    if (Math.abs(drift) > 0.3) { a.currentTime = exp + 0.03; a.playbackRate = 1; return "loading"; }
    a.playbackRate = Math.abs(drift) > 0.04 ? (drift > 0 ? 0.97 : 1.03) : 1;
    return "ok";
  }

  /* ------------------------------------------------------------------ */
  /* The Together tab                                                    */
  /* ------------------------------------------------------------------ */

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
    if (s !== "file") return SYNC_TEXT[s] || "";
    const t = T.room && T.room.now, d = t && loading.get(fidOf(t)), size = (d && d.size) || (t && t.size) || 0;
    return "Getting the file …" + (d && d.bytes && size ? " " + Math.min(99, Math.floor((d.bytes / size) * 100)) + "%" : "");
  }
  function syncTip(s) {
    const t = T.room && T.room.now;
    if (s === "unavailable" && isFile(t)) {
      const miss = missing.get(fidOf(t));
      if (miss && miss.why === "broken") return "Your Spotify can't play this kind of file.";
      return t.by === T.you ? "Spotify restarted since you added it: add the file again to hear it." : "The listener who added this file is away or left the lobby.";
    }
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
      el("div", { class: "mogg-tg-start" },
        el("div", { class: "mogg-tg-card" },
          el("b", null, "Start a lobby"),
          el("p", null, "You get a code to share with your friends."),
          el("button", { type: "button", class: "mogg-btn primary", disabled: !server || busy, onclick: create }, creating ? "Opening …" : "Start lobby")),
        el("form", { class: "mogg-tg-card", onsubmit: go },
          el("b", null, "Join a lobby"),
          el("p", null, "Got a code from a friend? Enter it here."),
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
          el("b", null, "Nothing playing yet"),
          el("p", { class: "wrap" }, "Click any song in Spotify to play it for everyone, or right-click a song or playlist and choose " + addWord() + "." + (T.files ? " Or play an audio file from your PC." : ""))));
    }
    const can = canControl();
    const by = who(r, t.by);
    const grp = t.g != null && r.groups ? r.groups[t.g] : null;
    const paused = r.play.paused || hold || blocked;
    const file = isFile(t);
    const bar = el("div", {
      class: "mogg-tg-bar", role: "slider", "aria-label": "Song position", "aria-valuemin": "0", "aria-valuemax": String(Math.round((t.duration || 0) / 1000)),
      "aria-disabled": can ? null : "true",
      onclick: (e) => {
        if (!can) { deny(); return; }
        const d = t.duration || 0, rect = bar.getBoundingClientRect();
        if (d && rect.width) control.seek(Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * d));
      },
    }, el("i"));
    return el("section", { class: "mogg-tg-now" },
      cover(t.image, "mogg-tg-cover", file ? IC.file : null),
      el("div", { class: "mogg-tg-now-txt" },
        el("b", { title: t.name }, t.name),
        el("p", null, t.artists || (file ? "Audio file" : "")),
        el("div", { class: "mogg-tg-prog" }, el("span", { class: "mogg-tg-t0" }, fmtTime(expected(r))), bar, el("span", { class: "mogg-tg-t1" }, t.duration ? fmtTime(t.duration) : "")),
        el("div", { class: "mogg-tg-ctl" },
          iconBtn(IC.prev, "Previous", control.prev, { disabled: !can }),
          iconBtn(paused ? IC.play : IC.pause, paused ? "Play" : "Pause", paused ? control.resume : control.pause, { class: "mogg-tg-ic main" }),
          iconBtn(IC.next, "Next", control.next, { disabled: !can }),
          el("span", { class: "mogg-tg-sync" }),
          file ? el("span", { class: "mogg-tg-by" }, t.by === T.you ? "Your file" : by ? "A file from " + by : "A file")
            : grp ? el("span", { class: "mogg-tg-by", title: grp.name }, "From " + grp.name + (by ? " · " + by : ""))
            : by ? el("span", { class: "mogg-tg-by" }, "Added by " + by) : null)));
  }

  function trackRow(r, t, i, acts) {
    return el("li", { class: "mogg-tg-row" },
      el("span", { class: "mogg-tg-n" }, String(i + 1)),
      cover(t.image, "mogg-tg-thumb", isFile(t) ? IC.file : null),
      el("div", { class: "mogg-tg-row-txt" }, el("b", { title: t.name }, t.name), el("span", null, t.artists || (isFile(t) ? "Audio file" : ""))),
      el("span", { class: "mogg-tg-who" }, who(r, t.by)),
      acts ? el("div", { class: "mogg-tg-acts" }, acts) : el("span"));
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
          can || grp.by === T.you ? confirmBtn("grp:" + grp.id, IC.x, "Remove all " + songs.length + " songs", "Remove?", () => command({ type: "remove", g: grp.id })) : null)),
      open ? el("ol", { class: "mogg-tg-list sub" }, songs.map((t, k) => trackRow(r, t, at + k, acts(t)))) : null);
  }

  function queueView(r) {
    const can = canControl(), host = isHost();
    const acts = (t) => [
      can ? iconBtn(IC.play, "Play now", () => command({ type: "play", qid: t.qid })) : null,
      can || t.by === T.you ? iconBtn(IC.x, "Remove", () => command({ type: "remove", qid: t.qid })) : null,
    ];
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
    const c = r.context;
    return el("section", { class: "mogg-tg-sec" },
      el("div", { class: "mogg-tg-sec-h" },
        el("h3", null, "Up next", r.queue.length ? el("span", null, String(r.queue.length)) : null),
        el("div", { class: "mogg-tg-sec-acts" },
          T.files ? el("button", { type: "button", class: "mogg-tg-text", title: "Play an audio file from your PC for everyone. It goes to the others through the lobby server and isn't stored anywhere. You can also drop files here.", onclick: pickFiles }, el("span", { class: "i", html: IC.plus }), "Add a file") : null,
          host && (r.queue.length || c) ? el("button", { type: "button", class: "mogg-tg-text" + (isArmed("clear") ? " ask" : ""), onclick: () => confirmClick("clear", () => command({ type: "clear" })) }, isArmed("clear") ? "Clear everything?" : "Clear all") : null)),
      rows.length
        ? el("ol", { class: "mogg-tg-list" }, rows)
        : el("p", { class: "mogg-tg-empty" }, "The queue is empty. Right-click a song, album or playlist in Spotify and choose " + addWord() + (T.files ? ", or add a file from your PC." : ".")),
      c && c.tracks && c.tracks.length ? el("div", { class: "mogg-tg-ctx" },
        el("div", { class: "mogg-tg-ctx-h" }, "Then from ", el("b", null, c.name), " · " + c.total + (c.total === 1 ? " song" : " songs")),
        el("ol", { class: "mogg-tg-list dim" }, c.tracks.slice(0, 5).map((t, i) => trackRow(r, t, r.queue.length + i, null))),
        c.total > 5 ? el("p", { class: "mogg-tg-more" }, "+ " + (c.total - 5) + " more") : null) : null);
  }

  function peopleView(r) {
    const host = isHost();
    const sw = host ? el("button", {
      type: "button", role: "switch", class: "mogg-switch", "aria-checked": String(!!r.settings.guestsControl), "aria-labelledby": "mogg-tg-ctl-label",
      onclick: () => command({ type: "setting", key: "guestsControl", value: !r.settings.guestsControl }),
    }) : null;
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
      host
        ? el("div", { class: "mogg-tg-set" }, sw, el("span", { id: "mogg-tg-ctl-label" }, "Everyone can play, pause and skip"))
        : el("p", { class: "mogg-tg-hint" }, r.settings.guestsControl ? "Everyone can play, pause and skip." : "Only the host controls playback. You can still add songs to the queue."));
  }

  function lobbyView(r) {
    const online = r.members.filter((m) => m.online);
    return el("div", { class: "mogg-tg" },
      el("section", { class: "mogg-tg-head" },
        el("div", null,
          el("span", { class: "mogg-tg-k" }, T.status === "live" ? "Lobby code" : "Reconnecting …"),
          el("button", { type: "button", class: "mogg-tg-code", title: "Copy the code", onclick: copyCode }, fmtCode(r.code), el("span", { class: "i", html: IC.copy }))),
        el("div", { class: "mogg-tg-faces" },
          el("span", { class: "mogg-tg-stack" }, online.slice(0, 5).map(face)),
          el("span", null, online.length <= 1 ? "Just you so far" : online.length + " listening")),
        el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost mogg-tg-leave", onclick: leave }, el("span", { class: "i", html: IC.leave }), "Leave")),
      nowView(r),
      queueView(r),
      peopleView(r));
  }

  function renderTab() {
    const root = el("div", { class: "mogg-tg-root" });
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
    });
    const progress = () => {
      const r = T.room;
      if (!r || !r.now) return;
      const p = expected(r), d = r.now.duration;
      const t0 = root.querySelector(".mogg-tg-t0"), bar = root.querySelector(".mogg-tg-bar > i");
      if (t0) t0.textContent = fmtTime(p);
      if (bar) bar.style.width = d ? Math.min(100, (p / d) * 100).toFixed(2) + "%" : "0%";
    };
    const syncChip = () => {
      const chip = root.querySelector(".mogg-tg-sync");
      if (!chip) return;
      const s = hold ? "hold" : T.sync;
      chip.className = "mogg-tg-sync " + s;
      chip.textContent = syncText(s);
      chip.title = syncTip(s);
    };
    const draw = (kind) => {
      if (kind === "sync") { syncChip(); return; }
      const focused = document.activeElement === input;
      root.replaceChildren(T.room && (T.status === "live" || T.status === "reconnecting") ? lobbyView(T.room) : idleView(input));
      if (focused) input.focus();
      progress();
      syncChip();
    };
    views.add(draw);
    const timer = setInterval(progress, 500);
    draw();
    return { node: root, dispose() { views.delete(draw); clearInterval(timer); } };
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

.mogg-tg-head{display:flex;align-items:center;gap:18px;flex-wrap:wrap;padding:16px 18px;border-radius:14px;background:linear-gradient(115deg,rgba(var(--mh-accent-rgb),.18),rgba(var(--mh-accent-rgb),.04) 60%,var(--mh-fill));box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.22)}
.mogg-tg-k{display:block;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mh-sub)}
.mogg-tg-code{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:10px;margin-top:2px;border-radius:6px;font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:26px;font-weight:800;letter-spacing:.06em;color:var(--mh-text)}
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
.mogg-tg-ctl{display:flex;align-items:center;gap:4px;margin-top:10px;min-width:0}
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
.mogg-tg-by{margin-left:auto;padding-left:10px;font-size:12px;color:var(--mh-sub);white-space:nowrap}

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
.mogg-tg-row{display:grid;grid-template-columns:22px 40px minmax(0,1fr) auto 64px;align-items:center;gap:12px;padding:6px 8px;border-radius:8px}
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
.mogg-tg-hint{margin:10px 0 0;font-size:12.5px;color:var(--mh-sub)}
@media (max-width:640px){.mogg-tg-who{display:none}.mogg-tg-row{grid-template-columns:22px 40px minmax(0,1fr) 64px}.mogg-tg-cover{width:72px;height:72px}}
`;

  /* ------------------------------------------------------------------ */
  /* Start                                                               */
  /* ------------------------------------------------------------------ */

  // Smart Skip and other add-ons call the player too: they ask first.
  M.together = {
    active: () => T.status !== "idle",
    live: () => T.status === "live",
    status: () => T.status,
    room: () => T.room,
    create,
    join: (code) => join(code),
    leave,
    open: () => M.hub.open("together"),
  };

  async function start() {
    for (let i = 0; i < 120 && !api(); i++) await M.sleep(500);
    const S = spice();
    const nudge = () => { if (T.status === "live") { clearTimeout(kickTimer); kickTimer = setTimeout(() => sync(), 60); } };
    if (S && S.Player && typeof S.Player.addEventListener === "function") {
      S.Player.addEventListener("onplaypause", nudge);
      S.Player.addEventListener("songchange", nudge);
    }
    setInterval(badge, 3000);
    (async () => { for (let i = 0; i < 60 && !addMenu(); i++) await M.sleep(1000); })(); // Spicetify may add its menu API a little later
    // Back into last time's lobby after a restart.
    const saved = readJSON(LOBBY_KEY);
    if (saved && normCode(saved.code) && Date.now() - (saved.at || 0) < REJOIN_MS && serverURL()) join(saved.code, true);
    else if (saved) writeJSON(LOBBY_KEY, null);
  }

  // A build without a lobby server has nothing to offer here: no tab.
  if (serverURL()) {
    M.hub.addTab({
      id: "together",
      label: "Together",
      icon: IC.together,
      sub: "Listen with friends: same song, same second. No Premium needed.",
      before: "config",
      aliases: ["lobby", "jam"],
      render: renderTab,
    });
    M.style("together", CSS);
    start();
  }
})();
