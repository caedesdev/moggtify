package main

// Self-update. Moggtify checks its own GitHub releases, downloads the new
// Moggtify.exe, verifies it against the release's Moggtify.exe.sha256 and
// hands over to the new exe (--apply-update), which installs itself, puts
// the new runtime into Spotify and restarts the background helper.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// releaseAsset (platform_windows.go, platform_linux.go) is the release file
// this build updates itself from; its checksum file sits next to it.
var releaseChecksum = releaseAsset + ".sha256"

// Variables, not constants, so tests can point them at a local server.
var (
	releaseAPI      = "https://api.github.com/repos/" + strings.TrimPrefix(RepoURL, "https://github.com/") + "/releases/latest"
	releaseLatest   = RepoURL + "/releases/latest"
	releaseDownload = RepoURL + "/releases/download/%s/%s"
)

// Release is the newest published Moggtify release.
type Release struct {
	Version   string `json:"version"`
	Tag       string `json:"tag"`
	Notes     string `json:"notes"`
	URL       string `json:"url"`
	Published string `json:"published"`
	Size      int64  `json:"size"`
	exeURL    string
	sumURL    string
}

func (r *Release) Newer() bool { return r != nil && newerVersion(r.Version, AppVersion) }

var errNoRelease = errors.New("no published release yet")

var (
	apiClient      = &http.Client{Timeout: 20 * time.Second}
	downloadClient = &http.Client{Timeout: 10 * time.Minute}
)

func newRequest(url string) *http.Request {
	req, _ := http.NewRequest("GET", url, nil)
	req.Header.Set("User-Agent", "Moggtify/"+AppVersion)
	return req
}

// fetchLatestRelease asks the GitHub API first. When it is rate limited or
// unreachable it falls back to the redirect of the releases page, which
// carries the tag, and builds the download links from it.
func fetchLatestRelease() (*Release, error) {
	r, err := releaseFromAPI()
	if err == nil || errors.Is(err, errNoRelease) {
		return r, err
	}
	if r2, err2 := releaseFromRedirect(); err2 == nil {
		return r2, nil
	}
	return nil, err
}

func releaseFromAPI() (*Release, error) {
	req := newRequest(releaseAPI)
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := apiClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach GitHub (%v)", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, errNoRelease
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub answered %s", resp.Status)
	}
	var raw struct {
		Tag        string `json:"tag_name"`
		Body       string `json:"body"`
		HTML       string `json:"html_url"`
		Published  string `json:"published_at"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
		Assets     []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
			Size int64  `json:"size"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&raw); err != nil {
		return nil, fmt.Errorf("unexpected answer from GitHub (%v)", err)
	}
	m := semverRe.FindStringSubmatch(raw.Tag)
	if m == nil || raw.Draft || raw.Prerelease {
		return nil, errNoRelease
	}
	r := &Release{Version: m[1], Tag: raw.Tag, Notes: trimNotes(raw.Body), URL: raw.HTML, Published: raw.Published}
	for _, a := range raw.Assets {
		switch {
		case strings.EqualFold(a.Name, releaseAsset):
			r.exeURL, r.Size = a.URL, a.Size
		case strings.EqualFold(a.Name, releaseChecksum):
			r.sumURL = a.URL
		}
	}
	if r.exeURL == "" {
		return nil, fmt.Errorf("release %s has no %s yet", raw.Tag, releaseAsset)
	}
	return r, nil
}

func releaseFromRedirect() (*Release, error) {
	noFollow := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := noFollow.Do(newRequest(releaseLatest))
	if err != nil {
		return nil, fmt.Errorf("could not reach GitHub (%v)", err)
	}
	resp.Body.Close()
	loc := resp.Header.Get("Location")
	tag := path.Base(loc)
	m := semverRe.FindStringSubmatch(tag)
	if !strings.Contains(loc, "/releases/tag/") || m == nil {
		return nil, errNoRelease
	}
	return &Release{
		Version: m[1], Tag: tag, URL: loc,
		exeURL: fmt.Sprintf(releaseDownload, tag, releaseAsset),
		sumURL: fmt.Sprintf(releaseDownload, tag, releaseChecksum),
	}, nil
}

