//go:build windows

package main

import (
	"os"
	"testing"
)

// Goes through the PC's real windows and audio sessions, but this process
// has neither.
func TestNothingPlaysHere(t *testing.T) {
	for i := 0; i < 3; i++ {
		if playing, sure := spotifyPlaying([]int{os.Getpid()}); playing || !sure {
			t.Fatalf("playing %v, sure %v", playing, sure)
		}
	}
}
