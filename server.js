/*
 * who-drew-it — سيرفر لعبة "مين رسمها؟"
 * Express + Socket.IO + QR
 */

const path = require("path");
const http = require("http");
const os = require("os");
const crypto = require("crypto");
const express = require("express");
const QRCode = require("qrcode");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 8e6 });

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (req, res) => res.type("text").send("ok"));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const WORD_TIME = 45 * 1000;
const DRAW_TIME = 90 * 1000;
const GUESS_TIME = 45 * 1000;
const ROOM_TTL = 3 * 60 * 60 * 1000;

const rooms = new Map();

const FALLBACK_WORDS = [
  "قطة", "صاروخ", "بيتزا", "شمس", "سمكة",
  "شجرة", "سيارة", "قمر", "قلب", "نجمة",
];

/* ----------------------------- أدوات مساعدة ----------------------------- */

function svgData(svg) {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function placeholderImage(text) {
  return svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#ffffff"/>
    <text x="200" y="155" font-size="40" text-anchor="middle" fill="#b3b3b3"
      font-family="Tahoma, Arial">${escapeXml(text)}</text>
  </svg>`);
}

function botCat() {
  return svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#ffffff"/>
    <g fill="none" stroke="#2b2b2b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="200" cy="170" r="70"/>
      <path d="M155 115 L140 60 L185 90"/>
      <path d="M245 115 L260 60 L215 90"/>
      <circle cx="175" cy="160" r="6" fill="#2b2b2b" stroke="none"/>
      <circle cx="225" cy="160" r="6" fill="#2b2b2b" stroke="none"/>
      <path d="M185 192 Q200 206 215 192"/>
      <path d="M200 176 L200 186"/>
      <path d="M130 178 L92 168 M130 192 L92 196 M270 178 L308 168 M270 192 L308 196"/>
    </g>
  </svg>`);
}

