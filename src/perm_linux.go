//go:build linux

package main

// Spotify from a package (deb, rpm, AUR, system Flatpak) belongs to root.
// Spicetify's Linux guide makes its folder writable once with chmod; Moggtify
// does the same, so the engine (which must not run as root) can patch it.

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

var errNeedsPermission = errors.New("Spotify's files belong to the system")

type permissionError struct{ dir string }

func (e *permissionError) Error() string {
	q := shellQuote(e.dir)
	return fmt.Sprintf("Moggtify needs to change Spotify's files, which belong to the system, and couldn't ask for your password. Run this once in a terminal, then try again: sudo chmod a+wr %s && sudo chmod -R a+wr %s/Apps", q, q)
}

func (e *permissionError) Is(target error) bool { return target == errNeedsPermission }

func shellQuote(s string) string {
	if s != "" && strings.Trim(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/._-+") == "" {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

const chmodScript = `chmod a+wr "$1" && chmod -R a+wr "$1/Apps"`

// prepareSpotifyFiles makes Spotify's folder writable for this user. It asks
// for the password once: in the terminal (moggtify install), with the
// system's password dialog (the window), or, in the background, only when
// sudo needs no password.
func prepareSpotifyFiles() error {
	if spotifyWritable() {
		return nil
	}
	dir := spotifyDir()
	var tries []*exec.Cmd
	if passwordPrompt == promptTerminal && hasTTY() {
		fmt.Fprintln(os.Stderr, "  Spotify's files belong to the system. Moggtify needs your password once to let you change them (chmod).")
		c := exec.Command("sudo", "-p", "  [moggtify] password for %u: ", "/bin/sh", "-c", chmodScript, "moggtify", dir)
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stderr, os.Stderr
		tries = append(tries, c)
	}
	if passwordPrompt != promptNone && hasDisplay() {
		tries = append(tries, exec.Command("pkexec", "/bin/sh", "-c", chmodScript, "moggtify", dir))
	}
	tries = append(tries, exec.Command("sudo", "-n", "/bin/sh", "-c", chmodScript, "moggtify", dir))
	for _, c := range tries {
		if _, err := exec.LookPath(c.Args[0]); err != nil {
			continue
		}
		if c.Run() == nil && spotifyWritable() {
			return nil
		}
	}
	return &permissionError{dir: dir}
}

func hasDisplay() bool { return os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "" }

func hasTTY() bool {
	f, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return false
	}
	f.Close()
	return true
}
