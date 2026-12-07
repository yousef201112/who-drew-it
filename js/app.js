/*
 * app.js — منطق واجهة لعبة "مين رسمها؟"
 */

const socket = Net.create();

/* ------------------------------ أدوات مساعدة ------------------------------ */

const $ = (id) => document.getElementById(id);

const store = {
  get name() {
    return localStorage.getItem("wdi_name") || "";
  },
  set name(v) {
    localStorage.setItem("wdi_name", v);
  },
  get playerId() {
    return sessionStorage.getItem("wdi_playerId") || "";
  },
  set playerId(v) {
    sessionStorage.setItem("wdi_playerId", v);
  },
  get code() {
    return sessionStorage.getItem("wdi_code") || "";
  },
  set code(v) {
    sessionStorage.setItem("wdi_code", v);
  },
  get word() {
    return sessionStorage.getItem("wdi_word") || "";
  },
  set word(v) {
    sessionStorage.setItem("wdi_word", v);
  },
};

let state = null;
let tickHandle = null;
let lastPhase = null;
let lastPhaseEndsAt = null;
let submitted = { word: false, draw: false, guess: false };
let guessLocked = false;

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.toggle("active", el.id === `screen-${id}`);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showBoot(text) {
  const boot = $("boot");
  if (!boot) return;
  const t = $("boot-text");
  if (t) t.textContent = text || "بنحاول نوصل…";
  boot.classList.remove("done", "hidden");
}

function hideBoot() {
  const boot = $("boot");
  if (!boot) return;
  boot.classList.add("done");
  setTimeout(() => boot.classList.add("hidden"), 350);
}

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

function fmt(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function startTicker(endsAt, elId) {
  clearInterval(tickHandle);
  const el = $(elId);
  if (!el) return;
  const update = () => {
    if (!endsAt) {
      el.textContent = "--:--";
      return;
    }
    const left = endsAt - Date.now();
    el.textContent = fmt(left);
    el.classList.toggle("low", left <= 15000);
  };
  update();
  tickHandle = setInterval(update, 500);
}

/* ------------------------------ إبقاء الشاشة صاحية ------------------------------ */

let wakeLock = null;

async function keepAwake() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    }
  } catch (e) {
    /* المتصفح مش بيدعمها — مش مشكلة */
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") keepAwake();
});

/* ------------------------------ شاشة الرئيسية ------------------------------ */

$("home-name").value = store.name;

function myName() {
  const v = $("home-name").value.trim();
  if (v) store.name = v;
  return v || store.name;
}

$("btn-create").addEventListener("click", () => {
  const name = myName();
  if (!name) {
    toast("اكتب اسمك الأول 🙂");
    $("home-name").focus();
    return;
  }
  keepAwake();
  socket.emit("createRoom", { name }, (res) => {
    hideBoot();
    if (!res || res.error) return toast(res?.error || "حصل خطأ");
    store.playerId = res.playerId;
    store.code = res.code;
    resetLocalRound();
    toast("الغرفة اتعملت 🎉");
  });
});

$("btn-join").addEventListener("click", () => {
  const name = myName();
  const code = $("join-code").value.trim().toUpperCase();
  if (!name) return toast("اكتب اسمك الأول 🙂");
  if (code.length !== 4) return toast("كود الغرفة 4 حروف");
  keepAwake();
  showBoot("بندور على الغرفة… 🔎");
  socket.emit("joinRoom", { code, name }, (res) => {
    hideBoot();
    if (!res || res.error) return toast(res?.error || "حصل خطأ");
    store.playerId = res.playerId;
    store.code = res.code;
    resetLocalRound();
    toast("دخلت الغرفة 🎉");
  });
});

$("join-code").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
});
$("join-code").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("btn-join").click();
});

$("btn-howto").addEventListener("click", () => $("howto").classList.remove("hidden"));
$("btn-close-howto").addEventListener("click", () => $("howto").classList.add("hidden"));

/* --------------------------------- اللوبي --------------------------------- */

