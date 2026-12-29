// Moggtify Together – what a lobby knows and how it changes.
//
// A lobby is one plain object. Every change goes through join(), apply() or
// tick(), so the rules live in one place. Nothing in here talks to
// Cloudflare, which keeps it testable with plain Node (see test/).
//
// Spotify songs never pass through here: every listener plays them in their
// own Spotify. The lobby only shares which song is on, where it is, whether
// it's paused, and what comes next. Listeners can also play their own audio
// files for the lobby: those are passed on from the listener who has the file
// to the others piece by piece (see worker.js) and never stored here.
//
// When nobody picked anything more, the lobby goes on with similar songs. The
// server knows nothing about music: it asks one of the listeners, whose
// Moggtify finds them in Spotify (see plan()).
//
// A lobby can also play a song quiz (quiz.js): then the quiz says which song
// is on, and the lobby's own songs go on after it.

import { QUIZ, makeRounds, pointsFor, publicQuiz } from "./quiz.js";

export const LIMITS = {
  members: 20,
  queue: 150,            // songs added by people
  context: 100,          // "next from <playlist>" after the queue
  history: 20,
  add: 150,              // songs in one add
  name: 40,
  text: 120,
  graceMs: 120_000,      // an offline member keeps their spot (and host role) this long
  idleMs: 24 * 3_600_000, // a lobby nobody touches goes away after this
  maxDuration: 3 * 3_600_000,
  banned: 50,
  fileBytes: 40 * 1024 * 1024, // one audio file
  waitMs: 15_000,        // a file waits this long at most for everyone to load it
  auto: 40,              // similar songs lined up for when nothing else is left
  autoLow: 3,            // with fewer songs left than this, more are looked for
  played: 80,            // the last songs, which don't come again as similar ones
  askMs: 20_000,         // how long a listener may look for similar songs
  undoMs: 15_000,        // removed songs can come back this long
  undos: 8,              // …and so many removals are remembered
};

// Version 2 listeners can play files, version 3 finds similar songs, version 4
// plays along in a quiz.
export const PROTOCOL = 4;
const PLAYS_FILES = 2;
const FINDS_SONGS = 3;
const PLAYS_QUIZ = 4;

export const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
export const CODE_LEN = 6;

export function makeCode(random = Math.random) {
  let s = "";
  for (let i = 0; i < CODE_LEN; i++) s += CODE_CHARS[Math.floor(random() * CODE_CHARS.length) % CODE_CHARS.length];
  return s;
}

// "7k2-p9x", " 7K2P9X " → "7K2P9X"; anything else → "".
export function normCode(v) {
  const s = String(v == null ? "" : v).toUpperCase().replace(/[\s-]/g, "");
  return s.length === CODE_LEN && [...s].every((c) => CODE_CHARS.includes(c)) ? s : "";
}

/* ---- cleaning what clients send ---- */

// Control and invisible characters (zero-width, bidi overrides, …).
const charRange = ([a, b]) => String.fromCharCode(a) + (b > a ? "-" + String.fromCharCode(b) : "");
const INVISIBLE = new RegExp("[" + [[0, 31], [127, 159], [173, 173], [1564, 1564], [8203, 8207], [8232, 8238], [8288, 8303], [65279, 65279]].map(charRange).join("") + "]", "g");

