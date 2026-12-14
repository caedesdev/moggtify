package main

import (
	"os"
	"path/filepath"
)

func currentExe() string {
	p, _ := os.Executable()
	p, _ = filepath.EvalSymlinks(p)
	return p
}

func isInstalledCopy() bool { return samePath(currentExe(), installedExe()) }

func appInstalled() bool { return exists(installedExe()) }

type InstallOptions struct {
	Desktop     bool `json:"desktop"`
	AutoReapply bool `json:"autoReapply"`
}

// uninstallApp restores Spotify and removes every trace of Moggtify (and
// the Spicetify engine, if Moggtify was the one that installed it). The
// program folder itself is deleted after the process exits.
func uninstallApp(p progressFn) error {
	if p == nil {
		p = noProgress
	}
	cfg := loadConfig()
	cfg.Patched = false
	_ = saveConfig(cfg)
	stopBackgroundWatcher()

	// Linux: putting the original back needs write access, too.
	if st := patchStatus(); st == "patched" || st == "outdated" {
		if err := prepareSpotifyFiles(); err != nil {
			return err
		}
	}

	p("close", "run", "")
	wasRunning := closeSpotify()
	p("close", "done", "")

	p("restore", "run", "")
	if err := restoreVanilla(); err != nil {
		return err
	}
	p("restore", "done", "")

	p("engine", "run", "")
	if cfg.EngineOwned {
		removeEngine()
		p("engine", "done", "removed")
	} else {
		removeRuntimeFiles()
		p("engine", "done", "kept – it was there before Moggtify")
	}
	_ = removeAll(updateDir())

	p("app", "run", "")
	removeIntegration()
	_ = os.Remove(configPath())
	p("app", "done", "")

	p("launch", "run", "")
	if wasRunning {
		_ = startSpotify()
	}
	p("launch", "done", "")
	return nil
}
