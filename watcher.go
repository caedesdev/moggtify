package main

import (
	"sync/atomic"
	"time"

	"golang.org/x/sys/windows"
)

// The background helper starts at login (--background). It sleeps almost
// all the time and
//
//   - re-applies everything when a Spotify update replaced the modded client,
//   - looks for new Moggtify releases (shortly after login, then every 6 h)
//     and installs them when updates are set to automatic,
//   - finishes an update that needed a full apply once Spotify is closed,
//   - answers Moggtify inside Spotify through the local bridge.

const (
	watcherMutex = `Local\MoggtifyWatcher`
	watcherStop  = `Local\MoggtifyWatcherStop`

	firstUpdateCheck = 45 * time.Second
	updateInterval   = 6 * time.Hour
)

func runBackgroundWatcher() {
	name, _ := windows.UTF16PtrFromString(watcherMutex)
	m, err := windows.CreateMutex(nil, false, name)
	if err != nil { // includes ERROR_ALREADY_EXISTS
		return
	}
	defer windows.CloseHandle(m)

	stopName, _ := windows.UTF16PtrFromString(watcherStop)
	stop, err := windows.CreateEvent(nil, 1, 0, stopName)
	if err != nil {
		return
	}
	defer windows.CloseHandle(stop)

	cleanupUpdates()
	cleanupOldExes()

	cfg := loadConfig()
	if ensureBridgeToken(&cfg) {
		_ = saveConfig(cfg)
	}
	// After a successful hand-over the new version runs its own helper.
	var handedOver atomic.Bool
	up := newUpdater(func() {
		handedOver.Store(true)
		_ = windows.SetEvent(stop)
	})
	if srv := startBridge(&bridge{token: cfg.BridgeToken, up: up, restart: restartWithApply}); srv != nil {
		defer srv.Close()
	}

	lastAttempt := time.Time{}
	nextUpdateCheck := time.Now().Add(firstUpdateCheck)
	check := func() bool {
		cfg := loadConfig()
		if !cfg.AutoReapply || !cfg.Patched {
			return false // turned off or restored – nothing to watch
		}
		status := patchStatus()
		if (status == "clean" || status == "outdated") && time.Since(lastAttempt) > 10*time.Minute {
			lastAttempt = time.Now()
			// Let a running updater finish writing files first.
			time.Sleep(5 * time.Second)
			wasRunning := len(spotifyPIDs()) > 0
			err := withEngineLock(time.Second, func() error {
				// Re-check under the lock: the loader may have just fixed it.
				if st := patchStatus(); st != "clean" && st != "outdated" {
					return nil
				}
				return setupAll(&cfg, nil, false)
			})
			if err == nil {
				cfg.PendingApply = false
				_ = saveConfig(cfg)
			} else if wasRunning && len(spotifyPIDs()) == 0 {
				_ = startSpotify() // never leave the user without music
			}
		} else if cfg.PendingApply && status == "patched" && len(spotifyPIDs()) == 0 {
			// An update went live while Spotify was open and needs one full
			// apply; Spotify is closed now, so nobody notices.
			_ = withEngineLock(time.Second, func() error {
				c := loadConfig()
				if !c.PendingApply || len(spotifyPIDs()) > 0 {
					return nil
				}
				if err := syncAndPatch(c, false); err != nil {
					return err
				}
				c.PendingApply = false
				return saveConfig(c)
			})
		}
		if cfg.UpdateMode != UpdateOff && time.Now().After(nextUpdateCheck) {
			nextUpdateCheck = time.Now().Add(updateInterval)
			go up.check(true)
		}
		return true
	}

	if !check() {
		return
	}
	for {
		ev, _ := windows.WaitForSingleObject(stop, 30000)
		if ev == windows.WAIT_OBJECT_0 {
			if handedOver.Load() {
				// Give the bridge a moment to tell Spotify what's happening.
				time.Sleep(time.Second)
			}
			return
		}
		if !check() {
			return
		}
	}
}

// restartWithApply is the bridge's "Restart Spotify": a full apply, then
// Spotify starts again.
func restartWithApply() error {
	return withEngineLock(2*time.Minute, func() error {
		cfg := loadConfig()
		if err := syncAndPatch(cfg, true); err != nil {
			_ = startSpotify()
			return err
		}
		cfg.PendingApply = false
		return saveConfig(cfg)
	})
}

var watcherStopRequested atomic.Bool

func stopBackgroundWatcher() {
	name, _ := windows.UTF16PtrFromString(watcherStop)
	h, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, name)
	if err != nil {
		return
	}
	watcherStopRequested.Store(true)
	_ = windows.SetEvent(h)
	windows.CloseHandle(h)
}

func startBackgroundWatcher() {
	if !exists(installedExe()) {
		return
	}
	// A helper we just asked to stop still holds the mutex (and the signalled
	// stop event) for a moment; a new one started now would quit at once.
	if watcherStopRequested.Load() {
		waitForWatcherExit(10 * time.Second)
	}
	launchDetached(installedExe(), "--background")
}
