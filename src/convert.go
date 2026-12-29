package main

// Files that Spotify can't play become ones that it can. Its browser has no
// H.264, HEVC or AAC, so nearly every MP4 and M4A stays silent in a lobby.
// Moggtify in Spotify hands such a file to the helper (POST /v1/convert). A
// second Moggtify (--convert) turns it into WebM or Ogg in a window that
// nobody sees (convert_windows.go, runtime/convert.js), and the answer brings
// it back: lines of JSON with the progress, then the new file. Nothing is kept.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	maxConvertIn  = 2 << 30          // what may be sent
	minConvertOut = 1 << 20          // what may come back at most: between this
	maxConvertOut = 200 << 20        // and this, as Spotify's side asks
	convertStalls = 90 * time.Second // without a sign of life it's given up
)

var (
	errNoConvert     = errors.New("this PC can't convert files")
	errConvertBig    = errors.New("the file is too big: 2 GB at most")
	errConvertStore  = errors.New("the file couldn't be stored. Is the disk full?")
	errConvertFailed = errors.New("the file couldn't be converted")
)

// convertLine is a line of the answer, and of what --convert prints.
type convertLine struct {
	Progress float64 `json:"progress,omitempty"`
	Done     bool    `json:"done,omitempty"`
	Type     string  `json:"type,omitempty"`
	Size     int64   `json:"size,omitempty"`
	Note     string  `json:"note,omitempty"` // what's missing: see runtime/convert.js
	How      string  `json:"how,omitempty"`
	Error    string  `json:"error,omitempty"`
}

// One file at a time: that's fastest, and the PC has other things to do.
var convertSlot = make(chan struct{}, 1)

// runConverter does the work; tests have their own.
var runConverter = startConverter

func convertDir() string { return filepath.Join(dataDir(), "convert") }

func (b *bridge) convert(w http.ResponseWriter, r *http.Request) {
	most, _ := strconv.ParseInt(r.URL.Query().Get("most"), 10, 64)
	if r.ContentLength <= 0 || most < minConvertOut || most > maxConvertOut {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	if !canConvert() {
		b.reply(w, errNoConvert)
		return
	}
	if r.ContentLength > maxConvertIn {
		b.reply(w, errConvertBig)
		return
	}
	select {
	case convertSlot <- struct{}{}:
		defer func() { <-convertSlot }()
	case <-r.Context().Done():
		return
	}

	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(10 * time.Minute)) // big files take longer than other questions
	_ = os.MkdirAll(convertDir(), 0o755)
	dir, err := os.MkdirTemp(convertDir(), "job-")
	if err != nil {
		b.reply(w, errConvertStore)
		return
	}
	defer removeSoon(dir)
	in, out := filepath.Join(dir, "in"), filepath.Join(dir, "out")
	if n, err := storeBody(in, r); err != nil || n != r.ContentLength {
		b.reply(w, errConvertStore)
		return
	}
	_ = rc.SetReadDeadline(time.Time{})

	// Spotify closed, or the lobby left: the page is gone, and so is the work.
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	w.Header().Set("Content-Type", "application/x-ndjson")
	say := func(l convertLine) {
		_ = rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
		if json.NewEncoder(w).Encode(l) != nil || rc.Flush() != nil {
			cancel()
		}
	}
	res, err := runConverter(ctx, in, out, most, func(p float64) { say(convertLine{Progress: p}) })
	if err != nil {
		say(convertLine{Error: err.Error()})
		return
	}
	f, err := os.Open(out)
	if err != nil {
		say(convertLine{Error: errConvertFailed.Error()})
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() == 0 || st.Size() > most {
		say(convertLine{Error: errConvertFailed.Error()})
		return
	}
	say(convertLine{Done: true, Type: res.Type, Size: st.Size(), Note: res.Note})
	_ = rc.SetWriteDeadline(time.Now().Add(2 * time.Minute))
	_, _ = io.CopyN(w, f, st.Size())
}

func storeBody(path string, r *http.Request) (int64, error) {
	f, err := os.Create(path)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(f, r.Body)
	if e := f.Close(); err == nil {
		err = e
	}
	return n, err
}

// startConverter runs a second Moggtify for one file and passes on its progress.
func startConverter(ctx context.Context, in, out string, most int64, progress func(float64)) (convertLine, error) {
	cmd := exec.CommandContext(ctx, currentExe(), "--convert", in, out, strconv.FormatInt(most, 10))
	setBackground(cmd)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return convertLine{}, errConvertFailed
	}
	if err := cmd.Start(); err != nil {
		return convertLine{}, errConvertFailed
	}
	stalls := time.AfterFunc(convertStalls, func() { _ = cmd.Process.Kill() })
	defer stalls.Stop()
	var last convertLine
	lines := bufio.NewScanner(pipe)
	for lines.Scan() {
		var l convertLine
		if json.Unmarshal(lines.Bytes(), &l) != nil {
			continue
		}
		stalls.Reset(convertStalls)
		if l.Done || l.Error != "" {
			last = l
		} else {
			progress(l.Progress)
		}
	}
	_ = cmd.Wait()
	switch {
	case last.Done:
		return last, nil
	case last.Error != "":
		return last, errors.New(last.Error)
	}
	return last, errConvertFailed
}

// removeSoon removes the folder of a job. The files go right away; WebView2
// holds on to its own a moment longer.
func removeSoon(dir string) {
	if !strings.HasPrefix(filepath.Clean(dir), filepath.Clean(convertDir())+string(filepath.Separator)) {
		return
	}
	if os.RemoveAll(dir) == nil {
		return
	}
	go func() {
		for i := 0; i < 60 && os.RemoveAll(dir) != nil; i++ {
			time.Sleep(500 * time.Millisecond)
		}
	}()
}

// cleanupConvert removes what a helper that was stopped left behind.
func cleanupConvert() { _ = os.RemoveAll(convertDir()) }