$("btn-copy").addEventListener("click", async () => {
  if (!state?.joinUrl) return;
  try {
    await navigator.clipboard.writeText(state.joinUrl);
    toast("اتنسخ ✅");
  } catch {
    toast("مقدرتش أنسخ، اختار اللينك يدوي");
  }
});

$("btn-share").addEventListener("click", async () => {
  if (!state?.joinUrl) return;
  const data = {
    title: "مين رسمها؟",
    text: `تعالى نلعب! كود الغرفة: ${state.code}`,
    url: state.joinUrl,
  };
  if (navigator.share) {
    try {
      await navigator.share(data);
    } catch {}
  } else {
    try {
      await navigator.clipboard.writeText(state.joinUrl);
      toast("اتنسخ اللينك ✅");
    } catch {
      toast(state.joinUrl);
    }
  }
});

$("btn-start").addEventListener("click", () => {
  socket.emit("startGame");
});

/* ------------------------------- كتابة الكلمة ------------------------------- */

$("btn-word").addEventListener("click", () => {
  const word = $("word-input").value.trim();
  if (word.length < 1) return toast("اكتب كلمة الأول");
  submitted.word = true;
  $("btn-word").disabled = true;
  socket.emit("submitWord", { word });
});

$("word-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("btn-word").click();
});

/* --------------------------------- الرسم --------------------------------- */

$("palette").addEventListener("click", (e) => {
  const btn = e.target.closest(".swatch[data-color]");
  if (btn) Pad.setColor(btn.dataset.color);
});

$("custom-color").addEventListener("input", (e) => Pad.setColor(e.target.value));

document.querySelector(".tool-scroll").addEventListener("click", (e) => {
  const btn = e.target.closest(".tbtn");
  if (btn) Pad.setTool(btn.dataset.tool);
});

$("sticker-bar").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-sticker]");
  if (btn) Pad.setSticker(btn.dataset.sticker);
});

$("size-range").addEventListener("input", (e) => Pad.setSize(e.target.value));

$("btn-undo").addEventListener("click", () => Pad.undo());
$("btn-redo").addEventListener("click", () => Pad.redo());
$("btn-mirror").addEventListener("click", () => Pad.toggleMirror());

$("btn-clear").addEventListener("click", () => {
  if (Pad.isEmpty()) return toast("اللوحة فاضية أصلاً 🙂");
  if (confirm("تمسح الرسمة كلها؟")) Pad.clearAll();
});

$("btn-draw-done").addEventListener("click", () => {
  if (submitted.draw) return;
  if (Pad.isEmpty()) return toast("ارسم حاجة قبل ما تخلص 😄");
  submitted.draw = true;
  Pad.freeze(true);
  $("btn-draw-done").disabled = true;
  $("btn-draw-done").textContent = "اتسلّمت ✅";
  socket.emit("submitDrawing", { image: Pad.toDataURL() });
  toast("تم! استنى الباقيين…");
});

/* -------------------------------- التخمين -------------------------------- */

$("guess-options").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-artist]");
  if (!btn || guessLocked) return;
  guessLocked = true;
  submitted.guess = true;
  document.querySelectorAll("#guess-options button").forEach((b) => {
    b.disabled = true;
    b.style.opacity = b === btn ? "1" : "0.45";
    if (b === btn) b.textContent = `✅ ${b.textContent}`;
  });
  socket.emit("submitGuess", { artistId: btn.dataset.artist });
});

/* -------------------------------- النتائج -------------------------------- */

$("results-actions").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  if (act === "next") socket.emit("nextRound");
  if (act === "new") {
    if (confirm("نرجّع الكل للوبي ونبدأ من جديد؟")) socket.emit("newGame");
  }
});

/* -------------------------------- الحالة -------------------------------- */

function resetLocalRound() {
  submitted = { word: false, draw: false, guess: false };
  guessLocked = false;
  Pad.reset();
  $("word-input").value = "";
  $("btn-word").disabled = false;
  $("btn-draw-done").disabled = false;
  $("btn-draw-done").textContent = "خلصت الرسمة ✅";
  $("guess-options").innerHTML = "";
}