// trimNotes keeps release notes small: they are shown in a notification.
func trimNotes(s string) string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "\r\n", "\n"))
	if len(s) > 4000 {
		s = s[:4000]
		if i := strings.LastIndex(s, "\n"); i > 0 {
			s = s[:i]
		}
	}
	return s
}

func updateDir() string { return filepath.Join(dataDir(), "update") }

var sha256Re = regexp.MustCompile(`(?i)\b[0-9a-f]{64}\b`)

func fetchChecksum(url string) (string, error) {
	resp, err := apiClient.Do(newRequest(url))
	if err != nil {
		return "", fmt.Errorf("could not download the checksum (%v)", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("could not download the checksum (%s)", resp.Status)
	}
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	sum := sha256Re.FindString(string(b))
	if sum == "" {
		return "", errors.New("the release's checksum file is empty or damaged")
	}
	return strings.ToLower(sum), nil
}

// downloadRelease fetches the new exe into the update folder and only keeps
// it when its SHA-256 matches the one published with the release.
func downloadRelease(r *Release, progress func(float64)) (string, error) {
	if progress == nil {
		progress = func(float64) {}
	}
	if r == nil || r.exeURL == "" {
		return "", errors.New("no download for this release")
	}
	if r.sumURL == "" {
		return "", errors.New("this release has no checksum, so it can't be verified – download it by hand from GitHub")
	}
	want, err := fetchChecksum(r.sumURL)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		return "", err
	}
	dst := filepath.Join(updateDir(), updateFileName(r.Version))
	resp, err := downloadClient.Do(newRequest(r.exeURL))
	if err != nil {
		return "", fmt.Errorf("download failed – check your internet connection (%v)", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download failed (%s)", resp.Status)
	}
	total := resp.ContentLength
	if total <= 0 {
		total = r.Size
	}
	tmp := dst + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	var done int64
	buf := make([]byte, 64<<10)
	var head []byte
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if len(head) < len(exeMagic) {
				head = append(head, buf[:min(n, len(exeMagic)-len(head))]...)
			}
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				os.Remove(tmp)
				return "", werr
			}
			h.Write(buf[:n])
			done += int64(n)
			if total > 0 {
				progress(float64(done) / float64(total))
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			os.Remove(tmp)
			return "", fmt.Errorf("download interrupted (%v)", rerr)
		}
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return "", err
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		os.Remove(tmp)
		return "", errors.New("the download doesn't match the release's checksum, so it was thrown away – try again")
	}
	if string(head) != exeMagic {
		os.Remove(tmp)
		return "", errors.New("the download isn't a Moggtify program for this system")
	}
	os.Remove(dst)
	if err := os.Rename(tmp, dst); err != nil {
		return "", err
	}
	_ = os.Chmod(dst, 0o755)
	progress(1)
	return dst, nil
}

// cleanupUpdates removes downloaded installers once they have done their job.
func cleanupUpdates() {
	files, _ := filepath.Glob(filepath.Join(updateDir(), "*"))
	self := filepath.Clean(currentExe())
	for _, f := range files {
		if !samePath(f, self) {
			_ = os.Remove(f)
		}
	}
}

// launchUpdate starts the downloaded exe, which takes over from here.
func launchUpdate(exe string, extra ...string) error {
	args := append([]string{"--apply-update", "--from", AppVersion}, extra...)
	cmd := exec.Command(exe, args...)
	cmd.Dir = filepath.Dir(exe)
	if err := startDetached(cmd); err != nil {
		return fmt.Errorf("could not start the new version (%v)", err)
	}
	return nil
}

func flagValue(name string) string {
	for i, a := range os.Args {
		if strings.EqualFold(a, name) && i+1 < len(os.Args) {
			return os.Args[i+1]
		}
	}
	return ""
}

// runApplyUpdate runs in the NEW exe, started by launchUpdate.
func runApplyUpdate() {
	stopBackgroundWatcher()
	waitForWatcherExit(15 * time.Second)

	rec := &UpdateRecord{From: flagValue("--from"), To: AppVersion, At: time.Now().UnixMilli()}
	err := withEngineLock(3*time.Minute, applyUpdate)
	cfg := loadConfig()
	if err != nil {
		rec.Error = err.Error()
	}
	cfg.LastUpdate = rec
	_ = saveConfig(cfg)
	if cfg.AutoReapply || cfg.Patched {
		startBackgroundWatcher()
	}
	if hasFlag("--open") && exists(installedExe()) {
		launchDetached(installedExe())
	}
}

