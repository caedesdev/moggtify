// End-to-end check against a running lobby server.
//   npx wrangler dev --port 8787        (in another terminal)
//   node scripts/e2e.mjs ws://127.0.0.1:8787
// Several fake listeners create, invite, join, queue, pause, find similar
// songs, take a removal back, play a quiz, pass a file on, get kicked and leave.
import assert from "node:assert/strict";
import { makePiece, readPiece } from "../src/room.js";

const BASE = (process.argv[2] || "ws://127.0.0.1:8787").replace(/\/+$/, "");
const id22 = (n) => String(n).padStart(22, "x");
const track = (n, duration = 200_000) => ({ uri: "spotify:track:" + id22(n), name: "Song " + n, artists: "Artist " + n, image: "https://i.scdn.co/image/" + n, duration });
const key = (c) => c.repeat(20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(path, name, k) {
  const ws = new WebSocket(BASE + path);
  ws.binaryType = "arraybuffer";
  const inbox = [];
  const waiters = [];
  let closed = null;
  ws.addEventListener("message", (e) => {
    const p = typeof e.data === "string" ? null : readPiece(e.data);
    const msg = p ? { type: "_piece", head: p.head, body: Array.from(p.body) } : JSON.parse(e.data);
    const w = waiters.findIndex((x) => x.match(msg));
    if (w >= 0) waiters.splice(w, 1)[0].resolve(msg);
    else inbox.push(msg);
  });
  ws.addEventListener("close", (e) => { closed = { code: e.code, reason: e.reason }; for (const w of waiters.splice(0)) w.resolve({ type: "_closed", ...closed }); });
  const c = {
    name,
    ws,
    get closed() { return closed; },
    opened: new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); }),
    send(msg) { ws.send(JSON.stringify(msg)); },
    hello() { c.send({ type: "hello", key: k, name, v: 4 }); },
    piece(head, bytes) { ws.send(makePiece(head, new Uint8Array(bytes))); },
    // Next message matching fn (by type when fn is a string).
    next(fn, ms = 4000) {
      const match = typeof fn === "string" ? (m) => m.type === fn : fn;
      const i = inbox.findIndex(match);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      if (closed) return Promise.resolve({ type: "_closed", ...closed });
      return new Promise((resolve, reject) => {
        const w = { match, resolve };
        waiters.push(w);
        setTimeout(() => { const j = waiters.indexOf(w); if (j >= 0) { waiters.splice(j, 1); reject(new Error(name + ": timed out waiting")); } }, ms);
      });
    },
    // The latest state after draining what's there.
    async state(pred = () => true, ms = 4000) {
      const m = await c.next((x) => (x.type === "state" || x.type === "welcome") && pred(x.state), ms);
      return m.state;
    },
    close() { try { ws.close(1000, "bye"); } catch (_) {} },
  };
  return c;
}

let step = 0;
const ok = (what) => console.log(String(++step).padStart(2, " ") + ". ok  " + what);

const HTTP = BASE.replace(/^ws/, "http");
const health = await fetch(HTTP + "/v1/health").then((r) => r.json());
assert.equal(health.ok, true);
ok("health");

const A = client("/v1/create", "Alice", key("a"));
await A.opened; A.hello();
const wa = await A.next("welcome");
const code = wa.state.code;
assert.match(code, /^[A-Z2-9]{6}$/);
assert.equal(wa.state.host, wa.you);
ok("create → code " + code);

const B = client("/v1/join/" + code.slice(0, 3).toLowerCase() + "-" + code.slice(3), "Bob", key("b"));
await B.opened; B.hello();
const wb = await B.next("welcome");
assert.equal(wb.state.members.length, 2);
await A.state((s) => s.members.length === 2);
ok("join with a typed code (lower case, dash)");