function renderLobby(s) {
  $("lobby-code").textContent = s.code;
  $("lobby-count").textContent = s.players.length;

  if (s.joinUrl) {
    const data = qrDataUrl(s.joinUrl, 6);
    if (data) $("lobby-qr").src = data;
  }
  $("lobby-url").textContent = s.joinUrl || "";

  const list = $("lobby-players");
  list.innerHTML = "";
  for (const p of s.players) {
    const li = document.createElement("li");
    const tags = [];
    if (p.id === s.you) tags.push('<span class="you-tag">أنت</span>');
    if (p.id === s.hostId) tags.push('<span class="host-tag">المضيف</span>');
    li.innerHTML = `<span>${escapeHtml(p.name)}${tags.join("")}</span><span>${p.connected ? "🟢" : "⚪"}</span>`;
    list.appendChild(li);
  }

  const start = $("btn-start");
  const canStart = s.isHost && s.players.length >= 2;
  start.classList.toggle("hidden", !s.isHost);
  start.disabled = !canStart;
  $("lobby-hint").textContent = s.isHost
    ? s.players.length < 2
      ? "محتاجين لاعب تاني على الأقل · سيب الصفحة مفتوحة"
      : `جاهزين! ${s.players.length} لاعبين · سيب الصفحة مفتوحة`
    : "استنى المضيف يبدأ اللعبة…";
}

function renderWord(s) {
  startTicker(s.phaseEndsAt, "word-timer");
  if (submitted.word) {
    $("btn-word").disabled = true;
    $("word-input").value = $("word-input").value || store.word;
  }
  if (!$("word-input").value && store.word) $("word-input").value = store.word;
}

function renderDraw(s) {
  startTicker(s.phaseEndsAt, "draw-timer");
  $("draw-word").textContent = s.yourWord || "—";
  store.word = s.yourWord || "";
  if (s.drawingSubmitted && !submitted.draw) {
    submitted.draw = true;
    Pad.freeze(true);
    $("btn-draw-done").disabled = true;
    $("btn-draw-done").textContent = "اتسلّمت ✅";
  }
}

function renderWait(s) {
  const titles = {
    word: "كل واحد بيكتب كلمته ✍️",
    draw: "الكل بيرسم 🎨",
    guess: "الكل بيخمّن 🤔",
  };
  $("wait-title").textContent = titles[s.phase] || "استنى شوية…";

  const total = s.players.length;
  const done = s.players.filter((p) => p.submitted).length;
  $("wait-sub").textContent = `${done} من ${total} خلصوا`;

  const ul = $("wait-progress");
  ul.innerHTML = "";
  for (const p of s.players) {
    const li = document.createElement("li");
    li.innerHTML = `<span>${escapeHtml(p.name)}</span><span class="${p.submitted ? "done" : "pending"}">${
      p.submitted ? "✅ جاهز" : "⏳ لسه"
    }</span>`;
    ul.appendChild(li);
  }
}

function renderGuess(s) {
  startTicker(s.phaseEndsAt, "guess-timer");
  $("guess-img").src = s.card?.image || "";

  if (!guessLocked && !$("guess-options").children.length) {
    for (const o of s.artists) {
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.dataset.artist = o.id;
      btn.textContent = o.name;
      $("guess-options").appendChild(btn);
    }
  }
}

