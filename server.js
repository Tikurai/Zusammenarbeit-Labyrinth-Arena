const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

// ===================== EINSTELLUNGEN =====================
const TILE_SIZE = 50;
const PLAYER_SIZE = 30;
const PLAYER_SPEED = 2;
const BULLET_SPEED = 6;
const SHOT_COOLDOWN = 600;

const MAX_HP = 90;
const BULLET_DAMAGE = 30;      // 3 Treffer
const START_LIVES = 10;
const RESPAWN_DELAY = 1500;
const ROUND_RESTART_DELAY = 8000;

// Abpraller
const BULLET_BOUNCES = 1;      // normale Kugel: 1x abprallen, beim 2. Kontakt weg
const GOLDEN_BOUNCES = 2;      // goldene Kugel: 2x abprallen
const OWN_BULLETS_HURT = true; // abgeprallte Kugeln können den Schützen treffen (false = nie)
const OWN_ARM_TICKS = 24;      // so lange (in Ticks) ist die eigene Kugel für einen selbst harmlos

// Power-Ups
const RAPID_DURATION = 5000;   // Schnellfeuer in ms
const RAPID_FACTOR = 0.5;      // 0.5 = doppelt so schnell schießen
const HEALTH_ONLY_WHEN_HURT = true; // Health-Pack nur einsammelbar, wenn man verletzt ist
const POWERUPS = {
    spawnChance: 0.08,         // Chance pro Würfelwurf
    checkEvery: 1000,          // alle x ms wird gewürfelt (0.08 pro Sekunde = ca. alle 12 s ein Item)
    maxOnMap: 3,               // höchstens so viele Items gleichzeitig
    lifetime: 20000,           // Item verschwindet nach x ms wieder
    weights: { rapid: 10, health: 10, golden: 3 }   // Verhältnis der Typen, golden am seltensten
};

// Diese Liste MUSS identisch zur Farbliste in der index.html sein
const COLORS = [
    '#3f9b4a', '#2f6fe0', '#d62828', '#f4d03f',
    '#8e44ad', '#f57c00', '#00bcd4', '#ff5fa8',
    '#1c1c1c', '#f2f2f2', '#7b4a22', '#a3e635'
];

// Karte 24 x 16 Felder (muss identisch zur index.html sein)
const MAP = [
    "111111111111111111111111",
    "100000100000000001000001",
    "101110101110011101011101",
    "101000000010010000000101",
    "100010111000000111010001",
    "111010000011110000010111",
    "100000110000000011000001",
    "101011000110011000110101",
    "101011000110011000110101",
    "100000110000000011000001",
    "111010000011110000010111",
    "100010111000000111010001",
    "101000000010010000000101",
    "101110101110011101011101",
    "100000100000000001000001",
    "111111111111111111111111"
].map(row => row.split('').map(Number));

const ROWS = MAP.length;
const COLS = MAP[0].length;

let players = {};
let bullets = [];
let items = [];
let nextItemId = 1;
let lastItemRoll = 0;
let matchOver = false;
let matchWinner = null;

function noInput() {
    return { up: false, down: false, left: false, right: false };
}

function joinedPlayers() {
    return Object.values(players).filter(p => p.joined);
}

function fx(type, p) {
    io.emit('fx', {
        type,
        x: p.x + PLAYER_SIZE / 2,
        y: p.y + PLAYER_SIZE / 2,
        color: p.color
    });
}

function fxAt(type, x, y, item) {
    io.emit('fx', { type, x, y, item });
}

// Sucht einen freien Startpunkt, zuerst mit Abstand zu anderen Panzern
function getFreeSpawn() {
    for (let attempt = 0; attempt < 300; attempt++) {
        const col = 1 + Math.floor(Math.random() * (COLS - 2));
        const row = 1 + Math.floor(Math.random() * (ROWS - 2));

        if (MAP[row][col] !== 0) continue;

        const x = col * TILE_SIZE + 10;
        const y = row * TILE_SIZE + 10;
        const minDist = attempt < 150 ? 220 : 50;

        const occupied = Object.values(players).some(p => {
            if (!p.alive) return false;
            return Math.hypot(p.x - x, p.y - y) < minDist;
        });

        if (!occupied) return { x, y };
    }

    return { x: 60, y: 60 };
}

