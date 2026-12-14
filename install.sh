#!/bin/sh
# Moggtify for Linux: downloads the newest release, checks it against its
# published SHA-256 and runs `moggtify install`.
#
#   curl -fsSL https://raw.githubusercontent.com/caedesdev/moggtify/main/install.sh | sh
#
# Moggtify then lives in ~/.local/share/moggtify, in your app menu and as
# `moggtify` in the terminal. `moggtify uninstall` takes it all back out.
set -eu

repo="caedesdev/moggtify"
asset="Moggtify-linux-amd64"

case "$(uname -s)/$(uname -m)" in
  Linux/x86_64 | Linux/amd64) ;;
  *)
    echo "Moggtify for Linux needs a 64-bit Intel or AMD PC: Spotify has no Linux build for $(uname -m)." >&2
    exit 1 ;;
esac
if [ "$(id -u)" = 0 ]; then
  echo "Run this as yourself, not as root: Moggtify asks for your password when it needs it." >&2
  exit 1
fi
command -v curl >/dev/null 2>&1 || { echo "Please install curl first." >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
base="https://github.com/$repo/releases/latest/download"

echo "Downloading Moggtify …"
curl -fsSL -o "$tmp/moggtify" "$base/$asset"
curl -fsSL -o "$tmp/moggtify.sha256" "$base/$asset.sha256"
want=$(cut -c1-64 "$tmp/moggtify.sha256")
got=$(sha256sum "$tmp/moggtify" | cut -c1-64)
if [ "$want" != "$got" ]; then
  echo "The download doesn't match its published checksum, so it was thrown away. Try again." >&2
  exit 1
fi
chmod +x "$tmp/moggtify"

# The installer copies itself to ~/.local/share/moggtify/bin, so the
# download can go afterwards. </dev/tty lets sudo ask for the password even
# when this script comes through a pipe.
if (exec </dev/tty) 2>/dev/null; then
  "$tmp/moggtify" install "$@" </dev/tty
else
  "$tmp/moggtify" install "$@"
fi
