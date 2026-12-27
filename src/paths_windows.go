//go:build windows

package main

import (
	"os"
	"path/filepath"
)

func localAppData() string {
	if v := os.Getenv("LOCALAPPDATA"); v != "" {
		return v
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, "AppData", "Local")
}

func roamingAppData() string {
	if v := os.Getenv("APPDATA"); v != "" {
		return v
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, "AppData", "Roaming")
}

// Moggtify's own data (config, webview cache).
func dataDir() string        { return filepath.Join(localAppData(), AppName) }
func webviewDataDir() string { return filepath.Join(dataDir(), "webview") }

// Where the app installs itself.
func installDir() string   { return filepath.Join(localAppData(), "Programs", AppName) }
func installedExe() string { return filepath.Join(installDir(), AppName+".exe") }
