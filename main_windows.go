//go:build windows

package main

import (
	"encoding/json"
	"os"
	"unsafe"

	"github.com/jchv/go-webview2"
	"golang.org/x/sys/windows"
)

func runGUI(mode string) {
	// Only one window at a time - focus the existing one instead.
	name, _ := windows.UTF16PtrFromString(`Local\MoggtifyApp`)
	m, err := windows.CreateMutex(nil, false, name)
	if err == windows.ERROR_ALREADY_EXISTS {
		focusExisting()
		return
	}
	if m != 0 {
		defer windows.CloseHandle(m)
	}

	// MOGG_UI=browser opens the loader in the default browser instead of
	// WebView2: the same page and bridge the Linux version uses.
	if os.Getenv("MOGG_UI") == "browser" {
		runWebGUI(mode)
		return
	}

	initDPI()
	_ = os.MkdirAll(dataDir(), 0o755)
	os.Setenv("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FF0A0A10")

	s := dpiScale()
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     os.Getenv("MOGG_DEBUG") != "",
		AutoFocus: true,
		DataPath:  webviewDataDir(),
		WindowOptions: webview2.WindowOptions{
			Title:  AppName,
			Width:  uint(1040 * s),
			Height: uint(680 * s),
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		if messageBox(AppName, "Moggtify braucht die Microsoft Edge WebView2 Runtime.\n\nJetzt die Download-Seite öffnen?", 0x04|0x40) == 6 {
			openPath("https://developer.microsoft.com/microsoft-edge/webview2/")
		}
		return
	}
	defer w.Destroy()

	styleWindow(uintptr(w.Window()))
	w.SetSize(int(900*s), int(600*s), webview2.HintMin)

	app := &App{w: webviewWindow{w}, mode: mode}
	app.bind()

	html, _ := assets.ReadFile("ui/index.html")
	w.SetHtml(string(html))
	w.Run()

	if app.deleteOnExit {
		scheduleDelete(installDir(), dataDir())
	}
}

// webviewWindow puts the WebView2 window behind the window interface.
type webviewWindow struct{ w webview2.WebView }

func (v webviewWindow) Bind(name string, fn any) error { return v.w.Bind(name, fn) }

// Emit calls window.__mogg(name, payload) in the page.
func (v webviewWindow) Emit(name string, payload any) {
	n, _ := json.Marshal(name)
	b, _ := json.Marshal(payload)
	v.w.Dispatch(func() {
		v.w.Eval("window.__mogg&&window.__mogg(" + string(n) + "," + string(b) + ")")
	})
}

func (v webviewWindow) Quit() {
	v.w.Dispatch(func() { v.w.Terminate() })
}

func focusExisting() {
	findWindow := user32.NewProc("FindWindowW")
	setFg := user32.NewProc("SetForegroundWindow")
	showWin := user32.NewProc("ShowWindow")
	cls, _ := windows.UTF16PtrFromString("webview")
	title, _ := windows.UTF16PtrFromString(AppName)
	h, _, _ := findWindow.Call(uintptr(unsafe.Pointer(cls)), uintptr(unsafe.Pointer(title)))
	if h != 0 {
		showWin.Call(h, 9) // SW_RESTORE
		setFg.Call(h)
	}
}
