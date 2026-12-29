/* Slowed & Sped up – plays songs slower or faster, pitch included */
(function () {
  // Spotify's player reads the speed and the pitch of a song from two notes in
  // the song's metadata. Only a list of songs that's made here can carry them:
  // so this song, what was before and what comes next are played as a list of
  // our own, and "Normal" goes back to the playlist they came from. Dial (MIT,
  // github.com/eliottscherrer/dial) showed that way; the code here is our own.
  const SPEED = "item.speed", PITCH = "audio.pitch_factor";
  const ORIGIN = { featureIdentifier: "moggtify_speed", referrerIdentifier: "moggtify" };
  const BACK = "moggtify:speed";  // the way back, should Spotify be closed in between
  const WORDS = [["Slowed", 0.85], ["Normal", 1], ["Sped up", 1.25]];
  const MIN = 0.5, MAX = 1.5;
  const REFUSED = "Your Spotify doesn't play songs at another speed.";
  const SONG = /^spotify:track:/, PLAYS = /^spotify:(track|episode|local):/;
  const GUEST = /^(queue|autoplay)$/; // songs that play in between, but aren't in the playlist

  let M = null, player = null;
  let want = 1;                   // the speed you picked
  let list = null;                // our list, while it's on (see slow)
  let last = null, since = 0;     // what Spotify said last, and since when this song is on
  let mixed = false, flat = false; // shuffle was pressed; the pitch got lost
  let tries = 0;                  // what we did for this song without being asked
  let lobby = false, note = "";

  const spice = () => window.Spicetify || {};
  const platform = (name) => (spice().Platform || {})[name];
  const state = () => { try { return player.getState() || null; } catch (_) { return null; } };
  const inLobby = () => !!(M.together && M.together.active());
  const near = (a, b) => Math.abs(a - b) < 0.005;
  const label = (rate) => rate.toFixed(2) + "×";
  const diary = (text, again) => { if (M.report) M.report.note(text, again); }; // for "Report a problem"
  const within = (ms, p) => Promise.race([p, M.sleep(ms).then(() => { throw new Error("no answer"); })]);

  /* ---- what's on ---- */

  const notes = (it) => (it && it.metadata) || {};
  const rateOf = (it) => { const n = parseFloat(notes(it)[SPEED]); return n > 0 ? n : 1; };
  const idOf = (it) => it.uid || it.uri;
  const isAd = (it) => it.type === "ad" || it.provider === "ad" || /^spotify:ad:/.test(it.uri) || String(notes(it).is_advertisement) === "true";
  function isSong(st) { // from Spotify and as sound: no podcast, music video, ad or file of yours
    const it = st.item, mode = st.mediaPlaybackMode;
    return SONG.test(it.uri) && !isAd(it) && mode !== "video" && (mode === "audio" || (it.mediaType !== "video" && notes(it).track_player !== "video"));
  }
  const lengthOf = (st) => Number(st.duration) || Infinity;
  function posOf(st) {
    const gone = st.isPaused || st.isBuffering ? 0 : Math.max(0, Date.now() - (Number(st.timestamp) || Date.now()));
    return Math.min((Number(st.positionAsOfTimestamp) || 0) + gone * (st.speed || 1), lengthOf(st));
  }
  // Up to 12 seconds may be missing at the end: Spotify can blend songs into each other.
  const ranOut = (st) => !!st && !!st.item && (isAd(st.item) || (!st.isPaused && posOf(st) > lengthOf(st) - 13000));

  /* ---- what everyone else gets to see ---- */

  // While our list is on, Spotify's news are put right before anyone hears
  // them: the time bar and lyrics need the real speed, and the playlist you
  // came from is still the one you're in.
  const seen = new WeakMap(); // news about our list → what Spotify said about shuffle
  function correct(st) {
    const it = st && st.item, ctx = st && st.context;
    if (!list || !it || !ctx || ctx.uri !== list.uri || seen.has(st)) return;
    const rate = rateOf(it);
    // Without the note, only your queue and autoplay can be in our list. Any
    // other song was started by itself, somewhere else.
    if (rate === 1 && list.rate !== 1 && SONG.test(it.uri) && !GUEST.test(it.provider)) return;
    seen.set(st, !!st.shuffle);
    if (rate !== 1 && near(st.speed, rate)) sure = true; // Spotify says so itself
    if (rate !== 1) st.speed = rate;
    if (!list.from) return;
    st.context = list.from.context;
    st.shuffle = list.from.mode > 0;
    st.smartShuffle = list.from.mode === 2;
  }

  // Puts a function of ours in front of one of Spotify's. It's only taken away
  // again while it's still the first one: Listen together does the same, in any
  // order. Left behind it just passes everything on.
  const wraps = [];
  function wrap(obj, name, make) {
    if (!obj || typeof obj[name] !== "function" || wraps.some((w) => w.obj === obj && w.ours === obj[name])) return;
    const own = Object.prototype.hasOwnProperty.call(obj, name), before = obj[name], ours = obj[name] = make(before);
    wraps.push({ obj, name, ours, off() { if (own) obj[name] = before; else delete obj[name]; } });
  }
  function unwrap() {
    for (const w of wraps.slice().reverse()) if (w.obj[w.name] === w.ours) { w.off(); wraps.splice(wraps.indexOf(w), 1); }
  }

  /* ---- playing ---- */

  const waiting = new Set();
  const until = (test, ms) => new Promise((done) => {
    const hear = (st) => { if (st && !test(st)) return; clearTimeout(out); waiting.delete(hear); done(st); };
    const out = setTimeout(hear, ms, null);
    waiting.add(hear);
    const st = state();
    if (st) hear(st);
  });

  // Always Spotify's own play(): the one in front may belong to a lobby.
  async function start(st, context, options, test) {
    const now = state();
    if (now && now.item && now.item.uri === st.item.uri) st = now;
    const o = Object.assign({ skipTo: { uri: st.item.uri }, repeat: st.repeat || 0, paused: !!st.isPaused }, options);
    const at = posOf(st);
    if (at > 2000) o.seekTo = Math.round(at);
    await within(8000, Object.getPrototypeOf(player).play.call(player, context, ORIGIN, o));
    return until((s) => s !== st && !!s.item && test(s), 3000);
  }
  const page = (it, songs, rate) => ({ uri: it.uri, pages: [{ items: songs.map((t) => {
    const x = { uri: t.uri };
    if (t.uid) x.uid = t.uid;
    if (rate !== 1 && SONG.test(t.uri)) x.metadata = { [SPEED]: String(rate), [PITCH]: String(rate) };
    return x;
  }) }] });

  // What comes next, without your queue: that one stays with Spotify anyway.
  function coming(st) {
    const songs = [], have = new Set(st.item.provider === "queue" ? [] : [idOf(st.item)]);
    let end = false;
    for (const t of st.nextItems || []) {
      if (/^spotify:meta:/.test(t.uri)) break; // Spotify hasn't loaded the rest yet
      if (t.uri === "spotify:delimiter" && st.repeat !== 1) { end = true; break; }
      if (!PLAYS.test(t.uri) || t.provider === "queue" || notes(t).hidden === "true") continue;
      if (have.has(idOf(t))) { end = true; break; } // on repeat: once around
      have.add(idOf(t));
      songs.push(t);
    }
    return { songs, end, have };
  }
  function before(st, have) {
    let songs = [];
    try { songs = player._queue._queue.prevTracks.map((t) => Object.assign({ provider: t.provider }, t.contextTrack)); } catch (_) {}
    if (!songs.length) songs = st.previousItems || [];
    return songs.filter((t) => PLAYS.test(t.uri) && t.provider !== "queue" && notes(t).hidden !== "true" && t.uri !== st.item.uri && !have.has(idOf(t))).slice(-10);
  }
  // Is it in the playlist we came from, too?
  const isOurs = (t) => !GUEST.test(t.provider) && !(list.guest && t.uri === list.uri) && (!list.own || list.own.has(t.uri));

  // Plays this song and the ones around it as a list of our own.
  async function slow(st) {
    const it = st.item, mine = seen.has(st), was = list, rate = want;
    const next = coming(st), songs = before(st, next.have).concat(it, next.songs);
    const theirs = (t) => (mine ? isOurs(t) : !GUEST.test(t.provider)), own = songs.filter(theirs);
    const c = st.context || {};
    const from = mine ? was.from : c.uri ? { uri: c.uri, context: c, mode: st.smartShuffle ? 2 : st.shuffle ? 1 : 0 } : null;
    list = {
      uri: it.uri, rate, from,                                    // what Spotify calls it, the speed, the playlist to go back to
      more: mine ? was.more : !next.end && next.songs.some(theirs), // that one goes on after our last song
      own: new Set(own.map((t) => t.uri)), guest: !own.includes(it), // our songs that are in there, and whether this one isn't
    };
    save();
    let on = null;
    try { on = await start(st, page(it, songs, rate), { shuffle: false }, (s) => seen.has(s) && rateOf(s.item) === rate); }
    catch (_) { list = was; save(); fail(); return; }
    const now = state();
    if (on) measure();
    else if (now && now.item && now.item.uri === it.uri) { fail(); await back(now); } // it's on, without our notes
  }

  // Goes back to where the song came from, as if nothing had been.
  async function back(st) {
    const it = st.item, from = list.from, own = isOurs(it);
    since = Date.now();
    if (from && own) {
      const C = platform("ContextualShuffleAPI");
      try { if (C && (await C.getContextualShuffleMode(from.uri)) !== from.mode) await C.setContextualShuffleMode(from.uri, from.mode); } catch (_) {}
      const url = from.context.url, ways = [{ uri: from.uri }];
      if (/\?/.test(url || "")) ways.unshift({ uri: from.uri, url }); // sorted or filtered: that's in its address
      for (const way of ways) {
        if (taken(it)) return;
        try { if (await start(st, way, { shuffle: from.mode > 0 }, (s) => !seen.has(s))) { drop(); return; } } catch (_) {}
      }
    }
    // A song from your queue or from autoplay isn't in that playlist, and some
    // lists can't be opened twice: then the song goes on with what comes next,
    // and with the first song that's in the playlist, the playlist is back.
    const next = coming(st), was = list;
    list = Object.assign({}, was, { uri: it.uri, rate: 1, from: own ? null : from, guest: true });
    try { await start(st, page(it, before(st, next.have).concat(it, next.songs), 1), { shuffle: false }, (s) => rateOf(s.item) === 1); }
    catch (_) { list = was; return; }
    if (list.from) save(); else drop();
  }

  function drop() { list = null; mixed = flat = false; save(); }
  function save() {
    try {
      if (list && list.rate !== 1) localStorage.setItem(BACK, JSON.stringify({ uri: list.uri, from: list.from && !list.guest ? { uri: list.from.uri, url: list.from.context.url, mode: list.from.mode } : null }));
      else localStorage.removeItem(BACK);
    } catch (_) {}
  }
  // Spotify was closed while a song was slowed: it comes back slowed, and "Normal" is due.
  function saved() {
    try {
      const s = JSON.parse(localStorage.getItem(BACK) || "null");
      if (!s || !s.uri) return null;
      if (s.from) s.from.context = { uri: s.from.uri, url: s.from.url, metadata: {} };
      return { uri: s.uri, rate: 0, from: s.from, more: false, own: null, guest: false };
    } catch (_) { return null; }
  }

  // The lobby is about to play another song here: hands off.
  function taken(it) {
    const room = inLobby() && M.together.room();
    return !!room && !!room.now && room.now.uri !== it.uri;
  }

  // Looks at what's on and does the one thing that's missing.
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(go, 300); };
  async function step() {
    const st = state(), it = st && st.item;
    if (!it || !it.uri || isAd(it)) return;
    if (st.isBuffering && Date.now() - st.timestamp < 3000) { later(); return; }
    correct(st);
    const mine = seen.has(st);
    if (list && !mine) drop(); // you started something else
    if (want === 1 || inLobby()) {
      const waits = list && list.rate === 1 && !isOurs(it); // see back()
      if (list && !waits && !taken(it) && ++tries < 4) await back(st);
      return;
    }
    if (!isSong(st)) return;
    const next = coming(st);
    if (!mine && !next.songs.length && Date.now() - since < 1200) { later(); return; } // Spotify is still loading the playlist
    const own = mine && !!list.from && isOurs(it);
    const renew = own && (mixed || (list.more && !next.songs.some(isOurs))); // our songs run out, the playlist goes on
    if (mine && rateOf(it) === want && !renew && !flat) return;
    if (++tries > 3) { fail(); return; }
    flat = false;
    await (renew ? back(st) : slow(st)); // after going back it's a playlist like any other, and starts over from there
  }
  // One thing at a time. Whatever happens meanwhile is looked at afterwards.
  let running = null, again = false;
  function go() {
    again = true;
    if (!running) running = (async () => {
      while (again) { again = false; try { await step(); } catch (e) { console.warn("[moggtify] speed", e); } }
      running = null;
    })();
    return running;
  }

  // Every piece of news from Spotify's player.
  function look(st) {
    correct(st);
    const was = last, it = st && st.item;
    last = st;
    for (const w of Array.from(waiting)) if (st) w(st);
    if (it && it.uri) {
      const same = !!was && !!was.item && was.item.uri === it.uri, over = ranOut(was);
      if (!same || (over && posOf(st) < 3000)) {
        since = Date.now();
        tries = 0;
        // A song that follows by itself keeps the speed, but not the pitch (says Dial).
        if (over && seen.has(st) && rateOf(it) !== 1) flat = true;
      } else {
        if (seen.has(was) !== seen.has(st)) since = Date.now();
        else if (!running) weigh(was, st);
      }
      if (list && list.from && seen.get(st)) shuffled(list.from.uri, list.from.mode || 1);
    }
    draw();
    if (want !== 1 || list) { measure(); go(); }
  }
  // Shuffle was pressed: Spotify mixes the whole playlist, then we go on from there.
  function shuffled(uri, mode) {
    const from = list && list.from;
    if (!from || from.uri !== uri || from.mode === mode) return;
    from.mode = mode;
    mixed = true;
    tries = 0;
    go();
  }

  /* ---- does Spotify really go along? ---- */

  let sure = false, bad = 0, measuring = false;
  function judge(ratio, proof) {
    const rate = list ? list.rate : 1, room = Math.abs(rate - 1) / 2;
    if (sure || rate === 1 || want === 1) return;
    if (Math.abs(ratio - rate) < room) sure = true;
    else if (Math.abs(ratio - 1) < room && (bad += proof ? 2 : 1) >= 2) fail(); // anything else: someone jumped within the song
  }
  // To the millisecond where normal speed would have led: that's no real
  // position, somebody just counted on from the last news. It proves nothing.
  const counted = (pos, time) => Math.abs(pos - time) < 3;
  // Two pieces of news about the same song: how far did it get?
  function weigh(was, st) {
    const time = st.timestamp - was.timestamp, pos = st.positionAsOfTimestamp - was.positionAsOfTimestamp;
    if (!seen.has(st) || rateOf(was.item) !== rateOf(st.item) || was.isPaused || was.isBuffering || !(time > 3000) || counted(pos, time)) return;
    judge(pos / time, Math.abs(pos / time - 1) < 0.02);
  }
  // Nothing new for a while: the player itself can be asked where it is.
  async function ask(st) {
    const r = await within(1500, player._contextPlayer.getPositionState({})), now = Date.now();
    if (Number(r.error)) throw new Error("no position");
    const pos = Number(r.position), at = Number(r.timestamp);
    return { pos, at, now, speed: Number(r.playbackSpeed), real: ![at, now].some((t) => counted(pos - st.positionAsOfTimestamp, t - st.timestamp)) };
  }
  async function measure() {
    if (measuring || sure || want === 1) return;
    measuring = true;
    try {
      let on = null, was = null, real = false;
      for (let i = 0, same = 0; i < 12 && same < 4; i++) {
        const gap = 150 / Math.abs((list ? list.rate : 1) - 1);
        await M.sleep(was ? Math.min(6000, Math.max(2500, gap)) : 500);
        const st = state(), rate = list ? list.rate : 1;
        if (sure || rate === 1 || !st || !st.item || !seen.has(st) || st.isPaused) return; // goes on with the next news
        if (st !== on || running) { on = st; was = null; real = false; same = 0; continue; }
        const now = await ask(st);
        if (state() !== st) continue;
        if (near(now.speed, rate)) { sure = true; return; }
        real = real || now.real;
        if (was && real) {
          const time = now.now - was.now, theirs = now.at - was.at;
          judge((now.pos - was.pos) / (Math.abs(theirs - time) < time / 4 ? theirs : time));
        }
        was = now;
        same++;
      }
    } catch (_) { /* it can't be asked: the next news tells */ } finally { measuring = false; }
  }
  function fail() {
    diary("! speed " + label(want) + " didn't work", true);
    want = 1;
    note = REFUSED;
    M.toast(REFUSED, 4500);
    draw();
    go();
  }

  /* ---- the control: in the player bar and in the Extras tab ---- */

  function set(rate) {
    if (lobby) return;
    want = Math.round(Math.max(MIN, Math.min(MAX, rate)) * 100) / 100;
    note = "";
    tries = 0;
    sure = false; bad = 0;
    diary("speed " + label(want));
    draw();
    go();
  }
  function hint() {
    if (lobby) return "Normal speed in a lobby, so everyone hears the same.";
    const st = state(), it = st && st.item;
    return note || (it && it.uri && !isAd(it) && !isSong(st) ? "Only songs can change their speed." : "");
  }

  const views = new Set(); // weak: the hub throws its own away without a word
  function control(el) {
    let moving = false, wait = 0;
    const words = WORDS.map(([name, rate]) => el("button", { type: "button", "data-rate": rate, onclick: () => set(rate) }, name));
    const slider = el("input", { type: "range", min: MIN, max: MAX, step: 0.05, "aria-label": "Speed" });
    const value = el("b", { "aria-hidden": "true" });
    const line = el("p", { role: "status" });
    const node = el("div", { class: "mogg-speed" }, el("div", { class: "words", role: "group", "aria-label": "Speed" }, words), el("div", { class: "row" }, slider, value), line);
    const show = (rate) => {
      slider.style.setProperty("--p", (rate - MIN) / (MAX - MIN));
      slider.setAttribute("aria-valuetext", rate + " times");
      value.textContent = label(rate);
      for (const w of words) w.setAttribute("aria-pressed", String(Number(w.getAttribute("data-rate")) === rate));
    };
    slider.addEventListener("input", () => { moving = true; clearTimeout(wait); show(Number(slider.value)); });
    slider.addEventListener("change", () => { clearTimeout(wait); wait = setTimeout(() => { moving = false; set(Number(slider.value)); }, 250); });
    node.addEventListener("keydown", (e) => e.stopPropagation()); // Spotify has shortcuts for the same keys
    node.moggDraw = () => {
      const text = hint();
      for (const n of words.concat(slider)) n.disabled = lobby;
      node.classList.toggle("off", lobby);
      if (!moving || lobby) { slider.value = String(want); show(want); }
      if (line.textContent !== text) line.textContent = text;
      line.hidden = !text;
    };
    node.moggDraw();
    views.add(new WeakRef(node));
    return node;
  }

  let button = null, bar = null, pop = null, drawn = "";
  function draw() {
    const now = [want, lobby, hint()].join("|");
    if (now === drawn) return;
    drawn = now;
    for (const ref of Array.from(views)) { const node = ref.deref(); if (node) node.moggDraw(); else views.delete(ref); }
    mark();
  }
  function mark() {
    if (!button) return;
    const text = want === 1 ? "Speed" : "Speed " + label(want);
    if (bar) { bar.label = text; bar.active = want !== 1; } else button.title = text;
    button.setAttribute("aria-label", text);
    button.setAttribute("aria-expanded", String(!!pop));
    button.classList.toggle("on", want !== 1);
  }
  function makeButton() {
    const Button = (spice().Playbar || {}).Button, icon = M.icons.speed;
    try { bar = Button ? new Button("Speed", icon, toggle, false, false, false) : null; } catch (_) { bar = null; }
    button = bar && bar.element ? bar.element : M.el("button", { class: "main-genericButton-button mogg-speed-own", html: icon, onclick: toggle });
    button.type = "button";
    button.classList.add("mogg-speed-btn");
    button.setAttribute("aria-haspopup", "dialog");
    mark();
    place();
  }
  // Spotify draws its bar anew now and then, Spicetify puts its buttons there only once.
  function place() {
    if (!button || button.isConnected) return;
    const right = document.querySelector(".main-nowPlayingBar-right > div"), volume = document.querySelector('[data-testid="volume-bar"]');
    if (right) right.prepend(button); else if (volume) volume.before(button);
  }

  function put() {
    if (!pop) return;
    const b = button.getBoundingClientRect(), wide = document.documentElement.clientWidth, w = pop.offsetWidth;
    pop.style.left = Math.max(8, Math.min(wide - w - 8, b.left + b.width / 2 - w / 2)) + "px";
    pop.style.bottom = Math.max(8, window.innerHeight - b.top + 10) + "px";
  }
  function toggle() { if (pop) close(true); else open(); }
  function open() {
    pop = M.el("div", { class: "mogg-ui mogg-speed-pop", role: "dialog", "aria-label": "Speed" }, control(M.el));
    pop.addEventListener("focusout", (e) => { if (e.relatedTarget && !inside(e.relatedTarget)) close(); });
    document.body.append(pop);
    put();
    mark();
    const word = pop.querySelector('[aria-pressed="true"]') || pop.querySelector("input");
    word.focus({ preventScroll: true });
  }
  function close(focus) {
    if (!pop) return false;
    const old = pop;
    pop = null;
    old.remove();
    mark();
    if (focus && button.isConnected) button.focus({ preventScroll: true });
    return true;
  }
  const inside = (node) => !!pop && (pop.contains(node) || button.contains(node));
  const outside = (e) => { if (pop && !inside(e.target)) close(); };

  const CSS = `
    .mogg-speed{--s-text:var(--mh-text,var(--spice-text,#fff));--s-sub:var(--mh-sub,var(--spice-subtext,#b3b3b3));--s-on:var(--mh-accent,var(--spice-button-active,#1ed760));--s-rgb:var(--mh-rgb,var(--spice-rgb-text,255,255,255));
      display:grid;gap:14px;max-width:300px;color:var(--s-text)}
    .mogg-speed .words{display:flex;gap:20px}
    .mogg-speed button{all:unset;box-sizing:border-box;cursor:pointer;font-size:15px;line-height:20px;font-weight:800;color:var(--s-sub);transition:color .15s ease}
    .mogg-speed button:hover{color:var(--s-text)}
    .mogg-speed button[aria-pressed="true"]{color:var(--s-on)}
    .mogg-speed button:focus-visible,.mogg-speed input:focus-visible{outline:2px solid var(--s-on);outline-offset:4px;border-radius:4px}
    .mogg-speed .row{display:flex;align-items:center;gap:14px}
    .mogg-speed b{min-width:44px;font-size:13px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums}
    .mogg-speed input{-webkit-appearance:none;appearance:none;flex:1;min-width:0;height:16px;margin:0;background:none;cursor:pointer;
      --x:calc(7px + (100% - 14px) * var(--p,.5));--a:min(50%,var(--x));--b:max(50%,var(--x));--dim:rgba(var(--s-rgb),.24)}
    .mogg-speed input::-webkit-slider-runnable-track{height:4px;border-radius:4px;background:linear-gradient(90deg,var(--dim) var(--a),var(--s-on) var(--a) var(--b),var(--dim) var(--b))}
    .mogg-speed input::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;margin-top:-5px;border-radius:50%;background:var(--s-text);box-shadow:0 1px 4px rgba(0,0,0,.4)}
    .mogg-speed p{margin:0;font-size:12.5px;line-height:1.45;color:var(--s-sub)}
    .mogg-speed p[hidden]{display:none}
    .mogg-speed.off .words,.mogg-speed.off .row{opacity:.45}
    .mogg-speed.off button,.mogg-speed.off input{cursor:default}
    .mogg-speed-pop{position:fixed;z-index:2147483000;box-sizing:border-box;width:280px;max-width:calc(100vw - 16px);padding:16px 18px;border-radius:12px;background:var(--spice-card,#282828);
      box-shadow:0 16px 40px rgba(0,0,0,.5);font-family:var(--encore-body-font-stack,system-ui,sans-serif);animation:mogg-speed-in .16s cubic-bezier(.2,.8,.2,1)}
    @keyframes mogg-speed-in{from{opacity:0;transform:translateY(6px)}}
    .mogg-speed-btn{flex:none}
    .mogg-speed-btn svg{display:block;width:16px;height:16px}
    .mogg-speed-own{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;background:none;color:var(--spice-subtext,#b3b3b3);cursor:pointer}
    .mogg-speed-own:hover{color:var(--spice-text,#fff)}
    .mogg-speed-btn.on{color:var(--spice-button-active,#1ed760)}
    @media (prefers-reduced-motion:reduce){.mogg-speed-pop{animation:none}.mogg-speed button{transition:none}}
  `;

  /* ---- start and stop ---- */

  const offs = [];
  function attach() {
    let a = null;
    try { a = M.player.api(); } catch (_) {}
    if (!a || a === player) return;
    detach();
    player = a;
    const ev = a.getEvents(), S = platform("ShuffleAPI");
    wrap(ev, "emit", (emit) => function (name, st) { if (name === "update") correct(st); return emit.apply(this, arguments); });
    wrap(spice().Player, "getProgress", (get) => function () { const st = list && state(); return st && seen.has(st) ? Math.round(posOf(st)) : get.apply(this, arguments); });
    offs.push(ev.addListener("update", (e) => look(e && e.data)));
    try { offs.push(S.getEvents().addListener("update_complete", (e) => shuffled(e.data.contextURI, Number(e.data.shuffleMode)))); } catch (_) {}
    look(state());
  }
  function detach() {
    while (offs.length) { const off = offs.pop(); if (typeof off === "function") off(); }
    unwrap();
    player = null;
  }
  // Joining a lobby or leaving it, a new player after signing in, a new player bar.
  function watch() {
    attach();
    place();
    if (inLobby() === lobby) return;
    lobby = !lobby;
    if (lobby) { want = 1; note = ""; if (list && list.rate === 1) drop(); }
    tries = 0;
    draw();
    go();
  }

  let round = 0;
  Moggtify.extension({
    id: "speed",
    start(ctx) {
      M = ctx.M;
      const mine = ++round;
      want = 1; note = ""; drawn = "";
      lobby = inLobby();
      if (!list) list = saved();
      ctx.style(CSS);
      attach();
      makeButton();
      ctx.interval(watch, 250);
      ctx.hotkey("escape", () => close(true), { allowInInputs: true });
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", put);
      ctx.onDispose(async () => {
        document.removeEventListener("pointerdown", outside, true);
        window.removeEventListener("resize", put);
        close();
        button.remove();
        button = bar = null;
        want = 1;
        // Normal speed first, then let go of Spotify's player.
        for (let i = 0; i < 20 && mine === round; i++) {
          tries = 0;
          await go();
          if (!list || inLobby()) break;
          await M.sleep(300);
        }
        if (mine === round) { clearTimeout(timer); detach(); }
      });
    },
  });

  Moggtify.hub.addSection({ extra: "speed", render: ({ el }) => control(el) });
})();
