/*
 * room.js — محرك اللعبة (يعمل بالكامل في المتصفح)
 * صانع الغرفة هو "السيرفر": بيحتفظ بالحالة، يوزّع الأوراق، يحسب النقاط.
 */

(function (global) {
  "use strict";

  const MAX_PLAYERS = 8;
  const MIN_PLAYERS = 2;
  const WORD_TIME = 45 * 1000;
  const DRAW_TIME = 90 * 1000;
  const GUESS_TIME = 45 * 1000;

  const FALLBACK_WORDS = [
    "قطة", "صاروخ", "بيتزا", "شمس", "سمكة",
    "شجرة", "سيارة", "قمر", "قلب", "نجمة",
  ];

  const rooms = new Map();
  let notify = function () {};

  /* ----------------------------- أدوات ----------------------------- */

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
    return svgData(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">' +
        '<rect width="400" height="300" fill="#ffffff"/>' +
        '<text x="200" y="155" font-size="30" text-anchor="middle" fill="#b3b3b3" font-family="Tahoma, Arial">' +
        escapeXml(text) +
        "</text></svg>"
    );
  }

  function botCat() {
    return svgData(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">' +
        '<rect width="400" height="300" fill="#ffffff"/>' +
        '<g fill="none" stroke="#2b2b2b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="200" cy="170" r="70"/>' +
        '<path d="M155 115 L140 60 L185 90"/>' +
        '<path d="M245 115 L260 60 L215 90"/>' +
        '<circle cx="175" cy="160" r="6" fill="#2b2b2b" stroke="none"/>' +
        '<circle cx="225" cy="160" r="6" fill="#2b2b2b" stroke="none"/>' +
        '<path d="M185 192 Q200 206 215 192"/>' +
        '<path d="M200 176 L200 186"/>' +
        '<path d="M130 178 L92 168 M130 192 L92 196 M270 178 L308 168 M270 192 L308 196"/>' +
        "</g></svg>"
    );
  }

  function botRocket() {
    return svgData(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">' +
        '<rect width="400" height="300" fill="#ffffff"/>' +
        '<g fill="none" stroke="#2b2b2b" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M200 38 C160 88 150 150 150 200 L250 200 C250 150 240 88 200 38 Z"/>' +
        '<circle cx="200" cy="122" r="22"/>' +
        '<path d="M150 200 L118 244 L150 236 Z"/>' +
        '<path d="M250 200 L282 244 L250 236 Z"/>' +
        '<path d="M178 206 Q200 262 222 206"/>' +
        "</g></svg>"
    );
  }

  const BOTS = [
    { id: "bot_cat", name: "بوت القطة", word: "قطة", image: botCat() },
    { id: "bot_rocket", name: "بوت الصاروخ", word: "صاروخ", image: botRocket() },
  ];

  function isBot(id) {
    return BOTS.some(function (b) {
      return b.id === id;
    });
  }

  function botById(id) {
    return BOTS.filter(function (b) {
      return b.id === id;
    })[0];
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

  function uuid() {
    try {
      if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
    } catch (e) {}
    return "p-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function makeCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    do {
      code = "";
      for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    } while (rooms.has(code));
    return code;
  }

  function makePlayer(name) {
    return { id: uuid(), name: name, score: 0, connected: true };
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  function randomOf(list) {
    return list[Math.floor(Math.random() * list.length)];
  }

  /* --------------------------- حالة الغرفة --------------------------- */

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
    };
    rooms.set(room.code, room);
    return room;
  }

  function getRoom(code) {
    return rooms.get(String(code || "").trim().toUpperCase());
  }

  function getPlayer(room, playerId) {
    return room.players.filter(function (p) {
      return p.id === playerId;
    })[0];
  }

  function setPhase(room, phase, ms) {
    clearTimeout(room.timer);
    room.timer = null;
    room.phase = phase;
    room.phaseEndsAt = ms ? Date.now() + ms : null;
    if (ms) {
      room.timer = setTimeout(function () {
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
    const p = getPlayer(room, cardId);
    return p ? p.name : "مجهول";
  }

  function artistOptions(room) {
    const options = room.players.map(function (p) {
      return { id: p.id, name: p.name };
    });
    if (room.players.length === 2) {
      BOTS.forEach(function (b) {
        options.push({ id: b.id, name: b.name });
      });
    }
    return options;
  }

  function assignCards(room) {
    const ids = room.players.map(function (p) {
      return p.id;
    });
    const cards = ids.slice();
    if (ids.length === 2) {
      BOTS.forEach(function (b) {
        cards.push(b.id);
      });
    }

    for (let attempt = 0; attempt < 400; attempt++) {
      const pick = shuffle(cards).slice(0, ids.length);
      let ok = true;
      for (let i = 0; i < ids.length; i++) {
        if (pick[i] === ids[i]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const map = {};
        ids.forEach(function (id, i) {
          map[id] = pick[i];
        });
        return map;
      }
    }

    const map = {};
    ids.forEach(function (id, i) {
      map[id] = ids[(i + 1) % ids.length];
    });
    return map;
  }

  function advanceFromWord(room) {
    room.players.forEach(function (p) {
      if (!room.words[p.id]) room.words[p.id] = randomOf(FALLBACK_WORDS);
    });
    setPhase(room, "draw", DRAW_TIME);
    broadcast(room);
  }

  function advanceFromDraw(room) {
    room.players.forEach(function (p) {
      if (!room.drawings[p.id]) room.drawings[p.id] = placeholderImage("لم يرسم");
    });
    room.assignments = assignCards(room);
    setPhase(room, "guess", GUESS_TIME);
    broadcast(room);
  }

  function advanceFromGuess(room) {
    const options = artistOptions(room);
    room.players.forEach(function (p) {
      if (!room.guesses[p.id]) room.guesses[p.id] = randomOf(options).id;
    });

    room.players.forEach(function (p) {
      const cardId = room.assignments[p.id];
      if (room.guesses[p.id] === cardId) {
        p.score += 1;
        if (!isBot(cardId)) {
          const artist = getPlayer(room, cardId);
          if (artist) artist.score += 1;
        }
      }
    });

    setPhase(room, "results", null);
    broadcast(room);
  }

  function checkAdvance(room) {
    if (room.phase === "word" && room.players.every(function (p) { return room.words[p.id]; })) {
      advanceFromWord(room);
      return true;
    }
    if (room.phase === "draw" && room.players.every(function (p) { return room.drawings[p.id]; })) {
      advanceFromDraw(room);
      return true;
    }
    if (room.phase === "guess" && room.players.every(function (p) { return room.guesses[p.id]; })) {
      advanceFromGuess(room);
      return true;
    }
    return false;
  }

  /* ---------------------------- بناء الحالة ---------------------------- */

  function stateFor(room, playerId, baseUrl) {
    const base = {
      code: room.code,
      phase: room.phase,
      round: room.round,
      hostId: room.hostId,
      you: playerId,
      isHost: room.hostId === playerId,
      phaseEndsAt: room.phaseEndsAt,
      players: room.players.map(function (p) {
        return {
          id: p.id,
          name: p.name,
          score: p.score,
          connected: p.connected,
          submitted: hasSubmitted(room, p.id),
        };
      }),
    };

    if (room.phase === "lobby") {
      base.joinUrl = (baseUrl || "") + "?room=" + room.code;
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
      const ids = room.players.map(function (p) { return p.id; });
      if (room.players.length === 2) {
        BOTS.forEach(function (b) { ids.push(b.id); });
      }

      base.cards = ids.map(function (id) {
        return {
          id: id,
          image: cardImage(room, id),
          word: isBot(id) ? botById(id).word : room.words[id] || "—",
          artistName: cardName(room, id),
          isBot: isBot(id),
          guessedBy: room.players
            .filter(function (p) { return room.guesses[p.id] === id; })
            .map(function (p) { return p.name; }),
        };
      });

      base.guessList = room.players.map(function (p) {
        return {
          playerId: p.id,
          name: p.name,
          cardId: room.guesses[p.id] || null,
          artistName: room.guesses[p.id] ? cardName(room, room.guesses[p.id]) : "—",
          correct: room.guesses[p.id] === room.assignments[p.id],
        };
      });

      base.leaderboard = room.players
        .map(function (p) { return { id: p.id, name: p.name, score: p.score }; })
        .sort(function (a, b) { return b.score - a.score; });
    }

    return base;
  }

  function broadcast(room) {
    room.lastActive = Date.now();
    try {
      notify(room);
    } catch (e) {
      /* لا نوقف اللعبة بسبب خطأ شبكة */
    }
  }

  /* ---------------------------- الأحداث ---------------------------- */

  function reply(obj) {
    return { ok: true, data: obj };
  }
  function fail(message) {
    return { error: message };
  }

  function createHost(name) {
    const clean = sanitizeName(name);
    if (!clean) return { error: "اكتب اسمك الأول" };
    const room = createRoom(clean);
    return { code: room.code, playerId: room.hostId };
  }

  function join(code, name, playerId) {
    const room = getRoom(code);
    if (!room) return { error: "الكود غلط أو الغرفة اتقفلت" };

    if (playerId) {
      const existing = getPlayer(room, playerId);
      if (existing) {
        existing.connected = true;
        broadcast(room);
        return { code: room.code, playerId: existing.id };
      }
    }

    if (room.phase !== "lobby") return { error: "اللعبة بدأت بالفعل" };
    if (room.players.length >= MAX_PLAYERS) return { error: "الغرفة مليانة" };

    const clean = sanitizeName(name);
    if (!clean) return { error: "اكتب اسمك الأول" };
    const dup = room.players.some(function (p) { return p.name === clean; });
    if (dup) return { error: "الاسم مستخدم، جرّب اسم تاني" };

    const player = makePlayer(clean);
    room.players.push(player);
    broadcast(room);
    return { code: room.code, playerId: player.id };
  }

  function withPlayer(code, playerId, fn) {
    const room = getRoom(code);
    if (!room) return null;
    const player = getPlayer(room, playerId);
    if (!player) return null;
    return fn(room, player) || true;
  }

  function startGame(code, playerId) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.hostId !== player.id) return;
      if (room.phase !== "lobby") return;
      if (room.players.length < MIN_PLAYERS) return;
      room.round = 1;
      room.players.forEach(function (p) { p.score = 0; });
      startRound(room);
    });
  }

  function submitWord(code, playerId, word) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.phase !== "word") return;
      if (room.words[player.id]) return;
      const clean = sanitizeWord(word);
      if (!clean) return;
      room.words[player.id] = clean;
      if (!checkAdvance(room)) broadcast(room);
    });
  }

  function submitDrawing(code, playerId, image) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.phase !== "draw") return;
      if (room.drawings[player.id]) return;
      if (typeof image !== "string" || image.indexOf("data:image/") !== 0) return;
      if (image.length > 5_000_000) return;
      room.drawings[player.id] = image;
      if (!checkAdvance(room)) broadcast(room);
    });
  }

  function submitGuess(code, playerId, artistId) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.phase !== "guess") return;
      if (room.guesses[player.id]) return;
      const valid = artistOptions(room).some(function (o) { return o.id === artistId; });
      if (!valid) return;
      room.guesses[player.id] = artistId;
      if (!checkAdvance(room)) broadcast(room);
    });
  }

  function nextRound(code, playerId) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.phase !== "results") return;
      if (room.hostId !== player.id) return;
      room.round += 1;
      startRound(room);
    });
  }

  function newGame(code, playerId) {
    return withPlayer(code, playerId, function (room, player) {
      if (room.phase !== "results") return;
      if (room.hostId !== player.id) return;
      room.round = 1;
      room.words = {};
      room.drawings = {};
      room.assignments = {};
      room.guesses = {};
      room.players.forEach(function (p) { p.score = 0; });
      setPhase(room, "lobby", null);
      broadcast(room);
    });
  }

  function disconnect(code, playerId) {
    const room = getRoom(code);
    if (!room) return;
    const player = getPlayer(room, playerId);
    if (!player) return;

    player.connected = false;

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
      room.players = room.players.filter(function (p) { return p.id !== player.id; });
    }

    if (room.hostId === player.id) {
      const next = room.players.filter(function (p) { return p.connected; })[0];
      if (next) room.hostId = next.id;
    }

    checkAdvance(room);
    broadcast(room);

    if (room.players.length === 0) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
    }
  }

  function setNotifier(fn) {
    notify = typeof fn === "function" ? fn : function () {};
  }

  function discard(code) {
    const room = rooms.get(code);
    if (!room) return;
    clearTimeout(room.timer);
    rooms.delete(code);
  }

  const api = {
    createHost: createHost,
    join: join,
    startGame: startGame,
    submitWord: submitWord,
    submitDrawing: submitDrawing,
    submitGuess: submitGuess,
    nextRound: nextRound,
    newGame: newGame,
    disconnect: disconnect,
    stateFor: stateFor,
    getRoom: getRoom,
    setNotifier: setNotifier,
    broadcast: broadcast,
    discard: discard,
    limits: { MIN_PLAYERS: MIN_PLAYERS, MAX_PLAYERS: MAX_PLAYERS },
  };

  global.RoomEngine = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
