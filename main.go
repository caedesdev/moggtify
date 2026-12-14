package main

import (
	"embed"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

//go:embed runtime ui winres/icon-256.png
var assets embed.FS

func hasFlag(name string) bool {
	for _, a := range os.Args[1:] {
		if strings.EqualFold(a, name) {
			return true
		}
	}
	return false
}

func main() {
	runtime.LockOSThread()

	// Linux also has terminal commands (moggtify install, status, …).
	if code, ok := runCLI(os.Args[1:]); ok {
		os.Exit(code)
	}

	switch {
	case hasFlag("--dump-extension"):
		// Dev helper: write the in-Spotify bundle (moggtify.js) for previews.
		out := "dist/moggtify.js"
		for i, a := range os.Args {
			if strings.EqualFold(a, "--dump-extension") && i+1 < len(os.Args) {
				out = os.Args[i+1]
			}
		}
		_ = os.MkdirAll(filepath.Dir(out), 0o755)
		if err := os.WriteFile(out, buildExtras(defaultConfig()), 0o644); err != nil {
			os.Exit(1)
		}
	case hasFlag("--dump-userscript"):
		// Moggtify Web: write the userscript (a release file, like the exe).
		out := "dist/" + userscriptAsset
		for i, a := range os.Args {
			if strings.EqualFold(a, "--dump-userscript") && i+1 < len(os.Args) {
				out = os.Args[i+1]
			}
		}
		_ = os.MkdirAll(filepath.Dir(out), 0o755)
		if err := os.WriteFile(out, buildUserscript(), 0o644); err != nil {
			os.Exit(1)
		}
	case hasFlag("--background"):
		runBackgroundWatcher()
	case hasFlag("--apply-update"):
		runApplyUpdate()
	case hasFlag("--uninstall") && hasFlag("--quiet"):
		if err := withEngineLock(2*time.Minute, func() error { return uninstallApp(nil) }); err == nil {
			scheduleDelete(installDir(), dataDir())
		}
	case hasFlag("--uninstall"):
		runGUI("uninstall")
	default:
		runGUI("")
	}
}
