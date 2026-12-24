//go:build linux

package main

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const cliEnabled = true

// Spotify only ships a 64-bit Intel/AMD build for Linux, and so do we.
var releaseAsset = AppName + "-linux-amd64"

const exeMagic = "\x7fELF"

func updateFileName(version string) string { return "moggtify-" + version }

func samePath(a, b string) bool { return filepath.Clean(a) == filepath.Clean(b) }

func hideConsole(*exec.Cmd) {}

// startDetached starts a program in its own session, so it outlives this
// one and a closed terminal doesn't take it along.
func startDetached(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // no zombie while we keep running
	return nil
}

func openPath(p string) {
	if noProcessControl {
		return
	}
	if x, err := exec.LookPath("xdg-open"); err == nil {
		_ = startDetached(exec.Command(x, p))
	}
}

func defaultExportDir() string { return userFolder("XDG_DOWNLOAD_DIR", "Downloads") }

func defaultMediaFolders() []string {
	return []string{defaultExportDir(), userFolder("XDG_MUSIC_DIR", "Music")}
}

// userFolder is one of the user's own folders (xdg-user-dirs), wherever they
// moved it.
func userFolder(key, name string) string {
	home := homeDir()
	if f, err := os.Open(filepath.Join(configHome(), "user-dirs.dirs")); err == nil {
		defer f.Close()
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), "=")
			if !ok || k != key {
				continue
			}
			v = strings.ReplaceAll(strings.Trim(v, `"`), "$HOME", home)
			if filepath.IsAbs(v) && v != home {
				return v
			}
		}
	}
	return filepath.Join(home, name)
}

// revealFile opens the folder that holds path in the file manager.
func revealFile(path string) { openPath(filepath.Dir(path)) }

// openAppWindow opens the loader page. A Chromium-based browser shows it
// as an app window without tabs; otherwise the default browser opens it.
func openAppWindow(url string) error {
	if noProcessControl {
		return nil
	}
	for _, b := range []string{"google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge-stable", "microsoft-edge", "vivaldi-stable", "vivaldi"} {
		if p, err := exec.LookPath(b); err == nil {
			if startDetached(exec.Command(p, "--app="+url, "--window-size=1040,680")) == nil {
				return nil
			}
		}
	}
	x, err := exec.LookPath("xdg-open")
	if err != nil {
		return errors.New("no browser found")
	}
	return startDetached(exec.Command(x, url))
}

// claimUI keeps it to one window: the first instance holds ui.lock and
// writes its address there; a second one gets that address and opens it.
func claimUI(url string) (release func(), other string, ok bool) {
	_ = os.MkdirAll(dataDir(), 0o755)
	p := filepath.Join(dataDir(), "ui.lock")
	f, err := os.OpenFile(p, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return func() {}, "", true // no lock file: better two windows than none
	}
	if unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		b, _ := os.ReadFile(p)
		f.Close()
		return nil, strings.TrimSpace(string(b)), false
	}
	_ = f.Truncate(0)
	_, _ = f.WriteAt([]byte(url+"\n"), 0)
	return func() { _ = unix.Flock(int(f.Fd()), unix.LOCK_UN); f.Close() }, "", true
}

var notified struct {
	sync.Mutex
	at time.Time
}

// onReapplyFailed tells the user when the background helper couldn't bring
// the mod back after a Spotify update because the update made Spotify's
// files read-only again. Once a day at most.
func onReapplyFailed(err error) {
	if !errors.Is(err, errNeedsPermission) {
		return
	}
	notified.Lock()
	defer notified.Unlock()
	if time.Since(notified.at) < 24*time.Hour {
		return
	}
	notified.at = time.Now()
	if p, e := exec.LookPath("notify-send"); e == nil {
		_ = exec.Command(p, "-a", AppName, "-i", "moggtify", AppName, "Spotify was updated. Open Moggtify and click Repair to switch it back on.").Run()
	}
}
