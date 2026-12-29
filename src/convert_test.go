package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// convertEnv is a helper whose converter is work.
func convertEnv(t *testing.T, work func(ctx context.Context, in, out string, most int64, progress func(float64)) (convertLine, error)) *httptest.Server {
	t.Helper()
	fakeEnv(t)
	oldRun, oldCan := runConverter, canConvert
	runConverter, canConvert = work, func() bool { return true }
	srv := httptest.NewUnstartedServer(&bridge{token: "secret", up: newUpdater(nil)})
	srv.Config.ReadTimeout, srv.Config.WriteTimeout = time.Second, time.Second // converting takes longer than other questions
	srv.Start()
	t.Cleanup(func() { srv.Close(); runConverter, canConvert = oldRun, oldCan })
	return srv
}

func askConvert(ctx context.Context, srv *httptest.Server, query, token string, body []byte) (*http.Response, error) {
	req, _ := http.NewRequestWithContext(ctx, "POST", srv.URL+"/v1/convert"+query, bytes.NewReader(body))
	req.Header.Set("Origin", "https://xpui.app.spotify.com")
	req.Header.Set(bridgeHeader, token)
	return srv.Client().Do(req)
}

// readConvert reads the lines, and the file after the last one.
func readConvert(t *testing.T, r io.Reader) (lines []convertLine, file []byte) {
	t.Helper()
	br := bufio.NewReader(r)
	for {
		s, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("the answer ends after %d lines: %v", len(lines), err)
		}
		var l convertLine
		if err := json.Unmarshal([]byte(s), &l); err != nil {
			t.Fatalf("not a line of JSON: %q", s)
		}
		lines = append(lines, l)
		if l.Done || l.Error != "" {
			break
		}
	}
	file, _ = io.ReadAll(br)
	return lines, file
}

func jobFolders() int {
	left, _ := filepath.Glob(filepath.Join(convertDir(), "*"))
	return len(left)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(35 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still waiting: " + what)
		}
	}
}

func TestConvertBridge(t *testing.T) {
	in := bytes.Repeat([]byte("a file from a phone\n"), 200_000)
	var asked int64
	srv := convertEnv(t, func(_ context.Context, from, to string, most int64, progress func(float64)) (convertLine, error) {
		got, err := os.ReadFile(from)
		if err != nil || !bytes.Equal(got, in) {
			t.Errorf("the converter gets another file: %d bytes, %v", len(got), err)
		}
		asked = most
		progress(0.25)
		time.Sleep(1200 * time.Millisecond) // longer than the server's own limits
		progress(0.75)
		return convertLine{Type: "video/webm", Note: "no-sound", How: "for the log only"}, os.WriteFile(to, bytes.Repeat([]byte{0, '\n', 7}, 50_000), 0o644)
	})
	res, err := askConvert(context.Background(), srv, "?most=41943040", "secret", in)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	lines, file := readConvert(t, res.Body)
	if len(lines) != 3 || lines[0].Progress != 0.25 || lines[1].Progress != 0.75 || lines[2] != (convertLine{Done: true, Type: "video/webm", Size: 150_000, Note: "no-sound"}) {
		t.Errorf("unexpected lines %+v", lines)
	}
	if !bytes.Equal(file, bytes.Repeat([]byte{0, '\n', 7}, 50_000)) || asked != 40<<20 {
		t.Errorf("the new file is wrong: %d bytes, limit %d", len(file), asked)
	}
	if res.Header.Get("Access-Control-Allow-Origin") != "https://xpui.app.spotify.com" {
		t.Error("Spotify isn't allowed to read the answer")
	}
	waitFor(t, "the folder of the job", func() bool { return jobFolders() == 0 })
}

func TestConvertTrouble(t *testing.T) {
	work := func(_ context.Context, _, to string, most int64, _ func(float64)) (convertLine, error) {
		if most == 1<<20 {
			return convertLine{Type: "video/webm"}, os.WriteFile(to, make([]byte, 1<<20+1), 0o644) // more than was asked for
		}
		return convertLine{}, errors.New("this PC can't read HEVC")
	}
	srv := convertEnv(t, work)
	for query, want := range map[string]string{"?most=41943040": "this PC can't read HEVC", "?most=1048576": errConvertFailed.Error()} {
		res, err := askConvert(context.Background(), srv, query, "secret", []byte("x"))
		if err != nil {
			t.Fatal(err)
		}
		lines, file := readConvert(t, res.Body)
		res.Body.Close()
		if l := lines[len(lines)-1]; l.Done || l.Error != want || len(file) != 0 {
			t.Errorf("%s: %+v and %d bytes, want %q", query, l, len(file), want)
		}
	}
	for _, c := range []struct {
		query, token string
		body         []byte
		want         int
	}{
		{"?most=41943040", "wrong", []byte("x"), http.StatusUnauthorized},
		{"", "secret", []byte("x"), http.StatusBadRequest},
		{"?most=1000", "secret", []byte("x"), http.StatusBadRequest},
		{"?most=99999999999", "secret", []byte("x"), http.StatusBadRequest},
		{"?most=41943040", "secret", nil, http.StatusBadRequest},
	} {
		res, err := askConvert(context.Background(), srv, c.query, c.token, c.body)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != c.want {
			t.Errorf("%q with token %q: %d, want %d", c.query, c.token, res.StatusCode, c.want)
		}
	}
	waitFor(t, "the folders", func() bool { return jobFolders() == 0 })

	// Without WebView2 (and on Linux) the answer is a plain no, and the status says so.
	canConvert = func() bool { return false }
	res, err := askConvert(context.Background(), srv, "?most=41943040", "secret", []byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var no struct {
		OK      bool   `json:"ok"`
		Error   string `json:"error"`
		Convert bool   `json:"convert"`
	}
	if json.NewDecoder(res.Body).Decode(&no) != nil || no.OK || no.Convert || no.Error != errNoConvert.Error() {
		t.Errorf("unexpected answer %+v", no)
	}
}

// Somebody who doesn't wait for the end: the work stops and nothing is left.
func TestConvertStops(t *testing.T) {
	stopped := make(chan struct{})
	srv := convertEnv(t, func(ctx context.Context, _, _ string, _ int64, progress func(float64)) (convertLine, error) {
		progress(0.1)
		select {
		case <-ctx.Done():
			close(stopped)
		case <-time.After(10 * time.Second):
		}
		return convertLine{}, ctx.Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	res, err := askConvert(ctx, srv, "?most=41943040", "secret", []byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	if s, _ := bufio.NewReader(res.Body).ReadString('\n'); !strings.Contains(s, "0.1") {
		t.Errorf("no progress: %q", s)
	}
	cancel()
	res.Body.Close()
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Error("the converter goes on")
	}
	waitFor(t, "the folder", func() bool { return jobFolders() == 0 })

	// What a helper that was stopped left behind goes with the next start.
	_ = os.MkdirAll(filepath.Join(convertDir(), "job-1", "webview"), 0o755)
	cleanupConvert()
	if exists(convertDir()) {
		t.Error("old jobs stay")
	}
	removeSoon(convertDir())
	removeSoon(filepath.Join(convertDir(), ".."))
	if !exists(dataDir()) {
		t.Error("only folders of jobs may be removed")
	}
}
