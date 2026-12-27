//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestInstallAppLinux(t *testing.T) {
	fakeEnv(t)
	if err := installApp(InstallOptions{Desktop: true, AutoReapply: true}); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(installedExe())
	if err != nil || fi.Mode()&0o100 == 0 {
		t.Fatalf("the program must be copied and executable: %v %v", fi, err)
	}
	for _, p := range []string{menuEntry(), autostartEntry(), iconFile()} {
		if !exists(p) {
			t.Errorf("missing %s", p)
		}
	}
	if b, _ := os.ReadFile(autostartEntry()); !strings.Contains(string(b), installedExe()+`" --background`) {
		t.Errorf("autostart entry:\n%s", b)
	}
	if l, err := os.Readlink(binLink()); err != nil || l != installedExe() {
		t.Errorf("~/.local/bin/moggtify: %q %v", l, err)
	}

	if err := setAutostart(false); err != nil || exists(autostartEntry()) {
		t.Fatalf("autostart off: %v", err)
	}
	removeIntegration()
	for _, p := range []string{menuEntry(), autostartEntry(), iconFile(), binLink()} {
		if _, err := os.Lstat(p); err == nil {
			t.Errorf("%s left behind", p)
		}
	}
}

func TestBinLinkLeavesUserFilesAlone(t *testing.T) {
	fakeEnv(t)
	_ = os.MkdirAll(filepath.Dir(binLink()), 0o755)
	_ = os.WriteFile(binLink(), []byte("#!/bin/sh\necho mine\n"), 0o755)
	if err := installApp(InstallOptions{}); err != nil {
		t.Fatal(err)
	}
	removeIntegration()
	if b, _ := os.ReadFile(binLink()); string(b) != "#!/bin/sh\necho mine\n" {
		t.Fatal("a file the user put in ~/.local/bin must stay")
	}
}

func TestWatcherIsSingle(t *testing.T) {
	fakeEnv(t)
	h, ok := claimWatcher()
	if !ok {
		t.Fatal("first helper must start")
	}
	if !watcherRunning() {
		t.Fatal("the lock must show the helper")
	}
	if _, ok := claimWatcher(); ok {
		t.Fatal("a second helper must not start")
	}
	h.stopSelf()
	if !h.wait(0) {
		t.Fatal("stopSelf must end the wait")
	}
	h.release()
	if watcherRunning() {
		t.Fatal("lock still held")
	}
}

func TestCurrentSpotifyFlatpakPrefs(t *testing.T) {
	root := fakeEnv(t)
	dir := filepath.Join(root, "flatpak", "app", "com.spotify.Client", "x86_64", "stable", "active", "files", "extra", "share", "spotify")
	t.Setenv("MOGG_SPOTIFY_DIR", dir)
	t.Setenv("MOGG_SPOTIFY_PREFS", "")
	s := currentSpotify()
	if s.Kind != "flatpak" || s.Prefs != filepath.Join(homeDir(), ".var", "app", "com.spotify.Client", "config", "spotify", "prefs") {
		t.Fatalf("got %+v", s)
	}
	if args := enginePathArgs(); len(args) != 4 || args[1] != dir || args[3] != s.Prefs {
		t.Fatalf("engine paths: %v", args)
	}
}

func TestSpotifyReadyNeedsPrefs(t *testing.T) {
	root := fakeEnv(t)
	if spotifyReady() == nil {
		t.Fatal("without prefs Spotify never ran")
	}
	prefs := filepath.Join(root, "Roaming", "Spotify", "prefs")
	_ = os.MkdirAll(filepath.Dir(prefs), 0o755)
	_ = os.WriteFile(prefs, []byte("app.last-launched-version=\"1.3.4.258\"\n"), 0o644)
	if err := spotifyReady(); err != nil {
		t.Fatal(err)
	}
	if v := spotifyVersion(); v != "1.3.4.258" {
		t.Fatalf("version %q", v)
	}
}

func TestPrepareWritableSpotify(t *testing.T) {
	fakeEnv(t)
	_ = os.MkdirAll(xpuiDir(), 0o755)
	_ = os.WriteFile(spaPath(), []byte("spa"), 0o644)
	if !spotifyWritable() {
		t.Fatal("a folder of our own is writable")
	}
	if err := prepareSpotifyFiles(); err != nil {
		t.Fatal(err)
	}
	if os.Getuid() == 0 {
		t.Skip("root may write everywhere")
	}
	_ = os.Chmod(spaPath(), 0o444)
	defer os.Chmod(spaPath(), 0o644)
	if spotifyWritable() {
		t.Fatal("a read-only file in Apps/ must be noticed")
	}
}

func TestSpotifyPlayingAsksTheDesktop(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	if _, sure := spotifyPlaying(nil); sure {
		t.Fatal("without a tool to ask there's no answer")
	}
	tool := func(name, script string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	tool("dbus-send", `echo "   variant       Playing"`)
	if playing, sure := spotifyPlaying(nil); !playing || !sure {
		t.Fatalf("dbus-send says it plays: %v, %v", playing, sure)
	}
	tool("dbus-send", "exit 1")
	tool("gdbus", `echo "(<'Paused'>,)"`)
	if playing, sure := spotifyPlaying(nil); playing || !sure {
		t.Fatalf("gdbus says it's paused: %v, %v", playing, sure)
	}
}

func TestSpotifySince(t *testing.T) {
	time.Sleep(100 * time.Millisecond)
	if age := time.Since(spotifySince([]int{os.Getpid()})); age < 80*time.Millisecond || age > 30*time.Minute {
		t.Fatalf("this test has been running for %v?", age)
	}
}

func TestSpotifyLaunched(t *testing.T) {
	fakeEnv(t)
	prefs := currentSpotify().Prefs
	_ = os.MkdirAll(filepath.Dir(prefs), 0o755)
	_ = os.WriteFile(prefs, []byte("app.last-launched-version=\"1.3.4.258\"\n"), 0o644)
	opened := time.Now()
	for _, c := range []struct {
		written, since time.Time
		want           bool
	}{
		{opened.Add(-time.Hour), time.Time{}, true}, // closed
		{opened.Add(-time.Hour), opened, false},     // still starting
		{opened.Add(3 * time.Second), opened, true},
	} {
		if err := os.Chtimes(prefs, c.written, c.written); err != nil {
			t.Fatal(err)
		}
		if got := spotifyLaunched(c.since); got != c.want {
			t.Errorf("written %v, opened %v: %v", c.written, c.since, got)
		}
	}
}
