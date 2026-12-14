// Tests for the lobby rules (src/room.js). Run: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS, apply, cleanImage, cleanText, cleanTrack, createRoom, join, makeCode, nextWake, normCode,
  position, publicState, setOffline, tick,
} from "../src/room.js";

const KEY_A = "aaaaaaaaaaaaaaaaaaaa";
const KEY_B = "bbbbbbbbbbbbbbbbbbbb";
const KEY_C = "cccccccccccccccccccc";
const id22 = (n) => String(n).padStart(22, "x").replace(/[^A-Za-z0-9]/g, "x");
const track = (n, duration = 200_000) => ({ uri: "spotify:track:" + id22(n), name: "Song " + n, artists: "Artist", image: "https://i.scdn.co/image/ab67616d0000" + n, duration });

function lobby(t0 = 1_000_000) {
  const room = createRoom("7K2P9X", t0);
  const a = join(room, { key: KEY_A, name: "Alice" }, t0).member;
  const b = join(room, { key: KEY_B, name: "Bob" }, t0 + 10).member;
  return { room, a: a.id, b: b.id, t0 };
}

test("codes: random ones are valid, typed ones are normalised", () => {
  for (let i = 0; i < 200; i++) { const c = makeCode(); assert.equal(normCode(c), c); }
  const c = makeCode();
  assert.equal(c.length, 6);
  assert.equal(normCode(c), c);
  assert.equal(normCode(" 7k2-p9x "), "7K2P9X");
  assert.equal(normCode("7K2P9"), "");
  assert.equal(normCode("O0I1L5"), ""); // look-alikes aren't used
  assert.equal(normCode(null), "");
});

test("cleaning: text, images and tracks", () => {
  assert.equal(cleanText("  Hi‮ there​\n ", 40), "Hi there");
  assert.equal(cleanText("x".repeat(100), 10).length, 10);
  assert.equal(cleanText(42, 10), "");
  assert.equal(cleanImage("https://i.scdn.co/image/abc"), "https://i.scdn.co/image/abc");
  assert.equal(cleanImage("https://evil.example/x.png"), "");
  assert.equal(cleanImage("javascript:alert(1)"), "");
  assert.equal(cleanImage("https://i.scdn.co/image/a\"onerror=x"), "");
  assert.equal(cleanTrack({ uri: "spotify:local:abc", name: "x" }), null);
  assert.equal(cleanTrack({ uri: "spotify:track:short" }), null);
  const t = cleanTrack({ uri: "spotify:track:" + id22(1), name: "<b>x</b>", duration: "abc", image: "http://i.scdn.co/x" });
  assert.equal(t.name, "<b>x</b>"); // stored as text; the client never renders it as HTML
  assert.equal(t.duration, 0);
  assert.equal(t.image, "");
  assert.equal(cleanTrack({ uri: "spotify:track:" + id22(2) }).name, "Unknown song");
});

test("join: first member hosts, keys are checked, rejoin keeps the spot", () => {
  const { room, a, b, t0 } = lobby();
  assert.equal(room.host, a);
  assert.equal(room.members.length, 2);
  assert.deepEqual(join(room, { key: "short" }, t0), { error: "bad_key" });
  const again = join(room, { key: KEY_B, name: "Bobby" }, t0 + 99).member;
  assert.equal(again.id, b);
  assert.equal(room.members.length, 2);
  assert.equal(again.name, "Bobby");
  assert.equal(join(room, { key: KEY_C, name: "" }, t0).member.name, "Listener");
});

test("join: a full lobby says so", () => {
  const room = createRoom("7K2P9X", 0);
  for (let i = 0; i < LIMITS.members; i++) assert.ok(join(room, { key: "k".repeat(16) + String(i).padStart(4, "0") }, i).member);
  assert.deepEqual(join(room, { key: "z".repeat(20) }, 99), { error: "full" });
});

test("add: queue fills, the first song starts right away", () => {
  const { room, a, t0 } = lobby();
  const r = apply(room, a, { type: "add", tracks: [track(1), track(2), { uri: "nope" }] }, t0 + 100);
  assert.equal(r.added, 2);
  assert.equal(room.now.uri, track(1).uri);
  assert.equal(room.now.by, a);
  assert.equal(room.play.paused, false);
  assert.equal(room.queue.length, 1);
  assert.deepEqual(apply(room, a, { type: "add", tracks: [] }, t0), { error: "no_tracks" });
});

