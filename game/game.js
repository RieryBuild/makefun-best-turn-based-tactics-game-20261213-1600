'use strict';
/* ============================================================================
   TIDELINE — turn-based tactics on a drowning reef
   ----------------------------------------------------------------------------
   Five tidepool heroes hold a reef flat against the brine brood while the
   sea itself joins the fight: every round the tide climbs one step and the
   lowest tiles flood. Flooded ground slows and stings anything that cannot
   swim, so the real opponent is the waterline — where you stand matters as
   much as who you hit. Tiles that flood next round pulse amber, so the sea
   is a telegraphed puzzle, never a surprise.

   Systems: isometric 10x8 grid, initiative turn order by speed, move+act
   turns, BFS movement with terrain costs, attack ranges with line-of-sight
   for ranged units, damage forecast (hit / crit / counter), counterattacks,
   cover, flanking, abilities with cooldowns, status effects (snare, poison,
   shield, regen), enemy AI that scores targets and positions, 3-mission
   campaign with a boss, procedural WebAudio, particles and floating text.
   Mouse and keyboard. No libraries, no network, one canvas.
   ============================================================================ */

// ---------- deterministic RNG (seeded so screenshots and tests repeat) ----
let _seed = 1234567;
function srand(s) { _seed = (s >>> 0) || 1; }
function rnd() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
function ri(a, b) { return a + Math.floor(rnd() * (b - a + 1)); }
function pick(arr) { return arr[Math.floor(rnd() * arr.length)]; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// ---------- board geometry -------------------------------------------------
const W = 10, H = 8;                 // grid size
const TW = 74, TH = 37;              // isometric tile footprint
const OX = 452, OY = 118;            // board origin on the 1280x720 canvas
function iso(x, y) { return { px: OX + (x - y) * TW / 2, py: OY + (x + y) * TH / 2 }; }
function tileAt(px, py) {            // inverse isometric projection
  const dx = (px - OX) / (TW / 2), dy = (py - OY) / (TH / 2);
  const x = Math.round((dx + dy) / 2), y = Math.round((dy - dx) / 2);
  return (x >= 0 && x < W && y >= 0 && y < H) ? { x, y } : null;
}
const key = (x, y) => x + ',' + y;
const inBoard = (x, y) => x >= 0 && x < W && y >= 0 && y < H;

// Terrain: elevation decides flood order (0 floods first). cost = move cost,
// cover = hit-chance penalty for attackers shooting into it.
const TERRAIN = {
  sand:    { elev: 2, cost: 1, cover: 0,  name: 'Wet sand' },
  pool:    { elev: 0, cost: 1, cover: 0,  name: 'Tide pool' },
  reef:    { elev: 3, cost: 2, cover: 20, name: 'Coral reef (cover)' },
  kelp:    { elev: 1, cost: 2, cover: 15, name: 'Kelp bed (cover)' },
  channel: { elev: 0, cost: 2, cover: 0,  name: 'Deep channel (swimmers only)', swimOnly: true },
  rock:    { elev: 4, cost: 99, cover: 0, name: 'Basalt rock', blocked: true, blocksSight: true },
};

// ---------- unit classes ---------------------------------------------------
// range:[min,max] in Manhattan tiles. ability: id resolved in useAbility().
const CLASSES = {
  knight:   { name: 'Hermit Knight',  hp: 27, move: 4, atk: 8, def: 3, spd: 5, range: [1, 1],
              ability: 'shellguard', color: '#e07840', dark: '#9c4a1e', glyph: 'K',
              blurb: 'Armoured crab in a borrowed shell. Holds the line.' },
  warden:   { name: 'Anemone Warden', hp: 18, move: 4, atk: 5, def: 1, spd: 6, range: [1, 2],
              ability: 'bloommend', color: '#e56ba0', dark: '#a03a68', glyph: 'W',
              blurb: 'Stinging tentacles, healing bloom. Keeps the reef alive.' },
  lancer:   { name: 'Urchin Lancer',  hp: 20, move: 5, atk: 7, def: 2, spd: 7, range: [1, 1],
              ability: 'spinevolley', color: '#5a4a8a', dark: '#362a5c', glyph: 'L',
              blurb: 'Spine lance pierces through to the foe behind.' },
  eel:      { name: 'Eel Skirmisher', hp: 17, move: 6, atk: 7, def: 1, spd: 9, range: [1, 1], swimmer: true,
              ability: 'chainshock', color: '#3fae8a', dark: '#1f6e54', glyph: 'E',
              blurb: 'Swims the channels. Fast, electric, everywhere.' },
  cannoneer:{ name: 'Conch Cannoneer',hp: 16, move: 3, atk: 9, def: 0, spd: 4, range: [3, 4],
              ability: 'mortar', color: '#d9b45b', dark: '#97762a', glyph: 'C',
              blurb: 'Lobs shells over the reef. Deadly, fragile, slow.' },
  skipper:  { name: 'Mudskipper',     hp: 12, move: 5, atk: 5, def: 0, spd: 8, range: [1, 1],
              ability: null, color: '#7a9a4e', dark: '#4c6428', glyph: 's',
              blurb: 'Quick and spiteful.' },
  brute:    { name: 'Brine Brute',    hp: 30, move: 3, atk: 9, def: 2, spd: 3, range: [1, 1],
              ability: 'slam', color: '#4e7a9a', dark: '#2c4e68', glyph: 'B',
              blurb: 'A walking undertow.' },
  spitter:  { name: 'Spitter',        hp: 13, move: 4, atk: 6, def: 0, spd: 6, range: [2, 3],
              ability: 'venom', color: '#9ab84e', dark: '#64782a', glyph: 'p',
              blurb: 'Spits venom from the kelp.' },
  snapper:  { name: 'Snapper',        hp: 18, move: 4, atk: 7, def: 1, spd: 6, range: [1, 1],
              ability: null, color: '#b85c4e', dark: '#7c362a', glyph: 'n',
              blurb: 'Counters hard. Bait it or burst it.' },
  tidecaller:{name: 'Tidecaller',     hp: 16, move: 4, atk: 5, def: 1, spd: 5, range: [1, 2],
              ability: 'brinemend', color: '#4e5ab8', dark: '#2c367c', glyph: 't',
              blurb: 'Mends the brood. Kill it first.' },
  boss:     { name: 'Old Manacle',    hp: 62, move: 3, atk: 11, def: 3, spd: 4, range: [1, 1],
              ability: 'kingtide', color: '#c23b3b', dark: '#7c1e1e', glyph: 'M', boss: true,
              blurb: 'The king crab who chained the bell. End him.' },
};
const ABILITIES = {
  shellguard: { name: 'Shell Guard', cd: 3, target: 'self',
    text: 'Gain 9 shield; adjacent allies gain 5.' },
  bloommend:  { name: 'Bloom Mend', cd: 3, target: 'ally', range: 3,
    text: 'Heal an ally for 11 and cleanse poison.' },
  spinevolley:{ name: 'Spine Volley', cd: 4, target: 'tile', range: 3,
    text: 'Spines rain on a tile and its neighbours for 6.' },
  chainshock: { name: 'Chain Shock', cd: 3, target: 'enemy', range: 2,
    text: 'Zap for 6, snare the target, arc 3 to a neighbour.' },
  mortar:     { name: 'Mortar Shell', cd: 4, target: 'tile', range: 5,
    text: 'A shell bursts in a cross for 8. Friendly fire!' },
  slam:       { name: 'Brine Slam', cd: 3, target: 'self',
    text: 'Slam: 5 damage to every adjacent foe.' },
  venom:      { name: 'Venom Spit', cd: 3, target: 'enemy', range: 3,
    text: '4 damage and poison (2 per round, 3 rounds).' },
  brinemend:  { name: 'Brine Mend', cd: 3, target: 'ally', range: 3,
    text: 'Heal an ally for 9.' },
  kingtide:   { name: 'King Tide', cd: 4, target: 'self',
    text: 'The sea answers: tide rises a step early, foes are snared.' },
};

// ---------- missions -------------------------------------------------------
// map rows: . sand  o pool  r reef  k kelp  ~ channel  # rock
const MISSIONS = [
  { title: 'Mission 1 — First Low Water', tideEvery: 2,
    intro: 'The brood tests the reef. Hold the sand, mind the pools: they flood first.',
    map: [
      '..r...k...',
      '.oo..##.k.',
      '..o...r...',
      'k...~~..r.',
      '....~~.oo.',
      '.r..~~....',
      '...k..##o.',
      '..r....k..',
    ],
    heroes: [['knight',1,6],['warden',2,7],['lancer',1,5],['eel',0,4],['cannoneer',0,7]],
    foes: [['skipper',8,1],['skipper',9,3],['spitter',8,5],['snapper',7,2],['skipper',9,6],['brute',8,3]],
  },
  { title: 'Mission 2 — The Sunken Bell', tideEvery: 2,
    intro: 'A tidecaller rings the drowned bell. The water comes faster here.',
    map: [
      '.k..##..o.',
      '..o....k..',
      'r...~~..r.',
      '...k~~.o..',
      '.o..~~..k.',
      '..r.~~....',
      '.k...##.r.',
      '....o...k.',
    ],
    heroes: [['knight',1,6],['warden',2,7],['lancer',1,5],['eel',0,3],['cannoneer',0,7]],
    foes: [['tidecaller',9,4],['brute',8,2],['spitter',9,1],['spitter',8,6],
           ['snapper',7,4],['skipper',9,7],['skipper',7,0],['snapper',8,4]],
  },
  { title: 'Mission 3 — Old Manacle', tideEvery: 1,
    intro: 'The king crab himself, and the tide at his call. End the chain.',
    map: [
      '..r....r..',
      '.oo.##.oo.',
      'k...~~...k',
      '....~~....',
      '.r..~~..r.',
      '....~~....',
      '.oo.##.oo.',
      '..k....k..',
    ],
    heroes: [['knight',1,6],['warden',2,7],['lancer',1,5],['eel',0,4],['cannoneer',0,7]],
    foes: [['boss',8,3],['tidecaller',9,1],['brute',7,5],['spitter',9,6],
           ['snapper',7,2],['skipper',9,4],['skipper',6,6]],
  },
];
const HERO_NAMES = { knight: 'Bram', warden: 'Mira', lancer: 'Ula', eel: 'Slink', cannoneer: 'Boro' };

// ---------- game state -----------------------------------------------------
const cv = document.getElementById('cv'), ctx = cv.getContext('2d');
let G = null;            // whole game state, rebuilt per mission
let particles = [], floaters = [], shake = 0, clock = 0;
let hover = null, cursor = { x: 1, y: 6 };
let animating = false, autoMode = false;
const params = new URLSearchParams(location.search);

function makeUnit(kind, team, x, y) {
  const c = CLASSES[kind];
  return { kind, team, x, y, px: x, py: y, name: HERO_NAMES[kind] || c.name,
    hp: c.hp, maxHp: c.hp, cd: 0, shield: 0, snare: 0, poison: 0, regen: 0,
    moved: false, acted: false, alive: true, lunge: 0, flash: 0, bob: rnd() * 6.28 };
}
function terrainAt(x, y) { return G.tiles[y][x]; }
function unitAt(x, y) { return G.units.find(u => u.alive && u.x === x && u.y === y) || null; }
function flooded(x, y) { return TERRAIN[terrainAt(x, y)].elev <= G.tide; }
function floodsNext(x, y) { return TERRAIN[terrainAt(x, y)].elev === G.tide + 1; }

function startMission(idx, keepHeroes) {
  const m = MISSIONS[idx];
  const glyph = { '.': 'sand', 'o': 'pool', 'r': 'reef', 'k': 'kelp', '~': 'channel', '#': 'rock' };
  G = { mission: idx, round: 1, tide: -1, tideClock: 0, units: [], log: [],
        tiles: m.map.map(row => row.split('').map(ch => glyph[ch])),
        queue: [], active: null, mode: 'idle', reach: null, targets: [],
        over: false, won: false, stars: 0, kills: 0, forecast: null, banner: null,
        heroHp: keepHeroes || null };
  for (const [kind, x, y] of m.heroes) {
    const u = makeUnit(kind, 'hero', x, y);
    if (keepHeroes && keepHeroes[kind] !== undefined)
      u.hp = clamp(Math.round(keepHeroes[kind] + u.maxHp * 0.5), 1, u.maxHp);
    G.units.push(u);
  }
  for (const [kind, x, y] of m.foes) G.units.push(makeUnit(kind, 'foe', x, y));
  log(m.title, '#ffd98a'); log(m.intro, '#bfe3da');
  log('Tide rises every ' + m.tideEvery + ' round(s). Amber tiles flood next.', '#8fd0ff');
  buildQueue(); nextTurn();
}
function buildQueue() {
  G.queue = G.units.filter(u => u.alive)
    .sort((a, b) => CLASSES[b.kind].spd - CLASSES[a.kind].spd || (a.team === 'hero' ? -1 : 1));
}
function log(msg, color) { G.log.push({ msg, color: color || '#cfe6e0' }); if (G.log.length > 40) G.log.shift(); }

// ---------- movement (BFS with terrain + flood costs) ----------------------
function moveCost(u, x, y) {
  const t = TERRAIN[terrainAt(x, y)];
  if (t.blocked) return 99;
  if (t.swimOnly && !CLASSES[u.kind].swimmer) return 99;
  let c = t.cost;
  if (flooded(x, y) && !CLASSES[u.kind].swimmer) c += 2;   // wading is slow
  return c;
}
function reachable(u) {
  const budget = Math.max(1, CLASSES[u.kind].move - (u.snare > 0 ? 2 : 0));
  const dist = new Map(), prev = new Map(), q = [[u.x, u.y, 0]];
  dist.set(key(u.x, u.y), 0);
  while (q.length) {
    q.sort((a, b) => a[2] - b[2]);
    const [x, y, d] = q.shift();
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const nx = x + dx, ny = y + dy;
      if (!inBoard(nx, ny)) continue;
      const occ = unitAt(nx, ny);
      if (occ && occ !== u) continue;                       // no passing through bodies
      const nd = d + moveCost(u, nx, ny);
      if (nd > budget) continue;
      if (dist.get(key(nx, ny)) === undefined || nd < dist.get(key(nx, ny))) {
        dist.set(key(nx, ny), nd); prev.set(key(nx, ny), key(x, y)); q.push([nx, ny, nd]);
      }
    }
  }
  return { dist, prev, budget };
}
function pathTo(reach, x, y) {
  const path = []; let k = key(x, y);
  while (k) { const [px, py] = k.split(',').map(Number); path.unshift({ x: px, y: py }); k = reach.prev.get(k); }
  return path;
}
// Line of sight for ranged attacks: basalt rocks block the shot.
function hasLoS(a, b) {
  const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) * 2;
  for (let i = 1; i < steps; i++) {
    const x = Math.round(a.x + (b.x - a.x) * i / steps);
    const y = Math.round(a.y + (b.y - a.y) * i / steps);
    if (TERRAIN[terrainAt(x, y)].blocksSight) return false;
  }
  return true;
}
function attackable(u, from) {
  const [mn, mx] = CLASSES[u.kind].range, out = [];
  for (const v of G.units) {
    if (!v.alive || v.team === u.team) continue;
    const d = manhattan(from || u, v);
    if (d >= mn && d <= mx && (mx <= 1 || hasLoS(from || u, v))) out.push(v);
  }
  return out;
}
// ---------- combat maths ---------------------------------------------------
function forecast(att, def) {
  const cover = TERRAIN[terrainAt(def.x, def.y)].cover;
  const flank = G.units.some(u => u.alive && u.team === att.team && u !== att && manhattan(u, def) === 1);
  const hit = clamp(92 - cover + (flank ? 10 : 0), 35, 100);
  const dmg = Math.max(1, CLASSES[att.kind].atk - CLASSES[def.kind].def + (flank ? 1 : 0));
  const crit = 10, critDmg = Math.round(dmg * 1.6);
  const [mn, mx] = CLASSES[def.kind].range, d = manhattan(att, def);
  const counter = (d >= mn && d <= mx) ? Math.max(1, Math.round((CLASSES[def.kind].atk - CLASSES[att.kind].def) * 0.6)) : 0;
  return { hit, dmg, crit, critDmg, counter, flank, cover, lethal: dmg >= def.hp + def.shield };
}
function dealDamage(target, amount, source, label) {
  if (!target.alive) return 0;
  let left = amount;
  if (target.shield > 0) { const absorbed = Math.min(target.shield, left); target.shield -= absorbed; left -= absorbed; }
  target.hp -= left; target.flash = 1;
  addFloater(target, '-' + amount + (label ? ' ' + label : ''), left >= 8 ? '#ffdf6b' : '#ffb3a0');
  burst(target, CLASSES[target.kind].color, 10);
  if (target.hp <= 0) {
    target.alive = false; target.hp = 0;
    burst(target, '#ffffff', 26); shake = Math.max(shake, target.kind === 'boss' ? 10 : 4);
    log(target.name + ' is swept away!', target.team === 'hero' ? '#ff9a8a' : '#a8e6b0');
    if (target.team === 'foe') G.kills++;
    sfx('die');
  }
  return amount;
}
function healUnit(target, amount) {
  if (!target.alive) return;
  const real = Math.min(amount, target.maxHp - target.hp);
  target.hp += real;
  addFloater(target, '+' + real, '#8affc1'); burst(target, '#8affc1', 12); sfx('heal');
}
function strike(att, def, isCounter) {
  const f = forecast(att, def);
  att.lunge = 1; sfx(CLASSES[att.kind].range[1] > 1 ? 'shoot' : 'hit');
  if (rnd() * 100 > f.hit) { addFloater(def, 'MISS', '#cfe6e0'); log(att.name + ' misses ' + def.name + '.'); return; }
  const crit = rnd() * 100 < f.crit;
  const dmg = dealDamage(def, crit ? f.critDmg : f.dmg, att, crit ? 'CRIT' : '');
  log(att.name + ' hits ' + def.name + ' for ' + dmg + (crit ? ' (crit!)' : '') +
      (f.flank ? ' — flanked' : '') + '.');
  // Lancer pierce: the foe directly behind the target takes half.
  if (att.kind === 'lancer' && !isCounter) {
    const bx = def.x + Math.sign(def.x - att.x), by = def.y + Math.sign(def.y - att.y);
    const behind = inBoard(bx, by) ? unitAt(bx, by) : null;
    if (behind && behind.team !== att.team) { dealDamage(behind, Math.ceil(dmg / 2), att, 'pierce'); log('The lance pierces through to ' + behind.name + '!'); }
  }
  if (!isCounter && def.alive && f.counter > 0) {
    setTimeout(() => { if (def.alive && att.alive) { log(def.name + ' counters!'); strike(def, att, true); checkEnd(); } }, autoMode ? 10 : 420);
  }
}