function botRocket() {
  return svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#ffffff"/>
    <g fill="none" stroke="#2b2b2b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M200 38 C160 88 150 150 150 200 L250 200 C250 150 240 88 200 38 Z"/>
      <circle cx="200" cy="122" r="22"/>
      <path d="M150 200 L118 244 L150 236 Z"/>
      <path d="M250 200 L282 244 L250 236 Z"/>
      <path d="M178 206 Q200 262 222 206"/>
    </g>
  </svg>`);
}

const BOTS = [
  { id: "bot_cat", name: "بوت القطة", word: "قطة", image: botCat() },
  { id: "bot_rocket", name: "بوت الصاروخ", word: "صاروخ", image: botRocket() },
];

function isBot(id) {
  return BOTS.some((b) => b.id === id);
}

function botById(id) {
  return BOTS.find((b) => b.id === id);
}

function sanitizeName(value) {
  return String(value || "")
    .replace(/[<>&"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16);
}

function sanitizeWord(value) {
  return String(value || "")
    .replace(/[<>&"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
}

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function makePlayer(name) {
  return {
    id: crypto.randomUUID(),
    name,
    socketId: null,
    score: 0,
    connected: true,
  };
}

function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randomOf(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/* ------------------------------- حالة الغرفة ------------------------------- */

function createRoom(hostName) {
  const host = makePlayer(hostName);
  const room = {
    code: makeCode(),
    hostId: host.id,
    phase: "lobby",
    players: [host],
    words: {},
    drawings: {},
    assignments: {},
    guesses: {},
    phaseEndsAt: null,
    timer: null,
    round: 1,
    createdAt: Date.now(),
    lastActive: Date.now(),
    qrCache: null,
  };
  rooms.set(room.code, room);
  return room;
}

function getRoom(socket) {
  return rooms.get(socket.data.roomCode);
}

function getPlayer(room, socket) {
  return room.players.find((p) => p.id === socket.data.playerId);
}

function setPhase(room, phase, ms) {
  clearTimeout(room.timer);
  room.timer = null;
  room.phase = phase;
  room.phaseEndsAt = ms ? Date.now() + ms : null;
  if (ms) {
    room.timer = setTimeout(() => {
      if (!rooms.has(room.code)) return;
      if (room.phase !== phase) return;
      if (phase === "word") advanceFromWord(room);
      else if (phase === "draw") advanceFromDraw(room);
      else if (phase === "guess") advanceFromGuess(room);
    }, ms);
  }
}

function startRound(room) {
  room.words = {};
  room.drawings = {};
  room.assignments = {};
  room.guesses = {};
  setPhase(room, "word", WORD_TIME);
  broadcast(room);
}

function hasSubmitted(room, playerId) {
  if (room.phase === "word") return !!room.words[playerId];
  if (room.phase === "draw") return !!room.drawings[playerId];
  if (room.phase === "guess") return !!room.guesses[playerId];
  return false;
}

function cardImage(room, cardId) {
  if (isBot(cardId)) return botById(cardId).image;
  return room.drawings[cardId] || placeholderImage("لم يرسم");
}

function cardName(room, cardId) {
  if (isBot(cardId)) return botById(cardId).name;
  const p = room.players.find((x) => x.id === cardId);
  return p ? p.name : "مجهول";
}

function artistOptions(room) {
  const options = room.players.map((p) => ({ id: p.id, name: p.name }));
  if (room.players.length === 2) {
    options.push(...BOTS.map((b) => ({ id: b.id, name: b.name })));
  }
  return options;
}

function assignCards(room) {
  const ids = room.players.map((p) => p.id);
  const cards = [...ids];
  if (ids.length === 2) cards.push(...BOTS.map((b) => b.id));

  for (let attempt = 0; attempt < 400; attempt++) {
    const pick = shuffle(cards).slice(0, ids.length);
    if (pick.every((card, i) => card !== ids[i])) {
      const map = {};
      ids.forEach((id, i) => {
        map[id] = pick[i];
      });
      return map;
    }
  }

  // خطة احتياطية: كل لاعب ياخد ورقة اللي بعده
  const map = {};
  ids.forEach((id, i) => {
    map[id] = ids[(i + 1) % ids.length];
  });
  return map;
}

function advanceFromWord(room) {
  for (const p of room.players) {
    if (!room.words[p.id]) room.words[p.id] = randomOf(FALLBACK_WORDS);
  }
  setPhase(room, "draw", DRAW_TIME);
  broadcast(room);
}

function advanceFromDraw(room) {
  for (const p of room.players) {
    if (!room.drawings[p.id]) room.drawings[p.id] = placeholderImage("لم يرسم");
  }
  room.assignments = assignCards(room);
  setPhase(room, "guess", GUESS_TIME);
  broadcast(room);
}

function advanceFromGuess(room) {
  const options = artistOptions(room);
  for (const p of room.players) {
    if (!room.guesses[p.id]) room.guesses[p.id] = randomOf(options).id;
  }

  for (const p of room.players) {
    const cardId = room.assignments[p.id];
    if (room.guesses[p.id] === cardId) {
      p.score += 1;
      if (!isBot(cardId)) {
        const artist = room.players.find((x) => x.id === cardId);
        if (artist) artist.score += 1;
      }
    }
  }

  setPhase(room, "results", null);
  broadcast(room);
}

function checkAdvance(room) {
  if (room.phase === "word" && room.players.every((p) => room.words[p.id])) {
    advanceFromWord(room);
    return true;
  }
  if (room.phase === "draw" && room.players.every((p) => room.drawings[p.id])) {
    advanceFromDraw(room);
    return true;
  }
  if (room.phase === "guess" && room.players.every((p) => room.guesses[p.id])) {
    advanceFromGuess(room);
    return true;
  }
  return false;
}

/* ------------------------------- إرسال الحالة ------------------------------- */

function publicBase(socket) {
  const h = socket.handshake.headers;
  const proto = String(h["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = h["x-forwarded-host"] || h.host;
  return `${proto}://${host}`;
}

