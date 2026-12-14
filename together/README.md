# Moggtify Together: the lobby server

This is the lobby server behind **Listen together** (the Together tab in the Moggtify Hub). It runs as a [Cloudflare Worker](https://developers.cloudflare.com/workers/) with one [Durable Object](https://developers.cloudflare.com/durable-objects/) per lobby.

No audio goes through it. Everyone plays the song in their own Spotify. The server only keeps the lobby's state and sends every change to everyone in the lobby. That state is:

- who is in the lobby
- what is playing, and from which second
- the queue

Moggtify does the rest. It starts the same song at the same position for everyone and keeps everyone within about a second of each other.

## Deploy

You need a free Cloudflare account and Node.js 20 or later.

```powershell
cd together
npm install
npx wrangler login     # signs in to Cloudflare once, in the browser
npx wrangler deploy
```

`deploy` prints the server's address, for example `https://moggtify-together.<your-subdomain>.workers.dev`. Put that address into `TogetherServer` in [`paths.go`](../paths.go), with `wss://` instead of `https://`, then build Moggtify. Builds without an address don't show the Together tab.

When the server is up, `https://<address>/v1/health` answers with `{"ok":true,…}`.

The server runs on Cloudflare's free plan (SQLite-backed Durable Objects). A few lobbies of friends use only a small share of its daily limits. [Cloudflare's pricing page](https://developers.cloudflare.com/durable-objects/platform/pricing/) has the exact numbers.

## Run it locally

```powershell
cd together
npm install
npm run dev            # ws://127.0.0.1:8787
```

Then open the Spotify preview twice, once as each person, both on the local server:

```text
tools/preview/spotify.html?hub=together&who=Alice&lobby=local
tools/preview/spotify.html?hub=together&who=Bob&lobby=local
```

[`tools/preview/mock-player.js`](../tools/preview/mock-player.js) fakes Spotify's player in these tabs, with two playlists in the sidebar and a player bar. Two more options:

- `&ads=60` plays an ad once 60 seconds have played.
- `&blocked=3` makes song 3 unplayable for that person.

To point a real Spotify at a different server, run this in Spotify's DevTools console, then reload Spotify:

```js
localStorage.setItem("moggtify:together-server", "wss://…")
```

## Tests

```powershell
npm test                                   # the lobby rules in src/room.js; no server needed
node scripts/e2e.mjs ws://127.0.0.1:8787   # 15 checks against a running server
```

## How it works

| File | What it does |
|---|---|
| `src/room.js` | The lobby rules as plain functions with no Cloudflare code: members, host, queue (with playlists added as one entry), the "Then from" list, playback state, timers. |
| `src/worker.js` | The routes (`/v1/create`, `/v1/join/<code>`, `/v1/health`), the Durable Object, WebSockets with hibernation, the rate limit. |
| `test/room.test.js` | Unit tests for `room.js`. |
| `scripts/e2e.mjs` | End-to-end test over real WebSockets. |

- **Codes** are 6 letters and digits. Characters that look alike (0/O, 1/I/L) are left out. Each lobby's Durable Object is named after its code.
- **Time.** The server stores `play = { paused, pos, at }`: at server time `at`, the song was at `pos` milliseconds. Clients estimate the server's clock with pings and work out where the song is now.
- **Song ends** run on a Durable Object alarm, so the lobby moves on even while every client is playing an ad.
- **Playlists as one entry.** An `add` can name where its songs come from (`from: { uri, name, image }`). The songs then share a group id `g`, and the state lists the group under `groups`, so the queue shows one entry for the whole playlist. `play` and `remove` take `g` to act on the whole group. A group goes away once none of its songs is queued or playing.
- **Limits.**
  - 20 people per lobby.
  - 150 songs in the queue and 100 in the "Then from" list.
  - Message floods are slowed down: 40 messages at once, then 8 a second.
- **Coming and going.**
  - If you drop out, you keep your spot, and the host role if you have it, for 2 minutes.
  - When the host leaves, whoever joined earliest and is still online becomes host.
  - Once nobody is left, the lobby is deleted. A lobby nobody touches for 24 hours is deleted too.

## What the server stores

The server stores this for each lobby, and only while the lobby exists:

- its code
- each listener's Spotify display name and profile picture URL
- a random key per Moggtify install, so a reconnect gets the same spot back, plus the keys of people the host removed
- the queue and the "Then from" list: song names, artists, cover URLs and lengths, and the name, link and cover of playlists or albums added as a whole
- the playback position

The server writes no logs (`observability` is off in `wrangler.toml`). Everything is deleted together with the lobby.
