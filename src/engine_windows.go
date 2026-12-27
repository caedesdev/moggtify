//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"runtime"
)

const spiceBin = "spicetify.exe"

func spiceDir() string              { return filepath.Join(localAppData(), "spicetify") }
func defaultSpiceConfigDir() string { return filepath.Join(roamingAppData(), "spicetify") }
func defaultSpiceStateDir() string  { return filepath.Join(roamingAppData(), "spicetify") }

func engineArch() string {
	switch runtime.GOARCH {
	case "arm64":
		return "arm64"
	case "386":
		return "x32"
	}
	return "x64"
}

// engineAsset is the engine's release file for this PC.
func engineAsset(version string) string {
	return fmt.Sprintf("spicetify-%s-windows-%s.zip", version, engineArch())
}

func extractEngine(archive, dst string) error { return unzipTo(archive, dst, "") }

// The engine finds Spotify on Windows by itself.
func enginePathArgs() []string { return nil }

const (
	lockedSpotifyMessage = "The Microsoft Store version of Spotify can't be modded. Uninstall it, install Spotify from spotify.com/download and run Moggtify again."
	noSpotifyMessage     = "Spotify isn't installed. Get it from spotify.com/download, sign in once, then run Moggtify again."
)

// spotifyReady: Spicetify itself says when Spotify never ran.
func spotifyReady() error { return nil }

// Spotify's folder belongs to the user on Windows.
func prepareSpotifyFiles() error { return nil }
