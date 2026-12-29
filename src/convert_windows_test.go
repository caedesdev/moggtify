//go:build windows

package main

import (
	"bytes"
	"context"
	_ "embed"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Two seconds from Edge's encoder: H.264 and AAC, 160 x 96.
//
//go:embed testdata/clip.mp4
var clipMP4 []byte

// The helper starts itself for a file (--convert). In a test that's the test.
func TestMain(m *testing.M) {
	if len(os.Args) == 5 && os.Args[1] == "--convert" {
		runtime.LockOSThread()
		os.Exit(runConvert(os.Args[2], os.Args[3], os.Args[4]))
	}
	os.Exit(m.Run())
}

// The real thing: an MP4 goes to the helper, a WebM comes back.
func TestConvertForReal(t *testing.T) {
	if !canConvert() {
		t.Skip("no WebView2 here")
	}
	srv := convertEnv(t, startConverter)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute) // the first start can be slow
	defer cancel()
	res, err := askConvert(ctx, srv, "?most=41943040", "secret", clipMP4)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	lines, file := readConvert(t, res.Body)
	last := lines[len(lines)-1]
	if strings.HasPrefix(last.Error, "this PC can't read") {
		t.Skip(last.Error)
	}
	if !last.Done || last.Type != "video/webm" || last.Note != "" || int64(len(file)) != last.Size {
		t.Fatalf("not converted: %+v, %d bytes", last, len(file))
	}
	if !bytes.HasPrefix(file, []byte{0x1a, 0x45, 0xdf, 0xa3}) || !bytes.Contains(file, []byte("A_OPUS")) || !(bytes.Contains(file, []byte("V_VP8")) || bytes.Contains(file, []byte("V_AV1"))) {
		t.Errorf("not a WebM file Spotify can play: % x …", file[:min(64, len(file))])
	}
	waitFor(t, "WebView2 to let go of its folder", func() bool { return jobFolders() == 0 })

	// Something else says what's wrong with it.
	res2, err := askConvert(ctx, srv, "?most=41943040", "secret", bytes.Repeat([]byte("no video at all "), 100))
	if err != nil {
		t.Fatal(err)
	}
	defer res2.Body.Close()
	if lines, _ := readConvert(t, res2.Body); lines[len(lines)-1].Error == "" {
		t.Errorf("unexpected answer %+v", lines)
	}
	waitFor(t, "the second folder", func() bool { return jobFolders() == 0 })

	// Stopped halfway: WebView2 has to end with the process that opened it.
	short, stop := context.WithTimeout(context.Background(), 900*time.Millisecond)
	defer stop()
	if res3, err := askConvert(short, srv, "?most=41943040", "secret", clipMP4); err == nil {
		_, _ = io.Copy(io.Discard, res3.Body)
		res3.Body.Close()
	}
	waitFor(t, "the folder of the one that was stopped", func() bool { return jobFolders() == 0 })
}

// The new process must not get in the way of what the user is doing.
func TestConvertQuietly(t *testing.T) {
	cmd := exec.Command(filepath.Join("somewhere", "Moggtify.exe"))
	setBackground(cmd)
	if a := cmd.SysProcAttr; a == nil || !a.HideWindow || a.CreationFlags&0x08000000 == 0 || a.CreationFlags&0x4000 == 0 {
		t.Errorf("unexpected flags %+v", cmd.SysProcAttr)
	}
}