// applyUpdate installs the running (new) exe and brings its runtime into
// Spotify without interrupting the music: when Spotify is open, the new
// moggtify.js replaces the old one in place and is live after a reload.
func applyUpdate() error {
	cfg := loadConfig()
	ensureBridgeToken(&cfg)
	if err := installApp(InstallOptions{Desktop: exists(desktopShortcut()), AutoReapply: cfg.AutoReapply}); err != nil {
		return err
	}
	if !cfg.Patched {
		return saveConfig(cfg)
	}
	return applyRuntime(cfg)
}

// applyRuntime is the part of applyUpdate that Spotify notices.
func applyRuntime(cfg Config) error {
	if err := writeRuntimeFiles(cfg); err != nil {
		return err
	}
	// Even with Spotify closed: when the full apply fails, Spotify opens with
	// the new version all the same.
	hot := hotSwapRuntime() && hotSwapPageApp()
	if len(spotifyPIDs()) == 0 {
		err := syncAndPatch(cfg, false)
		cfg.PendingApply = err != nil
		_ = saveConfig(cfg)
		return err
	}
	cfg.PendingApply = !hot || !engineInSync(cfg)
	return saveConfig(cfg)
}

// syncAndPatch writes the engine config and re-applies the mod.
func syncAndPatch(cfg Config, launch bool) error {
	if err := writeEngineConfig(cfg); err != nil {
		return err
	}
	return patch(nil, launch)
}

// hotSwapRuntime copies the fresh moggtify.js into the patched client.
func hotSwapRuntime() bool {
	if patchStatus() != "patched" {
		return false
	}
	src := filepath.Join(spiceUserData(), "Extensions", extrasFile)
	dst := filepath.Join(xpuiDir(), "extensions", extrasFile)
	if !exists(filepath.Dir(dst)) {
		return false
	}
	return copyFile(src, dst) == nil
}

// hotSwapPageApp updates the Moggtify page app inside the patched client.
// Spicetify wraps runtime/app/index.js into xpui/spicetify-routes-moggtify.js;
// we swap just our part of that file, so no full apply is needed. It reports
// false when the file isn't there or doesn't look like we expect.
func hotSwapPageApp() bool {
	dst := filepath.Join(xpuiDir(), "spicetify-routes-"+pageApp+".js")
	old, err := os.ReadFile(dst)
	if err != nil {
		return false
	}
	src, err := assets.ReadFile("runtime/app/index.js")
	if err != nil {
		return false
	}
	out, ok := swapPageAppSource(old, src)
	if !ok {
		return false
	}
	if bytes.Equal(out, old) {
		return true
	}
	return writeFileAtomic(dst, out) == nil
}

// swapPageAppSource replaces the shim between its first comment line and
// Spicetify's closing "}}]);" with src.
func swapPageAppSource(chunk, src []byte) ([]byte, bool) {
	const marker = "// Moggtify page"
	i := bytes.Index(chunk, []byte(marker))
	j := bytes.LastIndex(chunk, []byte("}}]);"))
	if i < 0 || j < i {
		return nil, false
	}
	out := make([]byte, 0, len(chunk)+len(src))
	out = append(out, chunk[:i]...)
	out = append(out, bytes.TrimRight(src, "\r\n")...)
	out = append(out, '\n')
	out = append(out, chunk[j:]...)
	return out, true
}

// engineInSync reports whether Spicetify already lists every extension and
// app this version wants, i.e. no full apply is needed.
func engineInSync(cfg Config) bool {
	ini := readSpiceConfig()
	args := configArgs(cfg,
		splitList(ini["AdditionalOptions"]["extensions"]),
		splitList(ini["AdditionalOptions"]["custom_apps"]),
		ini["Setting"]["current_theme"])
	for _, a := range args {
		if a == "extensions" || a == "custom_apps" {
			return false
		}
	}
	return true
}

/* ---------------------------------------------------------------------- */
/* The updater the background helper runs                                  */
/* ---------------------------------------------------------------------- */

