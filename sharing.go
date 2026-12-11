package main

// Shared configs: a whole Moggtify setup in one JSON file (or a short code) that
// can be saved, restored and shared. Designs and extras live inside Spotify,
// so moggtify.js builds and reads the config; Go only takes care of what
// lives here: which Spicetify extensions and apps are on, and saving the
// file to the Downloads folder.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const configMark = "config"

// maxConfigSize caps what the bridge accepts. A config with 24 own
// designs is a few KB.
const maxConfigSize = 256 << 10

// applyConfigItems switches the bundled extensions and apps to the given
// lists. A nil list leaves that group alone; unknown IDs are ignored and
// required apps (the Marketplace) stay on. It reports whether anything
// changed.
func applyConfigItems(cfg *Config, exts, apps *[]string) bool {
	changed := false
	set := func(m map[string]bool, items []CatalogItem, want []string) map[string]bool {
		if m == nil {
			m = map[string]bool{}
		}
		on := map[string]bool{}
		for _, id := range want {
			on[id] = true
		}
		for _, it := range items {
			cur, ok := m[it.ID]
			if !ok {
				cur = it.Default
			}
			next := on[it.ID] || it.Required
			if !ok || cur != next {
				if cur != next {
					changed = true
				}
				m[it.ID] = next
			}
		}
		return m
	}
	if exts != nil {
		cfg.Extensions = set(cfg.Extensions, bundledExtensions, *exts)
	}
	if apps != nil {
		cfg.Apps = set(cfg.Apps, bundledApps, *apps)
	}
	return changed
}

// configExportDir is where saved configs go. A variable so tests can redirect it.
var configExportDir = func() string {
	if p, err := windows.KnownFolderPath(windows.FOLDERID_Downloads, 0); err == nil && p != "" {
		return p
	}
	return filepath.Join(os.Getenv("USERPROFILE"), "Downloads")
}

var configNameRe = regexp.MustCompile(`[^\p{L}\p{N} _.-]+`)

// exportConfigFile checks that raw is a Moggtify config, writes it nicely
// formatted to the Downloads folder and returns the file's path.
func exportConfigFile(name string, raw []byte) (string, error) {
	var probe struct {
		Moggtify string `json:"moggtify"`
	}
	if len(raw) == 0 || len(raw) > maxConfigSize || json.Unmarshal(raw, &probe) != nil || probe.Moggtify != configMark {
		return "", errors.New("That isn't a Moggtify config.")
	}
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, raw, "", "  "); err != nil {
		return "", errors.New("That isn't a Moggtify config.")
	}
	pretty.WriteByte('\n')

	clean := strings.Join(strings.Fields(configNameRe.ReplaceAllString(name, "")), " ")
	clean = strings.Trim(clean, ". ")
	if r := []rune(clean); len(r) > 40 {
		clean = strings.TrimSpace(string(r[:40]))
	}
	base := "Moggtify config"
	if clean != "" && !strings.EqualFold(clean, base) {
		base += " - " + clean
	}
	base += " - " + time.Now().Format("2006-01-02")

	dir := configExportDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("Couldn't open your Downloads folder (%v).", err)
	}
	path := filepath.Join(dir, base+".json")
	for i := 2; ; i++ {
		if _, err := os.Stat(path); os.IsNotExist(err) {
			break
		}
		if i > 99 {
			return "", errors.New("Your Downloads folder has too many Moggtify configs from today.")
		}
		path = filepath.Join(dir, fmt.Sprintf("%s (%d).json", base, i))
	}
	if err := writeFileAtomic(path, pretty.Bytes()); err != nil {
		return "", fmt.Errorf("Couldn't save the config (%v).", err)
	}
	return path, nil
}

// revealFile opens Explorer with the file selected.
func revealFile(path string) {
	if noProcessControl {
		return
	}
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + path + `"`}
	_ = cmd.Start()
}
