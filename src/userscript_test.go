package main

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
)

func TestUserscript(t *testing.T) {
	s := string(buildUserscript())
	if !strings.HasPrefix(s, "// ==UserScript==\n") {
		t.Fatal("the metadata block must come first")
	}
	for _, want := range []string{
		"// @name         Moggtify Web",
		"// @version      " + AppVersion,
		"// @match        https://open.spotify.com/*",
		"// @grant        none",
		"// @updateURL    " + RepoURL + "/releases/latest/download/" + userscriptAsset,
		"// @downloadURL  " + RepoURL + "/releases/latest/download/" + userscriptAsset,
		"// @noframes",
		"// ==/UserScript==",
	} {
		if !strings.Contains(s, want+"\n") {
			t.Errorf("metadata: missing %q", want)
		}
	}

	m := regexp.MustCompile(`(?s)var CODE = (".*?");\n  var KEY`).FindStringSubmatch(s)
	if m == nil {
		t.Fatal("no runtime in the userscript")
	}
	var code string
	if err := json.Unmarshal([]byte(m[1]), &code); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"platform":"web"`, `"download":"` + RepoURL + "/releases/latest/download/" + userscriptAsset + `"`,
		`"together":{"server":"` + TogetherServer + `"}`, "window.Spicetify = S", "window.__MOGG_THEMES=", `const VERSION = "` + AppVersion + `"`} {
		if !strings.Contains(code, want) {
			t.Errorf("runtime: missing %q", want)
		}
	}
	// Nothing desktop-only: no helper, no Spicetify extensions or apps, and no
	// other speed (it needs the player inside the desktop app).
	for _, bad := range []string{`"bridge":{`, "__MOGG_VERSION__", `"extensions":[{`, `"apps":[{`, `"id":"speed"`, `"speed":false`, "moggtify_speed"} {
		if strings.Contains(code, bad) {
			t.Errorf("runtime: has %q", bad)
		}
	}
	desktop := string(buildExtras(defaultConfig()))
	for _, want := range []string{`"id":"speed"`, `"speed":false`, "moggtify_speed", `"id":"wheelvolume"`} {
		if !strings.Contains(desktop, want) {
			t.Errorf("desktop: missing %q", want)
		}
	}
	if !strings.Contains(code, `"id":"wheelvolume"`) {
		t.Error("runtime: the other extras are gone")
	}
	if strings.Index(code, "window.Spicetify = S") > strings.Index(code, "window.__MOGG_CONFIG=") {
		t.Error("the Spicetify stand-in must run before the runtime")
	}
}
