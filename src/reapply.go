package main

import (
	"errors"
	"time"
)

// A Spotify update replaces the modded client, so the background helper has
// to set it up again, and that closes Spotify. The reapplier picks the
// moment: right after Spotify opened (that's when it updates itself, and
// nobody is listening yet), later once nothing has played for a while, or
// while it's closed. Never in the middle of a song.

const (
	settleFor      = 5 * time.Second  // Spotify's new files may still be arriving
	openedFor      = time.Minute      // Spotify counts as just opened
	openedQuiet    = 5 * time.Second  // … and gets this long to start up
	quietFor       = time.Minute      // later: nothing has played for this long
	retryClosed    = 10 * time.Minute // it failed: the next try, as long as that closes nothing
	retryRunning   = 6 * time.Hour    // … and before Spotify closes for it once more
	installerLimit = 10 * time.Minute // an installer that takes longer doesn't count any more
)

type reapplier struct {
	now  func() time.Time
	look func() spotifyNow

	files  time.Time // the update this is about
	seen   time.Time // noticed at
	played time.Time // something was playing, last seen at
	quiet  time.Time // Spotify is open and silent since; zero: it isn't
	ready  bool      // engine, Marketplace and settings are up to date
	failed time.Time // the last try, if it failed
	closes bool      // … at a step that closes Spotify
}

func newReapplier() *reapplier { return &reapplier{now: time.Now, look: lookAtSpotify} }

func (r *reapplier) reset() { *r = reapplier{now: r.now, look: r.look} }

// step gets called every few seconds while an updated Spotify waits for its
// mod. prepare does everything that leaves Spotify alone (downloads,
// settings), once; patch closes Spotify.
func (r *reapplier) step(prepare, patch func() error) error {
	if !r.goodMoment() {
		return nil
	}
	if !r.ready {
		if err := prepare(); err != nil {
			return r.fail(err, false)
		}
		r.ready = true
		// That took a while: the music may be on by now.
		if !r.goodMoment() {
			return nil
		}
	}
	if err := patch(); err != nil {
		return r.fail(err, true)
	}
	r.reset()
	return nil
}

func (r *reapplier) fail(err error, closes bool) error {
	if errors.Is(err, errEngineBusy) {
		return nil // the loader is at work, just ask again
	}
	r.failed, r.closes, r.ready = r.now(), r.closes || closes, false
	return err
}

// goodMoment reports whether the next part of step may run now.
func (r *reapplier) goodMoment() bool {
	now, s := r.now(), r.look()
	if r.seen.IsZero() || !s.Files.Equal(r.files) {
		r.reset() // another update
		r.seen, r.files = now, s.Files
	}
	switch {
	case !s.Running || !s.Sure:
		r.quiet = time.Time{}
	case s.Playing:
		r.quiet, r.played = time.Time{}, now
	case r.quiet.IsZero():
		r.quiet = now
	}

	retry := retryClosed
	if s.Running && r.closes {
		retry = retryRunning
	}
	switch {
	case now.Sub(r.seen) < settleFor, s.Installing && now.Sub(r.seen) < installerLimit:
		return false
	case !r.failed.IsZero() && now.Sub(r.failed) < retry:
		return false
	case !r.ready:
		return true // nothing closes for that
	case !s.Running:
		// Spicetify goes by the version Spotify notes down when it starts.
		return s.Launched
	case r.quiet.IsZero():
		return false
	case now.Sub(s.Since) < openedFor && !r.played.After(s.Since):
		return s.Launched && now.Sub(s.Since) >= openedQuiet
	default:
		return now.Sub(r.quiet) >= quietFor
	}
}