// UpdateStatus is what Spotify (through the bridge) and the loader see.
type UpdateStatus struct {
	State        string        `json:"state"` // idle | checking | uptodate | available | downloading | installing | error
	Current      string        `json:"current"`
	Latest       *Release      `json:"latest,omitempty"`
	Progress     float64       `json:"progress"`
	Error        string        `json:"error,omitempty"`
	Checked      int64         `json:"checked"`
	Mode         string        `json:"mode"`
	PendingApply bool          `json:"pendingApply"`
	LastUpdate   *UpdateRecord `json:"lastUpdate,omitempty"`
	Restart      string        `json:"restart,omitempty"`      // the last "Restart Spotify": running | error
	RestartError string        `json:"restartError,omitempty"` // … and why it failed
}

type updater struct {
	mu       sync.Mutex
	st       UpdateStatus
	busy     bool
	handover func() // called after the new version was started
}

func newUpdater(handover func()) *updater {
	return &updater{st: UpdateStatus{State: "idle", Current: AppVersion}, handover: handover}
}

func (u *updater) status() UpdateStatus {
	u.mu.Lock()
	st := u.st
	u.mu.Unlock()
	cfg := loadConfig()
	st.Mode, st.PendingApply, st.LastUpdate = cfg.UpdateMode, cfg.PendingApply, cfg.LastUpdate
	return st
}

func (u *updater) set(fn func(*UpdateStatus)) {
	u.mu.Lock()
	fn(&u.st)
	u.mu.Unlock()
}

// claim makes sure only one check or install runs at a time.
func (u *updater) claim(state string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.busy {
		return false
	}
	u.busy = true
	u.st.State, u.st.Error = state, ""
	return true
}

func (u *updater) release() { u.mu.Lock(); u.busy = false; u.mu.Unlock() }

// startRestart notes that Spotify is about to restart. It returns false when
// a restart is on its way already, so a second click doesn't cause another.
func (u *updater) startRestart() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.st.Restart == "running" {
		return false
	}
	u.st.Restart, u.st.RestartError = "running", ""
	return true
}

// endRestart keeps what came of it for the page that asked.
func (u *updater) endRestart(err error) {
	u.set(func(s *UpdateStatus) {
		s.Restart, s.RestartError = "", ""
		if err != nil {
			s.Restart, s.RestartError = "error", err.Error()
		}
	})
}

// check looks for a new release. With auto set (the timer) it installs it
// right away when the user chose automatic updates.
func (u *updater) check(auto bool) {
	if !u.claim("checking") {
		return
	}
	r, err := fetchLatestRelease()
	u.set(func(s *UpdateStatus) {
		s.Checked = time.Now().UnixMilli()
		switch {
		case errors.Is(err, errNoRelease):
			s.State, s.Latest = "uptodate", nil
		case err != nil:
			s.Error = err.Error()
			if s.Latest != nil && s.Latest.Newer() {
				s.State = "available"
			} else {
				s.State = "error"
			}
		case r.Newer():
			s.State, s.Latest = "available", r
		default:
			s.State, s.Latest = "uptodate", r
		}
	})
	u.release()
	if err == nil && r.Newer() && auto && loadConfig().UpdateMode == UpdateAuto && !failedBefore(r.Version) {
		u.install()
	}
}

// failedBefore keeps a broken release from being retried in a loop: an
// automatic attempt that failed is only repeated after a day.
func failedBefore(version string) bool {
	lu := loadConfig().LastUpdate
	return lu != nil && lu.Error != "" && lu.To == version && time.Since(time.UnixMilli(lu.At)) < 24*time.Hour
}

// install downloads the latest release and hands over to it.
func (u *updater) install() {
	u.mu.Lock()
	r := u.st.Latest
	u.mu.Unlock()
	if r == nil || !r.Newer() {
		u.check(false)
		u.mu.Lock()
		r = u.st.Latest
		u.mu.Unlock()
		if r == nil || !r.Newer() {
			return
		}
	}
	if !u.claim("downloading") {
		return
	}
	defer u.release()
	u.set(func(s *UpdateStatus) { s.Progress = 0 })
	exe, err := downloadRelease(r, func(p float64) { u.set(func(s *UpdateStatus) { s.Progress = p }) })
	if err == nil {
		u.set(func(s *UpdateStatus) { s.State = "installing" })
		err = launchUpdate(exe)
	}
	if err != nil {
		u.set(func(s *UpdateStatus) { s.State, s.Error = "error", err.Error() })
		return
	}
	if u.handover != nil {
		u.handover()
	}
}
