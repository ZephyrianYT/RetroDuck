// 🦆 RetroDuck emu-core: the browser emulator's lifecycle (EmulatorJS), and nothing else.
// No fetch and no page UI: the game bytes come in as a promise (from emu-loader), news goes out on the bridge.
// EmulatorJS reads its settings from window.EJS_* globals and runs once per page, so this module is the only
// place that writes those globals, injects /data/loader.js, or patches EmulatorJS.
//
// How the game file gets in without changing EmulatorJS's own names (in-game saves are keyed by them):
// EmulatorJS still gets the real game URL, but its downloadFile() for exactly that URL is answered from the
// bytes emu-loader already fetched and checked. The hook is set the moment emulator.min.js defines
// window.EmulatorJS, before the emulator object exists, so there's no race with its first download.
(() => {
  "use strict";
  let started = false, opts = null, bridge = null, emu = null, preload = null;
  let obs = null, watchT = 0, stallT = 0, metricsT = 0;
  const STALL_MS = 120000;   // no news at all from the emulator or the download for this long = stuck

  function hookEmulatorClass() {
    const d = Object.getOwnPropertyDescriptor(window, "EmulatorJS");
    if (d?.set) return;
    let cls = window.EmulatorJS;
    if (cls) patch(cls);
    Object.defineProperty(window, "EmulatorJS", {
      configurable: true, enumerable: true,
      get: () => cls,
      set: c => { cls = c; patch(c); },
    });
  }

  function patch(cls) {
    const P = cls && cls.prototype;
    if (!P || P.__rdPreload || typeof P.downloadFile !== "function") return;
    const orig = P.downloadFile;
    P.downloadFile = function (url, progress, notWithPath, o) {
      if (preload && typeof url === "string" && url === preload.url) return answer(o || {});
      return orig.call(this, url, progress, notWithPath, o);
    };
    P.__rdPreload = true;
  }

  // Same shapes EmulatorJS's own downloadFile resolves with: {headers, data} or -1 on failure.
  async function answer(o) {
    const pre = preload;
    let r;
    try { r = await pre.promise; }
    catch { return o.method === "HEAD" ? { headers: {} } : -1; }   // the page already got the real reason as 'error'
    const headers = { "content-length": String(r.size) };
    if (o.method === "HEAD") return { headers };
    const data = await r.blob.arrayBuffer();
    if (preload === pre) preload = null;      // drop our copy: the emulator owns the bytes now
    return { headers, data };
  }

  function armStall() {
    clearTimeout(stallT);
    if (emu || !started) return;
    stallT = setTimeout(() => bridge.emit("error", { code: "stalled", message: "The emulator stopped loading (nothing happened for 2 minutes)." }), STALL_MS);
  }

  // EmulatorJS has no progress API: read its loading text. Stops when the game starts, on an error, or after
  // a minute without the text element ever appearing.
  function watchLoadingText() {
    const t0 = Date.now();
    const find = () => {
      if (emu || !started) return;
      const el = document.querySelector(`${opts.player} .ejs_loading_text`);
      if (!el) { if (Date.now() - t0 < 60000) watchT = setTimeout(find, 100); return; }
      const read = () => {
        const t = (el.textContent || "").trim(), n = Number((/(\d{1,3})%/.exec(t) || [])[1]);
        if (el.classList.contains("ejs_error_text") || /error|failed/i.test(t)) {
          stopWatching();
          bridge.emit("error", { code: "emulator", message: t || "The emulator reported an error." });
          return;
        }
        const pct = Number.isFinite(n) ? n : 0;
        if (/core/i.test(t)) bridge.emit("progress", { stage: "core", pct });
        else if (/decompress|extract/i.test(t)) bridge.emit("progress", { stage: "extract", pct });
        else armStall();
      };
      obs = new MutationObserver(read);
      obs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      read();
    };
    find();
  }

  function stopWatching() {
    clearTimeout(watchT); watchT = 0;
    clearTimeout(stallT); stallT = 0;
    obs?.disconnect(); obs = null;
  }

  function startMetrics() {
    let last = null, lastT = 0;
    clearInterval(metricsT);
    metricsT = setInterval(() => {
      const gm = core.gm();
      if (!gm?.getFrameNum || !bridge.has("frameMetrics")) { last = null; return; }
      let f; try { f = gm.getFrameNum(); } catch { return; }
      const now = performance.now();
      if (last !== null && now > lastT) bridge.emit("frameMetrics", { fps: Math.round((f - last) * 1000 / (now - lastT)), frames: f });
      last = f; lastT = now;
    }, 1000);
  }

  const emulator = () => emu || window.EJS_emulator || null;

  const core = {
    // o: {bridge, player, core, gameUrl, gameName?, rom?: Promise<{blob,size}>, biosUrl?, dontExtractBIOS?,
    //     defaultOptions?, controls?, threads?, volume?, color?, background?, snesTap?, dataPath?}
    start(o) {
      if (started) throw new Error("emu-core: one game per page");
      started = true; opts = o; bridge = o.bridge || globalThis.EmuBridge.create();
      hookEmulatorClass();
      preload = o.rom ? { url: o.gameUrl, promise: o.rom } : null;
      o.rom?.catch(e => bridge.emit("error", { code: e?.code || "emulator", message: e?.message || String(e) }));
      bridge.on("progress", armStall);
      for (const k of ["EJS_gameName", "EJS_biosUrl", "EJS_dontExtractBIOS"]) delete window[k];
      if (o.gameName) window.EJS_gameName = o.gameName;
      if (o.biosUrl) Object.assign(window, { EJS_biosUrl: o.biosUrl, EJS_dontExtractBIOS: !!o.dontExtractBIOS });
      // 👥 SNES multitap: snes9x has no core option, so RetroArch's port setting goes into the retroarch.cfg
      // EmulatorJS writes (device 257 = multitap on port 2).
      window.__rhSnesTap = !!o.snesTap;
      Object.assign(window, {
        EJS_ready: () => {
          const GM = window.EJS_GameManager;
          if (!GM || GM.prototype.__rhTap) return;
          const cfg = GM.prototype.getRetroArchCfg;
          GM.prototype.getRetroArchCfg = function () { return cfg.call(this) + (window.__rhSnesTap ? 'input_libretro_device_p2 = "257"\n' : ""); };
          GM.prototype.__rhTap = true;
        },
        EJS_player: o.player, EJS_core: o.core, EJS_gameUrl: o.gameUrl, EJS_pathtodata: o.dataPath || "/data/",
        EJS_startOnLoaded: true, EJS_threads: !!o.threads,
        EJS_color: o.color || "#ffd60a", EJS_backgroundColor: o.background || "#000000",
        EJS_language: "en-US", EJS_disableAutoLang: false,
        EJS_volume: o.volume, EJS_defaultControls: o.controls, EJS_defaultOptions: o.defaultOptions || {},
        EJS_Buttons: { netplay: false },
        EJS_onGameStart: () => {
          emu = window.EJS_emulator;
          stopWatching();
          startMetrics();
          bridge.emit("ready", {});
        },
      });
      armStall();
      watchLoadingText();
      const s = document.createElement("script");
      s.src = (o.dataPath || "/data/") + "loader.js";
      s.onerror = () => bridge.emit("error", { code: "script", message: "Couldn't load the emulator files." });
      document.body.appendChild(s);
      return bridge;
    },
    isRunning: () => !!emu,
    gm: () => emulator()?.gameManager || null,
    canvas: () => emulator()?.canvas || null,
    pause() { const e = emulator(); if (!e) return; try { e.pause(); } catch {} bridge?.emit("state", { paused: true }); },
    play() { const e = emulator(); if (!e) return; try { e.play(); } catch {} bridge?.emit("state", { paused: false }); },
    reset() { core.gm()?.restart?.(); },
    setVolume(v) { const e = emulator(); if (!e) return false; try { e.setVolume(v); } catch {} return true; },
    supportsStates() { const gm = core.gm(); try { return !gm?.supportsStates || !!gm.supportsStates(); } catch { return true; } },
    // Display: EmulatorJS's own shader list (config.shaders keys, e.g. crt-easymode.glslp) and switch.
    shaders() { try { return Object.keys(emulator()?.config?.shaders || {}); } catch { return []; } },
    setShader(name) {
      const e = emulator(); if (!e?.gameManager) return false;
      try { e.enableShader(name || "disabled"); return true; } catch { return false; }
    },
    // The core's own output size in pixels (for integer scaling), or null before the game runs.
    videoSize() {
      const gm = core.gm(); if (!gm?.getVideoDimensions) return null;
      try { const w = Number(gm.getVideoDimensions("width")), h = Number(gm.getVideoDimensions("height")); return w > 0 && h > 0 ? { w, h } : null; } catch { return null; }
    },
    info() {
      const e = emulator();
      let coreName = opts?.core || "";
      try { coreName = e?.getCore?.() || coreName; } catch {}
      return { core: coreName, version: e?.ejs_version || "", threads: !!opts?.threads, running: !!emu };
    },
    getState: () => core.gm().getState(),
    loadState: bytes => core.gm().loadState(bytes),
    screenshot: () => core.gm().screenshot(),
    destroy() {
      stopWatching();
      clearInterval(metricsT); metricsT = 0;
      preload = null;
    },
  };
  globalThis.EmuCore = core;
})();
