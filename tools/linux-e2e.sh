#!/usr/bin/env bash
# End-to-end test of the Linux version against the real Spotify package:
# install, the helper after a Spotify update, repair, the window's bridge,
# uninstall. It installs Spotify with apt and changes its files, so run it
# only in CI or a throwaway VM (it needs passwordless sudo, like CI has).
#
#   tools/linux-e2e.sh dist/Moggtify-linux-amd64
set -euo pipefail

bin=$(realpath "${1:-dist/Moggtify-linux-amd64}")
app=~/.local/share/moggtify/bin/moggtify
spotify=/usr/share/spotify
work=$(mktemp -d)
# The helper asks Spotify over the desktop's media controls whether it plays.
# There's no desktop here, so this file answers.
mkdir "$work/bin"
printf '#!/bin/sh\ncat "%s"\n' "$work/playback" > "$work/bin/dbus-send"
chmod +x "$work/bin/dbus-send"
export PATH="$work/bin:$PATH"
step=0
ok() { step=$((step + 1)); printf '%2d. ok  %s\n' "$step" "$*"; }
fail() {
  echo "FAIL: $*" >&2
  [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=Linux end-to-end::$*"
  exit 1
}
# Anything else that stops the script shows up in the run's summary, too.
[ -z "${GITHUB_ACTIONS:-}" ] || trap 'echo "::error title=Linux end-to-end::line $LINENO: $BASH_COMMAND"' ERR
has() { grep -q -- "$2" <<<"$1"; } # no pipes into grep -q: with pipefail a closed pipe fails the writer
helper() { pgrep -f "$app --background" >/dev/null; }
nohelper() { ! helper; }
gone() { ! kill -0 "$1" 2>/dev/null || grep -q '^State:[[:space:]]*Z' "/proc/$1/status" 2>/dev/null; } # exited (maybe not reaped yet)
modded() { has "$("$app" status)" "Mod:         modded"; }
status() { "$app" status; }
waitfor() { # seconds, command...
  local end=$((SECONDS + $1)); shift
  until "$@"; do [ $SECONDS -lt $end ] || return 1; sleep 1; done
}

[ -x "$bin" ] || fail "no program at $bin"
sudo -n true 2>/dev/null || fail "needs passwordless sudo (CI or a throwaway VM)"

# Spotify from Spotify's own repository, checked against its index.
index=$(curl -fsSL https://repository.spotify.com/dists/stable/non-free/binary-amd64/Packages)
read -r ver file sum < <(awk 'BEGIN { RS = "" } {
  pkg = ""; v = ""; f = ""; s = ""; n = split($0, L, "\n")
  for (i = 1; i <= n; i++) {
    if (L[i] ~ /^Package: /) pkg = substr(L[i], 10)
    if (L[i] ~ /^Version: /) v = substr(L[i], 10)
    if (L[i] ~ /^Filename: /) f = substr(L[i], 11)
    if (L[i] ~ /^SHA256: /) s = substr(L[i], 9)
  }
  if (pkg == "spotify-client") print v, f, s
}' <<<"$index" | sort -V | tail -n 1)
[ -n "${file:-}" ] || fail "spotify-client not in Spotify's package index"
deb="$work/spotify.deb"
curl -fsSL -o "$deb" "https://repository.spotify.com/$file"
echo "$sum  $deb" | sha256sum -c --quiet - || fail "spotify.deb doesn't match the index"
sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$deb" >/dev/null
[ -f "$spotify/Apps/xpui.spa" ] || fail "Spotify has no xpui.spa"
[ ! -w "$spotify/Apps" ] || fail "the test needs Spotify's files to belong to root"
# Spotify writes its prefs on the first start; nobody starts it here.
mkdir -p ~/.config/spotify
printf 'app.last-launched-version="%s"\n' "${ver#*:}" > ~/.config/spotify/prefs
ok "Spotify ${ver#*:} installed"

out=$("$bin" status)
echo "$out"
has "$out" "Mod:         original" || fail "status before install"
has "$out" "belong to the system" || fail "status should say the files belong to root"
ok "status finds Spotify"

# No terminal and no desktop here: Moggtify gets write access with sudo -n.
"$bin" install --no-launch
grep -qi spicetify "$spotify/Apps/xpui/index.html" || fail "xpui not patched"
[ ! -e "$spotify/Apps/xpui.spa" ] || fail "xpui.spa still there"
grep -q '"platform":"linux"' "$spotify/Apps/xpui/extensions/moggtify.js" || fail "runtime doesn't know it's on Linux"
has "$(status)" "Mod:         modded" || fail "status after install"
ok "install patches Spotify"

[ -x "$app" ] || fail "program not installed"
grep -q "Exec=\"$app\"" ~/.local/share/applications/moggtify.desktop || fail "menu entry"
grep -q -- "--background" ~/.config/autostart/moggtify.desktop || fail "autostart entry"
[ "$(readlink ~/.local/bin/moggtify)" = "$app" ] || fail "~/.local/bin/moggtify"
[ -f ~/.local/state/spicetify/Backup/xpui.spa ] || fail "no backup of the original"
grep -Eq "^spotify_path *= */usr/share/spotify" ~/.config/spicetify/config-xpui.ini || fail "engine doesn't point at Spotify"
waitfor 10 helper || fail "background helper not running"
ok "app menu, autostart, terminal command, backup, background helper"

# The window: the page and its bridge, the way the browser uses them.
MOGG_NO_BROWSER=1 "$app" >"$work/ui.log" 2>&1 &
ui=$!
waitfor 10 grep -q "open at" "$work/ui.log" || { cat "$work/ui.log"; fail "the window didn't start"; }
url=$(grep -o 'http://127\.0\.0\.1:[0-9]*/app/[0-9a-f]*' "$work/ui.log")
token=${url##*/}
base=${url%/app/*}
rpc() { curl -s -o "$work/rpc.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' "$@" -d '[]'; }
curl -fsS -o "$work/page.html" "$url"
grep -q '"mogg_install"' "$work/page.html" || fail "page without its bridge"
[ "$(rpc -H "X-Moggtify-Token: $token" "$base/rpc/mogg_state")" = 200 ] || fail "state call"
for want in '"platform":"linux"' '"status":"patched"' '"installed":true'; do
  grep -q "$want" "$work/rpc.json" || { cat "$work/rpc.json"; fail "state lacks $want"; }
done
[ "$(rpc -H "X-Moggtify-Token: nope" "$base/rpc/mogg_state")" = 401 ] || fail "a wrong token got in"
[ "$(rpc -H "X-Moggtify-Token: $token" -H "Origin: https://evil.example" "$base/rpc/mogg_state")" = 403 ] || fail "another website got in"
has "$(MOGG_NO_BROWSER=1 "$app")" "already open at $url" || fail "a second start must reuse the window"
rpc -H "X-Moggtify-Token: $token" "$base/rpc/mogg_quit" >/dev/null || true
waitfor 10 gone "$ui" || fail "the window didn't quit"
wait "$ui" || fail "the window ended with an error"
ok "window: state, token and origin checks, one window only, quit"

# A Spotify update brings back a fresh, root-owned client. The helper
# notices within a minute and switches the mod back on (sudo -n works here;
# on a desktop it shows a notification instead).
sudo dpkg -i "$deb" >/dev/null
waitfor 150 modded || { status; fail "the helper didn't switch the mod back on"; }
ok "the helper switches the mod back on after a Spotify update"

# Another update while Spotify is open and plays: the helper leaves it alone
# until the music has been off for a minute. Nobody can sign in to Spotify
# here, so a program of that name stands in for it.
cp /bin/bash "$work/spotify"
"$work/spotify" -c 'sleep 600; true' &
player=$!
echo "variant Playing" > "$work/playback"
sudo dpkg -i "$deb" >/dev/null
sleep 75
if gone "$player"; then fail "the helper closed Spotify in the middle of a song"; fi
if modded; then fail "modded while Spotify runs"; fi
echo "variant Paused" > "$work/playback"
waitfor 150 modded || { status; fail "the helper didn't go on after the music stopped"; }
waitfor 10 gone "$player" || fail "Spotify wasn't restarted"
ok "the helper waits until nothing plays"

# The same by hand: helper off, update, repair.
pkill -TERM -f "$app --background" || fail "no helper to stop"
waitfor 10 nohelper || fail "helper ignores SIGTERM"
sudo dpkg -i "$deb" >/dev/null
has "$(status)" "updated, mod switched off" || fail "status after a Spotify update"
"$app" repair --no-launch
has "$(status)" "Mod:         modded" || fail "repair didn't patch"
waitfor 10 helper || fail "repair didn't start the helper again"
ok "repair after a Spotify update"

"$app" uninstall
[ -f "$spotify/Apps/xpui.spa" ] || fail "original not restored"
[ ! -e "$spotify/Apps/xpui" ] || fail "patched files left"
has "$("$bin" status)" "Mod:         original" || fail "status after uninstall"
for p in ~/.local/share/moggtify ~/.local/share/applications/moggtify.desktop ~/.config/autostart/moggtify.desktop \
  ~/.local/bin/moggtify ~/.spicetify ~/.config/spicetify ~/.local/state/spicetify; do
  [ ! -e "$p" ] || fail "$p left behind"
done
waitfor 10 nohelper || fail "background helper still running"
ok "uninstall puts the original back and leaves nothing"

echo
echo "all good"