const page = async (path) => { const r = await fetch(HTTP + path, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } }); return { status: r.status, type: r.headers.get("content-type"), html: await r.text() }; };
const inv = await page("/j/" + code.toLowerCase());
assert.equal(inv.status, 200);
assert.match(inv.type, /^text\/html/);
assert.ok(inv.html.includes("<h1>Alice wants to listen with you</h1>") && inv.html.includes("spotify:app:moggtify:join:" + code));
for (const [path, title] of [["/j/ZZZZZZ", "This lobby has ended"], ["/j/abc", "This link isn&#39;t complete"]]) {
  const p = await page(path);
  assert.equal(p.status, 404);
  assert.ok(p.html.includes("<h1>" + title + "</h1>") && !p.html.includes("<script"));
}
ok("invite link → a page that opens Alice's lobby in Spotify");

const X = client("/v1/join/ZZZZZZ", "Nobody", key("x"));
const nf = await X.next("error");
assert.equal(nf.code, "not_found");
assert.equal((await X.next("_closed")).code, 4404);
ok("unknown code → not_found");

const pong = await (A.send({ type: "ping", t: 42 }), A.next("pong"));
assert.equal(pong.t, 42);
assert.ok(Math.abs(pong.s - Date.now()) < 5000);
ok("clock ping");

A.send({ type: "add", tracks: [track(1), track(2), track(3)] });
assert.equal((await A.next("added")).count, 3);
const s1 = await B.state((s) => s.lists && s.now);
assert.equal(s1.now.uri, track(1).uri);
assert.equal(s1.queue.length, 2);
assert.equal(s1.play.paused, false);
ok("add → first song starts for everyone");

B.send({ type: "add", tracks: [track(4), track(5), track(6)], from: { uri: "spotify:playlist:" + "p".repeat(22), name: "Road Trip" } });
assert.equal((await B.next("added")).count, 3);
const sg = await A.state((s) => s.lists && s.queue.length === 5);
const gid = sg.queue[2].g;
assert.equal(sg.groups[gid].name, "Road Trip");
assert.deepEqual(sg.queue.map((t) => t.g), [undefined, undefined, gid, gid, gid]);
B.send({ type: "remove", g: gid });
const sr = await A.state((s) => s.lists && s.queue.length === 2);
assert.deepEqual(sr.groups, {});
ok("a playlist goes in as one entry, and out again as one");

B.send({ type: "pause" });
const sp = await A.state((s) => s.play.paused);
assert.ok(sp.play.pos >= 0 && sp.play.pos < 5000);
ok("guest pauses for everyone");

A.send({ type: "setting", key: "guestsControl", value: false });
await B.state((s) => s.settings.guestsControl === false);
B.send({ type: "resume" });
const deny = await B.next("error");
assert.equal(deny.code, "not_allowed");
ok("host turns guest control off → guest can't resume");

const C = client("/v1/join/" + code, "Cleo", key("c"));
await C.opened; C.hello();
const wc = await C.next("welcome");
A.send({ type: "kick", member: wc.you });
assert.equal((await C.next("kicked")).type, "kicked");
assert.equal((await C.next("_closed")).code, 4403);
const C2 = client("/v1/join/" + code, "Cleo", key("c"));
await C2.opened; C2.hello();
assert.equal((await C2.next("error")).code, "kicked");
ok("kick → removed and can't come back");

B.close();
await A.state((s) => s.members.some((m) => m.name === "Bob" && !m.online));
const B2 = client("/v1/join/" + code, "Bob", key("b"));
await B2.opened; B2.hello();
const wb2 = await B2.next("welcome");
assert.equal(wb2.you, wb.you);
await A.state((s) => s.members.some((m) => m.id === wb.you && m.online));
ok("drop out and come back → same spot");

let slow = 0;
for (let i = 0; i < 70; i++) B2.send({ type: "profile", name: "Bob " + (i % 2) });
for (;;) { try { const e = await B2.next((m) => m.type === "error" && m.code === "slow_down", 1500); if (e) slow++; } catch (_) { break; } }
assert.ok(slow > 0, "rate limit never kicked in");
ok("flooding is slowed down (" + slow + " refused)");