function hitsWall(x, y, size) {
    const corners = [
        { x, y },
        { x: x + size, y },
        { x, y: y + size },
        { x: x + size, y: y + size }
    ];

    for (const c of corners) {
        const col = Math.floor(c.x / TILE_SIZE);
        const row = Math.floor(c.y / TILE_SIZE);

        if (!MAP[row] || MAP[row][col] !== 0) return true;
    }

    return false;
}

function createPlayer() {
    return {
        x: 0,
        y: 0,
        name: 'Spieler',
        color: COLORS[0],
        hp: MAX_HP,
        lives: START_LIVES,
        score: 0,
        kills: 0,
        alive: false,       // alive = noch im Match (hat Leben übrig)
        joined: false,
        respawnAt: 0,       // > 0 = wartet auf Respawn
        golden: false,      // nächster Schuss ist ein Goldener Schuss
        rapidUntil: 0,      // Schnellfeuer aktiv bis (Zeitstempel)
        dir: 'right',
        inputs: noInput(),
        lastShot: 0
    };
}

function clearBuffs(p) {
    p.golden = false;
    p.rapidUntil = 0;
}

io.on('connection', socket => {
    players[socket.id] = createPlayer();

    console.log('Spieler verbunden:', socket.id);

    socket.emit('initMap', {
        map: MAP,
        tileSize: TILE_SIZE,
        playerSize: PLAYER_SIZE,
        maxHp: MAX_HP
    });

    socket.emit('playerReady');

    socket.on('setProfile', (data, callback) => {
        const p = players[socket.id];

        if (!p || !data) return;

        if (!p.joined) {
            p.name = String(data.name || 'Spieler')
                .trim()
                .substring(0, 12) || 'Spieler';

            if (COLORS.includes(data.color)) {
                p.color = data.color;
            }

            const spawn = getFreeSpawn();
            p.x = spawn.x;
            p.y = spawn.y;
            p.hp = MAX_HP;
            p.lives = START_LIVES;
            p.score = 0;
            p.kills = 0;
            p.dir = 'right';
            p.inputs = noInput();
            p.respawnAt = 0;
            clearBuffs(p);
            p.alive = true;
            p.joined = true;

            fx('spawn', p);
            console.log('Spieler beigetreten:', p.name, p.color);
        }

        if (typeof callback === 'function') {
            callback({ success: true });
        }
    });

    socket.on('input', data => {
        const p = players[socket.id];

        if (!p || !p.alive || matchOver || !data) return;

        p.inputs = {
            up: !!data.up,
            down: !!data.down,
            left: !!data.left,
            right: !!data.right
        };
    });

    socket.on('shoot', () => {
        const p = players[socket.id];

        if (!p || !p.alive || p.respawnAt || matchOver) return;

        const now = Date.now();
        const cooldown = now < p.rapidUntil ? SHOT_COOLDOWN * RAPID_FACTOR : SHOT_COOLDOWN;
        if (now - p.lastShot < cooldown) return;

        p.lastShot = now;

        const golden = p.golden;
        p.golden = false;   // der Goldene Schuss gilt nur für diesen einen Schuss

        let vx = 0;
        let vy = 0;

        if (p.dir === 'up') vy = -BULLET_SPEED;
        if (p.dir === 'down') vy = BULLET_SPEED;
        if (p.dir === 'left') vx = -BULLET_SPEED;
        if (p.dir === 'right') vx = BULLET_SPEED;

        bullets.push({
            owner: socket.id,
            x: p.x + PLAYER_SIZE / 2 - 4,
            y: p.y + PLAYER_SIZE / 2 - 4,
            vx,
            vy,
            golden,
            dmg: golden ? MAX_HP : BULLET_DAMAGE,
            bounces: 0,
            maxBounces: golden ? GOLDEN_BOUNCES : BULLET_BOUNCES,
            age: 0
        });
    });

    socket.on('disconnect', () => {
        console.log('Spieler getrennt:', socket.id);
        delete players[socket.id];
        bullets = bullets.filter(b => b.owner !== socket.id);
        checkMatchEnd();
    });
});

