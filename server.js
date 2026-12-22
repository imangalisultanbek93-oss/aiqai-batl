const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true }));

const rooms = new Map();
const DURATION_MS = 60000;
const TICK_MS = 100;
const HOST_GRACE_MS = 5 * 60 * 1000;

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function token() {
  return crypto.randomBytes(8).toString("hex");
}

function publicPlayers(room) {
  return [...room.players.values()]
    .map(p => ({
      id: p.id,
      token: p.token,
      name: p.name,
      connected: Boolean(p.connected),
      level: Math.round(p.level || 0),
      score: p.samples ? Math.round(p.total / p.samples) : 0,
      progress: Math.max(0, Math.min(100, Number((p.progress || 0).toFixed(1))))
    }))
    .sort((a, b) => b.progress - a.progress || b.score - a.score);
}

function update(roomCode) {
  const room = rooms.get(roomCode);
  if (room) io.to(roomCode).emit("players", publicPlayers(room));
}

function cleanupRoom(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
  if (room.loop) { clearInterval(room.loop); room.loop = null; }
}

function clearHostGrace(room) {
  if (room.hostGraceTimer) { clearTimeout(room.hostGraceTimer); room.hostGraceTimer = null; }
}

function getEndsAt(room) {
  return room.status === "running" && room.startedAt ? room.startedAt + DURATION_MS : null;
}

function finish(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.status !== "running") return;
  room.status = "finished";
  cleanupRoom(room);
  const results = publicPlayers(room);
  room.lastResults = results;
  io.to(roomCode).emit("gameEnded", { results, winner: results[0] || null });
  update(roomCode);
}

