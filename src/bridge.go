package main

// The bridge lets Moggtify inside Spotify talk to the background helper:
// update status, "Update now", the update mode, "Restart Spotify", songs from
// Spotify's Local Files for a lobby (localfiles.go), and files that Spotify
// can't play as they are (convert.go).
//
// It listens on 127.0.0.1 only and every request needs the token that is
// baked into moggtify.js. Browsers can't reach it from other websites:
// requests from foreign origins are refused, and the custom token header
// forces a CORS preflight that only Spotify's origin passes.

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

var bridgePorts = []int{47861, 47862, 47863}

const bridgeHeader = "X-Moggtify-Token"

type bridge struct {
	token   string
	port    int
	up      *updater
	restart func() error // full apply + Spotify restart
}

// startBridge listens on the first free port. It never fails the watcher:
// without a bridge Spotify falls back to checking GitHub itself.
func startBridge(b *bridge) *http.Server {
	for _, p := range bridgePorts {
		ln, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(p))
		if err != nil {
			continue
		}
		b.port = p
		srv := &http.Server{Handler: b, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
		go func() { _ = srv.Serve(ln) }()
		return srv
	}
	return nil
}

// allowedOrigin accepts Spotify's own pages only.
func allowedOrigin(o string) bool {
	u, err := url.Parse(o)
	if err != nil || u.Scheme != "https" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "xpui.app.spotify.com" || strings.HasSuffix(h, ".spotify.com")
}

// localHost blocks DNS rebinding: the Host header must name this machine.
func localHost(host string) bool {
	h := host
	if x, _, err := net.SplitHostPort(host); err == nil {
		h = x
	}
	return h == "127.0.0.1" || strings.EqualFold(h, "localhost")
}

func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !localHost(r.Host) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if o := r.Header.Get("Origin"); o != "" {
		if !allowedOrigin(o) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", o)
		w.Header().Set("Vary", "Origin")
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", bridgeHeader+", Content-Type")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if b.token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get(bridgeHeader)), []byte(b.token)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Cache-Control", "no-store")

	post := r.Method == http.MethodPost
	switch r.URL.Path {
	case "/v1/status":
		b.reply(w, nil)
	case "/v1/check":
		if !post {
			break
		}
		go b.up.check(true)               // "Check now": with automatic updates, a new version installs right away
		time.Sleep(50 * time.Millisecond) // let the state say "checking"
		b.reply(w, nil)
	case "/v1/update":
		if !post {
			break
		}
		go b.up.install()
		time.Sleep(50 * time.Millisecond)
		b.reply(w, nil)
	case "/v1/mode":
		if !post {
			break
		}
		var body struct {
			Mode string `json:"mode"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&body) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		cfg := loadConfig()
		cfg.UpdateMode = normalizeUpdateMode(body.Mode)
		err := saveConfig(cfg)
		if err == nil && cfg.UpdateMode == UpdateAuto {
			go b.up.check(true)
		}
		b.reply(w, err)
	case "/v1/config":
		// A loaded config switches the bundled extensions and apps. They
		// take effect with the next full apply: right away when Spotify
		// restarts through /v1/restart, otherwise once Spotify is closed.
		if !post {
			break
		}
		var body struct {
			Extensions *[]string `json:"extensions"`
			Apps       *[]string `json:"apps"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		var changed bool
		err := withEngineLock(5*time.Second, func() error {
			cfg := loadConfig()
			if changed = applyConfigItems(&cfg, body.Extensions, body.Apps); !changed {
				return nil
			}
			cfg.PendingApply = true
			return saveConfig(cfg)
		})
		b.replyWith(w, err, map[string]any{"changed": changed})
	case "/v1/config/save":
		if !post {
			break
		}
		var body struct {
			Name   string          `json:"name"`
			Config json.RawMessage `json:"config"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, maxConfigSize+4<<10)).Decode(&body) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		path, err := exportConfigFile(body.Name, body.Config)
		if err == nil {
			revealFile(path)
		}
		b.replyWith(w, err, map[string]any{"path": path})
	case "/v1/files":
		// Songs from Local Files: how big they are and what kind of file.
		if !post {
			break
		}
		var body struct {
			Files []localRef `json:"files"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Files) > maxLocalRefs {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		b.replyWith(w, nil, map[string]any{"files": loadLocalList().describe(body.Files)})
	case "/v1/file":
		// One of them, whole. Trouble is told as JSON.
		if !post {
			break
		}
		var ref localRef
		if json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&ref) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		b.sendLocalFile(w, ref)
	case "/v1/convert":
		// A file that Spotify can't play goes in, one that it can comes out.
		if !post {
			break
		}
		b.convert(w, r)
	case "/v1/restart":
		if !post {
			break
		}
		// Answer first: the restart closes the page that asked. If it fails,
		// the page is still there and finds out why in the status.
		if b.restart != nil && b.up.startRestart() {
			go func() { time.Sleep(300 * time.Millisecond); b.up.endRestart(b.restart()) }()
		}
		b.reply(w, nil)
	default:
		http.NotFound(w, r)
		return
	}
	if !post && r.URL.Path != "/v1/status" {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (b *bridge) sendLocalFile(w http.ResponseWriter, ref localRef) {
	path, st, err := loadLocalList().find(ref)
	if err != nil {
		b.reply(w, err)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		b.reply(w, errLocalMissing)
		return
	}
	defer f.Close()
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(time.Minute)) // big files take longer than other answers
	w.Header().Set("Content-Type", audioKind(path))
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = io.CopyN(w, f, st.Size())
}

func (b *bridge) reply(w http.ResponseWriter, err error) { b.replyWith(w, err, nil) }

func (b *bridge) replyWith(w http.ResponseWriter, err error, extra map[string]any) {
	st := b.up.status()
	out := map[string]any{"ok": err == nil, "status": st, "convert": canConvert()}
	for k, v := range extra {
		out[k] = v
	}
	if err != nil {
		out["error"] = err.Error()
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (b *bridge) String() string { return fmt.Sprintf("bridge on 127.0.0.1:%d", b.port) }
