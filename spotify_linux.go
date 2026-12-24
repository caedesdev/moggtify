//go:build linux

package main

import (
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const spotifyDownloadPage = "https://www.spotify.com/download/linux/"

// currentSpotify is the Spotify install Moggtify works on.
// MOGG_SPOTIFY_DIR (and MOGG_SPOTIFY_PREFS) point it elsewhere for tests.
func currentSpotify() spotifyInstall {
	nativePrefs := filepath.Join(configHome(), "spotify", "prefs")
	if v := os.Getenv("MOGG_SPOTIFY_DIR"); v != "" {
		s := spotifyInstall{Dir: v, Kind: installKind(v), Prefs: os.Getenv("MOGG_SPOTIFY_PREFS")}
		if s.Prefs == "" {
			s.Prefs = nativePrefs
			if s.Kind == "flatpak" {
				s.Prefs = filepath.Join(homeDir(), ".var", "app", flatpakID, "config", "spotify", "prefs")
			}
		}
		return s
	}
	list := spotifyInstalls(homeDir(), configHome())
	// Like the engine: a spotify program on PATH that leads to an install
	// comes first.
	if p, err := exec.LookPath("spotify"); err == nil {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			dir := filepath.Dir(real)
			list = append([]spotifyInstall{{Dir: dir, Kind: installKind(dir), Prefs: nativePrefs}}, list...)
		}
	}
	if s, ok := pickSpotify(list, exists); ok {
		return s
	}
	return spotifyInstall{Dir: "/usr/share/spotify", Kind: "native", Prefs: nativePrefs}
}

func spotifyDir() string { return currentSpotify().Dir }
func spotifyExe() string { return filepath.Join(spotifyDir(), "spotify") }

// spotifyDataDir holds what Spotify remembers: prefs and Users/.
func spotifyDataDir() string { return filepath.Dir(currentSpotify().Prefs) }

// spotifyVersion comes from the prefs file: Spotify notes the version it
// last started with.
func spotifyVersion() string { return launchedVersion() }

// lockedSpotify: the Snap build is read-only, Spicetify can't patch it.
func lockedSpotify() bool {
	return exists("/snap/bin/spotify") || exists("/var/lib/snapd/snap/bin/spotify")
}

// spotifyWritable reports whether this user may change Spotify's interface
// files: the Spotify folder itself and everything in Apps/.
func spotifyWritable() bool {
	dir := spotifyDir()
	if unix.Access(dir, unix.W_OK) != nil {
		return false
	}
	ok := true
	_ = filepath.WalkDir(filepath.Join(dir, "Apps"), func(p string, d fs.DirEntry, err error) error {
		if err != nil || unix.Access(p, unix.W_OK) != nil {
			ok = false
			return fs.SkipAll
		}
		return nil
	})
	return ok
}

/* ---- processes ---- */

// spotifyPIDs lists this user's Spotify processes (Flatpak ones included).
func spotifyPIDs() []int {
	if noProcessControl {
		return nil
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	uid := uint32(os.Getuid())
	var pids []int
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		comm, err := os.ReadFile("/proc/" + e.Name() + "/comm")
		if err != nil || strings.TrimSpace(string(comm)) != "spotify" {
			continue
		}
		var st syscall.Stat_t
		if syscall.Stat("/proc/"+e.Name(), &st) != nil || st.Uid != uid {
			continue
		}
		pids = append(pids, pid)
	}
	return pids
}

// spotifySince is when Spotify was opened: the start of its oldest process.
func spotifySince(pids []int) time.Time {
	uptime, _ := os.ReadFile("/proc/uptime")
	var oldest time.Duration
	for _, pid := range pids {
		stat, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
		if age, ok := processAge(string(stat), string(uptime)); ok && age > oldest {
			oldest = age
		}
	}
	return time.Now().Add(-oldest)
}

// spotifyPlaying asks Spotify itself, over the desktop's media controls
// (MPRIS), with whichever of these tools is there.
func spotifyPlaying([]int) (playing, sure bool) {
	const name, object, player = "org.mpris.MediaPlayer2.spotify", "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player"
	for _, c := range [][]string{
		{"dbus-send", "--session", "--print-reply=literal", "--reply-timeout=2000", "--dest=" + name, object, "org.freedesktop.DBus.Properties.Get", "string:" + player, "string:PlaybackStatus"},
		{"busctl", "--user", "--timeout=2", "get-property", name, object, player, "PlaybackStatus"},
		{"gdbus", "call", "--session", "--timeout=2", "--dest", name, "--object-path", object, "--method", "org.freedesktop.DBus.Properties.Get", player, "PlaybackStatus"},
	} {
		if out, err := exec.Command(c[0], c[1:]...).Output(); err == nil {
			return playbackStatus(string(out))
		}
	}
	return false, false
}

// spotifyInstalling: package managers replace the files in one go.
func spotifyInstalling() bool { return false }

// spotifyLaunched reports whether the installed version has been open before.
// Only Spotify's prefs name a version here; a running Spotify is through with
// starting once it has written them.
func spotifyLaunched(since time.Time) bool {
	if since.IsZero() {
		return true
	}
	fi, err := os.Stat(currentSpotify().Prefs)
	return err == nil && fi.ModTime().After(since)
}

// closeSpotify asks Spotify to quit, then makes sure it's gone.
func closeSpotify() (wasRunning bool) {
	if len(spotifyPIDs()) == 0 {
		return false
	}
	signalAll := func(sig syscall.Signal) {
		for _, pid := range spotifyPIDs() {
			_ = syscall.Kill(pid, sig)
		}
	}
	gone := func(d time.Duration) bool {
		deadline := time.Now().Add(d)
		for len(spotifyPIDs()) > 0 {
			if time.Now().After(deadline) {
				return false
			}
			time.Sleep(200 * time.Millisecond)
		}
		return true
	}
	signalAll(syscall.SIGTERM)
	if !gone(5 * time.Second) {
		signalAll(syscall.SIGKILL)
		gone(3 * time.Second)
	}
	time.Sleep(350 * time.Millisecond)
	return true
}

// startSpotify starts Spotify the way its install expects: Flatpak through
// flatpak, spotify-launcher through the launcher.
func startSpotify() error {
	if noProcessControl {
		return nil
	}
	s := currentSpotify()
	var cmd *exec.Cmd
	switch s.Kind {
	case "flatpak":
		if p, err := exec.LookPath("flatpak"); err == nil {
			cmd = exec.Command(p, "run", flatpakID)
		}
	case "launcher":
		if p, err := exec.LookPath("spotify-launcher"); err == nil {
			cmd = exec.Command(p)
		}
	}
	if cmd == nil {
		if !exists(spotifyExe()) {
			return errors.New("spotify not found")
		}
		cmd = exec.Command(spotifyExe())
		cmd.Dir = s.Dir
	}
	return startDetached(cmd)
}
