package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPickSpotify(t *testing.T) {
	list := spotifyInstalls("/home/ann", "/home/ann/.config")
	have := map[string]bool{}
	exists := func(p string) bool { return have[p] }
	if _, ok := pickSpotify(list, exists); ok {
		t.Fatal("nothing installed, nothing picked")
	}

	flat := "/var/lib/flatpak/app/com.spotify.Client/x86_64/stable/active/files/extra/share/spotify"
	for _, p := range []string{"/usr/share/spotify/spotify", "/usr/share/spotify/Apps", flat + "/spotify", flat + "/Apps"} {
		have[p] = true
	}
	s, ok := pickSpotify(list, exists)
	if !ok || s.Dir != "/usr/share/spotify" || s.Kind != "native" || s.Prefs != "/home/ann/.config/spotify/prefs" {
		t.Fatalf("neither ran yet: the package comes first, got %+v", s)
	}

	// Only the Flatpak one has been started: that's the one in use.
	have["/home/ann/.var/app/com.spotify.Client/config/spotify/prefs"] = true
	s, _ = pickSpotify(list, exists)
	if s.Dir != flat || s.Kind != "flatpak" {
		t.Fatalf("the Spotify that ran wins, got %+v", s)
	}

	// A folder without Apps/ is no Spotify.
	have = map[string]bool{"/opt/spotify/spotify": true}
	if _, ok := pickSpotify(list, exists); ok {
		t.Fatal("an install without Apps/ must not count")
	}
}

func TestInstallKind(t *testing.T) {
	for dir, want := range map[string]string{
		"/usr/share/spotify": "native",
		"/home/a/.local/share/flatpak/app/com.spotify.Client/x86_64/stable/active/files/extra/share/spotify": "flatpak",
		"/home/a/.local/share/spotify-launcher/install/usr/share/spotify":                                    "launcher",
	} {
		if got := installKind(dir); got != want {
			t.Errorf("installKind(%s) = %s, want %s", dir, got, want)
		}
	}
}

func TestPrefsValue(t *testing.T) {
	prefs := "storage.last-location=\"/home/a/.cache/spotify/Storage\"\napp.last-launched-version=\"1.2.48.405.gf2c48e6f\"\nui.track_notifications_enabled=false\n"
	if v := prefsValue(prefs, "app.last-launched-version"); v != "1.2.48.405.gf2c48e6f" {
		t.Errorf("got %q", v)
	}
	if v := prefsValue(prefs, "ui.track_notifications_enabled"); v != "false" {
		t.Errorf("got %q", v)
	}
	if v := prefsValue(prefs, "missing"); v != "" {
		t.Errorf("got %q", v)
	}
}

func TestDesktopEntry(t *testing.T) {
	menu := desktopEntry(`/home/ann marie/.local/share/moggtify/bin/moggtify`, "/i.png", false)
	for _, want := range []string{"[Desktop Entry]\n", "Name=Moggtify\n", `Exec="/home/ann marie/.local/share/moggtify/bin/moggtify"` + "\n", "Icon=/i.png\n", "Categories="} {
		if !strings.Contains(menu, want) {
			t.Errorf("menu entry lacks %q:\n%s", want, menu)
		}
	}
	auto := desktopEntry("/x/moggtify", "/i.png", true)
	for _, want := range []string{`Exec="/x/moggtify" --background`, "NoDisplay=true", "X-GNOME-Autostart-enabled=true"} {
		if !strings.Contains(auto, want) {
			t.Errorf("autostart entry lacks %q:\n%s", want, auto)
		}
	}
	if q := desktopQuote(`/a"b$c`); q != `"/a\"b\$c"` {
		t.Errorf("desktopQuote = %s", q)
	}
}

func TestUntarGz(t *testing.T) {
	dir := t.TempDir()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	add := func(name string, mode int64, body string, typ byte) {
		_ = tw.WriteHeader(&tar.Header{Name: name, Mode: mode, Size: int64(len(body)), Typeflag: typ})
		_, _ = tw.Write([]byte(body))
	}
	add("jsHelper/", 0o755, "", tar.TypeDir)
	add("spicetify", 0o755, "#!engine", tar.TypeReg)
	add("jsHelper/spicetifyWrapper.js", 0o644, "wrapper", tar.TypeReg)
	_ = tw.WriteHeader(&tar.Header{Name: "link", Linkname: "/etc/passwd", Typeflag: tar.TypeSymlink})
	_ = tw.Close()
	_ = gz.Close()
	src := filepath.Join(dir, "engine.tar.gz")
	_ = os.WriteFile(src, buf.Bytes(), 0o644)

	out := filepath.Join(dir, "out")
	if err := untarGzTo(src, out); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(out, "jsHelper", "spicetifyWrapper.js")); string(b) != "wrapper" {
		t.Fatalf("got %q", b)
	}
	if _, err := os.Lstat(filepath.Join(out, "link")); err == nil {
		t.Fatal("links must be skipped")
	}
	if fi, err := os.Stat(filepath.Join(out, "spicetify")); err != nil || (os.PathSeparator == '/' && fi.Mode()&0o100 == 0) {
		t.Fatalf("the engine must stay executable: %v %v", fi, err)
	}

	// Paths that climb out of the target are refused.
	buf.Reset()
	gz = gzip.NewWriter(&buf)
	tw = tar.NewWriter(gz)
	add("../evil", 0o644, "x", tar.TypeReg)
	_ = tw.Close()
	_ = gz.Close()
	_ = os.WriteFile(src, buf.Bytes(), 0o644)
	if err := untarGzTo(src, filepath.Join(dir, "out2")); err == nil {
		t.Fatal("a path outside the target must be rejected")
	}
}
