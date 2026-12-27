package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// localBank writes a list of local files the way Spotify 1.3.13 does.
func localBank(songs ...localSong) []byte {
	b := []byte("SPCO\x13\x00\x00\x00\x00\x11LocalFilesStorage\xe2\x03\x60")
	b = append(binary.AppendUvarint(b, uint64(len(songs))), 0x94, 0x00)
	text := func(s string) { b = append(binary.AppendUvarint(b, uint64(len(s))), s...) }
	for _, s := range songs {
		for _, t := range []string{s.Title, s.By[0], s.By[1]} {
			b = append(b, 0x09)
			text(t)
		}
		b = binary.AppendUvarint(append(b, 0x10), uint64(s.Seconds))
		b = append(b, 0xb0, 0x01, 0x00, 0x08, 0x00, 0x08, 0xe7, 0x0f, 0x08, 0xd7, 0x81, 0xfa, 0xd8, 0x06, 0x2c, 0x01)
		text(s.Path)
		b = append(b, 0x08, 0x00, 0x08, 0x00, 0x08, 0xf4, 0x94, 0xd0, 0x13, 0x08, 0x02, 0x08, 0xaf, 0xe2, 0xf7, 0xd8, 0x06, 0x78, 0x78, 0x04)
	}
	return append(b, 0, 0)
}

// localEnv makes a Spotify with the given songs in its list. Its Downloads
// folder is empty and lies next to the folder the songs are in.
func localEnv(t *testing.T) (music, downloads string) {
	t.Helper()
	root := fakeEnv(t)
	music, downloads = filepath.Join(root, "My songs"), filepath.Join(root, "Downloads")
	users := filepath.Join(spotifyDataDir(), "Users", "ann-user")
	for _, d := range []string{music, downloads, users} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	old := mediaFolders
	mediaFolders = func() []string { return []string{downloads} }
	t.Cleanup(func() { mediaFolders = old })
	_ = os.WriteFile(filepath.Join(users, "local-files.bnk"), localBank(
		localSong{Title: "Beat_01 (final)", Seconds: 155, Path: filepath.Join(music, "Beat_01 (final).wav")},
		localSong{Title: "Über alles: laut & leise", By: [2]string{"Ann Example", "Demo+Tape"}, Seconds: 200, Path: filepath.Join(music, "zwei.mp3")},
		localSong{Title: "Gone", Seconds: 60, Path: filepath.Join(music, "gone.mp3")},
	), 0o644)
	_ = os.WriteFile(filepath.Join(music, "Beat_01 (final).wav"), []byte("RIFF beat"), 0o644)
	_ = os.WriteFile(filepath.Join(music, "zwei.mp3"), []byte("ID3 zwei"), 0o644)
	return music, downloads
}

func TestLocalFilesList(t *testing.T) {
	music, _ := localEnv(t)
	l := loadLocalList()
	if len(l) != 3 || l[0].Title != "Beat_01 (final)" || l[0].Seconds != 155 || l[1].By != [2]string{"Ann Example", "Demo+Tape"} {
		t.Fatalf("list not read: %+v", l)
	}
	// Spotify's links, as it writes them; artist and album in either order.
	for uri, want := range map[string]string{
		"spotify:local:::Beat_01+%28final%29:155":                                     "Beat_01 (final).wav",
		"spotify:local:::Beat_01+%28final%29:154":                                     "Beat_01 (final).wav",
		"spotify:local:Ann+Example:Demo%2BTape:%C3%9Cber+alles%3A+laut+%26+leise:200": "zwei.mp3",
		"spotify:local:Demo%2BTape:Ann+Example:%C3%9Cber+alles%3A+laut+%26+leise:200": "zwei.mp3",
		"spotify:local:Someone:Demo%2BTape:%C3%9Cber+alles%3A+laut+%26+leise:200":     "",
		"spotify:local:::Beat_01+%28final%29:90":                                      "",
		"spotify:local:::Gone:60":                                                     "",
		"spotify:local:::Beat_01":                                                     "",
		"spotify:local:::%zz:155":                                                     "",
		"spotify:track:4uLU6hMCjMI75M1A2tKUQC":                                        "",
	} {
		p, _, err := l.find(localRef{URI: uri})
		if want == "" && err == nil || want != "" && p != filepath.Join(music, want) {
			t.Errorf("%s: got %q, %v", uri, p, err)
		}
	}
	// Junk and cut-off lists are no trouble.
	whole := localBank(l...)
	for i := range whole {
		_ = parseLocalFiles(whole[:i])
		_ = parseLocalFiles(whole[i:])
	}
	if n := len(parseLocalFiles(bytes.Repeat([]byte{0x09, 0x01, 0x41}, 500))); n != 0 {
		t.Errorf("found %d songs in junk", n)
	}
}

