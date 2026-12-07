/*
 * sim.js — اختبار آلي: 3 لاعبين يلعبون جولة كاملة عبر Socket.IO
 * التشغيل: npm run test:sim  (بعد تشغيل السيرفر)
 */

const { io } = require("socket.io-client");

const URL = process.env.URL || "http://localhost:3000";
const NAMES = ["أحمد", "منى", "كريم"];

const clients = [];
const results = {};
let stateRef = null;

function log(...args) {
  console.log(...args);
}

function makeClient(name) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, { transports: ["websocket"] });
    const client = { name, socket, state: null, id: null };
    clients.push(client);

    socket.on("connect", () => resolve(client));
    socket.on("connect_error", reject);

    socket.on("state", (s) => {
      client.state = s;
      results[name] = s;
      handle(client, s);
    });
  });
}

const tinyImage =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

function handle(client, s) {
  if (s.phase === "word" && !client.saidWord) {
    client.saidWord = true;
    client.socket.emit("submitWord", { word: `كلمة-${client.name}` });
  }
  if (s.phase === "draw" && !client.saidDraw) {
    client.saidDraw = true;
    client.socket.emit("submitDrawing", { image: tinyImage });
  }
  if (s.phase === "guess" && !client.saidGuess) {
    client.saidGuess = true;
    const options = s.artists.filter((o) => o.id !== s.you);
    const pick = options[0];
    client.socket.emit("submitGuess", { artistId: pick.id });
  }
}

(async () => {
  log("→ اتصال اللاعبين…");
  for (const name of NAMES) {
    await makeClient(name);
  }

  const host = clients[0];
  host.socket.emit("createRoom", { name: host.name }, (res) => {
    if (res.error) throw new Error(res.error);
    log("✓ الغرفة:", res.code);
    host.id = res.playerId;

    const code = res.code;
    let joined = 0;
    clients.slice(1).forEach((c) => {
      c.socket.emit("joinRoom", { code, name: c.name }, (r) => {
        if (r.error) throw new Error(r.error);
        c.id = r.playerId;
        joined++;
        if (joined === clients.length - 1) {
          log("✓ انضم كل اللاعبين");
          setTimeout(() => {
            host.socket.emit("startGame");
            log("→ بدأنا اللعبة");
          }, 300);
        }
      });
    });
  });

  const timeout = setTimeout(() => {
    log("✗ انتهى الوقت بدون نتائج");
    process.exit(1);
  }, 20000);

  const watcher = setInterval(() => {
    const s = clients[0].state;
    if (s?.phase === "results") {
      clearInterval(watcher);
      clearTimeout(timeout);

      log("\n===== النتائج =====");
      for (const p of s.leaderboard) log(`  ${p.name}: ${p.score} نقطة`);
      log("\n===== التخمينات =====");
      for (const g of s.guessList) {
        log(`  ${g.name} ✕ ${g.artistName} → ${g.correct ? "صح" : "غلط"}`);
      }
      log("\n===== التحقق =====");
      let ok = true;
      // كل لاعب لازم يكون واخد ورقة مش ورقته
      const assignments = {};
      // مفيش طريقة مباشرة، لكن نتحقق من إن كل رسمة ظهرت مرة واحدة
      const cardIds = s.cards.map((c) => c.id);
      if (new Set(cardIds).size !== cardIds.length) {
        log("✗ في تكرار في الكروت");
        ok = false;
      } else {
        log("✓ التوزيع سليم (كل كارت مرة واحدة)");
      }
      if (s.cards.length !== clients.length) {
        log(`✗ عدد الكروت ${s.cards.length} ≠ ${clients.length}`);
        ok = false;
      } else {
        log("✓ عدد الكروت مطابق");
      }
      const total = s.leaderboard.reduce((a, p) => a + p.score, 0);
      log(`✓ إجمالي النقاط: ${total}`);

      log(ok ? "\n✅ الاختبار نجح" : "\n❌ الاختبار فشل");
      clients.forEach((c) => c.socket.close());
      process.exit(ok ? 0 : 1);
    }
  }, 200);
})();
