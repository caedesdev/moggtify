//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

// The CLI (moggtify install, …) is a Linux thing: the Windows exe has no
// console.
const cliEnabled = false

// The release file this build updates itself from, and what it starts with.
var releaseAsset = AppName + ".exe"

const exeMagic = "MZ"

func updateFileName(version string) string { return AppName + "-" + version + ".exe" }

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }

func hideConsole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}

// startDetached starts a program that outlives this one.
func startDetached(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008 | 0x00000200} // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// userFolder is one of the user's own folders, wherever they moved it.
func userFolder(id *windows.KNOWNFOLDERID, name string) string {
	if p, err := windows.KnownFolderPath(id, 0); err == nil && p != "" {
		return p
	}
	return filepath.Join(os.Getenv("USERPROFILE"), name)
}

func defaultExportDir() string { return userFolder(windows.FOLDERID_Downloads, "Downloads") }

func defaultMediaFolders() []string {
	return []string{defaultExportDir(), userFolder(windows.FOLDERID_Music, "Music")}
}

// revealFile opens Explorer with the file selected.
func revealFile(path string) {
	if noProcessControl {
		return
	}
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + path + `"`}
	_ = cmd.Start()
}

// openAppWindow shows the browser version of the loader (MOGG_UI=browser).
func openAppWindow(url string) error { openPath(url); return nil }

// claimUI: on Windows, runGUI's mutex already keeps it to one window.
func claimUI(url string) (release func(), other string, ok bool) { return func() {}, "", true }

// onReapplyFailed: on Windows the Hub inside Spotify shows what happened.
func onReapplyFailed(error) {}