export function cleanText(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(INVISIBLE, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

// Covers and avatars: only Spotify's (and Facebook's, for old avatars) image hosts.
const IMAGE_URL = /^https:\/\/(i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com|[a-z0-9-]+\.spotifycdn\.com|platform-lookaside-fbsbx\.com|scontent[a-z0-9.-]*\.fbcdn\.net)\/[^\s"'<>\\`]*$/i;

export function cleanImage(v) {
  return typeof v === "string" && v.length <= 400 && IMAGE_URL.test(v) ? v : "";
}

const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
const CONTEXT_URI = /^spotify:[A-Za-z0-9:._-]{1,120}$/;
// A listener's own audio file: "moggtify:file:" and a random id.
const FILE_URI = /^moggtify:file:([A-Za-z0-9]{12,32})$/;

export const isTrackUri = (v) => typeof v === "string" && TRACK_URI.test(v);
export const isFileUri = (v) => typeof v === "string" && FILE_URI.test(v);
export const fileIdOf = (uri) => (isFileUri(uri) ? FILE_URI.exec(uri)[1] : "");

// A Spotify song, or (where files are allowed) a listener's audio file.
const NO_NAME = "Unknown song";
export function cleanTrack(t, files = false) {
  if (!t || typeof t !== "object") return null;
  const file = files && isFileUri(t.uri);
  if (!file && !isTrackUri(t.uri)) return null;
  const d = Number(t.duration);
  const out = {
    uri: t.uri,
    name: cleanText(t.name, LIMITS.text) || (file ? "Audio file" : NO_NAME),
    artists: cleanText(t.artists, LIMITS.text),
    image: file ? "" : cleanImage(t.image),
    duration: Number.isFinite(d) && d >= 1000 && d < LIMITS.maxDuration ? Math.round(d) : 0,
  };
  if (file) {
    const size = Number(t.size);
    if (!(Number.isInteger(size) && size > 0 && size <= LIMITS.fileBytes)) return null;
    out.size = size;
  }
  return out;
}
const cleanAny = (t) => cleanTrack(t, true);

// The songs people lined up: the queue, then the list the last song came from.
const upNext = (room) => (room.context ? room.queue.concat(room.context.tracks) : room.queue);

// Who has the file with this id: the listener who added it (while it's on,
// coming up or in the history), or "".
export function fileOwner(room, fid) {
  if (typeof fid !== "string" || !fid) return "";
  const uri = "moggtify:file:" + fid;
  const t = [room.now, ...upNext(room), ...room.history].find((x) => x && x.uri === uri);
  return t ? t.by || "" : "";
}

/* ---- the lobby ---- */

export function createRoom(code, now) {
  return {
    v: 1,
    code,
    created: now,
    touched: now,
    seq: 0,
    nextQid: 1,
    nextMember: 1,
    host: "",
    members: [],        // { id, key, name, avatar, joined, online, offlineAt }
    banned: [],         // keys of people the host removed
    settings: { guestsControl: true, autoplay: true },
    now: null,          // the song that's on: track + { qid, by }
    play: { paused: true, pos: 0, at: now }, // position = pos (+ time since at, unless paused)
    wait: null,         // a file that just came on waits for everyone to load it: { qid, until, ready: [ids] }
    queue: [],
    context: null,      // { uri, name, by, tracks: [...] }
    auto: [],           // similar songs, for when the queue and the list are done; they carry auto: true
    ask: null,          // who is looking for more of them: { id, to, until, seeds, tried: [ids] }
    history: [],
    played: [],         // ids of the last songs
    groups: {},         // a playlist or album added in one go: id -> { id, name, image, uri, by }; its songs carry g: id
    quiz: null,         // the song quiz that's on: { id, by, name, rounds, at, phase, began, until, picks, scores }
    undo: [],           // what was just removed, see keepRemoved()
  };
}

// Lobbies saved by an older server don't have every field yet.
const groupsOf = (room) => room.groups || (room.groups = {});
const autoOf = (room) => room.auto || (room.auto = []);
const playedOf = (room) => room.played || (room.played = []);
const autoplays = (room) => room.settings.autoplay !== false;

function cleanGroup(from) {
  if (!from || typeof from !== "object") return null;
  const name = cleanText(from.name, LIMITS.text);
  if (!name) return null;
  return {
    name,
    image: cleanImage(from.image),
    uri: typeof from.uri === "string" && CONTEXT_URI.test(from.uri) ? from.uri : "",
  };
}

// A group is gone once none of its songs is queued or playing.
function pruneGroups(room) {
  if (!room.groups) return;
  const live = new Set(room.queue.map((t) => t.g));
  if (room.now) live.add(room.now.g);
  for (const k of Object.keys(room.groups)) if (!live.has(Number(k))) delete room.groups[k];
}

// Where the song is at `now`, in ms.
export function position(room, now) {
  if (!room.now) return 0;
  const p = room.play.paused ? room.play.pos : room.play.pos + (now - room.play.at);
  const d = room.now.duration;
  return Math.max(0, Math.round(d ? Math.min(p, d) : p));
}

// `by`: who pressed pause. Without it, the lobby itself stopped (no songs left,
// a file that waits for everyone).
function setPlay(room, now, paused, pos, by) {
  room.play = { paused: !!paused, pos: Math.max(0, Math.round(pos)), at: now, ...(paused && by ? { by } : null) };
}

function touch(room, now) { room.touched = now; }

function pushHistory(room, track) {
  if (!track) return;
  room.history.push(track);
  if (room.history.length > LIMITS.history) room.history.splice(0, room.history.length - LIMITS.history);
}

function startTrack(room, track, now, { history = true } = {}) {
  if (history) pushHistory(room, room.now);
  room.now = track;
  room.wait = null;
  if (track && isTrackUri(track.uri)) {
    const played = playedOf(room);
    played.push(songId(track));
    if (played.length > LIMITS.played) played.splice(0, played.length - LIMITS.played);
  }
  if (track && isFileUri(track.uri)) {
    // Everyone first loads the file, then it starts for all at once.
    setPlay(room, now, true, 0);
    room.wait = { qid: track.qid, until: now + LIMITS.waitMs, ready: [] };
    checkWait(room, now);
  } else setPlay(room, now, false, 0);
}

// A waiting file starts once every listener who can play files is ready, or
// when the wait is over.
function checkWait(room, now) {
  const w = room.wait;
  if (!w) return false;
  if (!room.now || room.now.qid !== w.qid) { room.wait = null; return true; }
  const need = room.members.filter((m) => m.online && (m.v || 1) >= PLAYS_FILES);
  if (now < w.until && need.some((m) => !w.ready.includes(m.id))) return false;
  room.wait = null;
  setPlay(room, now, false, 0);
  return true;
}

// The next song: the queue first, then the list the last song came from, then
// similar songs.
function advance(room, now) {
  let next = room.queue.shift() || null;
  if (!next && room.context) {
    next = room.context.tracks.shift() || null;
    if (!room.context.tracks.length) room.context = null;
  }
  if (!next && autoplays(room)) next = autoOf(room).shift() || null;
  if (next) { startTrack(room, next, now); return true; }
  pushHistory(room, room.now);
  room.now = null;
  setPlay(room, now, true, 0);
  return false;
}

/* ---- similar songs, when nobody picked anything more ---- */

const songId = (t) => t.uri.slice(t.uri.lastIndexOf(":") + 1);

// Which songs the next ones should sound like: the last ones that will have
// played by then, latest first.
function seedsOf(room) {
  return [...room.history, room.now, ...upNext(room)].filter(Boolean).slice(-3).reverse()
    .map((t) => ({ uri: t.uri, name: t.name, artists: t.artists }));
}

const roundOf = (room) => (room.now ? room.now.qid : 0) + " " + (seedsOf(room)[0] || { uri: "" }).uri;

// Someone picked something: the similar songs lined up before don't fit any more.
function dropAuto(room) {
  room.auto = [];
  room.ask = null;
  room.askedFor = "";
}

// Few songs left: one of the listeners looks for similar ones, the host
// first. Whoever doesn't answer in time or finds nothing passes it on to the
// next. Once somebody found some, or nobody did, the next song is soon enough
// to ask again. Runs after every change; true when it changed something itself.
function plan(room, now) {
  const auto = autoOf(room), ask = room.ask || null;
  if (quizOn(room) || !autoplays(room) || upNext(room).length + auto.length >= LIMITS.autoLow) {
    room.ask = null;
    return !!ask;
  }
  const can = (m) => m.online && (m.v || 1) >= FINDS_SONGS;
  if (ask && now < ask.until && room.members.some((m) => m.id === ask.to && can(m))) return false;
  const seeds = seedsOf(room), round = roundOf(room);
  if (!ask && (!seeds.length || room.askedFor === round)) return false;
  const tried = ask ? ask.tried.concat(ask.to) : [];
  const next = room.members.filter((m) => can(m) && !tried.includes(m.id))
    .sort((a, b) => (b.id === room.host) - (a.id === room.host) || a.joined - b.joined)[0];
  room.askedFor = next ? "" : round;
  room.ask = next ? { id: room.nextQid++, to: next.id, until: now + LIMITS.askMs, seeds, tried } : null;
  return !!(next || ask);
}

function cleanContext(room, ctx, by) {
  if (!ctx || typeof ctx !== "object") return null;
  const tracks = (Array.isArray(ctx.tracks) ? ctx.tracks : [])
    .slice(0, LIMITS.context)
    .map(cleanAny)
    .filter(Boolean)
    .map((t) => ({ ...t, qid: room.nextQid++, by }));
  if (!tracks.length) return null;
  return {
    uri: typeof ctx.uri === "string" && CONTEXT_URI.test(ctx.uri) ? ctx.uri : "",
    name: cleanText(ctx.name, LIMITS.text) || "Playlist",
    by,
    tracks,
  };
}

function pickHost(room) {
  const byAge = room.members.slice().sort((a, b) => a.joined - b.joined);
  room.host = ((byAge.find((m) => m.online) || byAge[0]) || {}).id || "";
}

/* ---- the song quiz ---- */

const quizOn = (room) => !!room.quiz && room.quiz.phase !== "done";
const guessing = (room) => !!room.quiz && (room.quiz.phase === "ready" || room.quiz.phase === "guess");
const players = (room) => room.members.filter((m) => m.online && (m.v || 1) >= PLAYS_QUIZ);

// The quiz's song number `at`: paused at first, so everyone has it loaded
// when the guessing starts. Quiz songs aren't songs to go back to.
function quizSong(room, at, now) {
  const q = room.quiz, r = q.rounds[at];
  startTrack(room, { ...r.track, qid: room.nextQid++, by: q.by }, now, { history: at === 0 });
  setPlay(room, now, true, r.start);
  Object.assign(q, { at, phase: "ready", began: now, until: now + QUIZ.readyMs, picks: {} });
  for (const m of players(room)) if (!has(q.scores, m.id)) q.scores[m.id] = 0;
}

// On to the next phase.
function stepQuiz(room, now) {
  const q = room.quiz;
  if (q.phase === "ready") {
    setPlay(room, now, false, room.play.pos);
    Object.assign(q, { phase: "guess", began: now, until: now + QUIZ.guessMs });
  } else if (q.phase === "guess") {
    for (const [id, p] of Object.entries(q.picks)) q.scores[id] = (q.scores[id] || 0) + p.points;
    Object.assign(q, { phase: "reveal", began: now, until: now + QUIZ.revealMs });
  } else if (q.phase === "reveal" && q.at + 1 < q.rounds.length) quizSong(room, q.at + 1, now);
  else endQuiz(room, now);
}

// Nobody has to sit out the time once everyone has picked something.
function checkQuiz(room, now) {
  const q = room.quiz, all = players(room);
  if (q && q.phase === "guess" && all.length && all.every((m) => has(q.picks, m.id))) stepQuiz(room, now);
}

// The song that's on plays on, then it's the queue's turn again. Without a
// single point there's no result to show.
function endQuiz(room, now) {
  const q = room.quiz;
  if (quizOn(room) && room.play.paused) setPlay(room, now, false, room.play.pos);
  room.quiz = quizOn(room) && Object.values(q.scores).some((p) => p > 0)
    ? { ...q, rounds: [], phase: "done", began: now, until: now + QUIZ.resultMs, picks: {} } : null;
}

/* ---- taking back a removal ---- */

const listsOf = (room) => ({ queue: room.queue.slice(), context: room.context && { ...room.context, tracks: room.context.tracks.slice() }, groups: { ...groupsOf(room) } });
const qids = (list) => list.map((t) => t.qid);

// Remembers what somebody removed, and in which order everything was, so it
// can go back to its place even if the queue has moved on by then.
function keepRemoved(room, was, by, now) {
  const here = new Set(qids([...upNext(room), ...(room.now ? [room.now] : [])]));
  const gone = (list) => list.filter((t) => !here.has(t.qid));
  const queue = gone(was.queue), context = was.context && { ...was.context, order: qids(was.context.tracks), tracks: gone(was.context.tracks) };
  const count = queue.length + (context ? context.tracks.length : 0);
  if (!count) return null;
  const u = { id: room.nextQid++, by, until: now + LIMITS.undoMs, queue, order: qids(was.queue), context, groups: was.groups };
  room.undo = [...(room.undo || []), u].slice(-LIMITS.undos);
  return { id: u.id, count };
}

// Every song goes behind the closest one that was before it and is still
// there. If all of those have played by now, it's next.
function putBack(list, order, songs) {
  for (const t of songs) {
    const before = order.slice(0, order.indexOf(t.qid));
    let at = -1;
    while (at < 0 && before.length) { const q = before.pop(); at = list.findIndex((x) => x.qid === q); }
    list.splice(at + 1, 0, t);
  }
}

function undoRemoval(room, u) {
  // A file can't come back once its owner has left.
  const still = (t) => !isFileUri(t.uri) || room.members.some((m) => m.id === t.by);
  const songs = u.queue.filter(still), space = Math.max(0, LIMITS.queue - room.queue.length);
  if (songs.length && !space) return err("queue_full");
  const back = songs.slice(0, space);
  putBack(room.queue, u.order, back);
  for (const t of back) if (t.g != null && !groupsOf(room)[t.g] && u.groups[t.g]) room.groups[t.g] = u.groups[t.g];
  if (u.context) {
    const { order, tracks, ...from } = u.context, rest = tracks.filter(still);
    if (rest.length && !room.context) room.context = { ...from, tracks: [] };
    // Another list may have taken its place: that one stays as it is.
    if (rest.length && room.context.uri === from.uri && room.context.name === from.name) putBack(room.context.tracks, order, rest);
  }
  return null;
}

// Someone leaves for good: their files can't be played any more, so they
// leave the lobby with them.
function removeMember(room, id, now) {
  const i = room.members.findIndex((m) => m.id === id);
  if (i < 0) return false;
  room.members.splice(i, 1);
  if (room.host === id) pickHost(room);
  const theirs = (t) => !!t && t.by === id && isFileUri(t.uri);
  room.queue = room.queue.filter((t) => !theirs(t));
  if (room.context) {
    room.context.tracks = room.context.tracks.filter((t) => !theirs(t));
    if (!room.context.tracks.length) room.context = null;
  }
  room.history = room.history.filter((t) => !theirs(t));
  if (theirs(room.now)) { room.now = null; advance(room, now); }
  checkWait(room, now);
  if (room.quiz) { delete room.quiz.scores[id]; delete room.quiz.picks[id]; }
  checkQuiz(room, now);
  return true;
}

const KEY = /^[A-Za-z0-9_-]{16,64}$/;

// A listener says hello: first time (new member) or again after a reconnect.
export function join(room, hello, now) {
  const key = hello && hello.key;
  if (typeof key !== "string" || !KEY.test(key)) return { error: "bad_key" };
  if (room.banned.includes(key)) return { error: "kicked" };
  let m = room.members.find((x) => x.key === key);
  if (!m) {
    if (room.members.length >= LIMITS.members) return { error: "full" };
    m = { id: "m" + room.nextMember++, key, joined: now, name: "", avatar: "", online: false, offlineAt: 0 };
    room.members.push(m);
  }
  m.name = cleanText(hello.name, LIMITS.name) || "Listener";
  m.avatar = cleanImage(hello.avatar);
  m.v = Math.max(1, Math.min(PROTOCOL, Math.floor(Number(hello.v)) || 1));
  m.online = true;
  m.offlineAt = 0;
  if (!room.host || !room.members.some((x) => x.id === room.host)) room.host = m.id;
  room.askedFor = ""; // someone new to ask for similar songs
  plan(room, now);
  room.seq++;
  touch(room, now);
  return { member: m };
}

// The last connection of a member closed. They keep their spot for a while.
export function setOffline(room, id, now) {
  const m = room.members.find((x) => x.id === id);
  if (!m || !m.online) return false;
  m.online = false;
  m.offlineAt = now;
  checkWait(room, now); // nobody waits for someone who's gone
  checkQuiz(room, now);
  plan(room, now);
  room.seq++;
  return true;
}

const err = (code) => ({ error: code });

export function apply(room, memberId, msg, now) {
  const me = room.members.find((m) => m.id === memberId);
  if (!me) return err("not_member");
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return err("bad_request");
  const isHost = room.host === me.id;
  const control = isHost || room.settings.guestsControl;
  const out = { changed: true, lists: false };
  // A quiz plays its own songs: until it's over nobody else changes what's on.
  if (quizOn(room) && /^(play|pause|resume|seek|prev)$/.test(msg.type)) return err(control ? "quiz" : "not_allowed");
  const was = msg.type === "remove" || msg.type === "clear" ? listsOf(room) : null;

  switch (msg.type) {
    case "add": {
      const tracks = (Array.isArray(msg.tracks) ? msg.tracks : []).slice(0, LIMITS.add).map(cleanAny).filter(Boolean);
      if (!tracks.length) return err("no_tracks");
      const space = LIMITS.queue - room.queue.length;
      if (space <= 0) return err("queue_full");
      const items = tracks.slice(0, space).map((t) => ({ ...t, qid: room.nextQid++, by: me.id }));
      // A whole playlist or album shows up as one entry that opens up.
      const from = items.length > 1 ? cleanGroup(msg.from) : null;
      if (from) {
        const g = room.nextQid++;
        groupsOf(room)[g] = { id: g, ...from, by: me.id };
        for (const t of items) t.g = g;
      }
      if (msg.next === true) room.queue.unshift(...items);
      else room.queue.push(...items);
      dropAuto(room);
      out.lists = true;
      out.added = items.length;
      out.dropped = tracks.length - items.length;
      if (!room.now) advance(room, now); // nothing on yet: start right away
      break;
    }
    case "remove": {
      if (msg.g != null) { // a whole playlist or album
        const g = Number(msg.g);
        const grp = groupsOf(room)[g];
        if (!room.queue.some((t) => t.g === g)) return err("gone");
        if (!control && !(grp && grp.by === me.id)) return err("not_allowed");
        room.queue = room.queue.filter((t) => t.g !== g);
        out.lists = true;
        break;
      }
      const is = (t) => t.qid === msg.qid;
      if (room.now && is(room.now) && room.now.by === me.id && isFileUri(room.now.uri)) {
        // Their own file that's on can't be played any more: on with the next.
        room.now = null;
        advance(room, now);
        out.lists = true;
        break;
      }
      const list = room.queue.some(is) ? room.queue : room.context ? room.context.tracks : [];
      const i = list.findIndex(is);
      if (i < 0) return err("gone");
      if (!control && list[i].by !== me.id) return err("not_allowed");
      list.splice(i, 1);
      if (room.context && !room.context.tracks.length) room.context = null;
      out.lists = true;
      break;
    }
    case "next-up": { // move a queued song to the front
      if (!control) return err("not_allowed");
      const i = room.queue.findIndex((t) => t.qid === msg.qid);
      if (i < 0) return err("gone");
      room.queue.unshift(...room.queue.splice(i, 1));
      out.lists = true;
      break;
    }
    case "clear": {
      if (!isHost) return err("host_only");
      room.queue = [];
      room.context = null;
      dropAuto(room);
      out.lists = true;
      break;
    }
    case "undo": { // what you just removed comes back
      const u = (room.undo || []).find((x) => x.id === msg.id && x.by === me.id && now < x.until);
      if (!u) return err("gone");
      const no = undoRemoval(room, u);
      if (no) return no;
      room.undo = room.undo.filter((x) => x !== u);
      if (!room.now) advance(room, now); // the songs ran out in the meantime
      out.lists = true;
      break;
    }
    case "play": { // a queued song, or a new one (with the songs after it)
      if (!control) return err("not_allowed");
      let track;
      if (msg.g != null) { // a playlist or album from the queue: its first song now, the rest right after
        const g = Number(msg.g);
        const songs = room.queue.filter((t) => t.g === g);
        if (!songs.length) return err("gone");
        room.queue = room.queue.filter((t) => t.g !== g);
        track = songs.shift();
        room.queue.unshift(...songs);
      } else if (msg.qid != null) {
        const i = room.queue.findIndex((t) => t.qid === msg.qid);
        if (i < 0) return err("gone");
        [track] = room.queue.splice(i, 1);
      } else {
        const t = cleanAny(msg.track);
        if (!t) return err("bad_track");
        track = { ...t, qid: room.nextQid++, by: me.id };
      }
      if (has(msg, "context")) room.context = cleanContext(room, msg.context, me.id);
      dropAuto(room);
      startTrack(room, track, now);
      // Someone who was already listening when the lobby started: go on from there.
      const from = Number(msg.pos);
      if (Number.isFinite(from) && from > 0 && !room.wait) setPlay(room, now, false, track.duration ? Math.min(from, Math.max(0, track.duration - 1000)) : from);
      out.lists = true;
      break;
    }
    case "pause": {
      if (!control) return err("not_allowed");
      if (!room.now || (room.play.paused && !room.wait)) { out.changed = false; break; }
      room.wait = null; // a file that waited stays paused at the start
      setPlay(room, now, true, position(room, now), me.id);
      break;
    }
    case "resume": {
      if (!control) return err("not_allowed");
      if (!room.now || !room.play.paused) { out.changed = false; break; }
      room.wait = null; // don't wait for the others any longer
      setPlay(room, now, false, room.play.pos);
      break;
    }
    case "ready": { // a listener has loaded the file that's waiting
      const w = room.wait;
      if (!w || w.qid !== msg.qid || w.ready.includes(me.id)) { out.changed = false; break; }
      w.ready.push(me.id);
      checkWait(room, now);
      break;
    }
    case "seek": {
      if (!control) return err("not_allowed");
      if (!room.now) { out.changed = false; break; }
      const p = Number(msg.pos);
      if (!Number.isFinite(p)) return err("bad_request");
      const d = room.now.duration;
      room.wait = null;
      setPlay(room, now, room.play.paused, Math.max(0, d ? Math.min(p, d) : p), room.play.by);
      break;
    }
    case "next": {
      if (!control) return err("not_allowed");
      if (quizOn(room)) { // everyone has seen the answer: on with the next song
        if (room.quiz.phase !== "reveal") return err("quiz");
        stepQuiz(room, now);
        break;
      }
      if (!room.now && !room.queue.length && !room.context && !autoOf(room).length) { out.changed = false; break; }
      advance(room, now);
      out.lists = true;
      break;
    }
    case "prev": {
      if (!control) return err("not_allowed");
      if (!room.history.length || (room.now && position(room, now) > 3000)) {
        if (!room.now) { out.changed = false; break; }
        setPlay(room, now, room.play.paused, 0, room.play.by); // like Spotify: back to the start first
        break;
      }
      const prev = room.history.pop();
      if (room.now) room.queue.unshift(room.now);
      startTrack(room, prev, now, { history: false });
      out.lists = true;
      break;
    }
    case "duration": { // a listener tells us the real length of what's on
      const d = Number(msg.duration), t = room.now;
      if (!t || t.qid !== msg.qid || !(d >= 1000 && d < LIMITS.maxDuration)) { out.changed = false; break; }
      // Only a file's owner corrects a length that's there already.
      if (t.duration && (t.duration === Math.round(d) || !(isFileUri(t.uri) && t.by === me.id))) { out.changed = false; break; }
      t.duration = Math.round(d);
      break;
    }
    case "suggest": { // similar songs, from the listener who was asked for them
      const ask = room.ask;
      if (!ask || ask.id !== msg.id || ask.to !== me.id) { out.changed = false; break; }
      const auto = autoOf(room), played = playedOf(room);
      const coming = [room.now, ...upNext(room), ...auto].filter(Boolean).map(songId);
      const songs = (Array.isArray(msg.tracks) ? msg.tracks : []).slice(0, LIMITS.add).map((t) => cleanTrack(t)).filter(Boolean);
      const without = (ids) => { const no = new Set(ids); return songs.filter((t) => !no.has(songId(t)) && no.add(songId(t))); };
      let fresh = without([...played, ...coming]);
      if (!fresh.length) fresh = without([...played.slice(-15), ...coming]); // all of them were on before: better again than silence
      if (!fresh.length) { ask.until = 0; break; } // plan() asks the next one
      auto.push(...fresh.slice(0, LIMITS.auto - auto.length).map((t) => ({ ...t, qid: room.nextQid++, by: "", auto: true })));
      room.ask = null;
      room.askedFor = roundOf(room);
      if (!room.now) advance(room, now); // the songs had run out already
      out.lists = true;
      break;
    }
    case "quiz": { // starts a quiz with the songs of a list
      if (!control) return err("not_allowed");
      if (quizOn(room)) return err("quiz");
      const songs = (Array.isArray(msg.tracks) ? msg.tracks : []).slice(0, QUIZ.pool).map((t) => cleanTrack(t)).filter((t) => t && t.name !== NO_NAME);
      const rounds = makeRounds(songs);
      if (!rounds.length) return err("quiz_songs");
      room.quiz = { id: room.nextQid++, by: me.id, name: cleanText(msg.name, LIMITS.text), rounds, at: 0, scores: {} };
      quizSong(room, 0, now);
      break;
    }
    case "pick": { // an answer: the first one counts
      const q = room.quiz;
      if (!q || q.phase !== "guess" || q.id !== msg.quiz || q.at + 1 !== msg.round || has(q.picks, me.id)) { out.changed = false; break; }
      const i = Number(msg.i), r = q.rounds[q.at];
      if (!Number.isInteger(i) || i < 0 || i >= r.answers.length) return err("bad_request");
      q.picks[me.id] = { i, points: i === r.right ? pointsFor(now - q.began) : 0 };
      checkQuiz(room, now);
      break;
    }
    case "quiz-end": {
      if (!control) return err("not_allowed");
      if (!room.quiz) { out.changed = false; break; }
      endQuiz(room, now);
      break;
    }
    case "setting": {
      if (!isHost) return err("host_only");
      if (msg.key !== "guestsControl" && msg.key !== "autoplay") return err("bad_request");
      room.settings[msg.key] = !!msg.value;
      if (msg.key === "autoplay") { dropAuto(room); out.lists = true; }
      break;
    }
    case "kick": {
      if (!isHost) return err("host_only");
      const target = room.members.find((m) => m.id === msg.member);
      if (!target || target.id === me.id) return err("bad_request");
      room.banned.push(target.key);
      if (room.banned.length > LIMITS.banned) room.banned.splice(0, room.banned.length - LIMITS.banned);
      removeMember(room, target.id, now);
      out.kicked = target.id;
      out.lists = true;
      break;
    }
    case "host": {
      if (!isHost) return err("host_only");
      const target = room.members.find((m) => m.id === msg.member);
      if (!target) return err("bad_request");
      room.host = target.id;
      break;
    }
    case "profile": {
      const name = cleanText(msg.name, LIMITS.name) || me.name;
      const avatar = has(msg, "avatar") ? cleanImage(msg.avatar) : me.avatar;
      if (name === me.name && avatar === me.avatar) { out.changed = false; break; }
      me.name = name;
      me.avatar = avatar;
      break;
    }
    case "leave": {
      removeMember(room, me.id, now);
      out.left = me.id;
      out.lists = true;
      break;
    }
    default:
      return err("unknown");
  }
  if (was) out.removed = keepRemoved(room, was, me.id, now);
  if (out.lists) pruneGroups(room);
  if (out.changed) {
    dropUndos(room, now);
    plan(room, now);
    room.seq++;
    touch(room, now);
  }
  return out;
}

function dropUndos(room, now) {
  if (room.undo && room.undo.length) room.undo = room.undo.filter((u) => now < u.until);
}

// Timers: a finished song moves on, offline members past their grace time
// leave, and an empty or forgotten lobby is done.
export function tick(room, now) {
  const out = { changed: false, lists: false, dead: false };
  dropUndos(room, now);
  if (room.wait && checkWait(room, now)) out.changed = true;
  if (room.quiz && now >= room.quiz.until) { stepQuiz(room, now); out.changed = true; }
  if (!quizOn(room) && room.now && !room.play.paused && room.now.duration && room.play.pos + (now - room.play.at) >= room.now.duration - 50) {
    advance(room, now);
    pruneGroups(room);
    out.changed = out.lists = true;
  }
  for (const m of room.members.slice()) {
    if (!m.online && now - (m.offlineAt || now) >= LIMITS.graceMs) { removeMember(room, m.id, now); out.changed = out.lists = true; }
  }
  if (plan(room, now)) out.changed = true;
  if (out.changed) {
    room.seq++;
    if (room.members.some((m) => m.online)) touch(room, now);
  }
  out.dead = !room.members.length || now - room.touched >= LIMITS.idleMs;
  return out;
}

// When tick() needs to run next.
export function nextWake(room, now) {
  const t = [room.touched + LIMITS.idleMs];
  if (!quizOn(room) && room.now && !room.play.paused && room.now.duration) t.push(room.play.at + (room.now.duration - room.play.pos) + 150);
  if (room.quiz) t.push(room.quiz.until + 5);
  if (room.wait) t.push(room.wait.until + 20);
  if (room.ask) t.push(room.ask.until + 20);
  for (const m of room.members) if (!m.online) t.push((m.offlineAt || now) + LIMITS.graceMs + 50);
  return Math.max(now + 50, Math.min(...t));
}

/* ---- passing files on ---- */

// A piece of a file is one binary WebSocket message: two bytes with the
// length of a small JSON header, the header, then up to MAX_PIECE bytes of
// the file. The owner sends { fid, to: [member ids], seq, of, size, type };
// the others get the same without "to".
export const MAX_PIECE = 256 * 1024;

export function readPiece(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 2) return null;
  const n = (b[0] << 8) | b[1];
  if (n < 2 || 2 + n > b.length) return null;
  let head;
  try { head = JSON.parse(new TextDecoder().decode(b.subarray(2, 2 + n))); } catch (_) { return null; }
  if (!head || typeof head !== "object" || Array.isArray(head)) return null;
  return { head, body: b.subarray(2 + n) };
}

export function makePiece(head, body) {
  const h = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(2 + h.length + body.length);
  out[0] = h.length >> 8;
  out[1] = h.length & 255;
  out.set(h, 2);
  out.set(body, 2 + h.length);
  return out;
}

// Checks a piece's header: only the file's owner sends its pieces, and only
// to people in the lobby. Returns who gets it and the header they get.
export function relayHead(room, from, head) {
  const fid = typeof head.fid === "string" ? head.fid : "";
  if (!fid || fileOwner(room, fid) !== from) return null;
  const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : -1);
  const seq = int(head.seq, 100_000), of = int(head.of, 100_000), size = int(head.size, LIMITS.fileBytes);
  if (seq < 0 || of < 1 || seq >= of || size < 1) return null;
  const to = [...new Set(Array.isArray(head.to) ? head.to : [])]
    .filter((id) => typeof id === "string" && id !== from && room.members.some((m) => m.id === id))
    .slice(0, LIMITS.members);
  if (!to.length) return null;
  const type = typeof head.type === "string" ? head.type.replace(/[^\w.+/;= -]/g, "").slice(0, 80) : "";
  return { to, head: { fid, seq, of, size, type } };
}

const CONTEXT_PREVIEW = 25;
const AUTO_PREVIEW = 5;

// What the page behind an invite link gets to know (see invite.js).
export function invitation(room) {
  const host = room.members.find((m) => m.id === room.host);
  return { host: host ? host.name : "", full: room.members.length >= LIMITS.members };
}

// What listeners get. Keys and the ban list never leave the server; the
// queue and the lists after it only when they changed.
export function publicState(room, lists) {
  const s = {
    code: room.code,
    seq: room.seq,
    host: room.host,
    // "old": their Moggtify is from before the quiz, they only hear the songs.
    members: room.members.map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, online: m.online, ...((m.v || 1) < PLAYS_QUIZ ? { old: true } : null) })),
    settings: { ...room.settings },
    // Which song it is, is what a quiz asks. (Listeners need its link to play it.)
    now: guessing(room) ? { ...room.now, name: "Song quiz", artists: "Which song is this?", image: "" } : room.now,
    play: { ...room.play },
    wait: room.wait ? { qid: room.wait.qid, until: room.wait.until, ready: room.wait.ready.slice() } : null,
    ask: room.ask ? { id: room.ask.id, to: room.ask.to, seeds: room.ask.seeds } : null,
    history: room.history.length,
    quiz: publicQuiz(room.quiz),
    lists: !!lists,
  };
  if (lists) {
    s.queue = room.queue;
    s.groups = room.groups || {};
    s.context = room.context
      ? { uri: room.context.uri, name: room.context.name, by: room.context.by, total: room.context.tracks.length, tracks: room.context.tracks.slice(0, CONTEXT_PREVIEW) }
      : null;
    s.auto = autoOf(room).slice(0, AUTO_PREVIEW);
  }
  return s;
}

function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
