package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// pointAt redirects the release URLs to a local test server.
func pointAt(t *testing.T, srv *httptest.Server) {
	t.Helper()
	oldAPI, oldLatest, oldDL := releaseAPI, releaseLatest, releaseDownload
	releaseAPI = srv.URL + "/api/latest"
	releaseLatest = srv.URL + "/releases/latest"
	releaseDownload = srv.URL + "/download/%s/%s"
	t.Cleanup(func() { releaseAPI, releaseLatest, releaseDownload = oldAPI, oldLatest, oldDL })
}

func TestReleaseFromAPI(t *testing.T) {
	var body string
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	pointAt(t, srv)

	// Both platforms' files are in a release; each build takes its own.
	other := map[string]string{"Moggtify.exe": "Moggtify-linux-amd64"}[releaseAsset]
	if other == "" {
		other = "Moggtify.exe"
	}
	body = `{"tag_name":"v9.8.7","body":"## What's new\r\n- faster","html_url":"https://x/tag/v9.8.7",
	  "assets":[{"name":"` + other + `","browser_download_url":"https://x/other","size":7},
	            {"name":"` + other + `.sha256","browser_download_url":"https://x/other.sha256"},
	            {"name":"` + releaseAsset + `","browser_download_url":"https://x/a.exe","size":123},
	            {"name":"` + releaseAsset + `.sha256","browser_download_url":"https://x/a.sha256"}]}`
	r, err := fetchLatestRelease()
	if err != nil {
		t.Fatal(err)
	}
	if r.Version != "9.8.7" || r.exeURL != "https://x/a.exe" || r.sumURL != "https://x/a.sha256" || r.Size != 123 {
		t.Errorf("unexpected release %+v", r)
	}
	if r.Notes != "## What's new\n- faster" {
		t.Errorf("notes not normalised: %q", r.Notes)
	}
	if !r.Newer() {
		t.Error("9.8.7 should be newer than " + AppVersion)
	}

	body = `{"tag_name":"v9.9.9-beta","prerelease":true,"assets":[{"name":"` + releaseAsset + `","browser_download_url":"x"}]}`
	if _, err := releaseFromAPI(); !errors.Is(err, errNoRelease) {
		t.Errorf("prerelease must be ignored, got %v", err)
	}

	status, body = http.StatusNotFound, `{}`
	if _, err := fetchLatestRelease(); !errors.Is(err, errNoRelease) {
		t.Errorf("404 means no release yet, got %v", err)
	}
}

func TestReleaseFromRedirect(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/latest":
			w.WriteHeader(http.StatusForbidden) // rate limited
		case "/releases/latest":
			http.Redirect(w, r, "https://github.com/caedesdev/moggtify/releases/tag/v3.2.1", http.StatusFound)
		}
	}))
	defer srv.Close()
	pointAt(t, srv)

	r, err := fetchLatestRelease()
	if err != nil {
		t.Fatal(err)
	}
	if r.Version != "3.2.1" || r.exeURL != srv.URL+"/download/v3.2.1/"+releaseAsset || r.sumURL != srv.URL+"/download/v3.2.1/"+releaseAsset+".sha256" {
		t.Errorf("unexpected release %+v", r)
	}
}