function checkMatchEnd() {
    if (matchOver) return;

    const allPlayers = joinedPlayers();
    if (allPlayers.length < 2) return;

    const activePlayers = allPlayers.filter(p => p.alive);

    if (activePlayers.length <= 1) {
        matchOver = true;
        matchWinner = activePlayers.length === 1
            ? activePlayers[0].name
            : null;

        for (const p of allPlayers) {
            p.inputs = noInput();
        }

        setTimeout(() => {
            bullets = [];
            items = [];
            matchOver = false;
            matchWinner = null;

            for (const id in players) {
                const p = players[id];
                if (p.joined) p.alive = false; // damit der Spawn-Check ihn nicht blockiert
            }

            for (const id in players) {
                const p = players[id];
                if (!p.joined) continue;

                const spawn = getFreeSpawn();

                p.x = spawn.x;
                p.y = spawn.y;
                p.hp = MAX_HP;
                p.lives = START_LIVES;
                p.score = 0;
                p.kills = 0;
                p.alive = true;
                p.respawnAt = 0;
                p.dir = 'right';
                p.inputs = noInput();
                clearBuffs(p);
                fx('spawn', p);
            }

            console.log('Neue Runde gestartet.');
        }, ROUND_RESTART_DELAY);
    }
}

function killPlayer(p, shooter, now) {
    p.hp = 0;
    p.lives -= 1;
    clearBuffs(p);

    if (shooter && shooter !== p) {
        shooter.score += 1;
        shooter.kills += 1;
    }

    fx('explode', p);

    if (p.lives > 0) {
        const spawn = getFreeSpawn();
        p.x = spawn.x;
        p.y = spawn.y;
        p.respawnAt = now + RESPAWN_DELAY;
    } else {
        p.alive = false;
        p.inputs = noInput();
    }

    checkMatchEnd();
}

// ===================== POWER-UPS =====================
function pickType() {
    const entries = Object.entries(POWERUPS.weights);
    let roll = Math.random() * entries.reduce((sum, [, w]) => sum + w, 0);

    for (const [type, w] of entries) {
        roll -= w;
        if (roll < 0) return type;
    }

    return entries[0][0];
}

function rollPowerup(now) {
    if (matchOver || items.length >= POWERUPS.maxOnMap) return;
    if (!joinedPlayers().some(p => p.alive)) return;
    if (Math.random() > POWERUPS.spawnChance) return;

    const type = pickType();

    for (let attempt = 0; attempt < 100; attempt++) {
        const col = 1 + Math.floor(Math.random() * (COLS - 2));
        const row = 1 + Math.floor(Math.random() * (ROWS - 2));

        if (MAP[row][col] !== 0) continue;

        const x = col * TILE_SIZE + TILE_SIZE / 2;
        const y = row * TILE_SIZE + TILE_SIZE / 2;

        const nearPlayer = Object.values(players).some(p =>
            p.alive && Math.hypot(p.x + PLAYER_SIZE / 2 - x, p.y + PLAYER_SIZE / 2 - y) < 90);
        const nearItem = items.some(i => Math.hypot(i.x - x, i.y - y) < 60);

        if (nearPlayer || nearItem) continue;

        items.push({ id: nextItemId++, type, x, y, expiresAt: now + POWERUPS.lifetime });
        fxAt('itemSpawn', x, y, type);
        return;
    }
}

function applyPowerup(p, type, now) {
    if (type === 'rapid') p.rapidUntil = now + RAPID_DURATION;
    if (type === 'health') p.hp = MAX_HP;       // nur Lebenspunkte, nicht die Leben
    if (type === 'golden') p.golden = true;
}

