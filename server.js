const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');

// Initialize DB & seed catalog before routes
require('./db/database');
const authRoutes = require('./routes/auth');
const squadRoutes = require('./routes/squad');
const storeRoutes = require('./routes/store');
const marketRoutes = require('./routes/market');
const gameplayRoutes = require('./routes/gameplay');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.set('io', io);
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/squad', squadRoutes);
app.use('/api/store', storeRoutes);
app.use('/api/pack', storeRoutes); // Alias so POST /api/pack/open works directly
app.use('/api/market', marketRoutes);
app.use('/api/gameplay', gameplayRoutes);

// Lightweight Standalone Client Sync & Leaderboard Endpoint
const { db } = require('./db/database');
app.post('/api/sync', (req, res) => {
  try {
    const { clubName, teamOvr, level } = req.body || {};
    if (!clubName) return res.json({ ok: true });
    const existing = db.prepare('SELECT id FROM Users WHERE LOWER(username) = LOWER(?)').get(clubName);
    if (existing) {
      db.prepare('UPDATE Users SET club_name = ?, team_ovr = ?, level = ? WHERE id = ?')
        .run(clubName, Number(teamOvr) || 88, Number(level) || 10, existing.id);
    } else {
      db.prepare('INSERT INTO Users (username, club_name, team_ovr, level) VALUES (?, ?, ?, ?)')
        .run(clubName, clubName, Number(teamOvr) || 88, Number(level) || 10);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/leaderboard', (req, res) => {
  try {
    const rows = db.prepare('SELECT club_name, team_ovr, level, vsa_fans FROM Users ORDER BY team_ovr DESC, level DESC LIMIT 20').all();
    res.json({ ok: true, leaderboard: rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// WebSocket /matchmaking & real-time H2H / VSA score synchronization
const matchmakingNsp = io.of('/matchmaking');
const waitingQueue = [];

matchmakingNsp.on('connection', (socket) => {
  socket.on('queue:join', ({ username, teamOvr, mode }) => {
    // Check if another player is waiting for the same mode
    const idx = waitingQueue.findIndex(w => w.mode === mode && w.socket.id !== socket.id);
    if (idx !== -1) {
      const opponent = waitingQueue.splice(idx, 1)[0];
      const roomId = `match_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      socket.join(roomId);
      opponent.socket.join(roomId);

      opponent.socket.emit('match:found', {
        roomId,
        side: 'HOME',
        opponent: { username, teamOvr },
        isLivePvP: true
      });
      socket.emit('match:found', {
        roomId,
        side: 'AWAY',
        opponent: { username: opponent.username, teamOvr: opponent.teamOvr },
        isLivePvP: true
      });
    } else {
      waitingQueue.push({ socket, username, teamOvr, mode });
      socket.emit('queue:waiting', { message: 'Raqib qidirilmoqda...' });
    }
  });

  socket.on('match:goal', ({ roomId, side, score }) => {
    socket.to(roomId).emit('match:opponentGoal', { side, score });
  });

  socket.on('match:state', ({ roomId, ball, activePlayer }) => {
    socket.to(roomId).emit('match:opponentState', { ball, activePlayer });
  });

  socket.on('queue:leave', () => {
    const idx = waitingQueue.findIndex(w => w.socket.id === socket.id);
    if (idx !== -1) waitingQueue.splice(idx, 1);
  });

  socket.on('disconnect', () => {
    const idx = waitingQueue.findIndex(w => w.socket.id === socket.id);
    if (idx !== -1) waitingQueue.splice(idx, 1);
  });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`EA Sports FC Mobile Web Platform running at http://localhost:${PORT}`);
});
