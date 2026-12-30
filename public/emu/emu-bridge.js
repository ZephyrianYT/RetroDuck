// 🦆 RetroDuck emu-bridge: the one channel between the emulator modules (emu-loader, emu-core) and the page.
// No DOM, no fetch. Events:
//   progress     {stage: "rom" | "core" | "extract" | "boot", loaded, total, pct}   pct = 0..100 within that stage
//   ready        {}                         the game is running (EmulatorJS onGameStart)
//   error        {code, message}            code: http | html | empty | bad-rom | stalled | aborted | script | emulator
//   frameMetrics {fps, frames}              about once a second while a game runs
//   state        {paused}
(() => {
  "use strict";
  function create() {
    const subs = new Map();
    const bridge = {
      on(type, fn) {
        if (!subs.has(type)) subs.set(type, new Set());
        subs.get(type).add(fn);
        return () => subs.get(type)?.delete(fn);
      },
      once(type, fn) {
        const off = bridge.on(type, d => { off(); fn(d); });
        return off;
      },
      emit(type, data = {}) {
        // One bad listener must never stop the others (or the emulator code that emitted).
        for (const fn of [...(subs.get(type) || [])]) { try { fn(data); } catch (e) { console.error(`emu-bridge ${type}:`, e); } }
        for (const fn of [...(subs.get("*") || [])]) { try { fn(type, data); } catch (e) { console.error("emu-bridge *:", e); } }
      },
      has(type) { return !!subs.get(type)?.size; },
      clear() { subs.clear(); },
    };
    return bridge;
  }
  globalThis.EmuBridge = { create };
})();