function renderResults(s) {
  $("results-round").textContent = s.round;

  const lb = $("leaderboard");
  lb.innerHTML = "";
  for (const p of s.leaderboard) {
    const li = document.createElement("li");
    li.innerHTML = `<span>${escapeHtml(p.name)}</span><span class="score">${p.score} نقطة</span>`;
    lb.appendChild(li);
  }

  const gl = $("guess-list");
  gl.innerHTML = "";
  for (const g of s.guessList) {
    const li = document.createElement("li");
    li.innerHTML = `<span>${escapeHtml(g.name)} خمّن <b>${escapeHtml(g.artistName)}</b></span>
      <span class="${g.correct ? "correct" : "wrong"}">${g.correct ? "صح ✅" : "غلط ❌"}</span>`;
    gl.appendChild(li);
  }

  const cards = $("results-cards");
  cards.innerHTML = "";
  for (const c of s.cards) {
    const div = document.createElement("div");
    div.className = "result-card";
    const guessed = c.guessedBy.length ? c.guessedBy.join("، ") : "محدش";
    div.innerHTML = `
      <img src="${c.image}" alt="رسمة ${escapeHtml(c.artistName)}">
      <div class="result-meta">
        <span class="artist">✏️ ${escapeHtml(c.artistName)}</span>
        <span class="word">${escapeHtml(c.word)}</span>
        <span class="guessed">عرّفها: ${escapeHtml(guessed)}</span>
      </div>`;
    cards.appendChild(div);
  }

  const actions = $("results-actions");
  actions.innerHTML = "";
  if (s.isHost) {
    const next = document.createElement("button");
    next.className = "btn btn-primary btn-wide";
    next.dataset.act = "next";
    next.textContent = "🔁 جولة جديدة";
    actions.appendChild(next);

    const fresh = document.createElement("button");
    fresh.className = "btn btn-ghost btn-wide";
    fresh.dataset.act = "new";
    fresh.textContent = "🏠 رجوع للوبي";
    actions.appendChild(fresh);
  } else {
    actions.innerHTML = `<p class="hint">استنى المضيف يبدأ جولة جديدة…</p>`;
  }
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

/* ------------------------------ استقبال الحالة ------------------------------ */

socket.on("state", (s) => {
  const prevPhase = state?.phase;
  state = s;
  store.playerId = s.you;

  if (prevPhase !== s.phase) {
    if (s.phase === "word") {
      resetLocalRound();
      $("word-input").value = "";
      $("word-input").focus();
    }
    if (s.phase === "draw") {
      Pad.reset();
      submitted.draw = false;
      $("btn-draw-done").disabled = false;
      $("btn-draw-done").textContent = "خلصت الرسمة ✅";
    }
    if (s.phase === "guess") {
      $("guess-options").innerHTML = "";
      guessLocked = false;
      submitted.guess = false;
    }
    if (s.phase === "results") {
      clearInterval(tickHandle);
    }
  }

  switch (s.phase) {
    case "lobby":
      renderLobby(s);
      showScreen("lobby");
      break;
    case "word":
      renderWord(s);
      showScreen(submitted.word ? "wait" : "word");
      if (submitted.word) renderWait(s);
      break;
    case "draw":
      renderDraw(s);
      if (submitted.draw) {
        renderWait(s);
        showScreen("wait");
      } else {
        showScreen("draw");
      }
      break;
    case "guess":
      renderGuess(s);
      if (submitted.guess) {
        renderWait(s);
        showScreen("wait");
      } else {
        showScreen("guess");
      }
      break;
    case "results":
      renderResults(s);
      showScreen("results");
      break;
    default:
      showScreen("home");
  }
});

socket.on("disconnect", () => {
  toast("الاتصال اتقطع… بنحاول نرجع");
});

socket.on("connect_error", () => {
  hideBoot();
});

socket.on("connect", () => {
  hideBoot();

  // إعادة الاتصال التلقائي بالغرفة (بس لو لسه مش في غرفة)
  if (socket.role) return;
  const code = store.code;
  const playerId = store.playerId;
  if (code && playerId) {
    showBoot("بنرجعك للغرفة… ↩️");
    socket.emit("joinRoom", { code, name: store.name, playerId }, (res) => {
      hideBoot();
      if (res?.error) {
        sessionStorage.removeItem("wdi_code");
        sessionStorage.removeItem("wdi_playerId");
        showScreen("home");
      }
    });
  }
});

/* ------------------------------ فتح بلينك غرفة ------------------------------ */

(function initFromUrl() {
  const params = new URLSearchParams(location.search);
  const room = (params.get("room") || "").toUpperCase();
  if (room.length === 4) {
    $("join-code").value = room;
  }
  // لو داخل من QR وعنده اسم محفوظ، نعبّيه
  if (store.name) $("home-name").value = store.name;
})();

// شاشة البداية مش محتاجة تقعد — بنخفيها فوراً
hideBoot();
