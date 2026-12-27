package main

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

type SpotifyInfo struct {
	Found    bool   `json:"found"`
	Store    bool   `json:"store"` // a locked build was found instead: Microsoft Store (Windows) or Snap (Linux)
	Dir      string `json:"dir"`
	Exe      string `json:"exe"`
	Version  string `json:"version"`
	Running  bool   `json:"running"`
	Status   string `json:"status"`   // clean | patched | outdated | missing
	Writable bool   `json:"writable"` // this user may change Spotify's files (Linux asks once otherwise)
}

func appsDir() string { return filepath.Join(spotifyDir(), "Apps") }
func spaPath() string { return filepath.Join(appsDir(), "xpui.spa") }
func xpuiDir() string { return filepath.Join(appsDir(), "xpui") }

func detectSpotify() SpotifyInfo {
	info := SpotifyInfo{Dir: spotifyDir(), Exe: spotifyExe()}
	if exists(info.Exe) {
		info.Found = true
		info.Version = spotifyVersion()
	} else {
		// Store and Snap builds live in sealed folders we can't patch.
		info.Store = lockedSpotify()
	}
	info.Running = len(spotifyPIDs()) > 0
	info.Status = patchStatus()
	info.Writable = !info.Found || spotifyWritable()
	return info
}

// patchStatus reports what state Spotify's interface files are in.
//
//	clean    – vanilla (xpui.spa present, nothing extracted)
//	patched  – Spicetify applied
//	outdated – patched before, but a Spotify update put a fresh xpui.spa back
//	missing  – neither found
func patchStatus() string {
	spa := exists(spaPath())
	idx, err := os.ReadFile(filepath.Join(xpuiDir(), "index.html"))
	modded := err == nil && strings.Contains(strings.ToLower(string(idx)), "spicetify")
	switch {
	case modded && !spa:
		return "patched"
	case spa && err == nil:
		return "outdated"
	case spa:
		return "clean"
	case err == nil:
		return "patched" // extracted by another tool; Spicetify can take over
	default:
		return "missing"
	}
}

// launchedVersion is the version Spotify noted down when it last started.
func launchedVersion() string {
	b, err := os.ReadFile(filepath.Join(spotifyDataDir(), "prefs"))
	if err != nil {
		return ""
	}
	return prefsValue(string(b), "app.last-launched-version")
}

// spotifyNow is what the background helper looks at before it closes Spotify.
type spotifyNow struct {
	Files      time.Time // date of its interface files, another one after every update
	Installing bool      // Spotify's own installer is at work
	Launched   bool      // the installed version has been open before
	Running    bool
	Since      time.Time // when it was opened
	Playing    bool      // music, a podcast or an ad
	Sure       bool      // false: can't tell whether something plays
}

func lookAtSpotify() spotifyNow {
	var s spotifyNow
	if fi, err := os.Stat(spaPath()); err == nil {
		s.Files = fi.ModTime()
	}
	pids := spotifyPIDs()
	if s.Running = len(pids) > 0; s.Running {
		s.Since = spotifySince(pids)
		s.Playing, s.Sure = spotifyPlaying(pids)
	}
	s.Installing = spotifyInstalling()
	s.Launched = spotifyLaunched(s.Since)
	return s
}

// noProcessControl disables killing/starting Spotify (used by tests so a
// real running Spotify is never touched).
var noProcessControl bool
