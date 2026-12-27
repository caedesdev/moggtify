package main

import "os/exec"

// passwordPrompt says how Moggtify may ask for the password when Spotify's
// files belong to the system (Linux only, perm_linux.go).
type promptKind int

const (
	promptNone     promptKind = iota // background: never ask
	promptDialog                     // the window: the system's password dialog
	promptTerminal                   // moggtify install: sudo in the terminal
)

var passwordPrompt = promptNone

// launchDetached starts a program that keeps running after Moggtify ends.
func launchDetached(exe string, args ...string) {
	_ = startDetached(exec.Command(exe, args...))
}