// ---------- abilities ------------------------------------------------------
function abilityTargets(u) {
  const ab = ABILITIES[CLASSES[u.kind].ability];
  if (!ab || u.cd > 0) return [];
  if (ab.target === 'self') return [u];
  if (ab.target === 'ally') return G.units.filter(v => v.alive && v.team === u.team && manhattan(u, v) <= ab.range);
  if (ab.target === 'enemy') return G.units.filter(v => v.alive && v.team !== u.team && manhattan(u, v) <= ab.range);
  return null; // tile-targeted: any tile in range, handled by caller
}
function useAbility(u, target) {   // target: unit, or {x,y} for tile abilities
  const id = CLASSES[u.kind].ability, ab = ABILITIES[id];
  u.cd = ab.cd; u.acted = true;
  log(u.name + ' uses ' + ab.name + '!', '#ffd98a'); sfx('ability');
  const splash = (cx, cy, dmg, foesOnly) => {
    for (const [dx, dy] of [[0,0],[1,0],[-1,0],[0,1],[0,-1]]) {
      const v = inBoard(cx + dx, cy + dy) ? unitAt(cx + dx, cy + dy) : null;
      if (v && (!foesOnly || v.team !== u.team)) dealDamage(v, dmg, u);
    }
    burst({ x: cx, y: cy, px: cx, py: cy }, '#ffd98a', 30); shake = Math.max(shake, 5);
  };
  if (id === 'shellguard') {
    u.shield += 9; addFloater(u, 'SHIELD 9', '#9ad6ff');
    for (const v of G.units) if (v.alive && v.team === u.team && v !== u && manhattan(u, v) === 1) { v.shield += 5; addFloater(v, 'SHIELD 5', '#9ad6ff'); }
  } else if (id === 'bloommend') { healUnit(target, 11); target.poison = 0; }
  else if (id === 'brinemend') healUnit(target, 9);
  else if (id === 'spinevolley') splash(target.x, target.y, 6, true);
  else if (id === 'mortar') splash(target.x, target.y, 8, false);
  else if (id === 'chainshock') {
    dealDamage(target, 6, u, 'zap'); target.snare = 2; addFloater(target, 'SNARED', '#ffe98a');
    const arc = G.units.find(v => v.alive && v.team !== u.team && v !== target && manhattan(target, v) === 1);
    if (arc) dealDamage(arc, 3, u, 'arc');
  } else if (id === 'venom') { dealDamage(target, 4, u); target.poison = 3; addFloater(target, 'POISON', '#b8ff8a'); }
  else if (id === 'slam') {
    for (const v of G.units) if (v.alive && v.team !== u.team && manhattan(u, v) === 1) dealDamage(v, 5, u);
    shake = Math.max(shake, 6);
  } else if (id === 'kingtide') {
    raiseTide(true);
    for (const v of G.units) if (v.alive && v.team !== u.team) { v.snare = Math.max(v.snare, 1); }
    log('Old Manacle calls the sea. The tide jumps!', '#ff9a8a');
  }
  checkEnd();
}

