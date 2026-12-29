// Tests for the song quiz (src/quiz.js, and what src/room.js does with it).
import test from "node:test";
import assert from "node:assert/strict";
import { QUIZ, makeRounds, pointsFor } from "../src/quiz.js";
import { PROTOCOL, apply, createRoom, join, nextWake, position, publicState, setOffline, tick } from "../src/room.js";

const KEYS = { a: "aaaaaaaaaaaaaaaaaaaa", b: "bbbbbbbbbbbbbbbbbbbb", c: "cccccccccccccccccccc" };
const id22 = (n) => String(n).padStart(22, "x");
const track = (n, more) => ({ uri: "spotify:track:" + id22(n), name: "Song " + n, artists: "Artist " + n, image: "https://i.scdn.co/image/ab67616d0000" + n, duration: 200_000, ...more });
const songs = (n) => Array.from({ length: n }, (_, i) => track(i + 1));

function lobby(versions = { a: PROTOCOL, b: PROTOCOL }) {
  const t0 = 1_000_000, room = createRoom("7K2P9X", t0), ids = {};
  for (const [k, v] of Object.entries(versions)) ids[k] = join(room, { key: KEYS[k], name: k.toUpperCase(), v }, t0).member.id;
  return { room, ...ids, t0 };
}
// Starts a quiz and goes to the guessing of its first song.
function quiz(l, n = 12) {
  assert.equal(apply(l.room, l.a, { type: "quiz", name: "Party", tracks: songs(n) }, l.t0).error, undefined);
  const t = l.t0 + QUIZ.readyMs;
  assert.equal(tick(l.room, t).changed, true);
  return t;
}
const pick = (l, who, t, right = true) => {
  const q = l.room.quiz, r = q.rounds[q.at];
  return apply(l.room, l[who], { type: "pick", quiz: q.id, round: q.at + 1, i: right ? r.right : (r.right + 1) % 4 }, t);
};

test("questions: ten songs, four different answers, one of them right", () => {
  for (let k = 0; k < 50; k++) {
    const rounds = makeRounds(songs(30));
    assert.equal(rounds.length, QUIZ.songs);
    assert.equal(new Set(rounds.map((r) => r.track.uri)).size, QUIZ.songs);
    for (const r of rounds) {
      assert.equal(r.answers.length, 4);
      assert.equal(new Set(r.answers.map((x) => x.name)).size, 4);
      assert.equal(r.answers[r.right].name, r.track.name);
      assert.ok(r.start >= 0 && r.start + QUIZ.guessMs + QUIZ.revealMs + QUIZ.spareMs <= r.track.duration);
    }
  }
});

test("questions: a short list gives a short quiz, too short a list none", () => {
  assert.equal(makeRounds(songs(6)).length, 6);
  assert.equal(makeRounds(songs(4)).length, 4);
  assert.deepEqual(makeRounds(songs(3)), []);
});

test("questions: versions of a song are one song, tiny ones are left out", () => {
  const same = ["Yellow", "Yellow - Live", "Yellow (Remastered)", "yellow [Demo]"].map((name, i) => track(i, { name }));
  assert.deepEqual(makeRounds([...same, track(10), track(11)]), []); // three songs, not six
  assert.equal(makeRounds([...same, track(10), track(11), track(12)]).length, 4);
  assert.deepEqual(makeRounds([...songs(3), track(4, { duration: 30_000 })]), []);
  assert.equal(makeRounds([...songs(3), track(4, { name: "(I Can't) Wait" }), track(5, { name: "(Not) Me" })]).length, 5); // nothing left without the brackets
  assert.equal(makeRounds(songs(4).map((t) => ({ ...t, duration: 0 }))).every((r) => r.start === 30_000), true);
});

