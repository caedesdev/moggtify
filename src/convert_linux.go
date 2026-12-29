package main

import "os/exec"

// There's no WebView2 on Linux: files that Spotify can't play stay what they are.
var canConvert = func() bool { return false }

func setBackground(*exec.Cmd) {}

func runConvert(in, out, limit string) int { return 1 }
