// 🌊 SeaDuck bounce: direct first, a regional UDP relay only when it is measurably faster (or direct is blocked).
// Used on Tether links (host -> MommaDock, MommaDock -> viewer). MommaDock mints 10-minute credentials;
// SeaDuck knows no lobbies and no accounts.
(function () {
  "use strict";
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const Bounce = {
    MIN_MS: 120,          // a direct path faster than this is never second-guessed
    GAIN: 0.85,           // a relay must cut the round trip by at least 15% to be kept
    // Round trip (ms) of the selected candidate pair: median of a few samples. null = not connected.
    async rtt(pc, samples = 4) {
      const out = [];
      for (let i = 0; i < samples; i++) {
        const s = await Bounce.pair(pc);
        if (s?.rtt != null) out.push(s.rtt);
        if (i < samples - 1) await wait(500);
      }
      if (!out.length) return null;
      out.sort((a, b) => a - b);
      return out[Math.floor(out.length / 2)];
    },
    async pair(pc) {
      let r; try { r = await pc.getStats(); } catch { return null; }
      let id = null;
      r.forEach(s => { if (s.type === "transport" && s.selectedCandidatePairId) id = s.selectedCandidatePairId; });
      let p = id ? r.get(id) : null;
      if (!p) r.forEach(s => { if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") p = p || s; });
      if (!p) return null;
      const local = r.get(p.localCandidateId);
      return { rtt: p.currentRoundTripTime != null ? Math.round(p.currentRoundTripTime * 1000) : null, relay: local?.candidateType === "relay" };
    },
    // How long a SeaDuck takes to hand out a relay address (~ two round trips to it). Infinity = unusable.
    probe(node, ms = 3000) {
      return new Promise(res => {
        let pc; try { pc = new RTCPeerConnection({ iceServers: [node.ice], iceTransportPolicy: "relay" }); } catch { return res(Infinity); }
        const t0 = performance.now(), done = v => { clearTimeout(t); try { pc.close(); } catch {} res(v); };
        const t = setTimeout(() => done(Infinity), ms);
        pc.onicecandidate = e => { if (e.candidate && / typ relay /.test(e.candidate.candidate)) done(performance.now() - t0); };
        pc.createDataChannel("probe");
        pc.createOffer().then(o => pc.setLocalDescription(o)).catch(() => done(Infinity));
      });
    },
    async connected(pc, ms = 8000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { if (pc.connectionState === "connected" && (await Bounce.pair(pc))) return true; await wait(250); }
      return false;
    },
    // One decision for one link. leg = { pc, base: [iceServers], nodes: () => Promise<[{region, ice}]>,
    // restart: async () => ICE restart of that link (setConfiguration was already applied), failed: bool }
    async decide(leg) {
      const { pc, base } = leg;
      const direct = leg.failed ? Infinity : await Bounce.rtt(pc);
      if (direct != null && direct < Bounce.MIN_MS) return { route: "direct", direct };
      const nodes = await leg.nodes().catch(() => []);
      if (!nodes.length) return { route: "direct", direct, why: "no SeaDuck" };
      const times = await Promise.all(nodes.map(n => Bounce.probe(n)));
      const i = times.indexOf(Math.min(...times));
      if (!Number.isFinite(times[i])) return { route: "direct", direct, why: "SeaDuck unreachable" };
      const node = nodes[i];
      pc.setConfiguration({ iceServers: [...base, node.ice], iceTransportPolicy: "relay" });
      const okRelay = await leg.restart().then(() => Bounce.connected(pc), () => false);
      const via = okRelay ? await Bounce.rtt(pc) : null;
      if (via != null && (direct == null || via < direct * Bounce.GAIN)) return { route: "seaduck", region: node.region, direct, via, node };
      // Not faster (or it didn't connect): back to direct.
      pc.setConfiguration({ iceServers: base, iceTransportPolicy: "all" });
      await leg.restart().catch(() => {});
      return { route: "direct", direct, via, why: "SeaDuck was not faster" };
    },
    // While on a SeaDuck, swap in fresh credentials before they expire (a quiet ICE restart).
    // No credentials any more (lobby gone, SeaDuck removed) -> back to direct.
    keep(leg, region, ttl = 600) {
      let stop = false;
      const loop = async () => {
        while (!stop) {
          await wait(Math.max(60, ttl - 90) * 1000);
          if (stop || leg.pc.connectionState === "closed") return;
          const nodes = await leg.nodes().catch(() => []);
          const n = nodes.find(x => x.region === region);
          leg.pc.setConfiguration(n ? { iceServers: [...leg.base, n.ice], iceTransportPolicy: "relay" } : { iceServers: leg.base, iceTransportPolicy: "all" });
          await leg.restart().catch(() => {});
          if (!n) return;
        }
      };
      loop();
      return () => { stop = true; };
    },
  };
  window.RH = Object.assign(window.RH || {}, { SeaDuck: Bounce });
})();
