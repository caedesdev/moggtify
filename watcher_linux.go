//go:build linux

package main

import (
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// watcherHandle: the helper holds a lock on watcher.lock, which also names
// its process; the loader stops it with SIGTERM.
type watcherHandle struct {
	f    *os.File
	sig  chan os.Signal
	stop chan struct{}
	once sync.Once
}

func watcherLockPath() string { return filepath.Join(dataDir(), "watcher.lock") }

func claimWatcher() (*watcherHandle, bool) {
	_ = os.MkdirAll(dataDir(), 0o755)
	f, err := os.OpenFile(watcherLockPath(), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false
	}
	if unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		f.Close()
		return nil, false
	}
	_ = f.Truncate(0)
	_, _ = f.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0)
	h := &watcherHandle{f: f, sig: make(chan os.Signal, 1), stop: make(chan struct{})}
	signal.Notify(h.sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		if _, ok := <-h.sig; ok {
			h.stopSelf()
		}
	}()
	return h, true
}

func (h *watcherHandle) release() {
	signal.Stop(h.sig)
	close(h.sig)
	_ = unix.Flock(int(h.f.Fd()), unix.LOCK_UN)
	h.f.Close()
}

// wait sleeps for d and reports whether the helper was asked to stop.
func (h *watcherHandle) wait(d time.Duration) bool {
	// A stop that is already there wins; select alone picks at random when
	// the timer is due, too.
	select {
	case <-h.stop:
		return true
	default:
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-h.stop:
		return true
	case <-t.C:
		return false
	}
}

func (h *watcherHandle) stopSelf() { h.once.Do(func() { close(h.stop) }) }

// watcherRunning reports whether a helper holds the lock.
func watcherRunning() bool {
	f, err := os.OpenFile(watcherLockPath(), os.O_RDWR, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	if unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		return true
	}
	_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
	return false
}

func stopBackgroundWatcher() {
	if !watcherRunning() {
		return
	}
	b, _ := os.ReadFile(watcherLockPath())
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || pid <= 1 || pid == os.Getpid() {
		return
	}
	// Only ever signal our own helper.
	cmd, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if !strings.Contains(string(cmd), "--background") {
		return
	}
	watcherStopRequested.Store(true)
	_ = syscall.Kill(pid, syscall.SIGTERM)
}

// waitForWatcherExit waits until no background helper holds the lock.
func waitForWatcherExit(timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for watcherRunning() && time.Now().Before(deadline) {
		time.Sleep(200 * time.Millisecond)
	}
}
