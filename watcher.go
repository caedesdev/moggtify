package main

import (
	"sync/atomic"
	"time"
)

// The background helper starts at login (--background). It sleeps almost
// all the time and
//
//   - re-applies everything when a Spotify update replaced the modded client,
//   - looks for new Moggtify releases (shortly after login, then every 6 h)
//     and installs them when updates are set to automatic,
//   - finishes an update that needed a full apply once Spotify is closed,
//   - answers Moggtify inside Spotify through the local bridge.
//
// claimWatcher (watcher_windows.go, watcher_linux.go) makes sure only one
// helper runs and lets the loader stop it.

const (
	firstUpdateCheck = 45 * time.Second
	updateInterval   = 6 * time.Hour
)

func runBackgroundWatcher() {
	h, ok := claimWatcher()
	if !ok {
		return // another helper is running
	}
	defer h.release()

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
		h.stopSelf()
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
			} else {
				onReapplyFailed(err)
				if wasRunning && len(spotifyPIDs()) == 0 {
					_ = startSpotify() // never leave the user without music
				}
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
		if h.wait(30 * time.Second) {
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

func startBackgroundWatcher() {
	if !exists(installedExe()) {
		return
	}
	// A helper we just asked to stop still holds its lock for a moment; a
	// new one started now would quit at once.
	if watcherStopRequested.Load() {
		waitForWatcherExit(10 * time.Second)
	}
	launchDetached(installedExe(), "--background")
}
