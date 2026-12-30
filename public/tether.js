// 🪢 Tether (optional, needs a MommaDock): the host sends ONE game stream (video + audio) to MommaDock, which
// fans it out to every guest. Without a MommaDock (or if it drops), lobbies use the normal direct streams.
// Seated guests' controller frames go guest -> MommaDock -> host on unreliable data channels.
// Voice, chat, ghosts and save states stay on the direct host <-> guest links (they are small).
(function () {
  "use strict";
  const TAG = "mommadock-tether\n";
  const enc = s => new TextEncoder().encode(s);
  const gathered = (pc, ms = 4000) => pc.iceGatheringState === "complete" ? Promise.resolve() : new Promise(res => {
    const t = setTimeout(res, ms);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); } });
  });
  // Socket with a JSON queue: next(t) resolves with the next message of type t (or an error message).
  function dockSocket(url) {
    const ws = new WebSocket(url);
    const q = [], waiters = [];
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (!m || typeof m.t !== "string") return;
      const i = waiters.findIndex(w => w.t === m.t || m.t === "error");
      if (i >= 0) waiters.splice(i, 1)[0].res(m); else if (q.length < 50) q.push(m);
    };
    const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("MommaDock unreachable")); });
    const next = (t, ms = 10000) => new Promise((res, rej) => {
      const i = q.findIndex(m => m.t === t || m.t === "error");
      if (i >= 0) return res(q.splice(i, 1)[0]);
      const w = { t, res }; waiters.push(w);
      setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); rej(new Error("MommaDock timed out")); } }, ms);
    });
    return { ws, opened, next, send: m => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); } };
  }
  // 🌊 SeaDuck (seaduck.js): after a link connects, measure it; if it's slow (or never connected) try the fastest
  // SeaDuck relay MommaDock offers, and keep it only if it is faster. self needs pc, ice, sock, _restart().
  const goodNode = n => n && typeof n.region === "string" && n.ice && Array.isArray(n.ice.urls)
    && n.ice.urls.every(u => /^turn:[^?\s]+\?transport=udp$/.test(u)) && typeof n.ice.username === "string" && typeof n.ice.credential === "string";
  async function turnNodes(self) {
    if (!self.sock || self.closed) return [];
    self.sock.send({ t: "turn" });
    const m = await self.sock.next("turn", 5000);
    return Array.isArray(m.nodes) ? m.nodes.filter(goodNode).slice(0, 8) : [];
  }
  async function bounce(self, failed) {
    const B = window.RH.SeaDuck;
    if (!B || self.bouncing || self.closed) return null;
    self.bouncing = true;
    const leg = { pc: self.pc, base: self.ice, failed, nodes: () => turnNodes(self), restart: () => self._restart() };
    let r = null;
    try { r = await B.decide(leg); } catch (e) { console.warn("seaduck", e); }
    self.bouncing = false;
    self.route = r;
    if (r?.route === "seaduck") self.stopKeep = B.keep(leg, r.region);
    if (r) self.onRoute?.(r);
    return r;
  }
  // Connected: check the route once. Failed before ever connecting (blocked path): try a SeaDuck before giving up.
  function watchLink(self, pc, onFail) {
    let seen = false;
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "connected" && !seen) { seen = true; setTimeout(() => bounce(self, false), 4000); }
      if (pc.connectionState === "failed" && !self.bouncing) {
        if (!seen && !self.triedSea) { self.triedSea = true; bounce(self, true).then(r => { if (r?.route !== "seaduck") onFail(); }); }
        else onFail();
      }
    });
  }
  const ticket = () => { const b = crypto.getRandomValues(new Uint8Array(18)); return window.RH.b64u.enc(b); };

  // Host side. Signs MommaDock's nonce with this browser's RetroDuck account key (MommaDock only lets
  // the account IDs in its MOMMA_HOSTS open a Tether).
  class TetherHost {
    constructor({ url, ice, onInput, onDown, onRoute }) {
      this.url = url; this.ice = ice || []; this.onRoute = onRoute || null;
      this.onInput = onInput; this.onDown = onDown || (() => {});
      this.pc = null; this.sock = null; this.lobby = null; this.up = false; this.closed = false;
      this.tx = { video: null, audio: null };
      this.tickets = new Map();          // guest id -> ticket
      this.seq = new Map();              // guest id -> last input seq
      this.kbps = 0;
    }
    async start() {
      const A = window.RH.Accounts, acct = await A.get(A.current());
      if (!acct?.secret || !window.nacl) throw new Error("no account key in this browser");
      const s = this.sock = dockSocket(this.url);
      await s.opened;
      s.ws.onclose = () => this._down("MommaDock closed the link");
      const { nonce, t } = await s.next("nonce");
      if (t !== "nonce") throw new Error("MommaDock refused");
      const sig = window.nacl.sign.detached(enc(TAG + nonce), window.RH.b64u.dec(acct.secret));
      s.send({ t: "host", pub: acct.pub, sig: window.RH.b64u.enc(sig) });
      const l = await s.next("lobby");
      if (l.t !== "lobby") throw new Error(l.msg || "MommaDock refused");
      this.lobby = l.id;
      const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice });
      this.tx.video = pc.addTransceiver("video", { direction: "sendonly" });
      this.tx.audio = pc.addTransceiver("audio", { direction: "sendonly" });
      const dc = pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
      dc.binaryType = "arraybuffer";
      dc.onmessage = e => this._input(e.data);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") { this.up = true; this._tune(); }
        if (pc.connectionState === "closed") this._down("Tether link lost");
      };
      watchLink(this, pc, () => this._down("Tether link lost"));
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      s.send({ t: "offer", sdp: pc.localDescription.sdp });
      const a = await s.next("answer");
      if (a.t !== "answer") throw new Error(a.msg || "MommaDock refused the stream");
      await pc.setRemoteDescription({ type: "answer", sdp: a.sdp });
      for (const [id, tk] of this.tickets) s.send({ t: "allow", who: id, ticket: tk });
      return this.lobby;
    }
    // ICE restart of the uplink (moving onto / off a SeaDuck): same link, new offer, MommaDock answers.
    async _restart() {
      const pc = this.pc;
      pc.restartIce();
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      await gathered(pc);
      this.sock.send({ t: "offer", sdp: pc.localDescription.sdp });
      const a = await this.sock.next("answer");
      if (a.t !== "answer") throw new Error(a.msg || "restart refused");
      await pc.setRemoteDescription({ type: "answer", sdp: a.sdp });
    }
    // The newest game track of each kind is what MommaDock fans out.
    setTrack(track) {
      const tx = track && this.tx[track.kind]; if (!tx) return;
      if (track.kind === "video") try { track.contentHint = "motion"; } catch {}
      tx.sender.replaceTrack(track).then(() => this._tune()).catch(() => {});
    }
    setBitrate(kbps) { this.kbps = Number(kbps) || 0; this._tune(); }
    _tune() {
      const s = this.tx.video?.sender; if (!s || !this.up || !this.kbps) return;
      try { const p = s.getParameters(); if (p.encodings?.[0]) { p.encodings[0].maxBitrate = this.kbps * 1000; s.setParameters(p).catch(() => {}); } } catch {}
    }
    // A ticket per guest: the host hands it to the guest over the hub's signaling, MommaDock checks it.
    allow(id) {
      let tk = this.tickets.get(id);
      if (!tk) { tk = ticket(); this.tickets.set(id, tk); this.sock?.send({ t: "allow", who: id, ticket: tk }); }
      return tk;
    }
    revoke(id) { if (this.tickets.delete(id)) this.sock?.send({ t: "revoke", who: id }); this.seq.delete(id); }
    seats(ids) {
      const k = JSON.stringify([...ids].sort());
      if (k === this.seatKey) return;
      this.seatKey = k; this.sock?.send({ t: "seats", who: [...ids] });
    }
    _input(data) {
      if (!(data instanceof ArrayBuffer) || data.byteLength !== 4 + window.RH.Net.wire.INPUT_BYTES) return;
      const who = new DataView(data).getUint32(0, true);
      if (!this.tickets.has(who)) return;
      const f = window.RH.Net.wire.decodeInput(data.slice(4));
      if (!f) return;
      let st = this.seq.get(who);
      if (!st) this.seq.set(who, st = { seq: -1, stale: 0 });
      if (!window.RH.Net.wire.seqNewer(st, f.seq)) return;   // older frame (or a duplicate); see netplay.js
      this.onInput(who, f.v);
    }
    _down(why) {
      if (this.closed) return;
      this.closed = true; this.up = false;
      try { this.pc?.close(); } catch {}
      try { this.sock?.ws.close(); } catch {}
      this.onDown(why);
    }
    close() { this.stopKeep?.(); this.onDown = () => {}; this._down(""); }
  }

  // Guest side: watch the host's stream through MommaDock with the ticket the host sent.
  class TetherView {
    constructor({ url, ice, lobby, who, ticket, onStream, onDown, onRoute }) {
      Object.assign(this, { url, ice: ice || [], lobby, who, ticket, onRoute: onRoute || null });
      this.onStream = onStream; this.onDown = onDown || (() => {});
      this.pc = null; this.dc = null; this.closed = false;
    }
    get channelOpen() { return this.dc?.readyState === "open"; }
    async start() {
      const s = this.sock = dockSocket(this.url);
      await s.opened;
      s.ws.onclose = () => this._down();
      await s.next("nonce");
      s.send({ t: "watch", lobby: this.lobby, who: this.who, ticket: this.ticket });
      const off = await s.next("offer");
      if (off.t !== "offer") throw new Error(off.msg || "MommaDock refused");
      const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice });
      const stream = new MediaStream();
      pc.ontrack = e => { stream.addTrack(e.track); this.onStream(stream); };
      pc.ondatachannel = e => { if (e.channel.label === "input") this.dc = e.channel; else try { e.channel.close(); } catch {} };
      pc.onconnectionstatechange = () => { if (pc.connectionState === "closed") this._down(); };
      watchLink(this, pc, () => this._down());
      await pc.setRemoteDescription({ type: "offer", sdp: off.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      s.send({ t: "answer", sdp: pc.localDescription.sdp });
    }
    // ICE restart: MommaDock makes a new offer on the same link, this browser answers with its new route.
    async _restart() {
      const pc = this.pc;
      this.sock.send({ t: "restart" });
      const off = await this.sock.next("offer");
      if (off.t !== "offer") throw new Error(off.msg || "restart refused");
      await pc.setRemoteDescription({ type: "offer", sdp: off.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      this.sock.send({ t: "answer", sdp: pc.localDescription.sdp });
      await this.sock.next("ok");
    }
    send(buf) { if (this.channelOpen) try { this.dc.send(buf); return true; } catch {} return false; }
    _down() {
      if (this.closed) return;
      this.closed = true;
      try { this.pc?.close(); } catch {}
      try { this.sock?.ws.close(); } catch {}
      this.onDown();
    }
    close() { this.stopKeep?.(); this.onDown = () => {}; this._down(); }
  }

  // Signs MommaDock's nonce with this browser's RetroDuck account key (also used by pondlink.js).
  async function signNonce(nonce) {
    const A = window.RH.Accounts, acct = await A.get(A.current());
    if (!acct?.secret || !window.nacl) throw new Error("no account key in this browser");
    const sig = window.nacl.sign.detached(enc(TAG + nonce), window.RH.b64u.dec(acct.secret));
    return { pub: acct.pub, sig: window.RH.b64u.enc(sig) };
  }
  window.RH = Object.assign(window.RH || {}, { Tether: { TetherHost, TetherView, dockSocket, signNonce } });
})();
