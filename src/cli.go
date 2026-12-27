package main

// Terminal commands (Linux): the same install, repair and remove as the
// window, for terminals, SSH sessions and scripts.

import (
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

const cliHelp = `Moggtify %s – Spotify, unlocked.

Usage: moggtify [command]

  (no command)   open the Moggtify window
  install        install Moggtify and mod Spotify
  repair         update the engine and mod Spotify again (also after a Spotify update)
  uninstall      put the original Spotify back and remove Moggtify
  status         show what's installed
  version        print the version

Options for install and repair:
  --no-launch    don't start Spotify at the end

When Spotify's files belong to the system (deb, rpm, AUR, system Flatpak),
Moggtify asks for your password once and makes them writable (chmod), like
Spicetify's Linux guide does. Spicetify itself never runs as root.
`

// runCLI handles a terminal command. ok is false when args hold none, so
// the window opens as usual.
func runCLI(args []string) (code int, ok bool) {
	if !cliEnabled || len(args) == 0 {
		return 0, false
	}
	cmd := strings.ToLower(args[0])
	launch := true
	for _, a := range args[1:] {
		if a == "--no-launch" {
			launch = false
		}
	}
	out := os.Stdout
	switch cmd {
	case "help", "--help", "-h":
		fmt.Fprintf(out, cliHelp, AppVersion)
		return 0, true
	case "version", "--version", "-v":
		fmt.Fprintln(out, AppVersion)
		return 0, true
	case "status":
		printStatus(out)
		return 0, true
	case "install", "repair", "uninstall":
	default:
		return 0, false
	}

	passwordPrompt = promptTerminal
	fmt.Fprintf(out, "Moggtify %s – %s\n", AppVersion, cmd)
	start := time.Now()
	var err error
	switch cmd {
	case "install":
		err = doInstall(cliProgress(out, installSteps), launch)
	case "repair":
		err = doRepair(cliProgress(out, repairSteps), launch)
	case "uninstall":
		// Spotify only starts again if it was open.
		if err = doUninstall(cliProgress(out, uninstallSteps)); err == nil {
			scheduleDelete(installDir(), dataDir())
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "\n✗ %v\n", err)
		return 1, true
	}
	fmt.Fprintf(out, "\nDone in %.0fs.", time.Since(start).Seconds())
	switch cmd {
	case "uninstall":
		fmt.Fprintln(out, " Spotify is back to its original look.")
	default:
		fmt.Fprintln(out, " Open Spotify and click the Moggtify button next to the Marketplace in the top bar.")
	}
	return 0, true
}

// cliProgress prints every finished step.
func cliProgress(w io.Writer, steps []Step) progressFn {
	label := map[string]string{}
	for _, s := range steps {
		label[s.ID] = s.Label
	}
	return func(step, state, detail string) {
		if state != "done" {
			return
		}
		l := label[step]
		if l == "" {
			l = step
		}
		if detail != "" {
			fmt.Fprintf(w, "  ✓ %s – %s\n", l, detail)
		} else {
			fmt.Fprintf(w, "  ✓ %s\n", l)
		}
	}
}

func printStatus(w io.Writer) {
	sp := detectSpotify()
	cfg := loadConfig()
	yes := func(b bool) string {
		if b {
			return "yes"
		}
		return "no"
	}
	fmt.Fprintf(w, "Moggtify %s\n", AppVersion)
	switch {
	case sp.Found:
		v := sp.Version
		if v == "" {
			v = "version unknown"
		}
		fmt.Fprintf(w, "Spotify:     %s (%s)\n", sp.Dir, v)
		state := map[string]string{"patched": "modded", "clean": "original", "outdated": "updated, mod switched off – run: moggtify repair", "missing": "damaged – reinstall Spotify"}[sp.Status]
		fmt.Fprintf(w, "Mod:         %s\n", state)
		if !sp.Writable {
			fmt.Fprintln(w, "Files:       belong to the system (Moggtify asks for your password once)")
		}
	case sp.Store:
		fmt.Fprintln(w, "Spotify:     Snap version – it can't be modded, see `moggtify install`")
	default:
		fmt.Fprintln(w, "Spotify:     not found")
	}
	fmt.Fprintf(w, "Installed:   %s\n", yes(appInstalled()))
	fmt.Fprintf(w, "Engine:      %s\n", yes(spiceExe() != ""))
	fmt.Fprintf(w, "Marketplace: %s\n", yes(marketplaceInstalled()))
	fmt.Fprintf(w, "Updates:     %s\n", cfg.UpdateMode)
}
