// Android in the page (host side). The hub relays scrcpy's H.264 video and Opus audio from the Android device over
// /android-view (core/streaming/android-mirror.mjs); this decodes them with WebCodecs onto a canvas and into Web
// Audio, and hands both out as a MediaStream that goes to guests like any other native game. Pointer presses on
// the preview become Android touches; right-click is Back.
(function () {
  "use strict";
  const supported = () => "VideoDecoder" in window && "AudioDecoder" in window && "EncodedVideoChunk" in window;
  const hex = n => n.toString(16).padStart(2, "0");

  // "avc1.PPCCLL" from the SPS in an Annex B config packet.
  function avcCodec(b) {
    for (let i = 0; i + 4 < b.length; i++) {
      const sc3 = b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1;
      if (!sc3) continue;
      const n = i + 3;
      if ((b[n] & 0x1f) === 7 && n + 3 < b.length) return `avc1.${hex(b[n + 1])}${hex(b[n + 2])}${hex(b[n + 3])}`;
    }
    return "avc1.42e01f";
  }
  const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

  function open({ el, onEnd } = {}) {
    if (!supported()) return Promise.reject(new Error("This browser can't show the Android screen (it needs WebCodecs). Use Chrome or Edge."));
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/android-view`);
    ws.binaryType = "arraybuffer";
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    const ac = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    const out = ac.createGain(), dest = ac.createMediaStreamDestination();
    out.connect(ac.destination); out.connect(dest);
    let size = { w: 0, h: 0 }, closed = false, meta = null;
    const stats = { video: 0, frames: 0, audio: 0, sound: 0, errors: [] };     // for troubleshooting
    const oops = (what, e) => { stats.errors.push(`${what}: ${e?.message || e}`); if (stats.errors.length > 10) stats.errors.shift(); console.warn("android", what, e); };

    const vd = new VideoDecoder({
      output: f => {
        const w = f.displayWidth, h = f.displayHeight;
        if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; }
        size = { w, h };
        ctx.drawImage(f, 0, 0);
        f.close();
        stats.frames++;
      },
      error: e => oops("video", e),
    });
    let vconf = null, vcodec = "", waitKey = true;
    function onVideo(flags, pts, data) {
      if (flags & 1) {                                        // SPS/PPS: (re)configure, e.g. after a rotation
        vconf = data;
        const codec = avcCodec(data);
        if (codec !== vcodec || vd.state !== "configured") { try { vd.configure({ codec, optimizeForLatency: true }); vcodec = codec; } catch (e) { console.warn(e); } }
        waitKey = true;
        return;
      }
      if (vd.state !== "configured") return;
      const key = !!(flags & 2);
      if (waitKey && !key) return;
      if (!key && vd.decodeQueueSize > 8) { waitKey = true; return; }      // falling behind: skip to the next key frame
      waitKey = false;
      try { vd.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: pts, data: key && vconf ? concat(vconf, data) : data })); }
      catch (e) { waitKey = true; console.warn(e); }
    }

    let next = 0;
    const ad = new AudioDecoder({
      output: a => {
        try {
          const ch = a.numberOfChannels, n = a.numberOfFrames;
          const buf = ac.createBuffer(ch, n, a.sampleRate);
          const tmp = new Float32Array(n);
          for (let c = 0; c < ch; c++) { a.copyTo(tmp, { planeIndex: c, format: "f32-planar" }); buf.copyToChannel(tmp, c); }
          const src = ac.createBufferSource(); src.buffer = buf; src.connect(out);
          const now = ac.currentTime;
          if (next < now + 0.02 || next > now + 0.35) next = now + 0.06;   // small jitter buffer; resync after a gap
          src.start(next); next += buf.duration;
          stats.sound++;
        } finally { a.close(); }
      },
      error: e => oops("audio", e),
    });
    function onAudio(flags, pts, data) {
      if (flags & 1) {
        try { ad.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 2, description: data }); } catch (e) { oops("audio setup", e); }
        return;
      }
      stats.audio++;
      if (ad.state === "configured") try { ad.decode(new EncodedAudioChunk({ type: "key", timestamp: pts, data })); } catch (e) { oops("audio packet", e); }
    }

    // ---- touches: big-endian scrcpy control messages
    const send = buf => { if (ws.readyState === 1) ws.send(buf); };
    function touch(action, id, x, y, pressure) {
      const b = new ArrayBuffer(32), v = new DataView(b);
      v.setUint8(0, 2); v.setUint8(1, action);
      v.setBigUint64(2, BigInt(0x100 + (id & 0xffff)));        // a finger (ids -1/-2/-3 mean mouse / special)
      v.setInt32(10, x); v.setInt32(14, y); v.setUint16(18, size.w); v.setUint16(20, size.h);
      v.setUint16(22, pressure ? 0xffff : 0); v.setUint32(24, 0); v.setUint32(28, 0);
      send(b);
    }
    const back = () => { send(new Uint8Array([4, 0]).buffer); send(new Uint8Array([4, 1]).buffer); };
    function at(e) {
      if (!el || !size.w) return null;
      const r = el.getBoundingClientRect(), s = Math.min(r.width / size.w, r.height / size.h);
      const ox = r.left + (r.width - size.w * s) / 2, oy = r.top + (r.height - size.h * s) / 2;
      const x = Math.round((e.clientX - ox) / s), y = Math.round((e.clientY - oy) / s);
      return { x: Math.max(0, Math.min(size.w - 1, x)), y: Math.max(0, Math.min(size.h - 1, y)), inside: x >= 0 && y >= 0 && x < size.w && y < size.h };
    }
    const down = new Set();
    const onDown = e => {
      if (e.button === 2) return;
      const p = at(e); if (!p?.inside) return;
      e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch {}
      down.add(e.pointerId); touch(0, e.pointerId, p.x, p.y, true);
    };
    const onMove = e => { if (!down.has(e.pointerId)) return; const p = at(e); if (p) touch(2, e.pointerId, p.x, p.y, true); };
    const onUp = e => { if (!down.delete(e.pointerId)) return; const p = at(e); if (p) touch(1, e.pointerId, p.x, p.y, false); };
    const onMenu = e => { e.preventDefault(); back(); };
    if (el) {
      el.addEventListener("pointerdown", onDown); el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp); el.addEventListener("pointercancel", onUp);
      el.addEventListener("contextmenu", onMenu);
      el.style.touchAction = "none";
    }

    let stream = null;
    function close() {
      if (closed) return;
      closed = true;
      try { ws.close(); } catch {}
      try { vd.close(); } catch {}
      try { ad.close(); } catch {}
      stream?.getTracks().forEach(t => t.stop());
      ac.close().catch(() => {});
      if (el) {
        el.removeEventListener("pointerdown", onDown); el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp); el.removeEventListener("pointercancel", onUp);
        el.removeEventListener("contextmenu", onMenu);
        el.style.touchAction = "";
      }
    }

    return new Promise((resolve, reject) => {
      ws.onmessage = ev => {
        if (typeof ev.data === "string") {
          let m; try { m = JSON.parse(ev.data); } catch { return; }
          if (m.t !== "meta" || meta) return;
          meta = m;
          canvas.width = size.w = m.width; canvas.height = size.h = m.height;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const v = canvas.captureStream(60).getVideoTracks()[0];
          try { v.contentHint = "motion"; } catch {}
          stream = new MediaStream([v, ...(m.audio ? dest.stream.getAudioTracks() : [])]);
          ac.resume().catch(() => {});
          // audioContext: call resume() from a click if the browser started it paused (autoplay rules).
          resolve({ stream, close, back, info: m, audioContext: ac, stats });
          return;
        }
        const d = new DataView(ev.data), kind = d.getUint8(0), flags = d.getUint8(1), pts = d.getFloat64(2);
        const data = new Uint8Array(ev.data, 10);
        if (kind === 2) { stats.video++; onVideo(flags, pts, data); } else if (kind === 4) onAudio(flags, pts, data);
      };
      ws.onclose = ev => {
        const was = !!meta && !closed;
        close();
        if (!meta) reject(new Error(ev.code === 1006 ? "Couldn't reach the Android screen (is the game still running?)." : ev.reason || "The Android screen isn't available."));
        else if (was) onEnd?.();
      };
    });
  }

  window.RH = Object.assign(window.RH || {}, { AndroidView: { open, supported } });
})();
