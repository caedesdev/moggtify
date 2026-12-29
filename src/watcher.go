package main

import (
	"sync/atomic"
	"time"
)

// The background helper starts at login (--background). It sleeps almost
// all the time and
//
//   - re-applies everything when a Spotify update replaced the modded client,
//     without cutting off the music (reapply.go),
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
	checkInterval    = 30 * time.Second
	glanceInterval   = 5 * time.Second // for a Spotify update, best noticed right when it opens
)

func runBackgroundWatcher() {
	h, ok := claimWatcher()
	if !ok {
		return // another helper is running
	}
	defer h.release()

	cleanupUpdates()
	cleanupOldExes()
	cleanupConvert()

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

	updated := newReapplier()
	var pendingFailed time.Time
	nextUpdateCheck := time.Now().Add(firstUpdateCheck)
	check := func() bool {
		cfg := loadConfig()
		if !cfg.AutoReapply || !cfg.Patched {
			return false // turned off or restored – nothing to watch
		}
		status := patchStatus()
		if status == "clean" || status == "outdated" {
			if err := updated.step(prepareReapply, reapply); err != nil {
				onReapplyFailed(err)
			}
		} else {
			updated.reset()
		}
		if cfg.PendingApply && status == "patched" && len(spotifyPIDs()) == 0 && time.Since(pendingFailed) > retryClosed {
			// An update went live while Spotify was open and needs one full
			// apply; Spotify is closed now, so nobody notices.
			err := withEngineLock(time.Second, func() error {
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
			if err != nil && err != errEngineBusy {
				pendingFailed = time.Now()
			}
		}
		if cfg.UpdateMode != UpdateOff && time.Now().After(nextUpdateCheck) {
			nextUpdateCheck = time.Now().Add(updateInterval)
			go up.check(true)
		}
		return true
	}

	var checked time.Time
	for {
		// Spotify's original interface file is back: that's an update.
		if time.Since(checked) >= checkInterval || exists(spaPath()) {
			checked = time.Now()
			if !check() {
				return
			}
		}
		if h.wait(glanceInterval) {
			if handedOver.Load() {
				// Give the bridge a moment to tell Spotify what's happening.
				time.Sleep(time.Second)
			}
			return
		}
	}
}

// prepareReapply gets everything ready for an updated Spotify, which keeps
// running meanwhile.
func prepareReapply() error {
	return withEngineLock(time.Second, func() error {
		cfg := loadConfig()
		owned := cfg.EngineOwned
		err := prepareSetup(&cfg, nil)
		if cfg.EngineOwned != owned {
			_ = saveConfig(cfg)
		}
		if err != nil {
			return err
		}
		return prepareSpotifyFiles()
	})
}

// reapply closes Spotify and mods it again.
func reapply() error {
	return withEngineLock(time.Second, func() error {
		// The loader may have just done it.
		if st := patchStatus(); st == "clean" || st == "outdated" {
			if err := patch(nil, false); err != nil {
				return err
			}
		}
		cfg := loadConfig()
		cfg.PendingApply = false
		return saveConfig(cfg)
	})
}

// restartWithApply is the bridge's "Restart Spotify": a full apply, then
// Spotify starts again.
func restartWithApply() error {
	return withEngineLock(2*time.Minute, func() error {
		cfg := loadConfig()
		if err := syncAndPatch(cfg, true); err != nil {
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
