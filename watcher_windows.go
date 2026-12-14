//go:build windows

package main

import (
	"time"

	"golang.org/x/sys/windows"
)

const (
	watcherMutex = `Local\MoggtifyWatcher`
	watcherStop  = `Local\MoggtifyWatcherStop`
)

// watcherHandle: a named mutex keeps it to one helper, a named event lets
// the loader stop it.
type watcherHandle struct{ mutex, stop windows.Handle }

func claimWatcher() (*watcherHandle, bool) {
	name, _ := windows.UTF16PtrFromString(watcherMutex)
	m, err := windows.CreateMutex(nil, false, name)
	if err != nil { // includes ERROR_ALREADY_EXISTS
		if m != 0 {
			windows.CloseHandle(m)
		}
		return nil, false
	}
	stopName, _ := windows.UTF16PtrFromString(watcherStop)
	stop, err := windows.CreateEvent(nil, 1, 0, stopName)
	if err != nil {
		windows.CloseHandle(m)
		return nil, false
	}
	return &watcherHandle{mutex: m, stop: stop}, true
}

func (h *watcherHandle) release() {
	windows.CloseHandle(h.stop)
	windows.CloseHandle(h.mutex)
}

// wait sleeps for d and reports whether the helper was asked to stop.
func (h *watcherHandle) wait(d time.Duration) bool {
	ev, _ := windows.WaitForSingleObject(h.stop, uint32(d/time.Millisecond))
	return ev == windows.WAIT_OBJECT_0
}

func (h *watcherHandle) stopSelf() { _ = windows.SetEvent(h.stop) }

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

// waitForWatcherExit waits until no background helper holds its mutex.
func waitForWatcherExit(timeout time.Duration) {
	name, _ := windows.UTF16PtrFromString(watcherMutex)
	deadline := time.Now().Add(timeout)
	for {
		h, err := windows.CreateMutex(nil, false, name)
		if h != 0 {
			windows.CloseHandle(h)
		}
		if err != windows.ERROR_ALREADY_EXISTS || time.Now().After(deadline) {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
}
