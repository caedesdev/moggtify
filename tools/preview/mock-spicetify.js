/*
 * Minimal Spicetify API mock for previewing the in-Spotify Moggtify hub
 * (dist/moggtify.js) in a normal browser. Mirrors the parts Moggtify uses.
 */
(function () {
  window.addEventListener("error", (e) => banner(e.message + " @" + e.lineno));
  window.addEventListener("unhandledrejection", (e) => banner("unhandled rejection: " + (e.reason && e.reason.stack || e.reason)));
  function banner(msg) {
    const b = document.createElement("pre");
    b.textContent = "[preview] " + msg;
    b.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;margin:0;padding:10px;background:#b00020;color:#fff;font:12px Consolas,monospace;white-space:pre-wrap";
    (document.body || document.documentElement).appendChild(b);
  }

  // A colorful fake cover so glass / Ambient / Vibe Glow have something to show.
  try {
    const cv = document.createElement("canvas"); cv.width = cv.height = 96;
    const g = cv.getContext("2d");
    const gr = g.createLinearGradient(0, 0, 96, 96);
    gr.addColorStop(0, "#ff5fa2"); gr.addColorStop(0.5, "#7c5cff"); gr.addColorStop(1, "#1ec8ff");
    g.fillStyle = gr; g.fillRect(0, 0, 96, 96);
    window.__mockCover = cv.toDataURL("image/png");
  } catch (_) { window.__mockCover = ""; }

  const listeners = {};
  const data = {
    isPaused: false,
    item: {
      uri: "spotify:track:mock",
      metadata: { title: "Midnight Drive", artist_name: "The Moggers", album_title: "Night Shift", image_xlarge_url: window.__mockCover, image_url: window.__mockCover },
      duration: { milliseconds: 214000 },
    },
    positionAsOfTimestamp: 61000,
    timestamp: Date.now(),
  };
  let volume = 0.6;
  const followers = []; // who listens for page changes
  const linked = new URLSearchParams(location.search).get("link"); // ?link=<code>: opened with an invite link

  const S = (window.Spicetify = {
    Player: {
      data,
      addEventListener(n, f) { (listeners[n] = listeners[n] || []).push(f); },
      removeEventListener(n, f) { listeners[n] = (listeners[n] || []).filter((x) => x !== f); },
      togglePlay() { data.isPaused = !data.isPaused; (listeners.onplaypause || []).forEach((f) => f({ data })); },
      next() {}, back() {},
      getVolume: () => volume, setVolume(v) { volume = v; },
      getProgress: () => data.positionAsOfTimestamp, getDuration: () => data.item.duration.milliseconds,
      isPlaying: () => !data.isPaused,
    },
    Platform: { version: "1.2.92.449", PlatformData: { os_name: "windows", os_version: "10.0.26100" }, History: { push(p) { navigate(p); }, replace(p) { navigate(p); }, goBack() { navigate("/"); }, listen(fn) { followers.push(fn); return () => followers.splice(followers.indexOf(fn), 1); }, location: { pathname: linked ? "/moggtify/join/" + linked : "/" } } },
    Config: { version: "2.42.0", custom_apps: ["marketplace", "lyrics-plus", "moggtify"], extensions: ["moggtify.js"] },
    showNotification(t) { console.log("[mock] notification", t); },
    PopupModal: { display() {}, hide() {} },
    LocalStorage: { get: (k) => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v) },
  });

  // A fake Marketplace chunk, loaded the way Spicetify registers custom apps
  // ("spicetify-routes-<app>"). ?market=fail makes it throw.
  (function fakeWebpack() {
    const modules = {
      "spicetify-routes-marketplace": { default: () => {
        if (new URLSearchParams(location.search).get("market") === "fail") throw new Error("boom");
        const box = document.createElement("section");
        box.className = "contentSpacing mock-market";
        // Like the real one: the category bar goes into Spotify's top bar.
        const nav = document.createElement("nav");
        nav.className = "marketplace-tabBar marketplace-tabBar-nav";
        nav.innerHTML = "<ul class=\"marketplace-tabBar-header\">" + ["Extensions", "Themes", "Snippets", "Apps", "Installed"].map((t, i) => "<li class=\"marketplace-tabBar-headerItem\"><a href=\"##\" class=\"marketplace-tabBar-headerItemLink" + (i ? "" : " marketplace-tabBar-active") + "\">" + t + "</a></li>").join("") + "</ul>";
        setTimeout(() => { const top = document.querySelector(".main-topBar-topbarContentWrapper"); if (top) top.append(nav); }, 100);
        const tabs = "";
        const cards = ["Beautiful Lyrics", "Catppuccin", "Comfy", "Spicy Lyrics", "Volume Percentage", "Hide Podcasts", "Sort Play", "Adblockify"].map((n, i) => "<div class=\"mock-mcard\"><div class=\"mock-mimg\" style=\"background:hsl(" + i * 45 + " 60% 45%)\"></div><b>" + n + "</b><small>by community</small><button>Install</button></div>").join("");
        box.innerHTML = "<div class=\"mock-mhead\"><h1>Marketplace</h1><input placeholder=\"Search\"></div>" + tabs + "<div class=\"mock-mgrid\">" + cards + "</div>";
        box._cleanup = () => nav.remove();
        return box;
      } },
    };
    const req = (id) => modules[id];
    req.e = (id) => new Promise((res, rej) => setTimeout(() => (modules[id] ? res() : rej(new Error("no chunk " + id))), 600));
    window.webpackChunkclient_web = { push: ([ids, mods, runtime]) => { if (runtime) runtime(req); } };
  })();

  // Routes: "/moggtify" and everything below it mounts the Moggtify page into
  // the main view, the way the custom app (runtime/app/index.js) does in
  // Spotify. An invite link ends up at /moggtify/join/<code>.
  let host = null, stash = null;
  const ours = (p) => /^\/moggtify(\/|$)/.test(p);
  function navigate(p) {
    console.log("[mock] navigate", p);
    S.Platform.History.location.pathname = p;
    show(p);
    for (const fn of followers.slice()) fn({ pathname: p }, "PUSH");
  }
  function show(p) {
    if (host && ours(p)) return; // the same page stays
    const main = document.querySelector(".Root__main-view");
    const M = window.Moggtify;
    if (host) { if (M) M.page.unmount(host); host.remove(); host = null; if (stash) { main.append(...stash); stash = null; } main.classList.remove("app"); }
    document.querySelectorAll("[data-route]").forEach((b) => b.classList.toggle("on", b.dataset.route === (ours(p) ? "/moggtify" : p)));
    if (ours(p) && main && M) {
      stash = Array.from(main.childNodes);
      stash.forEach((n) => n.remove());
      host = document.createElement("div");
      host.className = "mogg-page-host";
      main.classList.add("app");
      main.append(host);
      // Like the page app: other custom apps are rendered into a node the
      // runtime hands over. Here a "component" returns a plain DOM node.
      let embedded = null;
      M.page.mount(host, { portals: true, embed: (e) => {
        if (embedded) { if (embedded._cleanup) embedded._cleanup(); embedded.remove(); embedded = null; }
        if (e && e.node) {
          try {
            embedded = e.component();
            e.node.append(embedded);
            // React handles a portal's events at the portal's node only:
            // a click on the category bar counts only when the bar is inside it.
            const node = e.node;
            const onClick = (ev) => {
              const item = ev.target.closest && ev.target.closest(".marketplace-tabBar-headerItem");
              if (!item) return;
              ev.preventDefault();
              document.querySelectorAll(".marketplace-tabBar-headerItemLink").forEach((a) => a.classList.toggle("marketplace-tabBar-active", a.parentNode === item));
              const h = embedded.querySelector("h1"); if (h) h.textContent = "Marketplace · " + item.textContent;
            };
            node.addEventListener("click", onClick);
            const prev = embedded._cleanup;
            embedded._cleanup = () => { node.removeEventListener("click", onClick); if (prev) prev(); };
          } catch (err) { e.onError && e.onError(err); }
        }
      } });
    } else if (p !== "/") document.title = "navigated " + p;
  }
  if (linked) window.addEventListener("load", () => show(S.Platform.History.location.pathname));

  // ?upd=<scenario> fakes the background helper (bridge) or, with a "gh-"
  // prefix, GitHub only: available | downloading | ready | restart | restart-fails | error |
  // whatsnew | uptodate. With gh-available the update really loads into the
  // page: dist/moggtify-runtime.js (go run . --dump-update) as the next version,
  // which runs after a reload. gh-error damages it on the way. &helper=20 lets
  // the helper start 20 seconds late, &helper=off never. Opening the preview
  // without ?upd throws a loaded update away again.
  const q = new URLSearchParams(location.search);
  const upd = q.get("upd");
  if (!upd) for (const k of ["", "-tries", "-bad"]) localStorage.removeItem("moggtify:runtime" + k);
  if (upd) {
    const viaBridge = !upd.startsWith("gh-");
    const scenario = upd.replace(/^gh-/, "");
    let cfg, now = ""; // the version of dist/moggtify.js
    Object.defineProperty(window, "__MOGG_CONFIG", { configurable: true, get: () => cfg, set: (v) => {
      if (!now) {
        now = v.version;
        if (scenario === "whatsnew") localStorage.setItem("moggtify:seen", JSON.stringify("1.2.0"));
        else if (!localStorage.getItem("moggtify:runtime")) localStorage.setItem("moggtify:seen", JSON.stringify(now));
      }
      cfg = viaBridge ? Object.assign(v, { bridge: { token: "preview", ports: [47861] } }) : v;
    } });
    localStorage.removeItem("moggtify:update-snooze");
    localStorage.removeItem("moggtify:update");
    const ver = () => (scenario === "whatsnew" || scenario === "uptodate" ? now : now.replace(/\d+$/, (n) => +n + 1));
    const notes = "## What's new\n- Moggtify updates itself straight from GitHub releases\n- Its own page, right next to the Marketplace\n- Starts faster and does less in the background\n* Cleaner hub by @caedesdev in https://github.com/caedesdev/moggtify/pull/2\n";
    const rel = { get version() { return ver(); }, get tag() { return "v" + ver(); }, notes, get url() { return "https://github.com/caedesdev/moggtify/releases/tag/v" + ver(); } };
    let installed = false;
    const st = { state: "available", get current() { return installed ? ver() : now; }, latest: rel, progress: 0, mode: q.get("mode") || "notify", pendingApply: false, checked: Date.now() - 12 * 60000 };
    if (["ready", "restart", "restart-fails"].includes(scenario)) { installed = true; st.state = "uptodate"; st.pendingApply = scenario !== "ready"; }
    if (scenario === "downloading") { st.state = "downloading"; st.progress = 0.42; }
    if (scenario === "uptodate" || scenario === "whatsnew") st.state = "uptodate";
    if (scenario === "error") { st.state = "error"; st.error = "the download doesn't match the release's checksum, so it was thrown away – try again"; }
    const json = (o) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });
    const realFetch = window.fetch.bind(window);
    window.__mockUpdate = st;
    // The file a release has for updates without the helper, as { bytes, asset }.
    let file = null;
    const updateFile = () => file = file || (async () => {
      const res = await realFetch("../../dist/moggtify-runtime.js", { cache: "no-store" });
      if (!res.ok) return null;
      const bytes = new TextEncoder().encode((await res.text()).replaceAll('"' + now + '"', '"' + ver() + '"'));
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
      return { bytes, asset: { name: "moggtify-runtime.js", size: bytes.length, digest: "sha256:" + sum } };
    })();
    window.fetch = async (url, opts = {}) => {
      url = String(url);
      if (url.startsWith("http://127.0.0.1")) {
        if (!viaBridge || q.get("helper") === "off" || performance.now() < q.get("helper") * 1000) throw new TypeError("Failed to fetch");
        const path = new URL(url).pathname;
        if (path === "/v1/update") {
          st.state = "downloading"; st.progress = 0;
          const t = setInterval(() => {
            st.progress = Math.min(1, st.progress + 0.12);
            if (st.progress >= 1) { clearInterval(t); st.state = "installing"; setTimeout(() => { installed = true; st.state = "uptodate"; }, 2500); }
          }, 400);
        }
        if (path === "/v1/restart") {
          st.restart = "running";
          setTimeout(() => {
            if (scenario === "restart-fails") { st.restart = "error"; st.restartError = "Spicetify stopped without details (spicetify config, exit status 1). Try Repair, or restart your PC and try again."; }
            else location.reload(); // as close to a restart as it gets
          }, 4000);
        }
        if (path === "/v1/mode") st.mode = JSON.parse(opts.body).mode;
        if (path === "/v1/config") { console.log("[mock] config", opts.body); return json({ ok: true, status: st, changed: true }); }
        if (path === "/v1/config/save") { console.log("[mock] save config", opts.body.length, "bytes"); return json({ ok: true, status: st, path: "C:\\Users\\you\\Downloads\\Moggtify config - " + JSON.parse(opts.body).name + ".json" }); }
        if (path === "/v1/check") { st.state = "checking"; setTimeout(() => { st.state = st.current === rel.version ? "uptodate" : "available"; st.checked = Date.now(); }, 1200); }
        return json({ ok: true, status: st });
      }
      if (url.includes("api.github.com")) {
        const f = await updateFile();
        return json({ tag_name: rel.tag, body: notes, html_url: rel.url, assets: f ? [f.asset] : [] });
      }
      if (url.startsWith("https://raw.githubusercontent.com/") && url.endsWith("/moggtify-runtime.js")) {
        const { bytes } = await updateFile();
        let at = 0;
        return new Response(new ReadableStream({ async pull(c) { // about two seconds, to see the bar move
          await new Promise((r) => setTimeout(r, 60));
          c.enqueue(upd === "gh-error" ? bytes.slice(at, at + 12000).reverse() : bytes.slice(at, at + 12000));
          if ((at += 12000) >= bytes.length) c.close();
        } }));
      }
      return realFetch(url, opts);
    };
  }

  // Topbar appears a bit after load, like in the real client.
  setTimeout(() => {
    class Button {
      constructor(label, icon, onClick, disabled = false, isRight = false) {
        this.element = document.createElement("div");
        this.element.className = "spicetify-topbar-button";
        this.button = document.createElement("button");
        this.button.className = "main-actionButtons-button";
        this.button.setAttribute("aria-label", label);
        this.button.innerHTML = icon;
        this.button.onclick = () => onClick(this);
        this.element.appendChild(this.button);
        const target = isRight ? document.querySelector(".main-actionButtons") : document.querySelector(".main-globalNav-historyButtons");
        if (isRight) target.prepend(this.element); else target.append(this.element);
      }
    }
    S.Topbar = { Button };
  }, 300);
})();
