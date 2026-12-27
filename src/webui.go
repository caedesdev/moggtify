package main

// The browser version of the loader window. Linux has no WebView2, so the
// same page (ui/index.html) runs in a browser and reaches this program
// through a small local server instead of window.mogg_* bindings:
//
//	GET  /app/<token>  the page, with a script that defines window.mogg_*
//	POST /rpc/<name>   JSON array of arguments -> {"ok", "result" | "error"}
//	GET  /events       server-sent events {"name", "payload"} for window.__mogg
//
// The server listens on 127.0.0.1 only. The page address carries a random
// token that every call has to send back, and requests whose Host or Origin
// isn't this server are refused, so websites can't reach it.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	webIdle       = 20 * time.Second // the page is gone (window closed): quit after this
	webFirstVisit = 10 * time.Minute // nobody ever opened the page
)

type webUI struct {
	token string
	addr  string // 127.0.0.1:port
	page  []byte
	srv   *http.Server

	mu      sync.Mutex
	binds   map[string]reflect.Value
	clients map[chan []byte]struct{}
	seen    bool      // a page connected at least once
	left    time.Time // when the last page went away

	quit     chan struct{}
	quitOnce sync.Once
}

func newWebUI(page []byte) *webUI {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return &webUI{
		token:   hex.EncodeToString(b),
		page:    page,
		binds:   map[string]reflect.Value{},
		clients: map[chan []byte]struct{}{},
		quit:    make(chan struct{}),
	}
}

// Bind exposes fn to the page as window[name]. Like WebView2's Bind, fn may
// return nothing, a value, an error, or a value and an error.
func (u *webUI) Bind(name string, fn any) error {
	v := reflect.ValueOf(fn)
	if v.Kind() != reflect.Func || v.Type().NumOut() > 2 || v.Type().IsVariadic() {
		return fmt.Errorf("%s can't be bound", name)
	}
	u.mu.Lock()
	u.binds[name] = v
	u.mu.Unlock()
	return nil
}