function stateFor(room, playerId, joinUrl, qr) {
  const base = {
    code: room.code,
    phase: room.phase,
    round: room.round,
    hostId: room.hostId,
    you: playerId,
    isHost: room.hostId === playerId,
    phaseEndsAt: room.phaseEndsAt,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      connected: p.connected,
      submitted: hasSubmitted(room, p.id),
    })),
  };

  if (room.phase === "lobby") {
    base.joinUrl = joinUrl;
    base.qr = qr;
  }

  if (room.phase === "word") {
    base.yourWord = room.words[playerId] || "";
  }

  if (room.phase === "draw") {
    base.yourWord = room.words[playerId] || "";
    base.drawingSubmitted = !!room.drawings[playerId];
  }

  if (room.phase === "guess") {
    const cardId = room.assignments[playerId];
    if (cardId) base.card = { id: cardId, image: cardImage(room, cardId) };
    base.artists = artistOptions(room);
    base.guessSubmitted = !!room.guesses[playerId];
  }

  if (room.phase === "results") {
    const ids = room.players.map((p) => p.id);
    if (room.players.length === 2) ids.push(...BOTS.map((b) => b.id));

    base.cards = ids.map((id) => ({
      id,
      image: cardImage(room, id),
      word: isBot(id) ? botById(id).word : room.words[id] || "—",
      artistName: cardName(room, id),
      isBot: isBot(id),
      guessedBy: room.players
        .filter((p) => room.guesses[p.id] === id)
        .map((p) => p.name),
    }));

    base.guessList = room.players.map((p) => ({
      playerId: p.id,
      name: p.name,
      cardId: room.guesses[p.id] || null,
      artistName: room.guesses[p.id] ? cardName(room, room.guesses[p.id]) : "—",
      correct: room.guesses[p.id] === room.assignments[p.id],
    }));

    base.leaderboard = [...room.players]
      .map((p) => ({ id: p.id, name: p.name, score: p.score }))
      .sort((a, b) => b.score - a.score);
  }

  return base;
}

async function emitState(socket, room) {
  const joinUrl = `${publicBase(socket)}/?room=${room.code}`;
  let qr = null;
  if (room.phase === "lobby") {
    if (!room.qrCache || room.qrCache.url !== joinUrl) {
      try {
        const data = await QRCode.toDataURL(joinUrl, { margin: 1, width: 240 });
        room.qrCache = { url: joinUrl, data };
      } catch (err) {
        room.qrCache = null;
      }
    }
    qr = room.qrCache ? room.qrCache.data : null;
  }
  socket.emit("state", stateFor(room, socket.data.playerId, joinUrl, qr));
}

function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) {
    if (!p.socketId) continue;
    const s = io.sockets.sockets.get(p.socketId);
    if (s) emitState(s, room);
  }
}

/* -------------------------------- الأحداث -------------------------------- */

function reply(cb, data) {
  if (typeof cb === "function") cb(data);
}