io.on("connection", socket => {
  socket.on("createRoom", () => {
    let roomCode;
    do { roomCode = code(); } while (rooms.has(roomCode));
    const room = {
      host: socket.id,
      players: new Map(), // key: playerToken
      status: "waiting",
      startedAt: null,
      timer: null,
      loop: null,
      lastTick: null,
      hostGraceTimer: null,
      lastResults: []
    };
    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.role = "host";
    socket.emit("roomCreated", { roomCode });
  });

  socket.on("rejoinHost", ({ roomCode } = {}) => {
    const cleanCode = String(roomCode || "").toUpperCase().trim();
    const room = rooms.get(cleanCode);
    if (!room) return socket.emit("roomNotFound");

    clearHostGrace(room);
    room.host = socket.id;
    socket.join(cleanCode);
    socket.data.roomCode = cleanCode;
    socket.data.role = "host";

    const endsAt = getEndsAt(room);
    const remainingSeconds = endsAt
      ? Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
      : 60;

    socket.emit("hostRestored", {
      roomCode: cleanCode,
      players: publicPlayers(room),
      state: room.status,
      started: room.status === "running",
      remainingSeconds,
      endsAt
    });
  });

  socket.on("joinRaceScreen", ({ roomCode } = {}) => {
    const cleanCode = String(roomCode || "").toUpperCase().trim();
    const room = rooms.get(cleanCode);
    if (!room) return;
    socket.join(cleanCode);
    const endsAt = getEndsAt(room);
    socket.emit("players", publicPlayers(room));
    if (room.status === "running" && endsAt) {
      socket.emit("gameStarted", {
        duration: 60,
        startedAt: room.startedAt,
        endsAt,
        players: publicPlayers(room)
      });
    } else if (room.status === "finished" && room.lastResults.length) {
      socket.emit("gameEnded", {
        results: room.lastResults,
        winner: room.lastResults[0] || null
      });
    }
  });

  socket.on("joinRoom", ({ roomCode, name, playerToken } = {}) => {
    roomCode = String(roomCode || "").toUpperCase().trim();
    name = String(name || "").trim().slice(0, 22);
    const room = rooms.get(roomCode);
    if (!room) return socket.emit("joinError", "Ойын бөлмесі табылмады. QR-кодты қайта сканерлеңіз.");
    if (!name) return socket.emit("joinError", "Атыңызды енгізіңіз.");

    const cleanToken = String(playerToken || "").trim();
    let player = cleanToken ? room.players.get(cleanToken) : null;

    if (player) {
      player.id = socket.id;
      player.connected = true;
      if (name) player.name = name;
    } else {
      if (room.status === "running") {
        return socket.emit("joinError", "Ойын басталып кетті. Келесі айналымды күтіңіз.");
      }
      const newToken = token();
      player = {
        id: socket.id,
        token: newToken,
        name,
        connected: true,
        level: 0,
        total: 0,
        samples: 0,
        progress: 0
      };
      room.players.set(newToken, player);
    }

    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.role = "player";
    socket.data.playerToken = player.token;

    socket.emit("joined", {
      roomCode,
      name: player.name,
      playerToken: player.token,
      status: room.status,
      endsAt: getEndsAt(room)
    });
    update(roomCode);
  });

  socket.on("startGame", () => {
    const roomCode = socket.data.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.host !== socket.id) return;
    if (room.status === "running") return;
    if (!room.players.size) return socket.emit("hostError", "Алдымен кемінде бір ойыншы қосылсын.");

    cleanupRoom(room);
    room.status = "running";
    room.lastResults = [];
    room.startedAt = Date.now();
    room.lastTick = room.startedAt;
    const endsAt = room.startedAt + DURATION_MS;

    for (const p of room.players.values()) {
      p.level = 0;
      p.total = 0;
      p.samples = 0;
      p.progress = 0;
    }

    const initialPlayers = publicPlayers(room);
    io.to(roomCode).emit("gameStarted", {
      duration: 60,
      startedAt: room.startedAt,
      endsAt,
      players: initialPlayers
    });
    update(roomCode);

    room.loop = setInterval(() => {
      const r = rooms.get(roomCode);
      if (!r || r.status !== "running") return;
      const now = Date.now();
      const dt = Math.max(0, Math.min(0.25, (now - (r.lastTick || now)) / 1000));
      r.lastTick = now;

      for (const p of r.players.values()) {
        const lvl = Math.max(0, Math.min(100, Number(p.level) || 0));
        const speedPerSec = lvl <= 6 ? 0 : Math.pow(lvl / 100, 1.25) * 4.2;
        p.progress = Math.min(100, Math.max(p.progress || 0, (p.progress || 0) + speedPerSec * dt));
        p.level = Math.max(0, lvl * 0.86);
      }

      update(roomCode);
      if (now - r.startedAt >= DURATION_MS) finish(roomCode);
    }, TICK_MS);

    room.timer = setTimeout(() => finish(roomCode), DURATION_MS + 300);
  });

  socket.on("stopGame", () => {
    const roomCode = socket.data.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.host !== socket.id) return;
    cleanupRoom(room);
    room.status = "waiting";
    room.startedAt = null;
    room.lastTick = null;
    room.lastResults = [];
    for (const p of room.players.values()) {
      p.level = 0;
      p.total = 0;
      p.samples = 0;
      p.progress = 0;
    }
    update(roomCode);
  });

  socket.on("level", value => {
    const roomCode = socket.data.roomCode;
    const room = rooms.get(roomCode);
    if (!room || room.status !== "running" || socket.data.role !== "player") return;
    const player = room.players.get(socket.data.playerToken);
    if (!player) return;
    const level = Math.max(0, Math.min(100, Number(value) || 0));
    player.level = level;
    player.total += level;
    player.samples += 1;
  });

  socket.on("disconnect", () => {
    const roomCode = socket.data.roomCode;
    const room = rooms.get(roomCode);
    if (!room) return;

    if (room.host === socket.id) {
      clearHostGrace(room);
      room.hostGraceTimer = setTimeout(() => {
        const current = rooms.get(roomCode);
        if (!current || current.host !== socket.id) return;
        cleanupRoom(current);
        io.to(roomCode).emit("roomClosed");
        rooms.delete(roomCode);
      }, HOST_GRACE_MS);
    } else if (socket.data.playerToken) {
      const player = room.players.get(socket.data.playerToken);
      if (player && player.id === socket.id) {
        player.connected = false;
        player.level = 0;
        if (room.status === "waiting") {
          room.players.delete(socket.data.playerToken);
        }
        update(roomCode);
      }
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`АЙҚАЙ БАТЛ сервері ${PORT}-портта іске қосылды`);
});
