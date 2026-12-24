/* Wheel Volume – scroll over the player bar to change the volume */
Moggtify.extension({
  id: "wheelvolume",
  start(ctx) {
    const { M } = ctx;
    const STEP = 0.04;  // one notch of a mouse wheel
    const SWIPE = 0.2;  // the most one swipe on a touchpad changes
    const PAUSE = 160;  // ms without an event: what comes next is a new turn or swipe
    let hud = null, hideT = 0;
    let vol = 0, from = 0, sent = 0, swipe = false, lastAt = 0;

    function showHud(v) {
      if (!hud || !hud.isConnected) {
        hud = M.el("div", { class: "mogg-ui mogg-vol", role: "status", "aria-live": "polite" },
          M.el("span", { class: "ico", html: M.icons.volume }), M.el("div", { class: "bar" }, M.el("i")), M.el("span", { class: "pct" }));
        document.body.append(hud);
      }
      const pct = Math.round(v * 100);
      hud.querySelector("i").style.width = pct + "%";
      hud.querySelector(".pct").textContent = pct + "%";
      hud.classList.add("show");
      clearTimeout(hideT);
      hideT = setTimeout(() => hud && hud.classList.remove("show"), 900);
    }

    // Whole notches of a mouse wheel, 0 for a touchpad or a finely stepped wheel.
    function notches(e) {
      const w = Math.abs(e.wheelDeltaY || 0);
      const n = e.deltaMode ? Math.max(1, Math.round(Math.abs(e.deltaY) / 3)) : w % 120 ? 0 : w / 120; // Firefox counts lines
      return Math.sign(e.deltaY) * n;
    }

    // A mouse sends one event per notch. A touchpad sends dozens for one swipe,
    // many of them after the fingers are gone: those count by how far they go,
    // and one swipe changes the volume by a fifth at most.
    function onWheel(e) {
      const bar = e.target.closest && e.target.closest('[data-testid="now-playing-bar"], .Root__now-playing-bar');
      if (!bar || e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // sideways isn't for us
      const now = Date.now(), n = notches(e);
      if (now - lastAt > PAUSE) {
        const v = M.Player.getVolume();
        if (v == null) return;
        vol = from = v; sent = Math.round(v * 100); swipe = false;
      }
      lastAt = now;
      e.preventDefault();
      if (e.target.closest('[data-testid="volume-bar"]')) e.stopPropagation(); // Spotify's slider has a wheel of its own
      if (!n) swipe = true;
      vol = Math.max(0, Math.min(1, vol - (n || e.deltaY / 100) * STEP));
      // Loud to silent takes a second swipe.
      if (swipe) vol = Math.max(from - SWIPE, from > STEP + 0.005 ? STEP : 0, Math.min(from + SWIPE, vol));
      const pct = Math.round(vol * 100);
      if (pct !== sent) { sent = pct; M.Player.setVolume(vol); }
      showHud(vol);
    }

    ctx.style(`
      .mogg-vol{position:fixed;right:24px;bottom:104px;z-index:2147483000;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;
        background:var(--spice-card,#282828);color:var(--spice-text,#fff);box-shadow:0 16px 40px rgba(0,0,0,.5);font:700 12px/1 var(--encore-body-font-stack,system-ui,sans-serif);
        opacity:0;transform:translateY(6px);transition:opacity .18s ease,transform .18s ease;pointer-events:none}
      .mogg-vol.show{opacity:1;transform:none}
      .mogg-vol .ico{display:grid;place-items:center;width:16px;height:16px;color:var(--spice-subtext,#b3b3b3)}
      .mogg-vol .ico svg{width:16px;height:16px}
      .mogg-vol .bar{width:120px;height:4px;border-radius:4px;background:rgba(var(--spice-rgb-text,255,255,255),.2);overflow:hidden}
      .mogg-vol .bar i{display:block;height:100%;background:var(--spice-button-active,#1ed760);transition:width .12s ease}
      .mogg-vol .pct{min-width:34px;text-align:right;font-variant-numeric:tabular-nums}
      @media (prefers-reduced-motion:reduce){.mogg-vol,.mogg-vol .bar i{transition:none}}
    `);
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    ctx.onDispose(() => {
      window.removeEventListener("wheel", onWheel, { capture: true });
      clearTimeout(hideT);
      if (hud) hud.remove();
      hud = null;
    });
  },
});
