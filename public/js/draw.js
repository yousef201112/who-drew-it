/*
 * draw.js — محرك الرسم للعبة "مين رسمها؟"
 * أدوات: قلم · ماركر · نيون · رش · خط · مربع · دايرة · تعبئة · ستيكر · مسح
 * + تماثل · تراجع/إعادة · كامل للماوس واللمس
 */

const Pad = (() => {
  const main = document.getElementById("pad");
  const over = document.getElementById("pad-overlay");
  const ctx = main.getContext("2d");
  const octx = over.getContext("2d");
  const W = main.width;
  const H = main.height;

  const state = {
    tool: "pen",
    color: "#2b2b2b",
    size: 7,
    sticker: "⭐",
    mirror: false,
    frozen: false,
  };

  let ops = [];
  let snapshots = [[]];
  let redoStack = [];
  let current = null;
  let drawing = false;
  let hasImage = false; // هل فيه تعبئة/صورة في الرسم

  /* ------------------------------ أدوات عامة ------------------------------ */

  function hexToRgb(hex) {
    const h = hex.replace("#", "");
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ];
  }

  function mulberry32(seed) {
    let t = seed >>> 0;
    return function () {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clearSurface(c) {
    c.clearRect(0, 0, W, H);
  }

  function whitePaper(c) {
    c.save();
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, W, H);
    c.restore();
  }

  /* ------------------------------ رسم العمليات ------------------------------ */

  function pathOf(c, op, mirror) {
    const mx = (p) => (mirror ? W - p.x : p.x);
    c.beginPath();
    if (!op.pts || !op.pts.length) return false;
    c.moveTo(mx(op.pts[0]), op.pts[0].y);
    if (op.pts.length === 1) {
      c.lineTo(mx(op.pts[0]) + 0.1, op.pts[0].y + 0.1);
    } else {
      for (let i = 1; i < op.pts.length; i++) c.lineTo(mx(op.pts[i]), op.pts[i].y);
    }
    return true;
  }

  function paintStroke(c, op, mirror) {
    const mx = (p) => (mirror ? W - p.x : p.x);
    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    if (op.t === "eraser") {
      c.globalCompositeOperation = "source-over";
      c.strokeStyle = "#ffffff";
      c.lineWidth = op.size * 2.6;
      if (pathOf(c, op, mirror)) c.stroke();
    } else if (op.t === "marker") {
      c.globalAlpha = 0.4;
      c.strokeStyle = op.color;
      c.lineWidth = op.size * 2.4;
      if (pathOf(c, op, mirror)) c.stroke();
      c.globalAlpha = 0.22;
      c.lineWidth = op.size * 3.4;
      if (pathOf(c, op, mirror)) c.stroke();
    } else if (op.t === "neon") {
      c.shadowColor = op.color;
      c.shadowBlur = Math.max(12, op.size * 2.2);
      c.strokeStyle = op.color;
      c.lineWidth = op.size;
      if (pathOf(c, op, mirror)) c.stroke();
      c.shadowBlur = 0;
      c.strokeStyle = "#ffffff";
      c.lineWidth = Math.max(1, op.size * 0.35);
      if (pathOf(c, op, mirror)) c.stroke();
    } else if (op.t === "spray") {
      const rand = mulberry32(op.seed);
      const radius = op.size * 2.1;
      c.fillStyle = op.color;
      c.globalAlpha = 0.5;
      for (const p of op.pts) {
        for (let i = 0; i < 7; i++) {
          const ang = rand() * Math.PI * 2;
          const dist = Math.sqrt(rand()) * radius;
          const x = mx(p) + Math.cos(ang) * dist;
          const y = p.y + Math.sin(ang) * dist;
          c.beginPath();
          c.arc(x, y, Math.max(0.8, op.size * 0.16), 0, Math.PI * 2);
          c.fill();
        }
      }
    } else {
      c.strokeStyle = op.color;
      c.lineWidth = op.size;
      if (pathOf(c, op, mirror)) c.stroke();
    }

    c.restore();
  }

  function paintShape(c, op, mirror) {
    const mx = (p) => (mirror ? W - p.x : p.x);
    const a = { x: mx(op.a), y: op.a.y };
    const b = { x: mx(op.b), y: op.b.y };
    c.save();
    c.strokeStyle = op.color;
    c.lineWidth = op.size;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.globalAlpha = 0.95;

    if (op.t === "line") {
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
    } else if (op.t === "rect") {
      c.beginPath();
      c.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      c.stroke();
    } else if (op.t === "circle") {
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2;
      const ry = Math.abs(b.y - a.y) / 2;
      c.beginPath();
      c.ellipse(cx, cy, Math.max(rx, 1), Math.max(ry, 1), 0, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
  }

  function paintSticker(c, op, mirror) {
    const x = mirror ? W - op.p.x : op.p.x;
    c.save();
    c.globalAlpha = 1;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = `${Math.max(46, op.size * 5)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
    c.fillText(op.ch, x, op.p.y);
    c.restore();
  }

  function paintOp(c, op) {
    if (op.t === "image") {
      const img = op.img;
      if (img && img.complete && img.naturalWidth) {
        c.save();
        c.globalAlpha = 1;
        c.drawImage(img, 0, 0, W, H);
        c.restore();
      }
      return;
    }
    if (op.t === "sticker") {
      paintSticker(c, op, false);
      if (op.m) paintSticker(c, op, true);
      return;
    }
    if (op.t === "line" || op.t === "rect" || op.t === "circle") {
      paintShape(c, op, false);
      if (op.m) paintShape(c, op, true);
      return;
    }
    paintStroke(c, op, false);
    if (op.m) paintStroke(c, op, true);
  }

  /* ------------------------------ إعادة الرسم ------------------------------ */

  function redrawMain() {
    whitePaper(ctx);
    hasImage = false;
    for (const op of ops) {
      if (op.t === "image") hasImage = true;
      paintOp(ctx, op);
    }
    updateButtons();
  }

  function redrawOverlay() {
    clearSurface(octx);
    if (current) paintOp(octx, current);
  }

  function commit() {
    snapshots.push(ops.slice());
    redoStack.length = 0;
    updateButtons();
  }

  /* ------------------------------- التعبئة ------------------------------- */

  function floodFill(px, py, hex) {
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    if (x0 < 0 || y0 < 0 || x0 >= W || y0 >= H) return false;

    const imgData = ctx.getImageData(0, 0, W, H);
    const d = imgData.data;
    const [fr, fg, fb] = hexToRgb(hex);
    const si = (y0 * W + x0) * 4;
    const tr = d[si];
    const tg = d[si + 1];
    const tb = d[si + 2];

    if (Math.abs(tr - fr) < 6 && Math.abs(tg - fg) < 6 && Math.abs(tb - fb) < 6) return false;

    const tol = 42;
    const match = (i) =>
      Math.abs(d[i] - tr) <= tol && Math.abs(d[i + 1] - tg) <= tol && Math.abs(d[i + 2] - tb) <= tol;
    const matchXY = (x, y) => match((y * W + x) * 4);

    // تعبئة بالـ spans (أسرع بكتير من بكسل-ببكسل)
    const stack = [x0, y0];
    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      if (!matchXY(x, y)) continue;

      let x1 = x;
      while (x1 > 0 && matchXY(x1 - 1, y)) x1--;
      let x2 = x;
      while (x2 < W - 1 && matchXY(x2 + 1, y)) x2++;

      for (let xi = x1; xi <= x2; xi++) {
        const i = (y * W + xi) * 4;
        d[i] = fr;
        d[i + 1] = fg;
        d[i + 2] = fb;
        d[i + 3] = 255;
      }

      for (let xi = x1; xi <= x2; xi++) {
        if (y > 0 && matchXY(xi, y - 1) && (xi === x1 || !matchXY(xi - 1, y - 1))) {
          stack.push(xi, y - 1);
        }
        if (y < H - 1 && matchXY(xi, y + 1) && (xi === x1 || !matchXY(xi - 1, y + 1))) {
          stack.push(xi, y + 1);
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return true;
  }

  function applyFill(px, py) {
    const ok = floodFill(px, py, state.color);
    if (!ok) return;

    const url = main.toDataURL("image/jpeg", 0.85);
    const img = new Image();
    img.onload = () => redrawMain();
    img.src = url;
    ops = [{ t: "image", img }];
    commit();
  }

  /* ------------------------------ أحداث المؤشر ------------------------------ */

  function pointFrom(ev) {
    const rect = over.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / rect.width) * W;
    const y = ((ev.clientY - rect.top) / rect.height) * H;
    return {
      x: Math.max(0, Math.min(W, x)),
      y: Math.max(0, Math.min(H, y)),
    };
  }

  function begin(ev) {
    if (state.frozen) return;
    ev.preventDefault();

    const p = pointFrom(ev);
    const tool = state.tool;

    if (tool === "fill") {
      applyFill(p.x, p.y);
      return;
    }

    if (tool === "sticker") {
      ops.push({ t: "sticker", ch: state.sticker, p, size: state.size, m: state.mirror });
      commit();
      redrawMain();
      return;
    }

    drawing = true;
    try {
      over.setPointerCapture?.(ev.pointerId);
    } catch {}

    if (tool === "line" || tool === "rect" || tool === "circle") {
      current = { t: tool, a: p, b: p, color: state.color, size: state.size, m: state.mirror };
    } else {
      current = {
        t: tool === "eraser" ? "eraser" : tool,
        pts: [p],
        color: state.color,
        size: state.size,
        seed: Math.floor(Math.random() * 1e9),
        m: state.mirror,
      };
    }
    redrawOverlay();
  }

  function move(ev) {
    if (!drawing || !current) return;
    ev.preventDefault();
    const p = pointFrom(ev);

    if (current.pts) {
      const last = current.pts[current.pts.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) < 1.2) return;
      current.pts.push(p);
    } else {
      current.b = p;
    }
    redrawOverlay();
  }

  function end(ev) {
    if (!drawing || !current) return;
    if (ev) ev.preventDefault();
    drawing = false;
    ops.push(current);
    current = null;
    commit();
    redrawMain();
    clearSurface(octx);
  }

  over.addEventListener("pointerdown", begin);
  over.addEventListener("pointermove", move);
  over.addEventListener("pointerup", end);
  over.addEventListener("pointercancel", end);
  over.addEventListener("pointerleave", (ev) => {
    if (drawing && ev.buttons === 0) end(ev);
  });
  over.addEventListener("contextmenu", (ev) => ev.preventDefault());

  /* -------------------------------- الواجهة -------------------------------- */

  function updateButtons() {
    document.querySelectorAll(".tbtn").forEach((el) => {
      const t = el.dataset.tool;
      const active =
        t === state.tool ||
        (t === "eraser" && state.tool === "eraser");
      el.classList.toggle("active", active);
    });

    document.querySelectorAll("#palette .swatch[data-color]").forEach((el) => {
      el.classList.toggle("active", el.dataset.color.toLowerCase() === state.color.toLowerCase());
    });

    const dot = document.getElementById("size-dot");
    if (dot) {
      const d = Math.max(6, Math.min(26, state.size));
      dot.style.width = `${d}px`;
      dot.style.height = `${d}px`;
      dot.style.background = state.tool === "eraser" ? "#c9c0d8" : state.color;
    }

    const mirrorBtn = document.getElementById("btn-mirror");
    if (mirrorBtn) mirrorBtn.classList.toggle("active", state.mirror);

    const undoBtn = document.getElementById("btn-undo");
    if (undoBtn) undoBtn.disabled = snapshots.length <= 1;
    const redoBtn = document.getElementById("btn-redo");
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;

    const bar = document.getElementById("sticker-bar");
    if (bar) bar.classList.toggle("show", state.tool === "sticker");

    const range = document.getElementById("size-range");
    if (range && Number(range.value) !== state.size) range.value = String(state.size);
  }

  /* --------------------------------- API --------------------------------- */

  function setTool(tool) {
    state.tool = tool;
    updateButtons();
  }

  function setColor(color) {
    state.color = color;
    if (state.tool === "eraser") state.tool = "pen";
    updateButtons();
  }

  function setSize(n) {
    state.size = Math.max(2, Math.min(40, Number(n) || 7));
    updateButtons();
  }

  function setSticker(ch) {
    state.sticker = ch;
    state.tool = "sticker";
    document.querySelectorAll("#sticker-bar button").forEach((b) => {
      b.classList.toggle("active", b.dataset.sticker === ch);
    });
    updateButtons();
  }

  function toggleMirror() {
    state.mirror = !state.mirror;
    updateButtons();
  }

  function undo() {
    if (snapshots.length <= 1) return;
    redoStack.push(ops.slice());
    snapshots.pop();
    ops = snapshots[snapshots.length - 1].slice();
    redrawMain();
  }

  function redo() {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    snapshots.push(next.slice());
    ops = snapshots[snapshots.length - 1].slice();
    redrawMain();
  }

  function clearAll() {
    ops = [];
    hasImage = false;
    commit();
    redrawMain();
    clearSurface(octx);
  }

  function isEmpty() {
    return ops.length === 0;
  }

  function toDataURL() {
    const out = document.createElement("canvas");
    out.width = W;
    out.height = H;
    const octx2 = out.getContext("2d");
    octx2.fillStyle = "#ffffff";
    octx2.fillRect(0, 0, W, H);
    octx2.drawImage(main, 0, 0);
    return out.toDataURL("image/jpeg", 0.85);
  }

  function reset() {
    ops = [];
    snapshots = [[]];
    redoStack = [];
    current = null;
    drawing = false;
    hasImage = false;
    state.tool = "pen";
    state.color = "#2b2b2b";
    state.size = 7;
    state.mirror = false;
    state.frozen = false;
    whitePaper(ctx);
    clearSurface(octx);
    const range = document.getElementById("size-range");
    if (range) range.value = "7";
    updateButtons();
  }

  function freeze(v) {
    state.frozen = v;
  }

  whitePaper(ctx);
  updateButtons();

  return {
    setTool,
    setColor,
    setSize,
    setSticker,
    toggleMirror,
    undo,
    redo,
    clearAll,
    isEmpty,
    toDataURL,
    reset,
    freeze,
    updateButtons,
  };
})();
