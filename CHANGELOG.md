# Changelog

The release workflow puts the section of the tagged version at the top of the GitHub release notes, and Moggtify shows those notes in Spotify's "What's new".

## 1.13.0

- Listen together: a **song quiz**. Everyone in the lobby hears the same seconds of a song and picks its title from four. Everyone who's right gets points, and the faster you are, the more. Start one on the Together tab with one of your playlists or your Liked Songs. Friends need this version to play along; with an older one they hear the songs.
- Listen together: removed the wrong song? **Undo** puts it back where it was, also a whole playlist or everything after *Clear all*.
- Listen together: your own files are now about as loud as Spotify's songs. Moggtify measures them the way Spotify does and follows *Volume normalization* in Spotify's settings.
- New extra: **Slowed & Sped up** plays songs slower or faster, pitch included. Switch it on in the Extras tab, then use the new button in the player bar: *Slowed*, *Normal*, *Sped up*, or anything from 0.5 to 1.5 times the speed. Your playlist and what comes next stay as they are. In a lobby everything plays at normal speed, so you all hear the same. It works for songs in the desktop app, not for podcasts, videos and your own files.
- New on the Updates tab: **Report a problem**. It collects your versions, what's switched on, the last errors and who stopped the music, and fills in the form on GitHub. No songs, no names, and nothing is sent until you send it.
- Fixed: the main button on the Config tab was hard to read while the mouse was on it.

## 1.12.0

- Listen together: **invite links**. Click **Copy invite link** in your lobby and send it to your friends. The link opens Spotify and puts them right in the lobby, without typing a code. Whoever doesn't have Moggtify yet finds the download there.
- The links work on Windows and Linux, and in the web player with Moggtify Web. Your friends need this version, too. With an older one they still get in with the code.
- If you're in a lobby already, a link asks before you switch. Pasting a link into the code field works as well.

## 1.11.0

- Listen together: **MP4, MOV and M4V videos now play right in Spotify**, with picture and sound. Spotify can't play them itself, so Moggtify converts them on your PC when you add them. *Up next* shows how far it is, and the music goes on meanwhile. A song's video takes about 20 seconds with a recent graphics card, a minute or two without.
- Listen together: videos may have up to 2 GB now, because Moggtify makes them small enough for the trip. The picture gets 720p at most, less if the video is long. From 20 minutes on, only the sound goes in.
- Listen together: M4A files play in Spotify too, also the ones from Local Files.
- When a friend on the web or with an older Moggtify adds an MP4, your Spotify now plays it as well.
- Converting works on Windows, with Moggtify's helper running in the background, as it does by default. iPhone videos (HEVC) also need the "HEVC Video Extensions" from the Microsoft Store, if your PC doesn't have them yet. Where nothing can be converted, videos are shared as before.

## 1.10.1

- Listen together: `.mov` and `.m4v` video files are now supported alongside `.mp4` and `.webm`.
- Listen together: videos whose codec Spotify Desktop can't decode natively (like **HEVC / H.265** from QuickTime `.mov` or iPhone clips) are no longer rejected or removed — their exact length is read straight from the file header, everyone in the lobby can download them with one click, and they still play directly in browsers that support the codec.
- Listen together: video playback no longer flickers or pauses when the Together tab redraws.

## 1.10.0

- Listen together: anyone in the lobby can download shared files with the new **Download** button on *Now playing* and on every file row in *Up next* (even before it starts playing).
- Listen together: MP4 (and WebM) video files can now be added to the queue and played in sync for everyone right inside the Together tab, with a preview thumbnail and fullscreen button.
- New **Blade Aura Pro** brand logo, app icon and Spotify top-bar glyph.
- Cleaned up the repository root by moving the Go source files into `src/`.

## 1.9.4

- After a Spotify update, Moggtify no longer restarts Spotify while you're listening. It does that right when Spotify opens, or once nothing has played for a minute. And if setting up fails, Spotify isn't closed again every few minutes.
- Listen together: when somebody pauses the music for everyone, the others see who it was.
- Wheel Volume: a swipe on a touchpad no longer takes the volume all the way down. One swipe changes it by 20 % at most, and swiping sideways leaves it alone.
- Fixed: Repair could fail after a new version of Spicetify had come out.

## 1.9.3

- Listen together: when one of your own files plays, Spotify's player shows it for everyone in the lobby, with cover, title, artist and time. The time bar and the buttons there move the file.
- Files bring their cover along, on the Together tab too. Title, artist and cover are read from MP3, FLAC, M4A, OGG and WAV files.
- Fixed: clicking a radio while a file was playing did nothing.
- Fixed: double-clicking the cover in the player opens Stage again.
- Fixed: on open.spotify.com, notices could show up as bare text at the bottom and push the page up.

## 1.9.2

