package moggtify

import "embed"

// Assets holds the embedded runtime, loader UI and app icon.
//
//go:embed runtime ui winres/icon-256.png
var Assets embed.FS
