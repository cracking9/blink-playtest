// Blink: the browser front end. It draws g.s / g.L from sim.js and feeds it keys; it never changes a rule.
// Everything the workshop and the tests need is on window: LEVELS, STEP_DT, startLevel, update, loop, runStart, runSend, BUILD, BlinkGame.
(function () {
  'use strict';
  const G = typeof window !== 'undefined' ? window : globalThis;
  const B = G.Blink, K = B.K, CP_EVERY = K.CP_EVERY;
  const LEVELS = G.LEVELS = G.LEVELS || [];
  const STEP_DT = G.STEP_DT = 1 / 60;
  G.BUILD = G.BUILD || 'local';
  let COMMIT = null;
  // Outside playtest (playtest-mode.js): null in the local game.
  let PT = null;

  // ---------- words (every UI string; mirrored in docs/text/new-wording.json) ----------
  const T = {
    title: 'Blink', subtitle: 'Descend into the dark', play: 'Play', settings: 'Settings', levels: 'Floors', resume: 'Resume', restart: 'Restart', retry: 'Retry',
    next: 'Next', back: 'Back', paused: 'Paused', sound: 'Sound', on: 'On', off: 'Off', touch: 'Touch controls',
    touchSides: 'Sides', touchArrows: 'Arrows', touchOff: 'Off', moveButtons: 'Move buttons', moveDone: 'Done',
    resetButtons: 'Reset button positions', selectTitle: 'Floors', won: 'Gold!', lost: 'Out of lives', locked: 'Locked',
    pause: 'Pause', levelN: 'Floor {n}', left: 'Left', right: 'Right', jump: 'Jump', desync: 'desync at step {n}', replayOk: 'replay matches',
    replayEnd: 'replay ended', badLevel: 'Could not load that level',
    go: 'Go', again: 'Again', restartQ: 'Restart?', resetHold: 'Hold to clear all progress', coinsAll: '{n}', prevFloor: 'Floor before', nextFloor: 'Next floor',
    blinkRule: 'After a death you come back on the torch flickering. Nothing can hurt you while you flicker, and in the instants you are gone you pass through walls. Come back inside a wall and you pop out the nearer side.',
  };
  G.BLINK_TEXT = T;

  // ---------- storage ----------
  const store = {
    get(k) { try { return G.localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { G.localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { G.localStorage.removeItem(k); } catch (e) {} },
    json(k, d) { try { const v = JSON.parse(G.localStorage.getItem(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } },
  };
  const hasDoc = typeof document !== 'undefined';
  const $ = id => hasDoc ? document.getElementById(id) : null;

  // ---------- state ----------
  let screen = 'title';            // title (nothing loaded yet) | play (a floor is loaded, under whatever card shows)
  let cur = null;                  // { n, lv, g, seed, lab }
  let paused = false;              // the floor is stopped: the floor card, the menu, the Restart? card or Settings
  // ui.menu: the card showing (Higher Ground's states): intro (the floor card) | none (playing) | pause (the menu) | confirm
  // (Restart?) | win | lose | settings. ui.pick: the floor picked on the menu and the end cards. ui.resetSel: the reset
  // arrow is chosen; ui.reset: { held, by } while it is held.
  let ui = { menu: 'none', from: 'intro', card: null, freeze: false, pick: 0, resetSel: false, reset: null };
  let rec = null, applied = 0, play = null;
  let animT = 0, fx = null, crng = B.mulberry32(1);
  let touchMode = store.get('blink.touch') || 'sides';
  if (touchMode !== 'sides' && touchMode !== 'arrows' && touchMode !== 'off') touchMode = 'sides';
  let touchSeen = false, dragMode = false;
  try { touchSeen = !!(G.matchMedia && G.matchMedia('(pointer: coarse)').matches === true); } catch (e) {}
  const V = { w: G.innerWidth || 800, h: G.innerHeight || 600, dpr: 1, cell: 0, ox: 0, oy: 0, hud: 44, portrait: false, ctrl: 0, jump: 60 };

  // ---------- art ----------
  const ART = {};
  // one look: 16 x 16 pixel art (Kenney Tiny Dungeon / Tiny Town), always drawn with smoothing off
  const NAMES = ['chest_closed', 'chest_open', 'coin', 'door', 'door_double', 'gate_left', 'gate_mid', 'gate_right', 'hatch_left', 'hatch_one', 'hatch_right', 'hero', 'key', 'lamp_lit', 'lamp_lit2', 'lamp_unlit', 'lever', 'lever_on', 'plate_down', 'plate_up',
    'potion_empty', 'potion_full', 'slime', 'spider', 'spikes', 'statue', 'stone', 'stone_slit', 'sword', 'trapdoor'];
  G.BLINK_ASSETS = NAMES.map(n => 'assets/' + n + '.png');
  // the drawn part of each sprite inside its tile: [x0, y0, x1, y1] in source pixels, so a sprite can be fitted to its collision box
  const BB = { hero: [0, 1, 16, 16], slime: [1, 2, 15, 14], spider: [0, 0, 16, 16], sword: [4, 0, 12, 16], key: [0, 2, 16, 14], potion_full: [3, 2, 13, 15],
    chest_closed: [0, 2, 16, 16], chest_open: [0, 0, 16, 16] };
  if (typeof Image !== 'undefined') for (const n of NAMES) { const im = new Image(); im.src = 'assets/' + n + '.png'; ART[n] = im; }
  const ready = im => !!(im && im.complete && im.naturalWidth > 0);

  // ---------- sound (Peter's picked sound files; nothing before a gesture) ----------
  const Snd = { ctx: null, muted: store.get('blink.mute') === '1' };
  function audioUnlock() {
    try {
      if (!Snd.ctx) {
        const AC = G.AudioContext || G.webkitAudioContext;
        if (!AC) return;
        // iPhone: 'playback' so the ring/silent switch doesn't mute the game (Safari 16.4+).
        try { if (G.navigator && G.navigator.audioSession) G.navigator.audioSession.type = 'playback'; } catch (e) {}
        Snd.ctx = new AC();
      }
      if (Snd.ctx.state !== 'running' && Snd.ctx.resume) {
        Snd.ctx.resume();
        // older iOS only unlocks once something is started inside the gesture: a one-sample silent buffer.
        try { const s = Snd.ctx.createBufferSource(); s.buffer = Snd.ctx.createBuffer(1, 1, 22050); s.connect(Snd.ctx.destination); s.start(0); } catch (e) {}
      }
      loadSamples();
    } catch (e) { Snd.ctx = null; }
  }
  // Peter's picks from the Workshop sound sampler (13 Dec 2026): assets/sfx/<moment>.ogg at the sampler's gain;
  // moments Peter didn't pick make no sound, and nothing plays until a file has loaded.
  const SAMPLE_GAIN = { jump: 0.18, land: 0.176, die: 0.184, lose: 0.531, respawn: 0.176, solid: 0.063, push: 0.158, lamp: 0.164, key: 0.182,
    weapon: 2.0, door: 0.158, heart: 0.176, trap: 0.158, lever: 0.351, grind: 0.17, mondie: 0.243, win: 0.257 };
  const SAMPLES = {};
  function loadSamples() {
    const c = Snd.ctx; if (!c || Snd.loading || typeof fetch === 'undefined') return; Snd.loading = true;
    for (const n of Object.keys(SAMPLE_GAIN)) {
      // .ogg first; Safari (Mac and iPhone) can't always decode Ogg, so it falls back to the .mp3 copy.
      const get = ext => fetch('assets/sfx/' + n + ext).then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status))
        .then(a => new Promise((ok, no) => { const p = c.decodeAudioData(a, ok, no); if (p && p.then) p.then(ok, no); }));
      get('.ogg').catch(() => get('.mp3')).then(b => { SAMPLES[n] = b; }, () => {});
    }
  }
  function sample(n) {
    const c = Snd.ctx, b = SAMPLES[n]; if (!c || !b) return false; if (Snd.muted) return true;
    try { const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; g.gain.value = SAMPLE_GAIN[n]; s.connect(g); g.connect(c.destination); s.start(); (Snd.played = Snd.played || []).push(n); if (Snd.played.length > 20) Snd.played.shift(); return true; }
    catch (e) { return false; }
  }
  function sfx(n) { sample(n); }
  G.BLINK_SOUND = () => ({ state: Snd.ctx ? Snd.ctx.state : 'none', muted: Snd.muted, loaded: Object.keys(SAMPLES), played: Snd.played || [] });
  // Leaving the page and coming back (Peter, 13 Dec 2026, Chrome on his phone: "Leaving the window and coming back muted it"):
  // Chrome can hand back a context that says 'running' but plays nothing, so put it to sleep on the way out and wake it on the
  // way back in (sticky activation lets resume() work without a fresh tap); any later tap still wakes it as before.
  function audioSleep() { try { if (Snd.ctx && Snd.ctx.state === 'running' && Snd.ctx.suspend) Snd.ctx.suspend(); } catch (e) {} }
  function audioWake() { try { if (Snd.ctx && Snd.ctx.state !== 'running' && Snd.ctx.state !== 'closed' && Snd.ctx.resume) Snd.ctx.resume().catch(() => {}); } catch (e) {} }
  G.BLINK_AUDIO_SLEEP = audioSleep; G.BLINK_AUDIO_WAKE = audioWake;
  function setMute(m) { Snd.muted = !!m; store.set('blink.mute', m ? '1' : '0'); }

  // ---------- progress ----------
  // Coins are saved by floor id in blink.progress. As in Higher Ground, the open floors run on from floor 1 to one past
  // the furthest floor won (openCount); the rest are locked. Lab rooms go on the end of LEVELS and are never counted.
  const progress = () => { const p = store.json('blink.progress', {}); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; };
  const starsFor = lv => (lv && lv.best >= 1 && lv.best <= 3) ? lv.best : 3;
  function realN() { let n = 0; while (n < LEVELS.length && !LEVELS[n].__lab) n++; return n; }
  function openCount() {
    const p = progress(), n = realN(); let c = 1;
    for (let i = 0; i < n; i++) if (p[LEVELS[i].id] > 0) c = i + 2;
    return Math.max(1, Math.min(n, c));
  }
  function unlocked(i) { return i < openCount(); }
  function progressBlank() { const p = progress(); for (let i = 0; i < realN(); i++) if (p[LEVELS[i].id] > 0) return false; return true; }
  function saveStars(lv, n) { const p = progress(); if (!(p[lv.id] >= n)) { p[lv.id] = n; store.set('blink.progress', JSON.stringify(p)); } }
  const RESET_HOLD = 1.5;          // seconds Space (or a finger, or the mouse) is held on the reset arrow to wipe progress

  // ---------- cosmetic particles (the cosmetic RNG never touches the sim) ----------
  fx = { list: [], cardT: 0, won: 0, winT: 0, lamps: {} };
  function P(o) { fx.list.push(o); return o; }
  const rnd = (a, b) => a + (b - a) * crng();
  function puff(x, y, n, col, speed, life) {
    for (let i = 0; i < n; i++) { const a = crng() * 6.283, v = rnd(0.3, 1) * speed; P({ k: 'dot', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.2, g: 0.4, life: life || 28, t: 0, r: rnd(30, 70), col }); }
  }
  function ring(x, y, col, max, life) { P({ k: 'ring', x, y, life: life || 22, t: 0, r: max || 380, col }); }
  function burst() {      // gold out of the chest
    const it = cur.g.s.items.find(o => o.k === 'chest'); if (!it) return;
    const cx = it.x + it.w / 2, cy = it.y + it.h * 0.25;
    for (let i = 0; i < 34; i++) {
      P({ k: 'spr', img: 'coin', x: cx, y: cy, vx: rnd(-16, 16), vy: rnd(-56, -24), g: 1.5, life: 110 + Math.floor(rnd(0, 30)), t: 0,
        r: 170, ph: crng() * 6.28, spin: rnd(0.08, 0.2) });
    }
    for (let i = 0; i < 14; i++) P({ k: 'spark', x: cx + rnd(-it.w / 2, it.w / 2), y: cy + rnd(-it.h / 2, 0), vx: rnd(-3, 3), vy: rnd(-6, -1), g: 0, life: 50, t: 0, r: rnd(28, 55), col: '#fff3b0' });
  }
  function fxTick() {
    for (const p of fx.list) { p.t++; if (p.vx !== undefined) { p.x += p.vx; p.y += p.vy; p.vy += p.g || 0; if (p.k === 'dot') { p.vx *= 0.94; } } }
    fx.list = fx.list.filter(p => p.t < p.life);
    if (fx.won) { fx.winT++; if (fx.winT === 9 || fx.winT === 18) burst(); }
  }

  // ---------- events: sounds and puffs ----------
  function onEvents(g, evs) {
    const s = g.s, pw = K.PW, ph = K.PH;
    for (const e of evs) {
      switch (e.t) {
        case 'jump': sfx('jump'); puff(s.x + pw / 2, s.y + ph, 4, '#cbbfae', 4, 18); break;
        case 'land': sfx('land'); puff(e.x + pw / 2, e.y + ph, 5, '#cbbfae', 5, 20); break;
        case 'die': sfx('die'); puff(e.x + pw / 2, e.y + ph / 2, 12, '#d9c2a3', 11, 30); ring(e.x + pw / 2, e.y + ph / 2, '#ffe2b0', 420); break;
        case 'lose': sfx('lose'); break;
        case 'respawn': sfx('respawn'); break;
        case 'solid': sfx('solid'); break;
        case 'push': sfx('push'); break;
        case 'lamp': sfx('lamp'); puff(e.x + 300, e.y + 200, 6, '#ffd37a', 5, 28); break;
        case 'key': sfx('key'); puff(e.x + 150, e.y + 150, 6, '#ffe58a', 6, 24); break;
        case 'weapon': sfx('weapon'); puff(e.x + 150, e.y + 150, 6, '#e8eeff', 6, 24); break;
        case 'heart': sfx('heart'); puff(e.x + 300, e.y + 300, 8, '#ff8aa0', 6, 28); break;
        case 'door': sfx('door'); puff(e.x + 300, e.y + 300, 10, '#c9b27a', 6, 30); break;
        case 'trap': sfx('trap'); puff(e.x + 300, e.y + 480, 5, '#ffe0a0', 4, 20); break;
        case 'lever': sfx('lever'); puff(e.x + 300, e.y + 300, 7, '#ffe0a0', 5, 24); break;
        case 'grind': sfx('grind'); puff(e.x + K.STAT_W / 2, e.y + K.STAT_H, 5, '#b9b2c4', 4, 20); break;
        case 'mondie': sfx('mondie'); puff(e.x + K.MON_W / 2, e.y + K.MON_H / 2, 9, '#a7e36a', 7, 24); break;
        case 'win': sfx('win'); fx.won = 1; fx.winT = 0; fx.cardT = 110; burst(); break;
      }
    }
    if (s.mode === 'lost' && !fx.cardT) fx.cardT = 60;
  }

  // ---------- recorder ----------
  const KEYBITS = { L: 1, R: 2, U: 4 };
  function newRec(seed) { return { seed, keys: [], cps: [], t0: Date.now() }; }
  function logChanges(g, mask) {
    const at = g.s.step + 1, ch = mask ^ applied;
    if (!ch) return;
    for (const k of ['L', 'R', 'U']) if (ch & KEYBITS[k]) rec.keys.push([at, mask & KEYBITS[k] ? 'd' : 'u', k]);
  }
  // next (playtest only): the floor index the game is going to when the attempt is cut short; leaving: the page is closing.
  function endAttempt(end, why, next, leaving) {
    const r = rec; rec = null;
    if (!r || !cur || !r.keys.length) return null;
    const s = cur.g.s, lv = cur.lv, won = end === 'won';
    const run = {
      v: 1, id: 'b' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36), game: 'blink',
      room: cur.lab ? cur.lab : cur.n, title: lv.title || lv.id || '', build: G.BUILD, commit: COMMIT, seed: r.seed,
      when: new Date().toISOString(), player: store.get('blink.player') || 'anon', keys: r.keys, cps: r.cps, end,
      why: why || (end === 'lost' ? s.why : ''), steps: s.step, t: +(s.step / 60).toFixed(2), stars: won ? Math.min(s.lives, starsFor(lv)) : 0,
    };
    if (s.glitch) run.glitch = s.glitch;
    if (cur.lab) run.roomData = JSON.parse(JSON.stringify(lv, (k, v) => k === '__lab' ? undefined : v));
    if (PT) { run.levelId = lv.id; PT.attempt(run, s.deaths, next === undefined ? 0 : next + 1, leaving); }
    else try { G.runSend(run); } catch (e) {}
    return run;
  }
  G.runSend = function runSend(run, leaving) {
    try {
      if (typeof fetch !== 'function' || !G.location || !/^https?:/.test(G.location.protocol || '')) return;
      const body = JSON.stringify(run);
      fetch('api/runs', { method: 'POST', keepalive: body.length < 60000, headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
    } catch (e) {}
  };

  // ---------- starting levels ----------
  function startLevel(n, seed) {
    endAttempt('quit', 'restart', n);
    const lv = LEVELS[n]; if (!lv) return false;
    seed = seed === undefined || seed === null ? (Math.floor(Math.random() * 4294967296) >>> 0) : (seed >>> 0);
    let g;
    try { g = B.newGame(lv, seed); } catch (e) { note(T.badLevel); return false; }
    return begin({ n, lv, g, seed, lab: lv.__lab || null });
  }
  G.startLevel = startLevel;
  function begin(c) {
    const seed = c.seed;
    cur = c;
    if (PT && !c.lab) PT.floorChange(c.n + 1);
    screen = 'play'; paused = false; play = null; applied = 0;
    releaseAll();   // every attempt starts with nothing held; a key still down must be pressed afresh (auto-repeat is ignored)
    rec = newRec(seed); crng = B.mulberry32((seed ^ 0x9e3779b9) >>> 0);
    fx = { list: [], cardT: 0, won: 0, winT: 0, lamps: {} };
    ui.menu = 'none'; ui.card = null; ui.pick = c.n; ui.resetSel = false; ui.reset = null; animT = 0;
    syncScreen(); layout(); renderMenu();
    return true;
  }

  // ---------- the fixed step ----------
  function heldMask() { return (held.L.size ? 1 : 0) | (held.R.size ? 2 : 0) | (held.U.size ? 4 : 0); }
  function playMask() {
    const s = cur.g.s;
    while (play.i < play.keys.length && play.keys[play.i][0] <= s.step + 1) {
      const e = play.keys[play.i++], b = KEYBITS[e[2]] || 0;
      if (e[1] === 'd') play.mask |= b; else play.mask &= ~b;
    }
    return play.mask;
  }
  function update(dt) {
    if (!cur) return;
    const g = cur.g, s = g.s;
    animT += STEP_DT;
    if (s.mode !== 'won' && s.mode !== 'lost' && !(play && play.done)) {
      const mask = play ? playMask() : heldMask();
      if (rec && !play) logChanges(g, mask);
      applied = mask;
      B.step(g, mask);
      onEvents(g, s.ev);
      if (s.step % CP_EVERY === 0) {
        const h = B.fnv(B.sig(g));
        if (rec) rec.cps.push([s.step, h]);
        if (play && play.cps.has(s.step) && play.cps.get(s.step) !== h && play.bad === null) { play.bad = s.step; note(T.desync.replace('{n}', s.step)); }
      }
      if (rec && (s.mode === 'won' || s.mode === 'lost')) {
        const run = endAttempt(s.mode, s.mode === 'lost' ? s.why : '');
        if (s.mode === 'won' && !cur.lab) saveStars(cur.lv, Math.min(s.lives, starsFor(cur.lv)));
        cur.lastRun = run;
      }
      if (play && (s.mode === 'won' || s.mode === 'lost' || s.step >= play.end)) { play.done = true; if (play.bad === null) note(s.step >= play.end || s.mode !== 'alive' ? T.replayOk : T.replayEnd); }
    }
    fxTick();
    if (fx.cardT > 0 && --fx.cardT === 0 && !play && (s.mode === 'won' || s.mode === 'lost')) showCard();
  }
  G.update = update;

  // ---------- run playback ----------
  function runStart(run) {
    let n = run.room;
    if (run.roomData) { const lv = JSON.parse(JSON.stringify(run.roomData)); lv.__lab = typeof n === 'string' ? n : 'run'; LEVELS.push(lv); n = LEVELS.length - 1; }
    else if (typeof n === 'string') { n = LEVELS.findIndex(l => l.id === n); }
    if (!(n >= 0) || !LEVELS[n]) { note(T.badLevel); return false; }
    if (!startLevel(n, run.seed)) return false;
    rec = null;
    startPlayback(run);
    return true;
  }
  G.runStart = runStart;
  G.BLINK_GAME = () => cur && cur.g;   // checks and pictures (test scripts read the live floor)
  function startPlayback(run) {
    play = { keys: (run.keys || []).slice().sort((a, b) => a[0] - b[0]), i: 0, mask: 0, cps: new Map((run.cps || []).map(c => [c[0], c[1]])), bad: null, done: false, end: run.steps || 1e9 };
  }

  // ---------- input: one path, keyboard and touch alike ----------
  const held = { L: new Set(), R: new Set(), U: new Set() };
  const KEYMAP = { ArrowLeft: 'L', KeyA: 'L', ArrowRight: 'R', KeyD: 'R', ArrowUp: 'U', KeyW: 'U', Space: 'U' };
  function press(k, src) { held[k].add(src); }
  function release(k, src) { held[k].delete(src); }
  function releaseAll() { held.L.clear(); held.R.clear(); held.U.clear(); tp.clear(); setBtnDown(); }
  const playing = () => screen === 'play' && !paused && ui.menu === 'none';

  // Keys work as in Higher Ground (see keys.js, the one table of them, and README "Keys"). In play: Left / Right walk,
  // Up / W / Space jump, R the Restart? card, Esc (or P) the menu. On the cards: Left / Right pick a floor, Space goes,
  // R restarts this floor, Down chooses the reset arrow. WASD work as the arrows everywhere; M mutes anywhere.
  const WASD = { KeyW: 'ArrowUp', KeyA: 'ArrowLeft', KeyS: 'ArrowDown', KeyD: 'ArrowRight' };
  const CARD_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyR', 'Escape', 'KeyP'];
  function onKeyDown(e) {
    const code = e.code, pd = () => { if (e.preventDefault) e.preventDefault(); };
    if (PT && PT.blocked) return;                            // the playtest name screen is up
    audioUnlock();
    if (e.metaKey || e.ctrlKey || e.altKey) return;           // browser shortcuts (Cmd+R, Cmd+arrows) stay the browser's
    if (code === 'KeyM') { if (!e.repeat) { setMute(!Snd.muted); if (ui.menu === 'settings') renderMenu(); } return; }
    if (screen !== 'play' || !cur || dragMode) return;
    const m = ui.menu;
    if (m === 'none') {                                       // playing
      const k = KEYMAP[code];
      if (k) { pd(); if (!e.repeat) press(k, 'kb:' + code); return; }   // auto-repeat never counts as a fresh press
      if (e.repeat) return;
      if (code === 'KeyR') { pd(); askRestart(); return; }
      if (code === 'Escape' || code === 'KeyP') { pd(); pause(); return; }
      return;
    }
    if (m === 'settings') { menuKey(e); return; }
    const c = WASD[code] || code;
    if (!CARD_KEYS.includes(c)) return;
    pd();
    if (e.repeat) return;                                     // on a card a held key does one thing
    const esc = c === 'Escape' || c === 'KeyP';
    if (esc) { if (m === 'pause') goPick(cur.n); return; }    // the menu: carry on with this floor, whatever is picked
    if (ui.resetSel && (m === 'intro' || m === 'pause')) {    // on the reset arrow: hold Space to wipe progress
      if (c === 'Space') { ui.reset = { held: 0, by: 'key' }; resetRing(); return; }
      ui.resetSel = false; ui.reset = null;
      if (c === 'ArrowUp' || c === 'ArrowDown' || c === 'KeyR') { renderMenu(); return; }
    }
    if (m === 'intro') {
      if (c === 'ArrowDown' && resetShown()) { ui.resetSel = true; renderMenu(); }
      else if (c === 'Space') resume();
      else if (c === 'ArrowLeft' && cur.n > 0) showIntro(cur.n - 1);
      else if (c === 'ArrowRight' && cur.n + 1 < openCount()) showIntro(cur.n + 1);
      else renderMenu();
      return;
    }
    if (m === 'confirm') {                                    // R or Space: yes, restart. Any arrow: no, carry on.
      if (c === 'KeyR' || c === 'Space') restartLevel();
      else if (c.startsWith('Arrow')) resume();
      return;
    }
    if (m === 'pause') {
      if (c === 'ArrowDown' && resetShown()) { ui.resetSel = true; renderMenu(); }
      else pickKey(c);
      return;
    }
    if (m === 'win' || m === 'lose') pickKey(c);
  }
  function onKeyUp(e) {
    const k = KEYMAP[e.code];
    if (k) { release(k, 'kb:' + e.code); if (e.preventDefault && screen === 'play') e.preventDefault(); }
    if (e.code === 'Space' && ui.reset && ui.reset.by === 'key') { ui.reset = null; resetRing(); }   // let go before the ring closes: nothing happens
  }
  // The picker shared by the menu and the end cards: Left / Right pick among the open floors, Space goes (goPick),
  // R restarts this floor. True if the key was the picker's.
  function pickKey(code) {
    if (!cur) return false;
    const pick = ui.pick === undefined || ui.pick === null ? cur.n : ui.pick, top = openCount() - 1;
    if (code === 'ArrowLeft') ui.pick = Math.max(0, pick - 1);
    else if (code === 'ArrowRight') ui.pick = Math.min(Math.max(top, cur.n), pick + 1);
    else if (code === 'Space') { goPick(pick); return true; }
    else if (code === 'KeyR') { restartLevel(); return true; }
    else return false;
    renderMenu();
    return true;
  }
  // Go to a picked floor: this floor carries on (the menu) or starts again (the end cards); any other starts afresh.
  function goPick(n) {
    if (!cur) return false;
    ui.resetSel = false; ui.reset = null;
    if (n === cur.n) { if (ui.menu === 'pause') resume(); else restartLevel(); return true; }
    return startLevel(n);
  }
  function menuKey(e) {
    const code = e.code, m = $('menu');
    if (code === 'Escape' || code === 'KeyP') { if (ui.menu === 'settings') settingsBack(); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[code];
    if (!dir || !m || !m.querySelectorAll) return;
    const els = Array.prototype.slice.call(m.querySelectorAll('button:not([disabled])'));
    if (!els.length) return;
    if (e.preventDefault) e.preventDefault();
    const a = document.activeElement, items = els.map(x => { const r = x.getBoundingClientRect(); return { x, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; });
    const me = items.find(i => i.x === a);
    if (!me) { els[0].focus(); return; }
    let best = null, bs = 1e18;
    for (const it of items) {
      if (it === me) continue;
      const dx = it.cx - me.cx, dy = it.cy - me.cy, along = dx * dir[0] + dy * dir[1], across = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
      if (along <= 4) continue;
      const sc = along + across * 2.2;
      if (sc < bs) { bs = sc; best = it; }
    }
    if (best) best.x.focus();
  }

  // touch: "Sides" (halves + jump bar) and "Arrows" (three draggable buttons) both only press/release the same keys
  const tp = new Map();      // pointerId -> zone key
  function zoneAt(x, y) { return y > V.h - V.jump ? 'U' : (x < V.w / 2 ? 'L' : 'R'); }
  function touchDown(id, x, y) {
    if (touchMode !== 'sides') return;
    touchSeen = true; audioUnlock();
    const z = zoneAt(x, y); tp.set(id, z); press(z, 't' + id);
  }
  function touchMove(id, x, y) {
    if (touchMode !== 'sides' || !tp.has(id)) return;
    const z = tp.get(id); if (z === 'U') return;
    const nz = x < V.w / 2 ? 'L' : 'R';
    if (nz !== z) { release(z, 't' + id); press(nz, 't' + id); tp.set(id, nz); }
  }
  function touchUp(id) { if (!tp.has(id)) return; release(tp.get(id), 't' + id); tp.delete(id); }
  function btnDown(k, id) { touchSeen = true; audioUnlock(); press(k, 'b' + id); setBtnDown(); }
  function btnUp(k, id) { release(k, 'b' + id); setBtnDown(); }
  function setBtnDown() { const bs = btns; if (!bs) return; for (const k of ['L', 'R', 'U']) if (bs[k] && bs[k].classList) bs[k].classList.toggle('down', held[k].size > 0); }

  // The menu (Esc, ❚❚, or the window losing focus): the floor stops and the picker starts on this floor.
  function pause() {
    if (screen !== 'play' || paused || ui.menu !== 'none') return;
    paused = true; releaseAll(); ui.menu = 'pause'; ui.pick = cur.n; ui.resetSel = false; ui.reset = null; renderMenu();
  }
  function resume() { if (screen !== 'play') return; paused = false; ui.menu = 'none'; ui.resetSel = false; ui.reset = null; releaseAll(); renderMenu(); }
  // R (or ↻) in play: the Restart? card, so a stray R never throws a run away.
  function askRestart() {
    if (screen !== 'play' || ui.menu !== 'none' || !cur) return;
    paused = true; releaseAll(); ui.menu = 'confirm'; renderMenu();
  }
  function restartLevel() { if (!cur) return; const n = cur.n; endAttempt('quit', 'restart'); startLevel(n); }
  // A floor's card (the page opens on one): the floor drawn behind, stopped; Space plays it.
  function showIntro(n, seed) {
    if (!startLevel(n, seed)) return false;
    paused = true; ui.menu = 'intro'; ui.pick = n; renderMenu();
    return true;
  }
  const resetShown = () => !!cur && (ui.menu === 'intro' || ui.menu === 'pause') && !progressBlank();
  function resetProgress() {
    store.del('blink.progress');
    ui.reset = null; ui.resetSel = false;
    showIntro(0);
  }
  function resetTick(dt) {
    if (!ui.reset) return;
    if (!resetShown()) { ui.reset = null; return; }
    ui.reset.held += dt;
    if (ui.reset.held >= RESET_HOLD) resetProgress(); else resetRing();
  }
  function resetRing() {
    const b = $('resetBtn'); if (!b || !b.style) return;
    b.style.setProperty('--f', String(ui.reset ? Math.min(1, ui.reset.held / RESET_HOLD) : 0));
    if (b.classList) b.classList.toggle('held', !!ui.reset);
  }
  function onBlur() { releaseAll(); if (ui.reset) { ui.reset = null; resetRing(); } if (screen === 'play' && ui.menu === 'none' && !(play && play.done)) pause(); }

  // ---------- layout ----------
  function layout() {
    const w = G.innerWidth || 800, h = G.innerHeight || 600, dpr = Math.min(3, G.devicePixelRatio || 1);
    V.w = w; V.h = h; V.dpr = dpr; V.portrait = h > w * 1.15;
    const touchOn = touchSeen && touchMode !== 'off';
    const jb = document.querySelector && document.querySelector('#touch .jump');
    V.ctrl = V.portrait && touchOn ? Math.round(Math.max(150, h * 0.26)) : (touchOn && touchMode === 'sides' ? Math.max(V.jump, (jb && jb.offsetHeight) || 0) : 0);
    if (cur) {
      const L = cur.g.L, aw = w, ah = h - V.hud - V.ctrl;
      V.cell = Math.max(8, Math.floor(Math.min(aw / L.cols, ah / L.rows) * dpr));
      V.ox = Math.round((w * dpr - V.cell * L.cols) / 2);
      V.oy = V.portrait && V.ctrl ? Math.round((V.hud + 4) * dpr) : Math.round((V.hud * dpr + (ah * dpr - V.cell * L.rows) / 2));
    }
    const cv = $('cv');
    if (cv) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
    placeButtons(); syncTouch();
  }

  // ---------- drawing ----------
  function drawImg(name, x, y, w, h, alpha) {
    const im = ART[name]; if (!ready(im)) return;
    if (alpha !== undefined) ctx.globalAlpha = alpha;
    ctx.drawImage(im, x, y, w, h);
    if (alpha !== undefined) ctx.globalAlpha = 1;
  }
  function rr(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  // a sprite fitted by its drawn box: bbox bottom on `bottom`, bbox centred on cx, `sc` canvas pixels per source pixel; sx, sy stretch it a little
  function drawSpr(name, cx, bottom, sc, sx, sy, alpha) {
    const im = ART[name]; if (!ready(im)) return;
    const b = BB[name] || [0, 0, im.naturalWidth, im.naturalHeight], w = im.naturalWidth * sc * (sx || 1), h = im.naturalHeight * sc * (sy || 1);
    const bx = (b[0] + b[2]) / 2 * sc * (sx || 1), by = b[3] * sc * (sy || 1);
    if (alpha !== undefined) ctx.globalAlpha = alpha;
    ctx.drawImage(im, cx - bx, bottom - by, w, h);
    if (alpha !== undefined) ctx.globalAlpha = 1;
  }
  function glow(x, y, r, rgb, a) {
    const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(' + rgb + ',' + a + ')'); gr.addColorStop(1, 'rgba(' + rgb + ',0)');
    ctx.fillStyle = gr; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Art is pack tiles only (Peter, 11 Dec 2026: "Don't ever draw assets for these games, always use the packs"): canvas
  // work below only places, crops, flips, turns and stretches Kenney tiles, plus light (glow) and particles.
  // A lamp is the Roguelike Base Pack wall torch filling its cell. The one the hero will wake at (s.lamp) is lit (its two
  // flame tiles take turns); the rest are cold (the pack's unlit torch).
  function drawLamp(l, i, s, cd, x, y) {
    const lit = i === s.lamp;
    if (!lit) { drawImg('lamp_unlit', x, y, cd, cd); return; }
    glow(x + cd * 0.5, y + cd * 0.25, cd * (1.9 + 0.08 * Math.sin(animT * 11 + i * 2)), '255,170,70', 0.3);
    // The torch's two flame tiles take turns, the first one more often.
    drawImg(Math.floor(animT * 6 + i) % 3 === 2 ? 'lamp_lit2' : 'lamp_lit', x, y, cd, cd);
  }
  // A lever is the Pixel Platformer box lever (Peter, 13 Dec 2026: "B, and whenever possible try to have it affixed to a wall
  // or floor or ceiling (not just free-floating)"): lever (leaning left) until it is pulled, lever_on (leaning right) for good.
  // Its 18 x 18 tile is drawn at the same pixel size as the 16 x 16 tiles, box flush with the surface it is fixed to and
  // centred along it (one source pixel spills past each side). Where it is fixed comes from the floor's fixed layout:
  // stone or a thin floor right below: on the floor, as the pack draws it; else stone right above: flipped to hang from the
  // ceiling; else stone to the left or right: turned a quarter so the box sits on that wall; else standing as on a floor.
  function leverMount(L, c, r) {
    const at = (a, b) => (a < 0 || b < 0 || a >= L.cols || b >= L.rows) ? 1 : L.solid0[b * L.cols + a];
    const below = at(c, r + 1);
    return below === 1 || below === 7 ? 'floor' : at(c, r - 1) === 1 ? 'ceiling' : at(c - 1, r) === 1 ? 'left' : at(c + 1, r) === 1 ? 'right' : 'none';
  }
  G.leverMount = leverMount;
  function drawLever(x, y, cd, pulled, mount) {
    const p = cd / 16;
    ctx.save();
    ctx.translate(x + cd / 2, y + cd / 2);
    if (mount === 'ceiling') ctx.scale(1, -1);
    else if (mount === 'left') ctx.rotate(Math.PI / 2);
    else if (mount === 'right') ctx.rotate(-Math.PI / 2);
    drawImg(pulled ? 'lever_on' : 'lever', -cd / 2 - p, cd / 2 - 18 * p, 18 * p, 18 * p);   // box bottom (source row 17) on the cell edge
    if (!pulled) glow(-cd / 2 + 2.5 * p, -cd / 2 + 3.5 * p, cd * 0.45, '255,220,150', 0.18 + 0.08 * Math.sin(animT * 4));   // the handle's knob
    ctx.restore();
  }
  // A gate is one grille, however many cells (Peter, 13 Dec 2026: "A but can we connect it into a contiguous grid?"): the
  // Tiny Dungeon iron fence tiles, gate_left / gate_mid / gate_right by column (a one-wide gate: the left half of gate_left
  // and the right half of gate_right), so the bars and crossbars run on across every cell edge (the fence repeats every 8
  // source pixels across). Down the gate: the tile's scalloped top (source rows 0-3) once, plain bar rows (row 4) with a
  // crossbar (rows 6-7) about once a cell, then its bottom (rows 14-15) once.
  function gateRows(h) {
    // Crossbars only about once a cell (source rows 6-7), plain bars (row 4) between them, so it reads as a portcullis, not a
    // ladder (Peter, 13 Dec 2026: "make the portcullis look less like a ladder").
    const H = 16 * h, M = H - 6, nb = Math.max(1, Math.round(M / 16)), rows = [0, 1, 2, 3], mid = new Array(M).fill(4);
    for (let k = 0; k < nb; k++) { const y = Math.round((k + 0.5) * M / nb) - 1; mid[y] = 6; mid[y + 1] = 7; }
    rows.push(...mid, 14, 15);
    return rows;
  }
  G.gateRows = gateRows;
  const gateRowCache = {};
  function drawGateTile(t, x, y, cd) {
    const im = ART[t.name]; if (!ready(im)) return;
    const rows = gateRowCache[t.gh] || (gateRowCache[t.gh] = gateRows(t.gh)), p = cd / 16;
    const s0 = t.half === 'r' ? 8 : 0, sw = t.half ? 8 : 16, dx0 = Math.round(x + s0 * p), dx1 = Math.round(x + (s0 + sw) * p);
    for (let i = 0; i < 16;) {           // runs of consecutive source rows, one drawImage each
      const r0 = rows[t.gr * 16 + i]; let j = i + 1;
      while (j < 16 && rows[t.gr * 16 + j] === r0 + (j - i)) j++;
      const dy0 = Math.round(y + i * p), dy1 = Math.round(y + j * p);
      ctx.drawImage(im, s0, r0, sw, j - i, dx0, dy0, dx1 - dx0, dy1 - dy0);
      i = j;
    }
  }
  // A statue is the Tiny Dungeon cyclops tile greyed to stone, fitted to its box and facing the way it last stepped.
  // While it moves (st.mv) it shudders. Its eye glows whenever she is alive and solid, the only time it sees her, and is dark
  // while she is dead or flickering, moving or not (Peter, 13 Dec 2026: "always glow when you're visible, always not-glow when
  // you're dead or flashing").
  function drawStatue(st, x, y, w, h, sees) {
    const f = st.face < 0 ? -1 : 1;
    ctx.save();
    ctx.translate(x + w / 2 + (st.mv ? Math.sin(animT * 90) * w * 0.012 : 0), y);
    ctx.scale(f, 1);
    drawImg('statue', -w / 2 - w * 0.05, -h * 0.05, w * 1.1, h * 1.05);
    ctx.restore();
    if (sees) glow(x + w / 2 + f * w * 0.04, y + h * 0.3, w * 0.5, '255,120,40', 0.45);
  }
  // Gates (trapdoors), locked doors and plates are drawn one per piece, however many cells the piece covers: each run of
  // touching cells of the same kind gets one tile stretched over its box (Peter, 11 Dec 2026: a two-cell gate was reading
  // as two doors). Nothing is drawn between a plate or lever and what it opens: working that out is part of the puzzle.
  function pieces(cols, rows, kindAt) {
    const seen = new Uint8Array(cols * rows), out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const k = kindAt(c, r); if (!k || seen[r * cols + c]) continue;
      let c0 = c, c1 = c, r0 = r, r1 = r; const st = [[c, r]]; seen[r * cols + c] = 1;
      while (st.length) {
        const [a, b] = st.shift(); c0 = Math.min(c0, a); c1 = Math.max(c1, a); r0 = Math.min(r0, b); r1 = Math.max(r1, b);
        for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const na = a + da, nb = b + db;
          if (na < 0 || nb < 0 || na >= cols || nb >= rows || seen[nb * cols + na] || kindAt(na, nb) !== k) continue;
          seen[nb * cols + na] = 1; st.push([na, nb]);
        }
      }
      out.push({ k, c: c0, r: r0, w: c1 - c0 + 1, h: r1 - r0 + 1 });
    }
    return out;
  }
  // What a locked door, gate or hatch piece (w x h cells, kind k: 2 door, 3-5 gate/hatch) is drawn with: pack pictures at their
  // natural size, never stretched (Peter, 12 Dec 2026). Each entry is { name, c, r, w, h } in cells from the piece's top-left.
  //  - Door: whole door pictures bottom-aligned, 2 cells tall: a 2-wide pair is the framed double door (door_double, 2 x 2), the rest
  //    one thin door (door, 1 x 2) per column; stone fills any cells above them. A door only one cell tall shows the bottom half.
  //  - Gate (2 or more cells tall): one iron grille (see drawGateTile), one 16 x 16 fence tile per cell, picked by column:
  //    gate_left, gate_mid (repeated), gate_right; a one-wide gate is two half tiles (half 'l' of gate_left, 'r' of gate_right).
  //    gr / gh: the cell's row in the gate and the gate's height, which pick the tile's rows (top, band, bottom).
  //  - Hatch (one cell tall): slats, hatch_left, trapdoor (the middle slats), hatch_right; hatch_one for a single cell.
  function pieceTiles(k, w, h) {
    const out = [];
    if (k === 2) {
      const dh = Math.min(2, h);
      for (let r = 0; r < h - dh; r++) for (let c = 0; c < w; c++) out.push({ name: 'stone', c, r, w: 1, h: 1 });
      for (let c = 0; c < w;) {
        if (w - c >= 2 && dh === 2) { out.push({ name: 'door_double', c, r: h - 2, w: 2, h: 2 }); c += 2; }
        else { out.push(dh === 2 ? { name: 'door', c, r: h - 2, w: 1, h: 2 } : { name: 'door', half: 1, c, r: h - 1, w: 1, h: 1 }); c++; }
      }
      return out;
    }
    for (let c = 0; c < w; c++) for (let r = 0; r < h; r++) {
      if (h === 1) { out.push({ name: w === 1 ? 'hatch_one' : c === 0 ? 'hatch_left' : c === w - 1 ? 'hatch_right' : 'trapdoor', c, r, w: 1, h: 1 }); continue; }
      if (w === 1) { out.push({ name: 'gate_left', half: 'l', c, r, w: 1, h: 1, gr: r, gh: h }, { name: 'gate_right', half: 'r', c, r, w: 1, h: 1, gr: r, gh: h }); continue; }
      out.push({ name: c === 0 ? 'gate_left' : c === w - 1 ? 'gate_right' : 'gate_mid', c, r, w: 1, h: 1, gr: r, gh: h });
    }
    return out;
  }
  G.pieceTiles = pieceTiles;
  function drawHero(s, cd, u) {
    const cx = ox_ + (s.x + K.PW / 2) * u, by = oy_ + (s.y + K.PH) * u, sc = K.PH * u / 15, f = s.face < 0 ? -1 : 1;
    const walking = (s.mode === 'alive' || s.mode === 'blink') && s.ground && s.vx !== 0, ph = Math.floor(s.step / 7) % 2;
    let sx = 1, sy = 1, lift = 0, rot = 0;
    if (!s.ground) { sy = 1.07; sx = 0.94; }          // airborne: stretched
    else if (walking) { lift = ph ? sc * 0.8 : 0; rot = (ph ? 1 : -1) * 0.05 * f; }   // two-beat bob stands in for a walk cycle
    ctx.save();
    ctx.translate(cx, by - lift); ctx.rotate(rot); ctx.scale(f, 1);
    drawSpr('hero', 0, 0, sc, sx, sy);
    if (s.weapon > 0) {         // the sword, held out in front
      const im = ART.sword;
      if (ready(im)) { ctx.save(); ctx.translate(K.PW * u * 0.62, -K.PH * u * 0.42); ctx.rotate(0.55); const z = sc * 0.8; ctx.drawImage(im, -8 * z, -8 * z, 16 * z, 16 * z); ctx.restore(); }
    }
    ctx.restore();
  }
  let ctx = null, cv = null, ox_ = 0, oy_ = 0;
  function drawLevel() {
    const { L, s } = cur.g, cd = V.cell, u = cd / 600, ox = V.ox, oy = V.oy, cols = L.cols, rows = L.rows;
    ox_ = ox; oy_ = oy;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#0d0a12'; ctx.fillRect(ox, oy, cols * cd, rows * cd);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) drawImg('stone', ox + c * cd, oy + r * cd, cd, cd);   // the back wall: the same brick, in the dark
    ctx.fillStyle = 'rgba(14,10,24,.82)'; ctx.fillRect(ox, oy, cols * cd, rows * cd);
    ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, cols * cd, rows * cd); ctx.clip();
    const X = x => ox + x * u, Y = y => oy + y * u, px = cd / 16;
    // lamps and level potions sit behind everything that moves
    L.hearts.forEach((ht, i) => {
      const x = ox + ht.c * cd, y = oy + ht.r * cd, sz = cd * 0.62;
      if (s.hearts[i]) drawImg('potion_empty', x + (cd - sz) / 2, y + (cd - sz) / 2, sz, sz, 0.4);
      else drawImg('potion_full', x + (cd - sz) / 2, y + (cd - sz) / 2 + Math.sin(animT * 3.1 + i) * cd * 0.03, sz, sz);
    });
    // plates: one plate tile per piece (touching plate cells of one channel), sitting on the floor; pressed when any of it is
    const plateAt = {};
    L.plates.forEach((pl, i) => { if (!pl.lever) plateAt[pl.r * cols + pl.c] = i; });
    for (const p of pieces(cols, rows, (c, r) => { const i = plateAt[r * cols + c]; return i === undefined ? 0 : L.plates[i].code; })) {
      let down = false;
      for (let r = p.r; r < p.r + p.h; r++) for (let c = p.c; c < p.c + p.w; c++) if (s.plates[plateAt[r * cols + c]]) down = true;
      const hh = cd * (down ? 0.34 : 0.5);
      drawImg(down ? 'plate_down' : 'plate_up', ox + p.c * cd, oy + (p.r + p.h) * cd - hh, p.w * cd, hh);
    }
    // spikes: the pack's spike-trap tile without its one-pixel sand rim
    const spk = ART.spikes;
    if (ready(spk)) for (const sp of L.spikes) ctx.drawImage(spk, ox + sp.c * cd, oy + sp.r * cd, cd, cd);
    // solids
    // neighbours come from the floor's fixed layout (L.solid0), walls only: doors and gates opening must not re-shade or re-texture the stone around them (Peter, 13 Dec 2026: "Why does opening the door in 6 change the walls?")
    const solidAt = (c, r) => (c < 0 || r < 0 || c >= cols || r >= rows) ? 1 : (L.solid0[r * cols + c] === 1 ? 1 : 0);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const v = s.solid[r * cols + c]; if (!v) continue;
      const x = ox + c * cd, y = oy + r * cd;
      if (v === 1) {
        drawImg(((c * 7 + r * 13) % 11 === 0 && solidAt(c, r - 1) === 1 && r > 0) ? 'stone_slit' : 'stone', x, y, cd, cd);
        // edges: a bright lip on top, a dark line wherever it meets open air
        if (!solidAt(c, r - 1)) { ctx.fillStyle = 'rgba(255,236,200,.30)'; ctx.fillRect(x, y, cd, Math.max(1, px)); }
        ctx.fillStyle = 'rgba(14,10,24,.62)';
        if (!solidAt(c, r - 1)) ctx.fillRect(x, y + Math.max(1, px), cd, Math.max(1, px * 0.6));
        if (!solidAt(c, r + 1)) ctx.fillRect(x, y + cd - Math.max(1, px * 1.5), cd, Math.max(1, px * 1.5));
        if (!solidAt(c - 1, r)) ctx.fillRect(x, y, Math.max(1, px), cd);
        if (!solidAt(c + 1, r)) ctx.fillRect(x + cd - Math.max(1, px), y, Math.max(1, px), cd);
      }
      else if (v === 6) {            // thin wall: a narrow brick column in the middle of the cell
        const lw = Math.max(1, px);
        drawImg('stone', x + cd * 0.4, y, cd * 0.2, cd);
        ctx.fillStyle = 'rgba(14,10,24,.62)'; ctx.fillRect(x + cd * 0.4, y, lw, cd); ctx.fillRect(x + cd * 0.6 - lw, y, lw, cd);
      }
      else if (v === 7) {            // thin floor: a brick ledge along the top of the cell
        drawImg('stone', x, y, cd, cd * 0.2);
        ctx.fillStyle = 'rgba(255,236,200,.30)'; ctx.fillRect(x, y, cd, Math.max(1, px));
        ctx.fillStyle = 'rgba(14,10,24,.62)'; ctx.fillRect(x, y + cd * 0.2 - Math.max(1, px * 0.8), cd, Math.max(1, px * 0.8));
      }
    }
    // locked doors and gates (trapdoors 3-5): one tile per piece, stretched over all its cells
    for (const p of pieces(cols, rows, (c, r) => { const v = s.solid[r * cols + c]; return v >= 2 && v <= 5 ? v : 0; })) {
      const x = ox + p.c * cd, y = oy + p.r * cd, w = p.w * cd, h = p.h * cd;
      if (p.k !== 2) { ctx.fillStyle = '#1a1220'; ctx.fillRect(x, y, w, h); }   // behind a gate's bars or a hatch's slats
      for (const t of pieceTiles(p.k, p.w, p.h)) {
        const sx = x + t.c * cd, sy = y + t.r * cd;
        if (t.name === 'door' && t.half) {      // a door piece one cell tall: the bottom half of the door picture, unstretched
          const im = ART.door; if (ready(im)) ctx.drawImage(im, 0, 16, 16, 16, sx, sy, cd, cd);
        } else if (t.gh) drawGateTile(t, sx, sy, cd);
        else drawImg(t.name, sx, sy, t.w * cd, t.h * cd);
      }
      if (p.k !== 2 && p.h === 1) { ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = Math.max(1, cd * 0.03); ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); }
    }
    L.plates.forEach((pl, i) => { if (pl.lever) drawLever(ox + pl.c * cd, oy + pl.r * cd, cd, s.plates[i], leverMount(L, pl.c, pl.r)); });
    L.lamps.forEach((l, i) => drawLamp(l, i, s, cd, ox + l.c * cd, oy + l.r * cd));   // torches stand in front of the walls, behind everything that moves
    // items
    for (const it of s.items) {
      const icx = X(it.x + it.w / 2), ibot = Y(it.y + it.h);
      if (it.k === 'chest') drawSpr(it.got ? 'chest_open' : 'chest_closed', icx, ibot, it.w * u * 1.04 / 16);
      else if (!it.got) {
        if (it.k === 'key') drawSpr('key', icx, ibot, it.w * u * 1.25 / 16);
        else drawSpr('sword', icx, ibot, it.h * u * 1.1 / 16);
      }
    }
    for (const st of s.stats) drawStatue(st, X(st.x), Y(st.y), K.STAT_W * u, K.STAT_H * u, s.mode === 'alive');
    // monsters: every monster is a slime padding along the floor, fitted to its 0.7 x 0.7 box. One kind, one behaviour (Peter,
    // 13 Dec 2026: 'Don't switch monster types unless the behavior switches'; slimes now walk off ledges, so the spider is gone)
    s.mons.forEach((m, i) => {
      if (!m.alive) return;
      const spider = false, sc = K.MON_W * u * 1.1 / 16, beat = Math.sin(animT * (spider ? 14 : 7) + i * 1.7);
      ctx.save();
      ctx.translate(X(m.x + K.MON_W / 2), Y(m.y + K.MON_H));
      if (m.dir > 0) ctx.scale(-1, 1);
      drawSpr(spider ? 'spider' : 'slime', 0, spider ? -Math.max(0, beat) * sc * 0.7 : 0, sc, spider ? 1 : 1 + 0.05 * beat, spider ? 1 : 1 - 0.07 * beat);
      ctx.restore();
    });
    // the hero: normal when alive or won; while flickering, fully visible in the seen steps and translucent in the gone steps
    if (s.mode === 'alive' || s.mode === 'won') drawHero(s, cd, u);
    else if (s.mode === 'blink') {
      if (B.gone(s)) { ctx.save(); ctx.globalAlpha = 0.3; drawHero(s, cd, u); ctx.restore(); }
      else drawHero(s, cd, u);
    }
    // particles
    for (const p of fx.list) {
      const a = 1 - p.t / p.life;
      if (p.k === 'dot') { ctx.globalAlpha = a * 0.85; ctx.fillStyle = p.col; ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), p.r * u * (0.5 + 0.8 * (1 - a)), 0, 6.3); ctx.fill(); }
      else if (p.k === 'ring') { ctx.globalAlpha = a; ctx.strokeStyle = p.col; ctx.lineWidth = Math.max(1.5, 50 * u * a); ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), p.r * u * (1 - a * a), 0, 6.3); ctx.stroke(); }
      else if (p.k === 'spark') { ctx.globalAlpha = a; ctx.fillStyle = p.col; const x = X(p.x), y = Y(p.y), r = p.r * u; ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.4, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.4, y); ctx.closePath(); ctx.fill(); }
      else if (p.k === 'spr') {
        const im = ART[p.img]; if (!ready(im)) continue;
        ctx.globalAlpha = Math.min(1, a * 2.2); const w = p.r * u * Math.abs(Math.cos(p.ph + p.t * p.spin)) + 2, h = p.r * u;
        ctx.drawImage(im, X(p.x) - w / 2, Y(p.y) - h / 2, w, h);
      }
      ctx.globalAlpha = 1;
    }
    // torchlight: the corners fall away into the dark
    const gr = ctx.createRadialGradient(ox + cols * cd / 2, oy + rows * cd / 2, Math.min(cols, rows) * cd * 0.3, ox + cols * cd / 2, oy + rows * cd / 2, Math.hypot(cols, rows) * cd * 0.5);
    gr.addColorStop(0, 'rgba(8,4,14,0)'); gr.addColorStop(1, 'rgba(8,4,14,.5)');
    ctx.fillStyle = gr; ctx.fillRect(ox, oy, cols * cd, rows * cd);
    ctx.restore();
  }
  function render() {
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    if (screen === 'play' && cur) { drawLevel(); updateHud(); }
  }

  // ---------- HUD ----------
  let hudSig = '';
  const img = (src, cls, alt) => { const e = document.createElement('img'); e.src = 'assets/' + src + '.png'; e.alt = alt || ''; if (cls) e.className = cls; e.draggable = false; return e; };
  function updateHud() {
    const s = cur.g.s, sig = [cur.n, s.lives, s.keys, s.weapon].join();
    if (sig === hudSig) return;
    hudSig = sig;
    $('hudLv').textContent = T.levelN.replace('{n}', cur.n + 1);
    const hh = $('hudHearts'), inv = $('hudInv');
    hh.replaceChildren(); inv.replaceChildren();
    for (let i = 0; i < K.LIVES; i++) hh.appendChild(img(i < s.lives ? 'potion_full' : 'potion_empty'));
    for (let i = 0; i < s.keys; i++) inv.appendChild(img('key'));
    for (let i = 0; i < s.weapon; i++) inv.appendChild(img('sword'));
  }
  // No blink bar and no flicker sound: the flicker is only seen on the hero (Peter, 11 Dec 2026: no noise, no countdown).
  let noteTimer = 0;
  function note(text) {
    const n = $('note'); if (!n) return;
    n.textContent = text; n.style.display = 'block';
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { n.style.display = 'none'; }, 6000);
  }

  // ---------- touch layer DOM ----------
  let btns = null, dragState = null;
  const DEF_ABTN = { land: { L: [0.09, 0.8], R: [0.22, 0.8], U: [0.92, 0.78] }, port: { L: [0.17, 0.9], R: [0.4, 0.9], U: [0.84, 0.9] } };
  const btnSize = () => Math.round(Math.max(64, Math.min(96, Math.min(V.w, V.h) * 0.17)));
  function savedButtons() { return store.json('blink.buttons', null); }
  function placeButtons() {
    if (!btns) return;
    const sz = btnSize(), sv = savedButtons(), def = V.portrait ? DEF_ABTN.port : DEF_ABTN.land;
    for (const k of ['L', 'R', 'U']) {
      const f = (sv && Array.isArray(sv[k])) ? sv[k] : def[k];
      const cx = Math.max(sz / 2, Math.min(V.w - sz / 2, f[0] * V.w)), cy = Math.max(sz / 2, Math.min(V.h - sz / 2, f[1] * V.h));
      const b = btns[k]; b.style.width = sz + 'px'; b.style.height = sz + 'px'; b.style.left = Math.round(cx - sz / 2) + 'px'; b.style.top = Math.round(cy - sz / 2) + 'px';
    }
  }
  function syncTouch() {
    const t = $('touch'); if (!t) return;
    const show = touchSeen && touchMode !== 'off' && ((screen === 'play' && !paused && ui.menu === 'none') || dragMode);
    t.className = (show ? 'on ' : '') + touchMode;
    document.body.classList.toggle('dragging', dragMode);
    document.body.classList.toggle('touch', touchSeen);      // on touch the card buttons show their words, not key caps
    document.body.classList.toggle('carded', ui.menu !== 'none' && !dragMode);
    if (touchMode === 'arrows' && dragMode) t.className = 'on arrows';
  }
  function syncScreen() {
    document.body.classList.toggle('playing', screen === 'play');
    hudSig = ''; syncTouch();
  }
  function buildTouch() {
    const t = $('touch'); if (!t) return;
    const jump = document.createElement('div'); jump.className = 'jump'; jump.textContent = '▲'; jump.setAttribute('aria-hidden', 'true');
    const l = document.createElement('div'); l.className = 'edge l'; l.textContent = '‹';
    const r = document.createElement('div'); r.className = 'edge r'; r.textContent = '›';
    t.appendChild(l); t.appendChild(r); t.appendChild(jump);
    btns = {};
    const glyph = { L: '◀', R: '▶', U: '▲' }, lbl = { L: T.left, R: T.right, U: T.jump };
    for (const k of ['L', 'R', 'U']) {
      const b = document.createElement('div'); b.className = 'abtn'; b.textContent = glyph[k]; b.setAttribute('role', 'button'); b.setAttribute('aria-label', lbl[k]);
      b.addEventListener('pointerdown', e => {
        e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) {}
        if (dragMode) { const r0 = b.getBoundingClientRect(); dragState = { k, id: e.pointerId, dx: e.clientX - (r0.left + r0.width / 2), dy: e.clientY - (r0.top + r0.height / 2) }; return; }
        btnDown(k, e.pointerId);
      });
      b.addEventListener('pointermove', e => {
        if (!dragState || dragState.id !== e.pointerId || dragState.k !== k) return;
        const sz = btnSize(), sv = savedButtons() || {};
        const cx = Math.max(sz / 2, Math.min(V.w - sz / 2, e.clientX - dragState.dx)), cy = Math.max(sz / 2, Math.min(V.h - sz / 2, e.clientY - dragState.dy));
        const all = {}; for (const kk of ['L', 'R', 'U']) all[kk] = sv[kk] || (V.portrait ? DEF_ABTN.port : DEF_ABTN.land)[kk];
        all[k] = [cx / V.w, cy / V.h]; store.set('blink.buttons', JSON.stringify(all)); placeButtons();
      });
      const up = e => { if (dragState && dragState.id === e.pointerId) { dragState = null; return; } btnUp(k, e.pointerId); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
      b.addEventListener('contextmenu', e => e.preventDefault());
      t.appendChild(b); btns[k] = b;
    }
    t.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' || touchMode !== 'sides' || (e.target && e.target.classList && e.target.classList.contains('abtn'))) return;
      e.preventDefault(); try { t.setPointerCapture(e.pointerId); } catch (x) {}
      touchDown(e.pointerId, e.clientX, e.clientY);
    });
    t.addEventListener('pointermove', e => touchMove(e.pointerId, e.clientX, e.clientY));
    const up = e => touchUp(e.pointerId);
    t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up); t.addEventListener('lostpointercapture', up);
    t.addEventListener('contextmenu', e => e.preventDefault());
    t.setAttribute('data-hold', ''); // no-zoom.js cancels touchstart here, so holding left/right never brings up Chrome's long-press loupe
  }
  function setTouchMode(m) { touchMode = m; store.set('blink.touch', m); releaseAll(); if (m !== 'arrows') dragMode = false; layout(); renderMenu(); }
  function setDrag(on) { dragMode = !!on; releaseAll(); layout(); renderMenu(); }

  // ---------- menus ----------
  const h = (tag, cls, kids, attrs) => {
    const e = document.createElement(tag); if (cls) e.className = cls;
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(c => e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  };
  const btn = (text, fn, cls) => { const b = h('button', 'btn' + (cls ? ' ' + cls : ''), text, { type: 'button' }); b.addEventListener('click', () => { audioUnlock(); fn(); }); return b; };
  // Only the coins earned are shown, never how many a floor holds (Peter, 12 Dec 2026: "Don't show max coins possible
  // before the level, that's basically a spoiler"): no empty slots, so a floor not yet won shows none.
  function starRow(got) { const d = h('div', 'stars'); for (let i = 0; i < (got || 0); i++) d.appendChild(img('coin')); return d; }
  function seg(opts, val, fn) {
    const d = h('div', 'seg');
    for (const [v, label] of opts) { const b = h('button', '', label, { type: 'button', 'aria-pressed': String(v === val) }); b.addEventListener('click', () => { audioUnlock(); fn(v); }); d.appendChild(b); }
    return d;
  }
  function settingsBack() { ui.menu = ui.from === 'pause' ? 'pause' : 'intro'; renderMenu(); }
  function openSettings() { ui.from = ui.menu === 'pause' ? 'pause' : 'intro'; ui.menu = 'settings'; ui.resetSel = false; ui.reset = null; renderMenu(); }
  // The end cards (as Higher Ground's finish): after a win the picker starts on the next floor (floor 1 after the last),
  // however many coins the run got: staying put when short of a floor's best would tell the player more coins exist.
  // After a loss it stays on this floor.
  function showCard() {
    const s = cur.g.s, lv = cur.lv, won = s.mode === 'won';
    ui.card = won ? { won: true, stars: Math.min(s.lives, starsFor(lv)) } : { won: false };
    ui.pick = cur.n; ui.resetSel = false; ui.reset = null;
    if (won && !cur.lab) { const nx = cur.n + 1 < realN() ? cur.n + 1 : 0; if (nx < openCount()) ui.pick = nx; }
    ui.menu = won ? 'win' : 'lose'; renderMenu();
  }
  // A click or tap on a card's key button is that key.
  function cardKey(code) { ui.resetSel = false; onKeyDown({ code, repeat: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} }); }
  // A button that does what a key does: the key cap (hidden on touch, where the word says it), then the word.
  function keyBtn(code, word, cls) {
    const caps = (G.BLINK_KEYS && G.BLINK_KEYS.caps) || {};
    const b = h('button', 'btn key' + (cls ? ' ' + cls : ''), [h('kbd', '', caps[code] || code), h('span', '', word)], { type: 'button', 'data-key': code });
    b.addEventListener('click', () => { audioUnlock(); cardKey(code); });
    return b;
  }
  // The floors strip (Higher Ground's level select): one small tile per floor, rows of up to 10, with its number and
  // coins; a locked floor shows the locked door; the picked floor is outlined. A tap on an open floor goes there.
  function floorStrip(here, go) {
    const n = realN(), open = openCount(), p = progress(), d = h('div', 'strip');
    d.style.setProperty('--cols', String(Math.max(1, Math.min(10, n))));
    for (let i = 0; i < n; i++) {
      const lv = LEVELS[i], isOpen = i < open, label = isOpen ? T.levelN.replace('{n}', i + 1) : T.locked;
      const t = h('button', 'tile mini' + (isOpen ? '' : ' locked') + (i === here ? ' here' : ''),
        isOpen ? [h('div', 'n', String(i + 1)), starRow(p[lv.id] || 0)] : [img('door', 'lock', T.locked)], { type: 'button', 'aria-label': label, title: label });
      t.style.setProperty('--depth', String(n > 1 ? i / (n - 1) : 0));    // deeper floors are darker
      if (isOpen) t.addEventListener('click', () => { audioUnlock(); go(i); });
      else { t.setAttribute('aria-disabled', 'true'); t.disabled = true; }
      d.appendChild(t);
    }
    return d;
  }
  // "‹ Floor N ›": the picked floor (gold when it is not this floor), with an arrow each way there is a floor to pick.
  function pickRow(pk) {
    const arrow = (txt, on, code, lbl) => {
      const b = h('button', 'arr' + (on ? '' : ' off'), txt, { type: 'button', 'aria-label': lbl });
      if (on) b.addEventListener('click', () => { audioUnlock(); cardKey(code); }); else b.disabled = true;
      return b;
    };
    return h('div', 'pickrow', [arrow('‹', pk > 0, 'ArrowLeft', T.prevFloor), h('div', 'pk' + (pk === cur.n ? '' : ' other'), T.levelN.replace('{n}', pk + 1)),
      arrow('›', pk + 1 < openCount(), 'ArrowRight', T.nextFloor)]);
  }
  // The reset arrow, top right of the floor card and the menu, shown only when there is progress to lose. Down chooses it;
  // hold Space on it, or hold a finger or the mouse on it: a red ring fills, and when it closes every floor but the first
  // locks again and every coin is gone. Let go early and nothing happens.
  function resetBtn() {
    const b = h('button', 'resetBtn' + (ui.resetSel ? ' sel' : ''), '↺', { type: 'button', id: 'resetBtn', 'aria-label': T.resetHold, title: T.resetHold });
    b.addEventListener('pointerdown', e => { if (e && e.preventDefault) e.preventDefault(); audioUnlock(); ui.resetSel = true; ui.reset = { held: 0, by: 'pointer' }; if (b.classList) b.classList.add('sel'); resetRing(); });
    const up = () => { if (ui.reset && ui.reset.by === 'pointer') { ui.reset = null; resetRing(); } };
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(t, up);
    return b;
  }
  function coinsTotal() {
    const p = progress(); let got = 0;   // the coins won so far, never how many there are
    for (let i = 0; i < realN(); i++) got += Math.min(starsFor(LEVELS[i]), p[LEVELS[i].id] || 0);
    return h('div', 'total', [img('coin'), h('span', '', T.coinsAll.replace('{n}', got))]);
  }
  function renderMenu() {
    const m = $('menu'); if (!m) return;
    let panel = null, peek = false;
    const mk = ui.menu;
    if (dragMode) { m.classList.remove('on'); m.replaceChildren(); const d = $('dragbar'); d.replaceChildren(); d.appendChild(btn(T.moveDone, () => setDrag(false), 'pri')); syncTouch(); return; }
    if (mk === 'intro' && cur) {               // the floor card: Space plays it; Left / Right the floor before / after
      const lv = cur.lv;
      peek = true;
      panel = h('div', 'panel wide pick', [h('h1', 'small', T.title), h('div', 'sub', T.subtitle), pickRow(cur.n), starRow(cur.lab ? 0 : progress()[lv.id] || 0),
        keyBtn('Space', T.play, 'pri'), floorStrip(cur.n, i => { if (i === cur.n) resume(); else showIntro(i); }), btn(T.settings, openSettings, 'small')]);
      if (resetShown()) panel.appendChild(resetBtn());
    } else if (mk === 'pause' && cur) {        // the menu: the picked floor's card; Space resumes (this floor) or goes
      const pk = ui.pick, here = pk === cur.n, plv = LEVELS[pk] || cur.lv;
      const kids = [h('div', 'label', T.paused), pickRow(pk), starRow(plv.__lab ? 0 : progress()[plv.id] || 0),
        keyBtn('Space', here ? T.resume : T.go, 'pri'), keyBtn('KeyR', T.restart), floorStrip(pk, goPick), btn(T.settings, openSettings, 'small')];
      if (touchMode === 'arrows') kids.push(btn(T.moveButtons, () => setDrag(true), 'small'));
      panel = h('div', 'panel wide pick', kids);
      if (resetShown()) panel.appendChild(resetBtn());
    } else if (mk === 'confirm') {             // Restart?: R or Space yes, any arrow no
      panel = h('div', 'panel card', [h('h2', '', T.restartQ), keyBtn('KeyR', T.restart, 'pri'), keyBtn('ArrowLeft', T.back)]);
    } else if (mk === 'settings') {
      const kids = [h('h2', '', T.settings),
        h('div', 'row', [h('span', '', T.sound), seg([[1, T.on], [0, T.off]], Snd.muted ? 0 : 1, v => { setMute(!v); renderMenu(); })]),
        h('div', 'row', [h('span', '', T.touch), seg([['sides', T.touchSides], ['arrows', T.touchArrows], ['off', T.touchOff]], touchMode, setTouchMode)])];
      if (touchMode === 'arrows') {
        kids.push(btn(T.moveButtons, () => setDrag(true)), btn(T.resetButtons, () => { store.del('blink.buttons'); placeButtons(); }));
      }
      kids.push(btn(T.back, settingsBack, 'pri'));
      panel = h('div', 'panel', kids);
    } else if ((mk === 'win' || mk === 'lose') && cur) {   // the end cards: Space Again (this floor) or Go (the picked one)
      const pk = ui.pick, here = pk === cur.n, won = mk === 'win';
      const kids = won ? [h('h2', '', T.won), starRow(ui.card.stars)] : [h('h2', 'lost', T.lost)];
      kids.push(pickRow(pk), keyBtn('Space', here ? T.again : T.go, 'pri'));
      if (won && !here) kids.push(keyBtn('KeyR', T.restart));   // this floor picked: Again alone (R is Again too)
      kids.push(floorStrip(pk, goPick));
      if (won) kids.push(coinsTotal());
      panel = h('div', 'panel wide pick card', kids);
    }
    m.replaceChildren();
    if (panel) { m.appendChild(panel); m.classList.add('on'); m.classList.toggle('solid', false); m.classList.toggle('peek', peek); } else m.classList.remove('on');
    $('dragbar').replaceChildren();
    syncTouch();
    // Settings keeps arrow-key focus between its buttons; the cards take their keys directly (no focus, so Space is never a click too).
    if (panel && mk === 'settings') { const f = panel.querySelector && panel.querySelector('button'); if (f && f.focus) f.focus(); }
    else if (hasDoc && document.activeElement && document.activeElement !== document.body && document.activeElement.blur) document.activeElement.blur();
  }

  // ---------- frame loop ----------
  let last = 0, acc = 0;
  G.loop = function loop(now) {
    if (!last) last = now;
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); acc += dt; last = now;
    if (PT) PT.tick(now, hasDoc && document.hidden, heldMask() > 0);
    resetTick(dt);                 // the reset arrow's ring fills in real time, even with the floor stopped
    while (acc >= STEP_DT) { acc -= STEP_DT; if (screen === 'play' && !paused && !ui.freeze) G.update(STEP_DT); }
    render();
    G.requestAnimationFrame(G.loop);
  };

  // ---------- hash options and boot ----------
  function parseHash() {
    const o = {}, hs = ((G.location && G.location.hash) || '').replace(/^#/, '');
    for (const part of hs.split('&')) { if (!part) continue; const i = part.indexOf('='); o[i < 0 ? part : part.slice(0, i)] = i < 0 ? true : decodeURIComponent(part.slice(i + 1)); }
    return o;
  }
  function fetchJson(url) { if (typeof fetch !== 'function') return Promise.reject(new Error('no fetch')); return fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function applyShot(o) {
    // dev hooks for screenshots (keys.js "urls" lists them): #level=1&keys=1dL.1dU.3uU&to=60&freeze,
    // #shot=select|pause|confirm|won|lost|reset|settings, &lives=<n> for won, #prog=<coins,coins,...>
    if (o.keys) {
      const list = String(o.keys).split('.').map(x => { const m = /^(\d+)([du])([LRU])$/.exec(x); return m ? [+m[1], m[2], m[3]] : null; }).filter(Boolean), to = +(o.to || 1e9);
      let i = 0;
      list.sort((a, b) => a[0] - b[0]);
      const s = cur.g.s;
      while (s.step < to && s.mode !== 'won' && s.mode !== 'lost') {
        while (i < list.length && list[i][0] <= s.step + 1) { const e = list[i++]; if (e[1] === 'd') press(e[2], 'shot'); else release(e[2], 'shot'); }
        update(STEP_DT);
      }
    }
    for (let i = 0; i < (+o.after || 0); i++) update(STEP_DT);
    if (o.freeze) ui.freeze = true;
    if (!cur) return;
    const shot = o.shot;
    if (shot === 'select' || shot === 'title' || shot === 'reset') {
      if (ui.menu !== 'intro') showIntro(cur.n, cur.seed);
      if (shot === 'reset' && resetShown()) { ui.resetSel = true; renderMenu(); }
    } else if (shot === 'pause' || shot === 'confirm') {
      if (ui.menu !== 'none') resume();
      if (shot === 'confirm') askRestart(); else pause();
    } else if (shot === 'won' || shot === 'lost') {          // pretend the floor ended (progress is not touched)
      const s = cur.g.s;
      if (ui.menu !== 'none') resume();
      s.mode = shot; if (shot === 'won' && o.lives) s.lives = +o.lives;
      fx.cardT = 0; showCard();
    } else if (shot === 'settings') { ui.from = ui.menu === 'pause' ? 'pause' : 'intro'; paused = true; ui.menu = 'settings'; renderMenu(); }
  }
  function boot() {
    const o = PT ? {} : parseHash();   // playtest: none of the dev hooks in the address (locked floors, progress, labs, runs)
    if (o.shot === 'unlock') for (const lv of LEVELS) if (!lv.__lab) saveStars(lv, Math.min(2, starsFor(lv)));
    if (o.prog !== undefined) {   // dev hook: #prog=3,2,1 = floors 1-3 won with those coins (0 = not won); the rest cleared
      const p = {}, list = String(o.prog === true ? '' : o.prog).split(',');
      list.forEach((c, i) => { if (LEVELS[i] && !LEVELS[i].__lab && +c > 0) p[LEVELS[i].id] = Math.min(+c, starsFor(LEVELS[i])); });
      store.set('blink.progress', JSON.stringify(p));
    }
    if (o.touch) touchSeen = true;
    if (o.grid) {          // dev hook: #grid=row~row~row (screenshots of sprites no shipped level uses yet)
      LEVELS.push({ id: 'dev', title: 'dev', best: 3, __lab: 'dev', grid: String(o.grid).split('~') });
      startLevel(LEVELS.length - 1); applyShot(o);
    } else if (o.lab) {
      fetchJson('api/rooms/' + encodeURIComponent(o.lab)).then(room => {
        room = room && room.room && room.room.grid ? room.room : room;
        const errs = B.validateLevel(room);
        if (errs.length) { note(T.badLevel); return; }
        room.__lab = String(o.lab); LEVELS.push(room); startLevel(LEVELS.length - 1); applyShot(o);
      }).catch(() => note(T.badLevel));
    } else if (o.run) {
      fetchJson('api/runs/' + encodeURIComponent(o.run)).then(run => runStart(run)).catch(() => note(T.badLevel));
    } else {
      // As Higher Ground: the page opens on a floor's card, the furthest open floor, or #level=N (any floor, even a
      // locked one). #level=N&play (or keys / after / freeze) starts it at once, with no card.
      const n = o.level && LEVELS[(+o.level) - 1] && !LEVELS[(+o.level) - 1].__lab ? (+o.level) - 1 : openCount() - 1;
      const seed = o.seed ? +o.seed : undefined;
      if (o.play || o.keys || o.after || o.freeze) startLevel(n, seed); else showIntro(n, seed);
      applyShot(o);
    }
  }
  function initDom() {
    if (!hasDoc) return;
    cv = $('cv'); ctx = cv && cv.getContext ? cv.getContext('2d') : null;
    buildTouch();
    const pb = $('pauseBtn'); if (pb) pb.addEventListener('click', () => { audioUnlock(); pause(); });
    const rb = $('restartBtn'); if (rb) rb.addEventListener('click', () => { audioUnlock(); askRestart(); });
    document.addEventListener('keydown', onKeyDown); document.addEventListener('keyup', onKeyUp);
    // iOS unlocks audio on touchend/click, not touchstart: also try on those, anywhere on the page.
    for (const t of ['touchend', 'click']) document.addEventListener(t, audioUnlock, true);
    G.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { onBlur(); audioSleep(); } else audioWake(); });
    G.addEventListener('pageshow', audioWake); G.addEventListener('focus', audioWake);
    G.addEventListener('pagehide', () => { endAttempt('quit', 'closed', undefined, true); });
    G.addEventListener('resize', layout); G.addEventListener('orientationchange', layout);
    document.addEventListener('pointerdown', e => { if (e.pointerType && e.pointerType !== 'mouse') { if (!touchSeen) { touchSeen = true; layout(); } } audioUnlock(); }, true);
    document.addEventListener('contextmenu', e => { if (screen === 'play') e.preventDefault(); });
    if (G.BlinkPT && G.BlinkPT.start()) { PT = G.BlinkPT; G.BUILD = String(PT.cfg.build); COMMIT = G.BLINK_COMMIT || null; }
    layout(); renderMenu(); boot();
    if (!PT) fetchJson('api/build').then(b => { if (b && b.build) G.BUILD = String(b.build); if (b && b.commit) COMMIT = String(b.commit); }).catch(() => {});
    if (G.requestAnimationFrame) G.requestAnimationFrame(G.loop);
  }

  G.BlinkGame = {
    onKeyDown, onKeyUp, press, release, heldMask, releaseAll, touchDown, touchMove, touchUp, btnDown, btnUp, setTouchMode,
    pause, resume, restart: restartLevel, askRestart, goPick, pickKey, showIntro, showCard, resetTick, resetProgress, openCount, realN, endAttempt, layout, T, V,
    get ui() { return ui; },
    get cur() { return cur; }, get screen() { return screen; }, get rec() { return rec; }, get play() { return play; }, get paused() { return paused; },
    get touchMode() { return touchMode; }, markTouch() { touchSeen = true; },
  };
  initDom();
})();
