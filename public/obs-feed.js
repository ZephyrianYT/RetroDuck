// 🎬 OBS game feed, host side. The OBS overlay (/overlay, on this computer) asks the hub for the game; the hub passes
// that request to this page (the lobby's host), and this page sends the game it is already streaming to guests
// (EmulatorJS canvas, a shared native emulator window, the Android screen, the shuffle's active game, or the host's
// own run in a race) straight to the overlay over WebRTC. The hub only relays the setup messages. Sendonly: the
// overlay can't send anything back but its answer. Tracks are swapped in place (replaceTrack) whenever the game
// changes, so the OBS source never has to reconnect.
(function () {
  "use strict";
  const MAX_PEERS = 6;                         // OBS + the hub's own preview + 2 second PCs + spares; more is a bug or abuse
  const LOCAL_KBPS = 16000;                    // same computer: no network to spare, so keep it sharp
  // 📡 a second PC's peer (lan): a dedicated high-bitrate encode for the broadcast PC (the hardware encoder does it).
  // A slow link (a relay, or a round trip over 40 ms: a VPN across town) drops to 720p30 at 5 Mbps; the overlay's
  // own graphics stay sharp there, since they're drawn on the second PC, not sent as video.
  const LAN_KBPS = 20000, SLOW_KBPS = 5000;

  function attach({ sock, tracks, ice }) {
    const peers = new Map();                   // feed id -> { pc, v, a }
    const pick = kind => (tracks() || []).find(t => t && t.kind === kind && t.readyState === "live") || null;
    const sendSig = (id, data) => sock.send({ t: "obs-signal", id, data });

    function tune(p) {
      try {
        const params = p.v.sender.getParameters();
        if (!params.encodings?.length) return;
        params.degradationPreference = p.slow ? "balanced" : "maintain-framerate";
        params.encodings[0].maxBitrate = (p.slow ? SLOW_KBPS : p.lan ? LAN_KBPS : LOCAL_KBPS) * 1000;
        params.encodings[0].maxFramerate = p.slow ? 30 : 60;
        const h = p.v.sender.track?.getSettings?.().height || 0;
        params.encodings[0].scaleResolutionDownBy = p.slow && h > 720 ? h / 720 : 1;
        p.v.sender.setParameters(params).catch(() => {});
      } catch {}
    }
    // 📡 bandwidth guard (second-PC peers only): what the link really is, every 5 s
    async function guard(p) {
      if (!p.lan || p.state !== "connected") return;
      try {
        let pair = null; const by = new Map();
        (await p.pc.getStats()).forEach(s => { by.set(s.id, s); if (s.type === "transport" && s.selectedCandidatePairId) pair = s.selectedCandidatePairId; });
        const cp = pair ? by.get(pair) : [...by.values()].find(s => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");
        if (!cp) return;
        const relay = by.get(cp.localCandidateId)?.candidateType === "relay" || by.get(cp.remoteCandidateId)?.candidateType === "relay";
        const slow = relay || (cp.currentRoundTripTime || 0) > 0.04;
        if (slow !== !!p.slow) { p.slow = slow; tune(p); }
      } catch {}
    }
    function drop(id) { const p = peers.get(id); if (!p) return; peers.delete(id); try { p.pc.close(); } catch {} }

    async function want(id, lan = false, ice2 = null) {
      if (typeof id !== "string" || !id) return;
      drop(id);
      if (peers.size >= MAX_PEERS) drop(peers.keys().next().value);
      const pc = new RTCPeerConnection({ iceServers: (Array.isArray(ice2) ? ice2 : ice) || [] });
      const p = { pc, lan: !!lan, slow: false, v: pc.addTransceiver("video", { direction: "sendonly" }), a: pc.addTransceiver("audio", { direction: "sendonly" }), state: "new",
        // 🎮 controller display: every seat's buttons, host -> overlay only (anything the overlay sends is ignored)
        dc: pc.createDataChannel("inputs", { ordered: false, maxRetransmits: 0 }) };
      p.dc.onopen = () => { for (const s of pads.keys()) dirty.add(s); p.srcOn = undefined; sync(); };
      peers.set(id, p);
      sync();
      pc.onicecandidate = e => { if (e.candidate) sendSig(id, { c: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        p.state = pc.connectionState;
        if (p.state === "connected") tune(p);
        if (p.state === "failed") pc.restartIce?.();
        window.dispatchEvent(new Event("rh-obsfeed"));
      };
      try {
        await pc.setLocalDescription(await pc.createOffer());
        sendSig(id, { sdp: pc.localDescription.toJSON() });
      } catch (e) { console.warn("OBS feed offer failed", e); drop(id); }
    }
    async function onSignal(m) {
      const p = peers.get(m.id); if (!p || !m.data) return;
      try {
        if (m.data.sdp?.type === "answer" && p.pc.signalingState === "have-local-offer") await p.pc.setRemoteDescription(m.data.sdp);
        else if (m.data.c) await p.pc.addIceCandidate(m.data.c);
      } catch (e) { console.warn("OBS feed signal", e); }
    }
    // The game track changes (game loaded, window shared again, shuffle swap, Android reconnect): follow it.
    function sync() {
      const v = pick("video"), a = pick("audio");
      for (const p of peers.values()) {
        if (p.v.sender.track !== v) p.v.sender.replaceTrack(v).then(() => tune(p)).catch(() => {});
        if (p.a.sender.track !== a) p.a.sender.replaceTrack(a).catch(() => {});
        // 📺 tell the overlay when the game picture stops / starts (it holds the last frame, then shows standby)
        if (p.srcOn !== !!v && p.dc.readyState === "open") { try { p.dc.send(JSON.stringify({ t: "src", on: !!v })); p.srcOn = !!v; } catch {} }
      }
    }
    let tick = 0;
    const timer = setInterval(() => { sync(); if (++tick % 5 === 0) for (const p of peers.values()) guard(p); }, 1000);
    // Buttons per seat (0..3): ids 0-15 as a bitmask, the 8 stick half-axes as 0..255. Sent at most 30 times a second,
    // only for seats that changed.
    const pads = new Map(), dirty = new Set();
    function input(slot, v) {
      if (!Number.isInteger(slot) || slot < 0 || slot > 3 || !Array.isArray(v)) return;
      let b = 0; for (let i = 0; i < 16; i++) if (v[i] > 0) b |= 1 << i;
      const a = []; for (let i = 16; i < 24; i++) a.push(Math.max(0, Math.min(255, Math.round((Number(v[i]) || 0) / 128.5))));
      const key = b + ":" + a.join(",");
      if (pads.get(slot)?.key === key) return;
      pads.set(slot, { b, a, key }); dirty.add(slot);
    }
    const flush = setInterval(() => {
      if (!dirty.size) return;
      const msg = JSON.stringify({ t: "in", p: [...dirty].map(s => [s, pads.get(s).b, pads.get(s).a]) });
      dirty.clear();
      for (const p of peers.values()) if (p.dc.readyState === "open") try { p.dc.send(msg); } catch {}
    }, 33);
    sock.on("obs-want", m => want(m.id, m.lan === true, m.ice));
    sock.on("obs-signal", m => onSignal(m));
    sock.on("obs-bye", m => drop(m.id));
    const api = {
      status: () => ({ viewers: peers.size, live: [...peers.values()].filter(p => p.state === "connected").length, video: !!pick("video"), audio: !!pick("audio") }),
      // Frames actually sent to each overlay (the dialog's "OBS is showing the game", and troubleshooting).
      async stats() {
        const out = [];
        for (const p of peers.values()) {
          const o = { state: p.state, track: p.v.sender.track?.readyState || null, lan: p.lan, slow: p.slow };
          try { (await p.pc.getStats(p.v.sender.track || null)).forEach(s => { if (s.type === "outbound-rtp" && s.kind === "video") Object.assign(o, { frames: s.framesSent, w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond, limit: s.qualityLimitationReason }); }); } catch {}
          out.push(o);
        }
        return out;
      },
      input,
      close() { clearInterval(timer); clearInterval(flush); for (const id of [...peers.keys()]) drop(id); if (window.RH.ObsFeed.current === api) window.RH.ObsFeed.current = null; },
    };
    window.RH.ObsFeed.current = api;
    return api;
  }
  window.RH = Object.assign(window.RH || {}, { ObsFeed: { attach, current: null } });
})();