func TestLocalFilesOnlyFromTheirFolders(t *testing.T) {
	music, downloads := localEnv(t)
	root := filepath.Dir(music)
	write := func(p string) string {
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte("ID3"), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	l := loadLocalList()
	// Newer than Spotify's list, but in a folder it's from.
	fresh := write(filepath.Join(music, "fresh.MP3"))
	deep := write(filepath.Join(downloads, "a", "b", "deep.flac"))
	good := []string{fresh, deep, filepath.ToSlash(fresh)}
	if runtime.GOOS == "windows" {
		good = append(good, "file:///"+strings.ReplaceAll(filepath.ToSlash(fresh), " ", "%20"), strings.ToUpper(fresh))
	} else {
		good = append(good, "file://"+strings.ReplaceAll(fresh, " ", "%20"))
	}
	for _, p := range good {
		if _, _, err := l.find(localRef{Path: p}); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	other := write(filepath.Join(root, "Private", "memo.mp3"))
	big := write(filepath.Join(downloads, "big.wav"))
	if err := os.Truncate(big, maxLocalFile+1); err != nil {
		t.Fatal(err)
	}
	_ = os.MkdirAll(filepath.Join(downloads, "folder.mp3"), 0o755)
	for p, want := range map[string]error{
		other: errLocalFolder,
		filepath.Join(downloads, "..", "Private", "memo.mp3"):                                errLocalFolder,
		downloads + string(filepath.Separator) + ".." + string(filepath.Separator) + "x.mp3": errLocalFolder,
		write(filepath.Join(music, "sub", "below.mp3")):                                      errLocalFolder, // a song's folder, not what's in it
		write(filepath.Join(downloads, "notes.txt")):                                         errLocalKind,
		write(filepath.Join(downloads, "film.mp4")):                                          errLocalKind,
		big:                                    errLocalSize,
		filepath.Join(downloads, "folder.mp3"): errLocalMissing,
		filepath.Join(downloads, "nope.mp3"):   errLocalMissing,
		"memo.mp3":                             errLocalMissing,
		"":                                     errLocalMissing,
	} {
		if _, _, err := l.find(localRef{Path: p}); err != want {
			t.Errorf("%q: got %v, want %v", p, err, want)
		}
	}
	if runtime.GOOS == "windows" {
		for _, p := range []string{`\\server\share\x.mp3`, `\\?\` + fresh, `\\.\` + fresh, fresh + `:hidden.mp3`, filepath.Join(downloads, "NUL.mp3")} {
			if _, _, err := l.find(localRef{Path: p}); err == nil {
				t.Errorf("%s must be refused", p)
			}
		}
	}
	// A path that doesn't work out: Spotify's list still knows the song.
	if p, _, err := l.find(localRef{URI: "spotify:local:::Beat_01+%28final%29:155", Path: other}); err != nil || filepath.Dir(p) != music {
		t.Errorf("no second try: %q, %v", p, err)
	}
}

func TestBridgeLocalFiles(t *testing.T) {
	music, _ := localEnv(t)
	b := &bridge{token: "secret", up: newUpdater(nil)}
	ask := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://127.0.0.1:47861"+path, strings.NewReader(body))
		req.Host = "127.0.0.1:47861"
		req.Header.Set("Origin", "https://xpui.app.spotify.com")
		req.Header.Set(bridgeHeader, token)
		rec := httptest.NewRecorder()
		b.ServeHTTP(rec, req)
		return rec
	}
	fresh := filepath.Join(music, "fresh.mp3")
	_ = os.WriteFile(fresh, []byte("ID3 fresh"), 0o644)
	refs, _ := json.Marshal(map[string]any{"files": []localRef{
		{URI: "spotify:local:::Beat_01+%28final%29:155"}, {URI: "spotify:local:::New:60", Path: fresh}, {URI: "spotify:local:::Gone:60"},
	}})
	var out struct {
		OK    bool        `json:"ok"`
		Files []localInfo `json:"files"`
	}
	rec := ask("POST", "/v1/files", "secret", string(refs))
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || !out.OK || len(out.Files) != 3 {
		t.Fatalf("unexpected answer %d %s", rec.Code, rec.Body.String())
	}
	if out.Files[0] != (localInfo{Size: 9, Type: "audio/wav"}) || out.Files[1] != (localInfo{Size: 9, Type: "audio/mpeg"}) || out.Files[2].Error != errLocalMissing.Error() {
		t.Errorf("unexpected files %+v", out.Files)
	}
	if strings.Contains(rec.Body.String(), "My songs") {
		t.Error("the answer must not name folders")
	}

	rec = ask("POST", "/v1/file", "secret", `{"uri":"spotify:local:::Beat_01+%28final%29:155"}`)
	if rec.Code != http.StatusOK || rec.Body.String() != "RIFF beat" || rec.Header().Get("Content-Type") != "audio/wav" || rec.Header().Get("Content-Length") != "9" {
		t.Errorf("file not sent: %d %q %v", rec.Code, rec.Body.String(), rec.Header())
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://xpui.app.spotify.com" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers missing: %v", rec.Header())
	}
	rec = ask("POST", "/v1/file", "secret", `{"uri":"spotify:local:::Gone:60"}`)
	var no struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if json.Unmarshal(rec.Body.Bytes(), &no) != nil || no.OK || no.Error != errLocalMissing.Error() || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Errorf("trouble must be told as JSON: %s", rec.Body.String())
	}

	many, _ := json.Marshal(map[string]any{"files": make([]localRef, maxLocalRefs+1)})
	for _, c := range []struct {
		method, path, token, body string
		want                      int
	}{
		{"POST", "/v1/files", "wrong", string(refs), http.StatusUnauthorized},
		{"POST", "/v1/file", "", `{"uri":"spotify:local:::Beat_01+%28final%29:155"}`, http.StatusUnauthorized},
		{"GET", "/v1/files", "secret", "", http.StatusMethodNotAllowed},
		{"GET", "/v1/file", "secret", "", http.StatusMethodNotAllowed},
		{"POST", "/v1/files", "secret", "not json", http.StatusBadRequest},
		{"POST", "/v1/files", "secret", string(many), http.StatusBadRequest},
		{"POST", "/v1/file", "secret", "[]", http.StatusBadRequest},
	} {
		if rec := ask(c.method, c.path, c.token, c.body); rec.Code != c.want {
			t.Errorf("%s %s: got %d, want %d", c.method, c.path, rec.Code, c.want)
		}
	}
}
