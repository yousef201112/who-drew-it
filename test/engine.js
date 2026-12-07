/*
 * engine.js — اختبار محرك اللعبة (بدون شبكة)
 * التشغيل: npm run test:engine
 */

const Room = require("../public/js/room.js");

let phases = [];
Room.setNotifier((room) => {
  if (phases[phases.length - 1] !== room.phase) phases.push(room.phase);
});

const IMG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

function assert(cond, msg) {
  if (!cond) {
    console.error("✗ " + msg);
    process.exit(1);
  }
  console.log("✓ " + msg);
}

const host = Room.createHost("أحمد");
assert(host.code && host.code.length === 4, `الغرفة اتفتحت: ${host.code}`);

const p2 = Room.join(host.code, "منى");
const p3 = Room.join(host.code, "كريم");
assert(p2.playerId && p3.playerId, "انضم لاعبان");

const dup = Room.join(host.code, "منى");
assert(!!dup.error, "الاسم المكرر مرفوض");

const lobby = Room.stateFor(Room.getRoom(host.code), host.playerId, "https://x.test/");
assert(lobby.players.length === 3, "3 لاعبين في اللوبي");
assert(lobby.joinUrl.includes("?room=" + host.code), "لينك الدخول صح");

Room.startGame(host.code, host.playerId);
let room = Room.getRoom(host.code);
assert(room.phase === "word", "المرحلة: كتابة الكلمة");

for (const p of [host.playerId, p2.playerId, p3.playerId]) {
  Room.submitWord(host.code, p, "صاروخ-" + p.slice(0, 4));
}
room = Room.getRoom(host.code);
assert(room.phase === "draw", "المرحلة: الرسم");

for (const p of [host.playerId, p2.playerId, p3.playerId]) {
  Room.submitDrawing(host.code, p, IMG);
}
room = Room.getRoom(host.code);
assert(room.phase === "guess", "المرحلة: التخمين");

const ids = [host.playerId, p2.playerId, p3.playerId];
for (const id of ids) {
  const st = Room.stateFor(room, id, "https://x.test/");
  assert(st.card && st.card.id !== id, `اللاعب ${id.slice(0, 4)} خد ورقة مش بتاعته`);
  assert(st.artists.length === 3, "خيارات التخمين = 3");
}

const cardIds = ids.map((id) => room.assignments[id]);
assert(new Set(cardIds).size === 3, "كل ورقة اتوزّعت مرة واحدة");

// تخمين صح للكل
for (const id of ids) {
  Room.submitGuess(host.code, id, room.assignments[id]);
}
room = Room.getRoom(host.code);
assert(room.phase === "results", "المرحلة: النتائج");

const total = room.players.reduce((a, p) => a + p.score, 0);
const state = Room.stateFor(room, host.playerId, "https://x.test/");
assert(state.leaderboard.length === 3, "الترتيب فيه 3 لاعبين");
assert(state.cards.length === 3, "عدد الكروت = عدد اللاعبين");
assert(total === 6, `النقاط: كل واحد خمّن صح (+1) والرسام +1 لكل واحد => ${total}`);

// جولة جديدة
Room.nextRound(host.code, host.playerId);
assert(Room.getRoom(host.code).phase === "word", "جولة جديدة بدأت");
assert(Room.getRoom(host.code).round === 2, "رقم الجولة = 2");

// لاعبين 2 + بوتات
const r2 = Room.createHost("سارة");
const r2p2 = Room.join(r2.code, "ليلى");
Room.startGame(r2.code, r2.playerId);
Room.submitWord(r2.code, r2.playerId, "قطة");
Room.submitWord(r2.code, r2p2.playerId, "سمكة");
Room.submitDrawing(r2.code, r2.playerId, IMG);
Room.submitDrawing(r2.code, r2p2.playerId, IMG);
const two = Room.getRoom(r2.code);
assert(two.phase === "guess", "لاعبين اتنين: وصلنا للتخمين");
const st2 = Room.stateFor(two, r2.playerId, "https://x.test/");
assert(st2.artists.length === 4, "لاعبين اتنين: 4 خيارات (2 + بوتين)");

console.log("\n✅ كل اختبارات المحرك نجحت");
console.log("المراحل: " + phases.join(" → "));

// إيقاف المؤقتات عشان العملية تخرج
Room.discard(host.code);
Room.discard(r2.code);
process.exit(0);