- **Update now** also works when Moggtify's helper isn't running: the update downloads right inside Spotify, then you click **Reload now**. No browser, no installer.
- When Spotify starts before the helper, Moggtify waits for it instead of asking you to download the update by hand.
- Fixed: the update notification was missing its progress bar.

## 1.9.1

- The tabs on the Moggtify page are plain words now, without boxes and icons. All of them stay in sight: in a narrow window they move to a second row, so Config and Updates no longer fall off the edge.
- Vibe Glow doesn't make Spotify stutter any more when the song changes.
- With Ambient or a Glass design, the list no longer shines through the top of the Moggtify page while you scroll.

## 1.9.0

- Listen together: the music doesn't stop any more. When the queue is empty, the lobby goes on with similar songs from Spotify's song radio. The host can switch that off on the Together tab.
- Spotify's Local Files work in a lobby. Right-click the folder or a song in it and choose **Add to lobby**, or click a song to play it for everyone.
- Big WAV and FLAC files reach the others much faster: Moggtify makes them smaller for the trip, and they may now have up to 100 MB. You keep hearing the original.
- When you leave a lobby, its song stops for you. If Spotify itself still ties you to someone, in a Jam or because it plays on another device, the Together tab says so and has a button to end that.
- Fixed: after clicking something that can't be played, the next song you picked could take up to 12 seconds to start for you.

## 1.8.0

- Listen together: play audio files from your PC for everyone in the lobby. Click **Add a file** under *Up next*, or drop MP3, M4A, OGG, WAV or FLAC files (up to 40 MB each) on the Together tab. Title and artist come from the file's tags or name.
- Everyone hears your file at the same second once they've loaded it. It goes to the others through the lobby server and isn't stored anywhere, so stay in the lobby until it has played: when you leave, your files leave with you.
- The Marketplace no longer has its own icon in Spotify's top bar. It's in the Moggtify Hub, in the Marketplace tab.

## 1.7.0

- New: Moggtify Web, for Spotify's web player in Chrome, Edge and Firefox, and on Android in Firefox. Designs, the Studio, extras, configs and Listen together come along. Install a userscript manager (Tampermonkey or Violentmonkey) and then moggtify.user.js from the release page; the README shows how.
- Listen together across Windows, Linux and the web: everyone joins the same lobby, wherever they listen.

## 1.6.0

- New: Moggtify for Linux, for Spotify from Flathub, your package manager, the AUR or spotify-launcher. It installs with one command, shown in the README and on the release page.
- If Spotify is installed for the whole system, Linux asks for your password once, so Moggtify may change its files. When a Spotify update switches the mod off, you get a notification, and **Repair** switches it back on.
- On Linux, Moggtify opens in its own window and also works from the terminal: `moggtify install`, `repair`, `uninstall` and `status`.

## 1.5.1

- Listen together: right-click a song, album or playlist and choose **Add to lobby**.
- A playlist or album now shows up in the lobby's queue as one entry with its cover. Click it to see its songs, or play or remove it as a whole.
- Spotify's own "Add to queue" and dragging songs into the queue go to the lobby too, even while an ad is playing.

## 1.5.0

- New: Listen together. Start a lobby in the new Together tab, share the code, and everyone hears the same song at the same second. Spotify Free works too.
- Everyone in the lobby can add songs, albums and playlists to its queue. The host decides whether everyone can play, pause and skip.
- After an ad, a dropped connection or a Spotify restart, you're back in sync on your own.

## 1.4.2

- Fixed: clicking a Marketplace category (Extensions, Themes, Snippets, Apps, Installed) inside Moggtify did nothing.

## 1.4.1

- Fixed: the Marketplace categories (Extensions, Themes, Snippets, Apps, Installed) sat on top of the Moggtify header. They now sit inside the Marketplace tab.

## 1.4.0

- The full Marketplace now lives inside Moggtify: browse, search and install right in the Marketplace tab.
- What Moggtify set up for you is still there, folded away below the Marketplace.
- The Updates tab no longer lists the engine version.
- Moggtify updates now refresh its page right away, without waiting for a full re-apply.

## 1.3.0

- New Config tab in the Hub: export your setup as a JSON file and import it again.
- Import or export everything, or only designs, extras, or extensions & apps.
- Drop a config file anywhere on the tab, or paste a code with Ctrl+V.
- See what changes before anything is imported. Private data is never exported.

## 1.2.0

- Moggtify now updates itself: automatically, after asking, or not at all.
- New update notification at the top right of Spotify, with live progress.
- Moggtify has its own page, with an icon next to the Marketplace.
- The M button next to the profile picture is gone.
- Cleaner Hub with Marketplace and Updates tabs.
- Faster start in Spotify: less work until you open the Hub.
- Downloads are checked against the release checksum before they are installed.
- The loader shows new versions and installs them with one click.
