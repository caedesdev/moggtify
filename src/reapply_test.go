package main

import (
	"errors"
	"testing"
	"time"
)

// helperRun plays the background helper on a made-up clock. Zero is when the
// files of a Spotify update arrive.
type helperRun struct {
	r         *reapplier
	at        time.Duration
	spotify   func(at time.Duration) spotifyNow
	downloads time.Duration // how long getting ready takes
	broken    error         // what setting up ends with

	prepared, tried []time.Duration
	done            bool
}

var updateDay = time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)

func newRun(spotify func(at time.Duration) spotifyNow) *helperRun {
	h := &helperRun{spotify: spotify, downloads: 3 * time.Second}
	h.r = &reapplier{
		now: func() time.Time { return updateDay.Add(h.at) },
		look: func() spotifyNow {
			s := h.spotify(h.at)
			if s.Files.IsZero() {
				s.Files = updateDay
			}
			return s
		},
	}
	return h
}

func (h *helperRun) until(end time.Duration) *helperRun {
	for ; h.at <= end && !h.done; h.at += glanceInterval {
		_ = h.r.step(func() error {
			h.prepared = append(h.prepared, h.at)
			h.at += h.downloads
			return nil
		}, func() error {
			h.tried = append(h.tried, h.at)
			h.done = h.broken == nil
			return h.broken
		})
	}
	return h
}

// open is a Spotify that opened at a point in time and plays when playing says so.
func open(since time.Duration, playing func(at time.Duration) bool) func(time.Duration) spotifyNow {
	return func(at time.Duration) spotifyNow {
		if at < since {
			return spotifyNow{}
		}
		return spotifyNow{Running: true, Since: updateDay.Add(since), Launched: true, Sure: true, Playing: playing(at)}
	}
}

func silent(time.Duration) bool { return false }

func TestReapplyRightAfterOpening(t *testing.T) {
	h := newRun(open(2*time.Second, silent)).until(time.Hour)
	if len(h.tried) != 1 || h.tried[0] > 20*time.Second {
		t.Fatalf("nobody is listening yet, so it should go on right away: %v", h.tried)
	}
}

func TestReapplyNeverDuringMusic(t *testing.T) {
	// Play is pressed 4 seconds after Spotify opened. Three hours of music,
	// with half a minute of silence every ten minutes, then it stays silent.
	const end = 3 * time.Hour
	music := func(at time.Duration) bool {
		return at >= 6*time.Second && at < end && (at < time.Minute || at%(10*time.Minute) >= 30*time.Second)
	}
	h := newRun(open(2*time.Second, music)).until(4 * time.Hour)
	if len(h.tried) != 1 {
		t.Fatalf("closed %d times: %v", len(h.tried), h.tried)
	}
	if at := h.tried[0]; at < end+quietFor || at > end+quietFor+10*time.Second {
		t.Fatalf("closed at %v, want about a minute after the music ended (%v)", at, end)
	}
	if len(h.prepared) != 1 {
		t.Fatalf("the downloads ran %d times", len(h.prepared))
	}
}

func TestReapplyMusicStartsDuringDownloads(t *testing.T) {
	h := newRun(open(0, func(at time.Duration) bool { return at >= 8*time.Second }))
	h.downloads = 10 * time.Second
	if h.until(time.Hour); len(h.prepared) != 1 || len(h.tried) != 0 {
		t.Fatalf("prepared %v, closed %v", h.prepared, h.tried)
	}
}

func TestReapplyPauseIsNotJustOpened(t *testing.T) {
	// Two songs tried in the first seconds, then a short look around: that's
	// somebody using Spotify, not a client that nobody touched yet.
	h := newRun(open(0, func(at time.Duration) bool { return at < 12*time.Second })).until(50 * time.Second)
	if len(h.tried) != 0 {
		t.Fatalf("closed at %v", h.tried)
	}
}

