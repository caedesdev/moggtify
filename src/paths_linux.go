//go:build linux

package main

import (
	"os"
	"path/filepath"
)

func homeDir() string {
	h, err := os.UserHomeDir()
	if err != nil || h == "" {
		return "/"
	}
	return h
}

// xdgDir is an XDG base directory: the variable when it holds an absolute
// path, otherwise its default below the home folder.
func xdgDir(env string, def ...string) string {
	if v := os.Getenv(env); v != "" && filepath.IsAbs(v) {
		return v
	}
	return filepath.Join(append([]string{homeDir()}, def...)...)
}

func configHome() string { return xdgDir("XDG_CONFIG_HOME", ".config") }
func dataHome() string   { return xdgDir("XDG_DATA_HOME", ".local", "share") }
func stateHome() string  { return xdgDir("XDG_STATE_HOME", ".local", "state") }

// Moggtify's own data: config, update downloads, lock files.
func dataDir() string { return filepath.Join(dataHome(), "moggtify") }

// Where the app installs itself. The app menu entry and ~/.local/bin/moggtify
// point here.
func installDir() string   { return filepath.Join(dataDir(), "bin") }
func installedExe() string { return filepath.Join(installDir(), "moggtify") }
