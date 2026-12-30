// Controller input: keyboard layouts, standard gamepads and the on-screen touch controller.
// Everything produces EmulatorJS input ids (RetroPad numbering):
//   0 B, 1 Y, 2 Select, 3 Start, 4 Up, 5 Down, 6 Left, 7 Right, 8 A, 9 X, 10 L, 11 R, 12 L2, 13 R2, 14 L3, 15 R3,
//   16 LStick right, 17 left, 18 down, 19 up, 20 RStick right, 21 left, 22 down, 23 up.
// On N64 (mupen64plus): 0 A, 1 B, 3 Start, 4-7 D-pad, 10 L, 11 R, 12 Z, 16-19 stick, 20-23 C right/left/down/up.
// Digital ids carry 0/1, stick ids carry 0..32767. When several sources drive one id, the strongest wins.
(function () {
  "use strict";
  const N = 24, MAX = 32767;
  // 🎮 Controllers 2.0 extras, after the 24 RetroPad ids (frame v2 tail, see netplay.js):
  //   24 L2 analog, 25 R2 analog (0..32767; wheel pedals, real triggers)
  //   26-28 gyro pitch/yaw/roll (deg/s x 16, signed), 29-31 accel x/y/z (g x 4096, signed)
  //   32 touch x, 33 touch y (0..32767 of the game picture), 34 touch down (0/1)
  // Old code only ever reads ids 0..23, so the extras ride along unnoticed until something wants them.
  const EXT = 11, NX = N + EXT, X = { L2: 24, R2: 25, GYRO: 26, ACCEL: 29, TX: 32, TY: 33, TDOWN: 34 };
  const isAxis = id => id >= 16 && id <= 23;
  const hasExt = v => { for (let i = N; i < NX; i++) if (v[i]) return true; return false; };
  const ANALOG_SYSTEMS = new Set(["n64", "psx", "psp", "nds", "ps2", "gc", "wii", "ps3", "xbox360", "wiiu",
    "switch", "xbox", "n3ds", "dreamcast", "pc", "android"]);
  const TRIGGER_SYSTEMS = new Set(["psx", "ps2", "ps3", "xbox360", "wiiu", "switch", "xbox", "pc", "android"]);     // touch controller shows L2 / R2
  const scheme = system => (system === "n64" ? "n64" : "retro");

  // ---------------------------------------------------------------- Pad: merges sources for one player seat
  class Pad {
    constructor(onChange) {
      this.onChange = onChange || (() => {});
      this.sources = new Map();          // name -> Float32Array(NX)
      this.values = new Array(NX).fill(0);
    }
    set(source, id, v) {
      if (!(id >= 0 && id < NX)) return;
      let s = this.sources.get(source);
      if (!s) this.sources.set(source, s = new Float32Array(NX));
      v = Number(v) || 0;
      if (s[id] === v) return;
      s[id] = v; this._merge();
    }
    // arr may be 24 long (buttons only) or NX long (with extras); missing entries count as 0.
    setAll(source, arr) {
      let s = this.sources.get(source);
      if (!s) this.sources.set(source, s = new Float32Array(NX));
      let changed = false;
      for (let i = 0; i < NX; i++) { const x = i < arr.length ? Number(arr[i]) || 0 : 0; if (s[i] !== x) { s[i] = x; changed = true; } }
      if (changed) this._merge();
    }
    clear(source) { if (this.sources.delete(source)) this._merge(); }
    _merge() {
      const next = new Array(NX).fill(0);
      // Buttons, sticks and analog triggers: the strongest source wins.
      for (const s of this.sources.values()) for (let i = 0; i <= X.R2; i++) if (s[i] > next[i]) next[i] = s[i];
      // Motion and touch are signed / positions, so "strongest" makes no sense: the first source that has any wins.
      const group = (from, to) => { for (const s of this.sources.values()) { let any = false; for (let i = from; i <= to; i++) if (s[i]) any = true; if (any) { for (let i = from; i <= to; i++) next[i] = s[i]; return; } } };
      group(X.GYRO, X.ACCEL + 2); group(X.TX, X.TDOWN);
      let changed = false;
      for (let i = 0; i < NX; i++) {
        let v;
        if (i < N) v = isAxis(i) ? Math.round(next[i]) : (next[i] > 0 ? 1 : 0);
        else if (i === X.TDOWN) v = next[i] > 0 ? 1 : 0;
        else if (i < X.GYRO || i >= X.TX) v = Math.max(0, Math.min(MAX, Math.round(next[i])));
        else v = Math.max(-MAX, Math.min(MAX, Math.round(next[i])));
        if (v !== this.values[i]) { this.values[i] = v; changed = true; }
      }
      if (changed) this.onChange(this.values.slice());
    }
  }

  // ---------------------------------------------------------------- keyboard
  const K = MAX;
  const KEYMAPS = {
    retro: {
      A: { ArrowUp: 4, ArrowDown: 5, ArrowLeft: 6, ArrowRight: 7, KeyX: 8, KeyZ: 0, KeyS: 9, KeyA: 1,
           KeyQ: 10, KeyW: 11, KeyE: 12, KeyR: 13, Enter: 3, ShiftRight: 2, KeyV: 2 },
      B: { Numpad8: 4, Numpad5: 5, Numpad4: 6, Numpad6: 7, Numpad2: 8, Numpad1: 0, Numpad3: 9, Numpad0: 1,
           Numpad7: 10, Numpad9: 11, NumpadEnter: 3, NumpadAdd: 2 },
    },
    n64: {
      A: { ArrowUp: 19, ArrowDown: 18, ArrowLeft: 17, ArrowRight: 16, KeyX: 0, KeyZ: 1, KeyC: 12, KeyQ: 10, KeyW: 11,
           Enter: 3, KeyI: 23, KeyK: 22, KeyJ: 21, KeyL: 20, KeyT: 4, KeyG: 5, KeyF: 6, KeyH: 7 },
      B: { Numpad8: 19, Numpad5: 18, Numpad4: 17, Numpad6: 16, Numpad2: 0, Numpad1: 1, Numpad0: 12, Numpad7: 10,
           Numpad9: 11, NumpadEnter: 3, NumpadDivide: 23, NumpadMultiply: 20, NumpadSubtract: 21, Numpad3: 22 },
    },
  };
  // 🕹 Arcade encoder layout (I-PAC / Xin-Mo / keyboard-encoder sticks): MAME's default keys, so one keyboard device
  // drives up to 4 players. Buttons 1-6 = RetroPad B, A, Y, X, L, R (the libretro arcade cores' order), coin = Select,
  // start = Start. On only with Settings > "Arcade encoder keys" (rh-settings.arcadeKeys); then it replaces A/B above.
  const ARCADE = {
    A: { ArrowUp: 4, ArrowDown: 5, ArrowLeft: 6, ArrowRight: 7, ControlLeft: 0, AltLeft: 8, Space: 1, ShiftLeft: 9, KeyZ: 10, KeyX: 11, Digit1: 3, Digit5: 2 },
    B: { KeyR: 4, KeyF: 5, KeyD: 6, KeyG: 7, KeyA: 0, KeyS: 8, KeyQ: 1, KeyW: 9, Digit2: 3, Digit6: 2 },
    C: { KeyI: 4, KeyK: 5, KeyJ: 6, KeyL: 7, ControlRight: 0, ShiftRight: 8, Enter: 1, Digit3: 3, Digit7: 2 },
    D: { Numpad8: 4, Numpad2: 5, Numpad4: 6, Numpad6: 7, Numpad0: 0, NumpadDecimal: 8, NumpadEnter: 1, Digit4: 3, Digit8: 2 },
  };
  // 📺 PS4 / PS5 browser: no Gamepad API, the pad sends only arrow keys and Enter (✕). Enter becomes the south
  // button (B on a RetroPad, A on N64 = jump / confirm) instead of Start, so a PlayStation can actually play as P1.
  const PS_BROWSER = /PlayStation\s*[45]|PlayStation;\s*PlayStation/i.test(typeof navigator !== "undefined" ? navigator.userAgent || "" : "");
  const ARCADE_MODS = new Set(["ControlLeft", "ControlRight", "AltLeft", "ShiftLeft", "ShiftRight"]);
  const settingsGet = k => { try { return (JSON.parse(localStorage.getItem("rh-settings") || "{}") || {})[k]; } catch { return undefined; } };
  const arcadeOn = () => !!settingsGet("arcadeKeys");
  const arcadeSwapped = () => { try { return localStorage.getItem("rh-arcade-swap") === "1"; } catch { return false; } };
  const ARCADE_HELP = "🕹 Arcade keys: P1 arrows + Ctrl/Alt/Space/Shift/Z/X, 1 start, 5 coin · P2 R/F/D/G + A/S/Q/W, 2 start, 6 coin · P3 I/J/K/L, 3 / 7 · P4 numpad, 4 / 8";
  const KEY_HELP = {
    retro: { A: "Arrows move · X = A · Z = B · S = X · A = Y · Q/W = L/R · Enter = Start · V = Select",
             B: "Numpad 8/4/5/6 move · 2 = A · 1 = B · 3 = X · 0 = Y · 7/9 = L/R · Enter = Start · + = Select" },
    n64:   { A: "Arrows = stick · X = A · Z = B · C = Z · Q/W = L/R · Enter = Start · I/J/K/L = C buttons · T/F/G/H = D-pad",
             B: "Numpad 8/4/5/6 = stick · 2 = A · 1 = B · 0 = Z · 7/9 = L/R · Enter = Start · / * - 3 = C buttons" },
  };

  // ---------------------------------------------------------------- calibration (see calibrate.js)
  // Lag equalization: when several controllers play on one computer, faster devices are delayed to match
  // the slowest calibrated one, so a wired pad doesn't beat a Bluetooth pad on input lag alone.
  const calibration = () => { try { return JSON.parse(localStorage.getItem("rh-calibration") || "{}") || {}; } catch { return {}; } };
  const MAX_EQUALIZE = 120;
  function lagPlan(deviceKeys) {
    const cal = calibration();
    const offs = deviceKeys.map(k => cal[k]?.offsetMs).filter(v => Number.isFinite(v));
    const worst = offs.length > 1 ? Math.max(...offs) : null;
    return key => {
      const o = cal[key]?.offsetMs;
      return worst == null || !Number.isFinite(o) ? 0 : Math.min(MAX_EQUALIZE, Math.max(0, worst - o));
    };
  }
  // Wraps a Pad so updates from one device arrive `ms` later (0 = passthrough).
  function delayed(pad, ms) {
    if (!ms) return pad;
    return {
      set: (...a) => setTimeout(() => pad.set(...a), ms),
      setAll: (src, arr) => { const copy = Array.from(arr); setTimeout(() => pad.setAll(src, copy), ms); },
      clear: src => setTimeout(() => pad.clear(src), ms),
    };
  }

  // layouts: { A: Pad, B: Pad } (either may be missing). opts.lagFor(deviceKey) -> ms delay.
  // layouts may also have C and D (players 3 and 4): only the arcade encoder layout uses them.
  function attachKeyboard(system, layouts, opts = {}) {
    const sch = scheme(system);
    let maps = [], arcade = false;
    const kbDelay = opts.lagFor ? opts.lagFor("keyboard") : 0;
    const build = () => {
      maps.forEach(([, pad, src]) => pad.clear(src));
      maps = []; arcade = sch === "retro" && arcadeOn();
      const sw = arcade && arcadeSwapped();
      for (const [name, pad] of Object.entries(layouts)) {
        let keys = arcade ? ARCADE[sw && name === "A" ? "B" : sw && name === "B" ? "A" : name] : KEYMAPS[sch][name];
        if (keys && PS_BROWSER && !arcade && name === "A") keys = { ...keys, Enter: 0 };
        if (pad && keys) maps.push([keys, delayed(pad, kbDelay), "kb" + name]);
      }
    };
    build();
    const typing = el => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
    const onKey = e => {
      if (typing(e.target) || e.metaKey) return;
      // Ctrl / Alt are arcade buttons on an encoder (P1 button 1 / 2); otherwise they mean a browser shortcut.
      if ((e.ctrlKey || e.altKey) && !(arcade && ARCADE_MODS.has(e.code))) return;
      const down = e.type === "keydown";
      let used = false;
      for (const [map, pad, src] of maps) {
        const id = map[e.code];
        if (id === undefined) continue;
        pad.set(src, id, down ? (isAxis(id) ? K : 1) : 0);
        used = true;
      }
      if (used) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    const release = () => maps.forEach(([, pad, src]) => pad.clear(src));
    const onArcade = () => build();
    window.addEventListener("rh-arcadekeys", onArcade);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
      window.removeEventListener("rh-arcadekeys", onArcade);
      release();
    };
  }
  // ⇄ Swap P1 / P2 on the arcade encoder (a cabinet whose P1 stick is on the right, or two friends trading sides).
  function swapArcade() {
    try { arcadeSwapped() ? localStorage.removeItem("rh-arcade-swap") : localStorage.setItem("rh-arcade-swap", "1"); } catch {}
    window.dispatchEvent(new Event("rh-arcadekeys"));
    return arcadeSwapped();
  }

  // ---------------------------------------------------------------- gamepads (standard mapping)
  const GP_BUTTONS = {
    retro: [0, 8, 1, 9, 10, 11, 12, 13, 2, 3, 14, 15, 4, 5, 6, 7],
    n64:   [0, 22, 1, 21, 10, 11, 12, 12, 3, 3, -1, -1, 4, 5, 6, 7],
  };
  const DEAD = 0.18;
  // ---- learned layouts (instruments.js): per device id, which raw button / axis is which RetroPad id.
  // { kind, controls: [{ id, type: "button"|"axis", index, target, rest, analog }] }. Used instead of the
  // standard mapping for that device, so guitars / drum kits with odd layouts (PS3, Wii, Rock Band dongles) work.
  let mapsCache = null;
  const padMaps = () => { if (!mapsCache) { try { mapsCache = JSON.parse(localStorage.getItem("rh-padmaps") || "{}") || {}; } catch { mapsCache = {}; } } return mapsCache; };
  window.addEventListener("rh-padmaps", () => { mapsCache = null; });
  window.addEventListener("storage", e => { if (e.key === "rh-padmaps") mapsCache = null; });
  function readLearned(gp, map, v) {
    for (const c of map.controls || []) {
      if (!(c.id >= 0 && c.id < N)) continue;
      if (c.type === "button") {
        const b = gp.buttons[c.index]; if (!b) continue;
        const val = typeof b === "object" ? (b.pressed || b.value > 0.5) : b > 0.5;
        if (val) { v[c.id] = isAxis(c.id) ? MAX : 1; if (c.id === 12 || c.id === 13) v[c.id + 12] = MAX; }
      } else {
        const a = gp.axes[c.index]; if (a === undefined) continue;
        const span = c.target - c.rest;
        if (!span) continue;
        // D-pad "hat" on one axis (Chrome on Windows, many dance mats and guitar strum bars): rests above 1,
        // directions 0..7 = up, up-right, right ... up-left at -1 + dir * 2/7. A learned straight direction also
        // counts in its two diagonals, so a hat mat registers jumps like ▲+▶.
        if (c.rest > 1.05 && Math.abs(c.target) <= 1.01) {
          if (Math.abs(a) > 1.01) continue;                                   // centred
          const dir = Math.round((a + 1) * 3.5) & 7, want = Math.round((c.target + 1) * 3.5) & 7;
          if (dir === want || (want % 2 === 0 && (dir === ((want + 1) & 7) || dir === ((want + 7) & 7)))) v[c.id] = isAxis(c.id) ? MAX : 1;
          continue;
        }
        const k = (a - c.rest) / span;                        // 0 at rest, 1 at the learned position
        if (c.analog) {
          if (k > 0.08) {
            const amt = Math.round(Math.min(1, k) * MAX);
            v[c.id] = Math.max(v[c.id], amt);
            if (c.id === 12 || c.id === 13) v[c.id + 12] = Math.max(v[c.id + 12], amt);   // 🏁 pedal: real analog gas/brake too
          }
        }
        else if (Math.abs(a - c.target) < Math.max(0.12, Math.abs(span) * 0.25)) v[c.id] = isAxis(c.id) ? MAX : 1;   // also D-pad "hats"
      }
    }
  }
  // Optional (Settings > "Real controllers get seats first", rh-settings.padsFirst): seats go to standard gamepads (and
  // devices with a learned layout) first; any other device (wheel, pedals, handbrake, flight stick) only gets the next
  // seat once it's actually used (a button, or a stick that isn't a resting pedal). Off = connection order, as before.
  const padsFirstOn = () => { try { return !!(JSON.parse(localStorage.getItem("rh-settings") || "{}") || {}).padsFirst; } catch { return false; } };
  // 🔗 Grouped devices (Settings > Sound, controls & stream > 🔗 Group controllers, localStorage rh-padgroups):
  // [[gamepad id, gamepad id, ...], ...]. A wheel, its pedals and a shifter are 3 USB devices, and before this they
  // took P1, P2 and P3. Devices in one group share ONE seat (the Pad merges them), so the wheel player is just P1.
  let groupsCache = null;
  const padGroups = () => {
    if (!groupsCache) {
      groupsCache = new Map();
      try {
        const raw = JSON.parse(localStorage.getItem("rh-padgroups") || "[]");
        if (Array.isArray(raw)) raw.slice(0, 8).forEach((g, gi) => { if (Array.isArray(g)) g.slice(0, 8).forEach(id => { if (typeof id === "string" && id.length < 200 && !groupsCache.has(id)) groupsCache.set(id, gi); }); });
      } catch {}
    }
    return groupsCache;
  };
  const savePadGroups = list => {
    const clean = (Array.isArray(list) ? list : []).map(g => [...new Set((g || []).filter(id => typeof id === "string" && id && id.length < 200))]).filter(g => g.length > 1).slice(0, 8);
    try { clean.length ? localStorage.setItem("rh-padgroups", JSON.stringify(clean)) : localStorage.removeItem("rh-padgroups"); } catch {}
    groupsCache = null; window.dispatchEvent(new Event("rh-padgroups"));
    return clean;
  };
  const listPadGroups = () => { try { const r = JSON.parse(localStorage.getItem("rh-padgroups") || "[]"); return Array.isArray(r) ? r : []; } catch { return []; } };
  window.addEventListener("rh-padgroups", () => { groupsCache = null; });
  window.addEventListener("storage", e => { if (e.key === "rh-padgroups") groupsCache = null; });

  // padFor(gamepadOrder) -> Pad or null. gamepadOrder = 0 for the first connected gamepad, 1 for the next, ...
  // opts.lagFor(deviceKey) -> ms delay (lag equalization). Deadzones come from calibration, per device.
  // opts.rawOrder: always connection order (the instrument wizard tests one exact device).
  function attachGamepads(system, padFor, opts = {}) {
    const sch = scheme(system), analog = ANALOG_SYSTEMS.has(system);
    const buttons = GP_BUTTONS[sch];
    let raf = 0, stopped = false;
    const used = new Map(); // gamepad.index -> Pad
    const wrapped = new Map(); // gamepad.index -> { pad, out }
    // Pedals, handbrakes and wheel pedals often rest at full deflection (-1 or +1). A stick never does when it's
    // plugged in, so an axis first seen at an extreme is a pedal: it's left out of the stick / D-pad reading.
    // (Before, a handbrake resting at -1, -1 held Up + Left on its seat for the whole game.)
    const pinned = new Map(); // gamepad.index -> Set(axis index)
    let smart = !opts.rawOrder && padsFirstOn();
    const used1st = new Map(); // gamepad.index -> when an odd device was first used (smart order)
    const onSet = () => { smart = !opts.rawOrder && padsFirstOn(); };
    window.addEventListener("rh-padsfirst", onSet); window.addEventListener("storage", onSet);
    const pinOf = gp => { let pin = pinned.get(gp.index); if (!pin) { pin = new Set(); gp.axes.forEach((a, i) => { if (Math.abs(a) > 0.9) pin.add(i); }); pinned.set(gp.index, pin); } return pin; };
    // A grouped set was put together on purpose, so it counts as a real controller for "seats first".
    const ready = gp => gp.mapping === "standard" || !!padMaps()[gp.id] || padGroups().has(gp.id);
    // Group leaders take a seat; the other members of a group sit on their leader's seat (same Pad).
    function grouped(list) {
      if (opts.rawOrder) return seatOrder(list);
      const gmap = padGroups();
      if (!gmap.size) return seatOrder(list);
      const lead = new Map(), takers = [], members = [];
      // Leader = the group's standard / learned device if there is one (the wheel), else the first connected.
      const sorted = [...list].sort((a, b) => (ready(b) && (b.mapping === "standard" || padMaps()[b.id]) ? 1 : 0) - (ready(a) && (a.mapping === "standard" || padMaps()[a.id]) ? 1 : 0) || a.index - b.index);
      for (const gp of sorted) {
        const g = gmap.get(gp.id);
        if (g == null) continue;
        if (!lead.has(g)) lead.set(g, gp); else members.push([gp, lead.get(g)]);
      }
      const memberSet = new Set(members.map(([gp]) => gp));
      for (const gp of list) if (!memberSet.has(gp)) takers.push(gp);
      const out = seatOrder(takers);
      const orderOf = new Map(out.map(([gp, o]) => [gp.index, o]));
      for (const [gp, l] of members) out.push([gp, orderOf.has(l.index) ? orderOf.get(l.index) : -1]);
      return out;
    }
    function seatOrder(list) {
      if (!smart) return list.map((gp, i) => [gp, i]);
      const now = performance.now();
      for (const gp of list) {
        if (ready(gp) || used1st.has(gp.index)) continue;
        const pin = pinOf(gp);
        const pressed = gp.buttons.some(b => (typeof b === "object" ? b.pressed || b.value > 0.5 : b > 0.5));
        const moved = gp.axes.some((a, i) => !pin.has(i) && Math.abs(a) > 0.5);
        if (pressed || moved) used1st.set(gp.index, now);
      }
      const first = list.filter(ready), later = list.filter(gp => !ready(gp) && used1st.has(gp.index)).sort((a, b) => used1st.get(a.index) - used1st.get(b.index));
      const out = [...first, ...later].map((gp, i) => [gp, i]);
      for (const gp of list) if (!out.some(([g]) => g === gp)) out.push([gp, -1]);       // not seated (yet)
      return out;
    }
    let cal = calibration();
    const onConn = () => { cal = calibration(); wrapped.clear(); pinned.clear(); };
    window.addEventListener("gamepadconnected", onConn);
    let lastTick = 0;
    const tick = () => {
      if (stopped) return;
      lastTick = performance.now();
      const list = Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter(Boolean);
      const seen = new Set();
      grouped(list).forEach(([gp, order]) => {
        const base = order < 0 ? null : padFor(order);
        const src = "gp" + gp.index;
        seen.add(gp.index);
        // This device moved to another seat (or has none now): let go of everything it held on the old one.
        const prev = used.get(gp.index);
        if (prev && (!base || wrapped.get(gp.index)?.base !== base)) { prev.clear(src); used.delete(gp.index); }
        if (!base) return;
        let w = wrapped.get(gp.index);
        if (!w || w.base !== base) wrapped.set(gp.index, w = { base, pad: delayed(base, opts.lagFor ? opts.lagFor(gp.id) : 0) });
        const pad = w.pad;
        used.set(gp.index, pad);
        const c = cal[gp.id] || {};
        const dead = Number.isFinite(c.deadzone) ? c.deadzone : DEAD;
        const tdead = Number.isFinite(c.triggerDeadzone) ? c.triggerDeadzone : 0;
        const v = new Array(NX).fill(0);
        const learned = padMaps()[gp.id];
        if (learned) { readLearned(gp, learned, v); pad.setAll(src, v); return; }
        gp.buttons.forEach((b, i) => {
          const id = buttons[i];
          if (id === undefined || id < 0) return;
          let val;
          if (typeof b !== "object") val = b > 0.5 ? 1 : 0;
          else if (i === 6 || i === 7) {
            val = b.value > Math.max(tdead, 0.5) || (b.pressed && b.value > tdead) ? 1 : 0;
            // Analog trigger travel (L2 = 24, R2 = 25): racing games read how far it's pressed, not just on/off.
            if (sch === "retro" && b.value > tdead + 0.02) v[i === 6 ? X.L2 : X.R2] = Math.round(Math.min(1, (b.value - tdead) / Math.max(0.05, 1 - tdead)) * MAX);
          }
          else val = b.pressed || b.value > 0.5 ? 1 : 0;
          if (val) v[id] = 1;
        });
        const pin = pinOf(gp);
        // Radial deadzone, rescaled so the stick still reaches full deflection.
        const radial = (ix, iy) => {
          const x = pin.has(ix) ? 0 : gp.axes[ix] || 0, y = pin.has(iy) ? 0 : gp.axes[iy] || 0, m = Math.hypot(x, y);
          if (m < dead) return [0, 0];
          const k = Math.min(1, (m - dead) / (1 - dead)) / m;
          return [x * k, y * k];
        };
        const stick = ([x, y], base) => {
          if (x > 0) v[base] = Math.max(v[base], x * MAX); else if (x < 0) v[base + 1] = Math.max(v[base + 1], -x * MAX);
          if (y > 0) v[base + 2] = Math.max(v[base + 2], y * MAX); else if (y < 0) v[base + 3] = Math.max(v[base + 3], -y * MAX);
        };
        const left = radial(0, 1);
        if (analog) stick(left, 16);
        else {
          // Consoles without analog sticks: the left stick drives the D-pad.
          if (left[0] > 0.5) v[7] = 1; if (left[0] < -0.5) v[6] = 1;
          if (left[1] > 0.5) v[5] = 1; if (left[1] < -0.5) v[4] = 1;
        }
        if (analog || sch === "n64") stick(radial(2, 3), 20);
        if (sch === "n64") for (let i = 20; i <= 23; i++) v[i] = v[i] > MAX * 0.5 ? MAX : 0;
        pad.setAll(src, v);
      });
      for (const [index, pad] of used) if (!seen.has(index)) { pad.clear("gp" + index); used.delete(index); pinned.delete(index); used1st.delete(index); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // rAF pauses in background tabs, and in a window that's covered even while the page still says "visible":
    // whenever frames stop arriving, keep polling every 50 ms so controllers keep working.
    const bg = setInterval(() => { if (document.hidden || performance.now() - lastTick > 120) { cancelAnimationFrame(raf); tick(); } }, 50);
    return () => { stopped = true; cancelAnimationFrame(raf); clearInterval(bg); window.removeEventListener("gamepadconnected", onConn); window.removeEventListener("rh-padsfirst", onSet); window.removeEventListener("storage", onSet); for (const [i, p] of used) p.clear("gp" + i); };
  }

  // ---------------------------------------------------------------- touch controller
  function el(cls, text, style) {
    const d = document.createElement("div");
    d.className = cls; if (text) d.textContent = text;
    if (style) Object.assign(d.style, style);
    return d;
  }
  function touchButton(root, pad, id, label, cls, style) {
    const b = el("tp tp-btn " + (cls || ""), label, style);
    const src = "touch" + id + "_" + Math.random().toString(36).slice(2, 6);
    const on = e => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); b.classList.add("on"); pad.set(src, id, isAxis(id) ? MAX : 1); };
    const off = e => { e.preventDefault(); b.classList.remove("on"); pad.set(src, id, 0); };
    b.addEventListener("pointerdown", on);
    b.addEventListener("pointerup", off);
    b.addEventListener("pointercancel", off);
    b.addEventListener("lostpointercapture", off);
    b.addEventListener("contextmenu", e => e.preventDefault());
    root.appendChild(b);
    return b;
  }
  function touchStick(root, pad, ids, style) {
    const area = el("tp tp-stick", "", style);
    const knob = el("tp-knob");
    area.appendChild(knob);
    const R = 50;
    let pid = null, cx = 0, cy = 0;
    const apply = (dx, dy) => {
      const len = Math.hypot(dx, dy), k = len > R ? R / len : 1;
      dx *= k; dy *= k;
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const x = dx / R, y = dy / R;
      pad.set("stick", ids.right, x > 0.08 ? x * MAX : 0);
      pad.set("stick", ids.left, x < -0.08 ? -x * MAX : 0);
      pad.set("stick", ids.down, y > 0.08 ? y * MAX : 0);
      pad.set("stick", ids.up, y < -0.08 ? -y * MAX : 0);
    };
    area.addEventListener("pointerdown", e => {
      e.preventDefault(); pid = e.pointerId; area.setPointerCapture?.(pid);
      const r = area.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2;
      apply(e.clientX - cx, e.clientY - cy);
    });
    area.addEventListener("pointermove", e => { if (e.pointerId === pid) { e.preventDefault(); apply(e.clientX - cx, e.clientY - cy); } });
    const end = e => { if (e.pointerId !== pid) return; pid = null; knob.style.transform = ""; pad.clear("stick"); };
    area.addEventListener("pointerup", end);
    area.addEventListener("pointercancel", end);
    area.addEventListener("lostpointercapture", end);
    root.appendChild(area);
  }
  function touchDpad(root, pad, ids, style) {
    const d = el("tp tp-dpad", "", style);
    root.appendChild(d);
    const sub = { position: "absolute" };
    touchButton(d, pad, ids.up, "▲", "", { ...sub, left: "48px", top: "0" });
    touchButton(d, pad, ids.down, "▼", "", { ...sub, left: "48px", top: "96px" });
    touchButton(d, pad, ids.left, "◀", "", { ...sub, left: "0", top: "48px" });
    touchButton(d, pad, ids.right, "▶", "", { ...sub, left: "96px", top: "48px" });
  }
  function createTouch(container, system, pad) {
    const root = el("touchpad");
    const sch = scheme(system);
    if (sch === "n64") {
      touchStick(root, pad, { right: 16, left: 17, down: 18, up: 19 }, { left: "24px", bottom: "28px" });
      touchButton(root, pad, 12, "Z", "small", { left: "48px", bottom: "190px" });
      touchButton(root, pad, 10, "L", "pill", { left: "16px", top: "16px" });
      touchButton(root, pad, 11, "R", "pill", { right: "16px", top: "16px" });
      touchButton(root, pad, 0, "A", "", { right: "96px", bottom: "36px" });
      touchButton(root, pad, 1, "B", "", { right: "160px", bottom: "84px" });
      touchButton(root, pad, 23, "C▲", "c", { right: "60px", bottom: "190px" });
      touchButton(root, pad, 22, "C▼", "c", { right: "60px", bottom: "102px" });
      touchButton(root, pad, 21, "C◀", "c", { right: "104px", bottom: "146px" });
      touchButton(root, pad, 20, "C▶", "c", { right: "16px", bottom: "146px" });
      touchButton(root, pad, 3, "START", "pill", { left: "calc(50% - 35px)", bottom: "16px" });
    } else {
      touchDpad(root, pad, { up: 4, down: 5, left: 6, right: 7 }, { left: "20px", bottom: "36px" });
      if (ANALOG_SYSTEMS.has(system)) touchStick(root, pad, { right: 16, left: 17, down: 18, up: 19 }, { left: "24px", bottom: "200px", transform: "scale(.8)", transformOrigin: "left bottom" });
      touchButton(root, pad, 8, "A", "", { right: "20px", bottom: "90px" });
      touchButton(root, pad, 0, "B", "", { right: "84px", bottom: "36px" });
      touchButton(root, pad, 9, "X", "", { right: "84px", bottom: "144px" });
      touchButton(root, pad, 1, "Y", "", { right: "148px", bottom: "90px" });
      touchButton(root, pad, 10, "L", "pill", { left: "16px", top: "16px" });
      touchButton(root, pad, 11, "R", "pill", { right: "16px", top: "16px" });
      if (TRIGGER_SYSTEMS.has(system)) {
        touchButton(root, pad, 12, "L2", "pill", { left: "96px", top: "16px" });
        touchButton(root, pad, 13, "R2", "pill", { right: "96px", top: "16px" });
      }
      touchButton(root, pad, 2, "SELECT", "pill", { left: "calc(50% - 78px)", bottom: "16px" });
      touchButton(root, pad, 3, "START", "pill", { left: "calc(50% + 8px)", bottom: "16px" });
    }
    container.appendChild(root);
    return {
      root,
      show(on) { root.hidden = !on; if (!on) for (const k of [...pad.sources.keys()]) if (k.startsWith("touch") || k === "stick") pad.clear(k); },
      destroy() { root.remove(); },
    };
  }

  window.RH = Object.assign(window.RH || {}, {
    Input: { Pad, attachKeyboard, attachGamepads, createTouch, KEY_HELP, ARCADE_HELP, arcadeOn, swapArcade, arcadeSwapped, scheme, N, NX, EXT, X, MAX, hasExt, lagPlan, padMaps,
      padGroups: listPadGroups, savePadGroups },
  });
})();