func TestReapplyClosedSpotify(t *testing.T) {
	h := newRun(func(time.Duration) spotifyNow { return spotifyNow{Launched: true} }).until(time.Hour)
	if len(h.tried) != 1 || h.tried[0] < settleFor || h.tried[0] > 15*time.Second {
		t.Fatalf("a closed Spotify bothers nobody: %v", h.tried)
	}
	// The new version hasn't been open yet: its first start brings the mod.
	first := open(30*time.Minute, silent)
	h = newRun(func(at time.Duration) spotifyNow {
		s := first(at)
		s.Launched = at >= 30*time.Minute+7*time.Second
		return s
	}).until(time.Hour)
	if len(h.tried) != 1 || h.tried[0] < 30*time.Minute+7*time.Second || h.tried[0] > 31*time.Minute {
		t.Fatalf("closed at %v", h.tried)
	}
}

func TestReapplyWaitsForTheInstaller(t *testing.T) {
	h := newRun(func(at time.Duration) spotifyNow {
		return spotifyNow{Launched: true, Installing: at < 40*time.Second}
	}).until(time.Hour)
	if len(h.prepared) != 1 || h.prepared[0] < 40*time.Second || len(h.tried) != 1 {
		t.Fatalf("prepared %v, set up %v", h.prepared, h.tried)
	}
	h = newRun(func(time.Duration) spotifyNow { return spotifyNow{Launched: true, Installing: true} }).until(time.Hour)
	if len(h.tried) != 1 {
		t.Fatal("an installer that hangs must not keep the mod away forever")
	}
}

func TestReapplyFailureIsNotRepeated(t *testing.T) {
	h := newRun(open(0, silent))
	h.broken = errors.New("Spicetify: no")
	if h.until(6 * time.Hour); len(h.tried) != 1 {
		t.Fatalf("Spotify closed %d times for nothing: %v", len(h.tried), h.tried)
	}
	if h.until(7 * time.Hour); len(h.tried) != 2 {
		t.Fatalf("it should have one more go after %v: %v", retryRunning, h.tried)
	}
	// Closed Spotify: nobody notices, so it may try more often.
	h = newRun(func(time.Duration) spotifyNow { return spotifyNow{Launched: true} })
	h.broken = errors.New("Spicetify: no")
	if h.until(time.Hour); len(h.tried) < 4 || len(h.tried) > 7 {
		t.Fatalf("tries: %v", h.tried)
	}
	// ... but once it's open, it stays open.
	n := len(h.tried)
	h.spotify = open(time.Hour, silent)
	if h.until(5 * time.Hour); len(h.tried) != n {
		t.Fatalf("tries: %v", h.tried)
	}
	// The next update is another chance.
	next := open(5*time.Hour, silent)
	h.spotify = func(at time.Duration) spotifyNow {
		s := next(at)
		s.Files = updateDay.Add(5 * time.Hour)
		return s
	}
	if h.until(5*time.Hour + time.Minute); len(h.tried) != n+1 {
		t.Fatalf("tries: %v", h.tried)
	}
}

func TestReapplyDownloadsFail(t *testing.T) {
	h := newRun(open(0, silent))
	tries := 0
	for ; h.at < time.Hour; h.at += glanceInterval {
		_ = h.r.step(func() error { tries++; return errors.New("no internet") }, func() error { t.Fatal("closed"); return nil })
	}
	if tries < 5 || tries > 7 {
		t.Fatalf("%d tries in an hour", tries)
	}
}

func TestReapplyLoaderAtWork(t *testing.T) {
	h := newRun(open(0, silent))
	h.broken = errEngineBusy
	h.until(20 * time.Second)
	h.broken = nil
	if h.until(40 * time.Second); !h.done {
		t.Fatal("a loader that's busy for a moment isn't a failure")
	}
}

func TestReapplyUnsure(t *testing.T) {
	// Linux without an answer from Spotify: only while it's closed.
	h := newRun(func(at time.Duration) spotifyNow {
		if at < 2*time.Hour {
			return spotifyNow{Running: true, Since: updateDay, Launched: true}
		}
		return spotifyNow{Launched: true}
	}).until(3 * time.Hour)
	if len(h.tried) != 1 || h.tried[0] < 2*time.Hour {
		t.Fatalf("closed at %v", h.tried)
	}
}
