package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"
)

const (
	AppName    = "Moggtify"
	AppVersion = "1.5.0"
	RepoURL    = "https://github.com/caedesdev/moggtify"
	// TogetherServer is the lobby server for Listen together (together/ in
	// this repository, a Cloudflare Worker), as wss://…. Empty: no Together tab.
	TogetherServer = "wss://moggtify-together.moggtify-together.workers.dev"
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
func configPath() string     { return filepath.Join(dataDir(), "config.json") }
func webviewDataDir() string { return filepath.Join(dataDir(), "webview") }

// Where the app installs itself.
func installDir() string   { return filepath.Join(localAppData(), "Programs", AppName) }
func installedExe() string { return filepath.Join(installDir(), AppName+".exe") }

// Config is what the user picked in Moggtify. The Spicetify config file is
// derived from it on every apply.
type Config struct {
	Extensions  map[string]bool `json:"extensions"` // Spicetify extension file -> enabled
	Apps        map[string]bool `json:"apps"`       // custom app folder -> enabled
	Extras      map[string]bool `json:"extras"`     // Moggtify extras -> enabled
	AutoReapply bool            `json:"autoReapply"`
	Patched     bool            `json:"patched"`     // user wants Spotify modded
	EngineOwned bool            `json:"engineOwned"` // we installed Spicetify ourselves
	Rev         int64           `json:"rev"`

	// Updates of Moggtify itself (GitHub releases).
	UpdateMode   string        `json:"updateMode"`             // auto | notify | off
	BridgeToken  string        `json:"bridgeToken"`            // shared secret between Spotify and the helper
	PendingApply bool          `json:"pendingApply,omitempty"` // a new runtime is live, Spotify needs one full apply
	LastUpdate   *UpdateRecord `json:"lastUpdate,omitempty"`
}

// UpdateRecord remembers the last self-update so Spotify can say what's new,
// or why it failed.
type UpdateRecord struct {
	From  string `json:"from"`
	To    string `json:"to"`
	At    int64  `json:"at"`
	Error string `json:"error,omitempty"`
}

const (
	UpdateAuto   = "auto"   // download and install new releases on their own
	UpdateNotify = "notify" // only say that a new release is out
	UpdateOff    = "off"    // never check
)

func normalizeUpdateMode(m string) string {
	switch m {
	case UpdateNotify, UpdateOff:
		return m
	}
	return UpdateAuto
}

// ensureBridgeToken gives the config a random token once. It returns true
// when it created one, so the caller knows to save the config.
func ensureBridgeToken(cfg *Config) bool {
	if len(cfg.BridgeToken) >= 32 {
		return false
	}
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return false
	}
	cfg.BridgeToken = hex.EncodeToString(b)
	return true
}

func defaultConfig() Config {
	cfg := Config{
		Extensions:  map[string]bool{},
		Apps:        map[string]bool{},
		Extras:      map[string]bool{},
		AutoReapply: true,
		Rev:         time.Now().UnixMilli(),
		UpdateMode:  UpdateAuto,
	}
	for _, e := range bundledExtensions {
		cfg.Extensions[e.ID] = e.Default
	}
	for _, a := range bundledApps {
		cfg.Apps[a.ID] = a.Default
	}
	for _, x := range extrasCatalog() {
		cfg.Extras[x.ID] = x.Default
	}
	return cfg
}

func loadConfig() Config {
	cfg := defaultConfig()
	b, err := os.ReadFile(configPath())
	if err != nil {
		return cfg
	}
	var saved Config
	if json.Unmarshal(b, &saved) != nil {
		return cfg
	}
	// Merge so newly added catalog entries get their defaults.
	for k, v := range saved.Extensions {
		cfg.Extensions[k] = v
	}
	for k, v := range saved.Apps {
		cfg.Apps[k] = v
	}
	for k, v := range saved.Extras {
		cfg.Extras[k] = v
	}
	cfg.AutoReapply = saved.AutoReapply
	cfg.Patched = saved.Patched
	cfg.EngineOwned = saved.EngineOwned
	if saved.Rev != 0 {
		cfg.Rev = saved.Rev
	}
	cfg.UpdateMode = normalizeUpdateMode(saved.UpdateMode)
	cfg.BridgeToken = saved.BridgeToken
	cfg.PendingApply = saved.PendingApply
	cfg.LastUpdate = saved.LastUpdate
	cfg.Apps["marketplace"] = true // the Marketplace is the point of the whole thing
	return cfg
}

func saveConfig(cfg Config) error {
	if err := os.MkdirAll(dataDir(), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	tmp := configPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, configPath())
}

/* ---- small fs helpers ---- */

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	os.Remove(dst)
	return os.Rename(tmp, dst)
}

// retry runs fn until it succeeds or the timeout passes. Spotify sometimes
// keeps file handles open for a moment after its process ended.
func retry(timeout time.Duration, fn func() error) error {
	deadline := time.Now().Add(timeout)
	for {
		err := fn()
		if err == nil || time.Now().After(deadline) {
			return err
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func removeAll(p string) error {
	return retry(6*time.Second, func() error {
		err := os.RemoveAll(p)
		if err != nil && errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	})
}
