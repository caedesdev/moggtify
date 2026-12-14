package main

// Linux keeps Spotify in different places depending on how it was
// installed. These helpers are plain functions on slash paths, so they are
// tested on every system; spotify_linux.go uses them with the real files.

import (
	"path"
	"strings"
)

type spotifyInstall struct {
	Dir   string // the folder with the spotify program and Apps/
	Kind  string // native | flatpak | launcher
	Prefs string // Spotify's prefs file for this install
}

const flatpakID = "com.spotify.Client"

// spotifyInstalls lists where Spotify can live on Linux, in the order the
// engine itself looks: distro and spotify.com packages, spotify-launcher,
// then Flatpak (system-wide and per user).
func spotifyInstalls(home, configHome string) []spotifyInstall {
	native := path.Join(configHome, "spotify", "prefs")
	flat := path.Join(home, ".var", "app", flatpakID, "config", "spotify", "prefs")
	flatDir := path.Join("app", flatpakID, "x86_64", "stable", "active", "files", "extra", "share", "spotify")
	return []spotifyInstall{
		{"/opt/spotify", "native", native},
		{"/opt/spotify/spotify-client", "native", native},
		{"/usr/share/spotify", "native", native},
		{"/usr/libexec/spotify", "native", native},
		{"/usr/share/spotify-client", "native", native},
		{"/usr/lib64/spotify-client", "native", native},
		{path.Join(home, ".local", "share", "spotify-launcher", "install", "usr", "share", "spotify"), "launcher", native},
		{path.Join("/var/lib/flatpak", flatDir), "flatpak", flat},
		{path.Join(home, ".local", "share", "flatpak", flatDir), "flatpak", flat},
	}
}

// installKind tells how the Spotify in dir was installed.
func installKind(dir string) string {
	switch {
	case strings.Contains(dir, "/"+flatpakID+"/"):
		return "flatpak"
	case strings.Contains(dir, "/spotify-launcher/"):
		return "launcher"
	}
	return "native"
}

// pickSpotify chooses the install to mod. One that has run before (its
// prefs file exists) wins over one that never started.
func pickSpotify(list []spotifyInstall, exists func(string) bool) (spotifyInstall, bool) {
	first := -1
	for i, s := range list {
		if !exists(path.Join(s.Dir, "spotify")) || !exists(path.Join(s.Dir, "Apps")) {
			continue
		}
		if exists(s.Prefs) {
			return s, true
		}
		if first < 0 {
			first = i
		}
	}
	if first >= 0 {
		return list[first], true
	}
	return spotifyInstall{}, false
}

// prefsValue reads one key of Spotify's prefs file: key=value lines with the
// value in quotes, e.g. app.last-launched-version="1.2.48.405".
func prefsValue(text, key string) string {
	for _, line := range strings.Split(text, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if ok && strings.TrimSpace(k) == key {
			return strings.Trim(strings.TrimSpace(v), `"`)
		}
	}
	return ""
}
