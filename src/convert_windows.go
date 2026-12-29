//go:build windows

package main

// Moggtify.exe --convert <file> <new file> <bytes at most>
//
// Edge's engine can read what Spotify's browser can't, and every PC with
// Moggtify has it: WebView2 shows the loader, too. Here it gets a window that
// is never shown. The page in it (runtime/convert.html) fetches the file from
// 127.0.0.1 piece by piece and hands back the new one. What happens is printed
// as lines of JSON, for the helper (convert.go).

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const convertStarts = 45 * time.Second // WebView2 gets this long to open the page

// canConvert: WebView2 is there. Every status says so, so this only looks up
// what WebView2's installer wrote down.
var canConvert = func() bool {
	const runtime = `Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	for _, at := range []struct {
		root registry.Key
		path string
	}{
		{registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\` + runtime},
		{registry.LOCAL_MACHINE, `SOFTWARE\` + runtime},
		{registry.CURRENT_USER, `Software\` + runtime},
	} {
		k, err := registry.OpenKey(at.root, at.path, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		v, _, err := k.GetStringValue("pv")
		k.Close()
		if err == nil && v != "" && v != "0.0.0.0" {
			return true
		}
	}
	return false
}

// setBackground: no console, and whatever the user is doing goes first.
func setBackground(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000 | windows.BELOW_NORMAL_PRIORITY_CLASS} // CREATE_NO_WINDOW
}

func runConvert(in, out, limit string) int {
	say := func(l convertLine) {
		if json.NewEncoder(os.Stdout).Encode(l) != nil {
			os.Exit(1) // the helper is gone
		}
	}
	fail := func(why string) int { say(convertLine{Error: why}); return 1 }
	most, err := strconv.ParseInt(limit, 10, 64)
	if err != nil || most < minConvertOut || most > maxConvertOut {
		return fail("bad limit")
	}
	f, err := os.Open(in)
	if err != nil {
		return fail(errConvertFailed.Error())
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return fail(errConvertFailed.Error())
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fail(errConvertFailed.Error())
	}
	defer ln.Close()

	// Only the page in our window knows the way: every address starts with this.
	key := make([]byte, 16)
	_, _ = rand.Read(key)
	root := "/" + hex.EncodeToString(key) + "/"

	code := 1
	thread := windows.GetCurrentThreadId()
	var once sync.Once
	end := func(c int, l convertLine) {
		once.Do(func() {
			code = c
			say(l)
			user32.NewProc("PostThreadMessageW").Call(uintptr(thread), 0x0012, 0, 0) // WM_QUIT
		})
	}
	opened := make(chan struct{})
	var open sync.Once
	go func() {
		select {
		case <-opened:
		case <-time.After(convertStarts):
			say(convertLine{Error: "WebView2 didn't start"})
			os.Exit(1)
		}
	}()
	page := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name, ok := strings.CutPrefix(r.URL.Path, root)
		if !ok || !localHost(r.Host) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		switch name {
		case "":
			open.Do(func() { close(opened) })
			html, _ := assets.ReadFile("runtime/convert.html")
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write(html)
		case "tags.js", "opus.js", "convert.js":
			js, _ := assets.ReadFile("runtime/" + name)
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			_, _ = w.Write(js)
		case "job":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]int64{"size": st.Size(), "most": most})
		case "file":
			w.Header().Set("Content-Type", "application/octet-stream")
			http.ServeContent(w, r, "", time.Time{}, io.NewSectionReader(f, 0, st.Size()))
		case "progress":
			b, _ := io.ReadAll(io.LimitReader(r.Body, 32))
			if p, err := strconv.ParseFloat(string(b), 64); err == nil && p > 0 && p <= 1 {
				say(convertLine{Progress: p})
			}
		case "done":
			q := r.URL.Query()
			to, err := os.Create(out)
			if err == nil {
				_, err = io.Copy(to, http.MaxBytesReader(w, r.Body, most))
				if e := to.Close(); err == nil {
					err = e
				}
			}
			if err != nil {
				end(1, convertLine{Error: errConvertStore.Error()})
				return
			}
			end(0, convertLine{Done: true, Type: q.Get("type"), Note: q.Get("note"), How: q.Get("how")})
		case "failed":
			b, _ := io.ReadAll(io.LimitReader(r.Body, 300))
			end(1, convertLine{Error: strings.TrimSpace(string(b))})
		default:
			http.NotFound(w, r)
		}
	})
	go func() { _ = http.Serve(ln, page) }()

	hwnd := hiddenWindow()
	if hwnd == 0 {
		return fail("no window")
	}
	_ = os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-background-networking --disable-component-update --mute-audio")
	view := edge.NewChromium()
	view.DataPath = filepath.Join(filepath.Dir(out), "webview")
	if !view.Embed(hwnd) {
		return fail("WebView2 didn't start")
	}
	view.Navigate("http://" + ln.Addr().String() + root)
	messageLoop()
	return code
}

// hiddenWindow is there for WebView2 only, which needs one. It's never shown.
func hiddenWindow() uintptr {
	type wndClass struct {
		size, style                        uint32
		proc                               uintptr
		clsExtra, wndExtra                 int32
		instance, icon, cursor, background uintptr
		menu, name                         *uint16
		iconSm                             uintptr
	}
	defProc := user32.NewProc("DefWindowProcW")
	name, _ := windows.UTF16PtrFromString("MoggtifyConvert")
	c := wndClass{name: name, proc: syscall.NewCallback(func(h, m, wp, lp uintptr) uintptr {
		r, _, _ := defProc.Call(h, m, wp, lp)
		return r
	})}
	c.size = uint32(unsafe.Sizeof(c))
	user32.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&c)))
	h, _, _ := user32.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(name)), 0, 0x00CF0000, 0, 0, 640, 480, 0, 0, 0, 0) // WS_OVERLAPPEDWINDOW, without WS_VISIBLE
	return h
}

// messageLoop runs until somebody posts WM_QUIT.
func messageLoop() {
	var m struct {
		hwnd           uintptr
		message        uint32
		wParam, lParam uintptr
		time           uint32
		x, y           int32
	}
	get, translate, dispatch := user32.NewProc("GetMessageW"), user32.NewProc("TranslateMessage"), user32.NewProc("DispatchMessageW")
	for {
		r, _, _ := get.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		translate.Call(uintptr(unsafe.Pointer(&m)))
		dispatch.Call(uintptr(unsafe.Pointer(&m)))
	}
}
