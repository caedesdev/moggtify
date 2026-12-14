/*!
 * Moggtify Web – a small stand-in for Spicetify on open.spotify.com.
 *
 * The web player runs the same app as Spotify's desktop client. Its services
 * (player, playlists, library, history, GraphQL) sit in a service registry
 * that React hands to the app as `platform`; this file finds it and offers
 * the parts of the Spicetify API the Moggtify runtime uses. Nothing here
 * changes how Spotify works until the runtime asks for it.
 */
(function () {
  "use strict";
  if (window.Spicetify) return; // Spicetify (desktop) or another mod got here first
  const warn = (...a) => console.warn("[moggtify] web:", ...a);
  const S = { web: true };
  window.Spicetify = S;

  /* ---- the platform: found once React has drawn the app ---- */

  let platform = null, registry = null;
  const symbols = new Map();
  function findPlatform() {
    if (platform) return platform;
    const root = document.getElementById("main");
    const key = root && Object.keys(root).find((k) => k.startsWith("__reactContainer"));
    if (!key) return null;
    const stack = [root[key]];
    for (let n = 0; stack.length && n < 60000; n++) {
      const f = stack.pop();
      if (!f) continue;
      const p = f.memoizedProps;
      if (p && p.platform && typeof p.platform.getRegistry === "function") { platform = p.platform; break; }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    if (platform) { try { registry = platform.getRegistry(); } catch (e) { warn("registry", e); } }
    return platform;
  }
  function readSymbols() {
    if (!registry || !registry._map) return;
    for (const k of registry._map.keys()) if (typeof k === "symbol" && k.description && !symbols.has(k.description)) symbols.set(k.description, k);
  }
  // Platform.X: platform.getX() if the platform has it, else the registry's X.
  function service(name) {
    if (!findPlatform()) return undefined;
    const getter = platform["get" + name];
    if (typeof getter === "function") { try { return getter.call(platform); } catch (_) { /* try the registry */ } }
    if (!symbols.has(name)) readSymbols();
    const sym = symbols.get(name);
    if (!sym) return undefined;
    try { return registry.resolve(sym); } catch (_) { return undefined; }
  }
  S.Platform = new Proxy({}, {
    get: (_, name) => (typeof name === "string" && /^[A-Z]/.test(name) ? service(name) : undefined),
    has: (_, name) => typeof name === "string" && service(name) !== undefined,
  });

  /* ---- the player: Spicetify's events, from the player's state ---- */

  const listeners = new Map();
  const state = () => { const a = service("PlayerAPI"); try { return a && typeof a.getState === "function" ? a.getState() : null; } catch (_) { return null; } };
  let last = null, timer = 0;
  function emit(type, data) {
    for (const fn of listeners.get(type) || []) {
      try { fn({ type, data }); } catch (e) { warn(type, e); }
    }
  }
  function tick() {
    const d = state();
    const now = { uri: (d && d.item && d.item.uri) || "", paused: !d || !d.item || !!d.isPaused };
    if (last && now.uri !== last.uri) emit("songchange", d);
    if (last && now.paused !== last.paused) emit("onplaypause", d);
    if (!now.paused) emit("onprogress", S.Player.getProgress());
    last = now;
  }
  S.Player = {
    get data() { return state(); },
    getProgress() {
      const d = state();
      if (!d) return 0;
      const base = Number(d.positionAsOfTimestamp) || 0;
      return d.isPaused ? base : base + Math.max(0, Date.now() - (Number(d.timestamp) || Date.now()));
    },
    getDuration() { const d = state(); return (d && d.duration) || 0; },
    isPlaying() { const d = state(); return !!(d && d.item && !d.isPaused); },
    addEventListener(type, fn) {
      if (typeof fn !== "function") return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (!timer) timer = setInterval(tick, 500);
    },
    removeEventListener(type, fn) { const l = listeners.get(type); if (l) l.delete(fn); },
  };

  /* ---- GraphQL: the web player's own queries ---- */

  // The definitions are built from plain arguments in Spotify's code, like
  // new X("getTrack","query","<sha256>",null); reading them is enough.
  let defs = null;
  function definitions() {
    if (defs && Object.keys(defs).length) return defs;
    defs = {};
    const chunks = window.rspackChunk || window.webpackChunkclient_web || window.webpackChunkopen;
    let req = null;
    try { if (chunks && typeof chunks.push === "function") chunks.push([[Symbol("moggtify")], {}, (r) => { req = r; }]); } catch (e) { warn("modules", e); }
    if (!req || !req.m) return defs;
    const re = /\("([A-Za-z]\w*)","(query|mutation)","([0-9a-f]{64})"/g;
    for (const id of Object.keys(req.m)) {
      let src;
      try { src = Function.prototype.toString.call(req.m[id]); } catch (_) { continue; }
      if (src.indexOf('"query","') < 0 && src.indexOf('"mutation","') < 0) continue;
      for (const m of src.matchAll(re)) defs[m[1]] = { name: m[1], operation: m[2], sha256Hash: m[3], value: null };
    }
    return defs;
  }
  S.GraphQL = {
    get Definitions() { return definitions(); },
    Request(def, vars) {
      const load = service("GraphQLLoader");
      if (typeof load !== "function") return Promise.reject(new Error("GraphQL isn't ready"));
      return load(def, vars || {});
    },
  };

  /* ---- CosmosAsync: only the public Web API is needed ---- */

  async function web(method, url, body) {
    if (!/^https:\/\/api\.spotify\.com\//.test(url)) throw new Error("only api.spotify.com is available on the web");
    const rb = service("RequestBuilder");
    const token = rb && rb._accessToken;
    const r = await fetch(url, {
      method,
      headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: "Bearer " + token } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error("Web API " + r.status);
    return r.status === 204 ? null : r.json();
  }
  S.CosmosAsync = {
    get: (url) => web("GET", url),
    post: (url, body) => web("POST", url, body),
    put: (url, body) => web("PUT", url, body),
    del: (url, body) => web("DELETE", url, body),
  };

  /* ---- Menu: one button in the web player's top bar ---- */

  const items = [];
  const BTN_CSS = ".mogg-web-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;margin:0 8px 0 0;" +
    "border:0;border-radius:50%;background:var(--background-elevated-base,#1f1f1f);color:var(--text-base,#fff);cursor:pointer;" +
    "flex:none;transition:transform .12s ease,background-color .12s ease}" +
    ".mogg-web-btn:hover{transform:scale(1.06);background:var(--background-elevated-highlight,#2a2a2a)}" +
    ".mogg-web-btn:focus-visible{outline:2px solid var(--essential-bright-accent,#1ed760);outline-offset:2px}" +
    ".mogg-web-btn svg{width:16px;height:16px}" +
    ".mogg-web-btn.floating{position:fixed;top:12px;right:12px;z-index:9999}";
  function anchor() {
    return document.querySelector('[data-testid="user-widget-link"]') ||
      document.querySelector('[data-testid="login-button"]') ||
      document.querySelector('[data-testid="signup-button"]');
  }
  function place() {
    for (const it of items) {
      if (!it.node) {
        it.node = document.createElement("button");
        it.node.type = "button";
        it.node.className = "mogg-web-btn";
        it.node.title = it.name;
        it.node.setAttribute("aria-label", it.name);
        it.node.innerHTML = it.icon || "M";
        it.node.addEventListener("click", (e) => { e.preventDefault(); try { it.onClick(it); } catch (err) { warn("menu", err); } });
      }
      const a = anchor();
      if (a && a.parentElement) {
        if (it.node.nextElementSibling !== a) { it.node.classList.remove("floating"); a.parentElement.insertBefore(it.node, a); }
      } else if (!it.node.isConnected && document.body && Date.now() - started > 8000) {
        it.node.classList.add("floating"); // no top bar found: keep it reachable
        document.body.append(it.node);
      }
    }
  }
  const started = Date.now();
  let observer = null, queued = false;
  function watchTopbar() {
    if (observer || !document.body) return;
    if (!document.getElementById("mogg-web-css")) {
      const st = document.createElement("style");
      st.id = "mogg-web-css";
      st.textContent = BTN_CSS;
      document.head.append(st);
    }
    // React redraws the top bar now and then; put the button back.
    observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; place(); });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    place();
  }
  class MenuItem {
    constructor(name, isEnabled, onClick, icon) { this.name = String(name); this.isEnabled = !!isEnabled; this.onClick = onClick; this.icon = icon; }
    register() { if (!items.includes(this)) items.push(this); watchTopbar(); place(); }
    deregister() { const i = items.indexOf(this); if (i >= 0) items.splice(i, 1); if (this.node) this.node.remove(); }
  }
  S.Menu = { Item: MenuItem };

  // No custom apps on the web: the Moggtify hub opens as a dialog.
  S.Config = { custom_apps: [], extensions: [], current_theme: "" };
})();