test("points: the sooner the more, never less than half", () => {
  assert.equal(pointsFor(0), QUIZ.best);
  assert.equal(pointsFor(QUIZ.guessMs / 2), 750);
  assert.equal(pointsFor(QUIZ.guessMs), QUIZ.last);
  assert.equal(pointsFor(QUIZ.guessMs + 9_000), QUIZ.last);
  assert.equal(pointsFor(-50), QUIZ.best);
});

test("quiz: a song waits for everyone, plays while they guess, and goes on with its title", () => {
  const l = lobby(), { room, t0 } = l;
  apply(room, l.a, { type: "add", tracks: [track(90), track(91)] }, t0);
  apply(room, l.a, { type: "quiz", name: "Party", tracks: songs(12) }, t0 + 60_000);
  const start = room.quiz.rounds[0].start;
  assert.equal(room.quiz.phase, "ready");
  assert.equal(room.play.paused, true);
  assert.equal(position(room, t0 + 62_000), start);
  assert.deepEqual(room.history.map((t) => t.name), ["Song 90"]); // what was on can be gone back to
  assert.equal(room.queue.length, 1);
  assert.ok(Math.abs(nextWake(room, t0 + 60_000) - (t0 + 60_000 + QUIZ.readyMs)) < 50);

  let t = t0 + 60_000 + QUIZ.readyMs;
  tick(room, t);
  assert.equal(room.quiz.phase, "guess");
  assert.equal(room.play.paused, false);
  assert.equal(position(room, t + 5_000), start + 5_000);
  t += QUIZ.guessMs;
  tick(room, t);
  assert.equal(room.quiz.phase, "reveal");
  assert.equal(position(room, t), start + QUIZ.guessMs); // no jump
  t += QUIZ.revealMs;
  tick(room, t);
  assert.equal(room.quiz.phase, "ready");
  assert.equal(room.quiz.at, 1);
  assert.equal(room.now.uri, room.quiz.rounds[1].track.uri);
  assert.equal(room.history.length, 1); // quiz songs aren't
});

test("quiz: what listeners get says nothing about the answer while they guess", () => {
  const l = lobby(), { room } = l;
  apply(room, l.a, { type: "quiz", name: "Party", tracks: songs(12) }, l.t0);
  const secret = room.quiz.rounds[0].track;
  let s = publicState(room, true);
  assert.deepEqual([s.quiz.phase, s.quiz.round, s.quiz.of, s.quiz.answers.length, s.quiz.right], ["ready", 1, 10, 0, -1]);
  const clean = (x) => { const j = JSON.stringify({ ...x, quiz: { ...x.quiz, answers: [] } }); return !j.includes(secret.name + '"') && !j.includes(secret.artists + '"') && !j.includes(secret.image); };
  assert.ok(clean(s));
  assert.equal(s.now.uri, secret.uri); // needed to play it

  const t = l.t0 + QUIZ.readyMs;
  tick(room, t);
  pick(l, "a", t + 1000);
  s = publicState(room, true);
  assert.equal(s.quiz.answers.length, 4);
  assert.deepEqual([s.quiz.right, s.quiz.picks, s.quiz.answered], [-1, {}, [l.a]]); // that Alice picked something, not what
  assert.deepEqual(s.quiz.scores, { [l.a]: 0, [l.b]: 0 });
  assert.ok(clean(s));
  assert.equal(s.ask, null); // and nobody is asked for similar songs, which would name it

  tick(room, t + QUIZ.guessMs);
  s = publicState(room, true);
  assert.equal(s.now.name, secret.name);
  assert.equal(s.quiz.answers[s.quiz.right].name, secret.name);
  assert.equal(s.quiz.picks[l.a].points, 980);
  assert.equal(s.quiz.scores[l.a], 980);
});

