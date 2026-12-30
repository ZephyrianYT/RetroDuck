// 🪿 Relay assist (co-op lobbies, opt-in, NEW and not yet tested on real networks).
// When one guest's link to the host is clearly worse than everyone else's, a well-connected guest (the relayer)
// re-sends the host's game stream to them over a second WebRTC link, and passes their controller frames on to the
// host. The weak guest's own direct link stays open the whole time (voice, chat, input, and the fallback picture).
//
// Who decides: the host's page (it already measures every direct link). The hub only lets two guests signal each
// other after the host named them as a pair AND both opted in (a guest-to-guest link shows each one's IP address
// to the other). One hop only, one weak player per relayer.
//
// This file has two parts: Planner (pure logic, no browser APIs; unit-tested in tests/relay-assist-test.mjs) and the
// two WebRTC ends (RelayServe on the relayer, RelayView on the weak guest).
(function (root) {
  "use strict";
  const RULES = {
    WEAK_RTT_MIN: 120,     // ms: a link under this is never "weak" by ping alone
    WEAK_RTT_X: 2,         // ... and it must be at least this many times the median of the others
    WEAK_LOSS: 5,          // % video loss that counts as weak by itself
    GOOD_LOSS: 2,          // % loss a relayer (or a relay link) may have at most
    MISSES: 2,             // samples in a row before a player counts as weak / a relay link as bad (anti-flap)
    TRIAL_MS: 6000,        // a new relay link runs this long (picture still direct) before it is judged
    COOLDOWN_MS: 120000,   // a pair that didn't help (or broke) isn't tried again for this long
    REENCODE_MS: 30,       // the relayer's browser decodes and encodes the picture again
    BETTER_MS: 25,         // a relay must be at least this much faster ...
    BETTER_PCT: 15,        // ... and this many % faster than the direct link (same rule as SeaDuck)
    LOSS_SLACK_MS: 50,     // a lossy direct link may be swapped for a clean relay that is at most this much slower
  };
  const num = x => typeof x === "number" && Number.isFinite(x) && x >= 0;
  const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

  // Is this sample weak compared with the others? (others = rtts of the other eligible guests)
  function isWeak(s, others, R = RULES) {
    if (!s || !s.ok) return false;
    if (num(s.loss) && s.loss >= R.WEAK_LOSS) return true;
    const m = median(others.filter(num));
    return num(s.rtt) && m != null && s.rtt >= R.WEAK_RTT_MIN && s.rtt >= R.WEAK_RTT_X * m;
  }
  // Is a relay through R worth it for G? via = { rttHR, rttRG, lossRG }, direct = { rtt, loss } (host <-> G).
  function relayBetter(direct, via, R = RULES) {
    if (!via || !num(via.rttHR) || !num(via.rttRG)) return false;
    if (num(via.lossRG) && via.lossRG >= R.GOOD_LOSS) return false;
    const cost = via.rttHR + via.rttRG + R.REENCODE_MS;
    if (num(direct?.rtt) && direct.rtt - cost >= Math.max(R.BETTER_MS, direct.rtt * R.BETTER_PCT / 100)) return true;
    return num(direct?.loss) && direct.loss >= R.WEAK_LOSS && (!num(direct.rtt) || cost <= direct.rtt + R.LOSS_SLACK_MS);
  }
  const pairKey = (r, g) => r + ">" + g;

  // The host page calls tick() every few seconds with what it measured; tick() says what to do.
  //   samples: [{ id, rtt, loss, ok }]  ok = a connected browser guest (not a pad-only player)
  //   consent: Set of ids that opted in to guest-to-guest relays (the hub only counts own-key, non-pad players)
  //   links:   Map g -> { rtt, loss, playing } that the weak guest reported about its relay link
  // 🪿 V-Formation (optional, from MommaDock's lag map and the hub's roster):
  //   hints:   Map "r>g" -> { ms, loss } = how fast r <-> g was last time (any lobby on the Pond, no IPs)
  //   busy:    Map id -> lobbies they already relay in elsewhere;  budget: Map id -> how many they may (1 playing, 2 watching)
  // Returns { weak, notice, start, go, stop }:
  //   weak   = the id that is weak right now (or null); notice = true the moment someone becomes weak
  //   start  = [r, g] to set up (trial), go = [g...] to switch to the relay picture, stop = [{ r, g, why }]
  class Planner {
    constructor(rules = {}) { this.R = { ...RULES, ...rules }; this.strikes = new Map(); this.bad = new Map(); this.pairs = new Map(); this.cool = new Map(); this.weakNow = null; }
    get active() { return [...this.pairs].map(([g, p]) => ({ r: p.r, g, phase: p.phase })); }
    relayerFor(g) { return this.pairs.get(g)?.r ?? null; }
    servedBy(r) { for (const [g, p] of this.pairs) if (p.r === r) return g; return null; }
    _stop(out, g, why, now, cool = true) {
      const p = this.pairs.get(g); if (!p) return;
      this.pairs.delete(g); this.bad.delete(g);
      if (cool) this.cool.set(pairKey(p.r, g), now + this.R.COOLDOWN_MS);
      out.stop.push({ r: p.r, g, why });
    }
    // The weak guest's relay link broke, or the relayer left: back to direct now.
    drop(g, why, now = Date.now()) { const out = { stop: [] }; this._stop(out, g, why, now); return out.stop; }
    tick({ samples = [], consent = new Set(), links = new Map(), enabled = false, now = Date.now(), hints = new Map(), busy = new Map(), budget = new Map() } = {}) {
      const R = this.R, out = { weak: null, notice: false, start: null, go: [], stop: [] };
      const by = new Map(samples.filter(s => s && s.ok).map(s => [s.id, s]));
      // 1. Who is weak (needs R.MISSES samples in a row).
      for (const id of [...this.strikes.keys()]) if (!by.has(id)) this.strikes.delete(id);
      for (const s of by.values()) {
        const others = [...by.values()].filter(o => o.id !== s.id && !this.pairs.has(o.id)).map(o => o.rtt);
        // A guest already on a relay is judged by its direct link too; it just doesn't count as a baseline for others.
        const w = others.length > 0 && isWeak(s, others, R);
        this.strikes.set(s.id, w ? (this.strikes.get(s.id) || 0) + 1 : 0);
      }
      const weakIds = [...by.values()].filter(s => this.strikes.get(s.id) >= R.MISSES)
        .sort((a, b) => (b.loss || 0) - (a.loss || 0) || (b.rtt || 0) - (a.rtt || 0)).map(s => s.id);
      out.weak = weakIds[0] ?? null;
      out.notice = out.weak != null && this.weakNow !== out.weak && !this.pairs.has(out.weak);
      this.weakNow = out.weak;
      // 2. Existing pairs: still possible? still helping?
      for (const [g, p] of [...this.pairs]) {
        if (!enabled) { this._stop(out, g, "off", now, false); continue; }
        if (!by.has(p.r) || !consent.has(p.r)) { this._stop(out, g, "relayer-left", now); continue; }
        if (!by.has(g) || !consent.has(g)) { this._stop(out, g, "gone", now, false); continue; }
        const l = links.get(g), sG = by.get(g), sR = by.get(p.r);
        const via = { rttHR: sR.rtt, rttRG: l?.rtt, lossRG: l?.loss };
        if (p.phase === "trial") {
          if (now - p.since < R.TRIAL_MS) continue;
          if (l?.playing && relayBetter(sG, via, R)) { p.phase = "on"; p.since = now; out.go.push(g); }
          else this._stop(out, g, l?.playing ? "not-better" : "no-picture", now);
          continue;
        }
        // On: the relay link must stay clean and playing (direct numbers keep coming from the direct link).
        const sick = !l || !l.playing || (num(l.loss) && l.loss >= R.WEAK_LOSS) || (num(sR.loss) && sR.loss >= R.WEAK_LOSS);
        const n = sick ? (this.bad.get(g) || 0) + 1 : 0;
        this.bad.set(g, n);
        if (n >= R.MISSES) this._stop(out, g, "relay-bad", now);
      }
      // 3. A new pair for the weak player (one at a time, one child per relayer; never in the tick that just
      // dropped one, so the direct picture settles first).
      const g = out.weak;
      if (enabled && g != null && !out.stop.length && !this.pairs.has(g) && consent.has(g) && !this.pairs.size) {
        const sG = by.get(g);
        // A lag-map hint for r <-> g turns "maybe" into a known cost: a pair known NOT to help is skipped, known-good
        // pairs go first (cheapest estimated path), everyone else after them by their own ping, as before.
        const est = s => { const h = hints.get(pairKey(s.id, g)) || hints.get(pairKey(g, s.id)); return h && num(h.ms) ? { rttHR: s.rtt, rttRG: h.ms, lossRG: h.loss } : null; };
        const r = [...by.values()]
          .filter(s => s.id !== g && consent.has(s.id) && !this.servedBy(s.id) && !this.pairs.has(s.id) && num(s.rtt)
            && (!num(s.loss) || s.loss < R.GOOD_LOSS) && (!num(sG.rtt) || s.rtt < sG.rtt) && !((this.cool.get(pairKey(s.id, g)) || 0) > now)
            && (busy.get(s.id) || 0) < (budget.has(s.id) ? budget.get(s.id) : 1)
            && (() => { const e = est(s); return !e || relayBetter(sG, e, R); })())
          .map(s => { const e = est(s); return { s, known: !!e, cost: e ? e.rttHR + e.rttRG : s.rtt }; })
          .sort((a, b) => (b.known - a.known) || a.cost - b.cost)[0]?.s;
        if (r) { this.pairs.set(g, { r: r.id, phase: "trial", since: now }); out.start = [r.id, g]; }
      }
      return out;
    }
  }

  const api = { RULES, isWeak, relayBetter, median, Planner };

  // ---------------------------------------------------------------- WebRTC ends (browser only)
  if (typeof RTCPeerConnection !== "undefined") {
    const wire = () => root.RH?.Net?.wire;
    // On the relayer: one link to the weak guest. Sends the host's game tracks (as received), takes their controller
    // frames and hands each valid one to onInput(buf) (which forwards it to the host, tagged with their id).
    class RelayServe {
      constructor({ ice, to, sendSignal, onInput, onDown }) {
        Object.assign(this, { ice: ice || [], to, sendSignal, onInput, onDown: onDown || (() => {}) });
        this.closed = false; this.pending = []; this.tx = [];
        const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice });
        this.stream = new MediaStream();
        const W = wire();
        this.guard = new W.PeerGuard(() => this.close("flood"));
        const dc = this.dc = pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
        dc.binaryType = "arraybuffer";
        dc.onmessage = e => {
          if (!this.guard.ok()) return;
          if (typeof e.data === "string" || !W.decodeInput(e.data)) return this.guard.bad();
          this.onInput(e.data);
        };
        pc.onicecandidate = e => { if (e.candidate) this.sendSignal(this.to, { rl: { c: e.candidate.toJSON() } }); };
        pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" || pc.connectionState === "closed") this.close(pc.connectionState); };
        pc.onnegotiationneeded = () => this._offer();
      }
      // The host's game stream as this relayer receives it; called again whenever it changes.
      setStream(s) {
        if (this.closed || !s) return;
        for (const t of s.getTracks()) {
          const have = this.tx.find(x => x.kind === t.kind);
          if (have) { if (have.tx.sender.track !== t) have.tx.sender.replaceTrack(t).catch(() => {}); continue; }
          this.tx.push({ kind: t.kind, tx: this.pc.addTransceiver(t, { direction: "sendonly", streams: [this.stream] }) });
        }
      }
      async _offer() {
        if (this.closed || this.pc.signalingState !== "stable") return;
        try { await this.pc.setLocalDescription(await this.pc.createOffer()); this.sendSignal(this.to, { rl: { sdp: this.pc.localDescription.toJSON() } }); } catch (e) { console.warn("relay offer", e); }
      }
      async onSignal(d) {
        if (this.closed || !d) return;
        try {
          if (d.sdp?.type === "answer" && this.pc.signalingState === "have-local-offer") {
            await this.pc.setRemoteDescription(d.sdp);
            for (const c of this.pending.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
          } else if (d.c) { if (this.pc.remoteDescription) await this.pc.addIceCandidate(d.c).catch(() => {}); else if (this.pending.length < 50) this.pending.push(d.c); }
        } catch (e) { console.warn("relay signal", e); }
      }
      close(why = "closed") { if (this.closed) return; this.closed = true; try { this.pc.close(); } catch {} this.onDown(why); }
    }
    // On the weak guest: answers the relayer, plays its stream, sends controller frames to it.
    class RelayView {
      constructor({ ice, from, sendSignal, onStream, onDown }) {
        Object.assign(this, { ice: ice || [], from, sendSignal, onStream: onStream || (() => {}), onDown: onDown || (() => {}) });
        this.closed = false; this.pending = []; this.dc = null; this.memo = {};
        const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice });
        this.stream = new MediaStream();
        const W = wire();
        this.guard = new W.PeerGuard(() => this.close("flood"));
        pc.ontrack = e => { if (!this.stream.getTracks().includes(e.track)) this.stream.addTrack(e.track); this.onStream(this.stream); };
        pc.ondatachannel = e => {
          const ch = e.channel;
          if (ch.label !== "input") { try { ch.close(); } catch {} return; }
          ch.binaryType = "arraybuffer"; this.dc = ch;
          ch.onmessage = () => this.guard.bad();     // the relayer never sends anything on it
        };
        pc.onicecandidate = e => { if (e.candidate) this.sendSignal(this.from, { rl: { c: e.candidate.toJSON() } }); };
        pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" || pc.connectionState === "closed") this.close(pc.connectionState); };
      }
      get channelOpen() { return this.dc?.readyState === "open"; }
      send(buf) { if (this.channelOpen) try { this.dc.send(buf); return true; } catch {} return false; }
      async onSignal(d) {
        if (this.closed || !d) return;
        try {
          if (d.sdp?.type === "offer") {
            await this.pc.setRemoteDescription(d.sdp);
            await this.pc.setLocalDescription(await this.pc.createAnswer());
            this.sendSignal(this.from, { rl: { sdp: this.pc.localDescription.toJSON() } });
            for (const c of this.pending.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
          } else if (d.c) { if (this.pc.remoteDescription) await this.pc.addIceCandidate(d.c).catch(() => {}); else if (this.pending.length < 50) this.pending.push(d.c); }
        } catch (e) { console.warn("relay signal", e); }
      }
      // What the host needs to judge this link: ICE round trip, video loss since last time, and whether frames arrive.
      async stats() {
        if (this.closed || this.pc.connectionState !== "connected") return { rtt: null, loss: null, playing: false };
        let report; try { report = await this.pc.getStats(); } catch { return { rtt: null, loss: null, playing: false }; }
        let rtt = null, v = null;
        report.forEach(s => {
          if (s.type === "candidate-pair" && (s.nominated || s.selected) && s.state === "succeeded" && s.currentRoundTripTime != null) rtt = Math.round(s.currentRoundTripTime * 1000);
          if (s.type === "inbound-rtp" && s.kind === "video" && (!v || s.bytesReceived > v.bytesReceived)) v = s;
        });
        let loss = null, playing = false;
        if (v) {
          const prev = this.memo, lost = v.packetsLost || 0, recv = v.packetsReceived || 0, dec = v.framesDecoded || 0;
          if (prev.recv != null && recv + lost > prev.recv + prev.lost) loss = Math.round(Math.max(0, lost - prev.lost) / (recv + lost - prev.recv - prev.lost) * 1000) / 10;
          playing = prev.dec != null ? dec > prev.dec : dec > 0;
          this.memo = { lost, recv, dec };
        }
        return { rtt, loss, playing };
      }
      close(why = "closed") { if (this.closed) return; this.closed = true; try { this.pc.close(); } catch {} this.onDown(why); }
    }
    Object.assign(api, { RelayServe, RelayView });
  }

  // 🧪 Testing on one PC (every link is ~0 ms there): RH.Relay.simulate({ <playerId>: { rtt: 220, loss: 0 } }) on the
  // host's page adds pretend numbers to those players' measurements. Only changes what the planner sees.
  api.sim = {};
  api.simulate = map => { api.sim = map && typeof map === "object" ? map : {}; return api.sim; };

  root.RH = Object.assign(root.RH || {}, { Relay: api });
})(typeof window !== "undefined" ? window : globalThis);