func TestDownloadReleaseVerifiesChecksum(t *testing.T) {
	fakeEnv(t)
	exe := append([]byte(exeMagic), []byte(strings.Repeat("moggtify", 5000))...)
	sum := sha256.Sum256(exe)
	good := hex.EncodeToString(sum[:])
	var sumFile string
	var payload []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/a.exe":
			_, _ = w.Write(payload)
		case "/a.sha256":
			fmt.Fprint(w, sumFile)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	rel := &Release{Version: "9.0.0", exeURL: srv.URL + "/a.exe", sumURL: srv.URL + "/a.sha256"}

	// valid download
	payload, sumFile = exe, good+"  Moggtify.exe\n"
	var last float64
	path, err := downloadRelease(rel, func(f float64) { last = f })
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(path); len(got) != len(exe) {
		t.Errorf("downloaded %d bytes, want %d", len(got), len(exe))
	}
	if last != 1 {
		t.Errorf("progress ended at %v", last)
	}

	// tampered download
	payload = append([]byte(exeMagic), []byte(strings.Repeat("evil", 100))...)
	os.Remove(path)
	if _, err := downloadRelease(rel, nil); err == nil {
		t.Error("a download that doesn't match the checksum must be rejected")
	}
	if _, err := os.Stat(path); err == nil {
		t.Error("rejected download left on disk")
	}

	// matching checksum but not an exe
	payload = []byte("<html>not an exe</html>")
	s := sha256.Sum256(payload)
	sumFile = hex.EncodeToString(s[:])
	if _, err := downloadRelease(rel, nil); err == nil {
		t.Error("a non-exe download must be rejected")
	}

	// no checksum published
	if _, err := downloadRelease(&Release{Version: "9.0.0", exeURL: srv.URL + "/a.exe"}, nil); err == nil {
		t.Error("a release without checksum must not be installed")
	}
}

