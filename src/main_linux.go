//go:build linux

package main

// runGUI opens the loader in the browser: Linux has no WebView2 (webui.go).
func runGUI(mode string) { runWebGUI(mode) }
