//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const spotifyDownloadPage = "https://www.spotify.com/download/windows/"

func spotifyDir() string {
	if v := os.Getenv("MOGG_SPOTIFY_DIR"); v != "" { // tests / portable installs
		return v
	}
	return filepath.Join(roamingAppData(), "Spotify")
}
func spotifyExe() string { return filepath.Join(spotifyDir(), "Spotify.exe") }

// spotifyDataDir holds what Spotify remembers: prefs and Users/.
func spotifyDataDir() string { return spotifyDir() }

func spotifyVersion() string { return fileVersion(spotifyExe()) }

// lockedSpotify: Microsoft Store builds live in a sealed WindowsApps folder.
func lockedSpotify() bool {
	return exists(filepath.Join(localAppData(), "Microsoft", "WindowsApps", "Spotify.exe"))
}

// Spotify's folder belongs to the user on Windows.
func spotifyWritable() bool { return true }

/* ---- processes ---- */

func spotifyPIDs() []int {
	if noProcessControl {
		return nil
	}
	return processes(func(name string) bool { return strings.EqualFold(name, "Spotify.exe") })
}

// processes lists every process whose program name matches.
func processes(match func(name string) bool) []int {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	var pids []int
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		if match(windows.UTF16ToString(pe.ExeFile[:])) {
			pids = append(pids, int(pe.ProcessID))
		}
	}
	return pids
}

// spotifySince is when Spotify was opened: the start of its oldest process.
func spotifySince(pids []int) time.Time {
	since := time.Now()
	for _, pid := range pids {
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
		if err != nil {
			continue
		}
		var start, exit, kernel, user windows.Filetime
		if windows.GetProcessTimes(h, &start, &exit, &kernel, &user) == nil {
			if t := time.Unix(0, start.Nanoseconds()); t.Before(since) {
				since = t
			}
		}
		windows.CloseHandle(h)
	}
	return since
}

// spotifyInstalling reports whether an installer of Spotify's is running: its
// own updater (spotify_installer-1.2.3….exe) or one from the website.
func spotifyInstalling() bool {
	return len(processes(func(name string) bool {
		name = strings.ToLower(name)
		return strings.HasPrefix(name, "spotify_installer") || strings.HasPrefix(name, "spotifysetup") || strings.HasPrefix(name, "spotifyfullsetup")
	})) > 0
}

// spotifyLaunched reports whether the installed version has been open before.
func spotifyLaunched(time.Time) bool {
	v := spotifyVersion()
	return v == "" || strings.HasPrefix(launchedVersion()+".", v+".")
}

// closeSpotify terminates every Spotify process and waits until they're gone.
func closeSpotify() (wasRunning bool) {
	pids := spotifyPIDs()
	if len(pids) == 0 {
		return false
	}
	for attempt := 0; attempt < 3; attempt++ {
		for _, pid := range spotifyPIDs() {
			h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, uint32(pid))
			if err != nil {
				continue
			}
			_ = windows.TerminateProcess(h, 0)
			windows.WaitForSingleObject(h, 3000)
			windows.CloseHandle(h)
		}
		if len(spotifyPIDs()) == 0 {
			break
		}
		time.Sleep(400 * time.Millisecond)
	}
	time.Sleep(350 * time.Millisecond)
	return true
}

func startSpotify() error {
	if noProcessControl {
		return nil
	}
	if !exists(spotifyExe()) {
		return fmt.Errorf("Spotify.exe not found")
	}
	cmd := exec.Command(spotifyExe())
	cmd.Dir = spotifyDir()
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008 | 0x00000200} // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

/* ---- version info ---- */

func fileVersion(path string) string {
	size, err := windows.GetFileVersionInfoSize(path, nil)
	if err != nil || size == 0 {
		return ""
	}
	buf := make([]byte, size)
	if err := windows.GetFileVersionInfo(path, 0, size, unsafe.Pointer(&buf[0])); err != nil {
		return ""
	}
	var fixed *windows.VS_FIXEDFILEINFO
	var l uint32
	if err := windows.VerQueryValue(unsafe.Pointer(&buf[0]), `\`, unsafe.Pointer(&fixed), &l); err != nil || fixed == nil {
		return ""
	}
	return fmt.Sprintf("%d.%d.%d.%d",
		fixed.FileVersionMS>>16, fixed.FileVersionMS&0xffff,
		fixed.FileVersionLS>>16, fixed.FileVersionLS&0xffff)
}
