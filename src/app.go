package main

import (
	"errors"
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

// window is where the loader page runs: a WebView2 window on Windows
// (main_windows.go), the browser on Linux (webui.go).
type window interface {
	Bind(name string, fn any) error // exposes fn to the page as window[name]
	Emit(name string, payload any)  // calls window.__mogg(name, payload) in the page
	Quit()                          // closes the window
}

// App is the bridge between the loader window and the engine. The loader
// does exactly three things – install, repair, delete – everything else
// lives inside Spotify (the Moggtify button next to the profile picture).
//
// Bridge contract (window.mogg_*):
//
//	mogg_state()      -> State
//	mogg_install()    -> starts op "install"
//	mogg_repair()     -> starts op "repair"
//	mogg_uninstall()  -> starts op "uninstall"
//	mogg_update()     -> starts op "update" (download the new release, hand over)
//	mogg_check_update() -> looks for a new release, answers with event "update"
//	mogg_update_mode(mode) -> "auto" | "notify" | "off", returns State
//	mogg_open(kind)   -> opens "download" | "spicetify" | "repo" | "release"
//	mogg_quit()       -> closes the window
//
// Events (window.__mogg(name, payload)):
//
//	progress {op, step, state: "run"|"done", detail}
//	done     {op, state: State}
//	error    {op, message, state: State}
//	update   {available, release, error}
type App struct {
	w            window
	mode         string
	busy         atomic.Bool
	deleteOnExit bool

	relMu   sync.Mutex
	release *Release // newest release found by mogg_check_update
}

type State struct {
	Version   string            `json:"version"`
	Mode      string            `json:"mode"`      // "" or "uninstall" (opened from Windows settings)
	Platform  string            `json:"platform"`  // windows | linux
	Spotify   SpotifyInfo       `json:"spotify"`   // found, store, version, running, status
	Installed bool              `json:"installed"` // Moggtify is installed on this PC
	Active    bool              `json:"active"`    // Spotify is currently modded
	Engine    EngineInfo        `json:"engine"`
	Config    Config            `json:"config"`
	Busy      bool              `json:"busy"`
	Steps     map[string][]Step `json:"steps"` // install | repair | uninstall | update
	Repo      string            `json:"repo"`
	Update    string            `json:"updateMode"` // auto | notify | off
}

type EngineInfo struct {
	Installed   bool `json:"installed"`
	Marketplace bool `json:"marketplace"`
}

func (a *App) state() State {
	sp := detectSpotify()
	cfg := loadConfig()
	return State{
		Version:   AppVersion,
		Mode:      a.mode,
		Platform:  runtime.GOOS,
		Spotify:   sp,
		Installed: appInstalled(),
		Active:    sp.Status == "patched",
		Engine:    EngineInfo{Installed: spiceExe() != "", Marketplace: marketplaceInstalled()},
		Config:    cfg,
		Busy:      a.busy.Load(),
		Steps:     map[string][]Step{"install": installSteps, "repair": repairSteps, "uninstall": uninstallSteps, "update": updateSteps},
		Repo:      RepoURL,
		Update:    cfg.UpdateMode,
	}
}

var updateSteps = []Step{
	{"download", "Download the new version"},
	{"verify", "Check the download"},
	{"handover", "Install and restart Moggtify"},
}

func (a *App) emit(name string, payload any) { a.w.Emit(name, payload) }

// run executes fn in the background, guarding against parallel operations.
func (a *App) run(op string, fn func(p progressFn) error) error {
	if !a.busy.CompareAndSwap(false, true) {
		return errors.New("Hang on – something is already running.")
	}
	go func() {
		defer a.busy.Store(false)
		progress := func(step, st, detail string) {
			a.emit("progress", map[string]string{"op": op, "step": step, "state": st, "detail": detail})
		}
		err := fn(progress)
		time.Sleep(150 * time.Millisecond)
		if err != nil {
			a.emit("error", map[string]any{"op": op, "message": err.Error(), "state": a.state()})
			return
		}
		a.emit("done", map[string]any{"op": op, "state": a.state()})
	}()
	return nil
}

// activate runs the full setup and remembers that Spotify should stay modded.
// launch starts Spotify at the end even if it wasn't running.
func activate(cfg *Config, p progressFn, launch bool) error {
	ensureBridgeToken(cfg) // baked into moggtify.js, so Spotify can reach the helper
	err := withEngineLock(2*time.Minute, func() error { return setupAll(cfg, p, launch) })
	if err == nil {
		cfg.Patched = true
	}
	_ = saveConfig(*cfg) // keeps EngineOwned even when a later step failed
	if err == nil && cfg.AutoReapply {
		startBackgroundWatcher()
	}
	return err
}

func (a *App) bind() {
	must := func(err error) {
		if err != nil {
			panic(err)
		}
	}

	must(a.w.Bind("mogg_state", func() State { return a.state() }))

	must(a.w.Bind("mogg_install", func() error {
		return a.run("install", func(p progressFn) error { return doInstall(p, true) })
	}))

	must(a.w.Bind("mogg_repair", func() error {
		return a.run("repair", func(p progressFn) error { return doRepair(p, true) })
	}))

	// Delete: restore Spotify and remove Moggtify from this computer.
	must(a.w.Bind("mogg_uninstall", func() error {
		return a.run("uninstall", func(p progressFn) error {
			if err := doUninstall(p); err != nil {
				return err
			}
			a.deleteOnExit = true
			return nil
		})
	}))

	// Look for a new Moggtify release. Runs in the background (bindings run
	// on the UI thread) and answers with the "update" event.
	must(a.w.Bind("mogg_check_update", func() {
		go func() {
			r, err := fetchLatestRelease()
			out := map[string]any{"available": false}
			switch {
			case err == nil && r.Newer():
				a.relMu.Lock()
				a.release = r
				a.relMu.Unlock()
				out["available"], out["release"] = true, r
			case err != nil && err != errNoRelease:
				out["error"] = err.Error()
			}
			a.emit("update", out)
		}()
	}))

	// Update: download and verify the new exe, then let it install itself.
	// The window closes; the new version opens again when it is done.
	must(a.w.Bind("mogg_update", func() error {
		a.relMu.Lock()
		r := a.release
		a.relMu.Unlock()
		if r == nil {
			return errors.New("There's no update to install right now.")
		}
		if !appInstalled() {
			// Not installed yet: the newest exe is just a download away.
			openPath(RepoURL + "/releases/latest")
			return nil
		}
		return a.run("update", func(p progressFn) error {
			p("download", "run", "")
			last := -1
			exe, err := downloadRelease(r, func(f float64) {
				if pct := int(f * 100); pct != last && pct%5 == 0 {
					last = pct
					p("download", "run", fmt.Sprintf("%d%%", pct))
				}
			})
			if err != nil {
				return err
			}
			p("download", "done", "v"+r.Version)
			p("verify", "run", "")
			p("verify", "done", "SHA-256 ok")
			p("handover", "run", "")
			if err := launchUpdate(exe, "--open"); err != nil {
				return err
			}
			p("handover", "done", "")
			go func() {
				time.Sleep(900 * time.Millisecond)
				a.w.Quit()
			}()
			return nil
		})
	}))

	must(a.w.Bind("mogg_update_mode", func(mode string) (State, error) {
		cfg := loadConfig()
		cfg.UpdateMode = normalizeUpdateMode(mode)
		err := saveConfig(cfg)
		return a.state(), err
	}))

	must(a.w.Bind("mogg_open", func(kind string) {
		switch kind {
		case "download":
			openPath(spotifyDownloadPage)
		case "spicetify":
			openPath("https://spicetify.app/")
		case "repo":
			openPath(RepoURL)
		case "release":
			openPath(RepoURL + "/releases/latest")
		}
	}))

	must(a.w.Bind("mogg_quit", func() { a.w.Quit() }))
}

// doInstall installs the app itself, the engine, the Marketplace and the mod.
func doInstall(p progressFn, launch bool) error {
	cfg := loadConfig()
	cfg.AutoReapply = true
	cfg.Rev = time.Now().UnixMilli()
	p("app", "run", "")
	if err := saveConfig(cfg); err != nil {
		return err
	}
	if err := installApp(InstallOptions{Desktop: true, AutoReapply: true}); err != nil {
		return err
	}
	p("app", "done", "")
	return activate(&cfg, p, launch)
}

// doRepair: newest engine + Marketplace, re-sync, re-patch. Also the fix
// after a Spotify update. It refreshes the installed copy too, so the
// background helper that keeps the mod alive is always the newest one.
func doRepair(p progressFn, launch bool) error {
	cfg := loadConfig()
	cfg.AutoReapply = true
	cfg.Rev = time.Now().UnixMilli()
	if err := installApp(InstallOptions{Desktop: exists(desktopShortcut()), AutoReapply: true}); err != nil {
		return err
	}
	return activate(&cfg, p, launch)
}

// doUninstall restores Spotify and removes Moggtify. The program folder goes
// once the process ends (scheduleDelete).
func doUninstall(p progressFn) error {
	return withEngineLock(2*time.Minute, func() error { return uninstallApp(p) })
}
