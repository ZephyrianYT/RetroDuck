// 🌐 Pond link: this browser as a signed-in member of the MommaDock Pond in the hub's TETHER_URL.
// Sees the Pond board (this Pond's lobbies + lobbies from linked Ponds, each with origin_pond) and can list one
// lobby. Admins of that Pond can add / remove members. Needs tether.js (dock socket + account signing).
(function () {
  "use strict";
  class PondLink {
    constructor(url, { onBoard, onMembers, onClose } = {}) {
      this.url = url; this.onBoard = onBoard || (() => {}); this.onMembers = onMembers || (() => {}); this.onClose = onClose || (() => {});
      this.sock = null; this.pond = ""; this.you = ""; this.admin = false; this.board = []; this.closed = false; this.lastKey = "";
    }
    async start() {
      const T = window.RH.Tether;
      const s = this.sock = T.dockSocket(this.url);
      await s.opened;
      const { nonce, t } = await s.next("nonce");
      if (t !== "nonce") throw new Error("MommaDock refused");
      s.send({ t: "member", ...(await T.signNonce(nonce)) });
      const w = await s.next("welcome");
      if (w.t !== "welcome") throw new Error(w.msg || "not a member of this Pond");
      this.pond = String(w.pond || ""); this.you = String(w.you || ""); this.admin = w.admin === true;
      const first = await s.next("board");
      this._board(first);
      s.ws.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m?.t === "board") this._board(m);
        else if (m?.t === "lag") { const w = this.lagWait; this.lagWait = null; w?.(m); }
        else if (m?.t === "members") this.onMembers({ list: arr(m.list), fixed: arr(m.fixed), open: m.open === true, pondKey: String(m.pondKey || "") });
      };
      s.ws.onclose = () => { if (!this.closed) { this.closed = true; this.onClose(); } };
      return this;
    }
    _board(m) { this.board = Array.isArray(m.lobbies) ? m.lobbies.slice(0, 300) : []; this.onBoard(this.board); }
    // List (or update) this browser's lobby. Sent only when something changed.
    announce(lobby) {
      const key = JSON.stringify(lobby);
      if (key === this.lastKey) return;
      this.lastKey = key; this.sock?.send({ t: "announce", lobby });
    }
    withdraw() { this.lastKey = ""; this.sock?.send({ t: "withdraw" }); }
    members() { this.sock?.send({ t: "admin.list" }); }
    // 🪿 V-Formation lag map (account IDs + ms only). report: [{ a, b, ms, loss }], busy: IDs relaying in my lobby.
    lagReport(samples, busy) { this.sock?.send({ t: "lag.report", samples: samples.slice(0, 16), busy: busy.slice(0, 8) }); }
    lagAsk(ids) {
      return new Promise(res => {
        if (!this.sock || this.closed) return res(null);
        this.lagWait?.(null);
        const timer = setTimeout(() => { if (this.lagWait === done) this.lagWait = null; res(null); }, 4000);
        const done = m => { clearTimeout(timer); res(m); };
        this.lagWait = done;
        this.sock.send({ t: "lag.ask", ids: ids.slice(0, 12) });
      });
    }
    setMember(id, on) { this.sock?.send({ t: "admin.set", id, on: !!on }); }
    close() { this.closed = true; try { this.sock?.ws.close(); } catch {} }
  }
  const arr = a => Array.isArray(a) ? a.filter(x => typeof x === "string" && /^[0-9A-F]{16}$/.test(x)) : [];
  window.RH = Object.assign(window.RH || {}, { PondLink });
})();