test("add: the queue has a limit", () => {
  const { room, a, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(0)] }, t0);
  const many = Array.from({ length: LIMITS.queue + 10 }, (_, i) => track(i + 1));
  const r = apply(room, a, { type: "add", tracks: many }, t0);
  assert.equal(room.queue.length, LIMITS.queue);
  assert.equal(r.added, LIMITS.queue);
  assert.equal(r.dropped, LIMITS.add - LIMITS.queue);
  assert.deepEqual(apply(room, a, { type: "add", tracks: [track(999)] }, t0), { error: "queue_full" });
});

test("playback: pause, resume and seek keep everyone on the same position", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1)] }, t0);
  assert.equal(position(room, t0 + 5_000), 5_000);
  apply(room, b, { type: "pause" }, t0 + 5_000);
  assert.equal(room.play.paused, true);
  assert.equal(position(room, t0 + 60_000), 5_000);
  apply(room, b, { type: "resume" }, t0 + 60_000);
  assert.equal(position(room, t0 + 61_000), 6_000);
  apply(room, a, { type: "seek", pos: 100_000 }, t0 + 61_000);
  assert.equal(position(room, t0 + 62_000), 101_000);
  apply(room, a, { type: "seek", pos: 9e9 }, t0 + 62_000);
  assert.equal(position(room, t0 + 62_000), 200_000); // never past the end
  assert.equal(apply(room, a, { type: "seek", pos: "x" }).error, "bad_request");
});

test("next, prev and history", () => {
  const { room, a, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1), track(2), track(3)] }, t0);
  apply(room, a, { type: "next" }, t0 + 1000);
  assert.equal(room.now.uri, track(2).uri);
  // prev within 3 s goes back a song, after that it restarts the song
  apply(room, a, { type: "prev" }, t0 + 2000);
  assert.equal(room.now.uri, track(1).uri);
  assert.equal(room.queue[0].uri, track(2).uri);
  apply(room, a, { type: "prev" }, t0 + 10_000);
  assert.equal(room.now.uri, track(1).uri);
  assert.equal(position(room, t0 + 10_000), 0);
  apply(room, a, { type: "next" }, t0 + 11_000);
  apply(room, a, { type: "next" }, t0 + 12_000);
  apply(room, a, { type: "next" }, t0 + 13_000);
  assert.equal(room.now, null);
  assert.equal(room.play.paused, true);
});

test("play: a queued song or a new one, with the songs after it", () => {
  const { room, a, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1), track(2), track(3)] }, t0);
  const q3 = room.queue.find((t) => t.uri === track(3).uri).qid;
  apply(room, a, { type: "play", qid: q3 }, t0 + 1000);
  assert.equal(room.now.uri, track(3).uri);
  assert.equal(room.queue.length, 1);
  apply(room, a, { type: "play", track: track(10), context: { uri: "spotify:playlist:" + id22(5), name: "Gym", tracks: [track(11), track(12)] } }, t0 + 2000);
  assert.equal(room.now.uri, track(10).uri);
  assert.equal(room.context.name, "Gym");
  // the queue plays before the list
  apply(room, a, { type: "next" }, t0 + 3000);
  assert.equal(room.now.uri, track(2).uri);
  apply(room, a, { type: "next" }, t0 + 4000);
  assert.equal(room.now.uri, track(11).uri);
  apply(room, a, { type: "next" }, t0 + 5000);
  assert.equal(room.now.uri, track(12).uri);
  assert.equal(room.context, null);
  // a song played on its own clears the old list
  apply(room, a, { type: "play", track: track(20), context: { uri: "spotify:album:" + id22(6), name: "A", tracks: [track(21)] } }, t0 + 6000);
  apply(room, a, { type: "play", track: track(30), context: null }, t0 + 7000);
  assert.equal(room.context, null);
  // a song that was already playing when the lobby started goes on from there
  apply(room, a, { type: "play", track: track(40), pos: 61_000 }, t0 + 8000);
  assert.equal(position(room, t0 + 9000), 62_000);
  apply(room, a, { type: "play", track: track(41, 30_000), pos: 99_000 }, t0 + 8000);
  assert.equal(position(room, t0 + 8000), 29_000);
  assert.equal(apply(room, a, { type: "play", qid: 12345 }).error, "gone");
  assert.equal(apply(room, a, { type: "play", track: { uri: "spotify:episode:" + id22(1) } }).error, "bad_track");
});

