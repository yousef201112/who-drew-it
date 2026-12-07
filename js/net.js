/*
 * net.js — طبقة الاتصال (P2P عبر WebRTC / PeerJS)
 * صانع الغرفة = السيرفر. الباقيين يتصلوا بيه مباشرة من المتصفح.
 * بيوفّر واجهة شبيهة بـ Socket.IO:  socket.on / socket.emit
 */

(function (global) {
  "use strict";

  const PREFIX = "wdi1-";
  const JOIN_TIMEOUT = 20000;
  const CALL_TIMEOUT = 20000;

  // سيرفرات للاتصال: STUN مجاني + TURN مجاني (يساعد في شبكات الموبايل)
  const ICE = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      {
        urls: "turn:openrelay.metered.ca:80",
        username: "openrelayproject",
        credential: "openrelayproject",
      },
      {
        urls: "turn:openrelay.metered.ca:443",
        username: "openrelayproject",
        credential: "openrelayproject",
      },
      {
        urls: "turn:openrelay.metered.ca:443?transport=tcp",
        username: "openrelayproject",
        credential: "openrelayproject",
      },
    ],
    iceCandidatePoolSize: 4,
  };

  function peerOptions() {
    return { debug: 0, config: ICE };
  }

  const ACTIONS = {
    startGame: function (code, pid) {
      return global.RoomEngine.startGame(code, pid);
    },
    submitWord: function (code, pid, data) {
      return global.RoomEngine.submitWord(code, pid, data && data.word);
    },
    submitDrawing: function (code, pid, data) {
      return global.RoomEngine.submitDrawing(code, pid, data && data.image);
    },
    submitGuess: function (code, pid, data) {
      return global.RoomEngine.submitGuess(code, pid, data && data.artistId);
    },
    nextRound: function (code, pid) {
      return global.RoomEngine.nextRound(code, pid);
    },
    newGame: function (code, pid) {
      return global.RoomEngine.newGame(code, pid);
    },
  };

  function baseUrl() {
    return global.location.origin + global.location.pathname;
  }

  function NetSocket() {
    this.handlers = {};
    this.role = null; // 'host' | 'guest'
    this.peer = null;
    this.code = null;
    this.playerId = null;
    this.hostConn = null;
    this.conns = new Map(); // conn.peer -> { conn, playerId }
    this.pending = new Map(); // call id -> cb
    this.seq = 0;
  }

  NetSocket.prototype.on = function (ev, fn) {
    (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    return this;
  };

  NetSocket.prototype.fire = function (ev, data) {
    const list = (this.handlers[ev] || []).slice();
    for (const fn of list) {
      try {
        fn(data);
      } catch (e) {
        console.error("[net] handler", ev, e);
      }
    }
  };

  /* ------------------------------- emit ------------------------------- */

  NetSocket.prototype.emit = function (ev, data, cb) {
    let payload = data;
    let callback = cb;
    if (typeof data === "function") {
      callback = data;
      payload = {};
    }
    payload = payload || {};

    if (ev === "createRoom") return this._create(payload, callback);
    if (ev === "joinRoom") {
      if (this.role === "host") {
        if (callback) callback({ ok: true, code: this.code, playerId: this.playerId });
        return;
      }
      if (this.role === "guest") {
        if (callback) callback({ ok: true, code: this.code, playerId: this.playerId });
        return;
      }
      return this._join(payload, callback);
    }
    if (this.role === "host") return this._local(ev, payload, callback);
    if (this.role === "guest") return this._call(ev, payload, callback);
    if (callback) callback({ error: "مش متصل" });
  };

  /* ------------------------------ المضيف ------------------------------ */

  NetSocket.prototype._create = function (payload, cb) {
    this._pendingCreate = payload;
    this._hostAttempt(payload, cb, 0);
  };

  NetSocket.prototype._hostAttempt = function (payload, cb, attempt) {
    const engine = global.RoomEngine;
    const res = engine.createHost(payload.name);
    if (res.error) {
      if (cb) cb(res);
      return;
    }

    const peerId = PREFIX + res.code;
    let peer;
    try {
      peer = new global.Peer(peerId, peerOptions());
    } catch (e) {
      engine.discard(res.code);
      if (cb) cb({ error: "المتصفح مش بيدعم الاتصال المباشر" });
      return;
    }

    let done = false;
    this.peer = peer;

    peer.on("open", () => {
      if (done) return;
      done = true;
      this.role = "host";
      this.code = res.code;
      this.playerId = res.playerId;

      engine.setNotifier((room) => this._broadcast(room));
      this._startHostBC(res.code);
      if (cb) cb({ ok: true, code: res.code, playerId: res.playerId });
      this.fire("connect");
      this._broadcast(engine.getRoom(res.code));
    });

    peer.on("error", (err) => {
      const type = err && err.type;
      if (!done) {
        if (type === "unavailable-id" || type === "network" || type === "server-error") {
          try {
            peer.destroy();
          } catch (e) {}
          engine.discard(res.code);
          if (attempt < 5) {
            setTimeout(() => this._hostAttempt(payload, cb, attempt + 1), 250);
            return;
          }
        }
        done = true;
        if (cb) cb({ error: "مقدرناش نفتح الغرفة، جرّب تاني" });
        this.fire("connect_error");
        return;
      }
      console.warn("[net] peer error", type);
    });

    peer.on("disconnected", () => {
      try {
        peer.reconnect();
      } catch (e) {}
    });

    peer.on("connection", (conn) => this._onGuestConn(conn));
  };

  NetSocket.prototype._becomeHostReady = function () {
    this.fire("connect");
  };

  NetSocket.prototype._onGuestConn = function (conn) {
    const rec = { conn: conn, playerId: null };
    this.conns.set(conn.peer, rec);

    conn.on("data", (msg) => this._onGuestMsg(conn, msg));

    conn.on("close", () => this._guestGone(conn));
    conn.on("error", () => this._guestGone(conn));
  };

  NetSocket.prototype._onGuestMsg = function (conn, msg) {
    if (!msg || msg.t !== "call") return;
    const rec = this.conns.get(conn.peer);
    let result = { ok: true };

    try {
      if (msg.ev === "joinRoom") {
        result = global.RoomEngine.join(msg.data && msg.data.code, msg.data && msg.data.name, msg.data && msg.data.playerId);
        if (result && !result.error && rec) rec.playerId = result.playerId;
        if (result && result.code) result = { ok: true, code: result.code, playerId: result.playerId };
        // نبعت الحالة للاعب الجديد بعد ما عرفناه
        if (rec && rec.playerId && result && result.ok) {
          this._broadcast(global.RoomEngine.getRoom(this.code));
        }
      } else {
        const pid = rec && rec.playerId;
        const action = ACTIONS[msg.ev];
        if (!pid) result = { error: "لسه ما دخلتش الغرفة" };
        else if (!action) result = { error: "أمر غير معروف" };
        else {
          action(this.code, pid, msg.data || {});
          result = { ok: true };
        }
      }
    } catch (e) {
      result = { error: "حصل خطأ في الغرفة" };
    }

    try {
      if (conn.open) conn.send({ t: "reply", id: msg.id, data: result });
    } catch (e) {}
  };

  NetSocket.prototype._guestGone = function (conn) {
    const rec = this.conns.get(conn.peer);
    if (!rec) return;
    this.conns.delete(conn.peer);

    // لو اللاعب لسه متصل من جهاز/تاب تاني، مانعلّموش إنه خرج
    if (rec.playerId) {
      let stillHere = false;
      this.conns.forEach((r) => {
        if (r.playerId === rec.playerId && r.conn.open) stillHere = true;
      });
      if (!stillHere) global.RoomEngine.disconnect(this.code, rec.playerId);
    }
    this._broadcast(global.RoomEngine.getRoom(this.code));
  };

  NetSocket.prototype._local = function (ev, payload, cb) {
    const action = ACTIONS[ev];
    let res = { ok: true };
    if (action) {
      action(this.code, this.playerId, payload);
    } else {
      res = { error: "أمر غير معروف" };
    }
    if (cb) cb(res);
  };

  NetSocket.prototype._broadcast = function (room) {
    if (!room) return;
    const base = baseUrl();
    const waiting = [];

    room.players.forEach((p) => {
      const st = global.RoomEngine.stateFor(room, p.id, base);
      if (p.id === this.playerId) {
        this.fire("state", st);
        return;
      }
      this.conns.forEach((rec) => {
        if (rec.playerId === p.id && rec.conn.open) {
          try {
            rec.conn.send({ t: "state", data: st });
          } catch (e) {
            waiting.push(e);
          }
        }
      });
    });
  };

  /* --------------------- قناة محلية (نفس الجهاز/المتصفح) --------------------- */

  function bcSupported() {
    return typeof global.BroadcastChannel === "function";
  }

  function fakeConn(key, sendFn) {
    return {
      peer: key,
      open: true,
      send: function (msg) {
        try {
          sendFn(msg);
        } catch (e) {
          console.warn("[net] local send failed", e);
        }
      },
      on: function () {},
      close: function () {
        this.open = false;
      },
    };
  }

  NetSocket.prototype._startHostBC = function (code) {
    if (!bcSupported() || this.bc) return;
    this.bcName = "wdi-bc-" + code;
    this.bc = new global.BroadcastChannel(this.bcName);
    this.bc.onmessage = (ev) => {
      const m = ev.data;
      if (!m || m.role !== "guest" || !m.sid) return;
      const key = "bc-" + m.sid;
      let rec = this.conns.get(key);
      if (!rec) {
        const conn = fakeConn(key, (msg) => this._bcSendTo(m.sid, msg));
        rec = { conn: conn, playerId: null };
        this.conns.set(key, rec);
      }
      if (m.t === "ping") {
        this._bcSendTo(m.sid, { t: "pong" });
        return;
      }
      this._onGuestMsg(rec.conn, m);
    };
  };

  NetSocket.prototype._bcSendTo = function (sid, msg) {
    if (!this.bc) return;
    this.bc.postMessage(Object.assign({ role: "host", to: sid }, msg));
  };

  /* ------------------------------ الضيف ------------------------------ */

  NetSocket.prototype._join = function (payload, cb) {
    const code = String(payload.code || "").trim().toUpperCase();
    if (code.length !== 4) {
      if (cb) cb({ error: "كود الغرفة 4 حروف" });
      return;
    }

    // 1) لو صاحب الغرفة على نفس الجهاز، بنستخدم قناة محلية (أسرع وأضمن)
    if (bcSupported()) {
      const sid = "g" + Math.random().toString(36).slice(2, 9);
      const bc = new global.BroadcastChannel("wdi-bc-" + code);
      let settled = false;
      let answered = false;

      const viaPeer = () => {
        if (settled) return;
        settled = true;
        try {
          bc.close();
        } catch (e) {}
        this.bc = null;
        this._joinPeer(code, payload, cb);
      };

      bc.onmessage = (ev) => {
        const m = ev.data;
        if (!m || m.role !== "host" || m.to !== sid) return;

        if (m.t === "pong" && !answered) {
          answered = true;
          settled = true;
          this.bc = bc;
          this.bcSid = sid;
          this.hostConn = fakeConn("bc-host", (msg) =>
            bc.postMessage(Object.assign({ role: "guest", sid: sid }, msg))
          );
          this._call(
            "joinRoom",
            { code: code, name: payload.name, playerId: payload.playerId },
            (res) => {
              if (!res || res.error) {
                try {
                  bc.close();
                } catch (e) {}
                if (cb) cb(res || { error: "مقدرناش ندخل الغرفة" });
                return;
              }
              this.role = "guest";
              this.code = res.code || code;
              this.playerId = res.playerId;
              if (cb) cb({ ok: true, code: this.code, playerId: this.playerId });
              this.fire("connect");
            }
          );
          return;
        }

        if (m.t === "state") this.fire("state", m.data);
        else if (m.t === "reply") {
          const fn = this.pending.get(m.id);
          if (fn) {
            this.pending.delete(m.id);
            fn(m.data);
          }
        }
      };

      bc.postMessage({ role: "guest", sid: sid, t: "ping" });
      setTimeout(viaPeer, 800);
      return;
    }

    this._joinPeer(code, payload, cb);
  };

  NetSocket.prototype._joinPeer = function (code, payload, cb) {

    let peer;
    try {
      peer = new global.Peer(peerOptions());
    } catch (e) {
      if (cb) cb({ error: "المتصفح مش بيدعم الاتصال المباشر" });
      return;
    }
    this.peer = peer;

    peer.on("open", () => {
      const conn = peer.connect(PREFIX + code, { reliable: true });
      this.hostConn = conn;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (cb) cb({ error: "مقدرناش نوصل للغرفة، اتأكد من الكود والنت" });
        try {
          conn.close();
        } catch (e) {}
      }, JOIN_TIMEOUT);

      conn.on("open", () => {
        this._call(
          "joinRoom",
          { code: code, name: payload.name, playerId: payload.playerId },
          (res) => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            if (!res || res.error) {
              if (cb) cb(res || { error: "مقدرناش ندخل الغرفة" });
              try {
                conn.close();
              } catch (e) {}
              return;
            }
            this.role = "guest";
            this.code = res.code || code;
            this.playerId = res.playerId;
            if (cb) cb({ ok: true, code: this.code, playerId: this.playerId });
            this.fire("connect");
          }
        );
      });

      conn.on("data", (msg) => {
        if (!msg) return;
        if (msg.t === "state") this.fire("state", msg.data);
        else if (msg.t === "reply") {
          const fn = this.pending.get(msg.id);
          if (fn) {
            this.pending.delete(msg.id);
            fn(msg.data);
          }
        }
      });

      conn.on("close", () => this.fire("disconnect"));
      conn.on("error", () => this.fire("disconnect"));
    });

    peer.on("error", (err) => {
      const type = err && err.type;
      if (type === "peer-unavailable") {
        if (cb) cb({ error: "مفيش غرفة بالكود ده — اتأكد من صاحب الغرفة" });
      } else if (type === "network" || type === "server-error") {
        if (cb) cb({ error: "مشكلة في الشبكة، جرّب تاني" });
      } else if (cb) {
        cb({ error: "مقدرناش نتصل، جرّب تاني" });
      }
      this.fire("connect_error");
    });

    peer.on("disconnected", () => {
      try {
        peer.reconnect();
      } catch (e) {}
    });
  };

  NetSocket.prototype._call = function (ev, payload, cb) {
    const conn = this.hostConn;
    if (!conn || !conn.open) {
      if (cb) cb({ error: "الاتصال بصاحب الغرفة اتقطع" });
      return;
    }

    const id = "c" + ++this.seq;
    const timer = setTimeout(() => {
      if (!this.pending.has(id)) return;
      this.pending.delete(id);
      if (cb) cb({ error: "صاحب الغرفة مش بيرد" });
    }, CALL_TIMEOUT);

    this.pending.set(id, (res) => {
      clearTimeout(timer);
      if (cb) cb(res);
    });

    try {
      conn.send({ t: "call", id: id, ev: ev, data: payload });
    } catch (e) {
      clearTimeout(timer);
      this.pending.delete(id);
      if (cb) cb({ error: "مقدرناش نبعت الأمر" });
    }
  };

  global.Net = {
    create: function () {
      return new NetSocket();
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