io.on("connection", (socket) => {
  socket.on("createRoom", ({ name } = {}, cb) => {
    const clean = sanitizeName(name);
    if (!clean) return reply(cb, { error: "اكتب اسمك الأول" });

    const room = createRoom(clean);
    const host = room.players[0];
    host.socketId = socket.id;
    socket.data.roomCode = room.code;
    socket.data.playerId = host.id;
    socket.join(room.code);

    reply(cb, { ok: true, code: room.code, playerId: host.id });
    broadcast(room);
  });

  socket.on("joinRoom", ({ code, name, playerId } = {}, cb) => {
    const room = rooms.get(String(code || "").trim().toUpperCase());
    if (!room) return reply(cb, { error: "كود الغرفة غير صحيح" });

    // إعادة اتصال لاعب موجود
    if (playerId) {
      const existing = room.players.find((p) => p.id === playerId);
      if (existing) {
        existing.socketId = socket.id;
        existing.connected = true;
        socket.data.roomCode = room.code;
        socket.data.playerId = existing.id;
        socket.join(room.code);
        reply(cb, { ok: true, code: room.code, playerId: existing.id });
        broadcast(room);
        return;
      }
    }

    if (room.phase !== "lobby") return reply(cb, { error: "اللعبة بدأت بالفعل" });
    if (room.players.length >= MAX_PLAYERS) return reply(cb, { error: "الغرفة مليانة" });

    const clean = sanitizeName(name);
    if (!clean) return reply(cb, { error: "اكتب اسمك الأول" });
    if (room.players.some((p) => p.name === clean)) {
      return reply(cb, { error: "الاسم مستخدم، جرّب اسم تاني" });
    }

    const player = makePlayer(clean);
    player.socketId = socket.id;
    room.players.push(player);
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
    socket.join(room.code);

    reply(cb, { ok: true, code: room.code, playerId: player.id });
    broadcast(room);
  });

  socket.on("startGame", () => {
    const room = getRoom(socket);
    if (!room) return;
    const player = getPlayer(room, socket);
    if (!player || room.hostId !== player.id) return;
    if (room.phase !== "lobby") return;
    if (room.players.length < MIN_PLAYERS) return;

    room.round = 1;
    room.players.forEach((p) => {
      p.score = 0;
    });
    startRound(room);
  });

  socket.on("submitWord", ({ word } = {}) => {
    const room = getRoom(socket);
    if (!room || room.phase !== "word") return;
    const player = getPlayer(room, socket);
    if (!player || room.words[player.id]) return;

    const clean = sanitizeWord(word);
    if (!clean) return;

    room.words[player.id] = clean;
    checkAdvance(room);
    broadcast(room);
  });

  socket.on("submitDrawing", ({ image } = {}) => {
    const room = getRoom(socket);
    if (!room || room.phase !== "draw") return;
    const player = getPlayer(room, socket);
    if (!player || room.drawings[player.id]) return;
    if (typeof image !== "string" || !image.startsWith("data:image/")) return;
    if (image.length > 5_000_000) return;

    room.drawings[player.id] = image;
    checkAdvance(room);
    broadcast(room);
  });

  socket.on("submitGuess", ({ artistId } = {}) => {
    const room = getRoom(socket);
    if (!room || room.phase !== "guess") return;
    const player = getPlayer(room, socket);
    if (!player || room.guesses[player.id]) return;
    if (!artistOptions(room).some((o) => o.id === artistId)) return;

    room.guesses[player.id] = artistId;
    checkAdvance(room);
    broadcast(room);
  });

  socket.on("nextRound", () => {
    const room = getRoom(socket);
    if (!room || room.phase !== "results") return;
    const player = getPlayer(room, socket);
    if (!player || room.hostId !== player.id) return;

    room.round += 1;
    startRound(room);
  });

  socket.on("newGame", () => {
    const room = getRoom(socket);
    if (!room || room.phase !== "results") return;
    const player = getPlayer(room, socket);
    if (!player || room.hostId !== player.id) return;

    room.round = 1;
    room.words = {};
    room.drawings = {};
    room.assignments = {};
    room.guesses = {};
    room.players.forEach((p) => {
      p.score = 0;
    });
    setPhase(room, "lobby", null);
    broadcast(room);
  });

  socket.on("disconnect", () => {
    const room = getRoom(socket);
    if (!room) return;
    const player = getPlayer(room, socket);
    if (!player) return;

    player.connected = false;
    player.socketId = null;

    if (room.phase === "word" && !room.words[player.id]) {
      room.words[player.id] = randomOf(FALLBACK_WORDS);
    }
    if (room.phase === "draw" && !room.drawings[player.id]) {
      room.drawings[player.id] = placeholderImage("انقطع الاتصال");
    }
    if (room.phase === "guess" && !room.guesses[player.id]) {
      room.guesses[player.id] = randomOf(artistOptions(room)).id;
    }

    if (room.phase === "lobby") {
      room.players = room.players.filter((p) => p.id !== player.id);
    }

    if (room.hostId === player.id) {
      const next = room.players.find((p) => p.connected);
      if (next) room.hostId = next.id;
    }

    checkAdvance(room);
    broadcast(room);

    if (room.players.length === 0) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
    }
  });
});

/* -------------------------------- التشغيل -------------------------------- */

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActive > ROOM_TTL) {
      clearTimeout(room.timer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`who-drew-it يعمل على http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        console.log(`  الشبكة المحلية: http://${net.address}:${PORT}`);
      }
    }
  }
});
