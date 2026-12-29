<div align="center">

<img src="docs/brand/logo.svg" width="96" alt="Moggtify logo">

# Moggtify

**Spotify, unlocked.**

One click adds the Marketplace, a hand-picked set of extensions and Moggtify's own designs to the Spotify desktop app. No terminal, nothing to configure.

[**Download Moggtify.exe**](https://github.com/caedesdev/moggtify/releases/latest/download/Moggtify.exe) &nbsp;·&nbsp; [Linux](#linux) &nbsp;·&nbsp; [Web & Android](#web-and-android) &nbsp;·&nbsp; [Releases](https://github.com/caedesdev/moggtify/releases) &nbsp;·&nbsp; [FAQ](#faq) &nbsp;·&nbsp; [Build from source](#build-from-source)

[![CI](https://github.com/caedesdev/moggtify/actions/workflows/ci.yml/badge.svg)](https://github.com/caedesdev/moggtify/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/caedesdev/moggtify?sort=semver&color=1ed760)](https://github.com/caedesdev/moggtify/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-1ed760)](LICENSE)
[![Windows 10 and 11, Linux, web](https://img.shields.io/badge/Windows%2010%20%7C%2011%20%C2%B7%20Linux%20%C2%B7%20Web-1ed760)](#install)

<img src="docs/screenshots/loader.png" width="860" alt="The Moggtify loader with its three actions: Install, Repair and Remove Moggtify">

</div>

## What you get

- **The Marketplace.** Browse and install community themes, extensions, snippets and apps without leaving Spotify.
- **A curated starter set** of classic extensions and apps, switched on and ready to use (table below).
- **The [Moggtify Hub](#moggtify-inside-spotify)** inside Spotify, with Moggtify's own designs and extras. Spotify keeps its normal look until you pick a design.
- **Survives Spotify updates.** When an update removes the mod, Moggtify puts it back.
- **Updates itself.** New Moggtify releases are installed automatically, or announced with a notification in Spotify first. Your choice.
- **Fully reversible.** One click restores the original Spotify.

| Starter set | What it does | Where to find it |
|---|---|---|
| **Marketplace** | Community themes, extensions, snippets and apps, right inside Spotify. | Moggtify icon in the top bar → Marketplace |
| **Lyrics Plus** | Synced lyrics from Musixmatch, Netease and LRCLIB, with karaoke mode. | Lyrics Plus icon in the top bar |
| **New Releases** | Everything new from the artists and podcasts you follow, in one feed. | New Releases icon in the top bar |
| **Full App Display** | Full-screen now playing view with huge album art and a blurred background. | Profile menu → Full App Display, or double-click the cover art |
| **Trash Bin** | Throw songs or artists in the bin and never hear them again. | Right-click a song or artist → Throw to Trashbin |
| **Shuffle+** | A real shuffle (Fisher–Yates) for playlists, albums and your library. | Right-click a playlist or album → Play with Shuffle+ |
| **Bookmark** | Save pages, tracks and exact timestamps to jump back to later. | Bookmark button in the top bar |
| **Loopy Loop** | Loop any section of a track straight from the progress bar. | Right-click the progress bar to set loop start and end |
| **Pop-up Lyrics** | Synced lyrics in a separate always-on-top window. | Lyrics button in the top bar |
| **Skip Videos** | Skips region-locked video content that won't play. | Works automatically |

Everything else is one click away in the Marketplace.

## Install

### Windows

1. Download **[Moggtify.exe](https://github.com/caedesdev/moggtify/releases/latest/download/Moggtify.exe)** from the latest release.
2. Run it. Windows SmartScreen may show *"Windows protected your PC"* because the exe isn't code-signed: click **More info**, then **Run anyway**.
3. Click **Install**. Moggtify sets everything up, closes Spotify for a moment and starts it again with the mod.
4. In Spotify, click the new **Moggtify** icon in the top bar.

**Requirements:** Windows 10 or 11 · the Spotify desktop app from [spotify.com](https://www.spotify.com/download/windows/) (not the Microsoft Store version), started at least once · the WebView2 Runtime (built into Windows 11; Moggtify offers the download if it's missing). No admin rights needed.

<details>
<summary><b>Verify your download</b></summary>

<br>

Every release also ships `Moggtify.exe.sha256`. With both files in the same folder:

```powershell
(Get-FileHash .\Moggtify.exe -Algorithm SHA256).Hash -eq (Get-Content .\Moggtify.exe.sha256).Split(" ")[0]
```

`True` means you have exactly the file the release workflow built.

</details>

### Linux

```sh
curl -fsSL https://raw.githubusercontent.com/caedesdev/moggtify/main/install.sh | sh
```

The [script](install.sh) downloads `Moggtify-linux-amd64` from the latest release, checks its SHA-256 and runs `moggtify install`. If Spotify is installed for the whole system, Linux asks for your password once, so Moggtify may change Spotify's files. Then click the new **Moggtify** icon in Spotify's top bar.

Moggtify lands in your app menu and opens in its own window: an app window of Chrome, Chromium, Brave, Edge or Vivaldi, otherwise your default browser. It works from the terminal, too: `moggtify install`, `repair`, `uninstall` and `status`.

**Requirements:** a 64-bit PC (x86_64) · Spotify from [Flathub](https://flathub.org/apps/com.spotify.Client), your distribution's package, the AUR or spotify-launcher, opened and signed in once. The Snap version can't be modded: its files are read-only.

<details>
<summary><b>Without the script</b></summary>

<br>

Download `Moggtify-linux-amd64` and `Moggtify-linux-amd64.sha256` from the [latest release](https://github.com/caedesdev/moggtify/releases/latest), then in that folder:

```sh
sha256sum -c Moggtify-linux-amd64.sha256 && chmod +x Moggtify-linux-amd64 && ./Moggtify-linux-amd64 install
```

</details>

### Web and Android

Moggtify Web brings the designs, the Studio, the extras (all but Slowed & Sped up), configs and Listen together to Spotify's web player at [open.spotify.com](https://open.spotify.com). It's a userscript:

1. Install a userscript manager: [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open [**moggtify.user.js**](https://github.com/caedesdev/moggtify/releases/latest/download/moggtify.user.js) and click **Install**.
3. Open or reload open.spotify.com. The Moggtify button sits in the top bar, next to your profile picture.

**Android:** the Spotify app can't be modded, but the web player can. Install Firefox, add Violentmonkey or Tampermonkey from its add-ons, then follow the steps above. On open.spotify.com, turn on **Desktop site** in Firefox's menu and allow DRM content when Firefox asks: Spotify needs both to play music.

Chrome and Edge ask for one more switch: turn on **Allow User Scripts** for Tampermonkey in the extension's details (older versions: **Developer mode**). Your userscript manager installs updates. The Marketplace and Spicetify extensions need the desktop app.

## The loader: three actions

The Moggtify app (the *loader*) does three things, and only these three:

| | What happens | Use it when |
|---|---|---|
| **Install** | Installs Moggtify for your account (Windows: Start menu, desktop shortcut, *Installed apps* entry; Linux: app menu and `moggtify` command), downloads the latest engine and Marketplace, sets up the starter set and the Hub, patches Spotify and restarts it. | First time. |
| **Repair** | Refreshes the installed Moggtify, updates the engine and the Marketplace, re-syncs everything and patches Spotify again. | A Spotify update removed the mod, or something looks off. |
| **Remove Moggtify** | Asks first. Restores the original Spotify, removes the Spicetify engine if Moggtify installed it, then removes Moggtify itself: shortcuts, autostart, settings and program folder. | You want plain Spotify back. |

Every action shows its steps live. If one fails, you get the engine's actual error message with a **Copy** button, ready for a bug report.

When a newer Moggtify is out, the loader shows it at the top (**Moggtify x.y.z is out**). One click downloads, verifies and installs it. The footer shows how Moggtify updates itself; click it to switch between *automatic*, *ask first* and *off*.

## Moggtify inside Spotify

After Install, Spotify restarts with Moggtify. In the top bar, there's a new **Moggtify** icon. Click it, or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> anywhere in Spotify, to open the **Moggtify Hub** as its own page:

- **Designs.** 26 of Moggtify's own designs for the whole client, applied instantly and filterable by style: calm palettes, **Glass** (blurred cover art behind translucent panels), **Aurora** (slow drifting lights) and **Neon** (glowing outlines). The Spotify design keeps the original look: it's the default, and the one to pick when you use a theme from the Marketplace.
- **Design Studio.** Make your own: pick a background and an accent, choose a style and effects, and Moggtify builds a complete, always-readable palette around them, live in Spotify while you edit. Save up to 24 designs and share any of them as a short `mogg:` code.
- **Extras.** Small add-ons you switch on and off live: Stage (cinematic full-screen now playing, <kbd>F8</kbd>), Vibe Glow (the accent color follows the cover), Ambient (soft album-art glow behind the app), Smart Skip (skips live, sped-up, slowed or remix versions), Wheel Volume (scroll over the player bar), Clean UI (hides upgrade buttons and banners) and Slowed & Sped up (plays songs slower or faster, pitch included; desktop app only).
- **Marketplace.** The full Spicetify Marketplace, right inside Moggtify, so it needs no icon of its own in the top bar: browse, search and install community themes, extensions, snippets and apps. Below it, folded away, every extension and app Moggtify set up and where to find it.
- **Together.** Listen with friends, no Premium needed. Start a lobby, send your friends the invite link, and everyone hears the same song at the same second, each in their own Spotify. Everyone can add songs, albums and playlists to the lobby's queue (right-click, **Add to lobby**); a playlist shows up as one entry you can open. Your own files work too: songs from Spotify's Local Files, and music and videos from your PC. When the queue is empty, similar songs keep playing, and a song quiz shows who knows your playlists best. See [How does Listen together work?](#faq)
- **Config.** Back up your whole setup (designs, your own designs, extras, extensions and apps) as a JSON file, restore it, or import a friend's. Import or export everything or just one part; drop a file anywhere on the tab or paste a code with <kbd>Ctrl</kbd>+<kbd>V</kbd>. You see what changes before anything happens, and private data is never exported.
- **Updates.** Which version you run, what's new, and how Moggtify updates itself: *Automatic*, *Ask me* or *Off*. If something doesn't work, **Report a problem** is here too.

<p align="center">
  <img src="docs/screenshots/hub.png" width="860" alt="The Moggtify Hub inside Spotify">
</p>
<p align="center">
  <img src="docs/screenshots/studio.png" width="860" alt="The Design Studio: make your own design from two colors">
</p>
<p align="center">
  <img src="docs/screenshots/designs.png" width="860" alt="A selection of Moggtify designs applied to Spotify">
</p>

## FAQ

<details>
<summary><b>Does Moggtify work on my phone?</b></summary>

<br>

Not in the Spotify app: it can't be changed. Use Spotify's web player in Firefox for Android with Moggtify Web instead, see [Web and Android](#web-and-android). Listen together works between all of them, so friends on a phone, on Windows and on Linux can share one lobby.

</details>

<details>
<summary><b>I don't see the Moggtify icon in Spotify.</b></summary>

<br>

It sits in Spotify's top bar. The Marketplace has no icon of its own there anymore: it's inside Moggtify. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> opens the Hub as well. Still nothing? Open Moggtify and click **Repair**.

</details>

<details>
<summary><b>How do Moggtify updates work?</b></summary>

<br>

The update helper checks GitHub for a new release shortly after you log in and every 30 minutes after that. What happens next depends on the mode you picked in the Hub (**Updates** tab) or in the loader's footer:

- **Automatic** (default): the new `Moggtify.exe` is downloaded, checked against the release's SHA-256 checksum and installed in the background. A notification in the top-right corner of Spotify tells you when it's done; Spotify picks up the new version on its next restart, or right away when you click **Restart**.
- **Ask me**: the notification says a new version is out, with **Update now** and **Later**.
- **Off**: nothing happens on its own. The **Updates** tab still shows the newest version.

If the helper isn't running, for example because its autostart is switched off, the notification has the same **Update now** button. Moggtify then downloads the update right inside Spotify, checks it the same way and switches to it with **Reload now**. On *Automatic*, the helper brings `Moggtify.exe` itself up to date once it runs again.

A download that doesn't match its checksum is thrown away. Versions before 1.2.0 have no updater, so update those once by hand.

</details>

<details>
<summary><b>The music suddenly stops, or something else doesn't work. What can I do?</b></summary>

<br>

First click **Repair** in Moggtify: that fixes most problems, especially after a Spotify update. If it's still there, open the Hub's **Updates** tab and click **Report a problem**. Moggtify writes a short report there:

- your versions of Moggtify, Spotify, Spicetify and Windows
- what's switched on: extras, extensions, apps and the design
- the last errors
- when the music stopped, and who did it: you, an extension, Moggtify or Spotify itself

There are no song titles, names, lobby codes or file names in it. Nothing is sent by itself: you see the whole text, and **Open GitHub** opens the bug form with it filled in. You only add what happened. With **Copy report** you can send it any other way.

</details>

<details>
<summary><b>Spotify updated and the mod is gone.</b></summary>

<br>

Moggtify's update helper starts when you log in, notices when a Spotify update replaces the patched client and re-applies everything on its own. Spotify restarts once for that: right after it opened or, if you're already listening, once nothing has played for a minute. A song is never cut off. If you don't want to wait, or if it didn't work, open Moggtify and click **Repair**.

On Linux, an update through your package manager or Flathub hands Spotify's files back to the system. Then the helper can't fix it without your password: it shows a notification, and **Repair** (or `moggtify repair`) switches the mod back on.

</details>

<details>
<summary><b>Does it work with Spotify from the Microsoft Store?</b></summary>

<br>

No. The Store version lives in a sealed system folder that can't be patched. Uninstall it, install Spotify from [spotify.com/download](https://www.spotify.com/download/windows/), sign in once, then run Moggtify again.

</details>

<details>
<summary><b>How do I uninstall it?</b></summary>

<br>

Open Moggtify and click **Remove Moggtify**, or go to **Settings › Apps › Installed apps › Moggtify › Uninstall** in Windows, which opens the same flow. Either way, Spotify is restored to its original state.

</details>

<details>
<summary><b>Is it safe? Can I undo it?</b></summary>

<br>

- Moggtify needs no admin rights and only touches your own user profile.
- Spotify is patched by [Spicetify](https://spicetify.app), the established open-source mod engine, downloaded straight from its official GitHub releases. Moggtify ships no modified Spotify files.
- Spicetify keeps a backup of the original client, and **Remove Moggtify** restores it.
- The exe isn't code-signed, hence the SmartScreen prompt. Every release lists a SHA-256 checksum, and you can always [build it yourself](#build-from-source).

</details>

<details>
<summary><b>Does it block ads?</b></summary>

<br>

No. Moggtify doesn't block or skip ads and doesn't unlock Premium features. It changes how the client looks and adds features on top; your Spotify plan works exactly as before. (The optional Clean UI extra only hides upgrade buttons and promo banners in the interface.)

</details>

<details>
<summary><b>Slowed & Sped up says my Spotify doesn't play songs at another speed.</b></summary>

<br>

Spotify has no switch for this. Moggtify uses a setting that Spotify's player understands but doesn't offer, so a Spotify update can end it at any time. That's why Moggtify checks whether the song really runs at the speed you picked. If it doesn't, everything goes back to normal, and Moggtify tells you. It works for songs, not for podcasts, videos and your own files.

</details>

<details>
<summary><b>How does Listen together work? Do my friends need Premium?</b></summary>

<br>

No Premium needed, but everyone in the lobby needs Moggtify.

- **Start a lobby** in the Hub's **Together** tab, click **Copy invite link** and send it to your friends. The link opens Spotify and puts them in the lobby; whoever doesn't have Moggtify yet finds the download there. The lobby's 6-character code works too: enter it under **Join a lobby**.
- **Use Spotify as usual.** Clicking a song, album or playlist plays it for the whole lobby. Right-click a song, album or playlist and choose **Add to lobby** (Spotify's own **Add to queue** works too) to put it in the lobby's queue, where a playlist shows up as one entry with its cover. The tab shows what's playing, what's next and who's listening.
- **The music goes on.** When the queue is empty, the lobby plays songs like the last ones, from Spotify's song radio. After a file of your own, Moggtify searches Spotify for its title to find something similar. The host can switch this off on the tab.
- **Play your own files.** Right-click Spotify's **Local Files**, or a song in it, and choose **Add to lobby**; clicking a song there plays it for everyone. You can also click **Add a file** under *Up next*, or drop music and videos on the tab. MP3, M4A, OGG, WAV, FLAC, MP4, MOV and WebM work, up to 40 MB each. WAV and FLAC files may have up to 100 MB, and on Windows MP4, MOV and M4A files up to 2 GB, because Moggtify makes them smaller for the trip. Files join the queue like songs, with title and artist from their tags or name, and everyone hears them at the same second. Files play about as loud as Spotify's songs, unless *Volume normalization* is switched off in Spotify's settings. While a file plays, Spotify's own player shows it to everyone, with its cover, title, artist and time, and the buttons and the time bar there move the file.
- **Videos** play right on the tab. Spotify can't play MP4, MOV and M4A files itself, so on Windows Moggtify converts them on your PC when you add them, and *Up next* shows how far it is. A song's video takes about 20 seconds with a recent graphics card, a minute or two without. The picture gets 720p at most, less if the video is long, and from 20 minutes on only the sound goes in. iPhone videos (HEVC) need the *HEVC Video Extensions* from the Microsoft Store, if your PC doesn't have them yet. Moggtify for Linux can't convert yet: a video added there plays for friends on Windows and on the web, and everyone can download it.
- **Song quiz.** Pick one of your playlists on the tab and click **Start quiz**. Everyone hears the same seconds of a song and picks its title from four, with the mouse or the keys <kbd>1</kbd> to <kbd>4</kbd>. Everyone who's right gets points: 1000 right away, down to 500 at the last moment. After 10 songs there's a winner, and the lobby's queue goes on. Spotify's player hides the title until the answer is out. Windows itself still shows it in the taskbar and in its own media controls, so don't look there. Friends with a Moggtify older than 1.13 hear the songs but can't play along.
- **Removed the wrong song?** Click **Undo** in the note that comes up, and it's back in its place.
- **The host decides** whether everyone can play, pause and skip, or only the host. When somebody pauses, the others see who it was. Guests can always add to the queue, and their pause button then pauses just for them.
- **Spotify Free works.** You still hear Spotify's ads, and Moggtify puts you back in sync right after. The same happens after a dropped connection or a Spotify restart.
- **Leaving** stops the lobby's song for you. If Spotify itself still ties you to someone, in a Jam or because it plays on another device, the tab says so and has a button to end that.

Each person plays Spotify's music in their own Spotify; Spotify's audio is never streamed. Only files you add yourself go to the others: piece by piece through the lobby server, which passes them on without storing them. They stay on your PC, so stay in the lobby until they've played; when you leave, your files leave the queue with you. A small lobby server keeps only what's playing, the queue and who's in the lobby (Spotify display name and profile picture), and deletes all of it when the lobby ends. Whoever has the invite link sees the host's name on its page. Details: [together/README.md](together/README.md).

</details>

<details>
<summary><b>I already use Spicetify. Does Moggtify work with it?</b></summary>

<br>

Yes. Moggtify uses your existing engine (and updates it to the latest release), keeps your current theme and leaves extensions it doesn't manage alone. Because Moggtify didn't install the engine, Remove Moggtify leaves it in place. It does restore Spotify itself to the original, so run `spicetify apply` afterwards to bring your own setup back.

</details>

## How it works

```mermaid
flowchart LR
    loader["Moggtify.exe<br/>loader: Go + WebView2"]
    cli["Spicetify CLI<br/>official GitHub release"]
    market["Marketplace<br/>official GitHub release"]
    bundle["moggtify.js<br/>Hub, designs, extras, update notice"]
    spotify["Spotify desktop app<br/>patched client"]

    loader -->|"downloads + drives<br/>(hidden, no terminal)"| cli
    loader -->|downloads| market
    loader -->|generates| bundle
    cli -->|"backup · apply · restore"| spotify
    market -.->|custom app| spotify
    bundle -.->|extension| spotify
```

1. **The loader** (`Moggtify.exe`, Go + WebView2, one file of about 8 MB) copies itself to `%LOCALAPPDATA%\Programs\Moggtify` and registers with Windows: Start menu, desktop shortcut, *Installed apps* entry and an autostart entry for the update helper. Everything is per-user. The Linux version is the same program without WebView2 (see *Where things live*).
2. **The engine** is [Spicetify CLI](https://github.com/spicetify/cli). Moggtify downloads the latest release from GitHub, or updates the one you already have, and runs it in hidden processes, so you never see a terminal.
3. **The Marketplace** comes from its official GitHub release and is registered as a Spicetify custom app, together with the starter set.
4. **moggtify.js** is a single Spicetify extension the loader generates: Moggtify's runtime, designs and extras in one file. Designs are ordinary Spicetify color schemes; they set the same `--spice-*` variables every Spicetify theme uses.
5. **The Moggtify page** is a tiny Spicetify custom app (`runtime/app`), which is what puts the Moggtify icon in the top bar. The Hub renders into it, Marketplace included, so moggtify.js hides the Marketplace's own top-bar icon.
6. **Listen together** talks to a small lobby server ([`together/`](together/README.md), a Cloudflare Worker) over a WebSocket. The server only shares the lobby's state; every listener's Spotify plays the music itself, and Moggtify keeps everyone on the same song and second. When the queue is empty, the server asks one listener's Moggtify for similar songs, which it gets from Spotify. Audio files a listener adds go piece by piece from their Moggtify through the server to the others, who play them from memory.
7. **The update helper** (`Moggtify.exe --background`) starts when you log in, notices within seconds when a Spotify update replaced the patched client, and re-applies everything as soon as nothing is playing. It also looks for new Moggtify releases and installs them (see [How do Moggtify updates work?](#faq)). Spotify talks to it over `127.0.0.1` only, with a random per-install token; requests from any other website are refused. For Listen together it also reads songs from Spotify's Local Files, which a page can't: audio files only, and only from Downloads, Music and the folders of songs in Spotify's list. And it converts files that Spotify's browser can't play: a second Moggtify without a window reads them with WebView2 and writes WebM or Ogg, in a temporary folder that's removed right after.

<details>
<summary><b>Where things live</b></summary>

<br>

| What | Where |
|---|---|
| Moggtify | `%LOCALAPPDATA%\Programs\Moggtify` |
| Moggtify settings, WebView2 cache and update downloads | `%LOCALAPPDATA%\Moggtify` |
| Spicetify engine | `%LOCALAPPDATA%\spicetify` |
| Spicetify data (config, Marketplace, extensions) | `%APPDATA%\spicetify` |
| Spotify, patched in place | `%APPDATA%\Spotify` |
| Uninstall entry | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Moggtify` |
| Autostart (update helper) | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `Moggtify` |

On Linux:

| What | Where |
|---|---|
| Moggtify, settings and update downloads | `~/.local/share/moggtify` (the program is `bin/moggtify`) |
| App menu, terminal command | `~/.local/share/applications/moggtify.desktop`, `~/.local/bin/moggtify` |
| Autostart (update helper) | `~/.config/autostart/moggtify.desktop` |
| Spicetify engine, data and backup | `~/.spicetify`, `~/.config/spicetify`, `~/.local/state/spicetify` |
| Spotify, patched in place | where it's installed, e.g. `/usr/share/spotify` or Flatpak's `…/com.spotify.Client/…/files/extra/share/spotify` |

On Linux the window is a page that the program serves on `127.0.0.1` with a random token; it stops when the window is closed. Spotify's files are made writable with `chmod` through `sudo` (terminal) or `pkexec` (window), the same commands Spicetify's own guide uses. Everything else runs as you.

</details>

<details>
<summary><b>Command line</b></summary>

<br>

| Command | What it does |
|---|---|
| `Moggtify.exe` | Opens the loader. |
| `Moggtify.exe --uninstall` | Opens the loader in Remove mode (used by Windows Settings). |
| `Moggtify.exe --uninstall --quiet` | Uninstalls without a window. |
| `Moggtify.exe --background` | Runs the update helper (started at login). |
| `Moggtify.exe --convert <file> <new file> <bytes>` | Makes a video or M4A file playable in Spotify, with that many bytes at most (started by the update helper; not on Linux). |
| `Moggtify.exe --apply-update --from <old exe>` | Installs a downloaded update over the running version (started by the updater). |
| `Moggtify.exe --dump-extension <file>` | Writes the in-Spotify bundle to a file (development). |
| `Moggtify.exe --dump-update <file>` | Writes the update that Moggtify can load inside Spotify (a release file). |

On Linux the same flags work, plus `moggtify install | repair | uninstall | status | version | help` (`--no-launch` keeps Spotify closed after install or repair).

</details>

## Build from source

You need Windows 10 or 11, [Go](https://go.dev/dl/) (version in [`go.mod`](go.mod)) and PowerShell 5.1 or later. Node.js and Microsoft Edge are only needed for the UI previews.

```powershell
git clone https://github.com/caedesdev/moggtify
cd moggtify
.\build.ps1          # → dist\Moggtify.exe
```

For Linux, on any system with Go:

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/Moggtify-linux-amd64 ./src
```

`build.ps1` draws the icons if they're missing (`tools/make-icon.ps1`), installs [go-winres](https://github.com/tc-hib/go-winres) if needed to embed icon, manifest and version info, then builds a static GUI binary without a console (`CGO_ENABLED=0`, `-trimpath -ldflags "-s -w -H windowsgui"`).

> [!CAUTION]
> A loader you build is the real thing: Install, Repair and Remove act on your actual Spotify. Back it up first, or try it in Windows Sandbox or a VM.

**Tests**

```powershell
go vet ./...
go test ./...
```

Unit tests run against a throwaway `%APPDATA%` and `%LOCALAPPDATA%` and never start or stop Spotify. With Node.js on `PATH` they also syntax-check the generated `moggtify.js`.

The lobby server for Listen together has its own tests (`cd together`, then `npm test`); running and deploying it is covered in [together/README.md](together/README.md).

**Sandbox integration test.** Runs the real Spicetify engine (config, backup and apply, re-apply, restore) against a *copy* of Spotify. Use a separate terminal, because the unit tests read these variables too:

```powershell
$env:MOGG_SANDBOX     = "1"
$env:MOGG_SPOTIFY_DIR = "D:\mogg-sandbox\Spotify"    # copy of an un-modded %APPDATA%\Spotify
$env:SPICETIFY_CONFIG = "D:\mogg-sandbox\spicetify"  # holds config-xpui.ini
$env:SPICETIFY_STATE  = "D:\mogg-sandbox\state"      # Spicetify's backups
go test -run SandboxPatch -v ./src
```

> [!WARNING]
> `config-xpui.ini` must exist in that folder **before** the first run, with `spotify_path` and `prefs_path` pointing at the copy. Otherwise Spicetify generates one for your real Spotify. Full setup, plus the Spotify-update test: [CONTRIBUTING.md](CONTRIBUTING.md#sandbox-integration-tests).

**UI previews.** Work on the loader in a normal browser, with the Go bridge mocked:

```powershell
node tools/preview/build.mjs ui/index.html dist/preview/index.html
powershell -NoProfile -File tools/preview/screenshot.ps1 -Html ui/index.html -Out dist/shots
```

The first command writes a preview to open in any browser; add a query such as `?state=installed`, `?state=outdated` or `?state=fresh&click=install&hold=patch`. The second renders eight states (fresh, installed, outdated, nospotify, running, success, error, uninstall) to PNGs with headless Edge.

**More helpers**

- `go run ./src --dump-extension dist/moggtify.js` writes the in-Spotify bundle exactly as Install would.
- `go run ./src --dump-userscript dist/moggtify.user.js` writes Moggtify Web, the file the release ships. `node tools/check-userscript.mjs dist/moggtify.user.js` checks it; `node tools/web-check.mjs dist/moggtify.user.js` tries it on open.spotify.com in a headless Edge or Chrome with a temporary profile and saves screenshots.
- `go run ./src --dump-update dist/moggtify-runtime.js` writes the file for updates without the helper. The release workflow attaches it to the release and puts it on the `updates` branch (`tools/publish-update.sh`), because Spotify's page can't load release files. `node tools/check-update.mjs dist/moggtify.js dist/moggtify-runtime.js` checks it and how it starts; `tools/preview/spotify.html?upd=gh-available` plays the whole update through.
- Set `MOGG_DEBUG=1` before starting the loader to enable the WebView2 DevTools.
- Set `MOGG_UI=browser` to get the Linux-style window on Windows: the same page, served on `127.0.0.1` and opened in your browser. `MOGG_NO_BROWSER=1` only prints its address.
- `tools/linux-e2e.sh` is the Linux end-to-end test CI runs: it installs the real Spotify package, then install, the helper after a Spotify update, repair, the window and uninstall. It changes the system, so run it only in a throwaway VM.

## Project layout

```text
assets.go           embeds runtime/, ui/ and winres/icon-256.png for the Go binary
src/                Go application source (main.go, app.go, engine.go, catalog.go,
                    updater.go, webui.go, cli.go, bridge.go, localfiles.go, convert.go, sharing.go,
                    spotify.go, spotifyfind.go, setup.go, watcher.go, paths.go,
                    userscript.go, *_windows.go, *_linux.go, *_test.go)
ui/index.html       the loader UI: one self-contained HTML file, embedded into the exe
runtime/            runs inside Spotify: moggtify.js (Hub + updates), together.js (Listen together),
                    tags.js (title, artist and cover of audio files), opus.js (writes Ogg files),
                    loudness.js (how loud a file is), report.js ("Report a problem"),
                    convert.js + convert.html (make MP4 and M4A files playable; they run in the helper),
                    boot.js (starts an update that was loaded inside Spotify),
                    themes.json (designs), extensions.json + extensions/*.js (extras), app/ (the Moggtify page),
                    web/shim.js (Moggtify Web: finds Spotify's player and services in the web player)
together/           the lobby server for Listen together: a Cloudflare Worker, one Durable Object per lobby
tools/              make-icon.ps1, check-designs.mjs (design + contrast check), check-tags.mjs, check-convert.mjs, check-wheel.mjs,
                    check-invite.mjs (invite links), check-quiz.mjs (the song quiz with several people),
                    check-speed.mjs (Slowed & Sped up), check-loudness.mjs, check-report.mjs, linux-e2e.sh,
                    check-userscript.mjs + web-check.mjs (Moggtify Web),
                    check-update.mjs + publish-update.sh (updates from inside Spotify),
                    preview/ (mock bridge, mock Spotify player, preview build, headless screenshots)
winres/             icon PNGs and winres.json (manifest, version info) for go-winres
docs/screenshots/   images used in this README
docs/brand/         logo, glyph, lockup and the social preview image
.github/            CI and release workflows, bug report form, pull request template
build.ps1           release build → dist\Moggtify.exe
install.sh          the Linux one-line installer: download, verify, `moggtify install`
```

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, previews, tests and code style. For bugs, the [issue form](https://github.com/caedesdev/moggtify/issues/new/choose) asks for exactly what helps.

## Credits

- [Spicetify CLI](https://github.com/spicetify/cli) (LGPL-2.1), the engine that patches Spotify. The starter-set extensions and apps (Full App Display, Lyrics Plus and friends) ship with it.
- [Spicetify Marketplace](https://github.com/spicetify/marketplace), the store inside Spotify.
- Both are downloaded from their official GitHub releases at install time; Moggtify doesn't redistribute them.
- [Dial](https://github.com/eliottscherrer/dial) (MIT) showed how Spotify can play songs slower and faster. Slowed & Sped up works the same way, with code of its own.
- Built with [go-webview2](https://github.com/jchv/go-webview2) and [go-winres](https://github.com/tc-hib/go-winres).

## License

[MIT](LICENSE) © 2026 Moggtify contributors. Spicetify and the Marketplace are covered by their own licenses.

## Disclaimer

Moggtify is an independent community project. It is not affiliated with, endorsed by or connected to Spotify AB, and "Spotify" is a trademark of Spotify AB. Moggtify modifies the Spotify desktop client on your PC, which Spotify's terms may not allow: use it at your own risk and respect the [Spotify Terms of Use](https://www.spotify.com/legal/end-user-agreement/). Moggtify is not an ad blocker and does not unlock Premium features or download music.