test("remove, next-up and clear", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1), track(2), track(3), track(4)] }, t0);
  const [q2, q3, q4] = room.queue.map((t) => t.qid);
  apply(room, b, { type: "next-up", qid: q4 }, t0);
  assert.deepEqual(room.queue.map((t) => t.qid), [q4, q2, q3]);
  apply(room, b, { type: "remove", qid: q2 }, t0);
  assert.deepEqual(room.queue.map((t) => t.qid), [q4, q3]);
  assert.equal(apply(room, b, { type: "clear" }, t0).error, "host_only");
  apply(room, a, { type: "clear" }, t0);
  assert.equal(room.queue.length, 0);
});

test("groups: a playlist is one entry that can be played or removed as a whole", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1)] }, t0); // starts right away
  const from = { uri: "spotify:playlist:" + id22(50), name: "  Road  Trip ", image: "https://i.scdn.co/image/abc" };
  apply(room, b, { type: "add", tracks: [track(2), track(3), track(4)], from }, t0);
  apply(room, a, { type: "add", tracks: [track(5)], from }, t0); // one song is no group
  const g = room.queue[0].g;
  assert.ok(Number.isInteger(g));
  assert.deepEqual(room.queue.map((t) => t.g), [g, g, g, undefined]);
  assert.deepEqual(room.groups[g], { id: g, name: "Road Trip", image: "https://i.scdn.co/image/abc", uri: from.uri, by: b });
  assert.deepEqual(publicState(room, true).groups[g].name, "Road Trip");
  // Bad group data is cleaned or dropped, the songs still get in.
  apply(room, a, { type: "add", tracks: [track(6), track(7)], from: { name: "", uri: "javascript:x" } }, t0);
  assert.equal(room.queue.at(-1).g, undefined);
  apply(room, a, { type: "add", tracks: [track(8), track(9)], from: { name: "X", uri: "javascript:x", image: "https://evil.example/x.png" } }, t0);
  const g2 = room.queue.at(-1).g;
  assert.deepEqual([room.groups[g2].uri, room.groups[g2].image], ["", ""]);

  // Play the group: its first song now, the rest right after.
  apply(room, a, { type: "play", g }, t0 + 1000);
  assert.equal(room.now.uri, track(2).uri);
  assert.deepEqual(room.queue.slice(0, 2).map((t) => t.uri), [track(3).uri, track(4).uri]);
  assert.ok(room.groups[g], "kept while its songs play");

  // Remove the group: all of its queued songs go, the group too once nothing of it is left.
  apply(room, a, { type: "remove", g }, t0 + 2000);
  assert.equal(room.queue.some((t) => t.g === g), false);
  assert.ok(room.groups[g], "the playing song still belongs to it");
  apply(room, a, { type: "next" }, t0 + 3000);
  assert.equal(room.groups[g], undefined);
  assert.equal(apply(room, a, { type: "remove", g }, t0).error, "gone");
  assert.equal(apply(room, a, { type: "play", g: 9999 }, t0).error, "gone");

  // Clearing the queue takes the groups with it.
  apply(room, a, { type: "clear" }, t0 + 4000);
  assert.deepEqual(Object.keys(room.groups).filter((k) => !room.now || Number(k) !== room.now.g), []);
});

test("groups: without control, guests remove only what they added; old lobbies work", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "setting", key: "guestsControl", value: false }, t0);
  apply(room, a, { type: "add", tracks: [track(1)] }, t0);
  const from = { name: "Mix" };
  apply(room, a, { type: "add", tracks: [track(2), track(3)], from }, t0);
  apply(room, b, { type: "add", tracks: [track(4), track(5)], from }, t0);
  const [ga, gb] = [room.queue[0].g, room.queue[2].g];
  assert.equal(apply(room, b, { type: "remove", g: ga }, t0).error, "not_allowed");
  assert.equal(apply(room, b, { type: "play", g: gb }, t0).error, "not_allowed");
  assert.equal(apply(room, b, { type: "remove", g: gb }, t0).error, undefined);
  assert.equal(room.queue.length, 2);
  // A lobby saved before groups existed.
  const old = lobby();
  delete old.room.groups;
  apply(old.room, old.a, { type: "add", tracks: [track(1), track(2), track(3)], from }, t0);
  assert.equal(Object.keys(old.room.groups).length, 1);
  assert.deepEqual(publicState(createRoom("ABCDEF", 0), true).groups, {});
});