// ---------- tide -----------------------------------------------------------
function raiseTide(early) {
  G.tide = Math.min(3, G.tide + 1);
  const names = ['the pools', 'the kelp beds', 'the open sand', 'all but the reef'];
  log('🌊 The tide takes ' + names[G.tide] + '!', '#8fd0ff'); sfx('tide');
  for (const u of G.units) {
    if (u.alive && flooded(u.x, u.y) && !CLASSES[u.kind].swimmer && terrainAt(u.x, u.y) !== 'channel') {
      dealDamage(u, 2, null, 'tide'); log(u.name + ' is battered by the flood (-2).');
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (flooded(x, y) && rnd() < 0.25) burst({ x, y, px: x, py: y }, '#bfe9ff', 3);
  checkEnd();
}

// ---------- turn flow ------------------------------------------------------
function nextTurn() {
  if (checkEnd()) return;
  while (G.queue.length && !G.queue[0].alive) G.queue.shift();
  if (!G.queue.length) { newRound(); return; }
  const u = G.queue.shift();
  G.active = u; u.moved = false; u.acted = false; G.mode = 'idle'; G.forecast = null;
  if (u.cd > 0) u.cd--;
  if (u.poison > 0) { u.poison--; dealDamage(u, 2, null, 'poison'); log(u.name + ' suffers poison (-2).'); if (!u.alive) { nextTurn(); return; } }
  if (u.regen > 0) { u.regen--; healUnit(u, 3); }
  if (u.snare > 0) u.snare--;
  cursor = { x: u.x, y: u.y };
  if (u.team === 'foe' || autoMode) setTimeout(() => aiTurn(u), autoMode ? 30 : 520);
  else sfx('turn');
}
function newRound() {
  G.round++;
  // Anti-stalemate: once the reef is fully drowned the closing sea wears
  // everyone down, so a battle always ends.
  if (G.round > 14) {
    log('🌊 The closing sea wears everyone down (-1).', '#8fd0ff');
    for (const u of [...G.units]) if (u.alive) dealDamage(u, 1, null, 'sea');
    if (checkEnd()) return;
  }
  const m = MISSIONS[G.mission];
  G.tideClock++;
  if (G.tideClock >= m.tideEvery && G.tide < 3) { G.tideClock = 0; raiseTide(false); if (G.over) return; }
  else if (G.tide < 3) log('Round ' + G.round + '. Tide rises in ' + (m.tideEvery - G.tideClock) + ' round(s) — amber tiles flood.', '#8fd0ff');
  buildQueue(); nextTurn();
}
function endTurn() { if (!animating && G.active && !G.over) { G.mode = 'idle'; nextTurn(); } }
function checkEnd() {
  if (!G || G.over) return G && G.over;
  const heroes = G.units.filter(u => u.alive && u.team === 'hero');
  const foes = G.units.filter(u => u.alive && u.team === 'foe');
  if (foes.length === 0 || heroes.length === 0) {
    G.over = true; G.won = foes.length === 0;
    G.stars = G.won ? 1 + (heroes.length >= 4 ? 1 : 0) + (G.round <= 7 ? 1 : 0) : 0;
    log(G.won ? 'The reef holds! ' + '★'.repeat(G.stars) : 'The tide takes the reef…', G.won ? '#ffd98a' : '#ff9a8a');
    sfx(G.won ? 'win' : 'lose');
    if (autoMode) document.title = 'AUTO ' + (G.won ? 'WIN' : 'LOSE') + ' mission ' + (G.mission + 1) +
      ' rounds ' + G.round + ' heroes ' + heroes.length;
    return true;
  }
  return false;
}

// ---------- enemy / auto AI -------------------------------------------------
// Scores every reachable tile + target pair: expected damage, kill bonus,
// cover and high ground good, standing in next round's flood bad.
function aiTurn(u) {
  if (G.over || !u.alive) { nextTurn(); return; }
  const reach = reachable(u);
  const tiles = [...reach.dist.keys()].map(k => { const [x, y] = k.split(',').map(Number); return { x, y }; });
  let best = null;
  const consider = (score, tile, act) => { if (!best || score > best.score) best = { score, tile, act }; };
  for (const t of tiles) {
    let ground = TERRAIN[terrainAt(t.x, t.y)].cover * 0.06;
    if (floodsNext(t.x, t.y) && !CLASSES[u.kind].swimmer) ground -= 1.6;
    if (flooded(t.x, t.y) && !CLASSES[u.kind].swimmer) ground -= 0.9;
    // Closing distance must outweigh wet feet, or late-game units camp on
    // dry reef forever once the sand is under water.
    ground -= Math.min(...G.units.filter(v => v.alive && v.team !== u.team).map(v => manhattan(t, v))) * 0.85;
    for (const v of attackable(u, t)) {
      const f = forecast({ ...u, x: t.x, y: t.y }, v);
      consider(f.dmg * f.hit / 100 + (f.lethal ? 14 : 0) + (v.kind === 'warden' ? 2.5 : 0) + ground, t, { type: 'attack', target: v });
    }
    consider(ground, t, { type: 'wait' });
  }
  // Ability heuristics
  const abId = CLASSES[u.kind].ability;
  if (abId && u.cd === 0) {
    if (abId === 'brinemend' || abId === 'bloommend') {
      const hurt = G.units.filter(v => v.alive && v.team === u.team && v.hp < v.maxHp - 6 && manhattan(u, v) <= 3)
        .sort((a, b) => a.hp - b.hp)[0];
      if (hurt) consider(11, { x: u.x, y: u.y }, { type: 'ability', target: hurt });
    } else if (abId === 'venom' || abId === 'chainshock') {
      const v = G.units.filter(v => v.alive && v.team !== u.team && manhattan(u, v) <= ABILITIES[abId].range)
        .sort((a, b) => b.hp - a.hp)[0];
      if (v) consider(8, { x: u.x, y: u.y }, { type: 'ability', target: v });
    } else if (abId === 'slam' || abId === 'kingtide') {
      const near = G.units.filter(v => v.alive && v.team !== u.team && manhattan(u, v) === 1).length;
      if (near >= 2 || (abId === 'kingtide' && G.tide < 2)) consider(9, { x: u.x, y: u.y }, { type: 'ability', target: u });
    } else if (abId === 'shellguard') {
      const near = G.units.filter(v => v.alive && v.team !== u.team && manhattan(u, v) <= 2).length;
      if (near >= 2) consider(7, { x: u.x, y: u.y }, { type: 'ability', target: u });
    } else if (abId === 'mortar' || abId === 'spinevolley') {
      for (const v of G.units.filter(v => v.alive && v.team !== u.team && manhattan(u, v) <= ABILITIES[abId].range)) {
        const cluster = G.units.filter(w => w.alive && w.team !== u.team && manhattan(v, w) <= 1).length;
        if (cluster >= 2) consider(6 + cluster * 3, { x: u.x, y: u.y }, { type: 'ability', target: { x: v.x, y: v.y } });
      }
    }
  }
  const finish = () => {
    if (best.act.type === 'attack') strike(u, best.act.target, false);
    else if (best.act.type === 'ability') useAbility(u, best.act.target);
    setTimeout(() => { checkEnd(); if (!G.over) nextTurn(); }, autoMode ? 40 : 480);
  };
  if (best.tile.x !== u.x || best.tile.y !== u.y) animateMove(u, pathTo(reach, best.tile.x, best.tile.y), finish);
  else finish();
}
function animateMove(u, path, done) {
  animating = true; let i = 1;
  const step = () => {
    if (i >= path.length) { u.x = path[path.length - 1].x; u.y = path[path.length - 1].y; u.px = u.x; u.py = u.y; animating = false; done && done(); return; }
    const from = { x: u.px, y: u.py }, to = path[i]; let t = 0;
    const glide = () => {
      t += autoMode ? 0.5 : 0.16;
      u.px = from.x + (to.x - from.x) * Math.min(1, t);
      u.py = from.y + (to.y - from.y) * Math.min(1, t);
      if (t < 1) requestAnimationFrame(glide); else { i++; step(); }
    };
    glide();
  };
  sfx('move'); step();
}

// ---------- particles & floating text --------------------------------------
function burst(at, color, n) {
  const { px, py } = iso(at.px !== undefined ? at.px : at.x, at.py !== undefined ? at.py : at.y);
  for (let i = 0; i < n; i++) particles.push({ x: px, y: py - 18, vx: (rnd() - 0.5) * 3.4,
    vy: -rnd() * 3 - 0.6, life: 1, color, r: 2 + rnd() * 3 });
}
function addFloater(at, text, color) {
  const { px, py } = iso(at.px, at.py);
  floaters.push({ x: px, y: py - 58, text, color, life: 1 });
}

// ---------- rendering ------------------------------------------------------
let screen = 'title';            // title | battle
let buttons = [];
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function diamond(cx, cy, w, h) {
  ctx.beginPath(); ctx.moveTo(cx, cy - h / 2); ctx.lineTo(cx + w / 2, cy);
  ctx.lineTo(cx, cy + h / 2); ctx.lineTo(cx - w / 2, cy); ctx.closePath();
}
const TILE_FILL = { sand: '#e8d29a', pool: '#7fc8bc', reef: '#e58a7a', kelp: '#4e8a5e',
                    channel: '#1d5a8a', rock: '#5a6270' };
function drawBackdrop() {
  const sky = ctx.createLinearGradient(0, 0, 0, 720);
  sky.addColorStop(0, '#2a4a7a'); sky.addColorStop(0.45, '#c96a4e');
  sky.addColorStop(0.62, '#e8a05c'); sky.addColorStop(0.66, '#1d5a7a'); sky.addColorStop(1, '#0e2c44');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, 1280, 720);
  // setting sun + sea sparkle
  const sun = ctx.createRadialGradient(300, 430, 8, 300, 430, 130);
  sun.addColorStop(0, 'rgba(255,230,160,.95)'); sun.addColorStop(0.25, 'rgba(255,190,110,.55)');
  sun.addColorStop(1, 'rgba(255,190,110,0)');
  ctx.fillStyle = sun; ctx.fillRect(120, 260, 380, 320);
  ctx.fillStyle = '#ffe9b0'; ctx.beginPath(); ctx.arc(300, 432, 34, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 2;
  for (let i = 0; i < 26; i++) {
    const y = 478 + i * 9, x = ((i * 173 + clock * (6 + i)) % 1400) - 60;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 42 + (i % 4) * 16, y); ctx.stroke();
  }
  // distant headlands
  ctx.fillStyle = 'rgba(20,40,66,.8)';
  ctx.beginPath(); ctx.moveTo(0, 470); ctx.lineTo(150, 392); ctx.lineTo(330, 470); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(1010, 470); ctx.lineTo(1170, 398); ctx.lineTo(1280, 452); ctx.lineTo(1280, 470); ctx.closePath(); ctx.fill();
}
function drawTile(x, y) {
  const t = terrainAt(x, y), { px, py } = iso(x, y);
  const lift = TERRAIN[t].elev * 3;
  // side face for a hint of height
  ctx.fillStyle = 'rgba(60,44,30,.55)';
  ctx.beginPath(); ctx.moveTo(px - TW / 2, py - lift); ctx.lineTo(px, py + TH / 2 - lift);
  ctx.lineTo(px + TW / 2, py - lift); ctx.lineTo(px + TW / 2, py); ctx.lineTo(px, py + TH / 2);
  ctx.lineTo(px - TW / 2, py); ctx.closePath(); ctx.fill();
  diamond(px, py - lift, TW - 2, TH - 2);
  ctx.fillStyle = TILE_FILL[t]; ctx.fill();
  ctx.strokeStyle = 'rgba(40,60,70,.35)'; ctx.lineWidth = 1; ctx.stroke();
  // deterministic speckle / decoration per tile
  const h = ((x * 31 + y * 57) % 10) / 10;
  ctx.save(); diamond(px, py - lift, TW - 4, TH - 4); ctx.clip();
  if (t === 'sand' || t === 'pool') {
    ctx.fillStyle = 'rgba(255,255,255,.25)';
    for (let i = 0; i < 4; i++) { ctx.beginPath();
      ctx.arc(px - 22 + ((h * 97 + i * 29) % 44), py - lift - 6 + ((h * 61 + i * 13) % 12), 1.6, 0, 7); ctx.fill(); }
  }
  if (t === 'reef') for (let i = 0; i < 5; i++) {
    const cx = px - 20 + ((h * 89 + i * 17) % 40), cy = py - lift - 2 + ((h * 47 + i * 7) % 8);
    ctx.strokeStyle = i % 2 ? '#c95a6a' : '#e8a05c'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx - 3, cy - 9); ctx.moveTo(cx, cy); ctx.lineTo(cx + 4, cy - 7); ctx.stroke();
  }
  if (t === 'kelp') for (let i = 0; i < 6; i++) {
    const cx = px - 24 + ((h * 83 + i * 11) % 48);
    ctx.strokeStyle = i % 2 ? '#2e6e42' : '#6ab84e'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx, py - lift + 5);
    ctx.quadraticCurveTo(cx + 5, py - lift - 8, cx + Math.sin(clock * 2 + i + x) * 4, py - lift - 16); ctx.stroke();
  }
  if (t === 'channel') {
    ctx.strokeStyle = 'rgba(190,235,255,.5)'; ctx.lineWidth = 2;
    const off = (clock * 14 + h * 40) % 30;
    ctx.beginPath(); ctx.moveTo(px - 26 + off * 0.4, py - lift - 3); ctx.lineTo(px - 6 + off * 0.4, py - lift - 3); ctx.stroke();
  }
  if (t === 'rock') {
    ctx.fillStyle = '#78828f'; ctx.beginPath();
    ctx.moveTo(px - 20, py - lift + 4); ctx.lineTo(px - 8, py - lift - 20); ctx.lineTo(px + 8, py - lift - 26);
    ctx.lineTo(px + 21, py - lift + 3); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#98a4b2'; ctx.beginPath();
    ctx.moveTo(px - 8, py - lift - 20); ctx.lineTo(px + 8, py - lift - 26); ctx.lineTo(px + 6, py - lift - 4);
    ctx.lineTo(px - 6, py - lift - 2); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  if (flooded(x, y) && t !== 'channel') {
    diamond(px, py - lift, TW - 2, TH - 2);
    ctx.fillStyle = 'rgba(38,110,170,.52)'; ctx.fill();
    ctx.strokeStyle = 'rgba(220,245,255,' + (0.5 + 0.3 * Math.sin(clock * 3 + x + y)) + ')';
    ctx.lineWidth = 1.6; ctx.stroke();
  } else if (floodsNext(x, y) && !G.over) {
    diamond(px, py - lift, TW - 6, TH - 6);
    ctx.strokeStyle = 'rgba(255,176,64,' + (0.55 + 0.4 * Math.sin(clock * 4)) + ')';
    ctx.lineWidth = 2.4; ctx.setLineDash([6, 5]); ctx.stroke(); ctx.setLineDash([]);
  }
}
function highlight(x, y, fill, stroke) {
  const { px, py } = iso(x, y), lift = TERRAIN[terrainAt(x, y)].elev * 3;
  diamond(px, py - lift, TW - 4, TH - 4);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2.2; ctx.stroke(); }
}
function drawUnit(u) {
  const c = CLASSES[u.kind];
  const { px, py } = iso(u.px, u.py);
  const lift = TERRAIN[terrainAt(u.x, u.y)].elev * 3;
  const bobY = Math.sin(clock * 2.4 + u.bob) * 2;
  const scale = u.kind === 'boss' ? 1.55 : u.kind === 'brute' ? 1.22 : 1;
  const baseY = py - lift;
  // shadow + team ring
  ctx.fillStyle = 'rgba(10,30,40,.35)';
  ctx.beginPath(); ctx.ellipse(px, baseY + 3, 20 * scale, 7 * scale, 0, 0, 7); ctx.fill();
  ctx.strokeStyle = u.team === 'hero' ? 'rgba(90,220,255,.9)' : 'rgba(255,90,80,.9)';
  ctx.lineWidth = G.active === u ? 3.4 : 2;
  ctx.beginPath(); ctx.ellipse(px, baseY + 3, 22 * scale, 8 * scale, 0, 0, 7); ctx.stroke();
  if (G.active === u) {  // bouncing chevron over the active unit
    const cy = baseY - 74 * scale + Math.sin(clock * 5) * 4;
    ctx.fillStyle = '#ffd98a'; ctx.beginPath();
    ctx.moveTo(px - 8, cy); ctx.lineTo(px + 8, cy); ctx.lineTo(px, cy + 11); ctx.closePath(); ctx.fill();
  }
  // dark halo so silhouettes read against flood tint and highlights
  ctx.fillStyle = 'rgba(8,22,36,.42)';
  ctx.beginPath(); ctx.ellipse(px, baseY - 20 * scale + bobY, 21 * scale, 24 * scale, 0, 0, 7); ctx.fill();
  ctx.save();
  ctx.translate(px + (u.lunge > 0 ? Math.sin(u.lunge * 3.14) * 7 : 0), baseY + bobY);
  ctx.scale(scale, scale);
  const body = u.flash > 0.4 ? '#ffffff' : c.color, dark = c.dark;
  ctx.lineCap = 'round';
  if (u.kind === 'eel') {
    ctx.strokeStyle = body; ctx.lineWidth = 11;
    ctx.beginPath(); ctx.moveTo(-18, -6);
    ctx.quadraticCurveTo(-4, -22 + Math.sin(clock * 6 + u.bob) * 4, 10, -14);
    ctx.quadraticCurveTo(20, -8, 17, -24); ctx.stroke();
    ctx.fillStyle = '#ffe98a'; ctx.beginPath(); ctx.arc(17, -26, 3, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(255,233,138,.8)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(20, -30); ctx.lineTo(25, -24); ctx.lineTo(20, -22); ctx.stroke();
  } else if (u.kind === 'warden' || u.kind === 'tidecaller') {
    ctx.strokeStyle = dark; ctx.lineWidth = 4;
    for (let i = -3; i <= 3; i++) { ctx.beginPath(); ctx.moveTo(i * 5, -8);
      ctx.quadraticCurveTo(i * 7, -22, i * 6 + Math.sin(clock * 3 + i) * 3, -34 - Math.abs(i) * -2); ctx.stroke(); }
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(0, -18, 15, 3.14, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.arc(-10 + i * 5, -24 - (i % 2) * 4, 2, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#14202e'; ctx.beginPath(); ctx.arc(-4, -16, 2.2, 0, 7); ctx.arc(5, -16, 2.2, 0, 7); ctx.fill();
  } else if (u.kind === 'lancer') {
    ctx.strokeStyle = dark; ctx.lineWidth = 3;
    for (let a = 0; a < 12; a++) { const t = a / 12 * 6.28;
      ctx.beginPath(); ctx.moveTo(Math.cos(t) * 9, -18 + Math.sin(t) * 9);
      ctx.lineTo(Math.cos(t) * 19, -18 + Math.sin(t) * 19); ctx.stroke(); }
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(0, -18, 12, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(-3, -20, 2.4, 0, 7); ctx.arc(4, -20, 2.4, 0, 7); ctx.fill();
    ctx.strokeStyle = '#d9c9a0'; ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.moveTo(10, -10); ctx.lineTo(30, -34); ctx.stroke();
    ctx.fillStyle = '#e8f2f2'; ctx.beginPath(); ctx.moveTo(30, -34); ctx.lineTo(24, -33); ctx.lineTo(29, -27); ctx.closePath(); ctx.fill();
  } else if (u.kind === 'cannoneer') {
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(-2, -16, 16, 0, 7); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(-2, -16, 10, 0.4, 5.4); ctx.stroke();
    ctx.beginPath(); ctx.arc(-2, -16, 5, 0.4, 5.4); ctx.stroke();
    ctx.fillStyle = '#3a3f4a'; rr(8, -30, 20, 8, 3); ctx.fill();
    ctx.fillStyle = '#14181f'; ctx.beginPath(); ctx.ellipse(28, -26, 3.4, 4, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-12, -4); ctx.lineTo(-16, 2); ctx.moveTo(4, -3); ctx.lineTo(6, 2); ctx.stroke();
  } else if (u.kind === 'skipper' || u.kind === 'spitter') {
    ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(0, -14, 17, 11, -0.25, 0, 7); ctx.fill();
    ctx.fillStyle = dark; ctx.beginPath(); ctx.moveTo(-15, -16); ctx.lineTo(-27, -26); ctx.lineTo(-25, -8); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(6, -22); ctx.lineTo(8, -32); ctx.moveTo(13, -20); ctx.lineTo(17, -29); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(8, -34, 4.4, 0, 7); ctx.arc(18, -31, 4, 0, 7); ctx.fill();
    ctx.fillStyle = '#14202e'; ctx.beginPath(); ctx.arc(9, -34, 2, 0, 7); ctx.arc(19, -31, 1.8, 0, 7); ctx.fill();
    if (u.kind === 'spitter') { ctx.fillStyle = 'rgba(184,255,138,.85)';
      ctx.beginPath(); ctx.arc(14, -10, 6 + Math.sin(clock * 4) * 1.2, 0, 7); ctx.fill(); }
  } else if (u.kind === 'snapper') {
    ctx.fillStyle = dark; ctx.beginPath(); ctx.ellipse(0, -14, 19, 12, 0, 3.14, 0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = body; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.arc(0, -14, 12, 3.3, 6.1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-12, -22); ctx.lineTo(12, -22); ctx.stroke();
    ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(19, -16, 8, 6, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(24, -13); ctx.lineTo(29, -16); ctx.lineTo(24, -18); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#14202e'; ctx.beginPath(); ctx.arc(19, -19, 2, 0, 7); ctx.fill();
  } else { // crabs: knight, brute, boss
    ctx.strokeStyle = dark; ctx.lineWidth = 3.4;
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
      ctx.beginPath(); ctx.moveTo(s * 12, -8 - i * 3);
      ctx.lineTo(s * (22 + i * 2), -2 + i * 2); ctx.stroke();
    }
    if (u.kind === 'knight') {  // borrowed shell on his back
      ctx.fillStyle = '#e8d9b8'; ctx.beginPath(); ctx.arc(-6, -26, 13, 0, 7); ctx.fill();
      ctx.strokeStyle = '#b89a68'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(-6, -26, 8, 0.3, 5.6); ctx.stroke();
      ctx.beginPath(); ctx.arc(-6, -26, 4, 0.3, 5.6); ctx.stroke();
    }
    ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(0, -16, 18, 12, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.beginPath(); ctx.ellipse(-4, -21, 10, 5, -0.3, 0, 7); ctx.fill();
    for (const s of [-1, 1]) {  // claws
      ctx.fillStyle = body; ctx.beginPath(); ctx.arc(s * 21, -24, 8.5, 0, 7); ctx.fill();
      ctx.fillStyle = '#0e2c44'; ctx.beginPath();
      ctx.moveTo(s * 21, -24); ctx.lineTo(s * 30, -31); ctx.lineTo(s * 29, -20); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = dark; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(-5, -26); ctx.lineTo(-6, -34); ctx.moveTo(5, -26); ctx.lineTo(6, -34); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(-6, -36, 3.6, 0, 7); ctx.arc(6, -36, 3.6, 0, 7); ctx.fill();
    ctx.fillStyle = '#14202e'; ctx.beginPath(); ctx.arc(-6, -36, 1.8, 0, 7); ctx.arc(6, -36, 1.8, 0, 7); ctx.fill();
    if (u.kind === 'boss') {  // iron crown + broken chain
      ctx.fillStyle = '#3a3f4a'; ctx.beginPath();
      ctx.moveTo(-11, -40); ctx.lineTo(-11, -50); ctx.lineTo(-5, -43); ctx.lineTo(0, -52);
      ctx.lineTo(5, -43); ctx.lineTo(11, -50); ctx.lineTo(11, -40); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#22262e'; ctx.lineWidth = 3;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(-24 + i * 7, -6 + (i % 2) * 3, 3.4, 0, 7); ctx.stroke(); }
    }
    if (u.kind === 'knight') {  // plume
      ctx.strokeStyle = '#5ad6ff'; ctx.lineWidth = 3.4;
      ctx.beginPath(); ctx.moveTo(0, -36); ctx.quadraticCurveTo(-8, -46, -15, -42); ctx.stroke();
    }
  }
  ctx.restore();
  // HP bar + status pips
  const bw = 40 * scale, bx = px - bw / 2, by = baseY - 56 * scale + bobY;
  ctx.fillStyle = 'rgba(8,20,30,.75)'; rr(bx - 1, by - 1, bw + 2, 7, 3); ctx.fill();
  const frac = u.hp / u.maxHp;
  ctx.fillStyle = frac > 0.5 ? '#5ad67a' : frac > 0.25 ? '#ffc44e' : '#ff6a5a';
  if (frac > 0) { rr(bx, by, bw * frac, 5, 2); ctx.fill(); }
  if (u.shield > 0) { ctx.fillStyle = '#9ad6ff'; ctx.font = 'bold 11px Trebuchet MS';
    ctx.textAlign = 'center'; ctx.fillText('⛨' + u.shield, px, by - 4); }
  const icons = (u.poison > 0 ? '☠' : '') + (u.snare > 0 ? '🕸' : '');
  if (icons) { ctx.font = '11px Trebuchet MS'; ctx.textAlign = 'center'; ctx.fillText(icons, px + bw / 2 + 9, by + 5); }
}

function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(10,26,42,.88)'; rr(x, y, w, h, 12); ctx.fill();
  ctx.strokeStyle = 'rgba(140,210,220,.35)'; ctx.lineWidth = 1.4; ctx.stroke();
}
function text(str, x, y, size, color, align, bold) {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "Trebuchet MS",sans-serif';
  ctx.fillStyle = color || '#eaf4f2'; ctx.textAlign = align || 'left';
  ctx.fillText(str, x, y);
}
function button(x, y, w, h, label, id, enabled, accent) {
  ctx.fillStyle = !enabled ? 'rgba(70,84,98,.55)' : accent ? '#c96a2e' : 'rgba(28,74,104,.95)';
  rr(x, y, w, h, 9); ctx.fill();
  ctx.strokeStyle = enabled ? 'rgba(255,217,138,.65)' : 'rgba(255,255,255,.14)'; ctx.lineWidth = 1.4; ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 6, 16, enabled ? '#fff6e0' : '#93a5b2', 'center', true);
  if (enabled) buttons.push({ x, y, w, h, id });
}
function drawPanel() {
  const m = MISSIONS[G.mission], u = G.active;
  panel(884, 76, 372, 568);
  text(m.title, 906, 108, 20, '#ffd98a', 'left', true);
  text('Round ' + G.round + '   ·   Foes left ' + G.units.filter(v => v.alive && v.team === 'foe').length +
       '   ·   Kills ' + G.kills, 906, 132, 14, '#bfe3da');
  // tide meter
  text('TIDE', 906, 158, 13, '#8fd0ff', 'left', true);
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i <= G.tide ? '#2e9ad6' : 'rgba(120,160,190,.28)';
    rr(952 + i * 34, 146, 28, 13, 4); ctx.fill();
  }
  const roundsLeft = m.tideEvery - G.tideClock;
  text(G.tide >= 3 ? 'full flood' : 'rises in ' + roundsLeft + ' round' + (roundsLeft > 1 ? 's' : ''),
       1096, 158, 13, '#8fd0ff');
  // turn order
  text('TURN ORDER', 906, 188, 13, '#8fd0ff', 'left', true);
  const order = [u, ...G.queue.filter(v => v.alive)].slice(0, 9);
  order.forEach((v, i) => {
    const cx = 922 + i * 38, cy = 216;
    ctx.fillStyle = CLASSES[v.kind].color; ctx.beginPath(); ctx.arc(cx, cy, i === 0 ? 16 : 13, 0, 7); ctx.fill();
    ctx.strokeStyle = v.team === 'hero' ? '#5ad6ff' : '#ff6a5a'; ctx.lineWidth = i === 0 ? 3.4 : 2; ctx.stroke();
    text(CLASSES[v.kind].glyph, cx, cy + 5, 14, '#fff', 'center', true);
    if (i === 0) text('▼', cx, cy - 22, 12, '#ffd98a', 'center', true);
  });
  if (!u) return;
  const c = CLASSES[u.kind];
  text((u.team === 'hero' ? '▶ ' : '☠ ') + u.name + ' — ' + c.name, 906, 268, 19,
       u.team === 'hero' ? '#aee9ff' : '#ffb3a0', 'left', true);
  ctx.fillStyle = 'rgba(255,255,255,.14)'; rr(906, 278, 328, 12, 5); ctx.fill();
  ctx.fillStyle = u.hp / u.maxHp > 0.35 ? '#5ad67a' : '#ff6a5a';
  rr(906, 278, 328 * u.hp / u.maxHp, 12, 5); ctx.fill();
  text('HP ' + u.hp + '/' + u.maxHp + (u.shield ? '  ⛨' + u.shield : ''), 906, 308, 14, '#eaf4f2');
  text('Move ' + c.move + '   Atk ' + c.atk + '   Def ' + c.def + '   Range ' +
       (c.range[0] === c.range[1] ? c.range[0] : c.range[0] + '–' + c.range[1]) +
       '   Spd ' + c.spd, 906, 330, 14, '#bfe3da');
  text(c.blurb, 906, 352, 13, '#93b8c4');
  const ab = c.ability ? ABILITIES[c.ability] : null;
  if (ab) {
    text('✦ ' + ab.name + (u.cd > 0 ? '  (cooldown ' + u.cd + ')' : '  READY'), 906, 378, 15,
         u.cd > 0 ? '#93a5b2' : '#ffd98a', 'left', true);
    wrapText(ab.text, 906, 398, 328, 13, '#cfe6e0');
  }
  // forecast / hint box
  panel(906, 424, 328, 86);
  if (G.forecast) {
    const f = G.forecast;
    text('⚔ ' + f.att.name + ' → ' + f.def.name, 920, 448, 15, '#ffd98a', 'left', true);
    text('Damage ' + f.dmg + '   Hit ' + f.hit + '%' + (f.cover ? ' (cover)' : '') +
         (f.flank ? ' (flanked!)' : ''), 920, 470, 14);
    text('Crit ' + f.crit + '% for ' + f.critDmg + '   Counter ' +
         (f.counter ? f.counter : 'none') + (f.lethal ? '   ☠ LETHAL' : ''), 920, 490, 14,
         f.lethal ? '#ff9a8a' : '#bfe3da');
  } else {
    const hints = { idle: u.team === 'hero' ? 'Choose: move, attack, ability, or wait.' : 'The brood is moving…',
      move: 'Click a blue tile to move. Amber floods next round!',
      attack: 'Click a red-ringed foe. Hover shows the forecast.',
      ability: 'Click a highlighted target for ' + (ab ? ab.name : '') + '.' };
    wrapText(hints[G.mode] || hints.idle, 920, 452, 302, 14, '#cfe6e0');
    if (hover && inBoard(hover.x, hover.y)) {
      const hu = unitAt(hover.x, hover.y);
      text(hu ? hu.name + ' · ' + CLASSES[hu.kind].name + ' · HP ' + hu.hp + '/' + hu.maxHp
              : TERRAIN[terrainAt(hover.x, hover.y)].name +
                (flooded(hover.x, hover.y) ? ' · FLOODED' : floodsNext(hover.x, hover.y) ? ' · floods next!' : ''),
           920, 492, 13, '#8fd0ff');
    }
  }
  // action buttons
  const mine = u.team === 'hero' && !G.over && !animating && !autoMode;
  button(906, 524, 104, 44, '👣 Move', 'move', mine && !u.moved, G.mode === 'move');
  button(1018, 524, 104, 44, '⚔ Attack', 'attack', mine && !u.acted, G.mode === 'attack');
  button(1130, 524, 104, 44, '✦ Ability', 'ability', mine && !u.acted && ab && u.cd === 0, G.mode === 'ability');
  button(906, 576, 160, 44, '⏳ Wait / End', 'wait', mine, false);
  button(1074, 576, 160, 44, muted ? '🔇 Sound off' : '🔊 Sound on', 'mute', true, false);
}
function wrapText(str, x, y, maxW, size, color) {
  ctx.font = size + 'px "Trebuchet MS",sans-serif'; ctx.fillStyle = color; ctx.textAlign = 'left';
  const words = str.split(' '); let line = '', yy = y;
  for (const w of words) {
    if (ctx.measureText(line + w).width > maxW && line) { ctx.fillText(line, x, yy); yy += size + 5; line = ''; }
    line += w + ' ';
  }
  if (line) ctx.fillText(line, x, yy);
  return yy;
}
function drawLog() {
  panel(24, 512, 836, 132);
  text('BATTLE LOG', 44, 538, 13, '#8fd0ff', 'left', true);
  // legend: the four overlays a screenshot must keep apart
  const legend = [['rgba(38,110,170,.9)', 'flooded'], ['#ffb040', 'floods next'],
                  ['rgba(70,170,255,.9)', 'move range'], ['#e58a7a', 'reef cover']];
  legend.forEach(([fill, label], i) => {
    const x = 470 + i * 102;
    ctx.fillStyle = fill; diamond(x, 532, 26, 13); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; ctx.stroke();
    text(label, x + 17, 537, 12, '#cfe6e0');
  });
  G.log.slice(-6).forEach((e, i) => text(e.msg, 44, 560 + i * 15, 13.5, e.color));
  text('Mouse or arrows+Enter · Tab: next hero hint · Space: wait · Esc: cancel', 44, 664, 12, '#7d99a8');
}
function drawTitle() {
  drawBackdrop();
  if (G) { drawBoard(); }
  ctx.fillStyle = 'rgba(6,16,30,.55)'; ctx.fillRect(0, 0, 1280, 720);
  text('T I D E L I N E', 640, 196, 92, '#ffe9b0', 'center', true);
  text('turn-based tactics on a drowning reef', 640, 238, 24, '#aee9ff', 'center');
  panel(340, 272, 600, 196);
  wrapText('Five tidepool heroes. Three missions. One rising sea. Every round the tide climbs ' +
    'and the low ground floods — amber tiles go under next, flooded tiles slow and sting ' +
    'anything that cannot swim. Out-position the brood, and the water itself.',
    372, 308, 536, 17, '#eaf4f2');
  text('Bram the Hermit Knight · Mira the Anemone Warden · Ula the Urchin Lancer', 640, 404, 15, '#ffd98a', 'center');
  text('Slink the Eel Skirmisher · Boro the Conch Cannoneer', 640, 428, 15, '#ffd98a', 'center');
  button(520, 496, 240, 58, '▶  Hold the reef', 'start', true, true);
  text('Mouse + keyboard · sound on for waves', 640, 592, 14, '#93b8c4', 'center');
}
function drawEnd() {
  ctx.fillStyle = 'rgba(6,16,30,.62)'; ctx.fillRect(0, 0, 1280, 720);
  panel(390, 196, 500, 300);
  if (G.won && G.mission === MISSIONS.length - 1) {
    text('🌅 THE REEF HOLDS', 640, 268, 40, '#ffe9b0', 'center', true);
    text('Old Manacle is swept out with the tide.', 640, 306, 17, '#bfe3da', 'center');
    text('Campaign complete in ' + G.round + ' rounds · ' + G.kills + ' foes swept away', 640, 336, 15, '#eaf4f2', 'center');
    text('★'.repeat(G.stars) + '☆'.repeat(3 - G.stars), 640, 384, 34, '#ffd98a', 'center', true);
    button(520, 416, 240, 52, '↻ Play again', 'restart', true, true);
  } else if (G.won) {
    text('MISSION WON', 640, 268, 42, '#ffe9b0', 'center', true);
    text(MISSIONS[G.mission].title + ' — cleared in ' + G.round + ' rounds', 640, 308, 16, '#bfe3da', 'center');
    text('★'.repeat(G.stars) + '☆'.repeat(3 - G.stars), 640, 360, 36, '#ffd98a', 'center', true);
    text('Heroes recover half their wounds. The sea does not.', 640, 396, 14, '#93b8c4', 'center');
    button(520, 416, 240, 52, '▶ Next mission', 'next', true, true);
  } else {
    text('THE TIDE TAKES ALL', 640, 268, 38, '#ff9a8a', 'center', true);
    text('The reef is lost on ' + MISSIONS[G.mission].title + '.', 640, 308, 16, '#bfe3da', 'center');
    text('Tip: amber tiles flood next round. Reef and rock stay dry longest.', 640, 344, 14, '#93b8c4', 'center');
    button(520, 416, 240, 52, '↻ Try again', 'retry', true, true);
  }
}
function drawBoard() {
  // move / target highlights under units
  const u = G.active;
  for (let s = 0; s <= W + H - 2; s++)
    for (let x = 0; x < W; x++) { const y = s - x; if (y >= 0 && y < H) drawTile(x, y); }
  if (u && u.team === 'hero' && !G.over) {
    if (G.mode === 'move' && G.reach)
      for (const k of G.reach.dist.keys()) {
        const [x, y] = k.split(',').map(Number);
        if (x === u.x && y === u.y) continue;
        highlight(x, y, 'rgba(70,170,255,.38)', 'rgba(160,225,255,.9)');
      }
    if (G.mode === 'attack')
      for (const v of attackable(u)) highlight(v.x, v.y, 'rgba(255,80,60,.35)', '#ff7a5a');
    if (G.mode === 'ability') {
      const ab = ABILITIES[CLASSES[u.kind].ability];
      if (ab.target === 'tile') {
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
          if (manhattan(u, { x, y }) <= ab.range) highlight(x, y, 'rgba(255,200,80,.25)', 'rgba(255,217,138,.8)');
      } else for (const v of abilityTargets(u)) highlight(v.x, v.y, 'rgba(255,200,80,.35)', '#ffd98a');
    }
  }
  if (hover && inBoard(hover.x, hover.y)) highlight(hover.x, hover.y, null, 'rgba(255,255,255,.85)');
  highlight(cursor.x, cursor.y, null, 'rgba(255,233,176,.55)');
  const sorted = G.units.filter(v => v.alive).sort((a, b) => (a.px + a.py) - (b.px + b.py));
  for (const v of sorted) drawUnit(v);
}
function draw() {
  buttons = [];
  ctx.save();
  if (shake > 0.2) ctx.translate((rnd() - 0.5) * shake, (rnd() - 0.5) * shake);
  if (screen === 'title') { drawTitle(); ctx.restore(); return; }
  drawBackdrop();
  // header
  text('🌊 TIDELINE', 28, 44, 30, '#ffe9b0', 'left', true);
  text('tactics on a drowning reef', 232, 44, 15, '#aee9ff');
  drawBoard();
  drawPanel();
  drawLog();
  // particles & floaters
  for (const p of particles) { ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill(); }
  ctx.globalAlpha = 1;
  for (const f of floaters) { ctx.globalAlpha = Math.min(1, f.life * 1.6);
    text(f.text, f.x, f.y, 17, f.color, 'center', true); }
  ctx.globalAlpha = 1;
  if (G.over) drawEnd();
  ctx.restore();
}
function tick(ts) {
  clock = ts / 1000;
  shake *= 0.88;
  particles = particles.filter(p => (p.life -= 0.022) > 0);
  for (const p of particles) { p.x += p.vx; p.y += p.vy; p.vy += 0.09; }
  floaters = floaters.filter(f => (f.life -= 0.014) > 0);
  for (const f of floaters) f.y -= 0.55;
  if (G) for (const u of G.units) { u.flash = Math.max(0, u.flash - 0.05); u.lunge = Math.max(0, u.lunge - 0.045); }
  draw();
  requestAnimationFrame(tick);
}

// ---------- procedural audio (WebAudio, no assets) -------------------------
let audioCtx = null, muted = false;
function ensureAudio() {
  if (audioCtx || muted) return;
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    // looping surf: filtered noise swelling like waves
    const len = audioCtx.sampleRate * 3, buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = audioCtx.createBufferSource(); src.buffer = buf; src.loop = true;
    const filt = audioCtx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 420;
    const gain = audioCtx.createGain(); gain.gain.value = 0.045;
    const lfo = audioCtx.createOscillator(); lfo.frequency.value = 0.11;
    const lfoGain = audioCtx.createGain(); lfoGain.gain.value = 0.03;
    lfo.connect(lfoGain); lfoGain.connect(gain.gain);
    src.connect(filt); filt.connect(gain); gain.connect(audioCtx.destination);
    src.start(); lfo.start();
  } catch (e) { /* audio is decoration; never break the game for it */ }
}
function sfx(kind) {
  if (muted || !audioCtx) return;
  const notes = { hit: [180, 0.09, 'square'], shoot: [620, 0.12, 'sawtooth'], heal: [880, 0.22, 'sine'],
    ability: [520, 0.2, 'triangle'], die: [120, 0.35, 'sawtooth'], move: [300, 0.06, 'sine'],
    turn: [740, 0.08, 'sine'], tide: [90, 0.7, 'sine'], win: [784, 0.5, 'triangle'], lose: [98, 0.8, 'sawtooth'] };
  const [freq, dur, type] = notes[kind] || notes.turn;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, audioCtx.currentTime);
  o.frequency.exponentialRampToValueAtTime(Math.max(40, freq * (kind === 'heal' || kind === 'win' ? 1.5 : 0.55)),
    audioCtx.currentTime + dur);
  g.gain.setValueAtTime(0.09, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
  o.connect(g); g.connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + dur);
}

// ---------- input ----------------------------------------------------------
function canvasPos(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * 1280 / r.width, y: (e.clientY - r.top) * 720 / r.height };
}
function heroTurn() { return screen === 'battle' && G && !G.over && !animating && !autoMode && G.active && G.active.team === 'hero'; }
function setMode(mode) {
  const u = G.active;
  if (mode === 'move') { if (u.moved) return; G.reach = reachable(u); }
  G.mode = G.mode === mode ? 'idle' : mode;
  G.forecast = null; sfx('turn');
}
function doButton(id) {
  ensureAudio();
  if (id === 'start') { screen = 'battle'; startMission(0); return; }
  if (id === 'restart') { screen = 'battle'; startMission(0); return; }
  if (id === 'retry') { startMission(G.mission); return; }
  if (id === 'next') {
    const hp = {}; for (const u of G.units) if (u.team === 'hero') hp[u.kind] = u.hp;
    startMission(G.mission + 1, hp); return;
  }
  if (id === 'mute') { muted = !muted; if (!muted) ensureAudio(); return; }
  if (!heroTurn()) return;
  if (id === 'wait') { log(G.active.name + ' waits, watching the water.'); endTurn(); }
  else setMode(id);
}
function clickTile(t) {
  if (!heroTurn() || !t) return;
  const u = G.active, v = unitAt(t.x, t.y);
  if (G.mode === 'move' && G.reach && G.reach.dist.has(key(t.x, t.y)) && !v) {
    const path = pathTo(G.reach, t.x, t.y);
    u.moved = true; G.mode = 'idle';
    animateMove(u, path, () => { if (u.acted) endTurn(); });
  } else if (G.mode === 'attack' && v && attackable(u).includes(v)) {
    u.acted = true; G.mode = 'idle'; G.forecast = null;
    strike(u, v, false);
    setTimeout(() => { if (!checkEnd() && u.moved) endTurn(); }, 500);
  } else if (G.mode === 'ability') {
    const ab = ABILITIES[CLASSES[u.kind].ability];
    if (ab.target === 'tile' && manhattan(u, t) <= ab.range) {
      G.mode = 'idle'; useAbility(u, t);
      setTimeout(() => { if (!checkEnd() && u.moved) endTurn(); }, 500);
    } else if (v && abilityTargets(u).includes(v)) {
      G.mode = 'idle'; useAbility(u, v);
      setTimeout(() => { if (!checkEnd() && u.moved) endTurn(); }, 500);
    }
  } else if (v === u && !u.moved) setMode('move');
}
cv.addEventListener('mousemove', e => {
  const p = canvasPos(e); hover = tileAt(p.x, p.y);
  if (hover) cursor = hover;
  if (heroTurn() && G.mode === 'attack' && hover) {
    const v = unitAt(hover.x, hover.y);
    G.forecast = v && attackable(G.active).includes(v)
      ? { ...forecast(G.active, v), att: G.active, def: v } : null;
  }
});
cv.addEventListener('click', e => {
  ensureAudio();
  const p = canvasPos(e);
  for (const b of buttons) if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { doButton(b.id); return; }
  clickTile(tileAt(p.x, p.y));
});
window.addEventListener('keydown', e => {
  ensureAudio();
  if (screen === 'title' && (e.key === 'Enter' || e.key === ' ')) { doButton('start'); return; }
  if (G && G.over && e.key === 'Enter') { doButton(G.won && G.mission < 2 ? 'next' : G.won ? 'restart' : 'retry'); return; }
  const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (dirs[e.key]) { cursor = { x: clamp(cursor.x + dirs[e.key][0], 0, W - 1), y: clamp(cursor.y + dirs[e.key][1], 0, H - 1) }; hover = cursor; e.preventDefault(); }
  else if (e.key === 'Enter') clickTile(cursor);
  else if (e.key === ' ') { if (heroTurn()) doButton('wait'); e.preventDefault(); }
  else if (e.key === 'Escape' && G) { G.mode = 'idle'; G.forecast = null; }
  else if (e.key === 'm' || e.key === 'M') { if (heroTurn()) setMode('move'); }
  else if (e.key === 'a' || e.key === 'A') { if (heroTurn()) setMode('attack'); }
  else if (e.key === 'q' || e.key === 'Q') { if (heroTurn() && !G.active.acted && G.active.cd === 0) setMode('ability'); }
});

// ---------- screenshot presets & auto-play test hook -----------------------
// ?shot=1..4 stages a real mid-battle moment (same code paths as play) so
// screenshots show the actual game. ?auto=1 lets the AI play both sides to
// prove a full battle terminates; the result lands in document.title.
function stageShot(n) {
  srand(4242 + n); screen = 'battle'; muted = true;
  if (n === 1) {           // cover: round 3, tide in the pools, attack forecast up
    startMission(0); G.round = 3; G.tide = 0; G.tideClock = 1;
    const move = (kind, x, y, hp) => { const u = G.units.find(v => v.kind === kind);
      u.x = u.px = x; u.y = u.py = y; if (hp) u.hp = hp; return u; };
    move('knight', 5, 4, 21); move('warden', 4, 6); move('lancer', 6, 5, 15);
    move('eel', 5, 3); move('cannoneer', 3, 6);
    move('brute', 7, 3, 22); move('snapper', 6, 4, 12); move('spitter', 8, 5);
    const dead = G.units.filter(v => v.kind === 'skipper'); dead[0].alive = false; G.kills = 1;
    G.active = G.units.find(v => v.kind === 'knight');
    G.queue = G.units.filter(v => v.alive && v !== G.active)
      .sort((a, b) => CLASSES[b.kind].spd - CLASSES[a.kind].spd);
    G.mode = 'attack';
    const def = G.units.find(v => v.kind === 'snapper');
    G.forecast = { ...forecast(G.active, def), att: G.active, def };
    hover = { x: def.x, y: def.y }; cursor = hover;
    log('Bram holds the sand as the pools fill.', '#ffd98a');
  } else if (n === 2) {    // movement range + amber flood warning, mission 2
    startMission(1); G.round = 4; G.tide = 0; G.tideClock = 1;
    const eel = G.units.find(v => v.kind === 'eel');
    eel.x = eel.px = 4; eel.y = eel.py = 4;
    G.active = eel; G.mode = 'move'; G.reach = reachable(eel);
    G.queue = G.units.filter(v => v.alive && v !== eel)
      .sort((a, b) => CLASSES[b.kind].spd - CLASSES[a.kind].spd);
    log('Slink owns the channels. Amber kelp floods next round!', '#8fd0ff');
  } else if (n === 3) {    // boss mission, mortar targeting over the brood
    startMission(2); G.round = 5; G.tide = 1; G.tideClock = 0;
    const move = (kind, x, y, hp) => { const u = G.units.find(v => v.kind === kind);
      u.x = u.px = x; u.y = u.py = y; if (hp) u.hp = hp; return u; };
    move('knight', 5, 5, 18); move('warden', 4, 6, 13); move('lancer', 6, 4, 14);
    move('eel', 5, 3); const can = move('cannoneer', 3, 5);
    move('boss', 7, 3, 44); move('brute', 6, 5, 19);
    G.active = can; G.mode = 'ability';
    G.queue = G.units.filter(v => v.alive && v !== can)
      .sort((a, b) => CLASSES[b.kind].spd - CLASSES[a.kind].spd);
    hover = { x: 7, y: 3 }; cursor = hover;
    log('Boro sights a mortar shell on Old Manacle…', '#ffd98a');
  } else {                 // victory screen over the flooded reef
    startMission(0); G.round = 6; G.tide = 2; G.kills = 6;
    for (const v of G.units) if (v.team === 'foe') v.alive = false;
    G.units.find(v => v.kind === 'knight').hp = 19;
    checkEnd();
  }
}
function boot() {
  srand(20261214);
  const shot = params.get('shot');
  if (shot) stageShot(Number(shot));
  else if (params.get('auto')) {
    autoMode = true; muted = true; screen = 'battle';
    srand(Number(params.get('seed') || 7));
    startMission(Number(params.get('mission') || 0));
  } else { screen = 'title'; startMission(0); screen = 'title'; }
  requestAnimationFrame(tick);
}
window.__tideline = { get state() { return G; }, startMission, CLASSES, MISSIONS };
boot();
