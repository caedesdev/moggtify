# Moggtify Together: the lobby server

This is the lobby server behind **Listen together** (the Together tab in the Moggtify Hub). It runs as a [Cloudflare Worker](https://developers.cloudflare.com/workers/) with one [Durable Object](https://developers.cloudflare.com/durable-objects/) per lobby.

No Spotify audio goes through it. Everyone plays Spotify's songs in their own Spotify. The server keeps the lobby's state and sends every change to everyone in the lobby. That state is:

- who is in the lobby
- what is playing, and from which second
- the queue, and the similar songs that come after it
- the song quiz that's on, with everyone's points

It also serves the page behind an invite link (see **Invite links** below).

Moggtify does the rest. It starts the same song at the same position for everyone and keeps everyone within about a second of each other.

The one exception is audio files a listener adds from their own PC. The server passes those on, piece by piece, to the others in the lobby and keeps none of it (see **Files** below).

## Deploy

You need a free Cloudflare account and Node.js 20 or later.

```powershell
cd together
npm install
npx wrangler login     # signs in to Cloudflare once, in the browser
npx wrangler deploy
```

`deploy` prints the server's address, for example `https://moggtify-together.<your-subdomain>.workers.dev`. Put that address into `TogetherServer` in [`paths.go`](../src/paths.go), with `wss://` instead of `https://`, then build Moggtify. Builds without an address don't show the Together tab.

When the server is up, `https://<address>/v1/health` answers with `{"ok":true,…,"protocol":4,"features":["files","autoplay","invites","quiz","undo"]}`. Deploy the server before releasing a Moggtify that needs a newer protocol: older Moggtify versions keep working with a newer server.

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

[`tools/preview/mock-player.js`](../tools/preview/mock-player.js) fakes Spotify's player in these tabs, with two playlists and Local Files in the sidebar and a player bar. More options:

- `&ads=60` plays an ad once 60 seconds have played.
- `&blocked=3` makes song 3 unplayable for that person.
- `&radio=off` switches the song radio off, so similar songs come from the artists.
- `&helper=off` is a PC where Moggtify's helper isn't running: Local Files can't be read.
- `&normalize=off` switches "Volume normalization" off in Spotify's settings, so files play as loud as they are.
- `&device=Laptop` and `&jam=Max` tie that person to another device or a Spotify Jam.
- `&link=<code>` is a Spotify that was opened with an invite link.

To try files, click or right-click a song in Local Files, or drop an audio file on the Together tab.

To point a real Spotify at a different server, run this in Spotify's DevTools console, then reload Spotify:

```js
localStorage.setItem("moggtify:together-server", "wss://…")
```

## Tests

```powershell
npm test                                   # the lobby rules, the quiz and the invite page; no server needed
node scripts/e2e.mjs ws://127.0.0.1:8787   # 23 checks against a running server
```

## How it works

| File | What it does |
|---|---|
| `src/room.js` | The lobby rules as plain functions with no Cloudflare code: members, host, queue (with playlists added as one entry), the "Then from" list, similar songs, taking back a removal, playback state, timers. |
| `src/quiz.js` | The song quiz: draws the songs and the answers, counts the points, and says what listeners may know while they're guessing. |
| `src/invite.js` | The page behind an invite link, for every device and for lobbies that are full or over. |
| `src/worker.js` | The routes (`/v1/create`, `/v1/join/<code>`, `/v1/health`, `/j/<code>`), the Durable Object, WebSockets with hibernation, the rate limits, passing files on. |
| `test/*.test.js` | Unit tests for `room.js`, `quiz.js` and `invite.js`. |
| `scripts/e2e.mjs` | End-to-end test over real WebSockets. |

- **Codes** are 6 letters and digits. Characters that look alike (0/O, 1/I/L) are left out. Each lobby's Durable Object is named after its code.
- **Invite links** are `https://<address>/j/<code>`. The page opens `spotify:app:moggtify:join:<code>`, which Spotify turns into its page `/moggtify/join/<code>`. That's Moggtify's page, and Moggtify joins the lobby. The web player gets `https://open.spotify.com/#moggtify=<code>` instead. The page shows the host's name, but the preview in a chat doesn't. Moggtify offers links only if the server says `invites`.
- **Time.** The server stores `play = { paused, pos, at }`: at server time `at`, the song was at `pos` milliseconds. While somebody has paused it, `by` is their member id, so that the others can be told who it was. Clients estimate the server's clock with pings and work out where the song is now.
- **Song ends** run on a Durable Object alarm, so the lobby moves on even while every client is playing an ad.
- **Playlists as one entry.** An `add` can name where its songs come from (`from: { uri, name, image }`). The songs then share a group id `g`, and the state lists the group under `groups`, so the queue shows one entry for the whole playlist. `play` and `remove` take `g` to act on the whole group. A group goes away once none of its songs is queued or playing.
- **Similar songs.** The server knows nothing about music. When fewer than three songs are left, it asks one listener for similar ones, the host first: the state then has `ask: { id, to, seeds }`, and the seeds are the lobby's last songs. That listener's Moggtify looks in Spotify (the song's radio, then the artist and artists like them, then Liked Songs) and answers with `suggest`. If nothing new comes within 20 seconds, the next listener is asked. Songs people add or play come first and replace the ones lined up. Only clients on protocol 3 are asked, and the host can switch it all off (`setting` with the key `autoplay`).
- **Song quiz.** `quiz` starts one with up to 100 songs of a list: `{ name, tracks }`. The server draws 10 of them (at least 4 different ones are needed) and three wrong answers for each. A song goes through `ready` (4 seconds, paused, so everyone has it loaded), `guess` (20 seconds, or until everyone has picked something) and `reveal` (7 seconds). `pick: { quiz, round, i }` is an answer, and only the first one counts: 1000 points right away, down to 500 at the last moment. The state has it all under `quiz`. Until the reveal, `now` says "Song quiz" instead of the title, and `quiz` doesn't say which answer is right or what anyone picked. The song's link has to be in there, because everyone's Spotify plays it. During a quiz, `play`, `pause`, `seek` and `prev` are refused, `next` works after the answer is out, and `quiz-end` stops it. Then the last song plays on and the queue takes over. People on a protocol before 4 are marked `old`: they hear the songs and nobody waits for their answer.
- **Undo.** After a `remove` or `clear`, whoever did it gets `removed: { id, count }`. For 15 seconds, `undo: { id }` brings the songs back to where they were, even if the queue has moved on. Files of somebody who has left stay out.
- **Files.** A file in the queue has the URI `moggtify:file:<id>` and the name, artist, length and size the listener's Moggtify read from it, but no cover. Whoever doesn't have it yet asks for it (`get`); the server forwards that to the file's owner, whose Moggtify sends the file in pieces (binary messages: a 2-byte header length, a JSON header, then at most 256 KB of the file). The server checks that the piece comes from the file's owner and goes to people in the lobby, passes it on and forgets it; receivers confirm with `got`, and the owner answers `nofile` when it can't send. A file starts once everyone on protocol 2 or later has loaded it (`ready`), or after 15 seconds. WAV and FLAC files over 8 MB are sent as Opus (192 kbit/s), which the owner's Moggtify makes from the original. The owner can correct a file's length (`duration`) and take their file out again (`remove`), even while it's on. When the owner leaves or is removed, their files leave the queue.
- **Limits.**
  - 20 people per lobby.
  - 150 songs in the queue, 100 in the "Then from" list and 40 similar songs.
  - Message floods are slowed down: 40 messages at once, then 8 a second.
  - Files: 40 MB each; each connection passes on at most 12 MB a second, and each lobby 4 GB an hour.
- **Coming and going.**
  - If you drop out, you keep your spot, and the host role if you have it, for 2 minutes.
  - When the host leaves, whoever joined earliest and is still online becomes host.
  - Once nobody is left, the lobby is deleted. A lobby nobody touches for 24 hours is deleted too.

## What the server stores

The server stores this for each lobby, and only while the lobby exists:

- its code
- each listener's Spotify display name and profile picture URL
- a random key per Moggtify install, so a reconnect gets the same spot back, plus the keys of people the host removed
- the queue, the "Then from" list and the similar songs: song names, artists, cover URLs and lengths, and the name, link and cover of playlists or albums added as a whole
- the playback position
- the ids of the last 80 songs, so similar songs don't repeat
- during a song quiz its songs, answers and points, and the result for two minutes afterwards
- songs somebody just removed, for 15 seconds, in case they want them back

Files are not stored: each piece is passed on as it arrives. Only the details listed above for queued songs (name, artist, length, plus the file size) stay with the lobby.

The server writes no logs (`observability` is off in `wrangler.toml`). Everything is deleted together with the lobby.
