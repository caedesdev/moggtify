package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"moggtify"
)

var assets = moggtify.Assets

func hasFlag(name string) bool {
	for _, a := range os.Args[1:] {
		if strings.EqualFold(a, name) {
			return true
		}
	}
	return false
}

// dump writes a generated file to the path after the flag, or to dist/.
func dump(flag, name string, content []byte) {
	out := flagValue(flag)
	if out == "" {
		out = filepath.Join("dist", name)
	}
	_ = os.MkdirAll(filepath.Dir(out), 0o755)
	if err := os.WriteFile(out, content, 0o644); err != nil {
		os.Exit(1)
	}
}

func main() {
	runtime.LockOSThread()

	// Linux also has terminal commands (moggtify install, status, …).
	if code, ok := runCLI(os.Args[1:]); ok {
		os.Exit(code)
	}

	switch {
	case hasFlag("--dump-extension"): // the in-Spotify bundle, for previews
		dump("--dump-extension", "moggtify.js", buildExtras(defaultConfig()))
	case hasFlag("--dump-userscript"): // Moggtify Web (a release file, like the exe)
		dump("--dump-userscript", userscriptAsset, buildUserscript())
	case hasFlag("--dump-update"): // updates from inside Spotify (a release file)
		dump("--dump-update", runtimeAsset, buildPageUpdate())
	case hasFlag("--convert"): // one file, for the background helper (convert.go)
		if len(os.Args) != 5 {
			os.Exit(2)
		}
		os.Exit(runConvert(os.Args[2], os.Args[3], os.Args[4]))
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