// Emit calls window.__mogg(name, payload) in every open page.
func (u *webUI) Emit(name string, payload any) {
	b, err := json.Marshal(map[string]any{"name": name, "payload": payload})
	if err != nil {
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	for c := range u.clients {
		select {
		case c <- b:
		default: // a page that stopped reading doesn't block the others
		}
	}
}

// Quit closes the page (it calls window.close()) and ends the server.
func (u *webUI) Quit() {
	u.Emit("__quit", nil)
	u.quitOnce.Do(func() { close(u.quit) })
}

var errorType = reflect.TypeOf((*error)(nil)).Elem()

// callBound calls fn with the page's JSON arguments.
func callBound(fn reflect.Value, raw []json.RawMessage) (res any, err error) {
	t := fn.Type()
	if len(raw) != t.NumIn() {
		return nil, fmt.Errorf("expected %d arguments, got %d", t.NumIn(), len(raw))
	}
	in := make([]reflect.Value, len(raw))
	for i := range raw {
		p := reflect.New(t.In(i))
		if err := json.Unmarshal(raw[i], p.Interface()); err != nil {
			return nil, fmt.Errorf("argument %d: %v", i+1, err)
		}
		in[i] = p.Elem()
	}
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	out := fn.Call(in)
	switch {
	case len(out) == 0:
		return nil, nil
	case len(out) == 1 && t.Out(0) == errorType:
		if out[0].IsNil() {
			return nil, nil
		}
		return nil, out[0].Interface().(error)
	case len(out) == 1:
		return out[0].Interface(), nil
	}
	if !out[1].IsNil() {
		return nil, out[1].Interface().(error)
	}
	return out[0].Interface(), nil
}

// shim is the script that stands in for WebView2's bindings.
const shim = `<script>
(() => {
  const T = %q, N = %s;
  const call = (n, a) => fetch("/rpc/" + n, { method: "POST", headers: { "Content-Type": "application/json", "X-Moggtify-Token": T }, body: JSON.stringify(a) })
    .then((r) => r.json())
    .then((j) => (j.ok ? j.result : Promise.reject(j.error || "Something went wrong.")));
  for (const n of N) window[n] = (...a) => call(n, a);
  let closed = false;
  const shut = () => {
    if (closed) return;
    closed = true;
    window.close();
    setTimeout(() => {
      document.body.innerHTML = '<p style="font:15px/1.5 system-ui,sans-serif;color:#9a9aa6;text-align:center;margin-top:40vh">Moggtify is closed. You can close this tab.</p>';
    }, 300);
  };
  if (window.mogg_quit) { const q = window.mogg_quit; window.mogg_quit = () => q().finally(shut); }
  const es = new EventSource("/events?t=" + encodeURIComponent(T));
  es.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch (_) { return; }
    if (m.name === "__quit") { es.close(); shut(); return; }
    if (window.__mogg) window.__mogg(m.name, m.payload);
  };
})();
</script>`

// pageHTML is the loader page with the shim as the first thing in <head>.
func (u *webUI) pageHTML() []byte {
	u.mu.Lock()
	names := make([]string, 0, len(u.binds))
	for n := range u.binds {
		names = append(names, n)
	}
	u.mu.Unlock()
	sort.Strings(names)
	list, _ := json.Marshal(names)
	s := fmt.Sprintf(shim, u.token, list)
	if i := bytes.Index(u.page, []byte("<head>")); i >= 0 {
		i += len("<head>")
		out := make([]byte, 0, len(u.page)+len(s))
		out = append(out, u.page[:i]...)
		out = append(out, s...)
		return append(out, u.page[i:]...)
	}
	return append([]byte(s), u.page...)
}

func (u *webUI) tokenOK(t string) bool {
	return subtle.ConstantTimeCompare([]byte(t), []byte(u.token)) == 1
}

func (u *webUI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The Host check stops DNS rebinding, the Origin check other websites.
	if r.Host != u.addr {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if o := r.Header.Get("Origin"); o != "" && o != "http://"+u.addr {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	switch {
	case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/app/") && u.tokenOK(strings.TrimPrefix(r.URL.Path, "/app/")):
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		_, _ = w.Write(u.pageHTML())
	case r.Method == http.MethodGet && r.URL.Path == "/events":
		if !u.tokenOK(r.URL.Query().Get("t")) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		u.events(w, r)
	case strings.HasPrefix(r.URL.Path, "/rpc/"):
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !u.tokenOK(r.Header.Get(bridgeHeader)) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		u.rpc(w, r, strings.TrimPrefix(r.URL.Path, "/rpc/"))
	default:
		http.NotFound(w, r)
	}
}

func (u *webUI) rpc(w http.ResponseWriter, r *http.Request, name string) {
	u.mu.Lock()
	fn, ok := u.binds[name]
	u.mu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	var args []json.RawMessage
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&args); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	res, err := callBound(fn, args)
	out := map[string]any{"ok": err == nil}
	if err != nil {
		out["error"] = err.Error()
	} else {
		out["result"] = res
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (u *webUI) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	c := make(chan []byte, 256)
	u.mu.Lock()
	u.clients[c] = struct{}{}
	u.seen = true
	u.mu.Unlock()
	defer func() {
		u.mu.Lock()
		delete(u.clients, c)
		u.left = time.Now()
		u.mu.Unlock()
	}()
	fmt.Fprint(w, "retry: 1000\n\n")
	fl.Flush()
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case m := <-c:
			fmt.Fprintf(w, "data: %s\n\n", m)
			fl.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			fl.Flush()
		case <-u.quit:
			for { // the last events, __quit included
				select {
				case m := <-c:
					fmt.Fprintf(w, "data: %s\n\n", m)
				default:
					fl.Flush()
					return
				}
			}
		}
	}
}

// listen starts the server on a free local port and returns the page address.
func (u *webUI) listen() (string, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	u.addr = ln.Addr().String()
	u.srv = &http.Server{Handler: u, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = u.srv.Serve(ln) }()
	return "http://" + u.addr + "/app/" + u.token, nil
}

// wait returns when the page asked to quit, or when no page has been open
// for a while and nothing is running.
func (u *webUI) wait(busy func() bool) {
	start := time.Now()
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-u.quit:
			time.Sleep(300 * time.Millisecond) // the last answer and events go out
			return
		case <-t.C:
			u.mu.Lock()
			n, seen, left := len(u.clients), u.seen, u.left
			u.mu.Unlock()
			if n > 0 || busy() {
				continue
			}
			if (seen && time.Since(left) > webIdle) || (!seen && time.Since(start) > webFirstVisit) {
				return
			}
		}
	}
}

func (u *webUI) close() {
	u.quitOnce.Do(func() { close(u.quit) })
	if u.srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = u.srv.Shutdown(ctx)
	}
}

// showWindow opens the page as an app window. MOGG_NO_BROWSER=1 leaves that
// to someone else (tests, or a browser of your choice).
func showWindow(url string) error {
	if os.Getenv("MOGG_NO_BROWSER") != "" {
		return nil
	}
	return openAppWindow(url)
}

// runWebGUI shows the loader in the browser: always on Linux, on Windows
// with MOGG_UI=browser.
func runWebGUI(mode string) {
	_ = os.MkdirAll(dataDir(), 0o755)
	if passwordPrompt == promptNone {
		passwordPrompt = promptDialog
	}
	page, _ := assets.ReadFile("ui/index.html")
	u := newWebUI(page)
	app := &App{w: u, mode: mode}
	app.bind()
	url, err := u.listen()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Moggtify couldn't open its window:", err)
		return
	}
	release, other, ok := claimUI(url)
	if !ok {
		u.close()
		if other != "" {
			fmt.Println("Moggtify is already open at", other)
			_ = showWindow(other)
		}
		return
	}
	defer release()
	fmt.Printf("Moggtify is open at %s\nClose its window to quit.\n", url)
	if err := showWindow(url); err != nil {
		fmt.Println("No browser found: open that address yourself.")
	}
	u.wait(app.busy.Load)
	u.close()
	if app.deleteOnExit {
		scheduleDelete(installDir(), dataDir())
	}
}
