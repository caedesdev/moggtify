package main

import "errors"

// withEngineLock (lock_windows.go, lock_linux.go) serialises everything that
// runs Spicetify or touches Spotify's files across processes: the loader
// window and the background watcher must never patch at the same time.

var errEngineBusy = errors.New("Moggtify is already working on Spotify in the background – try again in a minute.")
