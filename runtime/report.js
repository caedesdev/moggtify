/*
 * "Report a problem" in the Updates tab: versions, what's switched on, and a
 * short log of what went wrong and what the player did. Music that "just
 * stops" leaves no error, so the log says who or what stopped it.
 *
 * Nothing in it tells who you are or what you listen to: no names of people,
 * songs, files or folders, no lobby codes, no tokens. And nothing is sent by
 * itself: you read the report, then copy it or open GitHub with it.
 */
(function () {
  "use strict";
  const M = window.Moggtify;
  if (!M || M.report) return;

  const { el } = M, CFG = M.cfg || {}, WEB = CFG.platform === "web";
  const LOG_KEY = "moggtify:log";
  const MOST = 60;       // lines in the log
  const OTHERS = 8;      // problems of someone else's code in it, per start
  const LINK_MAX = 5000; // characters, GitHub takes about 8000 (and signing in first makes it longer)
  const GONE = "…";

  /* ---- the log ---- */

  const born = Date.now(), log = []; // { t, text, n }
  let before = null, saving = 0, others = 0;
  try {
    const last = JSON.parse(localStorage.getItem(LOG_KEY) || "null");
    if (last && Array.isArray(last.log) && last.log.length && born - last.at < 2 * 864e5) before = last;
  } catch (_) {}

  function note(text, again) {
    const same = again && log.find((x) => x.text === text);
    if (same) same.n++;
    else if (log.push({ t: Date.now(), text, n: 1 }) > MOST) log.shift();
    // People often restart Spotify first and report afterwards.
    if (!saving) saving = setTimeout(() => { saving = 0; try { localStorage.setItem(LOG_KEY, JSON.stringify({ at: Date.now(), log: log.slice(-15) })); } catch (_) {} }, 1000);
  }

  /* ---- what doesn't belong in a report ---- */

  function known() { // names from the lobby
    const r = M.together && M.together.room();
    if (!r) return [];
    const songs = [r.now, ...(r.queue || [])].filter(Boolean);
    return [r.code, ...(r.members || []).map((m) => m.name), ...songs.flatMap((s) => [s.name, s.artists, s.from && s.from.name])]
      .filter((x) => typeof x === "string" && x.length > 2);
  }
  // Of an address, the plain words stay: no IDs, codes or names.
  function address(url) {
    const m = /^(https?|wss?):\/\/(?:[^/?#]*@)?([^/?#]*)([^?#]*)/i.exec(url);
    if (!m) return url.split(":")[0] + ":" + GONE;
    const parts = m[3].split("/");
    return m[1] + "://" + m[2] + parts.map((p, i) => (/^(users?|profile|join|j)$/.test(parts[i - 1]) || !/^(v\d+|[a-z][a-z._-]{0,30}|[\w.-]+\.js[:\d]*)?$/.test(p) ? GONE : p)).join("/");
  }
  function clean(text) {
    let s = String(text);
    for (const name of known()) s = s.split(name).join(GONE);
    return s
      .replace(/“[^”]*”/g, "“" + GONE + "”")
      .replace(/\b(https?|wss?|file|blob|data):[^\s"'<>)]+/gi, address)
      .replace(/\bspotify:([a-z-]+):[^\s"'<>),;]*/gi, "spotify:$1:" + GONE)
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, GONE)
      // Folders have spaces in their names, so all that follows goes with them.
      .replace(/(\b[a-z]:[\\/]|\\\\|~[\\/])[^\n"'<>|]*/gi, "<path>")
      .replace(/(^|[\s"'(=])\/(home|Users|root|mnt|media|run|tmp|var|opt)\/[^\n"'<>]*/g, "$1<path>")
      .replace(/[^\n"':<>|*?\\/]*\.(mp3|m4a|m4b|mp4|m4v|mov|mkv|webm|og[ag]|opus|flac|wav|aac|wma|aiff?|avi|m3u8?|jpe?g|png)\b/gi, "<file>.$1")
      .replace(/\b[A-Z0-9]{3}-[A-Z0-9]{3}\b/g, GONE)
      .replace(/\b(?=[\w-]*\d)[\w-]{20,}|\b[A-Za-z0-9]{22}\b/g, GONE)
      .replace(/\b(?!127\.)\d{1,3}(\.\d{1,3}){3}\b/g, GONE);
  }

  /* ---- what went wrong ---- */

  // Where in the code, as file:line:column.
  const places = (stack) => Array.from(String(stack || "").matchAll(/([\w.+%~-]+\.m?js)(?:[?&][^:\s)]*)?:(\d+):(\d+)/g), (m) => m[1] + ":" + m[2] + ":" + m[3]);
  function tell(x) {
    if (typeof x === "function") return "a function";
    if (!x || typeof x !== "object") return String(x);
    return [x.name, x.message || x.code].filter(Boolean).join(": ") || "an object";
  }
  function problem(list, own) {
    const at = list.flatMap((x) => (x && x.stack ? places(x.stack).slice(0, 2) : []));
    const text = "! " + clean(list.map(tell).join(" ")).replace(/\s+/g, " ").slice(0, 200) + (at.length ? " (" + at.join(", ") + ")" : "");
    if (!own && !log.some((x) => x.text === text) && ++others > OTHERS) return;
    note(text, true);
  }
  // Moggtify's own, wherever they come from, go through the console.
  for (const how of ["warn", "error"]) {
    const real = console[how];
    console[how] = function (...list) {
      try { if (typeof list[0] === "string" && list[0].startsWith("[moggtify]")) problem([list[0].slice(10).trim(), ...list.slice(1)].filter((x) => x !== ""), true); } catch (_) {}
      return real.apply(this, list);
    };
  }
  const ours = (e) => /^moggtify/i.test(places(e && e.stack)[0] || "");
  window.addEventListener("error", (e) => {
    if (e.message && !/ResizeObserver/.test(e.message)) problem([e.error || e.message], ours(e.error));
  });
  window.addEventListener("unhandledrejection", (e) => {
    const x = e.reason;
    if (!x || x.name !== "AbortError") problem([x], ours(x));
  });

  /* ---- what the player did ---- */

  const time = (ms) => Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  let last = null, asked = null, slow = 0;

  // Who called? Another extension, you, or us, and then which part of us.
  const part = (line) => (/at (?:async )?([\w$.]+) \(/.exec(line) || [])[1] || (places(line)[0] || "").split(":")[1];
  function caller() {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const lines = String(new Error().stack).split("\n").filter((l) => /\.js|https?:/.test(l)).slice(2); // without this one and its wrapper
    Error.stackTraceLimit = limit;
    const other = lines.find((l) => /\/extensions\/|spicetify-routes-|jsdelivr|githubusercontent/.test(l) && !/\/moggtify/.test(l));
    if (other) return "by " + (places(other)[0] || "an extension");
    const e = window.event, click = "by a click or key";
    if (e && e.isTrusted && /^(click|key|mouse|pointer|wheel|touch)/.test(e.type)) return click;
    const files = lines.filter((l) => places(l).length && !/spicetifyWrapper/.test(l)), mine = files.filter((l) => /^moggtify/i.test(places(l)[0]));
    if (mine.length && mine.length === files.length) return "by Moggtify (" + Array.from(new Set(mine.map(part))).filter((x) => x !== "call").slice(0, 3).join(" < ") + ")";
    return navigator.userActivation && navigator.userActivation.isActive ? click : "by Spotify";
  }
  function watch(api) {
    for (const n of ["play", "pause", "resume", "skipToNext", "skipToPrevious"]) {
      const real = api[n];
      if (typeof real !== "function") continue;
      api[n] = function (...list) {
        try { asked = { what: n, by: caller(), at: Date.now() }; } catch (_) {}
        const r = real.apply(this, list);
        if (r && typeof r.then === "function") r.then(null, (e) => note("! " + n + " didn't work: " + clean(tell(e)).slice(0, 120), true));
        return r;
      };
    }
    const events = typeof api.getEvents === "function" && api.getEvents();
    if (!events || typeof events.addListener !== "function") return;
    events.addListener("update", (e) => { try { saw(e && e.data); } catch (_) {} });
    events.addListener("error", (e) => { const x = e && e.data; note("! Spotify's player: " + clean((x && (x.code || x.message)) || "error").slice(0, 80), true); });
  }
  const by = (ms, ...what) => (asked && what.includes(asked.what) && Date.now() - asked.at < ms ? asked.by : "");
  // In a lobby, Spotify's player only shows files, and songs a quiz still keeps
  // secret, because Moggtify tells it to. Nobody else has a hand in that.
  const told = (x) => !!x && /^spotify:local:/.test(x.uri) && !!M.together && M.together.active();
  const quizzing = () => { const q = (M.together.room() || {}).quiz; return !!q && q.phase !== "done"; };
  function saw(d) {
    const now = Date.now(), item = d && d.item;
    clearTimeout(slow);
    if (!item) { if (last) note("nothing on"); last = null; return; }
    const s = { uri: item.uri, paused: !!d.isPaused, long: (item.duration && item.duration.milliseconds) || Number(d.duration) || 0, pos: Number(d.positionAsOfTimestamp) || 0, at: Number(d.timestamp) || now, speed: Number(d.speed) || 1 };
    const at = (x) => Math.max(0, x.pos + (x.paused ? 0 : (now - x.at) * x.speed));
    if (!last || last.uri !== s.uri) {
      const kind = item.type === "ad" || /^spotify:ad:/.test(s.uri) ? "ad" : /^spotify:episode:/.test(s.uri) ? "episode" : !/^spotify:local:/.test(s.uri) ? "song" : told(s) && quizzing() ? "quiz song" : "own file";
      const who = by(15000, "play", "skipToNext", "skipToPrevious") || (told(s) || told(last) ? "by Moggtify" : ""), cut = last && !who && at(last) < last.long - 3000;
      asked = null;
      note(kind + " of " + time(s.long) + (s.paused ? ", paused" : "") + (who ? ", " + who : cut ? ", the one before was cut off at " + time(at(last)) + " of " + time(last.long) + ", not from this window" : ""));
    } else if (last.paused !== s.paused) {
      const end = s.paused && s.long && at(s) > s.long - 1500;
      note((s.paused ? "paused at " : "goes on at ") + time(at(s)) + (end ? ", its end" : "") + ", " + ((s.paused ? by(2500, "pause") : by(2500, "resume", "play")) || (told(s) ? "by Moggtify" : "not from this window")));
    }
    if (d.isBuffering && !s.paused) slow = setTimeout(() => note("still loading at " + time(s.pos)), 5000);
    last = s;
  }
  M.on("platform", () => { const api = M.player.api(); if (api) watch(api); });
  window.addEventListener("offline", () => note("no internet"));
  window.addEventListener("online", () => note("internet is back"));

  /* ---- the report ---- */

  const platform = () => (M.Platform && M.Platform.PlatformData) || {};
  const spotify = () => (M.Platform && typeof M.Platform.version === "string" && M.Platform.version) || (/Spotify\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || (WEB ? "web player" : "?");
  function system() {
    const ua = navigator.userAgent, v = String(platform().os_version || ""), build = Number(v.split(".")[2]) || 0;
    const os = /Windows/.test(ua) ? "Windows" + (build ? (build >= 22000 ? " 11" : " 10") + " (" + v + ")" : "") : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "macOS" : /Linux|X11/.test(ua) ? "Linux" + (v ? " (" + v + ")" : "") : "?";
    const browser = /(Firefox|Edg|OPR)\/\d+/.exec(ua) || /(Chrome|Safari)\/\d+/.exec(ua);
    return os + (WEB && browser ? ", " + browser[0].replace("/", " ") : "");
  }
  const file = (x) => String((x && x.id) || x).split("/").pop();
  const names = (list) => (Array.isArray(list) ? list : []).map(file).filter((x) => !/^moggtify(\.js)?$/.test(x)).slice(0, 40).join(", ");

  function facts() {
    const setup = M.config.build(""), upd = M.updates.info(), C = (window.Spicetify || {}).Config || {};
    const market = (what) => { try { return names(JSON.parse(stored("marketplace:installed-" + what) || "[]")); } catch (_) { return ""; } };
    const stored = (key) => { try { return localStorage.getItem(key) || ""; } catch (_) { return ""; } };
    const rows = [
      ["Moggtify", M.version + (WEB ? " (web)" : "") + ", Spotify " + spotify() + (WEB ? "" : ", Spicetify " + (C.version || "?")) + ", " + system()],
      ["Installed", CFG.version && CFG.version !== M.version ? CFG.version : ""], // the page loaded a newer one itself
      ["Didn't start", stored("moggtify:runtime-bad")],
      ["Design", setup.design + (setup.accent ? ", " + setup.accent : "")],
      ["Extras", Object.keys(setup.extras).filter((id) => setup.extras[id]).join(", ") || "none"],
      ["Extensions", names(C.extensions || CFG.extensions)],
      ["Apps", names(C.custom_apps || CFG.apps)],
      ["Theme", C.current_theme && C.current_theme !== "marketplace" ? C.current_theme : ""],
      ["Marketplace", [market("extensions"), market("themes")].filter(Boolean).join(", ")],
      ["Helper", !WEB && (upd.via === "bridge" ? "runs, updates " + (upd.mode || "?") : upd.via ? "doesn't answer" : "no answer yet")],
      ["Last update", clean(upd.error || "")],
      ["Last restart", clean(upd.lastRestart || "")],
      ["Together", lobby()],
      ["Now", playing()],
    ];
    return rows.filter((r) => r[1]).map((r) => r[0] + (r[0] === "Moggtify" ? " " : ": ") + r[1]);
  }
  function lobby() {
    const t = M.together, r = t && t.room();
    if (!r) return t && t.active() ? t.status() : "";
    return [t.status(), r.members.length + (r.members.length === 1 ? " listener" : " listeners"), (r.queue || []).length + " in the queue", quizzing() ? "quiz" : "", t.sync && t.sync()].filter(Boolean).join(", ");
  }
  function playing() {
    let st = null, device = null, volume = null;
    try { st = M.player.api().getState(); } catch (_) {}
    try { device = M.Platform.ConnectAPI.getState().activeDevice; } catch (_) {}
    try { volume = M.Player.getVolume(); } catch (_) {}
    if (!st || !st.item) return "nothing";
    return [st.isPaused ? "paused" : st.isBuffering ? "loading" : "playing", typeof volume === "number" ? "volume " + Math.round(volume * 100) + " %" : "", device ? (device.isLocal ? "on this device" : "on another device (" + clean(device.type || "?") + ")") : ""].filter(Boolean).join(", ");
  }

  const clock = (t) => new Date(t).toTimeString().slice(0, 8);
  function text(most = MOST) {
    const lines = (list) => list.map((x) => clock(x.t) + " " + x.text + (x.n > 1 ? " (" + x.n + " times)" : ""));
    const now = lines(log.slice(-most)), old = before ? lines(before.log.slice(-Math.ceil(most / 6))) : [];
    return [...facts(),
      "", "Since " + clock(born) + ", now it's " + clock(Date.now()), ...(now.length ? now : ["nothing"]),
      ...(old.length ? ["", "The time before that"].concat(old) : [])].join("\n");
  }
  // The text, and the form on GitHub with it filled in. Both say the same, so
  // a long log loses its oldest lines.
  function report() {
    for (let most = MOST; ; most -= 6) {
      const t = text(most).replace(/`/g, "'");
      const url = (CFG.repo || "") + "/issues/new?" + new URLSearchParams({
        template: "bug_report.yml", windows: system(), spotify: spotify(), moggtify: M.version,
        area: "Inside Spotify (Moggtify button, Hub, designs, extras)", more: "```text\n" + t + "\n```",
      });
      if (url.length <= LINK_MAX || most <= 6) return { text: t, url };
    }
  }

  /* ---- its card in the Updates tab ---- */

  const CSS = `
.mogg-report{flex-wrap:wrap;align-items:center}
.mogg-report .txt{flex:1 1 260px}
.mogg-report-more{flex:1 1 100%;min-width:0;scroll-margin-bottom:24px}
.mogg-report-more[hidden]{display:none}
.mogg-report-more pre{box-sizing:border-box;margin:0;max-height:260px;overflow:auto;padding:12px 14px;border-radius:8px;background:var(--mh-fill2);color:var(--mh-text);font:12px/1.55 ui-monospace,Consolas,"DejaVu Sans Mono",monospace;white-space:pre-wrap;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text;cursor:text}
.mogg-report-more pre:focus-visible{outline:2px solid var(--mh-accent);outline-offset:2px}
.mogg-report-more p{flex:1 1 220px;font-size:13px;line-height:1.45;color:var(--mh-sub)}
.mogg-report-go{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-top:12px}`;

  function card() {
    M.style("report", CSS);
    const github = /^https:\/\/github\.com\//.test(CFG.repo || "");
    const more = el("div", { class: "mogg-report-more", hidden: true });
    const button = el("button", { type: "button", class: "mogg-btn", "aria-expanded": "false", onclick: () => {
      const open = more.hidden, r = open && report();
      more.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      button.textContent = open ? "Close" : "Report a problem";
      more.replaceChildren(...(open ? [
        el("pre", { tabindex: "0", "aria-label": "What the report says" }, r.text),
        el("div", { class: "mogg-report-go" },
          github ? el("p", null, "GitHub opens with this filled in. Write what happened and send it.") : null,
          el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost", onclick: () => M.toast(M.copy(r.text) ? "Report copied" : "Couldn't copy it. Select the text instead.") }, "Copy report"),
          github ? el("a", { class: "mogg-btn mogg-cfg-main", href: r.url, target: "_blank", rel: "noopener noreferrer" }, "Open GitHub") : null),
      ] : []));
      if (open) more.scrollIntoView({ block: "nearest" });
    } }, "Report a problem");
    return el("div", { class: "mogg-card mogg-report" }, el("span", { class: "mogg-ico", html: M.icons.flag }),
      el("div", { class: "txt" }, el("div", { class: "nm" }, "Something not working?"),
        el("div", { class: "ds" }, "A report has your versions, the last errors and why the music stopped. No songs, no names.")),
      button, more);
  }

  M.report = { note, text, card };
})();