test("quiz: the faster right answer gets more, a wrong one nothing, and the first one counts", () => {
  const l = lobby(), { room } = l, t = quiz(l);
  pick(l, "a", t + 10_000);
  assert.equal(pick(l, "a", t + 10_001, false).changed, false);
  assert.equal(room.quiz.phase, "guess");
  pick(l, "b", t + 12_000, false); // the last one: no need to wait any longer
  assert.equal(room.quiz.phase, "reveal");
  assert.deepEqual(room.quiz.scores, { [l.a]: 750, [l.b]: 0 });
  assert.equal(pick(l, "b", t + 13_000).changed, false); // too late
});

test("quiz: answers to another song or nonsense don't count", () => {
  const l = lobby(), { room } = l, t = quiz(l), q = room.quiz;
  assert.equal(apply(room, l.b, { type: "pick", quiz: q.id, round: 2, i: 0 }, t).changed, false);
  assert.equal(apply(room, l.b, { type: "pick", quiz: q.id + 1, round: 1, i: 0 }, t).changed, false);
  assert.equal(apply(room, l.b, { type: "pick", quiz: q.id, round: 1, i: 4 }, t).error, "bad_request");
  assert.equal(apply(room, l.b, { type: "pick", quiz: q.id, round: 1, i: "x" }, t).error, "bad_request");
  assert.deepEqual(q.picks, {});
});

test("quiz: nobody waits for old versions or for someone who's gone", () => {
  let l = lobby({ a: PROTOCOL, b: 3 }), t = quiz(l);
  assert.deepEqual(Object.keys(l.room.quiz.scores), [l.a]);
  pick(l, "a", t + 1000);
  assert.equal(l.room.quiz.phase, "reveal");

  l = lobby({ a: PROTOCOL, b: PROTOCOL, c: PROTOCOL }); t = quiz(l);
  pick(l, "a", t + 1000);
  pick(l, "b", t + 1000);
  assert.equal(l.room.quiz.phase, "guess");
  setOffline(l.room, l.c, t + 2000);
  assert.equal(l.room.quiz.phase, "reveal");

  l = lobby({ a: PROTOCOL, b: PROTOCOL, c: PROTOCOL }); t = quiz(l);
  pick(l, "a", t + 1000);
  pick(l, "b", t + 1000);
  apply(l.room, l.c, { type: "leave" }, t + 2000);
  assert.equal(l.room.quiz.phase, "reveal");
  assert.equal(l.room.quiz.scores[l.c], undefined);
});

test("quiz: whoever comes later plays from the next song on", () => {
  const l = lobby(), t = quiz(l);
  const c = join(l.room, { key: KEYS.c, name: "Carl", v: PROTOCOL }, t).member.id;
  assert.equal(l.room.quiz.scores[c], undefined);
  tick(l.room, t + QUIZ.guessMs);
  tick(l.room, t + QUIZ.guessMs + QUIZ.revealMs);
  assert.equal(l.room.quiz.scores[c], 0);
});

test("quiz: until it's over nobody changes what's on, but the queue is open", () => {
  const l = lobby(), { room } = l, t = quiz(l), uri = room.now.uri;
  for (const m of [{ type: "play", track: track(80) }, { type: "pause" }, { type: "resume" }, { type: "seek", pos: 5 }, { type: "prev" }, { type: "next" }]) assert.equal(apply(room, l.b, m, t).error, "quiz", m.type);
  assert.equal(apply(room, l.b, { type: "quiz", tracks: songs(8) }, t).error, "quiz");
  assert.equal(room.now.uri, uri);
  assert.equal(apply(room, l.b, { type: "add", tracks: [track(80)] }, t).added, 1);
  tick(room, t + QUIZ.guessMs);
  apply(room, l.b, { type: "next" }, t + QUIZ.guessMs + 500); // the answer is out: on with the next one
  assert.deepEqual([room.quiz.at, room.quiz.phase], [1, "ready"]);
  assert.equal(room.queue.length, 1);
});