func TestBridgeGuards(t *testing.T) {
	fakeEnv(t)
	b := &bridge{token: "secret", up: newUpdater(nil)}
	do := func(method, host, origin, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://"+host+"/v1/status", nil)
		req.Host = host
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if token != "" {
			req.Header.Set(bridgeHeader, token)
		}
		rec := httptest.NewRecorder()
		b.ServeHTTP(rec, req)
		return rec
	}
	const spotify = "https://xpui.app.spotify.com"
	cases := []struct {
		name                 string
		method, host, origin string
		token                string
		want                 int
	}{
		{"ok", "GET", "127.0.0.1:47861", spotify, "secret", http.StatusOK},
		{"no origin (curl)", "GET", "127.0.0.1:47861", "", "secret", http.StatusOK},
		{"missing token", "GET", "127.0.0.1:47861", spotify, "", http.StatusUnauthorized},
		{"wrong token", "GET", "127.0.0.1:47861", spotify, "nope", http.StatusUnauthorized},
		{"foreign origin", "GET", "127.0.0.1:47861", "https://evil.example", "secret", http.StatusForbidden},
		{"plain http spotify", "GET", "127.0.0.1:47861", "http://xpui.app.spotify.com", "secret", http.StatusForbidden},
		{"dns rebinding", "GET", "evil.example:47861", spotify, "secret", http.StatusForbidden},
		{"preflight", "OPTIONS", "localhost:47861", spotify, "", http.StatusNoContent},
	}
	for _, c := range cases {
		rec := do(c.method, c.host, c.origin, c.token)
		if rec.Code != c.want {
			t.Errorf("%s: got %d, want %d", c.name, rec.Code, c.want)
		}
	}

	rec := do("GET", "127.0.0.1:47861", spotify, "secret")
	if rec.Header().Get("Access-Control-Allow-Origin") != spotify {
		t.Error("Spotify's origin must be allowed")
	}
	var out struct {
		OK     bool         `json:"ok"`
		Status UpdateStatus `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || !out.OK || out.Status.Current != AppVersion {
		t.Errorf("unexpected status answer %s (%v)", rec.Body.String(), err)
	}
	if pre := do("OPTIONS", "127.0.0.1:47861", spotify, ""); !strings.Contains(pre.Header().Get("Access-Control-Allow-Headers"), bridgeHeader) {
		t.Error("preflight must allow the token header")
	}
}

func TestBridgeTokenReachesSpotify(t *testing.T) {
	fakeEnv(t)
	cfg := defaultConfig()
	if strings.Contains(string(buildExtras(cfg)), `"bridge":{`) {
		t.Error("no token yet, so no bridge config expected")
	}
	if !ensureBridgeToken(&cfg) || len(cfg.BridgeToken) < 32 {
		t.Fatalf("token not created: %q", cfg.BridgeToken)
	}
	if ensureBridgeToken(&cfg) {
		t.Error("an existing token must be kept")
	}
	if !strings.Contains(string(buildExtras(cfg)), cfg.BridgeToken) {
		t.Error("token missing from moggtify.js")
	}
}

func TestNormalizeUpdateMode(t *testing.T) {
	for in, want := range map[string]string{"auto": UpdateAuto, "notify": UpdateNotify, "off": UpdateOff, "": UpdateAuto, "bogus": UpdateAuto} {
		if got := normalizeUpdateMode(in); got != want {
			t.Errorf("normalizeUpdateMode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSwapPageAppSource(t *testing.T) {
	head := `((e)=>{...})(self).push([["spicetify-routes-moggtify"],{"spicetify-routes-moggtify":(e,t,n)=>{
"use strict";n.r(t),n.d(t,{default:()=>render});
`
	chunk := []byte(head + "// Moggtify page – old\nfunction render(){}\n\n}}]);")
	out, ok := swapPageAppSource(chunk, []byte("// Moggtify page – new\nfunction render(){ return 1 }\n"))
	if !ok {
		t.Fatal("swap failed")
	}
	want := head + "// Moggtify page – new\nfunction render(){ return 1 }\n}}]);"
	if string(out) != want {
		t.Errorf("got\n%s\nwant\n%s", out, want)
	}
	if _, ok := swapPageAppSource([]byte("something else"), []byte("x")); ok {
		t.Error("an unknown file must not be touched")
	}
}

// "Restart Spotify": the page hears why it failed, and a second click doesn't
// cause a second restart.
func TestBridgeRestart(t *testing.T) {
	fakeEnv(t)
	calls, result := make(chan struct{}, 10), make(chan error)
	b := &bridge{token: "secret", up: newUpdater(nil), restart: func() error { calls <- struct{}{}; return <-result }}
	do := func(method, path string) UpdateStatus {
		req := httptest.NewRequest(method, "http://127.0.0.1:47861"+path, nil)
		req.Header.Set(bridgeHeader, "secret")
		rec := httptest.NewRecorder()
		b.ServeHTTP(rec, req)
		var out struct {
			Status UpdateStatus `json:"status"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out.Status
	}
	settled := func() UpdateStatus {
		for range 200 {
			if st := do("GET", "/v1/status"); st.Restart != "running" {
				return st
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("still restarting")
		return UpdateStatus{}
	}

	for range 2 {
		if st := do("POST", "/v1/restart"); st.Restart != "running" {
			t.Errorf("after a click: %q, want running", st.Restart)
		}
	}
	result <- errors.New("no engine")
	if st := settled(); st.Restart != "error" || st.RestartError != "no engine" {
		t.Errorf("after a failure: %q, %q", st.Restart, st.RestartError)
	}
	if len(calls) != 1 {
		t.Errorf("two clicks restarted %d times", len(calls))
	}
	do("POST", "/v1/restart")
	result <- nil
	if st := settled(); st.Restart != "" || st.RestartError != "" {
		t.Errorf("after a success: %q, %q", st.Restart, st.RestartError)
	}
}

// The engine doesn't work and can't be set up: the update still gets into
// Spotify, closed or not, and the full apply stays on the list.
func TestUpdateWithoutEngine(t *testing.T) {
	fakeEnv(t)
	t.Setenv("PATH", "")
	if err := os.MkdirAll(filepath.Join(xpuiDir(), "extensions"), 0o755); err != nil {
		t.Fatal(err)
	}
	live := filepath.Join(xpuiDir(), "extensions", extrasFile)
	for p, s := range map[string]string{filepath.Join(xpuiDir(), "index.html"): "spicetify", live: "old"} {
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cfg := defaultConfig()
	cfg.Patched = true
	if err := saveConfig(cfg); err != nil {
		t.Fatal(err)
	}
	for name, run := range map[string]func() error{"update": func() error { return applyRuntime(loadConfig()) }, "restart": restartWithApply} {
		_ = os.WriteFile(live, []byte("old"), 0o644)
		if err := run(); err == nil {
			t.Errorf("%s: no engine must be an error", name)
		}
		if got, _ := os.ReadFile(live); !strings.Contains(string(got), `"version":"`+AppVersion+`"`) {
			t.Errorf("%s: Spotify still has the old version", name)
		}
		if !loadConfig().PendingApply {
			t.Errorf("%s: the full apply is still to be done", name)
		}
	}
}
