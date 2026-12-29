/*!
 * Moggtify for Spotify – runtime
 * Loaded by Spicetify as an extension. Draws the Moggtify page (its icon sits
 * in Spotify's top bar), runs the design engine, the player helpers, the
 * extras and the update notifier.
 */
(function () {
  "use strict";
  if (window.Moggtify) return;

  const VERSION = "__MOGG_VERSION__";
  const CFG = window.__MOGG_CONFIG || {};
  // Moggtify Web: a userscript on open.spotify.com, no Spicetify, no helper.
  const WEB = CFG.platform === "web";
  const EXTRAS = Array.isArray(window.__MOGG_EXTENSIONS) ? window.__MOGG_EXTENSIONS : [];
  const STATE_KEY = "moggtify:state";
  const SETTINGS_KEY = "moggtify:settings";
  const TAB_KEY = "moggtify:hub-tab";
  const BRAND = "#1ed760";
  // Spotify's own palette (Spicetify's colors.css) in design-schema form.
  const SPOTIFY_COLORS = {
    frame: "#000000", base: "#121212", highlight: "#242424", elevated: "#282828",
    elevatedHighlight: "#2a2a2a", text: "#ffffff", subdued: "#b3b3b3",
    accent: "#1ed760", accentText: "#000000", border: "#535353",
  };

  /* ------------------------------------------------------------------ */
  /* Utilities                                                           */
  /* ------------------------------------------------------------------ */

  const log = (...a) => console.log("%c moggtify ", "background:#1ed760;color:#02130a;border-radius:4px;font-weight:700", ...a);
  const warn = (...a) => console.warn("[moggtify]", ...a);
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const reducedMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; } };

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "html") node.innerHTML = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function createEmitter() {
    const map = new Map();
    return {
      on(evt, fn) {
        if (!map.has(evt)) map.set(evt, new Set());
        map.get(evt).add(fn);
        return () => map.get(evt).delete(fn);
      },
      emit(evt, data) {
        for (const fn of Array.from(map.get(evt) || [])) {
          try { fn(data); } catch (e) { warn("listener error", evt, e); }
        }
      },
      count(evt) { return map.has(evt) ? map.get(evt).size : 0; },
    };
  }
  const bus = createEmitter();

  function readJSON(key) { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (_) { return null; } }
  function writeJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} }

  /* ---- color math ---- */
  const Color = {
    valid(v) { return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || "").trim()); },
    parse(hex) {
      hex = String(hex || "").trim().replace("#", "");
      if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
      const n = parseInt(hex.slice(0, 6), 16);
      if (Number.isNaN(n)) return { r: 0, g: 0, b: 0 };
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    },
    hex({ r, g, b }) {
      const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
      return "#" + h(r) + h(g) + h(b);
    },
    norm(hex) { return Color.hex(Color.parse(hex)); },
    triple(hex) { const { r, g, b } = Color.parse(hex); return r + "," + g + "," + b; },
    mix(a, b, t) {
      const x = Color.parse(a), y = Color.parse(b);
      return Color.hex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
    },
    alpha(hex, a) { const { r, g, b } = Color.parse(hex); return `rgba(${r},${g},${b},${a})`; },
    luminance(hex) {
      const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const { r, g, b } = Color.parse(hex);
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    },
    readableOn(hex) { return Color.luminance(hex) > 0.36 ? "#0b0b0f" : "#ffffff"; },
    // WCAG contrast ratio between two colors (1 … 21).
    contrast(a, b) {
      const x = Color.luminance(a), y = Color.luminance(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    },
    hsl(hex) { return Color.rgbToHsl(Color.parse(hex)); },
    shiftHue(hex, turns) {
      const c = Color.hsl(hex);
      c.h = (((c.h + turns) % 1) + 1) % 1;
      return Color.hslToHex(c);
    },
    rgbToHsl({ r, g, b }) {
      r /= 255; g /= 255; b /= 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      let h = 0, s = 0; const l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        h /= 6;
      }
      return { h, s, l };
    },
    hslToHex({ h, s, l }) {
      const f = (p, q, t) => {
        if (t < 0) t += 1; if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      };
      let r, g, b;
      if (s === 0) r = g = b = l;
      else {
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
        r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3);
      }
      return Color.hex({ r: r * 255, g: g * 255, b: b * 255 });
    },
  };

  /* ------------------------------------------------------------------ */
  /* Icons                                                               */
  /* ------------------------------------------------------------------ */

  const P = (d, extra) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"${extra ? " " + extra : ""}>${d}</svg>`;
  const DOT = 'fill="currentColor" stroke="none"';
  const ICONS = {
    m: '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M3 9.7C7.6 6.4 13.8 6.2 19.6 9.1L18.3 11.3C13.4 8.9 8.4 9.1 4.4 11.6Z"/><path d="M4.5 13.5C8.5 10.9 13.5 10.8 18 13.2L16.8 15C13 13 9 13.1 5.8 15.1Z"/><path d="M6.4 16.9C9.5 15.1 13.1 15 16.4 16.8L15.4 18.2C12.7 16.8 9.8 16.9 7.5 18.2Z"/></svg>',
    designs: P(`<path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2a1.8 1.8 0 0 1 1.3-3.1h2.1c2.1 0 3.8-1.8 3.8-4 0-3.7-3.8-6.9-8.5-6.9z"/><circle cx="7.6" cy="11.4" r="1.2" ${DOT}/><circle cx="10.2" cy="7.5" r="1.2" ${DOT}/><circle cx="14.9" cy="7.6" r="1.2" ${DOT}/>`),
    extras: P('<path d="M11 3.5l1.9 5.2 5.1 1.8-5.1 1.9L11 17.6l-1.9-5.2L4 10.5l5.1-1.8z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'),
    installed: P('<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><path d="M17 13.8v6.4M13.8 17h6.4"/>'),
    about: P(`<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r="1.1" ${DOT}/>`),
    close: P('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', 'stroke-width="2.2"'),
    check: P('<path d="M5.5 12.5l4.3 4.3 8.7-9.6"/>', 'stroke-width="3"'),
    arrow: P('<path d="M5 12h13.5M13 6.5l5.5 5.5-5.5 5.5"/>', 'stroke-width="2.2"'),
    tip: P('<path d="M6.5 4.5v6.5a3 3 0 0 0 3 3h9.5"/><path d="M15 10l4 4-4 4"/>', 'stroke-width="2"'),
    plus: P('<path d="M12 5.5v13M5.5 12h13"/>', 'stroke-width="2.6"'),
    info: P(`<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r="1.1" ${DOT}/>`),
    external: P('<path d="M13.5 4.5h6v6M19.5 4.5 11 13"/><path d="M18 14.5v3.5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 18V8a1.5 1.5 0 0 1 1.5-1.5H10"/>'),
    wrench: P('<path d="M14.7 6.3a4 4 0 0 0 5 5L21 12.6a6 6 0 0 1-7.6 1.2L7 20.2a2 2 0 0 1-2.8-2.8l6.4-6.4A6 6 0 0 1 11.8 3.4l1.3 1.3a4 4 0 0 0 1.6 1.6z"/>'),
    flag: P('<path d="M6 20.5v-16h11.6l-2.4 4.1 2.4 4.1H6"/>'),
    studio: P('<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>'),
    copy: P('<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>'),
    dice: P(`<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.2" ${DOT}/><circle cx="15" cy="15" r="1.2" ${DOT}/><circle cx="15" cy="9" r="1.2" ${DOT}/><circle cx="9" cy="15" r="1.2" ${DOT}/>`),
    remix: P('<path d="M4 8h10a5 5 0 0 1 0 10h-2"/><path d="M8 4 4 8l4 4"/><path d="M12 15l-3 3 3 3"/>'),
    // catalog icons (CatalogItem.icon)
    expand: P('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    trash: P('<path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 1.8h7a2 2 0 0 0 2-1.8l1-12M9 7V4.5h6V7"/>'),
    shuffle: P('<path d="M16 4h4v4M4 18.5h2.6a4 4 0 0 0 3.3-1.7l4.2-6.1a4 4 0 0 1 3.3-1.7H20M20 4l-4.5 4.5M16 20h4v-4M20 20l-4.5-4.5M4 5.5h2.6a4 4 0 0 1 3 1.4"/>'),
    bookmark: P('<path d="M6.5 4h11a1 1 0 0 1 1 1v15.5l-6.5-4-6.5 4V5a1 1 0 0 1 1-1z"/>'),
    loop: P('<path d="M17 3.5l3 3-3 3"/><path d="M4 12v-1.5a4 4 0 0 1 4-4h12M7 20.5l-3-3 3-3"/><path d="M20 12v1.5a4 4 0 0 1-4 4H4"/>'),
    lyrics: P('<path d="M4.5 5.5h15M4.5 10h10M4.5 14.5h7"/><circle cx="17" cy="17" r="2.5"/><path d="M19.5 17V9.5"/>'),
    skip: P('<path d="M5 5v14l10-7z"/><path d="M19 5v14"/>'),
    keyboard: P('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>'),
    broadcast: P('<circle cx="12" cy="12" r="2"/><path d="M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 15.8a5.4 5.4 0 0 0 0-7.6M5.4 5.4a9.3 9.3 0 0 0 0 13.2M18.6 18.6a9.3 9.3 0 0 0 0-13.2"/>'),
    store: P('<path d="M4 9.5 5.5 4h13L20 9.5"/><path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0"/><path d="M5.5 12v7.5h13V12"/><path d="M10 19.5V15h4v4.5"/>'),
    sparkle: P('<path d="M12 3.5l1.9 5.2 5.1 1.8-5.1 1.9L12 17.6l-1.9-5.2L5 10.5l5.1-1.8z"/>'),
    chat: P('<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z"/>'),
    code: P('<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4"/>'),
    app: P('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 12h6M12 9v6"/>'),
    spark: P('<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/><circle cx="12" cy="12" r="3.2"/>'),
    layers: P('<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="m2.5 12.5 9.5 5 9.5-5"/><path d="m2.5 17 9.5 5 9.5-5" opacity=".5"/>'),
    volume: P('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>'),
    speed: P(`<path d="M5 18.5a9 9 0 1 1 14 0"/><path d="M12 13l4-4.6"/><circle cx="12" cy="13" r="1.4" ${DOT}/>`),
    broom: P('<path d="M14.5 3.5 20.5 9.5M12 6l6 6M10.5 7.5l6 6-3.5 7-9.5-9.5z"/><path d="m7 15 2 2"/>'),
    update: P('<path d="M12 4v10.5M7.5 10l4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/>', 'stroke-width="2.1"'),
    refresh: P('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>', 'stroke-width="2.1"'),
    download: P('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19h14"/>'),
    upload: P('<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 19h14"/>'),
    rocket: P('<path d="M12.5 15.5 8.5 11.5c1.6-4.3 4.7-7.2 10-7.5-.3 5.3-3.2 8.4-7.5 10z"/><path d="M9.5 12.5 6 12l2.5-3.5h3M11.5 14.5l.5 3.5 3.5-2.5v-3"/><path d="M6.5 15.5c-1.5.5-2 2-2 4 2 0 3.5-.5 4-2"/>'),
  };
  // 16px mark for Spotify's profile menu (only used while the Moggtify page
  // isn't registered yet, e.g. right after an update, before a restart).
  const ICON_MENU = '<svg role="img" height="16" width="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2a1.8 1.8 0 0 1 1.3-3.1h2.1c2.1 0 3.8-1.8 3.8-4 0-3.7-3.8-6.9-8.5-6.9z"/></svg>';

  /* ------------------------------------------------------------------ */
  /* State (lives in Spotify's localStorage, survives restarts)          */
  /* ------------------------------------------------------------------ */

  function isPassthrough(d) { return !d || !!d.passthrough || d.id === "spotify"; }

  const DESIGNS = (() => {
    const raw = Array.isArray(window.__MOGG_THEMES) ? window.__MOGG_THEMES : [];
    const list = raw.filter((d) => d && typeof d.id === "string" && d.id);
    const pass = list.filter(isPassthrough);
    if (!pass.length) pass.push({ id: "spotify", name: "Spotify", description: "Spotify's own colors, untouched.", passthrough: true, colors: SPOTIFY_COLORS });
    return pass.concat(list.filter((d) => !isPassthrough(d)));
  })();

  function colorsOf(d) {
    const c = Object.assign({}, SPOTIFY_COLORS);
    if (d && d.colors) for (const k of Object.keys(d.colors)) if (Color.valid(d.colors[k])) c[k] = d.colors[k];
    if (!(d && d.colors && Color.valid(d.colors.accentText))) c.accentText = Color.readableOn(c.accent);
    return c;
  }

  /* ---- flavors, effects and the design generator (Design Studio) ---- */

  const FLAVORS = ["flat", "glass", "aurora"];   // what sits behind the panels
  const EFFECTS = ["soft", "neon", "wash"];      // extras layered on top
  const COLOR_KEYS = ["frame", "base", "highlight", "elevated", "elevatedHighlight", "text", "subdued", "accent", "accentText", "border"];
  const MAX_CUSTOM = 24;

  const cleanName = (v, fallback) => {
    const s = String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 28);
    return s || fallback;
  };
  const cleanEffects = (v) => (Array.isArray(v) ? EFFECTS.filter((e) => v.includes(e)) : []);
  const cleanFlavor = (v) => (FLAVORS.includes(v) ? v : "flat");
  const cleanAurora = (v) => (Array.isArray(v) ? v.filter((c) => Color.valid(c)).slice(0, 3).map((c) => Color.norm(c)) : []);

  // Build a complete, readable dark palette from just a background tint and
  // an accent. Every result satisfies the same contrast rules the built-in
  // designs are validated against (tools/check-designs.mjs).
  function generateColors(bg, accent) {
    const b = Color.hsl(Color.valid(bg) ? bg : "#121212");
    const h = b.h, s = Math.min(b.s, 0.55), l = Math.max(0, Math.min(b.l, 0.105));
    const tone = (ds, dl) => Color.hslToHex({ h, s: Math.max(0, Math.min(1, s * ds)), l: Math.max(0, Math.min(1, l + dl)) });
    const c = {
      frame: Color.hslToHex({ h, s, l: l * 0.42 }),
      base: tone(1, 0),
      highlight: tone(0.9, 0.06),
      elevated: tone(0.9, 0.045),
      elevatedHighlight: tone(0.85, 0.1),
      border: tone(0.8, 0.105),
      text: Color.hslToHex({ h, s: Math.min(s, 0.3), l: 0.965 }),
    };
    // Secondary text: as soft as possible while staying readable on cards.
    let sl = 0.66;
    c.subdued = Color.hslToHex({ h, s: Math.min(s, 0.2), l: sl });
    while (Color.contrast(c.subdued, c.elevated) < 4.6 && sl < 0.95) { sl += 0.02; c.subdued = Color.hslToHex({ h, s: Math.min(s, 0.2), l: sl }); }
    // Accent: must stand out against the panels and carry readable text.
    // Only ever lighten it – that converges for every input (a near-white
    // accent contrasts with the dark panels and with dark ink).
    let a = Color.norm(Color.valid(accent) ? accent : BRAND), at = "";
    const inkFor = (x) => Color.hslToHex({ h: Color.hsl(x).h, s: 0.55, l: 0.07 });
    const textFor = (x) => {
      const ink = inkFor(x), wi = Color.contrast("#ffffff", x), ki = Color.contrast(ink, x);
      if (wi >= 4.6 && wi >= ki) return "#ffffff";
      return ki >= 4.6 ? ink : "";
    };
    for (let i = 0; i < 80; i++) {
      at = textFor(a);
      if (at && Color.contrast(a, c.base) >= 3.2 && Color.contrast(a, c.frame) >= 3.2) break;
      a = Color.mix(a, "#ffffff", 0.06);
    }
    if (!at) at = inkFor(a);
    c.accent = a; c.accentText = at;
    return c;
  }

  function sanitizeDesign(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = typeof raw.id === "string" && /^my-[a-z0-9]{1,24}$/.test(raw.id) ? raw.id : null;
    if (!id) return null;
    const src = raw.src && Color.valid(raw.src.bg) && Color.valid(raw.src.accent) ? { bg: Color.norm(raw.src.bg), accent: Color.norm(raw.src.accent) } : null;
    let colors = null;
    if (raw.colors && COLOR_KEYS.every((k) => Color.valid(raw.colors[k]))) {
      colors = {};
      for (const k of COLOR_KEYS) colors[k] = Color.norm(raw.colors[k]);
    } else if (src) colors = generateColors(src.bg, src.accent);
    if (!colors) return null;
    const d = { id, name: cleanName(raw.name, "My design"), description: "Made in the Design Studio.", colors, flavor: cleanFlavor(raw.flavor), effects: cleanEffects(raw.effects), custom: true };
    if (src) d.src = src;
    return d;
  }

  // The Studio's input: {name, bg, accent, flavor, effects} → a full design.
  function generateDesign(input, id) {
    const bg = Color.valid(input && input.bg) ? Color.norm(input.bg) : "#121212";
    const accent = Color.valid(input && input.accent) ? Color.norm(input.accent) : BRAND;
    return {
      id: id || "my-draft", name: cleanName(input && input.name, "My design"), description: "Made in the Design Studio.",
      colors: generateColors(bg, accent), flavor: cleanFlavor(input && input.flavor), effects: cleanEffects(input && input.effects),
      custom: true, src: { bg, accent },
    };
  }

  // Share codes: "mogg:" + base64url of the Studio input. Tiny and safe to
  // paste – decoding only ever yields validated colors and whitelisted flags.
  function encodeDesign(d) {
    if (!d || !d.src) return "";
    const payload = { v: 1, n: cleanName(d.name, "My design"), b: d.src.bg, a: d.src.accent, f: cleanFlavor(d.flavor), e: cleanEffects(d.effects) };
    try {
      return "mogg:" + btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch (_) { return ""; }
  }
  function decodeDesign(code) {
    const m = /^\s*mogg:([A-Za-z0-9_-]{8,600})\s*$/.exec(String(code || ""));
    if (!m) return null;
    try {
      const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
      const p = JSON.parse(decodeURIComponent(escape(atob(b64 + "===".slice((b64.length + 3) % 4)))));
      if (!p || p.v !== 1 || !Color.valid(p.b) || !Color.valid(p.a)) return null;
      return { name: cleanName(p.n, "Shared design"), bg: Color.norm(p.b), accent: Color.norm(p.a), flavor: cleanFlavor(p.f), effects: cleanEffects(p.e) };
    } catch (_) { return null; }
  }

  function loadState() {
    const s = readJSON(STATE_KEY);
    const st = { v: 2, design: typeof CFG.design === "string" && CFG.design ? CFG.design : DESIGNS[0].id, accent: "", extras: {}, custom: [] };
    if (s && s.v === 2) {
      if (typeof s.design === "string" && s.design) st.design = s.design;
      if (Color.valid(s.accent)) st.accent = s.accent;
      if (s.extras && typeof s.extras === "object") for (const k of Object.keys(s.extras)) st.extras[k] = !!s.extras[k];
      if (Array.isArray(s.custom)) {
        const seen = new Set();
        for (const raw of s.custom.slice(0, MAX_CUSTOM)) {
          const d = sanitizeDesign(raw);
          if (d && !seen.has(d.id)) { seen.add(d.id); st.custom.push(d); }
        }
      }
    }
    return st;
  }
  const state = loadState();
  const saveState = () => writeJSON(STATE_KEY, state);

  let settingsStore = readJSON(SETTINGS_KEY) || {};
  if (typeof settingsStore !== "object") settingsStore = {};
  const settings = {
    get(ns, key, fallback) {
      const v = settingsStore[ns] && settingsStore[ns][key];
      return v === undefined ? fallback : v;
    },
    set(ns, key, value) {
      (settingsStore[ns] = settingsStore[ns] || {})[key] = value;
      writeJSON(SETTINGS_KEY, settingsStore);
    },
  };

  /* ------------------------------------------------------------------ */
  /* Style manager – our <style> nodes stay last in <head>               */
  /* ------------------------------------------------------------------ */

  const styles = new Map();
  function setStyle(id, css) {
    let node = styles.get(id);
    if (!css) { if (node) { node.remove(); styles.delete(id); } return; }
    if (!node) {
      node = document.createElement("style");
      node.dataset.moggtify = id;
      styles.set(id, node);
    }
    if (node.textContent !== css) node.textContent = css;
    const head = document.head || document.documentElement;
    if (node.parentNode !== head) head.appendChild(node);
    stylesLast();
  }
  function stylesLast() {
    const head = document.head;
    if (!head || !styles.size) return;
    let foreign = null;
    for (let n = head.lastElementChild; n; n = n.previousElementSibling) {
      if (!(n.dataset && n.dataset.moggtify)) { foreign = n; break; }
    }
    const ours = Array.from(styles.values());
    const misplaced = ours.some((n) => n.parentNode !== head || (foreign && (foreign.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING)));
    if (misplaced) for (const n of ours) head.appendChild(n);
  }
  let headWatch = null;
  function watchHead() {
    if (headWatch || !document.head || typeof MutationObserver !== "function") return;
    let queued = false;
    headWatch = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => { queued = false; stylesLast(); });
    });
    headWatch.observe(document.head, { childList: true });
  }

  /* ------------------------------------------------------------------ */
  /* Design engine                                                       */
  /* ------------------------------------------------------------------ */
  // A design sets every --spice-* / --spice-rgb-* variable (exactly how
  // Spicetify themes work) plus encore overrides for the few colors Spotify
  // hardcodes. ":root:root" beats colors.css and Marketplace schemes, which
  // are injected into <body> after our <style>.

  let dynamicAccent = null;           // Vibe Glow
  const glassOwners = new Set();      // "design" (glass flavor) and "ambient"

  let previewDesign = null;           // Design Studio: live, unsaved
  const allDesigns = () => DESIGNS.concat(state.custom);
  function designById(id) { return DESIGNS.find((d) => d.id === id) || state.custom.find((d) => d.id === id) || null; }
  function currentDesign() { return previewDesign || designById(state.design) || DESIGNS[0]; }

  // What a design adds on top of its palette.
  function fxOf(d) {
    if (isPassthrough(d)) return { backdrop: "", soft: false, neon: false, wash: false };
    const eff = Array.isArray(d.effects) ? d.effects : [];
    return {
      backdrop: d.flavor === "glass" ? "cover" : d.flavor === "aurora" ? "aurora" : "",
      soft: d.flavor === "soft" || eff.includes("soft"),
      neon: eff.includes("neon"),
      wash: eff.includes("wash"),
    };
  }
  // The three aurora lights: the design's own, or derived from its accent.
  function auroraOf(d, c) {
    const own = d && Array.isArray(d.aurora) ? d.aurora.filter((x) => Color.valid(x)) : [];
    return [own[0] || c.accent, own[1] || Color.shiftHue(c.accent, 0.16), own[2] || Color.shiftHue(c.accent, -0.2)];
  }
  function accentOverride() {
    if (previewDesign) return ""; // the Studio shows a design exactly as it is made
    return dynamicAccent || (Color.valid(state.accent) ? state.accent : "");
  }

  function effectiveColors() {
    const c = colorsOf(currentDesign());
    const a = accentOverride();
    if (a) { c.accent = a; c.accentText = Color.readableOn(a); }
    return c;
  }

  function spiceVars(c) {
    return {
      main: c.base, sidebar: c.frame, player: c.frame, card: c.elevated,
      "main-elevated": c.highlight, highlight: c.highlight, "highlight-elevated": c.elevatedHighlight,
      shadow: "#000000", "selected-row": c.text,
      button: Color.mix(c.accent, "#000000", 0.12), "button-active": c.accent, "button-disabled": c.border,
      "tab-active": c.elevatedHighlight,
      notification: Color.valid(c.notification) ? c.notification : "#4687d6",
      "notification-error": Color.valid(c.notificationError) ? c.notificationError : "#e22134",
      misc: c.subdued, text: c.text, subtext: c.subdued,
    };
  }
  function varsBlock(map) {
    let s = "";
    for (const k of Object.keys(map)) s += `--spice-${k}:${Color.norm(map[k])};--spice-rgb-${k}:${Color.triple(map[k])};`;
    return s;
  }

  const ACCENT_SETS = ".encore-dark-theme .encore-bright-accent-set.encore-bright-accent-set,.encore-dark-theme .encore-positive-set.encore-positive-set";
  function accentSetCSS(a, at) {
    const hi = Color.mix(a, "#ffffff", 0.14), pr = Color.mix(a, "#000000", 0.16);
    const kids = ACCENT_SETS.split(",").map((s) => s + ">*").join(",");
    return `${ACCENT_SETS}{--background-base:var(--spice-button-active);--background-highlight:${hi};--background-press:${pr};` +
      `--background-elevated-base:${hi};--background-elevated-highlight:${hi};--background-elevated-press:${pr};` +
      `--background-tinted-base:var(--spice-button-active);--background-tinted-highlight:var(--spice-button-active);--background-tinted-press:var(--spice-button-active);` +
      `--text-base:${at};--text-subdued:${at};--text-bright-accent:${at};--text-negative:${at};--text-warning:${at};--text-positive:${at};--text-announcement:${at};` +
      `--essential-base:${at};--essential-subdued:${at};--essential-bright-accent:${at};--essential-negative:${at};--essential-warning:${at};--essential-positive:${at};--essential-announcement:${at};` +
      `--decorative-base:${at};--decorative-subdued:${pr}}${kids}{--parents-essential-base:${at}}`;
  }

  function paletteCSS(c, d) {
    const a = c.accent, at = c.accentText || Color.readableOn(a);
    const light = Color.luminance(c.base) > 0.45;
    const toward = light ? "#000000" : "#ffffff";
    const au = auroraOf(d, c);
    return `:root:root{${varsBlock(spiceVars(c))}--mogg-accent:${a};--mogg-accent-text:${at};--mogg-rgb-accent:${Color.triple(a)};--mogg-au1:${Color.norm(au[0])};--mogg-au2:${Color.norm(au[1])};--mogg-au3:${Color.norm(au[2])}}` +
      `.encore-dark-theme.encore-dark-theme,.encore-dark-theme .encore-base-set.encore-base-set{color-scheme:${light ? "light" : "dark"};` +
      `--background-base:var(--spice-main);--background-highlight:var(--spice-main-elevated);--background-press:var(--spice-sidebar);` +
      `--background-elevated-base:var(--spice-main-elevated);--background-elevated-highlight:var(--spice-highlight-elevated);--background-elevated-press:${Color.mix(c.elevated, light ? "#ffffff" : "#000000", 0.25)};` +
      `--background-tinted-base:rgba(var(--spice-rgb-text),.1);--background-tinted-highlight:rgba(var(--spice-rgb-text),.14);--background-tinted-press:rgba(var(--spice-rgb-text),.21);` +
      `--text-base:var(--spice-text);--text-subdued:var(--spice-subtext);--text-bright-accent:var(--spice-button-active);--text-positive:var(--spice-button-active);` +
      `--essential-base:var(--spice-text);--essential-subdued:${Color.mix(c.subdued, c.base, 0.35)};--essential-bright-accent:var(--spice-button-active);--essential-positive:var(--spice-button-active);` +
      `--decorative-base:var(--spice-text);--decorative-subdued:${c.border}}` +
      `.encore-dark-theme.encore-dark-theme>*,.encore-dark-theme .encore-base-set.encore-base-set>*{--parents-essential-base:var(--spice-text)}` +
      `.encore-dark-theme .encore-app-frame-set.encore-app-frame-set,.encore-dark-theme .encore-muted-accent-set.encore-muted-accent-set{` +
      `--background-base:var(--spice-sidebar);--background-highlight:${Color.mix(c.frame, toward, 0.08)};--background-press:${Color.mix(c.frame, toward, 0.17)};` +
      `--background-elevated-base:${Color.mix(c.frame, toward, 0.08)};--background-elevated-press:${Color.mix(c.frame, toward, 0.04)};` +
      `--text-subdued:${Color.mix(c.subdued, c.frame, 0.06)};--essential-subdued:${Color.mix(c.subdued, c.frame, 0.35)}}` +
      accentSetCSS(a, at) +
      `::selection{background:${Color.alpha(a, 0.32)}}`;
  }

  function accentOnlyCSS(a) {
    const at = Color.readableOn(a), btn = Color.mix(a, "#000000", 0.12);
    return `:root:root{--spice-button:${Color.norm(btn)};--spice-rgb-button:${Color.triple(btn)};--spice-button-active:${Color.norm(a)};--spice-rgb-button-active:${Color.triple(a)};` +
      `--mogg-accent:${a};--mogg-accent-text:${at};--mogg-rgb-accent:${Color.triple(a)}}` +
      `.encore-dark-theme.encore-dark-theme,.encore-dark-theme .encore-base-set.encore-base-set{--text-bright-accent:var(--spice-button-active);--essential-bright-accent:var(--spice-button-active);--text-positive:var(--spice-button-active);--essential-positive:var(--spice-button-active)}` +
      accentSetCSS(a, at) +
      `::selection{background:${Color.alpha(a, 0.32)}}`;
  }

  // "soft": larger radii, only on selectors verified in Spotify 1.3.10's CSS.
  const SOFT_CSS =
    'html.encore-layout-themes[data-mogg-fx~="soft"]{--encore-corner-radius-smaller:4px;--encore-corner-radius-base:6px;--encore-corner-radius-larger:10px;--encore-corner-radius-larger-2:12px;--encore-corner-radius-larger-3:22px;--card-image-radius:10px}' +
    'html[data-mogg-fx~="soft"] .Root__nav-bar,html[data-mogg-fx~="soft"] .Root__main-view,html[data-mogg-fx~="soft"] .main-yourLibraryX-entryPoints{border-radius:16px}' +
    'html[data-mogg-fx~="soft"] .main-trackList-trackListRow{border-radius:8px}';

  // "neon": the accent glows – a lit outline around the panels and a halo on
  // the play button. Only box-shadows on selectors verified in 1.3.10.
  const NEON = "rgba(var(--spice-rgb-button-active),";
  const NEON_CSS =
    `html[data-mogg-fx~="neon"] .Root__main-view,html[data-mogg-fx~="neon"] .main-yourLibraryX-entryPoints{box-shadow:0 0 0 1px ${NEON}.3),0 0 28px -6px ${NEON}.5)}` +
    `html[data-mogg-fx~="neon"] [data-testid="control-button-playpause"]{box-shadow:0 0 0 1px ${NEON}.55),0 0 22px 1px ${NEON}.6)}` +
    `html[data-mogg-fx~="neon"] .main-globalNav-searchInputContainer .main-topBar-searchBar{box-shadow:0 0 0 1px ${NEON}.24),0 0 20px -8px ${NEON}.5)}`;

  // "wash": a soft veil of the accent color over the panels.
  const WASH_CSS =
    `html[data-mogg-fx~="wash"] .main-yourLibraryX-entryPoints{background-image:linear-gradient(180deg,${NEON}.14),transparent 48%)}` +
    `html[data-mogg-fx~="wash"] .Root__main-view{background-image:linear-gradient(180deg,${NEON}.11),transparent 440px)}` +
    `html[data-mogg-fx~="wash"] .Root__now-playing-bar{background-image:linear-gradient(90deg,${NEON}.1),transparent 40%)}`;

  // "glass" (and the Ambient extra): the app frame turns transparent and the
  // panels translucent over a blurred cover-art backdrop. Spice variables stay
  // opaque on purpose – Spotify uses some of them inside mask-image gradients.
  const GLASS_CSS =
    "html[data-mogg-glass]{background-color:var(--spice-sidebar)!important}" +
    "html[data-mogg-glass] .Root__top-container,html[data-mogg-glass] .Root__globalNav,html[data-mogg-glass] .Root__now-playing-bar,html[data-mogg-glass] .Root__nav-bar{background-color:transparent!important}" +
    "html[data-mogg-glass].encore-dark-theme,html[data-mogg-glass].encore-dark-theme .encore-base-set{--background-base:rgba(var(--spice-rgb-main),.56)!important}" +
    ".mogg-backdrop{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden;background:radial-gradient(70% 60% at 14% 8%,rgba(var(--spice-rgb-button-active),.26),transparent 70%),radial-gradient(60% 60% at 92% 96%,rgba(var(--spice-rgb-button-active),.14),transparent 70%),var(--spice-sidebar)}" +
    ".mogg-backdrop>i{position:absolute;inset:-14%;background-position:center;background-size:cover;filter:blur(72px) saturate(1.45) brightness(.62);transform:scale(1.12);opacity:0;transition:opacity 1.2s ease}" +
    ".mogg-backdrop>i.on{opacity:1}" +
    ".mogg-backdrop::after{content:\"\";position:absolute;inset:0;background:linear-gradient(180deg,rgba(var(--spice-rgb-sidebar),.12),rgba(var(--spice-rgb-sidebar),.5))}" +
    // "aurora": three slow lights in the design's colors instead of cover art.
    ".mogg-backdrop>b{position:absolute;border-radius:50%;filter:blur(90px);opacity:0;transition:opacity 1.2s ease;will-change:transform}" +
    '.mogg-backdrop[data-kind="aurora"]>b{opacity:.5}' +
    '.mogg-backdrop[data-kind="aurora"]>i{opacity:0!important}' +
    ".mogg-backdrop>b:nth-of-type(1){width:62vw;height:62vw;left:-14vw;top:-26vw;background:var(--mogg-au1,#1ed760);animation:mogg-au1 28s ease-in-out infinite alternate}" +
    ".mogg-backdrop>b:nth-of-type(2){width:54vw;height:54vw;right:-16vw;top:6vh;background:var(--mogg-au2,#38bdf8);animation:mogg-au2 34s ease-in-out infinite alternate}" +
    ".mogg-backdrop>b:nth-of-type(3){width:58vw;height:58vw;left:22vw;bottom:-34vw;background:var(--mogg-au3,#a78bfa);animation:mogg-au3 40s ease-in-out infinite alternate}" +
    "@keyframes mogg-au1{to{transform:translate(16vw,12vh) scale(1.15)}}" +
    "@keyframes mogg-au2{to{transform:translate(-18vw,14vh) scale(.9)}}" +
    "@keyframes mogg-au3{to{transform:translate(-10vw,-16vh) scale(1.2)}}" +
    "@media (prefers-reduced-motion:reduce){.mogg-backdrop>i,.mogg-backdrop>b{transition:none;animation:none}}";

  // The accent is registered so it is Spotify's green wherever nothing sets it.
  // Vibe Glow glides from one accent to the next, but only on the parts that
  // are painted in it. A transition on the variables themselves restyles the
  // whole page for every frame, and each song change stutters.
  const ACCENT_ANIM_CSS =
    '@property --spice-button-active{syntax:"<color>";inherits:true;initial-value:#1ed760}' +
    '@property --spice-button{syntax:"<color>";inherits:true;initial-value:#1db954}' +
    ":root[data-mogg-anim] :is(.encore-bright-accent-set,.encore-positive-set){transition:background-color .6s ease}" +
    ":root[data-mogg-anim] :is(.encore-internal-color-text-bright-accent,.encore-internal-color-text-positive){transition:color .6s ease}";

  const backdrop = {
    node: null, url: "", front: 0,
    mount() {
      if (this.node || !document.body) return;
      this.node = el("div", { class: "mogg-backdrop", "aria-hidden": "true" }, el("i"), el("i"), el("b"), el("b"), el("b"));
      document.body.prepend(this.node);
      this.url = "";
      this.set(Player.data().cover);
    },
    unmount() { if (this.node) { this.node.remove(); this.node = null; this.url = ""; } },
    kind(k) { if (this.node && this.node.dataset.kind !== k) this.node.dataset.kind = k; },
    set(url) {
      if (!this.node || !url || url === this.url) return;
      this.url = url;
      const img = new Image();
      img.onload = () => {
        if (!this.node || this.url !== url) return;
        const layers = this.node.children;
        const next = layers[this.front ^ 1], prev = layers[this.front];
        next.style.backgroundImage = `url("${url.replace(/"/g, "%22")}")`;
        next.classList.add("on"); prev.classList.remove("on");
        this.front ^= 1;
      };
      img.src = url;
    },
  };

  let currentFx = { backdrop: "", soft: false, neon: false, wash: false };
  function renderFlavor() {
    const root = document.documentElement;
    const fx = currentFx;
    const glass = glassOwners.size > 0;
    let css = "";
    if (fx.soft) css += SOFT_CSS;
    if (fx.neon) css += NEON_CSS;
    if (fx.wash) css += WASH_CSS;
    if (glass) css += GLASS_CSS;
    setStyle("flavor", css);
    const tokens = ["soft", "neon", "wash"].filter((k) => fx[k]);
    if (tokens.length) root.setAttribute("data-mogg-fx", tokens.join(" ")); else root.removeAttribute("data-mogg-fx");
    if (glass) {
      root.setAttribute("data-mogg-glass", "");
      backdrop.mount();
      // The Ambient extra always shows cover art; otherwise the design decides.
      backdrop.kind(glassOwners.has("ambient") || fx.backdrop !== "aurora" ? "cover" : "aurora");
    } else { root.removeAttribute("data-mogg-glass"); backdrop.unmount(); }
  }

  function renderDesign() {
    const root = document.documentElement;
    const d = currentDesign();
    const pass = isPassthrough(d);
    const override = accentOverride();
    const c = effectiveColors();
    setStyle("design", pass ? (override ? accentOnlyCSS(override) : "") : paletteCSS(c, d));
    currentFx = fxOf(d);
    const flavor = pass ? "" : (currentFx.backdrop === "cover" ? "glass" : currentFx.backdrop === "aurora" ? "aurora" : currentFx.soft ? "soft" : "");
    if (flavor) root.setAttribute("data-mogg-flavor", flavor); else root.removeAttribute("data-mogg-flavor");
    if (currentFx.backdrop) glassOwners.add("design"); else glassOwners.delete("design");
    renderFlavor();
    if (pass) root.removeAttribute("data-mogg-design"); else root.setAttribute("data-mogg-design", d.id);
    bus.emit("designchange", { design: d, colors: c, accent: override });
    bus.emit("themechange", { theme: d, accent: override });
  }

  // Smooth cross-fade for user-initiated design switches. Spotify turns off
  // view-transition animations globally, so we re-enable them for ours.
  let booted = false;
  function crossfade(fn) {
    const root = document.documentElement;
    if (!booted || reducedMotion() || typeof document.startViewTransition !== "function" || root.hasAttribute("data-transition")) { fn(); return; }
    root.setAttribute("data-mogg-vt", "");
    let t = null;
    try { t = document.startViewTransition(fn); } catch (_) { root.removeAttribute("data-mogg-vt"); fn(); return; }
    const done = () => root.removeAttribute("data-mogg-vt");
    const quiet = () => {};
    // A skipped transition (hidden window, timeout) rejects these; the design
    // itself is applied either way, so there is nothing to report.
    if (t.ready && t.ready.catch) t.ready.catch(quiet);
    if (t.updateCallbackDone && t.updateCallbackDone.catch) t.updateCallbackDone.catch(quiet);
    t.finished.then(done, done);
  }

  const design = {
    list: allDesigns,
    custom: () => state.custom.slice(),
    fx: fxOf,
    generate: generateDesign,
    encode: encodeDesign,
    decode: decodeDesign,
    // Live-try a design without saving it (null ends the preview).
    preview(d) {
      const next = d && d.colors ? d : null;
      if (!next && !previewDesign) return;
      previewDesign = next;
      renderDesign();
    },
    isPreviewing: () => !!previewDesign,
    // Save a Studio design to "Your designs" and switch to it.
    save(d) {
      const keep = d && typeof d.id === "string" && d.id !== "my-draft" && /^my-[a-z0-9]{1,24}$/.test(d.id);
      const clean = sanitizeDesign(Object.assign({}, d, { id: keep ? d.id : "my-" + Date.now().toString(36) }));
      if (!clean) return null;
      const i = state.custom.findIndex((x) => x.id === clean.id);
      if (i >= 0) state.custom[i] = clean;
      else { if (state.custom.length >= MAX_CUSTOM) return null; state.custom.push(clean); }
      previewDesign = null;
      state.design = clean.id;
      state.accent = ""; // show the new design with its own accent
      saveState();
      crossfade(renderDesign);
      return clean;
    },
    remove(id) {
      const i = state.custom.findIndex((x) => x.id === id);
      if (i < 0) return false;
      state.custom.splice(i, 1);
      if (state.design === id) state.design = DESIGNS[0].id;
      saveState();
      renderDesign();
      return true;
    },
    get: designById,
    current: currentDesign,
    colors: effectiveColors,
    colorsOf,
    isPassthrough,
    accent: () => (Color.valid(state.accent) ? state.accent : ""),
    set(id, opts) {
      const d = designById(id);
      if (!d) return false;
      if (d.id === state.design && designById(state.design) && !previewDesign) return true;
      previewDesign = null;
      state.design = d.id; saveState();
      if (opts && opts.animate === false) renderDesign(); else crossfade(renderDesign);
      return true;
    },
    setAccent(hex, opts) {
      const v = Color.valid(hex) ? Color.norm(hex) : "";
      state.accent = v;
      if (!opts || opts.persist !== false) saveState();
      renderDesign();
    },
    setDynamicAccent(hex) {
      const v = Color.valid(hex) ? Color.norm(hex) : null;
      if (v === dynamicAccent) return;
      dynamicAccent = v;
      const root = document.documentElement;
      if (booted && !reducedMotion()) {
        root.setAttribute("data-mogg-anim", "");
        clearTimeout(design._animT);
        design._animT = setTimeout(() => root.removeAttribute("data-mogg-anim"), 700);
      }
      renderDesign();
      bus.emit("accentchange", v);
    },
    glass(owner, on) {
      const before = glassOwners.size;
      if (on) glassOwners.add(String(owner)); else glassOwners.delete(String(owner));
      if (glassOwners.size !== before || String(owner) === "ambient") renderFlavor();
    },
    isGlass: () => glassOwners.size > 0,
    css: (d) => (isPassthrough(d) ? "" : paletteCSS(colorsOf(d), d)),
  };
  // Legacy names used by older extras.
  const themeApi = Object.assign({}, design);

  /* ------------------------------------------------------------------ */
  /* Webpack / Platform access                                           */
  /* ------------------------------------------------------------------ */

  const webpack = {
    require: null,
    _cache: new Map(),
    ready() { return !!this.require; },
    find(filter, { all = false } = {}) {
      const req = this.require;
      if (!req || !req.m) return all ? [] : null;
      const hits = [];
      for (const id of Object.keys(req.m)) {
        let exp;
        try { exp = req(id); } catch (_) { continue; }
        if (!exp) continue;
        const candidates = [exp];
        if (typeof exp === "object") for (const k in exp) { try { candidates.push(exp[k]); } catch (_) {} }
        for (const c of candidates) {
          try { if (c && filter(c)) { if (!all) return c; hits.push(c); } } catch (_) {}
        }
      }
      return all ? hits : null;
    },
    cached(name, filter) {
      if (this._cache.has(name)) return this._cache.get(name);
      const v = this.find(filter);
      if (v) this._cache.set(name, v);
      return v;
    },
  };
  for (const g of ["rspackChunk", "webpackChunkclient_web"]) {
    try { (self[g] = self[g] || []).push([[Symbol("moggtify")], {}, (r) => { if (!webpack.require) webpack.require = r; }]); } catch (_) {}
  }

  let Platform = null;
  const spice = () => window.Spicetify || null;
  async function discoverPlatform() {
    for (let i = 0; i < 120 && !Platform; i++) {
      const S = spice();
      if (S && S.Platform && (S.Platform.PlayerAPI || typeof S.Platform.getPlayerAPI === "function")) Platform = S.Platform;
      if (Platform) break;
      await sleep(500);
    }
    if (Platform) { M.Platform = Platform; bus.emit("platform", Platform); }
  }
  const playerAPI = () => {
    if (!Platform) return null;
    try { return typeof Platform.getPlayerAPI === "function" ? Platform.getPlayerAPI() : Platform.PlayerAPI || null; } catch (_) { return null; }
  };
  const playbackAPI = () => {
    if (!Platform) return null;
    try { return typeof Platform.getPlaybackAPI === "function" ? Platform.getPlaybackAPI() : Platform.PlaybackAPI || null; } catch (_) { return null; }
  };

  /* ------------------------------------------------------------------ */
  /* Player – Spicetify.Player first, DOM data-testids as the fallback   */
  /* ------------------------------------------------------------------ */

  const SEL = {
    widget: '[data-testid^="now-playing-widget"]', // "-v2" these days
    title: '[data-testid="context-item-info-title"]',
    subtitles: '[data-testid="context-item-info-subtitles"]',
    artist: '[data-testid="context-item-info-artist"]',
    playpause: '[data-testid="control-button-playpause"]',
    next: '[data-testid="control-button-skip-forward"]',
    prev: '[data-testid="control-button-skip-back"]',
    position: '[data-testid="playback-position"]',
    duration: '[data-testid="playback-duration"]',
    volume: '[data-testid="volume-bar"] input[type="range"]',
    nowPlayingBar: '[data-testid="now-playing-bar"]',
    cover: '[data-testid="cover-art-image"]',
  };

  const parseTime = (s) => {
    if (!s) return 0;
    return String(s).trim().split(":").reduce((acc, p) => acc * 60 + (parseInt(p, 10) || 0), 0) * 1000;
  };
  function toHttpImage(url) {
    if (!url) return "";
    const m = /^spotify:image:([a-f0-9]+)$/i.exec(url);
    return m ? "https://i.scdn.co/image/" + m[1] : url;
  }
  // i.scdn.co sizes: 4851 = 64px, 1e02 = 300px, b273 = 640px
  const upscaleCover = (url) => (url ? url.replace(/ab67616d0000(4851|1e02)/, "ab67616d0000b273") : "");
  const largest = (imgs) => (imgs || []).slice().sort((a, b) => (b.width || b.height || 0) - (a.width || a.height || 0))[0];

  const spicePlayer = () => { const S = spice(); return S && S.Player ? S.Player : null; };

  function fromSpicetify(SP) {
    const d = SP.data;
    if (!d || !d.item) return null;
    const it = d.item, md = it.metadata || {};
    const artists = Array.isArray(it.artists) && it.artists.length ? it.artists.map((a) => a && a.name).filter(Boolean).join(", ") : "";
    let cover = md.image_xlarge_url || md.image_large_url || md.image_url || "";
    if (!cover) { const img = largest(it.images || (it.album && it.album.images)); cover = img ? img.url : ""; }
    let position = 0;
    try { position = typeof SP.getProgress === "function" ? SP.getProgress() : 0; } catch (_) {}
    if (!position && typeof d.positionAsOfTimestamp === "number") position = d.positionAsOfTimestamp + (d.isPaused ? 0 : Date.now() - (d.timestamp || Date.now()));
    return {
      title: it.name || md.title || "",
      artist: artists || md.artist_name || "",
      album: md.album_title || (it.album && it.album.name) || "",
      cover: toHttpImage(cover),
      isPlaying: !d.isPaused,
      position: Math.max(0, position || 0),
      duration: (it.duration && it.duration.milliseconds) || d.duration || parseInt(md.duration, 10) || 0,
      uri: it.uri || "",
    };
  }

  function readPlatform() {
    const api = playerAPI();
    if (!api || typeof api.getState !== "function") return null;
    try {
      const s = api.getState();
      if (!s || !s.item) return null;
      const it = s.item;
      const img = largest(it.images || (it.metadata && [{ url: it.metadata.image_xlarge_url || it.metadata.image_large_url || it.metadata.image_url }]));
      const elapsed = s.isPaused ? 0 : Date.now() - (s.timestamp || Date.now());
      return {
        title: it.name || "",
        artist: (it.artists || []).map((a) => a.name).join(", "),
        album: (it.album && it.album.name) || "",
        cover: img ? toHttpImage(img.url) : "",
        isPlaying: !s.isPaused,
        position: Math.max(0, (s.positionAsOfTimestamp || 0) + elapsed),
        duration: (it.duration && it.duration.milliseconds) || 0,
        uri: it.uri || "",
      };
    } catch (_) { return null; }
  }

  function readDom() {
    const w = $(SEL.widget);
    const title = ($(SEL.title) || {}).textContent || "";
    const artists = $$(SEL.artist);
    const artist = artists.length ? artists.map((a) => a.textContent.trim()).join(", ") : (($(SEL.subtitles) || {}).textContent || "").trim();
    const img = w && (w.querySelector('img[data-testid="cover-art-image"]') || w.querySelector("img"));
    const pp = $(SEL.playpause);
    const label = (pp && pp.getAttribute("aria-label")) || "";
    return {
      title: title.trim(), artist, album: "",
      cover: upscaleCover(img ? img.currentSrc || img.src : ""),
      isPlaying: /paus/i.test(label),
      position: parseTime(($(SEL.position) || {}).textContent),
      duration: parseTime(($(SEL.duration) || {}).textContent),
      uri: "",
    };
  }

  function clickDom(sel) { const b = $(sel); if (b && !b.disabled) { b.click(); return true; } return false; }
  function setRangeValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const tryCall = (fn) => { try { fn(); return true; } catch (_) { return false; } };

  const Player = {
    data() {
      const SP = spicePlayer();
      let d = null;
      if (SP && SP.data) { try { d = fromSpicetify(SP); } catch (_) { d = null; } }
      if (!d) d = readPlatform();
      if (!d) return readDom();
      if (!d.cover) { const dom = readDom(); if (dom.cover) d.cover = dom.cover; }
      return d;
    },
    toggle() {
      const SP = spicePlayer();
      if (SP && typeof SP.togglePlay === "function" && tryCall(() => SP.togglePlay())) return;
      const api = playerAPI();
      if (api && tryCall(() => (api.getState().isPaused ? api.resume() : api.pause()))) return;
      clickDom(SEL.playpause);
    },
    next() {
      const SP = spicePlayer();
      if (SP && typeof SP.next === "function" && tryCall(() => SP.next())) return;
      const api = playerAPI();
      if (api && tryCall(() => api.skipToNext())) return;
      clickDom(SEL.next);
    },
    prev() {
      const SP = spicePlayer();
      if (SP && typeof SP.back === "function" && tryCall(() => SP.back())) return;
      const api = playerAPI();
      if (api && tryCall(() => api.skipToPrevious())) return;
      clickDom(SEL.prev);
    },
    seek(ms) {
      const SP = spicePlayer();
      if (SP && typeof SP.seek === "function" && tryCall(() => SP.seek(ms))) return;
      const api = playerAPI();
      if (api) tryCall(() => api.seekTo(ms));
    },
    getVolume() {
      const SP = spicePlayer();
      try { if (SP && typeof SP.getVolume === "function") { const v = SP.getVolume(); if (typeof v === "number" && !Number.isNaN(v)) return v; } } catch (_) {}
      try { const pb = playbackAPI(); if (pb) { const v = typeof pb.getVolume === "function" ? pb.getVolume() : pb._volume; if (typeof v === "number") return v; } } catch (_) {}
      const input = $(SEL.volume);
      if (!input) return null;
      return parseFloat(input.value) / (parseFloat(input.max) || 1);
    },
    setVolume(v) {
      v = Math.max(0, Math.min(1, v));
      const SP = spicePlayer();
      if (SP && typeof SP.setVolume === "function" && tryCall(() => SP.setVolume(v))) return;
      const pb = playbackAPI();
      if (pb && typeof pb.setVolume === "function" && tryCall(() => pb.setVolume(v))) return;
      const input = $(SEL.volume);
      if (input) setRangeValue(input, v * (parseFloat(input.max) || 1));
    },
  };

  let lastKey = "";
  let lastPlaying = null;
  let lastData = null;
  function checkPlayer() {
    const d = Player.data();
    lastData = d;
    const key = d.uri || d.title + "|" + d.artist;
    if (d.title && key !== lastKey) { lastKey = key; bus.emit("songchange", d); }
    if (d.title && d.isPlaying !== lastPlaying) { lastPlaying = d.isPlaying; bus.emit("playpause", d); }
    bus.emit("tick", d);
    if (backdrop.node && d.cover) backdrop.set(d.cover);
    return d;
  }
  // Apply the design right away – this still runs before Spotify's UI paints.
  setStyle("anim", ACCENT_ANIM_CSS);
  renderDesign();

  let playerEvents = false;
  async function bindSpicetifyPlayer() {
    for (let i = 0; i < 200; i++) {
      const SP = spicePlayer();
      if (SP && typeof SP.addEventListener === "function") {
        try {
          SP.addEventListener("songchange", () => setTimeout(checkPlayer, 0));
          SP.addEventListener("onplaypause", () => setTimeout(checkPlayer, 0));
          playerEvents = true;
        } catch (e) { warn("player events", e); }
        return;
      }
      await sleep(300);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Hotkeys                                                             */
  /* ------------------------------------------------------------------ */

  const hotkeys = [];
  const normalizeCombo = (combo) => combo.toLowerCase().split("+").map((s) => s.trim()).sort().join("+");
  function comboOf(e) {
    const parts = [];
    if (e.ctrlKey) parts.push("ctrl");
    if (e.shiftKey) parts.push("shift");
    if (e.altKey) parts.push("alt");
    if (e.metaKey) parts.push("meta");
    const k = String(e.key || "").toLowerCase();
    if (!["control", "shift", "alt", "meta"].includes(k)) parts.push(k === " " ? "space" : k);
    return parts.sort().join("+");
  }
  function hotkey(combo, fn, { allowInInputs = false } = {}) {
    const entry = { combo: normalizeCombo(combo), fn, allowInInputs };
    hotkeys.push(entry);
    return () => { const i = hotkeys.indexOf(entry); if (i >= 0) hotkeys.splice(i, 1); };
  }
  window.addEventListener("keydown", (e) => {
    if (!e.key) return;
    const c = comboOf(e);
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || ""));
    for (const h of hotkeys.slice().reverse()) {
      if (h.combo !== c) continue;
      if (typing && !h.allowInInputs) continue;
      let handled = true;
      try { handled = h.fn(e) !== false; } catch (err) { warn("hotkey", err); }
      if (handled) { e.preventDefault(); e.stopPropagation(); return; }
    }
  }, true);

  /* ------------------------------------------------------------------ */
  /* Toast                                                               */
  /* ------------------------------------------------------------------ */

  // With an action ({ label, run }) it gets a button. Gives back how to close it.
  let toastWrap = null;
  function toast(message, ms = 2400, action = null) {
    const S = spice(), none = () => {};
    if (!action && S && typeof S.showNotification === "function" && tryCall(() => S.showNotification(String(message), false, ms))) return none;
    if (!document.body) return none;
    if (!toastWrap || !toastWrap.isConnected) {
      setStyle("toast", TOAST_CSS);
      toastWrap = el("div", { class: "mogg-ui mogg-toast-wrap", role: "status", "aria-live": "polite" });
      document.body.appendChild(toastWrap);
    }
    const t = el("div", { class: "mogg-toast" + (action ? " act" : "") }, el("span", null, String(message)),
      action && el("button", { type: "button", onclick: () => { close(); action.run(); } }, action.label));
    const close = () => { clearTimeout(timer); t.classList.add("out"); setTimeout(() => t.remove(), 220); };
    const timer = setTimeout(close, ms);
    toastWrap.appendChild(t);
    return close;
  }

  /* ------------------------------------------------------------------ */
  /* Extras (Moggtify's own add-ons)                                     */
  /* ------------------------------------------------------------------ */

  const registry = new Map(); // id -> { def, running, ctx }
  let started = false;

  function makeContext(id) {
    const disposers = [];
    return {
      id,
      M,
      Player,
      settings: { get: (k, f) => settings.get(id, k, f), set: (k, v) => settings.set(id, k, v) },
      on(evt, fn) { const off = bus.on(evt, fn); disposers.push(off); return off; },
      hotkey(combo, fn, opts) { const off = hotkey(combo, fn, opts); disposers.push(off); return off; },
      style(css) { setStyle("ext:" + id, css); disposers.push(() => setStyle("ext:" + id, "")); },
      interval(fn, ms) { const h = setInterval(fn, ms); disposers.push(() => clearInterval(h)); return h; },
      onDispose(fn) { disposers.push(fn); },
      _dispose() { while (disposers.length) { try { disposers.pop()(); } catch (e) { warn(e); } } },
    };
  }
  function startExt(entry) {
    if (entry.running) return;
    const ctx = makeContext(entry.def.id);
    try {
      const ret = entry.def.start && entry.def.start(ctx);
      if (typeof ret === "function") ctx.onDispose(ret);
      entry.ctx = ctx; entry.running = true;
    } catch (e) { warn("extra", entry.def.id, "failed to start", e); ctx._dispose(); }
  }
  function stopExt(entry) {
    if (!entry.running) return;
    try { if (entry.def.stop) entry.def.stop(); } catch (e) { warn(e); }
    if (entry.ctx) entry.ctx._dispose();
    entry.ctx = null; entry.running = false;
  }
  function isEnabled(id) {
    if (has(state.extras, id)) return !!state.extras[id];
    if (CFG.extras && has(CFG.extras, id)) return !!CFG.extras[id];
    const meta = EXTRAS.find((m) => m.id === id);
    return meta ? !!meta.default : true; // unknown (custom) extras default on
  }
  function setExtraEnabled(id, on) {
    state.extras[id] = !!on; saveState();
    const entry = registry.get(id);
    if (entry && started) (on ? startExt : stopExt)(entry);
    bus.emit("extrachange", { id, on: !!on });
  }
  function extension(def) {
    if (!def || !def.id) throw new Error("extension needs an id");
    if (registry.has(def.id)) stopExt(registry.get(def.id));
    const entry = { def, running: false, ctx: null };
    registry.set(def.id, entry);
    if (started && isEnabled(def.id)) startExt(entry);
    return entry;
  }

  /* ------------------------------------------------------------------ */
  /* Navigation – the Moggtify page and its icon in the top bar         */
  /* ------------------------------------------------------------------ */
  // The loader registers a tiny custom app ("moggtify"), so Spotify shows a
  // Moggtify icon in its top bar and gives us a route. The app only calls M.page.mount(); everything is drawn here. When
  // the app isn't registered yet (right after an update, before Spotify has
  // restarted) the same view opens as a dialog instead.

  const PAGE = typeof CFG.page === "string" && /^\/[a-z0-9-]+$/.test(CFG.page) ? CFG.page : "/moggtify";
  const history = () => { const S = spice(); return (S && S.Platform && S.Platform.History) || null; };
  function navigate(path) {
    const H = history();
    return !!(H && typeof H.push === "function" && tryCall(() => H.push(path)));
  }
  // On our way there already, for example through an invite link.
  const onPage = () => { const H = history(); return ((H && H.location && H.location.pathname) || "") === PAGE; };
  let pageSeen = false;
  function pageAvailable() {
    if (pageSeen) return true;
    const S = spice();
    const apps = S && S.Config && S.Config.custom_apps;
    return Array.isArray(apps) && apps.includes(PAGE.slice(1)) && !!history();
  }

  // The Marketplace opens in the Hub's Marketplace tab, so its own icon in
  // the top bar is one icon too many: it goes. The Marketplace stays
  // installed and /marketplace still works. Spicetify labels the icon with
  // the Marketplace's name in Spotify's language (English or Russian so far);
  // the next time the top bar redraws, the icon isn't even made.
  const MARKET_NAMES = ["Marketplace", "Маркетплейс"];
  const NAV_CSS = MARKET_NAMES.map((n) => '.custom-navlink[aria-label="' + n + '"],.main-yourLibraryX-navItem:has(.main-yourLibraryX-navLink[aria-label="' + n + '"])').join(",") + "{display:none!important}";
  function hideMarketIcon() {
    if (WEB) return;
    setStyle("nav", NAV_CSS);
    const S = spice();
    const draw = S && S._renderNavLinks;
    if (typeof draw !== "function" || draw.moggtify) return;
    const without = function (apps, ...rest) {
      return draw.call(this, Array.isArray(apps) ? apps.filter((a) => a !== "marketplace") : apps, ...rest);
    };
    without.moggtify = true;
    S._renderNavLinks = without;
  }

  // Fallback entry in the profile menu, only while the page isn't there.
  let menuDone = false;
  function ensureMenuEntry() {
    if (menuDone || pageAvailable()) { menuDone = true; return; }
    const S = spice();
    if (!S || !S.Menu || typeof S.Menu.Item !== "function") return;
    menuDone = true;
    try { new S.Menu.Item("Moggtify", false, () => hub.open(), ICON_MENU).register(); } catch (e) { warn("menu", e); }
  }

  /* ------------------------------------------------------------------ */
  /* The Moggtify Hub                                                    */
  /* ------------------------------------------------------------------ */

  const ACCENTS = [
    ["Spotify green", "#1ed760"], ["Mint", "#6ff0a3"], ["Sky", "#38bdf8"], ["Violet", "#a78bfa"],
    ["Pink", "#f472b6"], ["Ember", "#ff7a45"], ["Gold", "#f5c451"], ["Cherry", "#f43f5e"], ["White", "#ffffff"],
  ];

  const BG_PRESETS = [
    ["Graphite", "#121212"], ["Void", "#000000"], ["Midnight", "#0b1020"], ["Ocean", "#06161a"],
    ["Forest", "#0c160d"], ["Plum", "#170f20"], ["Wine", "#1c0c10"], ["Espresso", "#19110b"],
  ];

  function designPreview(d, big) {
    const c = colorsOf(d), fx = fxOf(d);
    const veil = !!fx.backdrop;
    const au = auroraOf(d, c);
    const fxbg = fx.backdrop === "aurora"
      ? `radial-gradient(circle at 16% 12%,${Color.alpha(au[0], 0.75)},transparent 50%),radial-gradient(circle at 90% 34%,${Color.alpha(au[1], 0.65)},transparent 52%),radial-gradient(circle at 46% 104%,${Color.alpha(au[2], 0.65)},transparent 56%)`
      : fx.backdrop === "cover"
        ? `radial-gradient(circle at 22% 18%,${Color.alpha(c.accent, 0.65)},transparent 52%),radial-gradient(circle at 86% 88%,${Color.alpha(Color.mix(c.accent, "#ffffff", 0.35), 0.45)},transparent 55%)`
        : "none";
    const vars = {
      "--f": c.frame, "--b": veil ? Color.alpha(c.base, 0.5) : c.base, "--h": c.highlight, "--e": c.elevated,
      "--t": c.text, "--s": c.subdued, "--a": c.accent, "--an": Color.alpha(c.accent, 0.5),
      "--g": Color.mix(c.base, c.accent, fx.wash ? 0.55 : 0.34), "--r": fx.soft ? "7px" : "3px", "--fx": fxbg,
    };
    const cls = "mogg-pv" + (veil ? " glass" : "") + (fx.soft ? " soft" : "") + (fx.neon ? " neon" : "") + (big ? " xl" : "");
    const row = () => el("i", { class: "pv-row" }, el("i"), el("i"));
    return el("span", { class: cls, style: Object.entries(vars).map(([k, v]) => k + ":" + v).join(";"), "aria-hidden": "true" },
      el("i", { class: "pv-top" }, el("i", { class: "pv-search" }), el("i", { class: "pv-av" })),
      el("i", { class: "pv-lib" }, row(), row(), row(), row()),
      el("i", { class: "pv-main" }, el("i", { class: "pv-title" }), el("i", { class: "pv-cards" }, el("i"), el("i"), el("i"))),
      el("i", { class: "pv-bar" }, el("i", { class: "pv-cov" }), el("i", { class: "pv-prog" }, el("i")), el("i", { class: "pv-play" })));
  }

  // At most two tags: whose it is / what makes it special.
  function designTags(d) {
    if (isPassthrough(d)) return [el("span", { class: "mogg-tag" }, "Default")];
    const fx = fxOf(d), tags = [];
    if (d.custom) tags.push(el("span", { class: "mogg-tag yours" }, "Yours"));
    const kind = fx.backdrop === "aurora" ? "Aurora" : fx.backdrop === "cover" ? "Glass" : fx.neon ? "Neon" : fx.wash ? "Wash" : fx.soft ? "Soft" : "";
    if (kind) tags.push(el("span", { class: "mogg-tag" }, kind));
    return tags;
  }

  const FILTERS = [
    ["all", "All", () => true],
    ["calm", "Calm", (d) => { const f = fxOf(d); return !f.backdrop && !f.neon; }],
    ["glass", "Glass", (d) => fxOf(d).backdrop === "cover"],
    ["aurora", "Aurora", (d) => fxOf(d).backdrop === "aurora"],
    ["neon", "Neon", (d) => fxOf(d).neon],
    ["yours", "Yours", (d) => !!d.custom],
  ];

  function copyText(text) {
    const S = spice();
    try { if (S && S.Platform && S.Platform.ClipboardAPI && typeof S.Platform.ClipboardAPI.copy === "function") { S.Platform.ClipboardAPI.copy(text); return true; } } catch (_) {}
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).catch(() => {}); return true; } } catch (_) {}
    try {
      const ta = el("textarea", { style: { position: "fixed", opacity: "0" } });
      ta.value = text; document.body.append(ta); ta.select();
      const ok = document.execCommand("copy"); ta.remove();
      return ok;
    } catch (_) { return false; }
  }

  function renderDesignsTab() {
    let filter = settings.get("hub", "filter", "all");
    if (!FILTERS.some((f) => f[0] === filter)) filter = "all";
    const cards = new Map();
    const grid = el("div", { class: "mogg-designs" });
    const filterRow = el("div", { class: "mogg-filters", role: "group", "aria-label": "Filter designs" });
    const empty = el("p", { class: "mogg-empty", hidden: true }, "Nothing here yet. Make your first design in the Studio.");

    function buildFilters() {
      filterRow.textContent = "";
      for (const [id, label] of FILTERS) {
        if (id === "yours" && !state.custom.length && filter !== "yours") continue;
        filterRow.append(el("button", { type: "button", class: "mogg-chip", "aria-pressed": String(filter === id), onclick: () => { filter = id; settings.set("hub", "filter", id); buildFilters(); buildGrid(); update(); } }, label));
      }
    }
    function buildGrid() {
      grid.textContent = "";
      cards.clear();
      const test = (FILTERS.find((f) => f[0] === filter) || FILTERS[0])[2];
      const list = allDesigns().filter((d) => test(d));
      for (const d of list) {
        const btn = el("button", { type: "button", class: "mogg-design", "aria-pressed": "false", title: d.description || d.name || d.id, onclick: () => design.set(d.id) },
          designPreview(d),
          el("span", { class: "mogg-design-meta" },
            el("span", { class: "nm" }, el("span", { class: "label" }, d.name || d.id), designTags(d)),
            el("span", { class: "ds" }, d.description || "")),
          el("span", { class: "mogg-check", html: ICONS.check }));
        cards.set(d.id, btn);
        const wrap = el("div", { class: "mogg-design-wrap" }, btn);
        if (d.custom) {
          wrap.append(el("button", { type: "button", class: "mogg-design-del", "aria-label": "Delete " + (d.name || "design"), title: "Delete this design", html: ICONS.trash,
            onclick: () => { if (design.remove(d.id)) { toast("Deleted “" + (d.name || "design") + "”"); buildFilters(); buildGrid(); update(); } } }));
        }
        grid.append(wrap);
      }
      empty.hidden = list.length > 0;
    }

    const swatches = new Map();
    const defDot = el("i");
    const defBtn = el("button", { type: "button", class: "mogg-sw-default", "aria-pressed": "true", onclick: () => design.setAccent("") }, defDot, "Design default");
    const row = el("div", { class: "mogg-swatches", role: "group", "aria-label": "Accent color" }, defBtn, el("span", { class: "mogg-sep", "aria-hidden": "true" }));
    for (const [name, hex] of ACCENTS) {
      const b = el("button", { type: "button", class: "mogg-sw", style: "--c:" + hex, title: name, "aria-label": name + " accent", "aria-pressed": "false", onclick: () => design.setAccent(hex) });
      swatches.set(hex, b);
      row.append(b);
    }
    const picker = el("input", { type: "color", "aria-label": "Custom accent color", value: "#1ed760" });
    picker.addEventListener("input", () => design.setAccent(picker.value, { persist: false }));
    picker.addEventListener("change", () => design.setAccent(picker.value));
    const custom = el("span", { class: "mogg-sw custom", title: "Custom color" }, picker, el("span", { class: "plus", html: ICONS.plus }));
    row.append(custom);
    const vibeNote = el("p", { class: "mogg-inline-note" });

    const node = el("div", null,
      filterRow, grid, empty,
      el("div", { class: "mogg-hero", style: "margin-top:22px" },
        el("span", { class: "mogg-hero-ico", html: ICONS.studio }),
        el("div", { class: "txt" }, el("h3", null, "Make your own"), el("p", null, "Pick a background and an accent – the Studio builds the rest, readable by design.")),
        el("button", { type: "button", class: "mogg-btn primary", onclick: () => hub.select("studio", { focus: true }) }, "Open Studio", el("span", { class: "i", html: ICONS.arrow }))),
      el("section", { class: "mogg-sec" },
        el("div", { class: "mogg-sec-head" }, el("div", null, el("h3", null, "Accent"), el("p", null, "Give any design your own highlight color."))),
        vibeNote, row),
      WEB ? null : el("div", { class: "mogg-note" }, el("span", { html: ICONS.info }),
        el("p", null, el("b", null, "Using a Marketplace theme? "), "Marketplace themes and Moggtify designs both recolor Spotify. Pick ",
          el("b", null, (DESIGNS[0] && DESIGNS[0].name) || "Spotify"), " here so they don't fight.")));

    function update() {
      const cur = currentDesign();
      for (const [id, b] of cards) b.setAttribute("aria-pressed", String(cur.id === id));
      const acc = Color.valid(state.accent) ? Color.norm(state.accent) : "";
      defBtn.setAttribute("aria-pressed", String(!acc));
      defDot.style.background = colorsOf(cur).accent;
      let matched = false;
      for (const [hex, b] of swatches) { const on = acc === Color.norm(hex); matched = matched || on; b.setAttribute("aria-pressed", String(on)); }
      const isCustom = !!acc && !matched;
      custom.classList.toggle("on", isCustom);
      custom.style.setProperty("--c", isCustom ? acc : "");
      if (acc && picker.value !== acc) picker.value = acc;
      const vibe = isEnabled("vibe");
      vibeNote.hidden = !vibe;
      vibeNote.textContent = vibe ? "Vibe Glow is on, so the accent follows the cover art. Your pick comes back when you turn it off." : "";
    }
    buildFilters();
    buildGrid();
    update();
    return { node, update };
  }

  /* ---- Design Studio: make your own design ---- */

  function renderStudioTab() {
    const saved = settings.get("studio", "draft", null) || {};
    const draft = {
      name: cleanName(saved.name, ""),
      bg: Color.valid(saved.bg) ? Color.norm(saved.bg) : "#0b1020",
      accent: Color.valid(saved.accent) ? Color.norm(saved.accent) : "#a78bfa",
      flavor: cleanFlavor(saved.flavor),
      effects: cleanEffects(saved.effects),
    };
    let live = settings.get("studio", "live", true) !== false;
    const current = () => generateDesign(Object.assign({}, draft, { name: draft.name || "My design" }), "my-draft");

    const previewBox = el("div", { class: "mogg-studio-pv" });
    const facts = el("div", { class: "mogg-studio-facts" });
    const codeField = el("input", { class: "mogg-input mogg-code", type: "text", readonly: true, "aria-label": "Share code", onfocus: (e) => e.target.select() });

    // -- color control: presets + hue slider + hex field
    function colorControl(label, key, presets, hueToHex) {
      const chips = new Map();
      const rowEl = el("div", { class: "mogg-swatches", role: "group", "aria-label": label });
      for (const [name, hex] of presets) {
        const b = el("button", { type: "button", class: "mogg-sw", style: "--c:" + hex, title: name, "aria-label": name, "aria-pressed": "false", onclick: () => { draft[key] = Color.norm(hex); sync(); } });
        chips.set(Color.norm(hex), b);
        rowEl.append(b);
      }
      const hex = el("input", { class: "mogg-input mogg-hex", type: "text", maxlength: "7", spellcheck: "false", "aria-label": label + " hex color" });
      const commit = () => { const v = hex.value.trim(); const full = v[0] === "#" ? v : "#" + v; if (Color.valid(full)) { draft[key] = Color.norm(full); sync(); } else hex.value = draft[key]; };
      hex.addEventListener("change", commit);
      hex.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } });
      rowEl.append(hex);
      const hue = el("input", { class: "mogg-hue", type: "range", min: "0", max: "359", step: "1", "aria-label": label + " hue" });
      hue.addEventListener("input", () => { draft[key] = hueToHex(Number(hue.value) / 360); sync(); });
      const field = el("div", { class: "mogg-field" }, el("span", { class: "lbl" }, label), rowEl, hue);
      return { field, update() {
        for (const [h, b] of chips) b.setAttribute("aria-pressed", String(h === draft[key]));
        if (document.activeElement !== hex) hex.value = draft[key];
        if (document.activeElement !== hue) hue.value = String(Math.round(Color.hsl(draft[key]).h * 359));
      } };
    }
    const bgCtl = colorControl("Background", "bg", BG_PRESETS, (h) => Color.hslToHex({ h, s: 0.42, l: 0.085 }));
    const acCtl = colorControl("Accent", "accent", ACCENTS, (h) => Color.hslToHex({ h, s: 0.9, l: 0.64 }));

    // -- style + effects
    const flavorBtns = [["flat", "Solid"], ["glass", "Glass"], ["aurora", "Aurora"]].map(([id, label]) =>
      el("button", { type: "button", class: "mogg-chip", "data-v": id, "aria-pressed": "false", onclick: () => { draft.flavor = id; sync(); } }, label));
    const effectBtns = [["soft", "Soft corners"], ["neon", "Neon glow"], ["wash", "Color wash"]].map(([id, label]) =>
      el("button", { type: "button", class: "mogg-chip", "data-v": id, "aria-pressed": "false", onclick: () => {
        draft.effects = draft.effects.includes(id) ? draft.effects.filter((x) => x !== id) : cleanEffects(draft.effects.concat(id)); sync();
      } }, label));

    const nameInput = el("input", { class: "mogg-input", type: "text", maxlength: "28", placeholder: "My design", "aria-label": "Design name", style: "margin-top:0" });
    nameInput.value = draft.name;
    nameInput.addEventListener("input", () => { draft.name = nameInput.value; persist(); refreshCode(); });

    const liveSwitch = el("button", { type: "button", class: "mogg-switch", role: "switch", "aria-checked": String(live), "aria-label": "Preview in Spotify while editing",
      onclick: () => { live = !live; settings.set("studio", "live", live); liveSwitch.setAttribute("aria-checked", String(live)); if (live) design.preview(current()); else design.preview(null); } });

    const importInput = el("input", { class: "mogg-input mogg-code", type: "text", placeholder: "Paste a share code (mogg:…)", "aria-label": "Share code to import", style: "margin-top:0;flex:1;min-width:0" });
    const doImport = () => {
      const got = decodeDesign(importInput.value);
      if (!got) { toast("That code doesn't look right."); return; }
      Object.assign(draft, got);
      nameInput.value = draft.name;
      importInput.value = "";
      sync();
      toast("Design loaded – tweak it or save it.");
    };
    importInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doImport(); } });

    function persist() { settings.set("studio", "draft", { name: draft.name, bg: draft.bg, accent: draft.accent, flavor: draft.flavor, effects: draft.effects.slice() }); }
    function refreshCode() { codeField.value = encodeDesign(current()); }
    function sync() {
      persist();
      const d = current();
      previewBox.textContent = "";
      previewBox.append(designPreview(d, true));
      const c = d.colors;
      facts.textContent = "";
      facts.append(el("span", null, "Text ", el("b", null, Color.contrast(c.text, c.base).toFixed(1) + " : 1")),
        el("span", null, "Accent ", el("b", null, Color.contrast(c.accent, c.base).toFixed(1) + " : 1")),
        el("span", null, "Always readable"));
      bgCtl.update(); acCtl.update();
      for (const b of flavorBtns) b.setAttribute("aria-pressed", String(b.dataset.v === draft.flavor));
      for (const b of effectBtns) b.setAttribute("aria-pressed", String(draft.effects.includes(b.dataset.v)));
      refreshCode();
      if (live) design.preview(d);
    }

    const remix = () => {
      const cur = designById(state.design) || DESIGNS[0];
      const c = colorsOf(cur), fx = fxOf(cur);
      draft.bg = cur.src ? cur.src.bg : c.base;
      draft.accent = cur.src ? cur.src.accent : c.accent;
      draft.flavor = fx.backdrop === "cover" ? "glass" : fx.backdrop === "aurora" ? "aurora" : "flat";
      draft.effects = EFFECTS.filter((e) => fx[e]);
      draft.name = cleanName((cur.name || "Design") + " remix", "My design");
      nameInput.value = draft.name;
      sync();
    };
    const surprise = () => {
      const h = Math.random();
      draft.bg = Color.hslToHex({ h, s: 0.25 + Math.random() * 0.3, l: 0.05 + Math.random() * 0.05 });
      draft.accent = Color.hslToHex({ h: (h + 0.33 + Math.random() * 0.34) % 1, s: 0.8 + Math.random() * 0.2, l: 0.6 + Math.random() * 0.1 });
      draft.flavor = FLAVORS[Math.floor(Math.random() * FLAVORS.length)];
      draft.effects = EFFECTS.filter(() => Math.random() < 0.35);
      sync();
    };
    const save = () => {
      const made = design.save(Object.assign(current(), { id: undefined, name: draft.name || "My design " + (state.custom.length + 1) }));
      if (!made) { toast(state.custom.length >= MAX_CUSTOM ? "You already have " + MAX_CUSTOM + " designs – delete one first." : "Couldn't save this design."); return; }
      toast("Saved “" + made.name + "” to your designs");
      draft.name = ""; persist();
      settings.set("hub", "filter", "all");
      hub.select("designs", { focus: true });
    };

    const node = el("div", { class: "mogg-studio" },
      el("div", { class: "mogg-studio-main" },
        bgCtl.field, acCtl.field,
        el("div", { class: "mogg-field" }, el("span", { class: "lbl" }, "Style"), el("div", { class: "mogg-chips", role: "group", "aria-label": "Style" }, flavorBtns)),
        el("div", { class: "mogg-field" }, el("span", { class: "lbl" }, "Effects"), el("div", { class: "mogg-chips", role: "group", "aria-label": "Effects" }, effectBtns)),
        el("div", { class: "mogg-field" }, el("span", { class: "lbl" }, "Start from"),
          el("div", { class: "mogg-chips" },
            el("button", { type: "button", class: "mogg-btn", onclick: remix }, el("span", { class: "i", html: ICONS.remix }), "Current design"),
            el("button", { type: "button", class: "mogg-btn", onclick: surprise }, el("span", { class: "i", html: ICONS.dice }), "Surprise me"))),
        el("div", { class: "mogg-field" }, el("span", { class: "lbl" }, "Import"),
          el("div", { class: "mogg-studio-row" }, importInput, el("button", { type: "button", class: "mogg-btn", onclick: doImport }, "Load")))),
      el("div", { class: "mogg-studio-side" },
        previewBox, facts,
        el("div", { class: "mogg-field", style: "margin:8px 0 0" }, el("span", { class: "lbl" }, "Name"), nameInput),
        el("div", { class: "mogg-row", style: "margin-top:4px" }, el("p", null, "Preview in Spotify while editing"), liveSwitch),
        el("button", { type: "button", class: "mogg-btn primary", style: "width:100%;margin-top:6px", onclick: save }, "Save design", el("span", { class: "i", html: ICONS.check })),
        el("div", { class: "mogg-field", style: "margin:14px 0 0" }, el("span", { class: "lbl" }, "Share code"),
          el("div", { class: "mogg-studio-row" }, el("div", { style: "flex:1;min-width:0" }, codeField),
            el("button", { type: "button", class: "mogg-btn", "aria-label": "Copy share code", onclick: () => toast(copyText(codeField.value) ? "Share code copied" : "Select the code and press Ctrl+C") }, el("span", { class: "i", html: ICONS.copy }), "Copy")))));
    codeField.style.marginTop = "0";
    sync();
    return { node, update() {}, dispose() { design.preview(null); } };
  }

  function renderSection(s) {
    try { return s.render({ el, settings, state, M, hub, Player, icons: ICONS }) || null; } catch (e) { warn("hub section", e); return null; }
  }

  function renderExtrasTab() {
    const rows = new Map();
    const list = el("div", { class: "mogg-list" });
    for (const meta of EXTRAS) {
      const nameId = "mogg-x-" + meta.id;
      const sw = el("button", { type: "button", role: "switch", class: "mogg-switch", "aria-checked": "false", "aria-labelledby": nameId, onclick: () => setExtraEnabled(meta.id, !isEnabled(meta.id)) });
      const sub = el("div", { class: "mogg-item-sub", hidden: true });
      const item = el("div", { class: "mogg-item" },
        el("span", { class: "mogg-ico", html: ICONS[meta.icon] || ICONS.sparkle }),
        el("div", { class: "txt" },
          el("div", { class: "nm" }, el("span", { id: nameId }, meta.name || meta.id), meta.hotkey ? el("kbd", null, meta.hotkey) : null),
          el("div", { class: "ds" }, meta.description || "")),
        sw);
      const wrap = el("div", { class: "mogg-item-wrap" }, item, sub);
      rows.set(meta.id, { sw, sub, wrap, on: null, n: -1 });
      list.append(wrap);
    }
    const loose = el("div", { class: "mogg-sections" });
    function update() {
      for (const [id, r] of rows) {
        const on = isEnabled(id);
        const mine = hub.sections.filter((s) => s.extra === id);
        r.sw.setAttribute("aria-checked", String(on));
        r.wrap.classList.toggle("on", on);
        if (r.on !== on || r.n !== mine.length) {
          r.on = on; r.n = mine.length;
          r.sub.textContent = "";
          if (on) for (const s of mine) { const n = renderSection(s); if (n) r.sub.append(n); }
          r.sub.hidden = !r.sub.childElementCount;
        }
      }
      loose.textContent = "";
      for (const s of hub.sections) if (!s.extra && s.tab === "extras") { const n = renderSection(s); if (n) loose.append(n); }
    }
    update();
    return { node: el("div", null, EXTRAS.length ? list : el("p", { class: "mogg-empty" }, "No extras in this build."), loose), update };
  }

  function openMarketplace() {
    hub.close();
    if (navigate("/marketplace")) return;
    toast("The Marketplace isn't available right now. Run Repair in the Moggtify app.");
  }

  function catalogCard(it) {
    return el("div", { class: "mogg-card" },
      el("span", { class: "mogg-ico", html: ICONS[it.icon] || ICONS.app }),
      el("div", { class: "txt" },
        el("div", { class: "nm" }, it.name || it.id),
        it.description ? el("div", { class: "ds" }, it.description) : null,
        it.tip ? el("div", { class: "mogg-tip" }, el("span", { html: ICONS.tip }), el("span", null, it.tip)) : null));
  }

  // Other custom apps live in webpack chunks named "spicetify-routes-<app>"
  // (that's how Spicetify registers them). Loading that chunk gives us the
  // app's React component, which the page app renders inside our tab.
  const AppEmbed = {
    webpackRequire() {
      if (webpack.require) return webpack.require;
      // Ask every chunk list whose push is webpack's (a plain array's isn't).
      for (const g of ["rspackChunk", "rspackChunkclient_web", "webpackChunkclient_web"]) {
        const list = self[g];
        if (!list || typeof list.push !== "function" || list.push === Array.prototype.push) continue;
        try { list.push([[Symbol("moggtify")], {}, (r) => { if (!webpack.require) webpack.require = r; }]); } catch (_) {}
        if (webpack.require) break;
      }
      return webpack.require || null;
    },
    available(app) {
      const S = spice();
      const list = S && S.Config && S.Config.custom_apps;
      return Array.isArray(list) && list.includes(app);
    },
    async load(app) {
      const req = this.webpackRequire();
      if (!req || typeof req.e !== "function") throw new Error("Spotify's module loader isn't reachable");
      const id = "spicetify-routes-" + app;
      await req.e(id);
      const mod = req(id);
      const comp = mod && (mod.default || mod.render);
      if (typeof comp !== "function") throw new Error(app + " has no page component");
      return comp;
    },
  };

  function renderMarketplaceTab() {
    const exts = Array.isArray(CFG.extensions) ? CFG.extensions : [];
    const apps = (Array.isArray(CFG.apps) ? CFG.apps : []).filter((a) => a && a.id !== "marketplace");
    const group = (title, items) => el("section", { class: "mogg-sec" },
      el("div", { class: "mogg-sec-head" }, el("h3", null, title, el("span", null, String(items.length)))),
      items.length ? el("div", { class: "mogg-cards" }, items.map(catalogCard)) : el("p", { class: "mogg-empty" }, "Nothing here yet."));

    // The real Marketplace, right here – when the page can host it.
    const host = hub.host === "page" ? hub.embedHost : null;
    if (host && AppEmbed.available("marketplace")) {
      const slot = el("div", { class: "mogg-market-slot" });
      const loading = el("div", { class: "mogg-market-loading", role: "status" }, el("i", { "aria-hidden": "true" }), "Loading the Marketplace …");
      const builtIn = el("details", { class: "mogg-market-builtin" },
        el("summary", null, "Built in by Moggtify", el("span", null, exts.length + " extensions · " + apps.length + " apps")),
        group("Active extensions", exts),
        group("Apps in your top bar", apps));
      // The Marketplace puts its category bar (Extensions, Themes, …) into
      // Spotify's top bar. Here that would sit on top of our header, so we
      // take it into the tab while the Marketplace is embedded. It has to go
      // inside the slot: React handles the clicks of a portal at the portal's
      // node, so anywhere else the bar would show but not react.
      const node = el("div", { class: "mogg-market" }, loading, slot, builtIn);
      let alive = true;
      const adopt = () => {
        if (!alive) return;
        document.querySelectorAll(".marketplace-tabBar").forEach((bar) => {
          if (bar.parentNode !== slot) slot.prepend(bar);
        });
      };
      const topBar = document.querySelector(".main-topBar-topbarContentWrapper") || document.querySelector(".main-topBar-container");
      const watch = new MutationObserver(adopt);
      watch.observe(topBar || document.body, { childList: true, subtree: !topBar });
      const fail = (e) => {
        if (!alive) return;
        warn("marketplace embed", e);
        watch.disconnect();
        try { host.embed(null); } catch (_) {}
        node.textContent = "";
        node.append(
          el("div", { class: "mogg-note", style: "margin-top:0" }, el("span", { html: ICONS.info }),
            el("p", null, el("b", null, "The Marketplace couldn't load here. "), "Open it on its own page instead.")),
          classic());
      };
      AppEmbed.load("marketplace").then((component) => {
        if (!alive) return;
        loading.remove();
        host.embed({ node: slot, component, key: Date.now(), onError: fail });
        adopt();
      }, fail);
      return { node, dispose() {
        alive = false;
        watch.disconnect();
        try { host.embed(null); } catch (_) {}
        slot.querySelectorAll(":scope > .marketplace-tabBar").forEach((bar) => bar.remove());
      } };
    }
    return { node: classic() };

    function classic() {
      return el("div", null,
      el("div", { class: "mogg-hero" },
        el("span", { class: "mogg-hero-ico", html: ICONS.store }),
        el("div", { class: "txt" },
          el("h3", null, "Marketplace"),
          el("p", null, "Thousands of community themes, extensions, snippets and apps. One click installs them, right here in Spotify.")),
        el("button", { type: "button", class: "mogg-btn primary", onclick: openMarketplace }, "Open Marketplace", el("span", { class: "i", html: ICONS.arrow }))),
      group("Active extensions", exts),
      group("Apps in your top bar", apps));
    }
  }

  /* ------------------------------------------------------------------ */
  /* Updates – new Moggtify releases from GitHub                         */
  /* ------------------------------------------------------------------ */
  // The background helper (Moggtify.exe --background) checks GitHub, installs
  // updates and can restart Spotify; we talk to it over the local bridge.
  // Without the helper we ask GitHub ourselves, and an update is loaded right
  // into this page: checked, kept in localStorage and started by boot.js.

  const UPD_KEY = "moggtify:update";
  const RUNTIME_KEY = "moggtify:runtime"; // boot.js knows it, and its "-tries" and "-bad"
  const RUNTIME_FILE = "moggtify-runtime.js";
  const RUNTIME_URL = typeof CFG.update === "string" && /^https:\/\//.test(CFG.update) ? CFG.update : "";
  const BRIDGE = CFG.bridge && typeof CFG.bridge.token === "string" && CFG.bridge.token ? CFG.bridge : null;
  const RELEASES = typeof CFG.releases === "string" && /^https:\/\//.test(CFG.releases) ? CFG.releases : "";
  const DOWNLOAD = typeof CFG.download === "string" && /^https:\/\//.test(CFG.download) ? CFG.download : "";
  const REPO = typeof CFG.repo === "string" && /^https:\/\//.test(CFG.repo) ? CFG.repo : "";

  function semver(v) { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || "")); return m ? [+m[1], +m[2], +m[3]] : null; }
  function newer(a, b) {
    const x = semver(a), y = semver(b);
    if (!x || !y) return false;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  }
  // Release notes → a few plain bullet lines (GitHub's generated "by @x in
  // https://…" tails and markdown removed).
  function noteLines(md, max) {
    const out = [];
    for (const raw of String(md || "").split("\n")) {
      const m = /^\s*[-*•]\s+(.+)$/.exec(raw);
      if (!m) continue;
      const t = m[1]
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\s+by @[\w-]+ in https?:\/\/\S+$/i, "")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/[*_`]/g, "")
        .trim();
      if (t) out.push(t);
      if (out.length >= max) break;
    }
    return out;
  }
  // Why Spotify didn't restart, with a way out at the end.
  function restartTrouble(why) {
    const s = why.charAt(0).toUpperCase() + why.slice(1) + (/[.!?]$/.test(why) ? "" : ".");
    return /Repair/.test(s) ? s : s + " Still stuck? Open the Moggtify app and click Repair.";
  }
  function openExternal(url) {
    if (!/^https:\/\//.test(String(url || ""))) return;
    const a = el("a", { href: url, target: "_blank", rel: "noopener noreferrer", style: { display: "none" } });
    document.body.append(a); a.click(); a.remove();
  }

  const Updates = {
    via: "",        // "bridge" | "github" | ""
    st: null,       // status from the helper
    converts: false, // …and it can make files playable
    gh: null,       // newest release straight from GitHub (fallback)
    here: null,     // an update this page loads itself: { state, version, progress }
    asked: 0,       // when we last asked GitHub
    port: 0,
    misses: 0,
    action: "",     // what the user started here: update | check
    actionError: "",
    restarting: 0,  // Spotify is about to restart: when we last knew that
    restartError: "", // …and why it didn't
    timer: 0,
    sig: "",

    // Asks the helper. It answers with JSON, or with the bytes of a file.
    async bridge(path, post, body, ms = 3500) {
      if (!BRIDGE) throw new Error("no helper");
      const ports = this.port ? [this.port] : (Array.isArray(BRIDGE.ports) && BRIDGE.ports.length ? BRIDGE.ports : [47861]);
      let last = null, no = null;
      for (const p of ports) {
        const ctl = typeof AbortController === "function" ? new AbortController() : null;
        const t = setTimeout(() => ctl && ctl.abort(), ms);
        try {
          const headers = { "X-Moggtify-Token": BRIDGE.token };
          if (body) headers["Content-Type"] = "application/json";
          const res = await fetch("http://127.0.0.1:" + p + path, {
            method: post ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
            cache: "no-store", signal: ctl ? ctl.signal : undefined,
          });
          if (!res.ok) throw new Error("HTTP " + res.status);
          const file = /^audio\//i.test(res.headers.get("Content-Type") || "");
          const j = file ? await res.blob() : await res.json();
          this.port = p;
          if (file) return j;
          if (j && j.status) { this.st = j.status; this.converts = j.convert === true; }
          this.via = "bridge";
          this.misses = 0;
          if (!j || j.ok !== false) return j;
          no = new Error(j.error || "The Moggtify helper said no."); // it's there, and that's its answer
          break;
        } catch (e) { last = e; } finally { clearTimeout(t); }
      }
      if (no) throw no;
      this.port = 0;
      throw last || new Error("unreachable");
    },

    // A file that Spotify can't play goes to the helper, one that it can comes
    // back: lines of JSON with the progress first, then the new file.
    async convert(file, { most, progress, signal } = {}) {
      const gone = (why) => (e) => { throw signal && signal.aborted ? e : new Error(why); };
      await this.bridge("/v1/status").catch(gone("Moggtify's helper isn't running")); // it may have started anew since, somewhere else
      const res = await fetch("http://127.0.0.1:" + this.port + "/v1/convert?most=" + most, {
        method: "POST", headers: { "X-Moggtify-Token": BRIDGE.token }, body: file, cache: "no-store", signal,
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (!/ndjson/i.test(res.headers.get("Content-Type") || "")) throw new Error((await res.json()).error || "The Moggtify helper said no.");
      const reader = res.body.getReader(), parts = [];
      let rest = new Uint8Array(0), end = null, got = 0;
      for (;;) {
        const { value, done } = await reader.read().catch(gone("Moggtify's helper stopped"));
        if (done) break;
        let b = value;
        if (!end) {
          b = new Uint8Array(rest.length + value.length);
          b.set(rest);
          b.set(value, rest.length);
          let at = 0;
          for (let to; !end && (to = b.indexOf(10, at)) >= 0; at = to + 1) {
            const line = JSON.parse(new TextDecoder().decode(b.subarray(at, to)));
            if (line.error) throw new Error(line.error);
            if (line.done) end = line;
            else if (progress) progress(Number(line.progress) || 0);
          }
          b = b.slice(at);
          if (!end) { rest = b; continue; }
        }
        parts.push(b);
        got += b.length;
      }
      if (!end || got !== end.size) throw new Error("Moggtify's helper stopped");
      return { blob: new Blob(parts, { type: end.type || "" }), note: end.note || "" };
    },

    async github(force) {
      if (!RELEASES) return null;
      const cache = readJSON(UPD_KEY) || {};
      if (!force) {
        if (cache.gh && "page" in cache.gh && Date.now() - (cache.at || 0) < 6 * 3600e3) { this.gh = cache.gh; return this.gh; }
        if (Date.now() - this.asked < 15 * 60e3) { if (this.gh) return this.gh; throw new Error("asked GitHub a moment ago"); }
      }
      this.asked = Date.now();
      const res = await fetch(RELEASES, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
      if (!res.ok) throw new Error("GitHub answered " + res.status);
      const j = await res.json();
      const v = semver(j && j.tag_name);
      if (!v || j.draft || j.prerelease) { this.gh = null; return null; }
      const file = (Array.isArray(j.assets) ? j.assets : []).find((a) => a && a.name === RUNTIME_FILE);
      const sha = file && /^sha256:([0-9a-f]{64})$/.exec(file.digest || "");
      this.gh = {
        version: v.join("."), notes: String(j.body || "").slice(0, 4000), url: String(j.html_url || ""),
        page: sha && file.size > 0 ? { sha: sha[1], size: file.size } : null, // the file a page can load itself
      };
      writeJSON(UPD_KEY, Object.assign(cache, { gh: this.gh, at: Date.now() }));
      return this.gh;
    },

    // Can this page load the newest release itself? Not when the release has
    // no file for it, and not when that version already failed to start here.
    canLoad() {
      const g = this.gh;
      try { return !!(RUNTIME_URL && g && g.page && newer(g.version, VERSION) && localStorage.getItem(RUNTIME_KEY + "-bad") !== g.version); } catch (_) { return false; }
    },
    async load() {
      const g = await this.github(true).catch(() => this.gh);
      if (!this.canLoad()) {
        this.here = null;
        openExternal(DOWNLOAD || (g && g.url));
        toast("Downloading the new Moggtify – run it and click Install.");
        return;
      }
      const here = this.here = { state: "downloading", version: g.version, progress: 0 };
      this.changed();
      const res = await fetch(RUNTIME_URL.replace("{tag}", "v" + g.version), { cache: "no-store", signal: AbortSignal.timeout(60e3) });
      if (!res.ok) throw new Error("GitHub answered " + res.status);
      const parts = [], reader = res.body.getReader();
      for (let got = 0; ;) {
        const { value, done } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        here.progress = Math.min(1, got / g.page.size);
        this.changed();
      }
      here.state = "installing";
      this.changed();
      const bytes = await new Blob(parts).arrayBuffer();
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
      if (sum !== g.page.sha) throw new Error("the download doesn't match the release's checksum");
      localStorage.removeItem(RUNTIME_KEY + "-tries");
      localStorage.setItem(RUNTIME_KEY, g.version + "\n" + new TextDecoder().decode(bytes));
      here.state = "ready";
    },

    // One snapshot for the UI.
    info() {
      const st = this.via === "bridge" ? this.st : null;
      const here = this.here;
      const rel = (st && st.latest) || this.gh || null;
      const helperVersion = st && st.current;
      // The helper already runs a newer Moggtify than this page: installed,
      // waiting for a reload (or a restart, when Spotify needs a full apply).
      const installed = !!helperVersion && newer(helperVersion, VERSION) ? helperVersion : here && here.state === "ready" ? here.version : "";
      const available = !installed && !!rel && newer(rel.version, VERSION);
      let state = here ? here.state : st ? st.state : (available ? "available" : "idle");
      // This page runs an update it loaded itself. The helper still catches up,
      // and how that goes is nothing to bother anyone with.
      if (!here && !available && helperVersion && newer(VERSION, helperVersion) && state !== "checking") state = "uptodate";
      if (installed) state = "ready";
      if (this.action === "update" && state !== "ready" && !this.actionError && !st && !here) state = "installing";
      if (this.actionError) state = "error";
      const lu = st && st.lastUpdate;
      return {
        via: this.via, state, installed: !!installed, available,
        oneClick: !!st || WEB || this.canLoad(), // "Update now" does everything
        waiting: !st && this.misses > 0 && this.misses < 4 && !this.action, // the helper may still be starting
        version: installed || (rel ? rel.version : ""),
        notes: rel && (!installed || rel.version === installed) ? rel.notes || "" : "",
        url: (rel && rel.url) || (REPO ? REPO + "/releases/latest" : ""),
        progress: Math.max(0, Math.min(1, +(here || st || {}).progress || 0)),
        restarting: !!this.restarting, restartError: this.restartError,
        lastRestart: (st && st.restartError) || "", // for the report: Spotify may have restarted all the same
        error: this.actionError || (st && st.state === "error" ? st.error || "" : "") || (lu && lu.error && lu.to === (rel && rel.version) ? lu.error : ""),
        mode: st ? st.mode || "auto" : "",
        pendingApply: !!(st && st.pendingApply),
        checked: st ? st.checked || 0 : ((readJSON(UPD_KEY) || {}).at || 0),
      };
    },

    changed() {
      const i = this.info();
      const sig = JSON.stringify([i.via, i.state, i.version, Math.round(i.progress * 50), i.error, i.mode, i.pendingApply, i.checked, i.oneClick, i.waiting, i.restarting, i.restartError]);
      if (sig === this.sig) return;
      this.sig = sig;
      bus.emit("updatechange", i);
    },

    schedule(ms) { clearTimeout(this.timer); this.timer = setTimeout(() => this.poll(), ms); },

    async poll() {
      clearTimeout(this.timer);
      let busy = false;
      if (BRIDGE) {
        try {
          await this.bridge("/v1/status");
          busy = ["checking", "downloading", "installing"].includes(this.st && this.st.state);
        } catch (_) {
          this.misses++;
          // The helper restarts during an update: keep asking for a while.
          const handover = this.st && ["downloading", "installing"].includes(this.st.state);
          if (handover && this.misses < 90) { this.changed(); this.schedule(2000); return; }
          if (this.via === "bridge" && this.misses < 3) { this.schedule(5000); return; }
          this.via = "";
        }
      }
      if (this.via !== "bridge") {
        try { await this.github(false); this.via = "github"; } catch (_) { /* offline – try later */ }
      }
      if (this.action === "update" && !this.here && ["ready", "error"].includes(this.info().state)) this.action = "";
      if (this.restarting) this.stillHere();
      this.changed();
      const hidden = document.hidden;
      // At login Spotify is often faster than the helper, so look for it again soon.
      this.schedule(busy || this.action || this.restarting ? 1500 : !BRIDGE ? 15 * 60e3 : this.via !== "bridge" && this.misses < 4 ? 10e3 : hidden ? 300e3 : 60e3);
    },

    async check() {
      this.action = "check"; this.actionError = ""; this.changed();
      try {
        if (BRIDGE && this.via !== "github") { try { await this.bridge("/v1/check", true); } catch (_) { await this.github(true); this.via = "github"; } }
        else { await this.github(true); this.via = "github"; }
      } catch (e) { this.actionError = "Couldn't reach GitHub. Check your connection and try again."; }
      this.action = "";
      this.changed();
      this.schedule(1500);
    },

    async update() {
      const i = this.info();
      this.actionError = "";
      if (WEB) { openExternal(DOWNLOAD || i.url); toast("Your userscript manager opens – click Update, then reload this page.", 6000); return; }
      this.action = "update";
      this.here = { state: "downloading", version: i.version, progress: 0 };
      this.changed();
      // The helper does it. It may have started late, so ask it in any case.
      // When it isn't there, or has tried and couldn't, this page does it.
      let helper = i.via !== "bridge" || i.state !== "error";
      if (helper) { try { await this.bridge("/v1/update", true); } catch (_) { helper = false; } }
      if (helper) { this.here = null; this.changed(); this.schedule(800); return; }
      try { await this.load(); }
      catch (e) {
        warn("update", e);
        this.here = null;
        this.actionError = /checksum/.test(e.message) ? "The download was damaged, so it was thrown away. Try again."
          : e.name === "QuotaExceededError" ? "Spotify has no room left to keep the update. Download it and run it once."
          : "Couldn't load the update. Check your connection and try again.";
      }
      this.action = "";
      this.changed();
    },

    async setMode(mode) {
      try { await this.bridge("/v1/mode", true, { mode }); toast(mode === "auto" ? "Updates install on their own" : mode === "notify" ? "You'll be asked before updates install" : "Update checks are off"); }
      catch (_) { toast("Couldn't change that – the Moggtify helper isn't running."); }
      this.changed();
    },

    async restart() {
      if (this.restarting) return;
      this.restarting = Date.now(); this.restartError = "";
      this.changed();
      try { await this.bridge("/v1/restart", true); toast("Spotify restarts in a moment …"); this.schedule(1500); }
      catch (_) { this.restarting = 0; this.changed(); location.reload(); }
    },
    // A restart closes this page. While it's still here, either the helper is
    // at work, or something went wrong. Helpers before 1.13.1 don't say so.
    stillHere() {
      const st = this.via === "bridge" ? this.st : null;
      if (st && st.restart === "running") { this.restarting = Date.now(); return; }
      const why = st && st.restart === "error" ? st.restartError : "";
      if (!why && Date.now() - this.restarting < 30e3) return;
      this.restarting = 0;
      this.restartError = why || "Spotify is still open. Quit it yourself, wait half a minute, then open it again.";
      warn("restart", new Error(why || "nothing happened"));
    },
    dismissRestart() { this.restartError = ""; this.changed(); },

    start() {
      // After an update: say what's new, once.
      const seen = readJSON("moggtify:seen");
      writeJSON("moggtify:seen", VERSION);
      if (seen && seen !== VERSION && newer(VERSION, seen)) Notifier.whatsNew(seen);
      this.poll();
      document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - (this.lastVisible || 0) > 30e3) { this.lastVisible = Date.now(); this.poll(); } });
    },
  };

  /* ---- the update card, top right ---- */

  const SNOOZE_KEY = "moggtify:update-snooze";
  const Notifier = {
    node: null, shown: "", key: "", wn: null, hideT: 0,
    snoozed(v) { const s = readJSON(SNOOZE_KEY); return !!(s && [].concat(s.v).includes(v) && Date.now() < s.until); },
    snooze(...v) { writeJSON(SNOOZE_KEY, { v, until: Date.now() + 24 * 3600e3 }); this.hide(); },

    mount() {
      if (this.node && this.node.isConnected) return this.node;
      if (!document.body) return null;
      setStyle("notify", NOTIFY_CSS);
      this.node = el("div", { class: "mogg-ui mogg-upd", role: "status", "aria-live": "polite", "data-state": "hidden" });
      document.body.append(this.node);
      return this.node;
    },
    hide() {
      clearTimeout(this.hideT);
      const n = this.node;
      if (!n || n.dataset.state === "hidden") return;
      n.dataset.state = "leaving";
      this.shown = "";
      setTimeout(() => { if (n.dataset.state === "leaving") n.dataset.state = "hidden"; }, reducedMotion() ? 0 : 320);
    },
    // Draws one card: {key, tone, title, text, bullets, progress, actions}
    show(c) {
      const n = this.mount();
      if (!n) return;
      clearTimeout(this.hideT);
      const key = c.key;
      const fresh = this.shown !== key.split(":")[0];
      this.shown = key.split(":")[0];
      const run = n.querySelector(".mogg-upd-bar:not(.busy)>i");
      if (!fresh && run && key === this.key && c.progress >= 0) { // the bar moves on, the card stays
        run.style.width = Math.round(c.progress * 100) + "%";
        n.querySelector(".mogg-upd-text").textContent = c.text;
        return;
      }
      this.key = key;
      n.textContent = "";
      n.dataset.tone = c.tone || "";
      const bar = c.progress == null ? null
        : el("div", { class: "mogg-upd-bar" + (c.progress < 0 ? " busy" : "") }, el("i", { style: c.progress >= 0 ? { width: Math.round(c.progress * 100) + "%" } : null }));
      n.append(
        el("span", { class: "mogg-upd-glow", "aria-hidden": "true" }),
        el("div", { class: "mogg-upd-in" },
          el("span", { class: "mogg-upd-ico", html: c.icon || ICONS.update }, el("i", { "aria-hidden": "true" })),
          el("div", { class: "mogg-upd-txt" },
            el("div", { class: "mogg-upd-eyebrow" }, c.eyebrow || "Moggtify"),
            el("div", { class: "mogg-upd-title" }, c.title),
            c.text ? el("div", { class: "mogg-upd-text" }, c.text) : null,
            c.bullets && c.bullets.length ? el("ul", { class: "mogg-upd-notes" }, c.bullets.map((b) => el("li", null, b))) : null,
            bar,
            c.actions && c.actions.length ? el("div", { class: "mogg-upd-acts" }, c.actions.map((a) =>
              el("button", { type: "button", class: "mogg-upd-btn" + (a.primary ? " primary" : a.link ? " link" : ""), onclick: a.run }, a.label))) : null),
          c.closable === false ? null : el("button", { type: "button", class: "mogg-upd-x", "aria-label": "Dismiss", html: ICONS.close, onclick: c.onClose || (() => this.hide()) })));
      if (fresh || n.dataset.state !== "shown") {
        n.dataset.state = "hidden";
        void n.offsetWidth;
      }
      n.dataset.state = "shown";
      if (c.timeout) this.hideT = setTimeout(() => this.hide(), c.timeout);
    },

    render(i) {
      if (i.restartError) {
        this.show({
          key: "error:restart", tone: "bad", icon: ICONS.info, eyebrow: "Restart failed", title: "Spotify didn't restart",
          text: restartTrouble(i.restartError),
          actions: [
            { label: "Try again", primary: true, run: () => Updates.restart() },
            { label: "Close", run: () => { Updates.dismissRestart(); this.hide(); } },
          ],
          onClose: () => { Updates.dismissRestart(); this.hide(); },
        });
        return;
      }
      if (this.wn && !["available", "downloading", "installing", "ready", "error"].includes(i.state)) return; // keep "what's new" up
      const v = i.version ? "v" + i.version : "";
      const notesBtn = i.url ? { label: "What's new", link: true, run: () => openExternal(i.url) } : null;
      switch (i.state) {
        case "available": {
          if (this.snoozed(i.version) && this.shown !== "available") return;
          if (i.waiting || (i.mode === "auto" && i.via === "bridge")) return; // it installs on its own; we show "ready"
          this.show({
            key: "available", eyebrow: "Update available", title: "Moggtify " + v + " is here",
            text: i.oneClick ? "Install it now – your designs and extras stay as they are." : "Download it and run it once – your designs and extras stay as they are.",
            bullets: noteLines(i.notes, 3),
            actions: [
              { label: i.oneClick ? "Update now" : "Download", primary: true, run: () => Updates.update() },
              { label: "Later", run: () => this.snooze(i.version) },
              notesBtn,
            ].filter(Boolean),
            onClose: () => this.snooze(i.version),
          });
          return;
        }
        case "checking":
          if (this.shown === "error" || Updates.action === "check") this.show({ key: "checking", eyebrow: "Updates", title: "Looking for updates …", progress: -1, closable: false });
          return;
        case "downloading":
          this.show({ key: "progress:dl", eyebrow: "Updating", title: "Downloading Moggtify " + v, text: Math.round(i.progress * 100) + "% · Spotify keeps playing", progress: i.progress, closable: false });
          return;
        case "installing":
          this.show({ key: "progress:inst", eyebrow: "Updating", title: "Installing Moggtify " + v, text: "Almost done – this takes a few seconds.", progress: -1, closable: false });
          return;
        case "ready": {
          const restart = i.pendingApply;
          this.show({
            key: "ready", tone: "ok", icon: ICONS.rocket, eyebrow: "Update installed", title: "Moggtify " + v + " is ready",
            text: i.restarting ? "Spotify closes and opens again on its own. This can take a minute."
              : restart ? "Restart Spotify once to switch it on. It's back in a few seconds." : "Reload Spotify to switch to it. Your music keeps playing.",
            bullets: noteLines(i.notes, 3),
            actions: [
              i.restarting
                ? { label: "Restarting …", primary: true, run: () => {} }
                : { label: restart ? "Restart Spotify" : "Reload now", primary: true, run: () => (restart ? Updates.restart() : location.reload()) },
              { label: "Later", run: () => this.hide() },
              notesBtn,
            ].filter(Boolean),
          });
          return;
        }
        case "error": {
          // After a click here, or when an automatic attempt failed (once per version).
          if (!Updates.actionError && (!i.error || this.snoozed("error:" + i.version))) return;
          const close = () => { Updates.actionError = ""; this.snooze(i.version, "error:" + i.version); };
          this.show({
            key: "error", tone: "bad", icon: ICONS.info, eyebrow: "Update failed", title: "That didn't work",
            text: i.error ? i.error.charAt(0).toUpperCase() + i.error.slice(1) : "Something went wrong while updating.",
            actions: [
              i.oneClick ? { label: "Try again", primary: true, run: () => Updates.update() } : null,
              { label: "Download", primary: !i.oneClick, run: () => openExternal(DOWNLOAD || i.url) },
              { label: "Close", run: close },
            ].filter(Boolean),
            onClose: close,
          });
          return;
        }
        default:
          if (["progress", "checking", "ready", "error"].includes(this.shown)) {
            if (this.shown === "checking" && i.state === "uptodate") {
              this.show({ key: "uptodate", tone: "ok", icon: ICONS.check, eyebrow: "Updates", title: "You're up to date", text: "Moggtify " + VERSION + " is the newest version.", timeout: 3500 });
            } else this.hide();
          }
      }
    },

    whatsNew(from) {
      this.wn = from;
      const finish = () => { this.wn = null; this.hide(); };
      const draw = (notes, url) => this.show({
        key: "whatsnew", tone: "ok", icon: ICONS.rocket, eyebrow: "Updated from v" + from, title: "Welcome to Moggtify " + VERSION,
        text: "Everything's switched on and ready.",
        bullets: noteLines(notes, 4),
        actions: [{ label: "Nice", primary: true, run: finish }, url ? { label: "All changes", link: true, run: () => openExternal(url) } : null].filter(Boolean),
        onClose: finish, timeout: 20000,
      });
      draw("", REPO ? REPO + "/releases/latest" : "");
      // Fill in the notes as soon as we know them.
      const off = bus.on("updatechange", () => {
        const rel = (Updates.st && Updates.st.latest) || Updates.gh;
        if (this.wn && rel && rel.version === VERSION && rel.notes) { off(); draw(rel.notes, rel.url); }
      });
      setTimeout(off, 30000);
    },
  };
  bus.on("updatechange", (i) => Notifier.render(i));

  function renderUpdatesTab() {
    const box = el("div");
    const S = spice();
    const report = M.report ? M.report.card() : null; // stays open when the rest is drawn again
    const fact = (label, ...value) => el("div", { class: "mogg-fact" }, el("dt", null, label), el("dd", null, ...value));
    const link = (href, text) => el("a", { class: "mogg-link", href, target: "_blank", rel: "noopener noreferrer" }, text, el("span", { class: "i", html: ICONS.external }));
    const ago = (ms) => {
      if (!ms) return "not yet";
      const m = Math.round((Date.now() - ms) / 60000);
      return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago";
    };

    function draw() {
      const i = Updates.info();
      const helper = i.via === "bridge";
      box.textContent = "";
      // Status card
      let title = "You're up to date", text = "Moggtify " + VERSION + " is the newest version.", tone = "ok", act = null;
      if (i.state === "ready") {
        title = "Moggtify " + i.version + " is installed";
        text = i.restarting ? "Spotify closes and opens again on its own. This can take a minute." : i.pendingApply ? "Restart Spotify once to switch it on." : "Reload Spotify to switch to it.";
        act = el("button", { type: "button", class: "mogg-btn primary", disabled: i.restarting, onclick: () => (i.pendingApply ? Updates.restart() : location.reload()) }, i.restarting ? "Restarting …" : i.pendingApply ? "Restart Spotify" : "Reload now");
        if (i.restartError) { title = "Spotify didn't restart"; text = restartTrouble(i.restartError); tone = "bad"; }
      }
      else if (i.state === "downloading" || i.state === "installing") { title = (i.state === "downloading" ? "Downloading " : "Installing ") + "Moggtify " + i.version; text = i.state === "downloading" ? Math.round(i.progress * 100) + "%" : "Almost done …"; tone = "busy"; }
      else if (i.available) { title = "Moggtify " + i.version + " is available"; text = i.oneClick ? "Install it now – nothing else changes." : "Download it and run it once."; tone = "new"; act = el("button", { type: "button", class: "mogg-btn primary", onclick: () => Updates.update() }, i.oneClick ? "Update now" : "Download", el("span", { class: "i", html: ICONS.update })); }
      else if (i.state === "error" && i.error) { title = "The last update didn't work"; text = i.error; tone = "bad"; }
      else if (i.state === "checking" || Updates.action === "check") { title = "Looking for updates …"; text = "Asking GitHub."; tone = "busy"; }
      else if (!i.via) { title = "Can't check right now"; text = "GitHub isn't reachable. Moggtify tries again later."; tone = "dim"; }
      const check = el("button", { type: "button", class: "mogg-btn", disabled: Updates.action === "check" || i.state === "checking", onclick: () => Updates.check() }, el("span", { class: "i", html: ICONS.refresh }), "Check now");
      box.append(el("div", { class: "mogg-updcard", "data-tone": tone },
        el("span", { class: "mogg-updcard-ico", html: tone === "ok" ? ICONS.check : ICONS.update }),
        el("div", { class: "txt" }, el("h3", null, title), el("p", null, text),
          tone === "busy" ? el("div", { class: "mogg-upd-bar" + (i.state === "downloading" ? "" : " busy") }, el("i", { style: i.state === "downloading" ? { width: Math.round(i.progress * 100) + "%" } : null })) : null),
        el("div", { class: "acts" }, act, check)));

      const notes = noteLines(i.notes, 8);
      if (notes.length && (i.available || i.state === "ready")) {
        box.append(el("section", { class: "mogg-sec" },
          el("div", { class: "mogg-sec-head" }, el("div", null, el("h3", null, "What's new in " + i.version), el("p", null, i.url ? link(i.url, "Full release notes") : ""))),
          el("ul", { class: "mogg-notes" }, notes.map((n) => el("li", null, n)))));
      }

      // Mode
      const modes = [["auto", "Automatic", "New versions install on their own. You get a note when one is ready."], ["notify", "Ask me", "You get a note and decide when to update."], ["off", "Off", "No update checks at all."]];
      const seg = el("div", { class: "mogg-seg", role: "radiogroup", "aria-label": "How Moggtify updates" },
        modes.map(([id, label, hint]) => el("button", { type: "button", role: "radio", class: "mogg-seg-btn", "aria-checked": String(helper && i.mode === id), disabled: !helper, title: hint,
          onclick: () => Updates.setMode(id).then(draw) }, el("b", null, label), el("small", null, hint))));
      if (WEB) box.append(el("section", { class: "mogg-sec" },
        el("div", { class: "mogg-sec-head" }, el("div", null, el("h3", null, "How Moggtify updates"), el("p", null, "Your userscript manager (Tampermonkey or Violentmonkey) installs new versions from the official GitHub releases on its own.")))));
      else box.append(el("section", { class: "mogg-sec" },
        el("div", { class: "mogg-sec-head" }, el("div", null, el("h3", null, "How Moggtify updates"), el("p", null, "Updates come straight from the official GitHub releases and are checked against their SHA-256 checksum."))),
        seg,
        helper || i.waiting ? null : el("div", { class: "mogg-note", style: "margin-top:14px" }, el("span", { html: ICONS.info }),
          el("p", null, el("b", null, "The Moggtify helper isn't running. "), "Without it, updates need a click here. To get them on their own again, open the Moggtify app from " + (CFG.platform === "linux" ? "your app menu" : "the Start menu") + " and click ", el("b", null, "Repair"), "."))));

      // About
      box.append(el("section", { class: "mogg-sec" },
        el("div", { class: "mogg-sec-head" }, el("h3", null, "About")),
        el("dl", { class: "mogg-facts" },
          fact("Version", "Moggtify " + (CFG.version || VERSION)),
          fact("Last check", ago(i.checked)),
          WEB ? null : fact("Shortcut", el("kbd", null, "Ctrl"), el("kbd", null, "Shift"), el("kbd", null, "M")), // browsers keep Ctrl+Shift+M
          fact("Source", REPO ? link(REPO, REPO.replace(/^https:\/\/(www\.)?/, "")) : "Open source")),
        WEB ? el("div", { class: "mogg-help" }, report,
          el("div", { class: "mogg-card" }, el("span", { class: "mogg-ico", html: ICONS.trash }),
            el("div", { class: "txt" }, el("div", { class: "nm" }, "Want plain Spotify back?"),
              el("div", { class: "ds" }, "Switch Moggtify off in your userscript manager and reload the page.")))) :
        el("div", { class: "mogg-help" }, report,
          el("div", { class: "mogg-card" }, el("span", { class: "mogg-ico", html: ICONS.wrench }),
            el("div", { class: "txt" }, el("div", { class: "nm" }, "Moggtify gone after a Spotify update?"),
              el("div", { class: "ds" }, "It comes back on its own within a minute. If not, open the Moggtify app and click ", el("b", null, "Repair"), "."))),
          el("div", { class: "mogg-card" }, el("span", { class: "mogg-ico", html: ICONS.trash }),
            el("div", { class: "txt" }, el("div", { class: "nm" }, "Want plain Spotify back?"),
              el("div", { class: "ds" }, "Open the Moggtify app and choose ", el("b", null, "Remove Moggtify"), ". Spotify goes back to exactly how it was.")))),
        el("p", { class: "mogg-fine" }, "Not affiliated with Spotify.")));
    }
    draw();
    const off = bus.on("updatechange", draw);
    return { node: box, update() {}, dispose: off };
  }

  /* ------------------------------------------------------------------ */
  /* Configs – the whole setup as one JSON file or a short code          */
  /* ------------------------------------------------------------------ */
  // A config is plain data: designs, extras, extensions, apps and the
  // update mode. Loading one only ever applies whitelisted, validated
  // values, so a config from someone else can't smuggle anything in.

  const Config = {
    MARK: "config",
    CODE: "moggconfig:",
    catalog() {
      const c = CFG.catalog || {};
      const list = (a) => (Array.isArray(a) ? a.filter((x) => x && typeof x.id === "string") : []);
      return { extensions: list(c.extensions), apps: list(c.apps) };
    },
    extraIds() {
      const ids = EXTRAS.map((m) => m.id).filter(Boolean);
      for (const id of registry.keys()) if (!ids.includes(id)) ids.push(id);
      return ids;
    },
    activeIds(list) { return (Array.isArray(list) ? list : []).map((x) => x && x.id).filter((id) => typeof id === "string" && id !== PAGE.slice(1)); },
    build(name, part) {
      const want = (k) => !part || part === "all" || part === k;
      const extras = {};
      for (const id of this.extraIds()) extras[id] = isEnabled(id);
      const p = {
        moggtify: this.MARK, v: 1,
        name: cleanName(name, "My Moggtify"),
        created: new Date().toISOString(),
        app: VERSION,
        design: state.design,
        accent: Color.valid(state.accent) ? state.accent : "",
        custom: state.custom.map((d) => {
          const o = { id: d.id, name: d.name, flavor: d.flavor, effects: d.effects.slice() };
          if (d.src) o.src = { bg: d.src.bg, accent: d.src.accent }; else o.colors = Object.assign({}, d.colors);
          return o;
        }),
        extras,
        extensions: this.activeIds(CFG.extensions),
        apps: this.activeIds(CFG.apps),
      };
      const mode = Updates.info().mode;
      if (Updates.via === "bridge" && ["auto", "notify", "off"].includes(mode)) p.updates = mode;
      if (!want("designs")) { delete p.design; delete p.accent; delete p.custom; }
      if (!want("extras")) delete p.extras;
      if (!want("items") || WEB) { delete p.extensions; delete p.apps; }
      if (part && part !== "all") delete p.updates;
      return p;
    },
    encode(p) {
      try { return this.CODE + btoa(unescape(encodeURIComponent(JSON.stringify(p)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
      catch (_) { return ""; }
    },
    // Text (JSON, a config code or a design share code) → {kind, config}
    parse(text) {
      const s = String(text || "").trim();
      if (!s) throw new Error("Paste a config or choose a file first.");
      if (s.length > 300000) throw new Error("That's far too big for a Moggtify config.");
      if (/^mogg:/.test(s)) {
        const d = decodeDesign(s);
        if (!d) throw new Error("That design code is broken. Ask for a fresh one.");
        return { kind: "design", design: d };
      }
      let raw = null;
      if (s.startsWith(this.CODE)) {
        try {
          const b64 = s.slice(this.CODE.length).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
          raw = JSON.parse(decodeURIComponent(escape(atob(b64 + "===".slice((b64.length + 3) % 4)))));
        } catch (_) { throw new Error("That config code is broken. Copy it again – all of it."); }
      } else {
        try { raw = JSON.parse(s); } catch (_) { throw new Error("That isn't a Moggtify config. Use a .json file saved from this page, or a code that starts with moggconfig:"); }
      }
      return { kind: "config", config: this.clean(raw) };
    },
    clean(raw) {
      if (!raw || typeof raw !== "object" || raw.moggtify !== this.MARK) throw new Error("That isn't a Moggtify config.");
      if (raw.v !== 1) throw new Error("This config was made with a newer Moggtify. Update Moggtify, then try again.");
      const ids = (a, max) => (Array.isArray(a) ? Array.from(new Set(a.filter((x) => typeof x === "string" && x.length <= 64))).slice(0, max) : null);
      const p = { name: cleanName(raw.name, "Shared config"), app: typeof raw.app === "string" ? raw.app.slice(0, 20) : "" };
      p.custom = [];
      if (Array.isArray(raw.custom)) {
        for (const c of raw.custom.slice(0, MAX_CUSTOM)) {
          const d = sanitizeDesign(Object.assign({}, c, { id: typeof c?.id === "string" && /^my-[a-z0-9]{1,24}$/.test(c.id) ? c.id : "my-x" + Math.random().toString(36).slice(2, 10) }));
          if (d) p.custom.push(d);
        }
      }
      if (typeof raw.design === "string" && /^[a-z0-9-]{1,40}$/.test(raw.design) && (DESIGNS.some((d) => d.id === raw.design) || p.custom.some((d) => d.id === raw.design))) p.design = raw.design;
      if (raw.accent === "" || Color.valid(raw.accent)) p.accent = raw.accent ? Color.norm(raw.accent) : "";
      if (raw.extras && typeof raw.extras === "object") {
        const known = this.extraIds();
        p.extras = {};
        for (const id of known) if (has(raw.extras, id) && typeof raw.extras[id] === "boolean") p.extras[id] = raw.extras[id];
      }
      const cat = this.catalog();
      const keep = (list, catList) => (list ? list.filter((id) => catList.some((c) => c.id === id)) : null);
      const ex = keep(ids(raw.extensions, 64), cat.extensions);
      const ap = keep(ids(raw.apps, 64), cat.apps);
      if (ex) p.extensions = ex;
      if (ap) p.apps = ap;
      if (["auto", "notify", "off"].includes(raw.updates)) p.updates = raw.updates;
      return p;
    },
    sameDesign(x, d) {
      return x.name === d.name && x.flavor === d.flavor && x.effects.join() === d.effects.join() && COLOR_KEYS.every((k) => x.colors[k] === d.colors[k]);
    },
    // What loading p would change, grouped so each group can be skipped.
    diff(p) {
      const name = (id) => { const d = designById(id) || p.custom.find((x) => x.id === id); return d ? d.name || d.id : id; };
      const groups = [];
      // designs
      const lines = [];
      const fresh = p.custom.filter((d) => !state.custom.some((x) => this.sameDesign(x, d)));
      if (p.design && p.design !== state.design) lines.push(name(state.design) + " → " + name(p.design));
      if (has(p, "accent") && p.accent !== (state.accent || "")) lines.push(p.accent ? "Accent color " + p.accent : "The design's own accent color");
      if (fresh.length) lines.push(fresh.length === 1 ? "1 own design: " + fresh[0].name : fresh.length + " own designs: " + fresh.slice(0, 4).map((d) => d.name).join(", ") + (fresh.length > 4 ? " …" : ""));
      if (lines.length) groups.push({ id: "designs", label: "Designs", icon: ICONS.designs, lines });
      // extras
      if (p.extras) {
        const meta = (id) => EXTRAS.find((m) => m.id === id);
        const on = [], off = [];
        for (const [id, v] of Object.entries(p.extras)) if (v !== isEnabled(id)) (v ? on : off).push((meta(id) || {}).name || id);
        const l = [];
        if (on.length) l.push("On: " + on.join(", "));
        if (off.length) l.push("Off: " + off.join(", "));
        if (l.length) groups.push({ id: "extras", label: "Extras", icon: ICONS.extras, lines: l });
      }
      // extensions + apps
      const cat = this.catalog();
      const now = { extensions: this.activeIds(CFG.extensions), apps: this.activeIds(CFG.apps) };
      const l2 = [];
      for (const key of WEB ? [] : ["extensions", "apps"]) {
        if (!p[key]) continue;
        const nm = (id) => (cat[key].find((c) => c.id === id) || {}).name || id;
        const on = p[key].filter((id) => !now[key].includes(id)).map(nm);
        const off = now[key].filter((id) => !p[key].includes(id) && cat[key].some((c) => c.id === id && !c.required)).map(nm);
        const what = key === "apps" ? "Apps" : "Extensions";
        if (on.length) l2.push(what + " on: " + on.join(", "));
        if (off.length) l2.push(what + " off: " + off.join(", "));
      }
      if (l2.length) groups.push({ id: "items", label: "Extensions & apps", icon: ICONS.store, lines: l2, restart: true });
      // update mode
      if (p.updates && Updates.via === "bridge" && p.updates !== Updates.info().mode) {
        groups.push({ id: "updates", label: "Updates", icon: ICONS.update, lines: [{ auto: "Install updates automatically", notify: "Ask before updating", off: "Don't check for updates" }[p.updates]] });
      }
      return groups;
    },
    // Apply the chosen groups. Returns {restart} when Spotify needs one.
    async apply(p, pick) {
      const out = { restart: false, error: "" };
      if (pick.designs) {
        let n = 0;
        for (const d of p.custom) {
          const twin = state.custom.find((x) => this.sameDesign(x, d));
          if (twin) { if (p.design === d.id) p.design = twin.id; continue; }
          if (state.custom.length >= MAX_CUSTOM) break;
          if (state.custom.some((x) => x.id === d.id)) {
            const id = "my-" + (Date.now() + n++).toString(36);
            if (p.design === d.id) p.design = id;
            d.id = id;
          }
          state.custom.push(d);
        }
        if (has(p, "accent")) state.accent = p.accent;
        saveState();
        if (p.design && designById(p.design) && p.design !== state.design) design.set(p.design);
        else renderDesign();
      }
      if (pick.extras && p.extras) {
        for (const [id, v] of Object.entries(p.extras)) if (v !== isEnabled(id)) setExtraEnabled(id, v);
      }
      if (pick.items && (p.extensions || p.apps) && !WEB) {
        if (!BRIDGE) out.error = "Extensions and apps need the Moggtify helper. Open the Moggtify app and click Repair, then load the config again.";
        else {
          try {
            const r = await Updates.bridge("/v1/config", true, { extensions: p.extensions, apps: p.apps });
            out.restart = !!(r && r.changed);
          } catch (e) { out.error = "Extensions and apps couldn't be switched: " + (e && e.message === "unreachable" ? "the Moggtify helper isn't running." : (e && e.message) || "the Moggtify helper said no."); }
        }
      }
      if (pick.updates && p.updates) await Updates.setMode(p.updates);
      return out;
    },
  };

  function renderConfigTab() {
    const box = el("div", { class: "mogg-cfg" });
    const PARTS = [
      ["all", "All"],
      ["designs", "Designs"],
      ["extras", "Extras"],
      ["items", "Extensions & apps"],
    ].filter(([id]) => !(WEB && id === "items"));
    const partLabel = { designs: "designs", extras: "extras", items: "extensions & apps" };
    let loaded = null;    // {config, groups, only}
    let errText = "", applying = false, restartNote = false, wantPart = "all";

    // ---- export ----
    async function exportConfig(part) {
      const p = Config.build("My Moggtify", part);
      const suffix = part === "all" ? "" : " (" + partLabel[part] + ")";
      if (BRIDGE && Updates.via !== "github") {
        try {
          const r = await Updates.bridge("/v1/config/save", true, { name: suffix ? partLabel[part] : "", config: p });
          toast("Saved to Downloads: " + String(r.path || "").split("\\").pop(), 4000);
          return;
        } catch (_) { /* fall back to a browser download */ }
      }
      try {
        const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: "application/json" })), download: "Moggtify config" + suffix + ".json", style: { display: "none" } });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast("Config saved – check your Downloads folder.");
      } catch (_) {
        toast(copyText(Config.encode(p)) ? "Couldn't save a file here – the config code is on your clipboard instead." : "Couldn't save the config.");
      }
    }
    function copyCode() {
      const code = Config.encode(Config.build("My Moggtify", "all"));
      toast(code && copyText(code) ? "Config code copied – paste it anywhere to share it" : "Couldn't copy the code.");
    }

    // ---- import ----
    const fileInput = el("input", { type: "file", accept: ".json,application/json,text/plain", hidden: true, onchange: () => { const f = fileInput.files && fileInput.files[0]; if (f) readFile(f); fileInput.value = ""; } });
    function pick(part) { wantPart = part; fileInput.click(); }
    function readFile(f) {
      if (f.size > 300000) { errText = "That file is far too big for a Moggtify config."; draw(); return; }
      const r = new FileReader();
      r.onload = () => load(String(r.result || ""));
      r.onerror = () => { errText = "Couldn't read that file."; draw(); };
      r.readAsText(f);
    }
    function load(text) {
      errText = ""; loaded = null;
      try {
        const res = Config.parse(text);
        if (res.kind === "design") {
          design.save(generateDesign(res.design));
          toast("Design “" + res.design.name + "” added to your designs");
        } else {
          const only = wantPart;
          const groups = Config.diff(res.config).filter((g) => only === "all" || g.id === only);
          if (!groups.length) toast(only === "all" ? "Nothing to change – you already have this config." : "Nothing to change in " + partLabel[only] + ".");
          else loaded = { config: res.config, groups };
        }
      } catch (e) { errText = e.message || "That didn't work."; }
      wantPart = "all";
      draw();
    }
    async function apply() {
      if (!loaded || applying) return;
      const { config, groups } = loaded;
      applying = true; draw();
      const r = await Config.apply(config, Object.fromEntries(groups.map((g) => [g.id, true])));
      applying = false; loaded = null;
      errText = r.error;
      if (r.restart) restartNote = true;
      toast(r.error ? "Config imported, with one problem – see below" : "Config imported");
      draw();
    }

    // Drop a file (or a code) anywhere on the tab; Ctrl+V pastes a code.
    let depth = 0;
    box.addEventListener("dragenter", (e) => { e.preventDefault(); depth++; box.classList.add("dropping"); });
    box.addEventListener("dragover", (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; });
    box.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; box.classList.remove("dropping"); } });
    box.addEventListener("drop", (e) => {
      e.preventDefault(); depth = 0; box.classList.remove("dropping");
      wantPart = "all";
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) readFile(f); else if (e.dataTransfer) load(e.dataTransfer.getData("text"));
    });
    const onPaste = (e) => {
      if (!box.isConnected || /^(input|textarea)$/i.test((e.target && e.target.tagName) || "")) return;
      const t = e.clipboardData && e.clipboardData.getData("text");
      if (t && /^\s*(moggconfig:|mogg:|\{)/.test(t)) { e.preventDefault(); wantPart = "all"; load(t); }
    };
    document.addEventListener("paste", onPaste);

    const btn = (label, onclick, main) => el("button", { type: "button", class: "mogg-btn" + (main ? " mogg-cfg-main" : " mogg-cfg-part"), onclick }, label);
    function draw() {
      box.textContent = "";
      box.append(
        el("div", { class: "mogg-cfg-drop", "aria-hidden": "true" }, el("span", { html: ICONS.upload }), "Drop your config to import it"),
        fileInput,
        el("h3", { class: "mogg-cfg-h" }, "Backup & restore"),
        el("p", { class: "mogg-cfg-p" }, "Export your Moggtify config as a JSON file and import it again – on another PC, after a reinstall, or from a friend."),
        el("div", { class: "mogg-cfg-warn" }, el("span", { html: ICONS.info }), "Private data, like the key Spotify uses to talk to Moggtify, is never exported."),
        el("div", { class: "mogg-cfg-warn" }, el("span", { html: ICONS.info }), "Importing replaces the parts you pick. Export first if you want to keep your current setup."),
        el("h4", { class: "mogg-cfg-sub" }, "What's in a config"),
        el("p", { class: "mogg-cfg-p" }, "Design and accent, your own designs, extras, extensions & apps, update setting"));

      const imp = el("section", { class: "mogg-cfg-sec" },
        el("h4", { class: "mogg-cfg-sub" }, "Import"),
        el("p", { class: "mogg-cfg-p" }, "Pick a config file, drop it anywhere here, or paste a code with Ctrl+V. You see what changes before anything happens."),
        el("div", { class: "mogg-cfg-btns" }, PARTS.map(([id, label]) => btn(id === "all" ? "Import all" : "Import " + label.toLowerCase(), () => pick(id), id === "all"))));
      box.append(imp);
      if (errText) imp.append(el("div", { class: "mogg-cfg-warn bad" }, el("span", { html: ICONS.info }), errText));

      if (loaded) {
        const { config, groups } = loaded;
        imp.append(el("div", { class: "mogg-cfg-preview" },
          el("div", { class: "mogg-cfg-preview-h" }, "Import “" + config.name + "”" + (config.app ? " · made with Moggtify " + config.app : "")),
          el("ul", null, groups.map((g) => el("li", null, el("b", null, g.label + (g.restart ? " (restarts Spotify)" : "") + ": "), g.lines.join(" · ")))),
          el("div", { class: "mogg-cfg-btns" },
            el("button", { type: "button", class: "mogg-btn mogg-cfg-main", disabled: applying, onclick: apply }, applying ? "Importing …" : "Import"),
            el("button", { type: "button", class: "mogg-btn mogg-cfg-ghost", onclick: () => { loaded = null; draw(); } }, "Cancel"))));
      }
      if (restartNote) {
        imp.append(el("div", { class: "mogg-cfg-warn ok" }, el("span", { html: ICONS.refresh }),
          el("span", null, "Extensions and apps switch with a restart (or the next time Spotify closes). "),
          el("button", { type: "button", class: "mogg-cfg-link", onclick: () => Updates.restart() }, "Restart Spotify now")));
      }

      box.append(el("section", { class: "mogg-cfg-sec" },
        el("h4", { class: "mogg-cfg-sub" }, "Export"),
        el("p", { class: "mogg-cfg-p" }, "Saves your current config to your Downloads folder."),
        el("div", { class: "mogg-cfg-btns" },
          PARTS.map(([id, label]) => btn(id === "all" ? "Export all" : "Export " + label.toLowerCase(), () => exportConfig(id), id === "all")),
          el("button", { type: "button", class: "mogg-cfg-link", onclick: copyCode }, "Copy as code"))));
    }
    draw();
    return { node: box, update() {}, dispose() { document.removeEventListener("paste", onPaste); } };
  }

  /* ------------------------------------------------------------------ */
  /* The Moggtify Hub – its own page (or a dialog)                      */
  /* ------------------------------------------------------------------ */

  const TAB_ALIAS = { installed: "marketplace", about: "updates", backup: "config", profile: "config", configs: "config" };
  const TABS = [
    { id: "designs", label: "Designs", sub: "Recolor Spotify in one click. Changes apply live and stay after restarts.", render: renderDesignsTab },
    { id: "studio", label: "Studio", sub: "Mix your own design. Two colors are enough – Moggtify builds the rest.", render: renderStudioTab },
    { id: "extras", label: "Extras", sub: "Small upgrades that run inside Spotify. Switch them on or off any time.", render: renderExtrasTab },
    { id: "marketplace", label: "Marketplace", sub: "Community themes, extensions and apps – and what Moggtify set up for you.", render: renderMarketplaceTab },
    { id: "config", label: "Config", sub: "Save your whole setup as a config file, restore it, or load one from a friend.", render: renderConfigTab },
    { id: "updates", label: "Updates", sub: "Moggtify keeps itself up to date from GitHub.", render: renderUpdatesTab },
  ];
  if (WEB) TABS.splice(TABS.findIndex((t) => t.id === "marketplace"), 1); // Spicetify's Marketplace is desktop-only
  const tabId = (id) => { id = TAB_ALIAS[id] || id; return TABS.some((t) => t.id === id) ? id : null; };
  // For parts of the runtime in their own file (Listen together). Tabs added
  // before the hub opens show up in it; "before" names the tab to sit in front of.
  function addTab(def) {
    if (!def || !def.id || typeof def.render !== "function" || TABS.some((t) => t.id === def.id)) return () => {};
    const t = { id: String(def.id), label: String(def.label || def.id), sub: String(def.sub || ""), render: def.render };
    const at = TABS.findIndex((x) => x.id === (def.before || "config"));
    TABS.splice(at < 0 ? TABS.length : at, 0, t);
    for (const a of def.aliases || []) if (!TABS.some((x) => x.id === a)) TAB_ALIAS[a] = t.id;
    return () => { const i = TABS.indexOf(t); if (i >= 0) TABS.splice(i, 1); };
  }
  const storedTab = () => { try { return tabId(localStorage.getItem(TAB_KEY)); } catch (_) { return null; } };

  // One view, two hosts: the page (custom app) or the dialog fallback.
  function createHubView(kind, onClose) {
    const tabButtons = TABS.map((t) => el("button", {
      type: "button", role: "tab", id: "mogg-tab-" + t.id, class: "mogg-tab", "data-tab": t.id,
      "aria-controls": "mogg-hub-panel", "aria-selected": "false", tabindex: "-1",
      onclick: () => view.select(t.id),
    }, t.label));
    const subEl = el("p", { class: "mogg-sub" });
    const pill = el("button", { type: "button", class: "mogg-pill", hidden: true, onclick: () => view.select("updates", { focus: true }) });
    const panel = el("div", { class: "mogg-panel", id: "mogg-hub-panel", role: "tabpanel", tabindex: "-1" });
    const node = el("div", { class: "mogg-ui mogg-hubview " + kind, role: kind === "dialog" ? "dialog" : "region", "aria-modal": kind === "dialog" ? "true" : null, "aria-label": "Moggtify" },
      el("header", { class: "mogg-top" },
        el("div", { class: "mogg-top-row" },
          el("span", { class: "mogg-badge", html: ICONS.m }),
          el("div", { class: "mogg-titles" }, el("h1", { class: "mogg-h1" }, "Moggtify", el("i", null, ".")), subEl),
          pill,
          kind === "dialog" ? el("button", { type: "button", class: "mogg-x", "aria-label": "Close Moggtify", title: "Close (Esc)", html: ICONS.close, onclick: onClose }) : null),
        el("nav", { class: "mogg-tabs", role: "tablist", "aria-label": "Moggtify sections" }, tabButtons)),
      panel);

    let current = null;
    const syncPill = () => {
      const i = Updates.info();
      const show = i.available || i.state === "ready" || i.state === "downloading" || i.state === "installing";
      pill.hidden = !show;
      if (show) {
        pill.textContent = "";
        pill.append(el("i", { "aria-hidden": "true" }), i.state === "ready" ? "Ready: v" + i.version : i.available ? "Update v" + i.version : "Updating …");
      }
    };
    const offUpd = bus.on("updatechange", syncPill);
    const view = {
      node,
      tab: null,
      select(id, opts) {
        const t = TABS.find((x) => x.id === tabId(id)) || TABS[0];
        view.tab = hub.tab = t.id;
        try { localStorage.setItem(TAB_KEY, t.id); } catch (_) {}
        for (const b of tabButtons) {
          const on = b.dataset.tab === t.id;
          b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
        }
        subEl.textContent = t.sub;
        panel.setAttribute("aria-labelledby", "mogg-tab-" + t.id);
        view.leave();
        let v;
        try { v = t.render(); } catch (e) { warn("hub tab", t.id, e); v = { node: el("p", { class: "mogg-empty" }, "This section failed to load.") }; }
        current = v;
        panel.textContent = "";
        panel.append(el("div", { class: "mogg-pane" }, v.node));
        if (kind === "dialog") panel.scrollTop = 0;
        if (opts && opts.focus) view.focusTab();
      },
      leave() {
        const v = current;
        current = null;
        if (v && typeof v.dispose === "function") { try { v.dispose(); } catch (e) { warn("hub dispose", e); } }
      },
      refresh() { if (current && current.update) { try { current.update(); } catch (e) { warn("hub refresh", e); } } },
      focusTab() {
        const b = tabButtons.find((x) => x.getAttribute("aria-selected") === "true");
        if (b) { try { b.focus({ preventScroll: true }); } catch (_) {} }
      },
      dispose() { view.leave(); offUpd(); node.remove(); },
    };
    node.addEventListener("keydown", (e) => {
      const tabBtn = e.target && e.target.closest && e.target.closest(".mogg-tab");
      if (tabBtn && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const i = TABS.findIndex((t) => t.id === tabBtn.dataset.tab);
        const n = e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
        view.select(TABS[n].id, { focus: true });
      }
    });
    syncPill();
    return view;
  }

  const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

  const hub = {
    view: null, host: "", pageHost: null, dialogRoot: null, tab: null, lastFocus: null, sections: [], closeTimer: 0,
    isOpen() { return !!this.view; },
    startTab() { return this.tab || storedTab() || "designs"; },
    open(tab) {
      const t = tabId(tab);
      if (t) this.tab = t;
      if (this.view) { this.view.select(this.startTab(), { focus: true }); return; }
      if (pageAvailable() && (onPage() || navigate(PAGE))) return;
      this.openDialog();
    },
    select(tab, opts) { if (this.view) this.view.select(tab, opts); else this.open(tab); },
    close() { if (this.host === "dialog") this.closeDialog(); },
    toggle(tab) {
      if (this.host === "dialog") { this.closeDialog(); return; }
      if (this.host === "page") { const H = history(); if (H && typeof H.goBack === "function" && tryCall(() => H.goBack())) return; }
      this.open(tab);
    },

    // Called by the custom app (runtime/app/index.js).
    mountPage(container, host) {
      if (!container) return;
      this.embedHost = host && typeof host.embed === "function" && host.portals ? host : null;
      pageSeen = true;
      if (this.host === "dialog") this.destroyDialog();
      if (this.view) this.view.dispose();
      setStyle("ui", UI_CSS);
      this.view = createHubView("page");
      this.host = "page";
      this.pageHost = container;
      container.textContent = "";
      container.append(this.view.node);
      this.view.select(this.startTab());
      bus.emit("hubopen", this.tab);
    },
    unmountPage(container) {
      if (this.host !== "page" || (container && this.pageHost !== container)) return;
      this.view.dispose();
      this.view = null; this.host = ""; this.pageHost = null; this.embedHost = null;
      bus.emit("hubclose");
    },

    openDialog() {
      if (this.dialogRoot) this.destroyDialog();
      if (!document.body) return;
      setStyle("ui", UI_CSS);
      const active = document.activeElement;
      this.lastFocus = active && active !== document.body ? active : null;
      this.view = createHubView("dialog", () => this.closeDialog());
      this.host = "dialog";
      this.dialogRoot = el("div", { class: "mogg-ui mogg-hub-root", "data-state": "" },
        el("div", { class: "mogg-hub-scrim", onclick: () => this.closeDialog() }),
        this.view.node);
      this.dialogRoot.addEventListener("keydown", (e) => this.onDialogKey(e));
      document.body.appendChild(this.dialogRoot);
      this.view.select(this.startTab());
      void this.dialogRoot.offsetWidth; // commit the closed state so the open state animates
      this.dialogRoot.dataset.state = "open";
      this.view.focusTab();
      bus.emit("hubopen", this.tab);
    },
    closeDialog() {
      const root = this.dialogRoot;
      if (!root || root.dataset.state === "closing") return;
      root.dataset.state = "closing";
      if (this.view) this.view.leave();
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => { if (this.dialogRoot === root) this.destroyDialog(); }, reducedMotion() ? 0 : 200);
      const f = this.lastFocus;
      this.lastFocus = null;
      if (f && f.isConnected && typeof f.focus === "function") { try { f.focus({ preventScroll: true }); } catch (_) {} }
      this.view = null; this.host = "";
      bus.emit("hubclose");
    },
    destroyDialog() {
      if (this.host === "dialog" && this.view) { this.view.dispose(); this.view = null; this.host = ""; }
      if (this.dialogRoot) this.dialogRoot.remove();
      this.dialogRoot = null;
    },
    onDialogKey(e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.closeDialog(); return; }
      const box = this.view && this.view.node;
      if (e.key === "Tab" && box) {
        const f = $$(FOCUSABLE, box).filter((n) => n.getClientRects().length && n.tabIndex >= 0);
        if (f.length) {
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        }
      }
      // Keep Spotify's own keyboard shortcuts out while the dialog has focus.
      e.stopPropagation();
    },

    refresh() { if (this.view) this.view.refresh(); },
    addSection(def) {
      if (typeof def === "function") def = { render: def };
      if (!def || typeof def.render !== "function") return () => {};
      const s = Object.assign({ tab: "extras" }, def);
      this.sections.push(s);
      this.refresh();
      return () => { const i = this.sections.indexOf(s); if (i >= 0) this.sections.splice(i, 1); this.refresh(); };
    },
  };
  bus.on("designchange", () => hub.refresh());
  bus.on("extrachange", () => hub.refresh());

  /* ------------------------------------------------------------------ */
  /* UI styles                                                           */
  /* ------------------------------------------------------------------ */

  // The progress bar of the Updates tab and of the update card.
  const BAR_CSS = `
.mogg-upd-bar{position:relative;height:5px;border-radius:99px;background:rgba(var(--mh-rgb,255,255,255),.14);overflow:hidden}
.mogg-upd-bar>i{position:absolute;inset:0 auto 0 0;border-radius:inherit;background:linear-gradient(90deg,var(--mh-accent,#1ed760),rgba(255,255,255,.85),var(--mh-accent,#1ed760));background-size:200% 100%;animation:mogg-shine 1.4s linear infinite;transition:width .4s ease}
.mogg-upd-bar.busy>i{width:38%;animation:mogg-indet 1.3s cubic-bezier(.4,0,.2,1) infinite}
@keyframes mogg-shine{to{background-position:-200% 0}}
@keyframes mogg-indet{from{transform:translateX(-110%)}to{transform:translateX(280%)}}`;

  const UI_CSS = `
html[data-mogg-vt]::view-transition-old(root){animation:mogg-vt-out .3s cubic-bezier(.4,0,.2,1) both!important}
html[data-mogg-vt]::view-transition-new(root){animation:mogg-vt-in .3s cubic-bezier(.4,0,.2,1) both!important}
@keyframes mogg-vt-out{to{opacity:0}}
@keyframes mogg-vt-in{from{opacity:0}}

.mogg-ui,.mogg-ui *,.mogg-ui *::before,.mogg-ui *::after{box-sizing:border-box}

/* ---- the view (page or dialog) ---- */
.mogg-hubview{
--mh-text:var(--spice-text,#fff);--mh-sub:var(--spice-subtext,#b3b3b3);--mh-frame:var(--spice-sidebar,#000);--mh-base:var(--spice-main,#121212);
--mh-rgb:var(--spice-rgb-text,255,255,255);--mh-line:rgba(var(--mh-rgb),.08);--mh-fill:rgba(var(--mh-rgb),.05);--mh-fill2:rgba(var(--mh-rgb),.09);--mh-fill3:rgba(var(--mh-rgb),.15);
--mh-accent:var(--spice-button-active,#1ed760);--mh-accent-rgb:var(--spice-rgb-button-active,30,215,96);--mh-on-accent:var(--mogg-accent-text,#000);
--mh-ease:cubic-bezier(.2,.8,.2,1);--mh-pad:var(--content-spacing,24px);
position:relative;display:flex;flex-direction:column;min-width:0;
font-family:var(--encore-body-font-stack,"SpotifyMixUI","CircularSp",system-ui,"Segoe UI",sans-serif);font-size:14px;line-height:1.4;font-weight:400;letter-spacing:normal;text-transform:none;color:var(--mh-text);-webkit-font-smoothing:antialiased;text-align:start}
.mogg-hubview h1,.mogg-hubview h2,.mogg-hubview h3,.mogg-hubview p,.mogg-hubview dl,.mogg-hubview dd,.mogg-hubview ul{margin:0}
.mogg-hubview :focus{outline:none}
.mogg-hubview :focus-visible{outline:2px solid var(--mh-accent);outline-offset:2px}

.mogg-top{position:sticky;top:0;z-index:3;container-type:inline-size;padding:28px var(--mh-pad) 0;background:linear-gradient(180deg,rgba(var(--mh-accent-rgb),.16),rgba(var(--mh-accent-rgb),0) 100%),var(--mh-base);box-shadow:0 1px 0 var(--mh-line)}
.mogg-top-row{display:flex;align-items:center;gap:16px;min-width:0}
.mogg-badge{position:relative;flex:none;width:52px;height:52px;border-radius:14px;display:grid;place-items:center;color:#02130a;
background:linear-gradient(150deg,#8af6bb 0%,#1ed760 50%,#0f8f3f 100%);box-shadow:inset 0 1px 0 rgba(255,255,255,.5),inset 0 -1px 0 rgba(0,0,0,.18),0 10px 26px -10px rgba(30,215,96,.8)}
.mogg-badge svg{width:60%;height:60%;stroke-width:3.3}
.mogg-titles{flex:1;min-width:0}
.mogg-h1{font-family:var(--encore-title-font-stack,inherit);font-size:32px;font-weight:800;letter-spacing:-.04em;line-height:1.05;color:var(--mh-text)}
.mogg-h1 i{font-style:normal;color:var(--mh-accent)}
.mogg-sub{margin-top:6px!important;font-size:14px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-pill{all:unset;box-sizing:border-box;cursor:pointer;flex:none;display:inline-flex;align-items:center;gap:9px;height:34px;padding:0 15px 0 12px;border-radius:99px;background:rgba(var(--mh-accent-rgb),.16);color:var(--mh-accent);font-size:13px;font-weight:700;box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.35);transition:background-color .15s ease,transform .18s var(--mh-ease)}
.mogg-pill[hidden]{display:none}
.mogg-pill:hover{background:rgba(var(--mh-accent-rgb),.24);transform:scale(1.03)}
.mogg-pill i{width:8px;height:8px;border-radius:50%;background:var(--mh-accent);box-shadow:0 0 0 0 rgba(var(--mh-accent-rgb),.6);animation:mogg-ping 1.8s ease-out infinite}
@keyframes mogg-ping{70%{box-shadow:0 0 0 8px rgba(var(--mh-accent-rgb),0)}100%{box-shadow:0 0 0 0 rgba(var(--mh-accent-rgb),0)}}
/* Plain words, sized to the page. All of them stay in sight: when they don't fit in one row, they wrap. */
.mogg-tabs{display:flex;flex-wrap:wrap;gap:2px .9em;padding:18px 0 14px;font-family:var(--encore-title-font-stack,inherit);font-size:clamp(18px,3.1cqi,24px);font-weight:700;line-height:1.35;letter-spacing:-.01em}
.mogg-tab{all:unset;cursor:pointer;border-radius:6px;color:rgba(var(--mh-rgb),.5);transition:color .15s ease}
.mogg-tab:hover{color:rgba(var(--mh-rgb),.8)}
.mogg-tab[aria-selected="true"]{color:var(--mh-text)}
.mogg-panel{padding:22px var(--mh-pad) 56px;min-width:0}
.mogg-panel:focus-visible{outline:none}
.mogg-page-host{min-height:100%}
.mogg-hubview.page .mogg-pane{max-width:1240px}

/* ---- dialog fallback ---- */
.mogg-hub-root{position:fixed;inset:0;z-index:2147482500;display:grid;place-items:center}
.mogg-hub-root[data-state="closing"]{pointer-events:none}
.mogg-hub-scrim{position:absolute;inset:0;background:rgba(0,0,0,.55);opacity:0;transition:opacity .22s ease}
.mogg-hub-root[data-state="open"]>.mogg-hub-scrim{opacity:1}
.mogg-hub-root[data-state="closing"]>.mogg-hub-scrim{transition-duration:.18s}
.mogg-hubview.dialog{width:min(1000px,calc(100vw - 48px));height:min(680px,calc(100vh - 80px));border-radius:18px;overflow:hidden;background:var(--mh-base);
box-shadow:0 0 0 1px var(--mh-line),0 40px 100px -24px rgba(0,0,0,.85);
opacity:0;transform:translateY(14px) scale(.985);transition:opacity .24s var(--mh-ease),transform .36s var(--mh-ease)}
.mogg-hubview.dialog .mogg-top{position:relative;padding-top:24px}
.mogg-hubview.dialog .mogg-panel{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(var(--mh-rgb),.22) transparent}
.mogg-hub-root[data-state="open"]>.mogg-hubview{opacity:1;transform:none}
.mogg-hub-root[data-state="closing"]>.mogg-hubview{opacity:0;transform:translateY(8px) scale(.99);transition:opacity .15s ease-in,transform .18s ease-in}
.mogg-x{all:unset;box-sizing:border-box;cursor:pointer;flex:none;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;color:var(--mh-sub);background:var(--mh-fill);transition:color .15s ease,background-color .15s ease,transform .15s var(--mh-ease)}
.mogg-x svg{width:16px;height:16px}
.mogg-x:hover{color:var(--mh-text);background:var(--mh-fill2);transform:scale(1.06)}
.mogg-hub kbd,.mogg-hubview kbd{display:inline-block;font:700 11px/1 var(--encore-body-font-stack,system-ui,sans-serif);padding:4px 6px;border-radius:5px;background:var(--mh-fill2);color:var(--mh-text);box-shadow:inset 0 -1px 0 rgba(0,0,0,.3)}

/* ---- marketplace tab ---- */
.mogg-market{min-height:60vh}
.mogg-market-slot{margin:0 -8px}
.mogg-market-slot>.marketplace-tabBar{margin:0 8px 4px;width:auto}
.mogg-market-slot>.marketplace-tabBar-nav{-webkit-app-region:no-drag;pointer-events:auto}
.mogg-market-slot>.marketplace-tabBar .marketplace-tabBar-header{display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0;list-style:none}
.mogg-market-slot>.marketplace-tabBar .marketplace-tabBar-headerItemLink{text-decoration:none!important;margin:0;padding:8px 16px;border-radius:999px;font-size:14px;font-weight:700;color:var(--mh-text);background:rgba(var(--mh-rgb),.07);transition:background .15s ease}
.mogg-market-slot>.marketplace-tabBar .marketplace-tabBar-headerItemLink:hover{background:rgba(var(--mh-rgb),.14)}
.mogg-market-slot>.marketplace-tabBar .marketplace-tabBar-active{background:var(--mh-text);color:var(--mh-base)}
.mogg-market-slot>.marketplace-tabBar .marketplace-tabBar-active:hover{background:var(--mh-text)}
.mogg-market-slot .contentSpacing{padding-left:8px!important;padding-right:8px!important}
.mogg-market-loading{display:flex;align-items:center;justify-content:center;gap:12px;min-height:240px;font-size:14px;font-weight:700;color:var(--mh-sub)}
.mogg-market-loading i{width:22px;height:22px;border-radius:50%;border:2.5px solid rgba(var(--mh-rgb),.2);border-top-color:var(--mh-accent);animation:mogg-spin .8s linear infinite}
@keyframes mogg-spin{to{transform:rotate(360deg)}}
.mogg-market-builtin{margin-top:32px;border-top:1px solid var(--mh-line);padding-top:6px}
.mogg-market-builtin>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:10px;padding:12px 0;font-size:15px;font-weight:800;color:var(--mh-text)}
.mogg-market-builtin>summary::-webkit-details-marker{display:none}
.mogg-market-builtin>summary::before{content:"";width:8px;height:8px;border-right:2px solid var(--mh-sub);border-bottom:2px solid var(--mh-sub);transform:rotate(-45deg);transition:transform .2s ease}
.mogg-market-builtin[open]>summary::before{transform:rotate(45deg)}
.mogg-market-builtin>summary span{font-size:13px;font-weight:600;color:var(--mh-sub)}
.mogg-market-builtin .mogg-sec{margin-top:14px}

/* ---- config tab ---- */
.mogg-cfg{position:relative;max-width:720px;min-height:60vh;padding-bottom:24px}
.mogg-cfg-h{margin:0;font-size:20px;font-weight:800;letter-spacing:-.02em;color:var(--mh-text)}
.mogg-cfg-sub{margin:22px 0 0;font-size:15px;font-weight:800;color:var(--mh-text)}
.mogg-cfg-p{margin:6px 0 0;font-size:13.5px;line-height:1.5;color:var(--mh-sub)}
.mogg-cfg-warn{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:12px;padding:11px 14px;border-radius:8px;background:rgba(245,166,35,.14);box-shadow:inset 0 0 0 1px rgba(245,166,35,.45);font-size:13px;font-weight:600;line-height:1.45;color:var(--mh-text)}
.mogg-cfg-warn>span:first-child{flex:none;display:grid;color:#f5a623}
.mogg-cfg-warn svg{width:18px;height:18px}
.mogg-cfg-warn.bad{background:rgba(226,33,52,.12);box-shadow:inset 0 0 0 1px rgba(226,33,52,.5)}
.mogg-cfg-warn.bad>span:first-child{color:#f15e6c}
.mogg-cfg-warn.ok{background:rgba(var(--mh-accent-rgb),.12);box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.4)}
.mogg-cfg-warn.ok>span:first-child{color:var(--mh-accent)}
.mogg-cfg-sec{margin-top:26px;padding-top:4px;border-top:1px solid var(--mh-line)}
.mogg-cfg-btns{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}
.mogg-btn.mogg-cfg-main{background:var(--mh-text);color:var(--mh-frame,#121212)}
.mogg-btn.mogg-cfg-main:hover{background:var(--mh-text);filter:brightness(.92)}
.mogg-btn.mogg-cfg-part{background:rgba(var(--mh-accent-rgb),.16);color:var(--mh-text);box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.35)}
.mogg-btn.mogg-cfg-part:hover{background:rgba(var(--mh-accent-rgb),.26)}
.mogg-cfg-link{all:unset;cursor:pointer;margin-left:6px;font-size:13px;font-weight:700;color:var(--mh-sub);text-decoration:underline;text-underline-offset:3px}
.mogg-cfg-link:hover{color:var(--mh-text)}
.mogg-cfg-link:focus-visible{outline:2px solid var(--mh-accent);outline-offset:2px;border-radius:3px}
.mogg-cfg-preview{margin-top:14px;padding:14px 16px;border-radius:10px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-cfg-preview-h{font-size:14px;font-weight:800;color:var(--mh-text)}
.mogg-cfg-preview ul{margin:8px 0 0;padding:0 0 0 18px;display:grid;gap:4px;font-size:13px;line-height:1.45;color:var(--mh-sub)}
.mogg-cfg-preview b{color:var(--mh-text)}
.mogg-btn.mogg-cfg-ghost{background:transparent;box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-cfg-drop{position:absolute;inset:-8px;z-index:5;display:none;place-content:center;justify-items:center;gap:12px;border-radius:14px;border:2px dashed var(--mh-accent);background:color-mix(in srgb,var(--mh-base) 84%,transparent);backdrop-filter:blur(4px);font-size:17px;font-weight:800;color:var(--mh-text);pointer-events:none}
.mogg-cfg-drop span{display:grid;place-items:center;width:52px;height:52px;border-radius:50%;background:rgba(var(--mh-accent-rgb),.18);color:var(--mh-accent)}
.mogg-cfg-drop svg{width:26px;height:26px}
.mogg-cfg.dropping .mogg-cfg-drop{display:grid;animation:mogg-cfg-in .16s ease}
@keyframes mogg-cfg-in{from{opacity:0;transform:scale(.98)}}

/* ---- updates tab ---- */
.mogg-updcard{display:flex;align-items:center;gap:18px;padding:20px 22px;border-radius:14px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-updcard[data-tone="new"]{background:linear-gradient(115deg,rgba(var(--mh-accent-rgb),.2),rgba(var(--mh-accent-rgb),.05) 60%,var(--mh-fill));box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.3)}
.mogg-updcard[data-tone="bad"]{box-shadow:inset 0 0 0 1px rgba(226,33,52,.45)}
.mogg-updcard-ico{flex:none;width:48px;height:48px;border-radius:12px;display:grid;place-items:center;background:rgba(var(--mh-accent-rgb),.16);color:var(--mh-accent)}
.mogg-updcard-ico svg{width:24px;height:24px}
.mogg-updcard .txt{flex:1;min-width:0}
.mogg-updcard h3{font-size:18px;font-weight:800;letter-spacing:-.02em;color:var(--mh-text)}
.mogg-updcard p{margin-top:4px;font-size:13.5px;color:var(--mh-sub);overflow-wrap:anywhere}
.mogg-updcard .acts{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.mogg-updcard .mogg-upd-bar{margin-top:12px;max-width:360px}
.mogg-btn[disabled]{opacity:.5;pointer-events:none}
.mogg-notes{display:grid;gap:8px;padding:0 0 0 2px!important;list-style:none}
.mogg-notes li{position:relative;padding-left:20px;font-size:14px;line-height:1.45;color:var(--mh-text)}
.mogg-notes li::before{content:"";position:absolute;left:3px;top:.55em;width:7px;height:7px;border-radius:50%;background:var(--mh-accent)}
.mogg-seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.mogg-seg-btn{all:unset;box-sizing:border-box;cursor:pointer;display:flex;flex-direction:column;gap:4px;padding:14px 16px;border-radius:12px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line);transition:background-color .15s ease,box-shadow .2s ease}
.mogg-seg-btn:hover{background:var(--mh-fill2)}
.mogg-seg-btn b{font-size:14.5px;font-weight:700;color:var(--mh-text)}
.mogg-seg-btn small{font-size:12.5px;line-height:1.4;color:var(--mh-sub)}
.mogg-seg-btn[aria-checked="true"]{background:rgba(var(--mh-accent-rgb),.12);box-shadow:inset 0 0 0 2px var(--mh-accent)}
.mogg-seg-btn[disabled]{opacity:.45;cursor:default}${BAR_CSS}

.mogg-pane{animation:mogg-pane .28s var(--mh-ease) both}
@keyframes mogg-pane{from{opacity:0;transform:translateY(6px)}}

.mogg-designs{display:grid;grid-template-columns:repeat(auto-fill,minmax(186px,1fr));gap:14px}
.mogg-design{all:unset;box-sizing:border-box;cursor:pointer;position:relative;display:flex;flex-direction:column;min-width:0;padding:8px 8px 12px;border-radius:12px;background:var(--mh-fill);transition:background-color .18s ease,transform .22s var(--mh-ease),box-shadow .22s ease}
.mogg-design:hover{background:var(--mh-fill2);transform:translateY(-2px)}
.mogg-design:active{transform:translateY(0) scale(.99)}
.mogg-design[aria-pressed="true"]{background:var(--mh-fill2);box-shadow:0 0 0 2px var(--mh-accent),0 14px 34px -16px rgba(var(--mh-accent-rgb),.75)}
.mogg-design:focus-visible{outline-offset:3px}
.mogg-design-meta{display:block;padding:10px 4px 0;min-width:0}
.mogg-design .nm{display:flex;align-items:center;gap:7px;font-size:14.5px;font-weight:700;color:var(--mh-text);min-width:0}
.mogg-design .nm .label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mogg-design .ds{display:block;margin-top:3px;font-size:12.5px;color:var(--mh-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-tag{flex:none;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:3px 6px 2px;border-radius:99px;background:var(--mh-fill2);color:var(--mh-sub);line-height:1}
.mogg-check{position:absolute;top:14px;right:14px;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:var(--mh-accent);color:var(--mh-on-accent);box-shadow:0 4px 14px rgba(0,0,0,.45);opacity:0;transform:scale(.4);transition:opacity .15s ease,transform .3s cubic-bezier(.34,1.56,.64,1)}
.mogg-check svg{width:14px;height:14px}
.mogg-design[aria-pressed="true"] .mogg-check{opacity:1;transform:none}

.mogg-pv{position:relative;display:grid;grid-template-columns:30% 1fr;grid-template-rows:11px 1fr 15px;gap:3px;height:112px;padding:5px;border-radius:8px;overflow:hidden;isolation:isolate;background:var(--fx),var(--f);box-shadow:inset 0 0 0 1px rgba(255,255,255,.04)}
.mogg-pv i{display:block;font-style:normal}
.mogg-pv .pv-top{grid-column:1/-1;display:flex;align-items:center;gap:4px;padding:0 3px}
.mogg-pv .pv-search{width:38%;height:7px;margin-left:24%;border-radius:99px;background:var(--h)}
.mogg-pv .pv-av{width:7px;height:7px;margin-left:auto;border-radius:50%;background:var(--s);opacity:.8}
.mogg-pv .pv-lib{display:flex;flex-direction:column;gap:5px;padding:7px 6px;border-radius:var(--r);background:var(--b)}
.mogg-pv .pv-row{display:flex;align-items:center;gap:4px}
.mogg-pv .pv-row i:first-child{flex:none;width:9px;height:9px;border-radius:2px;background:var(--e)}
.mogg-pv .pv-row i:last-child{flex:1;height:3px;border-radius:2px;background:var(--s);opacity:.55}
.mogg-pv .pv-row:first-child i:first-child{background:var(--a)}
.mogg-pv .pv-main{display:flex;flex-direction:column;gap:6px;padding:8px 7px 7px;border-radius:var(--r);background:linear-gradient(180deg,var(--g) 0%,var(--b) 70%)}
.mogg-pv.glass .pv-main{background:linear-gradient(180deg,rgba(255,255,255,.07) 0%,var(--b) 70%)}
.mogg-pv .pv-title{width:46%;height:6px;border-radius:3px;background:var(--t)}
.mogg-pv .pv-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-top:auto}
.mogg-pv .pv-cards i{aspect-ratio:1/1;border-radius:calc(var(--r) - 1px);background:var(--e)}
.mogg-pv .pv-cards i:first-child{background:linear-gradient(135deg,var(--a),var(--e))}
.mogg-pv .pv-bar{grid-column:1/-1;display:flex;align-items:center;gap:7px;padding:0 4px}
.mogg-pv .pv-cov{flex:none;width:10px;height:10px;border-radius:2px;background:var(--e)}
.mogg-pv .pv-prog{flex:1;height:3px;border-radius:2px;background:var(--h);overflow:hidden}
.mogg-pv .pv-prog i{width:42%;height:100%;border-radius:2px;background:var(--a)}
.mogg-pv .pv-play{flex:none;width:10px;height:10px;border-radius:50%;background:var(--t)}

.mogg-pv.neon .pv-lib,.mogg-pv.neon .pv-main{box-shadow:0 0 0 1px var(--an),0 0 9px -2px var(--a)}
.mogg-pv.neon .pv-play{background:var(--a);box-shadow:0 0 7px var(--a)}
.mogg-pv.xl{zoom:1.9}
.mogg-filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}
.mogg-design-wrap{position:relative;display:flex;min-width:0}
.mogg-design-wrap>.mogg-design{flex:1}
.mogg-design-del{all:unset;box-sizing:border-box;cursor:pointer;position:absolute;top:14px;left:14px;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:rgba(0,0,0,.62);color:#fff;opacity:0;transform:scale(.8);transition:opacity .15s ease,transform .2s var(--mh-ease),background-color .15s ease}
.mogg-design-wrap:hover .mogg-design-del,.mogg-design-del:focus-visible{opacity:1;transform:none}
.mogg-design-del:hover{background:#e22134}
.mogg-design-del svg{width:14px;height:14px}
.mogg-tag.yours{background:rgba(var(--mh-accent-rgb),.18);color:var(--mh-accent)}
.mogg-empty[hidden]{display:none}

.mogg-studio{display:grid;grid-template-columns:minmax(0,1fr) 318px;gap:26px;align-items:start}
.mogg-studio-side{position:sticky;top:0;display:grid;gap:10px;padding:14px;border-radius:14px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line)}
.mogg-studio-pv{border-radius:10px;overflow:hidden;box-shadow:0 18px 44px -20px rgba(0,0,0,.8)}
.mogg-studio-facts{display:flex;gap:6px 12px;flex-wrap:wrap;font-size:12px;color:var(--mh-sub)}
.mogg-studio-facts b{color:var(--mh-text);font-weight:700}
.mogg-studio-row{display:flex;gap:8px;align-items:center}
.mogg-field{margin-bottom:22px}
.mogg-field>.lbl{display:block;margin-bottom:10px;font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--mh-sub)}
.mogg-input.mogg-hex{width:92px;height:30px;margin-top:0;padding:0 10px;font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:12.5px}
.mogg-input.mogg-code{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:12px}
.mogg-studio .mogg-sw{box-shadow:inset 0 0 0 1.5px rgba(var(--mh-rgb),.26)}
.mogg-studio .mogg-sw[aria-pressed="true"]{box-shadow:inset 0 0 0 1.5px rgba(var(--mh-rgb),.26),0 0 0 2px var(--mh-base),0 0 0 4px var(--mh-text)}
.mogg-hue{-webkit-appearance:none;appearance:none;display:block;width:100%;height:12px;margin:14px 0 0;border-radius:99px;background:linear-gradient(90deg,#ff4d4d,#ffd84d,#5dff4d,#4dffe1,#4d7dff,#d44dff,#ff4d4d);cursor:pointer}
.mogg-hue::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 0 0 2px rgba(0,0,0,.35),0 2px 6px rgba(0,0,0,.5);cursor:grab}
.mogg-hue:active::-webkit-slider-thumb{cursor:grabbing;transform:scale(1.1)}

.mogg-sec{margin-top:30px}
.mogg-sec-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:14px}
.mogg-sec h3{font-size:18px;font-weight:800;letter-spacing:-.02em;color:var(--mh-text)}
.mogg-sec h3 span{margin-left:8px;font-size:14px;font-weight:600;color:var(--mh-sub)}
.mogg-sec-head p{margin-top:4px;font-size:13px;color:var(--mh-sub)}
.mogg-inline-note{margin:-4px 0 12px;font-size:12.5px;color:var(--mh-accent)}
.mogg-inline-note[hidden]{display:none}
.mogg-swatches{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.mogg-sep{width:1px;height:22px;margin:0 4px;background:var(--mh-line)}
.mogg-sw{all:unset;box-sizing:border-box;cursor:pointer;position:relative;flex:none;width:30px;height:30px;border-radius:50%;background:var(--c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.28);transition:transform .2s var(--mh-ease),box-shadow .2s ease}
.mogg-sw:hover{transform:scale(1.12)}
.mogg-sw[aria-pressed="true"],.mogg-sw.on{box-shadow:0 0 0 2px var(--mh-base),0 0 0 4px var(--c,var(--mh-text))}
.mogg-sw.custom{display:grid;place-items:center;overflow:visible;background:conic-gradient(from 210deg,#ff5f6d,#ffc371,#f9f871,#6ff0a3,#38bdf8,#a78bfa,#f472b6,#ff5f6d)}
.mogg-sw.custom.on{background:var(--c)}
.mogg-sw.custom input{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;border-radius:50%;opacity:0;cursor:pointer}
.mogg-sw.custom .plus{display:grid;place-items:center;width:14px;height:14px;color:#fff;pointer-events:none;filter:drop-shadow(0 1px 1px rgba(0,0,0,.6))}
.mogg-sw.custom .plus svg{width:14px;height:14px}
.mogg-sw.custom:focus-within{outline:2px solid var(--mh-accent);outline-offset:3px}
.mogg-sw-default{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 14px 0 6px;border-radius:99px;background:var(--mh-fill2);color:var(--mh-text);font-size:13px;font-weight:700;transition:background-color .15s ease,box-shadow .2s ease}
.mogg-sw-default:hover{background:var(--mh-fill3)}
.mogg-sw-default i{width:20px;height:20px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(0,0,0,.3)}
.mogg-sw-default[aria-pressed="true"]{box-shadow:inset 0 0 0 2px var(--mh-accent)}
.mogg-note{display:flex;gap:12px;align-items:flex-start;margin-top:28px;padding:14px 16px;border-radius:10px;background:var(--mh-fill);box-shadow:inset 0 0 0 1px var(--mh-line);font-size:13px;line-height:1.5;color:var(--mh-sub)}
.mogg-note>span{display:grid;place-items:center;flex:none;width:18px;height:18px;margin-top:1px;color:var(--mh-text)}
.mogg-note svg{width:18px;height:18px}
.mogg-note b{color:var(--mh-text);font-weight:700}

.mogg-list{display:grid;gap:8px}
.mogg-item-wrap{border-radius:12px;background:var(--mh-fill);transition:background-color .2s ease}
.mogg-item-wrap.on{background:var(--mh-fill2)}
.mogg-item{display:flex;align-items:center;gap:14px;padding:14px 16px}
.mogg-ico{flex:none;width:40px;height:40px;border-radius:10px;display:grid;place-items:center;background:var(--mh-fill2);color:var(--mh-sub);transition:color .2s ease,background-color .2s ease}
.mogg-ico svg{width:20px;height:20px}
.mogg-item-wrap.on .mogg-ico{background:rgba(var(--mh-accent-rgb),.16);color:var(--mh-accent)}
.mogg-item .txt,.mogg-card .txt{flex:1;min-width:0}
.mogg-item .nm,.mogg-card .nm{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:700;color:var(--mh-text)}
.mogg-item .ds,.mogg-card .ds{margin-top:3px;font-size:13px;line-height:1.45;color:var(--mh-sub)}
.mogg-card .ds b{color:var(--mh-text)}
.mogg-item-sub{padding:2px 16px 16px 70px}
.mogg-item-sub[hidden]{display:none}
.mogg-switch{all:unset;box-sizing:border-box;cursor:pointer;position:relative;flex:none;width:42px;height:24px;border-radius:99px;background:rgba(var(--mh-rgb),.24);transition:background-color .2s ease}
.mogg-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--mh-text);box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .24s var(--mh-ease),background-color .2s ease}
.mogg-switch:hover{background:rgba(var(--mh-rgb),.32)}
.mogg-switch[aria-checked="true"]{background:var(--mh-accent)}
.mogg-switch[aria-checked="true"]::after{transform:translateX(18px);background:var(--mh-on-accent)}
.mogg-sections:empty{display:none}
.mogg-sub-label{margin:0 0 10px;font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--mh-sub)}
.mogg-chips{display:flex;flex-wrap:wrap;gap:8px}
.mogg-chip{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:99px;background:var(--mh-fill2);color:var(--mh-text);font-size:13px;font-weight:600;transition:background-color .15s ease,color .15s ease}
.mogg-chip:hover{background:var(--mh-fill3)}
.mogg-chip[aria-pressed="true"]{background:var(--mh-text);color:var(--mh-base)}
.mogg-input{all:unset;box-sizing:border-box;display:block;width:100%;height:38px;margin-top:12px;padding:0 14px;border-radius:8px;background:var(--mh-fill2);color:var(--mh-text);font-size:13px;box-shadow:inset 0 0 0 1px transparent;transition:box-shadow .15s ease}
.mogg-input::placeholder{color:var(--mh-sub)}
.mogg-input:focus{box-shadow:inset 0 0 0 1px var(--mh-text)}
.mogg-btn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;height:34px;padding:0 16px;border-radius:99px;background:var(--mh-fill2);color:var(--mh-text);font-size:13.5px;font-weight:700;white-space:nowrap;transition:transform .18s var(--mh-ease),background-color .15s ease,filter .15s ease}
.mogg-btn:hover{background:var(--mh-fill3);transform:scale(1.03)}
.mogg-btn:active{transform:scale(.98)}
.mogg-btn .i{display:grid;place-items:center;width:16px;height:16px}
.mogg-btn svg{width:16px;height:16px}
.mogg-btn.primary{height:46px;padding:0 24px;font-size:15px;background:var(--mh-accent);color:var(--mh-on-accent);box-shadow:0 12px 30px -12px rgba(var(--mh-accent-rgb),.9)}
.mogg-btn.primary:hover{background:var(--mh-accent);filter:brightness(1.07)}
.mogg-btn.primary .i{transition:transform .2s var(--mh-ease)}
.mogg-btn.primary:hover .i{transform:translateX(2px)}
.mogg-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
.mogg-row p{font-size:13px;color:var(--mh-sub)}
.mogg-empty{padding:18px;border-radius:10px;background:var(--mh-fill);color:var(--mh-sub);font-size:13px}

.mogg-hero{position:relative;display:flex;align-items:center;gap:18px;padding:22px;border-radius:14px;overflow:hidden;isolation:isolate;
background:linear-gradient(115deg,rgba(var(--mh-accent-rgb),.2),rgba(var(--mh-accent-rgb),.05) 55%,var(--mh-fill));box-shadow:inset 0 0 0 1px rgba(var(--mh-accent-rgb),.22)}
.mogg-hero::after{content:"";position:absolute;z-index:-1;right:-70px;top:-90px;width:280px;height:280px;border-radius:50%;background:radial-gradient(circle,rgba(var(--mh-accent-rgb),.28),transparent 66%)}
.mogg-hero-ico{flex:none;width:56px;height:56px;border-radius:14px;display:grid;place-items:center;background:var(--mh-accent);color:var(--mh-on-accent);box-shadow:0 12px 30px -12px rgba(var(--mh-accent-rgb),.95)}
.mogg-hero-ico svg{width:28px;height:28px}
.mogg-hero .txt{flex:1;min-width:0}
.mogg-hero h3{font-size:20px;font-weight:800;letter-spacing:-.025em;color:var(--mh-text)}
.mogg-hero p{margin-top:4px;font-size:13.5px;line-height:1.45;color:var(--mh-sub)}
.mogg-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:8px}
.mogg-card{display:flex;gap:14px;padding:14px 16px;border-radius:12px;background:var(--mh-fill)}
.mogg-card .nm{font-size:14.5px}
.mogg-tip{display:flex;gap:7px;align-items:flex-start;margin-top:9px;font-size:12.5px;line-height:1.4;color:var(--mh-text)}
.mogg-tip>span:first-child{display:grid;place-items:center;flex:none;width:14px;height:14px;margin-top:1px;color:var(--mh-accent)}
.mogg-tip svg{width:14px;height:14px}

.mogg-about{display:flex;align-items:center;gap:20px;padding:4px 0 6px}
.mogg-about p{margin-top:8px;font-size:14px;color:var(--mh-sub)}
.mogg-facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}
.mogg-fact{padding:14px 16px;border-radius:12px;background:var(--mh-fill);min-width:0}
.mogg-fact dt{font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--mh-sub)}
.mogg-fact dd{display:flex;align-items:center;gap:4px;min-width:0;margin-top:7px;font-size:15px;font-weight:700;color:var(--mh-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mogg-link{display:inline-flex;align-items:center;gap:5px;min-width:0;color:var(--mh-text);text-decoration:none;border-bottom:1px solid rgba(var(--mh-rgb),.28);transition:border-color .15s ease,color .15s ease}
.mogg-link:hover{border-color:var(--mh-accent);color:var(--mh-accent)}
.mogg-link .i{display:grid;place-items:center;flex:none;width:13px;height:13px}
.mogg-link svg{width:13px;height:13px}
.mogg-help{display:grid;gap:8px;margin-top:8px}
.mogg-hubview .mogg-fine{margin-top:22px;font-size:12.5px;color:var(--mh-sub)}
.mogg-fine .mogg-link{color:var(--mh-sub)}

@media (max-width:860px){
.mogg-h1{font-size:26px}
.mogg-badge{width:42px;height:42px;border-radius:12px}
.mogg-facts{grid-template-columns:minmax(0,1fr)}
.mogg-seg{grid-template-columns:minmax(0,1fr)}
.mogg-updcard{flex-wrap:wrap}
.mogg-studio{grid-template-columns:minmax(0,1fr)}
.mogg-studio-side{position:static;order:-1}
}
@media (prefers-reduced-motion:reduce){
.mogg-hubview,.mogg-hub-scrim,.mogg-design,.mogg-switch::after,.mogg-check,.mogg-sw,.mogg-btn,.mogg-tab{transition:none!important}
.mogg-pane,.mogg-pill i,.mogg-upd-bar>i{animation:none!important}
.mogg-hubview.dialog{transform:none!important}
}`;

  // Notices where there are none of Spotify's own (the web player). They also
  // come up before anyone opened the Moggtify page, so without UI_CSS.
  const TOAST_CSS = `
.mogg-toast-wrap{position:fixed;left:50%;bottom:110px;transform:translateX(-50%);z-index:2147483000;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;font-family:var(--encore-body-font-stack,system-ui,sans-serif)}
.mogg-toast{background:var(--spice-notification,#4687d6);color:#fff;padding:10px 16px;border-radius:8px;font-size:14px;font-weight:600;box-shadow:0 12px 32px rgba(0,0,0,.45);animation:mogg-toast-in .22s cubic-bezier(.2,.8,.2,1)}
.mogg-toast.act{display:flex;align-items:center;gap:16px;max-width:min(520px,90vw);box-sizing:border-box;pointer-events:auto}
.mogg-toast.act span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mogg-toast button{all:unset;flex:none;cursor:pointer;margin:-10px -16px -10px 0;padding:10px 16px 10px 0;font-weight:800;text-decoration:underline;text-underline-offset:3px}
.mogg-toast button:focus-visible{outline:2px solid #fff;outline-offset:-4px;border-radius:8px}
.mogg-toast.out{opacity:0;pointer-events:none;transform:translateY(4px);transition:opacity .2s ease,transform .2s ease}
@keyframes mogg-toast-in{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){.mogg-toast{animation:none}}`;

  // The update card. Separate from UI_CSS so it costs nothing until needed.
  const NOTIFY_CSS = `
.mogg-upd{--u-accent:var(--spice-button-active,#1ed760);--u-rgb:var(--spice-rgb-button-active,30,215,96);--u-text:var(--spice-text,#fff);--u-sub:var(--spice-subtext,#b3b3b3);--u-rgbt:var(--spice-rgb-text,255,255,255);--mh-accent:var(--u-accent);--mh-rgb:var(--u-rgbt);
position:fixed;top:72px;right:16px;z-index:2147483200;width:372px;max-width:calc(100vw - 32px);border-radius:16px;overflow:hidden;isolation:isolate;
background:rgba(var(--spice-rgb-main,18,18,18),.86);-webkit-backdrop-filter:blur(22px) saturate(1.6);backdrop-filter:blur(22px) saturate(1.6);
box-shadow:0 0 0 1px rgba(var(--u-rgbt),.1),0 24px 60px -18px rgba(0,0,0,.75),0 0 70px -30px rgba(var(--u-rgb),.8);
font-family:var(--encore-body-font-stack,"SpotifyMixUI","CircularSp",system-ui,"Segoe UI",sans-serif);font-size:14px;line-height:1.4;color:var(--u-text);-webkit-font-smoothing:antialiased;
transform-origin:top right;transition:transform .5s cubic-bezier(.2,1.25,.35,1),opacity .3s ease}
.mogg-upd[data-state="hidden"]{display:none}
.mogg-upd[data-state="leaving"]{opacity:0;transform:translateX(24px) scale(.97);transition:transform .3s ease-in,opacity .25s ease-in;pointer-events:none}
.mogg-upd[data-state="shown"]{animation:mogg-upd-in .62s cubic-bezier(.2,1.25,.35,1) both}
@keyframes mogg-upd-in{from{opacity:0;transform:translateX(calc(100% + 24px)) scale(.96)}60%{opacity:1}}
.mogg-upd *{box-sizing:border-box}
.mogg-upd-glow{position:absolute;z-index:-1;inset:-40% -20% auto auto;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,rgba(var(--u-rgb),.32),transparent 65%);animation:mogg-upd-drift 7s ease-in-out infinite alternate;pointer-events:none}
.mogg-upd[data-tone="bad"] .mogg-upd-glow{background:radial-gradient(circle,rgba(226,33,52,.3),transparent 65%)}
@keyframes mogg-upd-drift{to{transform:translate(-40px,30px) scale(1.15)}}
.mogg-upd::before{content:"";position:absolute;inset:0 0 auto;height:2px;background:linear-gradient(90deg,transparent,var(--u-accent),transparent);background-size:200% 100%;animation:mogg-shine 2.4s linear infinite;opacity:.9}
.mogg-upd-in{position:relative;display:flex;gap:14px;padding:16px 16px 16px 16px}
.mogg-upd-ico{position:relative;flex:none;width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:var(--u-accent);color:var(--mogg-accent-text,#000);box-shadow:0 10px 24px -10px rgba(var(--u-rgb),.95)}
.mogg-upd-ico svg{width:22px;height:22px}
.mogg-upd-ico i{position:absolute;inset:-4px;border-radius:15px;border:2px solid rgba(var(--u-rgb),.6);animation:mogg-upd-ring 2.2s ease-out infinite}
@keyframes mogg-upd-ring{from{opacity:.9;transform:scale(.9)}to{opacity:0;transform:scale(1.35)}}
.mogg-upd[data-tone="bad"] .mogg-upd-ico{background:#e22134;color:#fff;box-shadow:none}
.mogg-upd[data-tone="bad"] .mogg-upd-ico i{display:none}
.mogg-upd-txt{flex:1;min-width:0}
.mogg-upd-eyebrow{font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--u-accent)}
.mogg-upd[data-tone="bad"] .mogg-upd-eyebrow{color:#ff6b7a}
.mogg-upd-eyebrow,.mogg-upd-title{padding-right:22px}
.mogg-upd-title{margin-top:3px;font-size:16px;font-weight:800;letter-spacing:-.02em;line-height:1.25}
.mogg-upd-text{margin-top:4px;font-size:13px;color:var(--u-sub);overflow-wrap:anywhere}
.mogg-upd-notes{margin:10px 0 0;padding:0;list-style:none;display:grid;gap:5px}
.mogg-upd-notes li{position:relative;padding-left:15px;font-size:12.5px;line-height:1.4;color:var(--u-text)}
.mogg-upd-notes li::before{content:"";position:absolute;left:2px;top:.5em;width:5px;height:5px;border-radius:50%;background:var(--u-accent)}
.mogg-upd .mogg-upd-bar{margin-top:12px}
.mogg-upd-acts{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:14px}
.mogg-upd-btn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;height:32px;padding:0 14px;border-radius:99px;background:rgba(var(--u-rgbt),.1);color:var(--u-text);font-size:13px;font-weight:700;white-space:nowrap;transition:transform .18s cubic-bezier(.2,.8,.2,1),background-color .15s ease,filter .15s ease}
.mogg-upd-btn:hover{background:rgba(var(--u-rgbt),.16);transform:scale(1.04)}
.mogg-upd-btn:active{transform:scale(.97)}
.mogg-upd-btn.primary{background:var(--u-accent);color:var(--mogg-accent-text,#000);box-shadow:0 8px 20px -10px rgba(var(--u-rgb),.95)}
.mogg-upd-btn.primary:hover{filter:brightness(1.08)}
.mogg-upd-btn.link{background:none;padding:0 6px;color:var(--u-sub);text-decoration:underline;text-underline-offset:3px}
.mogg-upd-btn.link:hover{color:var(--u-text);transform:none}
.mogg-upd-btn:focus-visible,.mogg-upd-x:focus-visible{outline:2px solid var(--u-accent);outline-offset:2px}
.mogg-upd-x{all:unset;box-sizing:border-box;cursor:pointer;position:absolute;top:10px;right:10px;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;color:var(--u-sub);transition:color .15s ease,background-color .15s ease}
.mogg-upd-x:hover{color:var(--u-text);background:rgba(var(--u-rgbt),.1)}
.mogg-upd-x svg{width:14px;height:14px}${BAR_CSS}
@media (prefers-reduced-motion:reduce){
.mogg-upd,.mogg-upd[data-state="shown"]{animation:none!important;transition:opacity .2s ease!important}
.mogg-upd-glow,.mogg-upd::before,.mogg-upd-ico i,.mogg-upd-bar>i{animation:none!important}
}`;



  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  const M = {
    version: VERSION,
    config: CFG,
    Platform: null,
    webpack,
    Player,
    design,
    theme: themeApi,
    Color,
    icons: ICONS,
    settings,
    on: bus.on,
    emit: bus.emit,
    toast,
    hotkey,
    el,
    $, $$,
    style: setStyle,
    extension,
    isEnabled,
    setExtraEnabled,
    setExtensionEnabled: setExtraEnabled,
    hub: {
      open: (tab) => hub.open(tab),
      close: () => hub.close(),
      toggle: (tab) => hub.toggle(tab),
      isOpen: () => hub.isOpen(),
      tab: () => hub.tab,
      addSection: (def) => hub.addSection(def),
      addTab: (def) => addTab(def),
      refresh: () => hub.refresh(),
    },
    panel: {
      open: () => hub.open("extras"),
      close: () => hub.close(),
      toggle: () => hub.toggle("extras"),
      addSection: (fn) => hub.addSection({ tab: "extras", render: fn }),
    },
    topbar: { element: () => null, ensure: () => {} }, // the button next to the profile picture is gone
    page: {
      mount: (container, host) => hub.mountPage(container, host),
      unmount: (container) => hub.unmountPage(container),
      path: PAGE,
    },
    updates: {
      info: () => Updates.info(),
      check: () => Updates.check(),
      install: () => Updates.update(),
    },
    // What a page can't do itself: read songs from Spotify's Local Files, and
    // make files playable that Spotify's browser can't read.
    helper: {
      // [{ uri, path }] -> [{ size, type } or { error }]
      files: async (list) => { const r = await Updates.bridge("/v1/files", true, { files: list }, 8000); return (r && r.files) || []; },
      read: (ref) => Updates.bridge("/v1/file", true, ref, 30000), // the file as a Blob
      canConvert: async () => { if (BRIDGE && !Updates.converts) await Updates.bridge("/v1/status").catch(() => {}); return Updates.converts; },
      convert: (file, how) => Updates.convert(file, how), // -> { blob, note }, see convert.js
    },
    // Configs: export the current setup, or read one (validated, not applied).
    config: {
      build: (name) => Config.build(name),
      code: (name) => Config.encode(Config.build(name)),
      parse: (text) => Config.parse(text),
    },
    player: { last: () => lastData, check: checkPlayer, api: () => playerAPI() },
    copy: (text) => copyText(String(text)),
    cfg: CFG,
    sleep,
    booted: false,
    get React() { return (spice() && spice().React) || webpack.cached("React", (e) => typeof e.createElement === "function" && typeof e.useState === "function"); },
    get ReactDOM() { return (spice() && spice().ReactDOM) || webpack.cached("ReactDOM", (e) => typeof e.createRoot === "function" || (typeof e.createPortal === "function" && typeof e.render === "function")); },
  };
  window.Moggtify = M;

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  // The player is read only as often as someone needs it: Spicetify's
  // events cover song changes; a tick runs only for extras that show live
  // progress (Stage) or follow the cover (Vibe Glow), and never while
  // Spotify is minimised.
  function tickLoop() {
    const live = bus.count("tick") > 0;
    if (!document.hidden && (live || !playerEvents)) checkPlayer();
    setTimeout(tickLoop, live ? 750 : playerEvents ? 5000 : 1500);
  }

  async function boot() {
    watchHead();
    hideMarketIcon();
    document.documentElement.setAttribute("data-moggtify", VERSION);
    hotkey("ctrl+shift+m", () => { hub.toggle(); return true; }, { allowInInputs: true });
    hotkey("escape", () => (hub.host === "dialog" ? (hub.close(), true) : false), { allowInInputs: true });

    bindSpicetifyPlayer();
    discoverPlatform();
    booted = true;
    M.booted = true;
    bus.emit("ready", M);

    // Extras start once Spotify's shell is on screen.
    for (let i = 0; i < 240 && !$(SEL.playpause) && !$(SEL.nowPlayingBar); i++) await sleep(250);
    started = true;
    for (const entry of registry.values()) if (isEnabled(entry.def.id)) startExt(entry);
    checkPlayer();
    tickLoop();
    if (glassOwners.size && !backdrop.node) backdrop.mount();
    hub.refresh();
    log("v" + VERSION + " ready");
    try { localStorage.removeItem(RUNTIME_KEY + "-tries"); } catch (_) {} // see boot.js

    // Low priority: the menu fallback and the first update check.
    for (let i = 0; i < 40 && !menuDone; i++) { ensureMenuEntry(); if (!menuDone) await sleep(500); }
    setTimeout(() => Updates.start(), 4000);
  }

  // Deferred so the extras bundled after this file register first.
  const kick = () => setTimeout(() => { boot().catch((e) => warn("boot", e)); }, 0);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", kick, { once: true });
  else kick();
})();