test("guests: with control off they can add and remove their own songs only", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "setting", key: "guestsControl", value: false }, t0);
  assert.equal(apply(room, b, { type: "setting", key: "guestsControl", value: true }, t0).error, "host_only");
  apply(room, a, { type: "add", tracks: [track(1), track(2)] }, t0);
  apply(room, b, { type: "add", tracks: [track(3)] }, t0);
  for (const type of ["pause", "resume", "next", "prev"]) assert.equal(apply(room, b, { type }, t0).error, "not_allowed", type);
  assert.equal(apply(room, b, { type: "seek", pos: 1 }, t0).error, "not_allowed");
  assert.equal(apply(room, b, { type: "play", track: track(9) }, t0).error, "not_allowed");
  const mine = room.queue.find((t) => t.by === b).qid;
  const theirs = room.queue.find((t) => t.by === a).qid;
  assert.equal(apply(room, b, { type: "remove", qid: theirs }, t0).error, "not_allowed");
  assert.equal(apply(room, b, { type: "remove", qid: mine }, t0).error, undefined);
});

test("kick, host hand-over and leaving", () => {
  const { room, a, b, t0 } = lobby();
  const c = join(room, { key: KEY_C, name: "Cleo" }, t0 + 20).member.id;
  assert.equal(apply(room, b, { type: "kick", member: c }, t0).error, "host_only");
  assert.equal(apply(room, a, { type: "kick", member: a }, t0).error, "bad_request");
  assert.equal(apply(room, a, { type: "kick", member: c }, t0).kicked, c);
  assert.deepEqual(join(room, { key: KEY_C }, t0), { error: "kicked" });
  apply(room, a, { type: "host", member: b }, t0);
  assert.equal(room.host, b);
  apply(room, b, { type: "leave" }, t0);
  assert.equal(room.host, a);
  assert.equal(room.members.length, 1);
});

test("timers: a finished song moves on, offline members leave after the grace time", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1, 10_000), track(2, 10_000)] }, t0);
  assert.equal(nextWake(room, t0), t0 + 10_000 + 150);
  assert.equal(tick(room, t0 + 5_000).changed, false);
  const r = tick(room, t0 + 10_000);
  assert.ok(r.changed && r.lists);
  assert.equal(room.now.uri, track(2).uri);
  // the host drops out: they keep the role during the grace time
  setOffline(room, a, t0 + 11_000);
  assert.equal(room.host, a);
  tick(room, t0 + 11_000 + LIMITS.graceMs - 1);
  assert.equal(room.members.length, 2);
  tick(room, t0 + 11_000 + LIMITS.graceMs);
  assert.equal(room.members.length, 1);
  assert.equal(room.host, b);
  setOffline(room, b, t0 + 200_000);
  assert.equal(tick(room, t0 + 200_000 + LIMITS.graceMs).dead, true);
});

test("timers: a lobby nobody touches for a day goes away", () => {
  const { room } = lobby();
  assert.equal(tick(room, room.touched + LIMITS.idleMs - 1).dead, false);
  assert.equal(tick(room, room.touched + LIMITS.idleMs).dead, true);
});

test("duration: a listener can fill in an unknown length once", () => {
  const { room, a, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1, 0)] }, t0);
  assert.equal(room.now.duration, 0);
  assert.equal(apply(room, a, { type: "duration", qid: room.now.qid, duration: 500 }, t0).changed, false);
  apply(room, a, { type: "duration", qid: room.now.qid, duration: 123_456 }, t0);
  assert.equal(room.now.duration, 123_456);
  assert.equal(apply(room, a, { type: "duration", qid: room.now.qid, duration: 99_999 }, t0).changed, false);
});

test("public state: no keys, no ban list, lists only when asked", () => {
  const { room, a, b, t0 } = lobby();
  apply(room, a, { type: "add", tracks: [track(1), track(2)] }, t0);
  apply(room, a, { type: "kick", member: b }, t0);
  const s = JSON.stringify(publicState(room, true));
  assert.ok(!s.includes(KEY_A) && !s.includes(KEY_B), "keys leaked");
  assert.ok(!s.includes("banned"));
  const lean = publicState(room, false);
  assert.equal(lean.lists, false);
  assert.equal("queue" in lean, false);
  assert.equal(publicState(room, true).queue.length, 1);
});

test("unknown messages and strangers are refused", () => {
  const { room, a, t0 } = lobby();
  assert.equal(apply(room, a, { type: "explode" }, t0).error, "unknown");
  assert.equal(apply(room, "m999", { type: "pause" }, t0).error, "not_member");
  assert.equal(apply(room, a, null, t0).error, "bad_request");
});
