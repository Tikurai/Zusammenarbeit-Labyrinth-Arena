const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Game, C } = require('./public/game.js');   // gleiche Logik wie im Offline-Modus

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const game = new Game({
    chaos: false,
    onFx: f => io.emit('fx', f),
    onMap: () => io.emit('mapUpdate', game.map)
});

io.on('connection', socket => {
    console.log('Spieler verbunden:', socket.id);

    socket.emit('initMap', { map: game.map, tileSize: C.TILE, playerSize: C.PS, maxHp: C.MAX_HP });
    socket.emit('playerReady');

    socket.on('setProfile', (data, callback) => {
        if (!data) return;

        if (!game.players[socket.id]) {
            // Der erste Spieler einer leeren Arena bestimmt Standard- oder Chaos-Modus
            if (game.count() === 0 && typeof data.chaos === 'boolean' && data.chaos !== game.chaos) game.setChaos(data.chaos);

            game.addPlayer(socket.id, {
                name: data.name,
                color: C.COLORS.includes(data.color) ? data.color : C.COLORS[0]
            });
            console.log('Spieler beigetreten:', data.name, game.chaos ? '(Chaos)' : '');
        }

        if (typeof callback === 'function') callback({ success: true });
    });

    socket.on('input', data => game.setInput(socket.id, data));
    socket.on('shoot', () => game.shoot(socket.id, Date.now()));
    socket.on('mine', () => game.mine(socket.id, Date.now()));

    socket.on('disconnect', () => {
        console.log('Spieler getrennt:', socket.id);
        game.removePlayer(socket.id, Date.now());
    });
});

setInterval(() => {
    const now = Date.now();
    game.tick(now);
    io.emit('state', game.snapshot(now));
}, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('TANK BATTLE läuft auf Port ' + PORT));
