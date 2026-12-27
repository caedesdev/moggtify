package main

import "strings"

// desktopEntry is a freedesktop.org .desktop file for Moggtify on Linux: the
// app menu entry, or (background) the autostart entry of the helper.
func desktopEntry(exe, icon string, background bool) string {
	exec := desktopQuote(exe)
	var b strings.Builder
	b.WriteString("[Desktop Entry]\nType=Application\nName=Moggtify\n")
	if background {
		b.WriteString("Comment=Keeps Moggtify in Spotify after Spotify updates\n")
		b.WriteString("Exec=" + exec + " --background\n")
		b.WriteString("NoDisplay=true\nX-GNOME-Autostart-enabled=true\n")
	} else {
		b.WriteString("Comment=Spotify, unlocked.\n")
		b.WriteString("Exec=" + exec + "\n")
		b.WriteString("Categories=AudioVideo;Audio;Utility;\nKeywords=spotify;spicetify;marketplace;themes;\n")
	}
	b.WriteString("Icon=" + icon + "\nTerminal=false\n")
	return b.String()
}

// desktopQuote quotes an Exec argument the way the Desktop Entry spec wants.
func desktopQuote(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "`", "\\`", `$`, `\$`)
	return `"` + r.Replace(s) + `"`
}
