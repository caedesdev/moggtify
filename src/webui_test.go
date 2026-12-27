package main

import (
	"bufio"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func startTestUI(t *testing.T) (*webUI, string) {
	t.Helper()
	u := newWebUI([]byte("<!DOCTYPE html><html><head><title>Moggtify</title></head><body><script>boot()</script></body></html>"))
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(u.Bind("mogg_add", func(a, b int) int { return a + b }))
	must(u.Bind("mogg_hello", func(name string) (string, error) {
		if name == "" {
			return "", errors.New("Who's there?")
		}
		return "hi " + name, nil
	}))
	must(u.Bind("mogg_nothing", func() error { return nil }))
	must(u.Bind("mogg_quit", func() { u.Quit() }))
	url, err := u.listen()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(u.close)
	return u, url
}

func post(t *testing.T, u *webUI, path, token, body string, hdr map[string]string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("POST", "http://"+u.addr+path, strings.NewReader(body))
	if token != "" {
		req.Header.Set(bridgeHeader, token)
	}
	for k, v := range hdr {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(b))
}

func TestWebUIPageAndCalls(t *testing.T) {
	u, url := startTestUI(t)

	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	html := string(page)
	if !strings.Contains(html, `"mogg_add","mogg_hello","mogg_nothing","mogg_quit"`) || !strings.Contains(html, u.token) {
		t.Fatalf("the page lacks the bridge script:\n%s", html)
	}
	if strings.Index(html, "X-Moggtify-Token") > strings.Index(html, "boot()") {
		t.Fatal("the bridge must load before the page's own script")
	}
	if r, _ := http.Get("http://" + u.addr + "/app/" + strings.Repeat("0", 48)); r.StatusCode != http.StatusNotFound {
		t.Fatalf("a wrong token must not get the page, got %d", r.StatusCode)
	}

	if code, body := post(t, u, "/rpc/mogg_add", u.token, "[2,3]", nil); code != 200 || body != `{"ok":true,"result":5}` {
		t.Fatalf("add: %d %s", code, body)
	}
	if _, body := post(t, u, "/rpc/mogg_hello", u.token, `["Ann"]`, nil); body != `{"ok":true,"result":"hi Ann"}` {
		t.Fatalf("hello: %s", body)
	}
	if _, body := post(t, u, "/rpc/mogg_hello", u.token, `[""]`, nil); body != `{"error":"Who's there?","ok":false}` {
		t.Fatalf("an error must reach the page as a rejection: %s", body)
	}
	if _, body := post(t, u, "/rpc/mogg_nothing", u.token, `[]`, nil); body != `{"ok":true,"result":null}` {
		t.Fatalf("nothing: %s", body)
	}
	if _, body := post(t, u, "/rpc/mogg_add", u.token, `["x",1]`, nil); !strings.Contains(body, `"ok":false`) {
		t.Fatalf("bad arguments must fail cleanly: %s", body)
	}
}

func TestWebUIRefusesStrangers(t *testing.T) {
	u, _ := startTestUI(t)
	for name, c := range map[string]struct {
		token string
		hdr   map[string]string
		want  int
	}{
		"no token":       {"", nil, http.StatusUnauthorized},
		"wrong token":    {strings.Repeat("a", 48), nil, http.StatusUnauthorized},
		"other website":  {u.token, map[string]string{"Origin": "https://evil.example"}, http.StatusForbidden},
		"DNS rebinding":  {u.token, map[string]string{"Host": "evil.example:80"}, http.StatusForbidden},
		"unknown method": {u.token, nil, http.StatusNotFound},
	} {
		path := "/rpc/mogg_add"
		if name == "unknown method" {
			path = "/rpc/mogg_format_disk"
		}
		if code, _ := post(t, u, path, c.token, "[1,2]", c.hdr); code != c.want {
			t.Errorf("%s: got %d, want %d", name, code, c.want)
		}
	}
	// The page itself may call (same origin).
	if code, _ := post(t, u, "/rpc/mogg_add", u.token, "[1,2]", map[string]string{"Origin": "http://" + u.addr}); code != 200 {
		t.Errorf("same origin refused: %d", code)
	}
	if r, _ := http.Get("http://" + u.addr + "/events?t=nope"); r.StatusCode != http.StatusUnauthorized {
		t.Errorf("events without the token: %d", r.StatusCode)
	}
}

func TestWebUIEventsAndQuit(t *testing.T) {
	u, _ := startTestUI(t)
	resp, err := http.Get("http://" + u.addr + "/events?t=" + u.token)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	lines := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
			if l := sc.Text(); strings.HasPrefix(l, "data: ") {
				lines <- strings.TrimPrefix(l, "data: ")
			}
		}
		close(lines)
	}()
	next := func() string {
		select {
		case l := <-lines:
			return l
		case <-time.After(3 * time.Second):
			t.Fatal("no event")
		}
		return ""
	}
	// Wait until the page counts as connected.
	for i := 0; i < 50; i++ {
		u.mu.Lock()
		n := len(u.clients)
		u.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	u.Emit("progress", map[string]string{"op": "install", "step": "engine", "state": "done"})
	if got := next(); got != `{"name":"progress","payload":{"op":"install","state":"done","step":"engine"}}` {
		t.Fatalf("got %s", got)
	}

	done := make(chan struct{})
	go func() { u.wait(func() bool { return false }); close(done) }()
	if code, _ := post(t, u, "/rpc/mogg_quit", u.token, "[]", nil); code != 200 {
		t.Fatalf("quit: %d", code)
	}
	if got := next(); got != `{"name":"__quit","payload":null}` {
		t.Fatalf("the page must be told to close, got %s", got)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("wait didn't return after quit")
	}
}
