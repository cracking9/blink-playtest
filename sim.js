// Blink: the simulation. Pure, deterministic, fixed step (1/60 s), whole-number maths only.
// No drawing, no DOM, no Math.random. Runs the same in the browser (window.Blink) and in node (require).
// Units: 600 units = 1 cell. x grows right, y grows DOWN (row 0 is the top row of the grid). Boxes are top-left + size.
(function (root, factory) {
  const B = factory();
  if (typeof module === 'object' && module.exports) module.exports = B; else root.Blink = B;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const K = {
    CELL: 600, STEP_DT: 1 / 60,
    PW: 360, PH: 540,            // player box: 0.6 x 0.9 cells
    WALK: 40,                    // 4 cells/s
    GRAV: 6, JUMP: 110, FALL_MAX: 140,   // jump about 1.7 cells high
    COYOTE: 6, JUMP_BUF: 6,
    DIE_STEPS: 30,               // a short pause after a death, before you are back on the lamp, flickering
    // The flicker after a respawn (Peter, 11 Dec 2026, chosen in the tuning room, since cut): 3 s long, 0.25 s SEEN then 0.25 s GONE,
    // so 6 blinks. Only GONE steps pass through walls; SEEN steps are solid. Gravity works as normal all the way through.
    BLINK_STEPS: 180, FLICK_ON: 15, FLICK_OFF: 15,
    THIN: 120,                   // a thin wall '|' and a thin floor '-' are 120 units (a fifth of a cell) thick
    LIVES: 3,
    MON_W: 420, MON_H: 420, MON_SPEED: 20,
    STAT_W: 480, STAT_H: 540, STAT_SPEED: 50,   // a statue: 0.8 x 0.9 cells; it slides 5 cells a second, a little faster than she walks
    LEVER: 360,                  // a lever's handle: a square this big in the middle of its cell
    CP_EVERY: 300,
  };
  const BIT = { L: 1, R: 2, U: 4 };
  // solid codes in state.solid: 0 air, 1 stone, 2 locked door, 3/4/5 shut trapdoor T/U/V, 6 thin wall, 7 thin floor
  const TRAPS = 'TUV', PLATES = 'tuv', LEVERS = 'xyz', THIN_WALL = 6, THIN_FLOOR = 7;
  const LEGEND = {
    '.': 'air', ' ': 'air', '#': 'stone', '^': 'spikes',
    '|': 'thin wall (a fifth of a cell thick, upright in the middle of its cell)', '-': 'thin floor (a fifth of a cell thick, along the top of its cell)', 'S': 'start lamp (the player begins here)', 'L': 'lamp',
    'C': 'treasure chest', 'K': 'key', 'D': 'locked door', 'H': 'heart', 'W': 'weapon (sword)',
    'M': 'monster, patrols, starts right', 'm': 'monster, patrols, starts left',
    'G': 'monster, walks off ledges, starts right', 'g': 'monster, walks off ledges, starts left',
    'T': 'trapdoor (opened by plate t)', 'U': 'trapdoor (plate u)', 'V': 'trapdoor (plate v)',
    't': 'plate for trapdoors T', 'u': 'plate for trapdoors U', 'v': 'plate for trapdoors V',
    'x': 'lever for trapdoors T (on the wall; the hero pulls it by touch, for good)', 'y': 'lever for trapdoors U', 'z': 'lever for trapdoors V',
    'A': 'statue (stone; slides toward the hero while she is alive and solid; ignores her and stands still for the whole of her flicker; kills her by touch while she is alive and solid; slides only while standing on something, falls straight down; presses plates)',
  };

  // The flicker's timing in steps, kept on the game as s.f (solve.js reads it).
  const FLICKER = Object.freeze({ steps: K.BLINK_STEPS, on: K.FLICK_ON, off: K.FLICK_OFF });
  // how many gone windows a flicker has (it starts seen), and how long the last one is: the flicker's end cuts it short
  function goneWindows(f) {
    const p = f.on + f.off, n = f.steps > f.on ? Math.ceil((f.steps - f.on) / p) : 0;
    return { n, last: n ? Math.min(f.off, f.steps - f.on - (n - 1) * p) : 0 };
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ---------- level ----------
  function validateLevel(lv) {
    const errs = [];
    if (!lv || !Array.isArray(lv.grid) || !lv.grid.length) return ['grid: missing'];
    const cols = lv.grid[0].length;
    let starts = 0, chests = 0;
    lv.grid.forEach((row, r) => {
      if (typeof row !== 'string') { errs.push('grid row ' + r + ': not a string'); return; }
      if (row.length !== cols) errs.push('grid row ' + r + ': length ' + row.length + ', want ' + cols);
      for (const ch of row) {
        if (!(ch in LEGEND)) errs.push('grid row ' + r + ': unknown character "' + ch + '"');
        if (ch === 'S') starts++;
        if (ch === 'C') chests++;
      }
    });
    if (starts !== 1) errs.push('need exactly one S (start lamp), found ' + starts);
    if (chests < 1) errs.push('need at least one C (chest)');
    if (cols < 4 || cols > 40 || lv.grid.length < 4 || lv.grid.length > 24) errs.push('grid size out of range (4-40 wide, 4-24 tall)');
    return errs;
  }

  function parseLevel(lv) {
    const errs = validateLevel(lv);
    if (errs.length) throw new Error('bad level' + (lv && lv.id ? ' ' + lv.id : '') + ': ' + errs.join('; '));
    const rows = lv.grid.length, cols = lv.grid[0].length, C = K.CELL;
    const L = { src: lv, cols, rows, W: cols * C, H: rows * C, solid0: new Array(cols * rows).fill(0),
      spikes: [], lamps: [], hearts: [], plates: [], items0: [], mons0: [], stats0: [], start: 0 };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const ch = lv.grid[r][c], i = r * cols + c;
      if (ch === '#') L.solid0[i] = 1;
      else if (ch === 'D') L.solid0[i] = 2;
      else if (ch === '|') L.solid0[i] = THIN_WALL;
      else if (ch === '-') L.solid0[i] = THIN_FLOOR;
      else if (TRAPS.includes(ch)) L.solid0[i] = 3 + TRAPS.indexOf(ch);
      else if (ch === '^') L.spikes.push({ c, r });
      else if (ch === 'L' || ch === 'S') { if (ch === 'S') L.start = L.lamps.length; L.lamps.push({ c, r }); }
      else if (ch === 'H') L.hearts.push({ c, r });
      else if (PLATES.includes(ch)) L.plates.push({ c, r, code: 3 + PLATES.indexOf(ch) });
      else if (LEVERS.includes(ch)) L.plates.push({ c, r, code: 3 + LEVERS.indexOf(ch), lever: 1 });   // a lever is a plate on the wall that only the hero works
      else if (ch === 'A') L.stats0.push({ x: c * C + (C - K.STAT_W) / 2, y: (r + 1) * C - K.STAT_H });
      else if (ch === 'K') L.items0.push({ k: 'key', x: c * C + 120, y: r * C + 180, w: 360, h: 420 });   // tall, so it is touched before the spikes it may lie in
      else if (ch === 'W') L.items0.push({ k: 'weapon', x: c * C + 150, y: r * C + 240, w: 300, h: 360 });
      else if (ch === 'C') L.items0.push({ k: 'chest', x: c * C + 30, y: r * C + 120, w: 540, h: 480 });
      else if ('MmGg'.includes(ch)) L.mons0.push({ kind: (ch === 'M' || ch === 'm') ? 'patrol' : 'walker',
        x: c * C + (C - K.MON_W) / 2, y: (r + 1) * C - K.MON_H, dir: (ch === 'M' || ch === 'G') ? 1 : -1 });
    }
    L.spikeAt = new Array(cols * rows).fill(0);
    for (const sp of L.spikes) L.spikeAt[sp.r * cols + sp.c] = 1;
    return L;
  }

  function lampPos(L, i) { const l = L.lamps[i]; return { x: l.c * K.CELL + (K.CELL - K.PW) / 2, y: (l.r + 1) * K.CELL - K.PH }; }

  function newGame(level, seed, opts) {
    const L = level && level.solid0 ? level : parseLevel(level);
    const p = lampPos(L, L.start);
    const s = {
      step: 0, mode: 'alive', t: 0, seed: seed >>> 0,
      x: p.x, y: p.y, vx: 0, vy: 0, ground: true, face: 1, coyote: 0, jbuf: 0, prevIn: 0,
      lives: K.LIVES, keys: 0, weapon: 0, lamp: L.start, deaths: 0, why: '', dx: 0, dy: 0,
      solid: L.solid0.slice(),
      hearts: L.hearts.map(() => 0), plates: L.plates.map(() => 0),
      items: L.items0.map(o => ({ k: o.k, x: o.x, y: o.y, w: o.w, h: o.h, vy: 0, got: 0 })),
      mons: L.mons0.map(o => ({ kind: o.kind, x: o.x, y: o.y, dir: o.dir, vy: 0, alive: 1, ground: 0 })),
      stats: L.stats0.map(o => ({ x: o.x, y: o.y, vy: 0, mv: 0, face: -1 })),
      f: FLICKER,
      glitch: null, ev: [],
    };
    return { L, s };
  }

  function clone(g) {
    const s = g.s, n = Object.assign({}, s);
    n.solid = s.solid.slice(); n.hearts = s.hearts.slice(); n.plates = s.plates.slice();
    n.items = s.items.map(o => Object.assign({}, o)); n.mons = s.mons.map(o => Object.assign({}, o));
    n.stats = s.stats.map(o => Object.assign({}, o));
    n.ev = [];
    return { L: g.L, s: n };
  }

  // ---------- geometry ----------
  // Every solid cell is one rectangle: stone, doors and trapdoors fill the cell; a thin wall is a slab THIN wide standing
  // in the middle of its cell; a thin floor is a slab THIN thick lying along the top of its cell. Outside the room is stone.
  function solidAt(g, c, r) { const L = g.L; return c < 0 || r < 0 || c >= L.cols || r >= L.rows ? 1 : g.s.solid[r * L.cols + c]; }
  const RX = [0, 0, 0, 0, 0, 0, (600 - 120) / 2, 0], RW = [0, 600, 600, 600, 600, 600, 120, 600], RH = [0, 600, 600, 600, 600, 600, 600, 120];
  // what = 0: true if the box touches any solid (else false); 1: least left edge; 2: greatest right edge; 3: least top edge; 4: greatest bottom edge (null if none)
  function scan(g, x, y, w, h, what) {
    const C = K.CELL, c0 = Math.floor(x / C), c1 = Math.floor((x + w - 1) / C), r0 = Math.floor(y / C), r1 = Math.floor((y + h - 1) / C);
    let best = null;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const v = solidAt(g, c, r); if (!v) continue;
      const rx = c * C + RX[v], ry = r * C, rw = RW[v], rh = RH[v];
      if (!(x < rx + rw && rx < x + w && y < ry + rh && ry < y + h)) continue;
      if (!what) return true;
      const e = what === 1 ? rx : what === 2 ? rx + rw : what === 3 ? ry : ry + rh;
      if (best === null || (what === 1 || what === 3 ? e < best : e > best)) best = e;
    }
    return what ? best : false;
  }
  function boxHitsSolid(g, x, y, w, h) { return scan(g, x, y, w, h, 0); }
  // move a box by dx then dy against solids; |dx|,|dy| < CELL. o has x,y; returns bit flags 1 hit side, 2 landed, 4 hit head
  function moveBox(g, o, w, h, dx, dy) {
    let hit = 0;
    if (dx) {
      let nx = o.x + dx;
      if (scan(g, nx, o.y, w, h, 0)) { nx = dx > 0 ? scan(g, nx, o.y, w, h, 1) - w : scan(g, nx, o.y, w, h, 2); hit |= 1; }
      o.x = nx;
    }
    if (dy) {
      let ny = o.y + dy;
      if (scan(g, o.x, ny, w, h, 0)) {
        if (dy > 0) { ny = scan(g, o.x, ny, w, h, 3) - h; hit |= 2; } else { ny = scan(g, o.x, ny, w, h, 4); hit |= 4; }
      }
      o.y = ny;
    }
    return hit;
  }
  function overlap(ax, ay, aw, ah, bx, by, bw, bh) { return ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah; }
  function spikeHit(g, x, y, w, h) {   // the deadly part of a spike cell: the middle 0.8, lower 0.6
    const L = g.L, C = K.CELL, c0 = Math.max(0, Math.floor(x / C)), c1 = Math.min(L.cols - 1, Math.floor((x + w - 1) / C)),
      r0 = Math.max(0, Math.floor(y / C)), r1 = Math.min(L.rows - 1, Math.floor((y + h - 1) / C));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++)
      if (L.spikeAt[r * L.cols + c] && overlap(x, y, w, h, c * C + 60, r * C + 240, 480, 360)) return true;
    return false;
  }
  // share of the player's body inside solids, 0..1, at (x, y)
  function wallShare(g, x, y) {
    const C = K.CELL, w = K.PW, h = K.PH, c0 = Math.floor(x / C), c1 = Math.floor((x + w - 1) / C), r0 = Math.floor(y / C), r1 = Math.floor((y + h - 1) / C);
    let a = 0;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const v = solidAt(g, c, r); if (!v) continue;
      const rx = c * C + RX[v], ry = r * C;
      const ox = Math.min(x + w, rx + RW[v]) - Math.max(x, rx), oy = Math.min(y + h, ry + RH[v]) - Math.max(y, ry);
      if (ox > 0 && oy > 0) a += ox * oy;
    }
    return a / (w * h);
  }
  // Reappearing inside a wall (Peter, 11 Dec 2026): pushed out sideways to whichever side of the stone is nearer, left or
  // right, however deep you are (you only ever enter stone sideways). The shorter slide wins; a tie goes back the way you
  // were facing. Null only when that side has no room left before the room's edge.
  function slideOut(g, x, y, ax, sg) {
    const L = g.L, w = K.PW, h = K.PH;
    let nx = x, ny = y;
    for (let k = 0; k < 2 * (L.cols + L.rows) + 4; k++) {
      if (!scan(g, nx, ny, w, h, 0)) return { x: nx, y: ny };
      if (ax === 0) nx = sg < 0 ? scan(g, nx, ny, w, h, 1) - w : scan(g, nx, ny, w, h, 2);
      else ny = sg < 0 ? scan(g, nx, ny, w, h, 3) - h : scan(g, nx, ny, w, h, 4);
      if (nx < 0 || ny < 0 || nx + w > L.W || ny + h > L.H) return null;
    }
    return null;
  }
  function nearestGap(g, x, y, face) {
    const f = face < 0 ? -1 : 1, order = [[0, -f], [0, f]];
    let best = null, bd = 0;
    for (const [ax, sg] of order) {
      const p = slideOut(g, x, y, ax, sg); if (!p) continue;
      const d = Math.abs(p.x - x) + Math.abs(p.y - y);
      if (!best || d < bd) { best = p; bd = d; }
    }
    if (best) return best;
    // walled in on both sides to the room's edge: the nearest clear spot anywhere, on the cell grid
    const C = K.CELL, L = g.L;
    for (let r = 0; r < L.rows; r++) for (let c = 0; c < L.cols; c++) {
      const px = c * C + (C - K.PW) / 2, py = (r + 1) * C - K.PH;
      if (scan(g, px, py, K.PW, K.PH, 0)) continue;
      const d = Math.abs(px - x) + Math.abs(py - y);
      if (!best || d < bd) { best = { x: px, y: py }; bd = d; }
    }
    return best;
  }

  // ---------- step ----------
  function ev(g, t, x, y, extra) { const e = { t, x, y }; if (extra !== undefined) e.n = extra; g.s.ev.push(e); }

  function die(g, why) {
    const s = g.s;
    s.lives--;
    s.deaths++; s.why = why; s.dx = s.x; s.dy = s.y;
    ev(g, 'die', s.x, s.y, why);
    if (s.lives <= 0) { s.mode = 'lost'; ev(g, 'lose', s.x, s.y); return; }
    s.mode = 'dying'; s.t = K.DIE_STEPS;
  }

  function openDoor(g, c, r) {   // one key opens the whole connected door
    const s = g.s, L = g.L, todo = [[c, r]];
    while (todo.length) {
      const [cc, rr] = todo.pop();
      if (cc < 0 || rr < 0 || cc >= L.cols || rr >= L.rows || s.solid[rr * L.cols + cc] !== 2) continue;
      s.solid[rr * L.cols + cc] = 0;
      todo.push([cc + 1, rr], [cc - 1, rr], [cc, rr + 1], [cc, rr - 1]);
    }
    ev(g, 'door', c * K.CELL, r * K.CELL);
  }

  function pressPlate(g, i) {
    const s = g.s, L = g.L, pl = L.plates[i];
    if (s.plates[i]) return;
    s.plates[i] = 1;
    for (let k = 0; k < s.solid.length; k++) if (s.solid[k] === pl.code) s.solid[k] = 0;
    ev(g, pl.lever ? 'lever' : 'trap', pl.c * K.CELL, pl.r * K.CELL, pl.code);
  }
  // Plates are pressed by anything that stands on them. A lever (a handle in the middle of its cell) is pulled only by the
  // hero's touch, solid or flickering, seen or gone. Both latch: their trapdoors open for good.
  function platesUnder(g, x, y, w, h, hero) {
    const L = g.L, C = K.CELL, lv = (C - K.LEVER) / 2;
    for (let i = 0; i < L.plates.length; i++) {
      const pl = L.plates[i];
      if (g.s.plates[i]) continue;
      if (pl.lever ? hero && overlap(x, y, w, h, pl.c * C + lv, pl.r * C + lv, K.LEVER, K.LEVER) : overlap(x, y, w, h, pl.c * C + 60, (pl.r + 1) * C - 120, 480, 120)) pressPlate(g, i);
    }
  }

  function stepWorld(g) {
    const s = g.s, L = g.L;
    for (const it of s.items) {
      if (it.got) continue;
      it.vy = Math.min(K.FALL_MAX, it.vy + K.GRAV);
      if (moveBox(g, it, it.w, it.h, 0, it.vy) & 2) it.vy = 0;
    }
    for (const m of s.mons) {
      if (!m.alive) continue;
      const w = K.MON_W, h = K.MON_H, C = K.CELL;
      if (m.ground) {
        // look ahead: a wall or the room edge turns it round; at a ledge it walks off and falls. Every monster does this, M/m
        // and G/g alike (Peter, 13 Dec 2026: 'make the slime walk off a ledge too, it doesn't relate to the first time it appears')
        const ax = m.dir > 0 ? m.x + w + K.MON_SPEED - 1 : m.x - K.MON_SPEED;
        const wall = boxHitsSolid(g, m.x + m.dir * K.MON_SPEED, m.y, w, h);
        const floor = solidAt(g, Math.floor(ax / C), Math.floor((m.y + h) / C));
        if (wall) m.dir = -m.dir;
        else m.x += m.dir * K.MON_SPEED;
      }
      m.vy = Math.min(K.FALL_MAX, m.vy + K.GRAV);
      const hit = moveBox(g, m, w, h, 0, m.vy);
      m.ground = hit & 2 ? 1 : 0;
      if (hit & 2) m.vy = 0;
      if (spikeHit(g, m.x, m.y, w, h)) { m.alive = 0; ev(g, 'mondie', m.x, m.y, 'spikes'); continue; }
      platesUnder(g, m.x, m.y, w, h);
    }
    // Statues: stone, never in the hero's way (it blocks nothing), but its touch kills her while she is alive and solid (Peter,
    // 13 Dec 2026: "The Cyclops should kill you if he touches you"; the check is in stepPlayer, death cause 'statue'). One follows the hero only while she is alive and solid (Peter, 11 Dec
    // 2026: "following you while alive"; 12 Dec 2026: enemies "completely ignore you while you're invincible"). It slides
    // toward her, K.STAT_SPEED a step, until it is level with her (centre over centre) or a wall stops it. It stands still
    // in the pause after a death, for the whole of her flicker (seen steps and gone steps alike: while she flickers the
    // world does not see her), and once she has won. It slides only when it stands on something at the start of the step;
    // falling, it drops straight down (Peter, 13 Dec 2026: "He shouldn't be able to move left/right while falling"). It presses plates. 'grind' is sent on
    // the first step of each move; st.mv says whether it moved this step (the page lights its eyes).
    // (Slimes and spiders never look at her at all: they patrol, and pass through her while she flickers.)
    const follow = s.mode === 'alive';
    for (const st of s.stats) {
      const w = K.STAT_W, h = K.STAT_H, x0 = st.x;
      if (follow && boxHitsSolid(g, st.x, st.y + 1, w, h)) {   // standing on something: no steering in the air
        const d = (s.x + K.PW / 2) - (st.x + w / 2);
        if (d) { st.face = d > 0 ? 1 : -1; moveBox(g, st, w, h, Math.max(-K.STAT_SPEED, Math.min(K.STAT_SPEED, d)), 0); }
      }
      const mv = st.x !== x0 ? 1 : 0;
      if (mv && !st.mv) ev(g, 'grind', st.x, st.y);
      st.mv = mv;
      st.vy = Math.min(K.FALL_MAX, st.vy + K.GRAV);
      if (moveBox(g, st, w, h, 0, st.vy) & 2) st.vy = 0;
      platesUnder(g, st.x, st.y, w, h);
    }
  }

  function placeOnLamp(g) {   // back on the lamp and flickering at once: no waiting for a key
    const s = g.s, p = lampPos(g.L, s.lamp);
    s.x = p.x; s.y = p.y; s.vx = 0; s.vy = 0; s.ground = false; s.coyote = 0; s.jbuf = 0;
    s.mode = 'blink'; s.t = s.f.steps;
    ev(g, 'respawn', s.x, s.y);
  }

  // The flicker: s.t counts down from s.f.steps. Each beat is s.f.on steps seen (solid), then s.f.off steps gone
  // (not drawn, and walls do not touch you). gone(s) says whether the NEXT step to run is a gone one.
  function gone(s) { return s.mode === 'blink' && s.t > 0 && (s.f.steps - s.t) % (s.f.on + s.f.off) >= s.f.on; }

  // While gone you pass stone only sideways (Peter, 11 Dec 2026: "Jumping up/down through floors while blinking is very
  // unintuitive, cut that"). So a vertical move collides with every solid you are not already inside: floors catch you and
  // ceilings bump you, thin or thick. Moving the box at (x, y) by dy: the new top of the box when it is stopped, or null.
  function vStop(g, x, y, dy) {
    const C = K.CELL, w = K.PW, h = K.PH, ny = y + dy, c0 = Math.floor(x / C), c1 = Math.floor((x + w - 1) / C),
      r0 = Math.floor(ny / C), r1 = Math.floor((ny + h - 1) / C);
    let best = null;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const v = solidAt(g, c, r); if (!v) continue;
      const rx = c * C + RX[v], ry = r * C, rw = RW[v], rh = RH[v];
      if (!overlap(x, ny, w, h, rx, ry, rw, rh) || overlap(x, y, w, h, rx, ry, rw, rh)) continue;
      const e = dy > 0 ? ry - h : ry + rh;
      if (best === null || (dy > 0 ? e < best : e > best)) best = e;
    }
    return best;
  }

  // A gone window is over and you are seen again, so solid. Clear of walls: nothing happens. Inside one: you pop straight out
  // sideways to the nearer side, however deep (so a wall is passed if you got more than halfway through it). Never back to the lamp.
  function reappear(g) {
    const s = g.s;
    if (!boxHitsSolid(g, s.x, s.y, K.PW, K.PH)) return;
    const p = nearestGap(g, s.x, s.y, s.face);
    if (!p) return;   // a room with no clear spot at all: cannot happen in a valid level
    ev(g, 'push', p.x, p.y, p.x < s.x ? 'L' : p.x > s.x ? 'R' : p.y < s.y ? 'U' : 'D');
    if (p.y !== s.y) s.vy = 0;
    s.x = p.x; s.y = p.y; s.ground = false;
  }

  // One step of the player. Solid (alive, or a seen step of the flicker): walls, floors and gravity as usual.
  // A gone step: you walk into and through stone sideways; up and down, floors and ceilings stop you as usual (vStop), and
  // gravity works as normal. Nothing can hurt you for the whole flicker, seen or gone.
  function stepPlayer(g, inp, pressed) {
    const s = g.s, L = g.L, C = K.CELL, w = K.PW, h = K.PH, ghost = gone(s);
    const dir = (inp & BIT.R ? 1 : 0) - (inp & BIT.L ? 1 : 0);
    if (dir) s.face = dir;
    if (pressed & BIT.U) s.jbuf = K.JUMP_BUF;
    s.vx = dir * K.WALK;
    if (s.jbuf > 0 && (s.ground || s.coyote > 0)) { s.vy = -K.JUMP; s.ground = false; s.coyote = 0; s.jbuf = 0; ev(g, 'jump', s.x, s.y); }
    if (s.jbuf > 0) s.jbuf--;
    if (s.coyote > 0) s.coyote--;
    const was = s.ground;
    if (ghost) {
      s.x = Math.max(0, Math.min(L.W - w, s.x + s.vx));
      s.vy = Math.min(K.FALL_MAX, s.vy + K.GRAV);
      const stop = s.vy ? vStop(g, s.x, s.y, s.vy) : null;
      if (stop !== null) {
        s.y = stop;
        if (s.vy > 0) { if (!was && s.vy > 60) ev(g, 'land', s.x, s.y); s.vy = 0; s.ground = true; }
        else { s.vy = 0; if (was) s.coyote = K.COYOTE; s.ground = false; }
      } else {
        s.y = Math.max(0, Math.min(L.H - h, s.y + s.vy));
        if (s.vy === 0 && vStop(g, s.x, s.y, 1) !== null) s.ground = true;   // gravity off: resting on a floor
        else { if (was && s.vy > 0) s.coyote = K.COYOTE; s.ground = false; }
      }
    } else {
      s.vy = Math.min(K.FALL_MAX, s.vy + K.GRAV);
      const hit = moveBox(g, s, w, h, s.vx, s.vy);
      if (hit & 2) { if (!was && s.vy > 60) ev(g, 'land', s.x, s.y); s.vy = 0; s.ground = true; }
      else { if (was && s.vy > 0) s.coyote = K.COYOTE; s.ground = false; if (hit & 4) s.vy = 0; }
    }

    // a key opens a door you are touching
    if (s.keys > 0) {
      const c0 = Math.floor((s.x - 2) / C), c1 = Math.floor((s.x + w + 1) / C), r0 = Math.floor((s.y - 2) / C), r1 = Math.floor((s.y + h + 1) / C);
      outer: for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++)
        if (c >= 0 && r >= 0 && c < L.cols && r < L.rows && s.solid[r * L.cols + c] === 2) { s.keys--; openDoor(g, c, r); break outer; }
    }
    // touch: lamps (only while not flickering: Peter's brief, rule 4), things to pick up, hearts, the chest
    if (s.mode === 'alive') for (let i = 0; i < L.lamps.length; i++) {
      const l = L.lamps[i];
      if (i !== s.lamp && overlap(s.x, s.y, w, h, l.c * C, l.r * C, C, C)) { s.lamp = i; ev(g, 'lamp', l.c * C, l.r * C); }
    }
    for (const it of s.items) {
      if (it.got || !overlap(s.x, s.y, w, h, it.x, it.y, it.w, it.h)) continue;
      if (it.k === 'chest') { it.got = 1; s.mode = 'won'; ev(g, 'win', it.x, it.y, s.lives); return; }
      it.got = 1;
      if (it.k === 'key') { s.keys++; ev(g, 'key', it.x, it.y); } else { s.weapon++; ev(g, 'weapon', it.x, it.y); }
    }
    for (let i = 0; i < L.hearts.length; i++) {
      const ht = L.hearts[i];
      if (!s.hearts[i] && s.lives < K.LIVES && overlap(s.x, s.y, w, h, ht.c * C + 120, ht.r * C + 120, 360, 360)) { s.hearts[i] = 1; s.lives++; ev(g, 'heart', ht.c * C, ht.r * C); }
    }
    platesUnder(g, s.x, s.y, w, h, true);
    if (s.mode === 'blink') return;   // flickering: spikes and monsters pass through you, and the sword stays sheathed
    // what kills
    if (spikeHit(g, s.x, s.y, w, h)) { die(g, 'spikes'); return; }
    for (const m of s.mons) {
      if (!m.alive || !overlap(s.x, s.y, w, h, m.x + 30, m.y + 30, K.MON_W - 60, K.MON_H - 30)) continue;
      if (s.weapon > 0) { s.weapon--; m.alive = 0; ev(g, 'mondie', m.x, m.y, 'sword'); }
      else { die(g, 'monster'); return; }
    }
    for (const st of s.stats) if (overlap(s.x, s.y, w, h, st.x, st.y, K.STAT_W, K.STAT_H)) { die(g, 'statue'); return; }
  }

  // one fixed step. inp: bit mask (1 left, 2 right, 4 up) of what is held during this step.
  function step(g, inp) {
    const s = g.s, L = g.L;
    s.ev.length = 0;
    if (s.mode === 'won' || s.mode === 'lost') return;
    inp &= 7;
    const pressed = inp & ~s.prevIn;
    s.prevIn = inp;
    s.step++;
    stepWorld(g);
    // after a death: dying (a short pause) -> flickering on the lamp for s.f.steps -> alive
    if (s.mode === 'alive' || s.mode === 'blink') {
      const wasGone = gone(s);
      if (wasGone && (s.f.steps - s.t) % (s.f.on + s.f.off) === s.f.on) ev(g, 'vanish', s.x, s.y);
      stepPlayer(g, inp, pressed);
      if (s.mode === 'blink') {
        s.t--;
        if (wasGone && !gone(s)) { reappear(g); if (s.mode === 'blink') ev(g, 'seen', s.x, s.y); }
        if (s.mode === 'blink' && s.t <= 0) { s.mode = 'alive'; s.t = 0; ev(g, 'solid', s.x, s.y); }
      }
    }
    else if (s.mode === 'dying') { if (--s.t <= 0) placeOnLamp(g); }
    if ((s.mode === 'alive' || (s.mode === 'blink' && !gone(s))) && !s.glitch) {
      if (boxHitsSolid(g, s.x, s.y, K.PW, K.PH)) s.glitch = { step: s.step, what: 'player inside wall' };
      else if (!(s.x >= 0 && s.y >= 0 && s.x + K.PW <= L.W && s.y + K.PH <= L.H)) s.glitch = { step: s.step, what: 'player outside the room' };
    }
  }

  // ---------- run logs ----------
  function sig(g) {
    const s = g.s;
    const out = [s.step, s.mode, s.t, s.x, s.y, s.vy, s.lives, s.keys, s.weapon, s.lamp,
      s.solid.join(''), s.hearts.join(''), s.plates.join(''),
      s.items.map(o => o.got ? '-' : o.x + ',' + o.y).join(';'),
      s.mons.map(o => o.alive ? o.x + ',' + o.y + ',' + o.dir : '-').join(';')];
    if (s.stats.length) out.push(s.stats.map(o => o.x + ',' + o.y).join(';'));   // only where there are statues: older levels keep their signatures
    return out.join('|');
  }
  function fnv(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }

  // Replays a key log ([[step, 'd'|'u', 'L'|'R'|'U'], ...]: the key changes BEFORE that step number runs; steps count from 1).
  // opts: seed, maxSteps (default 36000), tail (steps to keep running after the last key, default 600), cps (logged checkpoints to compare),
  function replay(level, keys, opts) {
    opts = opts || {};
    const g = newGame(level, opts.seed || 0, opts), s = g.s, list = (keys || []).slice().sort((a, b) => a[0] - b[0]);
    const maxSteps = opts.maxSteps || 36000, tail = opts.tail === undefined ? 600 : opts.tail;
    const last = list.length ? list[list.length - 1][0] : 0, cps = [], want = new Map((opts.cps || []).map(c => [c[0], c[1]]));
    let i = 0, inp = 0, desync = null;
    while (s.mode !== 'won' && s.mode !== 'lost' && s.step < maxSteps && s.step < last + tail) {
      while (i < list.length && list[i][0] <= s.step + 1) { const b = BIT[list[i][2]] || 0; if (list[i][1] === 'd') inp |= b; else inp &= ~b; i++; }
      step(g, inp);
      if (s.step % K.CP_EVERY === 0) {
        const h = fnv(sig(g)); cps.push([s.step, h]);
        if (!desync && want.has(s.step) && want.get(s.step) !== h) desync = { step: s.step, want: want.get(s.step), got: h };
      }
    }
    return { end: s.mode === 'won' ? 'won' : s.mode === 'lost' ? 'lost' : 'timeout', steps: s.step, lives: s.lives, stars: s.mode === 'won' ? s.lives : 0,
      deaths: s.deaths, why: s.why, cps, final: fnv(sig(g)), glitch: s.glitch, desync, game: g };
  }

  return { K, BIT, LEGEND, goneWindows, mulberry32, validateLevel, parseLevel, newGame, clone, step, sig, fnv, replay,
    wallShare, nearestGap, solidAt, lampPos, boxHitsSolid, gone };
});