A.send({ type: "setting", key: "guestsControl", value: true });
A.send({ type: "play", track: track(9, 2500) });
await B2.state((s) => s.now && s.now.uri === track(9).uri);
const moved = await B2.state((s) => s.now && s.now.uri === track(2).uri, 8000);
assert.equal(moved.play.paused, false);
ok("a finished song moves on by itself (server timer)");

// Nothing left to play: the host is asked for similar songs, and the lobby goes on with them.
assert.equal(health.protocol, 4);
assert.ok(health.features.includes("autoplay"));
A.send({ type: "clear" });
A.send({ type: "play", track: track(20, 2500) });
const sa = await A.state((s) => s.now && s.now.uri === track(20).uri && s.ask);
assert.equal(sa.ask.to, wa.you);
assert.equal(sa.ask.seeds[0].name, "Song 20");
B2.send({ type: "suggest", id: sa.ask.id, tracks: [track(66)] }); // wasn't asked
A.send({ type: "suggest", id: sa.ask.id, tracks: [track(20), track(30), track(31), track(32), track(33)] });
const sl = await B2.state((s) => s.lists && s.auto && s.auto.length);
assert.deepEqual(sl.auto.map((t) => t.name), ["Song 30", "Song 31", "Song 32", "Song 33"]);
assert.equal(sl.ask, null);
const on = await B2.state((s) => s.now && s.now.uri === track(30).uri, 8000);
assert.equal(on.now.auto, true);
assert.equal(on.play.paused, false);
ok("the queue is empty → similar songs keep the music going");

A.send({ type: "setting", key: "autoplay", value: false });
const off = await B2.state((s) => s.lists && s.settings.autoplay === false);
assert.deepEqual(off.auto, []);
A.send({ type: "next" });
const quiet = await B2.state((s) => !s.now && s.seq > off.seq);
assert.equal(quiet.ask, null);
A.send({ type: "setting", key: "autoplay", value: true });
const again = await A.state((s) => s.ask && s.seq > quiet.seq);
A.send({ type: "suggest", id: again.ask.id, tracks: [track(40), track(41), track(42), track(43)] });
await B2.state((s) => s.now && s.now.uri === track(40).uri);
ok("the host switches it off and on again");

// Something removed by mistake comes back to its place.
assert.ok(health.features.includes("undo"));
A.send({ type: "add", tracks: [track(50), track(51), track(52)] });
const full = await A.state((s) => s.lists && s.queue.some((t) => t.uri === track(52).uri));
const fifties = (s) => s.queue.map((t) => t.name).filter((n) => /^Song 5\d$/.test(n));
const out = full.queue.find((t) => t.uri === track(51).uri).qid;
A.send({ type: "remove", qid: out });
const taken = await A.next((m) => m.type === "removed" && m.qid === out);
assert.equal(taken.count, 1);
const without = await B2.state((s) => s.lists && s.seq > full.seq);
assert.deepEqual(fifties(without), ["Song 50", "Song 52"]);
B2.send({ type: "undo", id: taken.id }); // wasn't Bob's
assert.equal((await B2.next("error")).code, "gone");
A.send({ type: "undo", id: taken.id });
assert.deepEqual(fifties(await B2.state((s) => s.lists && s.seq > without.seq)), ["Song 50", "Song 51", "Song 52"]);
ok("a removed song comes back to its place");

