// Tests for the page behind an invite link (src/invite.js). Run: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import { appLink, invitePage, placeOf, webLink } from "../src/invite.js";
import { LIMITS, createRoom, invitation, join } from "../src/room.js";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15";
const page = (over) => invitePage({ code: "7K2P9X", lobby: { host: "Alice", full: false }, agent: WINDOWS, nonce: "n0", ...over });
const title = (p) => /<h1>(.*?)<\/h1>/.exec(p.html)[1];

test("invitation: the host's name and whether there's room, nothing else", () => {
  const room = createRoom("7K2P9X", 1000);
  const add = (i) => join(room, { key: String(i).padStart(20, "k"), name: "P" + i }, 1000 + i);
  for (let i = 0; i < LIMITS.members - 1; i++) add(i);
  assert.deepEqual(invitation(room), { host: "P0", full: false });
  add(LIMITS.members);
  assert.deepEqual(invitation(room), { host: "P0", full: true });
});

test("a lobby: opens in Spotify by itself, has the button, the code and the download", () => {
  const p = page();
  assert.equal(p.status, 200);
  assert.equal(title(p), "Alice wants to listen with you");
  assert.equal(p.html.split(appLink("7K2P9X")).length, 3); // the button and the script
  assert.ok(p.html.includes("<b>7K2-P9X</b>") && p.html.includes("Moggtify.exe") && p.html.includes(webLink("7K2P9X")));
});

test("names can't break out of the page, and nameless hosts are a friend", () => {
  const evil = page({ lobby: { host: `<img src=x onerror=alert(1)>"'&`, full: false } });
  assert.ok(!evil.html.includes("<img"));
  assert.equal(title(evil), "&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp; wants to listen with you");
  for (const host of ["", "Listener"]) assert.equal(title(page({ lobby: { host, full: false } })), "A friend wants to listen with you");
});

test("no lobby, a broken code, a full lobby: say so and open nothing", () => {
  const cases = [[{ lobby: null }, 404, "This lobby has ended"], [{ code: "", lobby: null }, 404, "This link isn&#39;t complete"], [{ lobby: { host: "Alice", full: true } }, 200, "This lobby is full"]];
  for (const [over, status, h1] of cases) {
    const p = page(over);
    assert.equal(p.status, status);
    assert.equal(title(p), h1);
    assert.ok(!p.html.includes("<script") && !p.html.includes("join:"));
  }
});

test("each device gets the way that works there", () => {
  assert.deepEqual([WINDOWS, LINUX, MAC, ANDROID, IPHONE, "", null].map(placeOf), ["windows", "linux", "web", "android", "none", "windows", "windows"]);
  for (const agent of [MAC, ANDROID]) {
    const p = page({ agent });
    assert.ok(p.html.includes(`href="${webLink("7K2P9X")}"`) && !p.html.includes("spotify:app") && !p.html.includes("<script"));
  }
  const linux = page({ agent: LINUX });
  assert.ok(linux.html.includes("Get it for Linux") && !linux.html.includes("Moggtify.exe") && linux.html.includes("<script"));
  const phone = page({ agent: IPHONE });
  assert.ok(phone.html.includes("doesn&#39;t run on iPhones") && !phone.html.includes('class="go"'));
});

test("only the page's own style and script run, and the link stays private", () => {
  const p = page({ nonce: "abc123" });
  assert.match(p.headers["content-security-policy"], /^default-src 'none'; style-src 'nonce-abc123'; script-src 'nonce-abc123'/);
  assert.equal((p.html.match(/<(style|script)\b/g) || []).length, (p.html.match(/<(style|script) nonce="abc123">/g) || []).length);
  assert.ok(!/ style="| on\w+="/.test(p.html));
  assert.equal(p.headers["referrer-policy"], "no-referrer");
  assert.equal(p.headers["cache-control"], "no-store");
});
