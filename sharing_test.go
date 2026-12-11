package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestApplyConfigItems(t *testing.T) {
	fakeEnv(t)
	cfg := defaultConfig()
	exts := []string{"keyboardShortcut.js", "fullAppDisplay.js", "../../evil.js"}
	apps := []string{"reddit"}
	if !applyConfigItems(&cfg, &exts, &apps) {
		t.Fatal("expected a change")
	}
	if !cfg.Extensions["keyboardShortcut.js"] || !cfg.Extensions["fullAppDisplay.js"] || cfg.Extensions["trashbin.js"] {
		t.Errorf("extensions not switched: %v", cfg.Extensions)
	}
	if _, ok := cfg.Extensions["../../evil.js"]; ok {
		t.Error("unknown extension must be ignored")
	}
	if !cfg.Apps["marketplace"] {
		t.Error("the Marketplace is required and must stay on")
	}
	if !cfg.Apps["reddit"] || cfg.Apps["lyrics-plus"] {
		t.Errorf("apps not switched: %v", cfg.Apps)
	}
	if applyConfigItems(&cfg, &exts, &apps) {
		t.Error("applying the same lists again must report no change")
	}
	before := cfg.Extensions["keyboardShortcut.js"]
	if applyConfigItems(&cfg, nil, &apps) || cfg.Extensions["keyboardShortcut.js"] != before {
		t.Error("a missing list must leave that group alone")
	}
}

func TestExportConfigFile(t *testing.T) {
	dir := t.TempDir()
	old := configExportDir
	configExportDir = func() string { return dir }
	t.Cleanup(func() { configExportDir = old })

	raw := []byte(`{"moggtify":"config","v":1,"name":"x"}`)
	p1, err := exportConfigFile(`Leo's <setup>/..\..`, raw)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(p1) != dir || !strings.HasPrefix(filepath.Base(p1), "Moggtify config - Leos setup") {
		t.Errorf("unexpected path %q", p1)
	}
	b, _ := os.ReadFile(p1)
	if !strings.Contains(string(b), "\n  \"moggtify\": \"config\"") {
		t.Errorf("file not formatted: %s", b)
	}
	p2, err := exportConfigFile(`Leo's <setup>/..\..`, raw)
	if err != nil || p2 == p1 || !strings.HasSuffix(p2, "(2).json") {
		t.Errorf("second save must not overwrite the first: %q, %v", p2, err)
	}
	for _, bad := range []string{``, `[]`, `{"moggtify":"profile"}`, `not json`} {
		if _, err := exportConfigFile("x", []byte(bad)); err == nil {
			t.Errorf("%q must be rejected", bad)
		}
	}
}

func TestBridgeConfigEndpoint(t *testing.T) {
	fakeEnv(t)
	_ = saveConfig(defaultConfig())
	b := &bridge{token: "secret", up: newUpdater(nil)}
	post := func(body string) map[string]any {
		req := httptest.NewRequest("POST", "http://127.0.0.1:47861/v1/config", strings.NewReader(body))
		req.Host = "127.0.0.1:47861"
		req.Header.Set(bridgeHeader, "secret")
		rec := httptest.NewRecorder()
		b.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
		}
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}
	if out := post(`{"extensions":["keyboardShortcut.js"]}`); out["changed"] != true || out["ok"] != true {
		t.Errorf("unexpected answer %v", out)
	}
	cfg := loadConfig()
	if !cfg.Extensions["keyboardShortcut.js"] || cfg.Extensions["trashbin.js"] || !cfg.PendingApply {
		t.Errorf("config not saved: %+v", cfg)
	}
	if !cfg.Apps["lyrics-plus"] {
		t.Error("apps were not in the request and must stay as they were")
	}
	if out := post(`{"extensions":["keyboardShortcut.js"]}`); out["changed"] != false {
		t.Errorf("nothing changed, got %v", out)
	}
}
