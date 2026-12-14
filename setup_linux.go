//go:build linux

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

func applicationsDir() string { return filepath.Join(dataHome(), "applications") }
func menuEntry() string       { return filepath.Join(applicationsDir(), "moggtify.desktop") }
func autostartEntry() string  { return filepath.Join(configHome(), "autostart", "moggtify.desktop") }
func iconFile() string {
	return filepath.Join(dataHome(), "icons", "hicolor", "256x256", "apps", "moggtify.png")
}
func binLink() string { return filepath.Join(homeDir(), ".local", "bin", "moggtify") }

// Linux desktops rarely show icons on the desktop; the app menu has it.
func desktopShortcut() string { return "" }

// installApp copies the running program to ~/.local/share/moggtify/bin and
// adds it to the app menu, the terminal (~/.local/bin/moggtify) and, for the
// background helper, autostart. Install and Repair both run it, so the copy
// that autostarts is always the newest one.
func installApp(opts InstallOptions) error {
	if err := os.MkdirAll(installDir(), 0o755); err != nil {
		return err
	}
	if !isInstalledCopy() {
		// The helper runs from the installed copy: stop it, activate()
		// starts the new one afterwards.
		stopBackgroundWatcher()
		if err := replaceExe(currentExe(), installedExe()); err != nil {
			return fmt.Errorf("could not copy Moggtify: %w", err)
		}
	}
	_ = os.MkdirAll(dataDir(), 0o755)

	if icon, err := assets.ReadFile("winres/icon-256.png"); err == nil {
		_ = os.MkdirAll(filepath.Dir(iconFile()), 0o755)
		_ = writeFileAtomic(iconFile(), icon)
	}
	if err := os.MkdirAll(applicationsDir(), 0o755); err != nil {
		return err
	}
	if err := writeFileAtomic(menuEntry(), []byte(desktopEntry(installedExe(), iconFile(), false))); err != nil {
		return err
	}
	// ~/.local/bin is on PATH on most distros: `moggtify status` etc. A
	// file the user put there stays untouched.
	if _, err := os.Lstat(binLink()); os.IsNotExist(err) {
		_ = os.MkdirAll(filepath.Dir(binLink()), 0o755)
		_ = os.Symlink(installedExe(), binLink())
	}
	return setAutostart(opts.AutoReapply)
}

// replaceExe puts src at dst. Renaming over a running program is fine on
// Linux: it keeps running from the old file.
func replaceExe(src, dst string) error {
	if err := copyFile(src, dst); err != nil {
		return err
	}
	return os.Chmod(dst, 0o755)
}

func cleanupOldExes() {}

func setAutostart(on bool) error {
	if on && exists(installedExe()) {
		_ = os.MkdirAll(filepath.Dir(autostartEntry()), 0o755)
		return writeFileAtomic(autostartEntry(), []byte(desktopEntry(installedExe(), iconFile(), true)))
	}
	if err := os.Remove(autostartEntry()); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// removeIntegration takes Moggtify out of the app menu, autostart and PATH.
func removeIntegration() {
	_ = setAutostart(false)
	_ = os.Remove(menuEntry())
	_ = os.Remove(iconFile())
	if l, err := os.Readlink(binLink()); err == nil && l == installedExe() {
		_ = os.Remove(binLink())
	}
}

// scheduleDelete removes folders. On Linux a running program can delete its
// own file, so there is nothing to wait for.
func scheduleDelete(dirs ...string) {
	time.Sleep(100 * time.Millisecond)
	for _, d := range dirs {
		_ = os.RemoveAll(d)
	}
}
