// Gemeinsame Spiellogik: wird vom Server (require) UND vom Browser (<script>) benutzt.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TankGame = factory();
})(this, function () {
'use strict';

const C = {
  TILE: 50, PS: 30, SPEED: 2, BSPEED: 6, SHOT_CD: 600, MAX_HP: 90, DMG: 30, LIVES: 10, RESPAWN: 1500, RESTART: 8000,
  MINE_CD: 7000, MINE_FUSE: 3500, MINE_DMG: 30, MAX_BOUNCES: 3, B_LOSS: 0.12, B_DMG: 0.5, OWN_ARM: 24,
  RAPID_MS: 5000, RAPID_F: 0.5, EFFECT_MS: 5000, ITEM_LIFE: 20000,
  SPIKE_CYCLE: 3000, SPIKE_ON: 900, LASER_CYCLE: 4000, LASER_ON: 2200,
  COLORS: ['#3f9b4a', '#2f6fe0', '#d62828', '#f4d03f', '#8e44ad', '#f57c00', '#00bcd4', '#ff5fa8', '#1c1c1c', '#f2f2f2', '#7b4a22', '#a3e635']
};
const MAP_ROWS = [
  "111111111111111111111111", "100000100000000001000001", "101110101110011101011101", "101000000010010000000101",
  "100010111000000111010001", "111010000011110000010111", "100000110000000011000001", "101011000110011000110101",
  "101011000110011000110101", "100000110000000011000001", "111010000011110000010111", "100010111000000111010001",
  "101000000010010000000101", "101110101110011101011101", "100000100000000001000001", "111111111111111111111111"
];
const NAMES = { rapid: 'Schnellfeuer', health: 'Lebenspunkte voll', shield: 'Energieschild (2 Treffer)', speed: 'Speed-Boost',
  cloak: 'Tarnmodus', teleport: 'Teleport', reflect: '🪞 Reflexionsschild', repair: '👼 Notfallreparatur +2 Leben',
  golden: '🔸 Goldene Patrone', overheat: '🔥 Überhitzung!', control: '🌀 Kontrollverlust!' };
const W_NORMAL = { rapid: 8, health: 8, shield: 8, speed: 8, cloak: 6, teleport: 5, reflect: 6, repair: 1, golden: 1 };
const W_SPECIAL = { golden: 3, repair: 3, overheat: 2, control: 2 };

const noInput = () => ({ up: false, down: false, left: false, right: false });
const pickW = w => {
  const e = Object.entries(w);
  let r = Math.random() * e.reduce((a, [, v]) => a + v, 0);
  for (const [k, v] of e) { r -= v; if (r < 0) return k; }
  return e[0][0];
};
const overlap = (x, y, s, l) => x < (l.c + 1) * C.TILE && x + s > l.c * C.TILE && y < (l.r + 1) * C.TILE && y + s > l.r * C.TILE;

class Game {
  constructor(o = {}) {
    this.chaos = !!o.chaos;
    this.onFx = o.onFx || (() => {});
    this.onMap = o.onMap || (() => {});
    this.map = MAP_ROWS.map(r => r.split('').map(Number));
    this.rows = this.map.length; this.cols = this.map[0].length;
    this.players = {}; this.bullets = []; this.mines = []; this.items = []; this.traps = []; this.lasers = [];
    this.nextId = 1; this.lastRoll = 0; this.matchOver = false; this.winner = null; this.restartAt = 0;
    this.buildArena();
  }

  fx(type, x, y, extra) { this.onFx(Object.assign({ type, x, y }, extra)); }
  fxP(type, p) { this.fx(type, p.x + 15, p.y + 15, { color: p.color }); }
  count() { return Object.keys(this.players).length; }

  // ---------- Arena ----------
  setChaos(flag) { this.chaos = !!flag; this.buildArena(); this.onMap(); }

  buildArena() {
    this.theme = ['concrete', 'desert', 'jungle'][Math.floor(Math.random() * 3)];   // nur Optik
    const m = this.map;
    for (const row of m) for (let c = 0; c < row.length; c++) if (row[c] >= 2) row[c] = 0;
    this.traps = []; this.lasers = [];
    const free = [];
    for (let r = 1; r < this.rows - 1; r++) for (let c = 1; c < this.cols - 1; c++) if (m[r][c] === 0) free.push([r, c]);
    const take = () => free.splice(Math.floor(Math.random() * free.length), 1)[0];
    for (let i = 0; i < (this.chaos ? 22 : 18); i++) { const [r, c] = take(); m[r][c] = 2; }
    if (!this.chaos) return;

    // Laserschranken: Feld, das links+rechts ODER oben+unten von festen Wänden begrenzt wird
    const cand = free.filter(([r, c]) => (m[r][c - 1] === 1 && m[r][c + 1] === 1) !== (m[r - 1][c] === 1 && m[r + 1][c] === 1));
    while (this.lasers.length < 3 && cand.length) {
      const [r, c] = cand.splice(Math.floor(Math.random() * cand.length), 1)[0];
      if (this.lasers.some(l => Math.abs(l.r - r) + Math.abs(l.c - c) < 4)) continue;
      this.lasers.push({ r, c, d: m[r][c - 1] === 1 && m[r][c + 1] === 1 ? 'h' : 'v', ph: Math.floor(Math.random() * C.LASER_CYCLE), on: false });
    }
    // Stachelfallen
    const spots = free.filter(([r, c]) => m[r][c] === 0 && !this.lasers.some(l => l.r === r && l.c === c));
    for (let i = 0; i < 8 && spots.length; i++) {
      const [r, c] = spots.splice(Math.floor(Math.random() * spots.length), 1)[0];
      this.traps.push({ r, c, ph: Math.floor(Math.random() * C.SPIKE_CYCLE), active: false, warn: false, hit: {} });
    }
  }

  blockedTile(r, c) { return this.lasers.some(l => l.r === r && l.c === c) || this.traps.some(t => t.r === r && t.c === c); }

  solid(x, y, s) {
    for (const [cx, cy] of [[x, y], [x + s, y], [x, y + s], [x + s, y + s]]) {
      const col = Math.floor(cx / C.TILE), row = Math.floor(cy / C.TILE);
      if (!this.map[row] || this.map[row][col] !== 0) return true;
    }
    return false;
  }

  damageWall(x, y) {
    for (const [cx, cy] of [[x, y], [x + 8, y], [x, y + 8], [x + 8, y + 8]]) {
      const col = Math.floor(cx / C.TILE), row = Math.floor(cy / C.TILE), v = this.map[row] && this.map[row][col];
      if (v === 0) continue;
      if (!(v >= 2)) return false;
      this.map[row][col] = v >= 4 ? 0 : v + 1;
      this.fx('spark', col * C.TILE + 25, row * C.TILE + 25);
      this.onMap();
      return true;
    }
    return false;
  }

  freeSpawn() {
    for (let a = 0; a < 300; a++) {
      const c = 1 + Math.floor(Math.random() * (this.cols - 2)), r = 1 + Math.floor(Math.random() * (this.rows - 2));
      if (this.map[r][c] !== 0 || this.blockedTile(r, c)) continue;
      const x = c * C.TILE + 10, y = r * C.TILE + 10, minD = a < 150 ? 220 : 50;
      if (!Object.values(this.players).some(p => p.alive && Math.hypot(p.x - x, p.y - y) < minD)) return { x, y };
    }
    return { x: 60, y: 60 };
  }

  // ---------- Spieler ----------
  resetPlayer(p) {
    Object.assign(p, { hp: C.MAX_HP, lives: C.LIVES, score: 0, kills: 0, alive: true, respawnAt: 0, dir: 'right', inputs: noInput() });
    this.clearBuffs(p);
  }
  clearBuffs(p) {
    Object.assign(p, { golden: false, shield: 0, reflect: 0, rapidUntil: 0, speedUntil: 0, cloakUntil: 0, overheatUntil: 0, invertUntil: 0 });
  }
  addPlayer(id, o) {
    const s = this.freeSpawn();
    const p = { id, name: String(o.name || 'Spieler').trim().substring(0, 12) || 'Spieler', color: o.color || C.COLORS[0],
      bot: !!o.bot, x: s.x, y: s.y, lastShot: 0, lastMine: 0, mv: null, turnAt: 0, stuck: 0, px: -1, py: -1 };
    this.resetPlayer(p);
    this.players[id] = p;
    this.fxP('spawn', p);
    return p;
  }
  removePlayer(id, now) {
    delete this.players[id];
    this.bullets = this.bullets.filter(b => b.owner !== id);
    this.checkEnd(now);
  }
  setInput(id, d) {
    const p = this.players[id];
    if (!p || !p.alive || this.matchOver || !d) return;
    p.inputs = { up: !!d.up, down: !!d.down, left: !!d.left, right: !!d.right };
  }
  ready(p) { return p && p.alive && !p.respawnAt && !this.matchOver; }

  shoot(id, now) {
    const p = this.players[id];
    if (!this.ready(p) || now < p.overheatUntil) return;
    if (now - p.lastShot < (now < p.rapidUntil ? C.SHOT_CD * C.RAPID_F : C.SHOT_CD)) return;
    p.lastShot = now;
    const g = p.golden; p.golden = false;
    const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[p.dir];
    this.bullets.push({ owner: id, x: p.x + C.PS / 2 - 4, y: p.y + C.PS / 2 - 4, vx: v[0] * C.BSPEED, vy: v[1] * C.BSPEED,
      golden: g, dmg: g ? C.MAX_HP : C.DMG, bounces: 0, maxB: C.MAX_BOUNCES, age: 0 });
  }

  mine(id, now) {
    const p = this.players[id];
    if (!this.ready(p) || now - p.lastMine < C.MINE_CD) return;
    p.lastMine = now;
    this.mines.push({ x: Math.floor((p.x + 15) / C.TILE) * C.TILE + 25, y: Math.floor((p.y + 15) / C.TILE) * C.TILE + 25, at: now + C.MINE_FUSE, owner: id });
  }

  hurt(p, dmg, shooter, now, ignoreShield) {
    if (!ignoreShield && p.shield > 0) { p.shield--; this.fx('pickup', p.x + 15, p.y + 15, { item: 'shield' }); return; }
    p.hp -= dmg;
    if (p.hp <= 0) this.kill(p, shooter, now);
  }

  kill(p, shooter, now) {
    p.hp = 0; p.lives -= 1;
    this.clearBuffs(p);
    if (shooter && shooter !== p) { shooter.score++; shooter.kills++; }
    this.fxP('explode', p);
    if (p.lives > 0) { const s = this.freeSpawn(); p.x = s.x; p.y = s.y; p.respawnAt = now + C.RESPAWN; }
    else { p.alive = false; p.inputs = noInput(); }
    this.checkEnd(now);
  }

  checkEnd(now) {
    if (this.matchOver) return;
    const all = Object.values(this.players);
    if (all.length < 2) return;
    const alive = all.filter(p => p.alive);
    if (alive.length <= 1) {
      this.matchOver = true;
      this.winner = alive.length ? alive[0].name : null;
      this.restartAt = (now || Date.now()) + C.RESTART;
      for (const p of all) p.inputs = noInput();
    }
  }

  newRound(now) {
    this.bullets = []; this.mines = []; this.items = [];
    this.matchOver = false; this.winner = null;
    this.buildArena();
    this.onMap();
    const all = Object.values(this.players);
    for (const p of all) p.alive = false;
    for (const p of all) {
      const s = this.freeSpawn();
      this.resetPlayer(p);
      p.x = s.x; p.y = s.y;
      this.fxP('spawn', p);
    }
  }

  // ---------- Power-Ups ----------
  rollItem(now) {
    if (this.items.length >= (this.chaos ? 4 : 3) || !Object.values(this.players).some(p => p.alive)) return;
    if (Math.random() > (this.chaos ? 0.11 : 0.08)) return;
    const special = Math.random() < (this.chaos ? 0.3 : 0.15);
    if (special && this.items.some(i => i.special)) return;
    const type = pickW(special ? W_SPECIAL : W_NORMAL);
    for (let a = 0; a < 100; a++) {
      const c = 1 + Math.floor(Math.random() * (this.cols - 2)), r = 1 + Math.floor(Math.random() * (this.rows - 2));
      if (this.map[r][c] !== 0 || this.blockedTile(r, c)) continue;
      const x = c * C.TILE + 25, y = r * C.TILE + 25;
      if (Object.values(this.players).some(p => p.alive && Math.hypot(p.x + 15 - x, p.y + 15 - y) < 90)) continue;
      if (this.items.some(i => Math.hypot(i.x - x, i.y - y) < 60)) continue;
      const life = C.ITEM_LIFE * (special ? 2 : 1);
      this.items.push({ id: this.nextId++, type, special, x, y, expiresAt: now + life });
      this.fx('itemSpawn', x, y, { item: type });
      return;
    }
  }

  applyPowerup(p, type, now) {
    this.fx('label', p.x + 15, p.y - 30, { text: NAMES[type] || type, color: '#ffd24a' });
    if (type === 'rapid') p.rapidUntil = now + C.RAPID_MS;
    if (type === 'health') p.hp = C.MAX_HP;
    if (type === 'golden') p.golden = true;
    if (type === 'shield') p.shield = 2;
    if (type === 'reflect') p.reflect = 1;
    if (type === 'speed') p.speedUntil = now + C.EFFECT_MS;
    if (type === 'cloak') p.cloakUntil = now + C.EFFECT_MS;
    if (type === 'overheat') p.overheatUntil = now + C.EFFECT_MS;
    if (type === 'control') p.invertUntil = now + C.EFFECT_MS;
    if (type === 'repair') { p.lives = Math.min(C.LIVES, p.lives + 2); this.fx('heal', p.x + 15, p.y + 15); }
    if (type === 'teleport') { this.fxP('spawn', p); const s = this.freeSpawn(); p.x = s.x; p.y = s.y; this.fxP('spawn', p); }
  }

  updateItems(now) {
    if (now - this.lastRoll >= 1000) { this.lastRoll = now; this.rollItem(now); }
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (now >= it.expiresAt) { this.items.splice(i, 1); continue; }
      for (const p of Object.values(this.players)) {
        if (!p.alive || p.respawnAt || Math.hypot(p.x + 15 - it.x, p.y + 15 - it.y) > 26) continue;
        if (it.type === 'health' && p.hp >= C.MAX_HP) continue;
        this.applyPowerup(p, it.type, now);
        this.fx('pickup', it.x, it.y, { item: it.type });
        this.items.splice(i, 1);
        break;
      }
    }
  }

  // ---------- Fallen (Chaos-Modus) ----------
  updateHazards(now) {
    for (const l of this.lasers) {
      let want = (now + l.ph) % C.LASER_CYCLE < C.LASER_ON;
      if (want && !l.on && Object.values(this.players).some(p => p.alive && overlap(p.x, p.y, C.PS, l))) want = false;
      l.on = want;
    }
    for (const t of this.traps) {
      const pos = (now + t.ph) % C.SPIKE_CYCLE;
      t.active = pos < C.SPIKE_ON;
      t.warn = !t.active && pos > C.SPIKE_CYCLE - 600;
      if (!t.active) { t.hit = {}; continue; }
      for (const p of Object.values(this.players)) {
        if (!p.alive || p.respawnAt || t.hit[p.id]) continue;
        if (Math.floor((p.x + 15) / C.TILE) !== t.c || Math.floor((p.y + 15) / C.TILE) !== t.r) continue;
        t.hit[p.id] = 1;
        this.fx('spark', p.x + 15, p.y + 15);
        this.hurt(p, C.DMG, null, now);
      }
    }
  }

  // Geschlossener Laser blockiert; mit Energieschild kommt man durch (Schild geht dabei kaputt)
  laserOk(p, nx, ny) {
    for (const l of this.lasers) {
      if (!l.on || !overlap(nx, ny, C.PS, l) || overlap(p.x, p.y, C.PS, l)) continue;
      if (p.shield > 0) { p.shield = 0; this.fx('pickup', p.x + 15, p.y + 15, { item: 'shield' }); continue; }
      return false;
    }
    return true;
  }

  // ---------- Tick ----------
  tick(now) {
    if (this.matchOver) {
      this.bullets = []; this.mines = [];
      if (now >= this.restartAt) this.newRound(now);
      return;
    }
    this.updateHazards(now);
    for (const p of Object.values(this.players)) {
      if (!p.alive) continue;
      if (p.respawnAt) {
        if (now >= p.respawnAt) { p.respawnAt = 0; p.hp = C.MAX_HP; this.fxP('spawn', p); }
        continue;
      }
      if (p.bot) { this.think(p, now); if (Math.random() < 0.004) this.mine(p.id, now); }
      let spd = C.SPEED;
      if (now < p.speedUntil) spd *= 1.6;
      if (now < p.overheatUntil) spd *= 0.5;
      const i = now < p.invertUntil
        ? { up: p.inputs.down, down: p.inputs.up, left: p.inputs.right, right: p.inputs.left } : p.inputs;
      let nx = p.x, ny = p.y;
      if (i.up) { ny -= spd; p.dir = 'up'; }
      if (i.down) { ny += spd; p.dir = 'down'; }
      if (i.left) { nx -= spd; p.dir = 'left'; }
      if (i.right) { nx += spd; p.dir = 'right'; }
      if (!this.solid(nx, p.y, C.PS) && this.laserOk(p, nx, p.y)) p.x = nx;
      if (!this.solid(p.x, ny, C.PS) && this.laserOk(p, p.x, ny)) p.y = ny;
    }
    this.updateItems(now);
    this.updateMines(now);
    this.updateBullets(now);
  }

  updateMines(now) {
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      if (now < m.at) continue;
      this.mines.splice(i, 1);
      this.fx('explode', m.x, m.y);
      for (const p of Object.values(this.players)) {
        if (!p.alive || p.respawnAt) continue;
        if (Math.abs(p.x + 15 - m.x) <= C.TILE * 1.5 && Math.abs(p.y + 15 - m.y) <= C.TILE * 1.5)
          this.hurt(p, C.MINE_DMG, this.players[m.owner], now, true);
      }
      let changed = false;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const r = Math.floor(m.y / C.TILE) + dr, c = Math.floor(m.x / C.TILE) + dc;
        if (this.map[r] && this.map[r][c] >= 2) { this.map[r][c] = 0; changed = true; }
      }
      if (changed) this.onMap();
    }
  }

  bounce(b) {
    const ox = b.x - b.vx, oy = b.y - b.vy;
    let flipped = false;
    if (this.solid(b.x, oy, 8)) { b.vx = -b.vx; flipped = true; }
    if (this.solid(ox, b.y, 8)) { b.vy = -b.vy; flipped = true; }
    if (!flipped) { b.vx = -b.vx; b.vy = -b.vy; }
    b.x = ox; b.y = oy;
    b.vx *= 1 - C.B_LOSS; b.vy *= 1 - C.B_LOSS;
    b.bounces++;
  }

  updateBullets(now) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx; b.y += b.vy; b.age++;
      if (this.lasers.some(l => l.on && overlap(b.x, b.y, 8, l))) {   // Laser zerstört jede Kugel, auch die goldene
        this.fx('spark', b.x + 4, b.y + 4); this.bullets.splice(i, 1); continue;
      }
      if (this.solid(b.x, b.y, 8)) {
        this.fx('spark', b.x + 4, b.y + 4);
        if (this.damageWall(b.x, b.y) || b.bounces >= b.maxB) { this.bullets.splice(i, 1); continue; }
        this.bounce(b);
        continue;
      }
      let hit = false;
      for (const p of Object.values(this.players)) {
        if (p.id === b.owner && (b.bounces === 0 || b.age < C.OWN_ARM)) continue;
        if (!p.alive || p.respawnAt) continue;
        if (!(b.x < p.x + C.PS && b.x + 8 > p.x && b.y < p.y + C.PS && b.y + 8 > p.y)) continue;
        if (p.reflect > 0) {
          p.reflect--;
          b.vx = -b.vx; b.vy = -b.vy; b.owner = p.id; b.age = 0; b.bounces = Math.max(b.bounces, 1);
          b.x += b.vx * 5; b.y += b.vy * 5; b.keep = true;
          this.fx('pickup', p.x + 15, p.y + 15, { item: 'reflect' });
        } else {
          this.fx('spark', b.x + 4, b.y + 4);
          this.hurt(p, b.bounces > 0 && !b.golden ? Math.ceil(b.dmg * C.B_DMG) : b.dmg, this.players[b.owner], now);
        }
        hit = true;
        break;
      }
      if (hit && !b.keep) this.bullets.splice(i, 1);
      b.keep = false;
    }
  }

  // ---------- Bot-KI ----------
  lineClear(a, t) {
    const ax = a.x + 15, ay = a.y + 15, tx = t.x + 15, ty = t.y + 15;
    const n = Math.ceil(Math.hypot(tx - ax, ty - ay) / 10);
    for (let k = 1; k < n; k++) {
      const row = Math.floor((ay + (ty - ay) * k / n) / C.TILE), col = Math.floor((ax + (tx - ax) * k / n) / C.TILE);
      if (!this.map[row] || this.map[row][col] !== 0) return false;
    }
    return true;
  }

  think(b, now) {
    const I = noInput();
    const foes = Object.values(this.players).filter(o => o !== b && o.alive && !o.respawnAt);
    if (!foes.length) { b.inputs = I; return; }
    let t = foes[0], bd = Infinity;
    for (const o of foes) { const d = Math.hypot(o.x - b.x, o.y - b.y); if (d < bd) { bd = d; t = o; } }
    const dx = t.x - b.x, dy = t.y - b.y;
    let face = null;
    if (bd < 600 && this.lineClear(b, t)) {
      if (Math.abs(dy) < 14) face = dx > 0 ? 'right' : 'left';
      else if (Math.abs(dx) < 14) face = dy > 0 ? 'down' : 'up';
    }
    if (face) {
      b.dir = face; b.inputs = I; b.mv = null;
      if (now - b.lastShot > (now < b.rapidUntil ? 0.5 : 1) * (800 + Math.random() * 500)) this.shoot(b.id, now);
      return;
    }
    let goal = t, gd = 300;
    for (const it of this.items) {
      const d = Math.hypot(it.x - b.x - 15, it.y - b.y - 15);
      if (d < gd && (it.type !== 'health' || b.hp < C.MAX_HP)) { gd = d; goal = { x: it.x - 15, y: it.y - 15 }; }
    }
    const mx = goal.x - b.x, my = goal.y - b.y;
    b.stuck = (b.mv && b.x === b.px && b.y === b.py) ? b.stuck + 1 : 0;
    b.px = b.x; b.py = b.y;
    if (!b.mv || now > b.turnAt || b.stuck > 2) {
      const horiz = Math.abs(mx) > Math.abs(my);
      let pick;
      if (Math.random() < 0.65) {
        const along = Math.random() < 0.6 ? horiz : !horiz;
        pick = along ? (mx > 0 ? 'right' : 'left') : (my > 0 ? 'down' : 'up');
      } else pick = ['up', 'down', 'left', 'right'][Math.floor(Math.random() * 4)];
      b.mv = pick; b.turnAt = now + 400 + Math.random() * 1100; b.stuck = 0;
    }
    I[b.mv] = true;
    b.inputs = I;
  }

  // ---------- Zustand für die Anzeige ----------
  snapshot(now) {
    const players = {};
    for (const id in this.players) {
      const p = this.players[id];
      players[id] = {
        x: p.x, y: p.y, name: p.name, color: p.color, hp: p.hp, lives: p.lives, kills: p.kills, alive: p.alive, dir: p.dir,
        golden: p.golden, shield: p.shield, reflect: p.reflect,
        mineIn: Math.max(0, p.lastMine + C.MINE_CD - now),
        rapidIn: Math.max(0, p.rapidUntil - now), speedIn: Math.max(0, p.speedUntil - now),
        cloakIn: Math.max(0, p.cloakUntil - now), overheatIn: Math.max(0, p.overheatUntil - now),
        invertIn: Math.max(0, p.invertUntil - now),
        respawnIn: p.respawnAt ? Math.max(0, p.respawnAt - now) : 0
      };
    }
    return {
      players, bullets: this.bullets, chaos: this.chaos,
      mines: this.mines.map(m => ({ x: m.x, y: m.y, ttl: m.at - now })),
      items: this.items.map(i => ({ id: i.id, type: i.type, special: i.special, x: i.x, y: i.y, ttl: i.expiresAt - now })),
      traps: this.traps.map(t => ({ r: t.r, c: t.c, active: t.active, warn: t.warn })),
      lasers: this.lasers.map(l => ({ r: l.r, c: l.c, d: l.d, on: l.on })),
      matchOver: this.matchOver, winner: this.winner, theme: this.theme
    };
  }
}

return { Game, C };
});
