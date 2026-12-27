//go:build linux

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const spiceBin = "spicetify"

// The same places Spicetify's own Linux installer and the engine use.
func spiceDir() string              { return filepath.Join(homeDir(), ".spicetify") }
func defaultSpiceConfigDir() string { return filepath.Join(configHome(), "spicetify") }
func defaultSpiceStateDir() string  { return filepath.Join(stateHome(), "spicetify") }

// engineAsset is the engine's release file. Spicetify (like Spotify) only
// ships a 64-bit Intel/AMD build for Linux.
func engineAsset(version string) string {
	return fmt.Sprintf("spicetify-%s-linux-amd64.tar.gz", version)
}

func extractEngine(archive, dst string) error {
	if err := untarGzTo(archive, dst); err != nil {
		return err
	}
	return os.Chmod(filepath.Join(dst, spiceBin), 0o755)
}

// enginePathArgs points the engine at the Spotify Moggtify found: the engine
// doesn't look for the prefs file of the Flatpak build by itself.
func enginePathArgs() []string {
	s := currentSpotify()
	return []string{"spotify_path", s.Dir, "prefs_path", s.Prefs}
}

const (
	lockedSpotifyMessage = "The Snap version of Spotify can't be modded: Snap keeps its files read-only. Remove it (sudo snap remove spotify), install Spotify from Flathub or spotify.com/download/linux and run Moggtify again."
	noSpotifyMessage     = "Spotify isn't installed. Get it from Flathub or spotify.com/download/linux, sign in once, then run Moggtify again."
)

// spotifyReady checks that Spotify ran once: the engine needs the prefs
// file Spotify writes on its first start.
func spotifyReady() error {
	if exists(currentSpotify().Prefs) {
		return nil
	}
	return errors.New("Open Spotify once and sign in, then run Moggtify again. Spotify writes its settings file on the first start, and Moggtify needs it.")
}