// A song quiz: what listeners get doesn't tell the answer until it's out.
assert.ok(health.features.includes("quiz"));
A.send({ type: "quiz", name: "E2E", tracks: [60, 61, 62, 63, 64].map((n) => track(n)) });
const q1 = await B2.state((s) => s.quiz && s.quiz.phase === "ready");
assert.deepEqual([q1.now.name, q1.play.paused, q1.quiz.answers], ["Song quiz", true, []]);
const q2 = await B2.state((s) => s.quiz && s.quiz.phase === "guess", 6000);
assert.deepEqual([q2.now.name, q2.play.paused, q2.quiz.answers.length, q2.quiz.right], ["Song quiz", false, 4, -1]);
const right = q2.quiz.answers.findIndex((a) => q2.now.uri === track(Number(a.name.slice(5))).uri);
A.send({ type: "pick", quiz: q2.quiz.id, round: 1, i: right });
B2.send({ type: "pick", quiz: q2.quiz.id, round: 1, i: (right + 1) % 4 });
const q3 = await B2.state((s) => s.quiz && s.quiz.phase === "reveal");
assert.deepEqual([q3.quiz.right, q3.quiz.scores[wa.you] > 900, q3.quiz.scores[wb.you]], [right, true, 0]);
assert.equal(q3.now.name, q2.quiz.answers[right].name);
A.send({ type: "quiz-end" });
const q4 = await B2.state((s) => s.quiz && s.quiz.phase === "done");
assert.equal(q4.now.uri, q3.now.uri);
ok("a song quiz: everyone hears it, the right answer gets the points");

// Alice plays her own file: it waits until Bob has it, then starts for both.
assert.ok(health.features.includes("files"));
const fid = "e2efile000000001";
const file = { uri: "moggtify:file:" + fid, name: "My demo", artists: "Alice", duration: 60_000, size: 6 };
A.send({ type: "play", track: file });
const sf = await B2.state((s) => s.now && s.now.uri === file.uri);
assert.equal(sf.play.paused, true);
assert.equal(sf.wait.qid, sf.now.qid);
assert.equal(sf.now.size, 6);
B2.send({ type: "get", fid });
const want = await A.next("get");
assert.deepEqual(want, { type: "get", fid, from: wb.you, at: 0 });
A.piece({ fid, to: [wb.you], seq: 0, of: 2, size: 6, type: "audio/mpeg" }, [1, 2, 3]);
A.piece({ fid, to: [wb.you, "m404"], seq: 1, of: 2, size: 6, type: "audio/mpeg" }, [4, 5, 6]);
const p0 = await B2.next("_piece"), p1 = await B2.next("_piece");
assert.deepEqual(p0.head, { fid, seq: 0, of: 2, size: 6, type: "audio/mpeg" });
assert.deepEqual([...p0.body, ...p1.body], [1, 2, 3, 4, 5, 6]);
B2.send({ type: "got", fid, seq: 1 });
assert.deepEqual(await A.next("got"), { type: "got", fid, from: wb.you, seq: 1 });
ok("a file goes from Alice to Bob piece by piece");

B2.piece({ fid, to: [wa.you], seq: 0, of: 1, size: 3, type: "x" }, [9, 9, 9]); // not Bob's file
B2.send({ type: "get", fid: "nosuchfile000001" });
assert.deepEqual(await B2.next("nofile"), { type: "nofile", fid: "nosuchfile000001" });
await assert.rejects(A.next("_piece", 600));
A.send({ type: "nofile", fid, to: wb.you });
assert.deepEqual(await B2.next("nofile"), { type: "nofile", fid });
ok("only the owner passes a file on; unknown files say so");

A.send({ type: "ready", qid: sf.now.qid });
B2.send({ type: "ready", qid: sf.now.qid });
const go = await B2.state((s) => s.now && s.now.uri === file.uri && !s.play.paused);
assert.equal(go.wait, null);
ok("everyone has the file → it starts for all at once");

A.send({ type: "leave" });
const after = await B2.state((s) => s.members.length === 1 && s.host === wb.you);
assert.notEqual(after.now && after.now.uri, file.uri);
ok("host leaves → the other listener hosts, Alice's file goes with her");

B2.send({ type: "leave" });
await sleep(400);
const gone = client("/v1/join/" + code, "Late", key("l"));
assert.equal((await gone.next("error")).code, "not_found");
ok("everyone left → the lobby is gone");

for (const c of [A, B, C, C2, B2, X, gone]) c.close();
console.log("\nall good");
process.exit(0);