test("quiz: only who may control playback starts and ends one, with enough songs", () => {
  const l = lobby(), { room, t0 } = l;
  apply(room, l.a, { type: "setting", key: "guestsControl", value: false }, t0);
  assert.equal(apply(room, l.b, { type: "quiz", tracks: songs(8) }, t0).error, "not_allowed");
  assert.equal(apply(room, l.a, { type: "quiz", tracks: songs(3) }, t0).error, "quiz_songs");
  assert.equal(apply(room, l.a, { type: "quiz", tracks: "x" }, t0).error, "quiz_songs");
  assert.equal(apply(room, l.a, { type: "quiz", tracks: songs(8).map((x) => ({ ...x, name: "" })) }, t0).error, "quiz_songs");
  assert.equal(room.quiz, null);
  const t = quiz(l);
  assert.equal(apply(room, l.b, { type: "quiz-end" }, t).error, "not_allowed");
  assert.equal(apply(room, l.b, { type: "pick", quiz: room.quiz.id, round: 1, i: 0 }, t).error, undefined); // everyone may guess
});

test("quiz: after the last song the result stays, the song plays on and then the queue", () => {
  const l = lobby(), { room } = l;
  apply(room, l.a, { type: "add", tracks: [track(90), track(91)] }, l.t0 - 1000);
  let t = quiz(l, 4);
  pick(l, "b", t + 2000);
  for (let i = 0; i < 4; i++) {
    if (i) { t += QUIZ.readyMs; tick(room, t); }
    t += QUIZ.guessMs; tick(room, t);
    t += QUIZ.revealMs; tick(room, t);
  }
  assert.equal(room.quiz.phase, "done");
  const s = publicState(room, true).quiz;
  assert.deepEqual([s.scores[l.b], s.round, s.of], [950, 4, 4]);
  assert.equal(JSON.stringify(room.quiz).includes("spotify:track"), false); // its songs aren't kept
  assert.equal(room.play.paused, false);
  const last = room.now.name;
  assert.equal(apply(room, l.a, { type: "pause" }, t + 100).error, undefined); // all yours again
  apply(room, l.a, { type: "resume" }, t + 200);
  tick(room, t + 100 + 200_000);
  assert.equal(room.quiz, null);
  assert.equal(room.now.name, "Song 91");
  assert.equal(room.history.at(-1).name, last);
});

test("quiz: ended early, the song goes on; without a point there's no result", () => {
  let l = lobby();
  apply(l.room, l.a, { type: "quiz", tracks: songs(8) }, l.t0);
  apply(l.room, l.b, { type: "quiz-end" }, l.t0 + 1000); // still loading
  assert.equal(l.room.quiz, null);
  assert.equal(l.room.play.paused, false);
  assert.match(publicState(l.room, true).now.name, /^Song \d/);

  l = lobby();
  let t = quiz(l);
  pick(l, "a", t);
  tick(l.room, t + QUIZ.guessMs);
  t += QUIZ.guessMs + QUIZ.revealMs;
  tick(l.room, t);
  apply(l.room, l.a, { type: "quiz-end" }, t);
  assert.equal(l.room.quiz.phase, "done");
  apply(l.room, l.a, { type: "quiz-end" }, t); // and the result goes too
  assert.equal(l.room.quiz, null);
  assert.equal(apply(l.room, l.a, { type: "quiz-end" }, t).changed, false);
});

test("quiz: one after the other, and a lobby from an older server can have one", () => {
  const l = lobby();
  delete l.room.quiz;
  delete l.room.undo;
  assert.equal(publicState(l.room, true).quiz, null);
  let t = quiz(l, 4);
  pick(l, "a", t);
  for (let i = 0; i < 30 && l.room.quiz.phase !== "done"; i++) { t = l.room.quiz.until; tick(l.room, t); }
  const first = l.room.quiz.id;
  assert.equal(apply(l.room, l.b, { type: "quiz", tracks: songs(8) }, t).error, undefined);
  assert.notEqual(l.room.quiz.id, first);
  assert.deepEqual(l.room.quiz.scores, { [l.a]: 0, [l.b]: 0 });
});
