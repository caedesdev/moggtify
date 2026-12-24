// Runs before the runtime on disk. An update that was loaded from inside
// Spotify (Updates.load in moggtify.js) waits in localStorage and starts
// instead, as long as it is newer than the copy on disk and works.
(function () {
  if (window.Moggtify) return;
  const KEY = "moggtify:runtime", TRIES = "moggtify:runtime-tries", BAD = "moggtify:runtime-bad";
  const disk = [window.__MOGG_CONFIG, window.__MOGG_THEMES, window.__MOGG_EXTENSIONS];
  const drop = () => { localStorage.removeItem(KEY); localStorage.removeItem(TRIES); };
  let version = "";
  try {
    const saved = localStorage.getItem(KEY);
    if (!saved) return;
    version = saved.slice(0, saved.indexOf("\n"));
    const a = version.split(".").map(Number), b = String(disk[0].version).split(".").map(Number);
    const i = [0, 1, 2].find((k) => a[k] !== b[k]);
    if (i === undefined || !(a[i] > b[i])) { drop(); return; } // the copy on disk has caught up
    const tries = (Number(localStorage.getItem(TRIES)) || 0) + 1;
    if (tries > 3) throw new Error("it never finished starting");
    localStorage.setItem(TRIES, String(tries)); // moggtify.js clears it once everything runs
    (0, eval)(saved.slice(version.length + 1) + "\n//# sourceURL=moggtify-" + version + ".js");
    if (!window.Moggtify) throw new Error("it didn't start");
  } catch (e) {
    console.error("[moggtify] update " + version, e);
    if (window.Moggtify || !version) return;
    // It doesn't work here: the copy on disk starts, and this version isn't offered again.
    [window.__MOGG_CONFIG, window.__MOGG_THEMES, window.__MOGG_EXTENSIONS] = disk;
    try { drop(); localStorage.setItem(BAD, version); } catch (_) {}
  }
})();