function updateItems(now) {
    if (now - lastItemRoll >= POWERUPS.checkEvery) {
        lastItemRoll = now;
        rollPowerup(now);
    }

    for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];

        if (now >= it.expiresAt) {
            items.splice(i, 1);
            continue;
        }

        for (const id in players) {
            const p = players[id];
            if (!p.alive || p.respawnAt) continue;

            const dist = Math.hypot(p.x + PLAYER_SIZE / 2 - it.x, p.y + PLAYER_SIZE / 2 - it.y);
            if (dist > 26) continue;
            if (it.type === 'health' && HEALTH_ONLY_WHEN_HURT && p.hp >= MAX_HP) continue;

            applyPowerup(p, it.type, now);
            fxAt('pickup', it.x, it.y, it.type);
            items.splice(i, 1);
            break;
        }
    }
}

// ===================== SPIELSCHLEIFE =====================
setInterval(() => {
    const now = Date.now();

    if (!matchOver) {
        for (const id in players) {
            const p = players[id];
            if (!p.alive) continue;

            // Wartet auf Respawn
            if (p.respawnAt) {
                if (now >= p.respawnAt) {
                    p.respawnAt = 0;
                    p.hp = MAX_HP;
                    fx('spawn', p);
                }
                continue;
            }

            let nextX = p.x;
            let nextY = p.y;

            if (p.inputs.up) {
                nextY -= PLAYER_SPEED;
                p.dir = 'up';
            }
            if (p.inputs.down) {
                nextY += PLAYER_SPEED;
                p.dir = 'down';
            }
            if (p.inputs.left) {
                nextX -= PLAYER_SPEED;
                p.dir = 'left';
            }
            if (p.inputs.right) {
                nextX += PLAYER_SPEED;
                p.dir = 'right';
            }

            if (!hitsWall(nextX, p.y, PLAYER_SIZE)) p.x = nextX;
            if (!hitsWall(p.x, nextY, PLAYER_SIZE)) p.y = nextY;
        }

        updateItems(now);
    }

    for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];

        b.x += b.vx;
        b.y += b.vy;
        b.age++;

        if (matchOver) {
            bullets.splice(i, 1);
            continue;
        }

        // Wandkontakt: abprallen oder verschwinden
        if (hitsWall(b.x, b.y, 8)) {
            fxAt('spark', b.x + 4, b.y + 4);

            if (b.bounces >= b.maxBounces) {
                bullets.splice(i, 1);
                continue;
            }

            b.x -= b.vx;
            b.y -= b.vy;
            b.vx = -b.vx;
            b.vy = -b.vy;
            b.bounces++;
            continue;
        }

        let hit = false;

        for (const id in players) {
            if (id === b.owner) {
                // Eigene Kugel: erst nach einem Abprall (und kurzer Schonzeit) gefährlich
                if (!OWN_BULLETS_HURT || b.bounces === 0 || b.age < OWN_ARM_TICKS) continue;
            }

            const p = players[id];
            if (!p.alive || p.respawnAt) continue;

            if (
                b.x < p.x + PLAYER_SIZE &&
                b.x + 8 > p.x &&
                b.y < p.y + PLAYER_SIZE &&
                b.y + 8 > p.y
            ) {
                p.hp -= b.dmg;
                fxAt('spark', b.x + 4, b.y + 4);

                if (p.hp <= 0) {
                    killPlayer(p, players[b.owner], now);
                }

                hit = true;
                break;
            }
        }

        if (hit) bullets.splice(i, 1);
    }

    // Nur beigetretene Spieler senden, und nur das Nötige
    const visible = {};
    for (const id in players) {
        const p = players[id];
        if (!p.joined) continue;

        visible[id] = {
            x: p.x,
            y: p.y,
            name: p.name,
            color: p.color,
            hp: p.hp,
            lives: p.lives,
            kills: p.kills,
            alive: p.alive,
            dir: p.dir,
            golden: p.golden,
            rapidIn: Math.max(0, p.rapidUntil - now),
            respawnIn: p.respawnAt ? Math.max(0, p.respawnAt - now) : 0
        };
    }

    io.emit('state', {
        players: visible,
        bullets,
        items: items.map(it => ({
            id: it.id,
            type: it.type,
            x: it.x,
            y: it.y,
            ttl: it.expiresAt - now
        })),
        matchOver,
        winner: matchWinner
    });

}, 1000 / 60);

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log('TANK BATTLE läuft auf Port ' + PORT);
});