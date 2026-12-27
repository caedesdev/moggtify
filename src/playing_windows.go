//go:build windows

package main

import (
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// spotifyPlaying reports whether music, a podcast or an ad is running. While a
// song plays, Spotify's window is titled "Artist - Song", also with the volume
// at 0; everything else shows in the sound that comes out of it.
func spotifyPlaying(pids []int) (playing, sure bool) {
	return playingInTitle(pids) || soundFrom(pids), true
}

/* ---- the window's title ---- */

var (
	procGetWindowTextW = user32.NewProc("GetWindowTextW")

	titleSearch struct { // EnumWindows' callback can't be freed, so there's just one
		sync.Mutex
		callback uintptr
		pids     []int
		found    bool
	}
)

func playingInTitle(pids []int) bool {
	s := &titleSearch
	s.Lock()
	defer s.Unlock()
	if s.callback == 0 {
		s.callback = windows.NewCallback(checkWindow)
	}
	s.pids, s.found = pids, false
	_ = windows.EnumWindows(s.callback, nil) // stopped early counts as an error
	return s.found
}

func checkWindow(hwnd windows.HWND, _ uintptr) uintptr {
	s := &titleSearch
	var pid uint32
	_, _ = windows.GetWindowThreadProcessId(hwnd, &pid)
	if !slices.Contains(s.pids, int(pid)) {
		return 1
	}
	// Spotify's own window, open or closed to the tray; not its helper windows.
	var class, title [256]uint16
	if n, _ := windows.GetClassName(hwnd, &class[0], int32(len(class))); n == 0 || !strings.HasPrefix(windows.UTF16ToString(class[:]), "Chrome_WidgetWin_") {
		return 1
	}
	procGetWindowTextW.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
	if s.found = songTitle(windows.UTF16ToString(title[:])); s.found {
		return 0
	}
	return 1
}

/* ---- the sound ---- */

var (
	procCoCreateInstance = windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")

	clsidDeviceEnumerator = windows.GUID{Data1: 0xBCDE0395, Data2: 0xE52F, Data3: 0x467C, Data4: [8]byte{0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}}
	iidDeviceEnumerator   = windows.GUID{Data1: 0xA95664D2, Data2: 0x9614, Data3: 0x4F35, Data4: [8]byte{0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}}
	iidSessionManager2    = windows.GUID{Data1: 0x77AA99A0, Data2: 0x1BD6, Data3: 0x484F, Data4: [8]byte{0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F}}
	iidSessionControl2    = windows.GUID{Data1: 0xBFB7FF88, Data2: 0x7239, Data3: 0x4FC9, Data4: [8]byte{0x8F, 0xA2, 0x07, 0xC9, 0x50, 0xBE, 0x9C, 0x6D}}
	iidMeterInformation   = windows.GUID{Data1: 0xC02216F6, Data2: 0x8C67, Data3: 0x4B5B, Data4: [8]byte{0x9D, 0x00, 0xD0, 0x08, 0xE7, 0x3E, 0x00, 0x64}}
)

// The methods used below, by their place in each interface.
const (
	comQueryInterface = 0
	comRelease        = 2

	enumeratorEndpoints = 3  // IMMDeviceEnumerator::EnumAudioEndpoints
	listCount           = 3  // GetCount of IMMDeviceCollection and IAudioSessionEnumerator
	listItem            = 4  // Item / GetSession of the same two
	deviceActivate      = 3  // IMMDevice::Activate
	managerSessions     = 5  // IAudioSessionManager2::GetSessionEnumerator
	sessionProcess      = 14 // IAudioSessionControl2::GetProcessId
	meterPeak           = 3  // IAudioMeterInformation::GetPeakValue
)

type comObject struct{ methods *[16]uintptr }

// call calls a method and reports whether it worked.
//
//go:uintptrescapes
func (o *comObject) call(method int, args ...uintptr) bool {
	hr, _, _ := syscall.SyscallN(o.methods[method], append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)...)
	return int32(hr) >= 0
}

func (o *comObject) release() { o.call(comRelease) }

// each hands every entry of a device or session list to fn, until fn
// returns true.
func (o *comObject) each(fn func(item *comObject) bool) bool {
	var n uint32
	if !o.call(listCount, uintptr(unsafe.Pointer(&n))) {
		return false
	}
	for i := uint32(0); i < n; i++ {
		var item *comObject
		if !o.call(listItem, uintptr(i), uintptr(unsafe.Pointer(&item))) || item == nil {
			continue
		}
		found := fn(item)
		item.release()
		if found {
			return true
		}
	}
	return false
}

// soundFrom reports whether one of these processes is making a sound right
// now, on any of the PC's outputs. It's what the volume mixer's meters show.
func soundFrom(pids []int) bool {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_MULTITHREADED); err == nil || err == syscall.Errno(windows.S_FALSE) {
		defer windows.CoUninitialize()
	}
	const inprocServer, clsctxAll, render, active = 1, 23, 0, 1
	var outputs, devices *comObject
	hr, _, _ := procCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidDeviceEnumerator)), 0, inprocServer,
		uintptr(unsafe.Pointer(&iidDeviceEnumerator)), uintptr(unsafe.Pointer(&outputs)))
	if int32(hr) < 0 || outputs == nil {
		return false
	}
	defer outputs.release()
	if !outputs.call(enumeratorEndpoints, render, active, uintptr(unsafe.Pointer(&devices))) || devices == nil {
		return false
	}
	defer devices.release()
	return devices.each(func(device *comObject) bool {
		var manager, sessions *comObject
		if !device.call(deviceActivate, uintptr(unsafe.Pointer(&iidSessionManager2)), clsctxAll, 0, uintptr(unsafe.Pointer(&manager))) || manager == nil {
			return false
		}
		defer manager.release()
		if !manager.call(managerSessions, uintptr(unsafe.Pointer(&sessions))) || sessions == nil {
			return false
		}
		defer sessions.release()
		return sessions.each(func(session *comObject) bool {
			var control, meter *comObject
			if !session.call(comQueryInterface, uintptr(unsafe.Pointer(&iidSessionControl2)), uintptr(unsafe.Pointer(&control))) || control == nil {
				return false
			}
			defer control.release()
			var pid uint32
			if !control.call(sessionProcess, uintptr(unsafe.Pointer(&pid))) || !slices.Contains(pids, int(pid)) {
				return false
			}
			if !session.call(comQueryInterface, uintptr(unsafe.Pointer(&iidMeterInformation)), uintptr(unsafe.Pointer(&meter))) || meter == nil {
				return false
			}
			defer meter.release()
			var peak float32
			return meter.call(meterPeak, uintptr(unsafe.Pointer(&peak))) && peak > 0
		})
	})
}
