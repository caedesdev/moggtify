// The page behind an invite link, GET /j/<code>.
//
// It opens the lobby in Spotify, or says why that won't work: the lobby has
// ended, it's full, or Moggtify doesn't run on this device. Plain functions
// without any Cloudflare code, so test/invite.test.js can check them.

import { LIMITS } from "./room.js";

const REPO = "https://github.com/caedesdev/moggtify";
const DOWNLOAD = REPO + "/releases/latest/download/Moggtify.exe";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const showCode = (code) => code.slice(0, 3) + "-" + code.slice(3);

// Spotify opens "spotify:app:moggtify:join:<code>" as its page
// /moggtify/join/<code>, which is Moggtify's. The web player can't be opened
// like that: there the code sits behind the #, which Spotify never gets to see.
export const appLink = (code) => "spotify:app:moggtify:join:" + code;
export const webLink = (code) => "https://open.spotify.com/#moggtify=" + code;

// Where Moggtify runs on this device: in the Spotify app, in Spotify's web
// player, or not at all.
export function placeOf(agent) {
  const a = String(agent || "");
  if (/iPhone|iPad|iPod/i.test(a)) return "none";
  if (/Android/i.test(a)) return "android";
  if (/Macintosh|CrOS/i.test(a)) return "web";
  return /Linux/i.test(a) ? "linux" : "windows";
}

// lobby: { host, full } from room.js, or null when there is none.
function words(code, lobby, place) {
  const app = place === "windows" || place === "linux";
  if (!code) return { title: "This link isn't complete", say: "Ask your friend to copy it again." };
  if (!lobby) {
    return {
      title: "This lobby has ended",
      say: "A lobby closes once everyone has left. Ask for a new link, or start a lobby yourself.",
      button: app ? ["spotify:app:moggtify", "Open Moggtify"] : null,
    };
  }
  // Without a profile Moggtify calls people "Listener".
  const host = lobby.host && lobby.host !== "Listener" ? lobby.host : "";
  if (lobby.full) {
    return {
      title: "This lobby is full",
      say: `${LIMITS.members} people are in it already. Ask ${host || "the host"} to make room, then try again.`,
      button: ["", "Try again"],
    };
  }
  const w = {
    title: (host || "A friend") + " wants to listen with you",
    say: "Same song, same second, each in your own Spotify. No Premium needed.",
    code: true,
  };
  if (place === "none") {
    w.say = "Moggtify doesn't run on iPhones and iPads. Open this link on a Windows or Linux PC, or on an Android phone.";
    w.code = false;
  } else if (app) {
    w.button = [appLink(code), "Join in Spotify"];
    w.opens = true;
    w.more = "No Moggtify yet? " + (place === "linux" ? link(REPO + "#linux", "Get it for Linux") : link(DOWNLOAD, "Download it for Windows"))
      + ", install it, then open this link again. With Moggtify Web you can " + link(webLink(code), "join in the web player") + ".";
  } else {
    w.button = [webLink(code), "Join in the web player"];
    w.more = (place === "android" ? "On Android, Moggtify runs in Firefox, on Spotify's web player. " : "Here, Moggtify runs in Spotify's web player. ")
      + link(REPO + "#web-and-android", "Set it up") + ", then open this link again.";
  }
  return w;
}

// Two inks: Moggtify's green and its black. Which one is the paper depends on
// whether the device is set to light or dark.
const css = (title) => {
  const long = title.length > 42;
  const widest = Math.max(long ? 20 : 8, ...title.split(/\s+/).map((x) => x.length));
  return `
:root{color-scheme:light dark;--paper:#1ed760;--ink:#02130a;--say:#02130a;--on:#d6ffe5}
@media (prefers-color-scheme:dark){:root{--paper:#030605;--ink:#1ed760;--say:#effaf3;--on:#02130a}}
*{box-sizing:border-box;margin:0}
body{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;justify-content:space-between;gap:clamp(1.5rem,5vh,2.5rem);padding:clamp(1.5rem,min(5vw,7vh),4rem);background:var(--paper);color:var(--say);font:600 clamp(1rem,.9rem + .35vw,1.25rem)/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:.2em;text-decoration-thickness:.1em}
a:focus-visible{outline:3px solid currentColor;outline-offset:4px;border-radius:4px}
.brand{align-self:flex-start;font:900 1.5rem/1 "Segoe UI Black","Segoe UI",system-ui,sans-serif;letter-spacing:-.03em;text-decoration:none}
.brand i{font-style:normal;color:var(--ink)}
h1{max-width:${long ? "none" : "11ch"};color:var(--ink);font:900 clamp(1.75rem,min(16vw,14vh,${Math.round(1500 / widest) / 10}vw),9rem)/.94 "Segoe UI Black","Segoe UI",system-ui,sans-serif;letter-spacing:-.045em;overflow-wrap:anywhere;text-wrap:balance}
main p{max-width:42rem;margin-top:2em;text-wrap:pretty}
.go{display:flex;flex-wrap:wrap;align-items:center;gap:1rem 1.75rem;margin-top:2rem}
.go>a{padding:.85em 1.7em;border-radius:99px;background:var(--ink);color:var(--on);font-weight:800;text-decoration:none}
.go>a:hover{opacity:.86}
.go>a:active{transform:scale(.97)}
.go>a:focus-visible{outline-color:var(--ink);border-radius:99px}
.go b{font-weight:900;letter-spacing:.04em;user-select:all;-webkit-user-select:all}
footer{max-width:44rem;min-height:1.5em;font-size:.9375em;text-wrap:pretty}
`;
};

export function invitePage({ code, lobby, agent, nonce }) {
  const w = words(code, lobby, placeOf(agent));
  const about = w.code ? "Same song, same second, for everyone in the lobby. Code " + showCode(code) : w.say;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(w.title)}</title>
<meta property="og:site_name" content="Moggtify">
<meta property="og:title" content="${esc(lobby && !lobby.full ? "Listen together on Spotify" : w.title)}">
<meta property="og:description" content="${esc(about)}">
<meta property="og:image" content="https://raw.githubusercontent.com/caedesdev/moggtify/main/docs/brand/social-preview.png">
<meta name="theme-color" content="#1ed760">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='12' fill='%231ed760'/%3E%3Cg fill='%2302130a'%3E%3Cpath d='M3 9.7C7.6 6.4 13.8 6.2 19.6 9.1L18.3 11.3C13.4 8.9 8.4 9.1 4.4 11.6Z'/%3E%3Cpath d='M4.5 13.5C8.5 10.9 13.5 10.8 18 13.2L16.8 15C13 13 9 13.1 5.8 15.1Z'/%3E%3Cpath d='M6.4 16.9C9.5 15.1 13.1 15 16.4 16.8L15.4 18.2C12.7 16.8 9.8 16.9 7.5 18.2Z'/%3E%3C/g%3E%3C/svg%3E">
<style nonce="${nonce}">${css(w.title)}</style>
</head>
<body>
<a class="brand" href="${REPO}">moggtify<i>.</i></a>
<main>
<h1>${esc(w.title)}</h1>
<p>${esc(w.say)}</p>
${w.button || w.code ? `<div class="go">${w.button ? link(...w.button) : ""}${w.code ? `<span>Lobby code <b>${showCode(code)}</b></span>` : ""}</div>` : ""}
</main>
<footer>${w.more || ""}</footer>
${w.opens ? `<script nonce="${nonce}">setTimeout(function(){location.href=${JSON.stringify(appLink(code))}},300)</script>\n` : ""}</body>
</html>
`;
  return {
    status: lobby ? 200 : 404,
    html,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  };
}
