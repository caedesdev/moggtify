package main

// Spotify's Local Files for Listen together. A page can't read files, so
// Moggtify inside Spotify asks the helper: how big is this song and what
// kind of file, and later, once the lobby needs it, the file itself.
//
// Every extension inside Spotify could ask, so the helper hands out little:
// audio files only, and only from the folders Local Files come from. Those
// are Downloads and Music, which Spotify looks through by itself, and the
// folders of the songs in Spotify's own list.

import (
	"encoding/binary"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxLocalFile = 100 << 20 // bigger than the lobby takes: Moggtify packs WAV and FLAC files first
	maxLocalRefs = 200       // songs in one question
)

// audioKinds are the files the helper hands out, by their ending.
var audioKinds = map[string]string{
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".flac": "audio/flac",
	".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg",
}

func audioKind(path string) string { return audioKinds[strings.ToLower(filepath.Ext(path))] }

// Said inside Spotify, after the song's name.
var (
	errLocalMissing = errors.New("the file isn't there any more")
	errLocalKind    = errors.New("this kind of file can't be played in a lobby")
	errLocalSize    = errors.New("it's bigger than 100 MB")
	errLocalFolder  = errors.New("it isn't in a folder of Spotify's Local Files")
)

// localRef names a song in Local Files: Spotify's link to it, and where the
// file is, if Spotify said so.
type localRef struct {
	URI  string `json:"uri"`
	Path string `json:"path"`
}

// localSong is a song in Spotify's own list.
type localSong struct {
	Title   string
	By      [2]string // artist and album, in either order
	Seconds int
	Path    string
}

// parseLocalURI takes a link apart: spotify:local:artist:album:title:seconds.
func parseLocalURI(uri string) (localSong, bool) {
	rest, ok := strings.CutPrefix(uri, "spotify:local:")
	p := strings.Split(rest, ":")
	if !ok || len(p) != 4 {
		return localSong{}, false
	}
	for i := range p {
		v, err := url.QueryUnescape(p[i])
		if err != nil {
			return localSong{}, false
		}
		p[i] = v
	}
	sec, err := strconv.Atoi(p[3])
	if err != nil {
		return localSong{}, false
	}
	return localSong{Title: p[2], By: [2]string{p[0], p[1]}, Seconds: sec}, true
}

func (s localSong) is(o localSong) bool {
	d := s.Seconds - o.Seconds
	return s.Title == o.Title && d >= -1 && d <= 1 && (s.By == o.By || s.By == [2]string{o.By[1], o.By[0]})
}

// parseLocalFiles reads Spotify's own list, local-files.bnk. Its format isn't
// documented. A song is three texts (its title, then artist and album), its
// length in seconds and, a few bytes on, its path. What doesn't look like
// that is skipped.
func parseLocalFiles(b []byte) []localSong {
	// A text or number is a tag byte and a varint, a text's bytes follow.
	number := func(i int) (n, next int, ok bool) {
		if i >= len(b) {
			return 0, 0, false
		}
		v, w := binary.Uvarint(b[i:])
		return int(v), i + w, w > 0 && v < 1<<31
	}
	text := func(i int) (s string, next int, ok bool) {
		n, from, ok := number(i)
		if !ok || n > 8192 || from+n > len(b) {
			return "", 0, false
		}
		s = string(b[from : from+n])
		return s, from + n, utf8.ValidString(s)
	}
	const textTag, numberTag = 0x09, 0x10
	song := func(i int) (s localSong, next int, ok bool) {
		var t [3]string
		for k := range t {
			if i >= len(b) || b[i] != textTag {
				return s, 0, false
			}
			if t[k], i, ok = text(i + 1); !ok {
				return s, 0, false
			}
		}
		if i >= len(b) || b[i] != numberTag {
			return s, 0, false
		}
		sec, i, ok := number(i + 1)
		if !ok {
			return s, 0, false
		}
		for j := i; j < i+64 && j < len(b); j++ {
			if p, next, ok := text(j); ok && filepath.IsAbs(p) && audioKind(p) != "" {
				return localSong{Title: t[0], By: [2]string{t[1], t[2]}, Seconds: sec, Path: filepath.Clean(p)}, next, true
			}
		}
		return s, 0, false
	}
	var out []localSong
	for i := 0; i < len(b); {
		if s, next, ok := song(i); ok {
			out = append(out, s)
			i = next
		} else {
			i++
		}
	}
	return out
}

type localList []localSong

// loadLocalList reads the lists of everyone who used Spotify here.
func loadLocalList() localList {
	files, _ := filepath.Glob(filepath.Join(spotifyDataDir(), "Users", "*", "local-files.bnk"))
	var l localList
	for _, f := range files {
		if b, err := os.ReadFile(f); err == nil {
			l = append(l, parseLocalFiles(b)...)
		}
	}
	return l
}

// mediaFolders are the folders Spotify looks through by itself. A variable
// so tests can point it at a temporary folder.
var mediaFolders = defaultMediaFolders

// allows reports whether Local Files come from this file's folder. It only
// looks at the path, so a made-up network path is never opened.
func (l localList) allows(p string) bool {
	if runtime.GOOS == "windows" && strings.Contains(p[len(filepath.VolumeName(p)):], ":") {
		return false // another stream of a file
	}
	for _, dir := range mediaFolders() {
		if rel, err := filepath.Rel(dir, p); err == nil && filepath.IsLocal(rel) {
			return true
		}
	}
	for _, s := range l {
		if samePath(filepath.Dir(s.Path), filepath.Dir(p)) {
			return true
		}
	}
	return false
}

// localPath makes a clean path out of what Spotify says: it may be a file:
// address or have the other kind of slashes.
func localPath(p string) string {
	if u, err := url.Parse(p); err == nil && strings.EqualFold(u.Scheme, "file") && u.Host == "" {
		p = u.Path
		if runtime.GOOS == "windows" {
			p = strings.TrimPrefix(p, "/")
		}
	}
	if p = filepath.FromSlash(p); !filepath.IsAbs(p) {
		return ""
	}
	return filepath.Clean(p)
}

// find gives the file behind a song: where Spotify said it is, else where
// Spotify's list says.
func (l localList) find(ref localRef) (string, os.FileInfo, error) {
	var paths []string
	if p := localPath(ref.Path); p != "" {
		paths = append(paths, p)
	}
	if want, ok := parseLocalURI(ref.URI); ok {
		for _, s := range l {
			if s.is(want) {
				paths = append(paths, s.Path)
			}
		}
	}
	err := errLocalMissing
	for _, p := range paths {
		if audioKind(p) == "" {
			err = errLocalKind
			continue
		}
		if !l.allows(p) {
			err = errLocalFolder
			continue
		}
		st, e := os.Stat(p)
		if e != nil || !st.Mode().IsRegular() {
			continue
		}
		if st.Size() > maxLocalFile {
			err = errLocalSize
			continue
		}
		return p, st, nil
	}
	return "", nil, err
}

type localInfo struct {
	Size  int64  `json:"size,omitempty"`
	Type  string `json:"type,omitempty"`
	Error string `json:"error,omitempty"`
}

// describe answers for every song in the question, in the same order.
func (l localList) describe(refs []localRef) []localInfo {
	out := make([]localInfo, len(refs))
	for i, r := range refs {
		if p, st, err := l.find(r); err != nil {
			out[i].Error = err.Error()
		} else {
			out[i] = localInfo{Size: st.Size(), Type: audioKind(p)}
		}
	}
	return out
}
