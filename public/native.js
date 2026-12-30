// Native emulators (PS2, GameCube, Wii, PS3, Xbox 360, Wii U), host side.
// The hub server launches the emulator on this computer; this page captures its window and hands the tracks to
// the normal netplay stream (HostNet), and forwards guests' controller state to the server's input bridge,
// which turns it into virtual gamepads. Only works for the owner, in a browser on the hub's own computer.
(function () {
  "use strict";
  const N = 24, FRAME = 2 + N * 2, EXT = 11;
  // 🎮 Controllers 2.0: L2/R2 carry how far the trigger is pressed (1 = fully, from a digital button; 2..32767 = analog),
  // and motion / touch go in a separate ext frame (byte 1 = 3) that the hub feeds to its DSU (cemuhook) server.
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "native" },
    body: JSON.stringify(body || {}), keepalive: true }).then(async r => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j;
  });

  const status = () => fetch("/api/native", { cache: "no-store" }).then(r => r.json());
  const launch = (path, system, opts = {}) => post("/api/native/launch", { path, ...(system ? { system } : {}), headless: !!opts.headless, ...(opts.fair ? { fair: true } : {}),
    ...(opts.players ? { players: opts.players } : {}),
    ...(opts.coop ? { coop: { hack: opts.coop.hack, variant: opts.coop.variant } } : {}),
    ...(opts.variant ? { variant: opts.variant.id } : {}),
    ...(opts.gba ? { gba: { players: opts.gba.players } } : {}) });
  const showWindow = show => post("/api/native/window", { show });
  const stop = () => post("/api/native/stop").catch(() => {});

  // Window capture. Must be called from a click. Audio: browsers only share system audio when a whole screen
  // (Chrome/Edge on Windows: tick "Share system audio") or a tab is picked, so a window share is video-only.
  // headless: keep focus on this page after the window is picked (Chrome / Edge 124+), since the emulator is off-screen.
  async function capture({ headless, tab } = {}) {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("This browser can't capture other windows. Use Chrome, Edge or Firefox.");
    let controller = null;
    if (headless && typeof window.CaptureController === "function") {
      controller = new CaptureController();
      try { controller.setFocusBehavior("no-focus-change"); } catch {}
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      ...(controller ? { controller } : {}),
      video: { frameRate: { ideal: 60, max: 60 }, displaySurface: tab ? "browser" : "window", cursor: "never" },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, restrictOwnAudio: true },
      systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include", monitorTypeSurfaces: "include",
    });
    const v = stream.getVideoTracks()[0];
    try { v.contentHint = "motion"; } catch {}
    return stream;
  }

  // Guest controller state -> server -> virtual gamepads. slots: the online seats that MAY get a pad; plugged: the
  // ones occupied right now (default: all of them). 🪑 plug(slot) / unplug(slot) when a guest sits down or leaves,
  // so a virtual controller exists only for an occupied seat.
  class Bridge {
    constructor(slots, { onState, web, plugged } = {}) {
      this.slots = slots.slice().sort((a, b) => a - b);
      this.plugged = new Set((plugged || this.slots).filter(s => this.slots.includes(s)));
      this.web = /^[A-Z0-9]{8,16}$/.test(String(web || "")) ? String(web) : "";   // 🔑 web page lobby key (see app.js webKey)
      this.onState = onState || (() => {});
      this.last = new Map();        // slot -> last values (re-sent after a reconnect)
      this.closed = false; this.ws = null; this.retry = 1000;
      this._connect();
    }
    _connect() {
      const ws = this.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/native-input?slots=${this.slots.join(",")}&plug=${[...this.plugged].sort((a, b) => a - b).join(",")}${this.web ? "&web=" + this.web : ""}`);
      ws.binaryType = "arraybuffer"; this.up = false;
      ws.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === "ready") {
          this.retry = 1000; this.up = true;
          // Seats that sat down / left while the bridge was starting: plug / unplug them now.
          const srv = new Set(m.slots || []);
          for (const s of this.plugged) if (!srv.has(s)) this._ctrl(s, true);
          for (const s of srv) if (!this.plugged.has(s)) this._ctrl(s, false);
          this.onState("ready", m.backend);
          for (const [s, v] of this.last) this._send(s, v);
        }
      };
      ws.onclose = e => {
        if (this.closed) return;
        this.onState(e.code === 4000 ? "unavailable" : "retrying", e.reason || "");
        if (e.code === 4000) return;             // the bridge can't run (missing library / driver): don't hammer it
        setTimeout(() => { if (!this.closed) this._connect(); }, this.retry);
        this.retry = Math.min(this.retry * 2, 10000);
      };
    }
    _send(slot, values) {
      if (this.ws?.readyState !== 1) return;
      const buf = new ArrayBuffer(FRAME), dv = new DataView(buf);
      dv.setUint8(0, slot); dv.setUint8(1, 1);
      for (let i = 0; i < N; i++) {
        let x = Number(values[i]) || 0;
        if (i === 12 || i === 13) { const a = Number(values[i + 12]) || 0; x = a > 1 ? a : (x ? 1 : 0); }
        dv.setUint16(2 + i * 2, Math.max(0, Math.min(32767, Math.round(x))), true);
      }
      try { this.ws.send(buf); } catch {}
      this._ext(slot, values);
    }
    // Motion + touch (ids 26..34) only when they change; signed values go as 16-bit two's complement.
    _ext(slot, values) {
      const key = Array.from({ length: EXT }, (_, j) => Math.round(Number(values[N + j]) || 0)).join(",");
      if ((this.extLast ||= new Map()).get(slot) === key) return;
      this.extLast.set(slot, key);
      const buf = new ArrayBuffer(FRAME), dv = new DataView(buf);
      dv.setUint8(0, slot); dv.setUint8(1, 3);
      key.split(",").forEach((x, j) => dv.setInt16(2 + j * 2, Math.max(-32767, Math.min(32767, Number(x))), true));
      try { this.ws.send(buf); } catch {}
    }
    send(slot, values) {
      if (!this.plugged.has(slot)) return;
      this.last.set(slot, values.slice());
      this._send(slot, values);
    }
    _ctrl(slot, on) {
      if (this.ws?.readyState !== 1 || !this.up) return;     // not ready yet: "ready" reconciles with the current set
      const buf = new ArrayBuffer(FRAME), dv = new DataView(buf);
      dv.setUint8(0, slot); dv.setUint8(1, 2); dv.setUint16(2, on ? 1 : 0, true);
      try { this.ws.send(buf); } catch {}
    }
    plug(slot) {
      if (!this.slots.includes(slot) || this.plugged.has(slot)) return false;
      this.plugged.add(slot); this._ctrl(slot, true); return true;
    }
    unplug(slot) {
      if (!this.plugged.has(slot)) return false;
      this.plugged.delete(slot); this.last.delete(slot); this.extLast?.delete(slot); this._ctrl(slot, false); return true;
    }
    count() { return this.plugged.size; }
    release(slot) { this.send(slot, new Array(N).fill(0)); }
    close() { this.closed = true; try { this.ws?.close(); } catch {} }
  }

  // 🧰 Pre-flight wizard (core/runner/adapters via /api/native/preflight). Shown before a native launch when the
  // emulator hasn't been set up by RetroDuck yet (first run, or its adapter changed) or something it needs is
  // missing. Resolves true = go on with the launch, false = the owner cancelled. Never blocks on a failed check.
  const ICON = { ok: "✅", warn: "⚠️", missing: "❌", manual: "ℹ️" };
  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    for (const k of kids) if (k != null) n.append(k);
    return n;
  };
  const preflight = (system, path, { players, headless } = {}) => {
    const q = new URLSearchParams({ system, ...(path ? { path } : {}), ...(players ? { players: String(players) } : {}), ...(headless ? { headless: "1" } : {}) });
    return fetch(`/api/native/preflight?${q}`, { cache: "no-store" }).then(async r => {
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      return j;
    });
  };
  const setup = (action, system, path, opts = {}) => post("/api/native/setup", { action, system, ...(path ? { path } : {}), players: opts.players, headless: !!opts.headless });

  let dlg = null;
  function wizardDialog() {
    if (dlg) return dlg;
    dlg = el("dialog", { id: "preflight-dlg", className: "wide" });
    dlg.setAttribute("aria-labelledby", "pf-title");
    dlg.append(el("h2", { id: "pf-title" }), el("p", { id: "pf-sub", className: "muted small" }), el("ul", { id: "pf-checks", className: "pf-list" }),
      el("details", { id: "pf-plan-box" }, el("summary", { textContent: "What RetroDuck will set up" }), el("ul", { id: "pf-plan", className: "pf-list small" })),
      el("div", { id: "pf-manual" }), el("p", { id: "pf-msg", className: "small" }),
      el("div", { className: "row end", style: "margin-top:14px;gap:8px;flex-wrap:wrap" },
        el("button", { id: "pf-cancel", type: "button", textContent: "Cancel" }),
        el("button", { id: "pf-boot", type: "button", hidden: true }),
        el("button", { id: "pf-recheck", type: "button", textContent: "Check again" }),
        el("button", { id: "pf-go", type: "button", className: "primary", textContent: "Set up and start" })));
    document.body.append(dlg);
    return dlg;
  }

  function render(r) {
    const $ = id => dlg.querySelector("#" + id);
    $("pf-title").textContent = `🧰 ${r.label}: first-time check`;
    $("pf-sub").textContent = r.first_run_completed
      ? `Something ${r.label} needs is missing, or RetroDuck's setup for it changed.`
      : `RetroDuck checks ${r.label} once and sets it up for lobbies: player n = Xbox pad n (you on pad 1, guests on their virtual pads), no pop-ups that would stop a stream. Your own settings and controller profiles are kept.`;
    $("pf-checks").replaceChildren(...r.checks.map(c => el("li", {},
      el("span", { textContent: `${ICON[c.status] || "•"} ` }), el("b", { textContent: c.label }), el("span", { textContent: c.detail ? ` — ${c.detail}` : "" }),
      c.fix && c.status !== "ok" ? el("div", { className: "muted small", textContent: c.fix }) : null)));
    const changes = (r.plan?.changes || []).filter(c => c.kind !== "arg" || c.detail);
    const said = { written: "will set", unchanged: "already set", "kept-yours": "keeps yours", skipped: "skipped", arg: "this launch only" };
    $("pf-plan").replaceChildren(...changes.map(c => el("li", { textContent: `${c.target}: ${c.detail} (${said[c.applied] || c.applied})` })));
    $("pf-plan-box").hidden = !changes.length;
    const manual = r.plan?.manual || [];
    $("pf-manual").replaceChildren(...(manual.length ? [el("p", { className: "small", textContent: "Once, by hand:" }),
      el("ul", { className: "pf-list small" }, ...manual.map(m => el("li", { textContent: m })))] : []));
    const boot = r.checks.find(c => c.id === "firstboot" && c.status !== "ok");
    $("pf-boot").hidden = !boot;
    $("pf-boot").textContent = `Open ${r.label} once`;
    $("pf-go").disabled = !!r.blocking;
    $("pf-go").textContent = r.blocking ? "Fix the ❌ first" : "Set up and start";
  }

  async function wizard(system, path, opts = {}) {
    let r;
    try { r = await preflight(system, path, opts); } catch { return true; }      // no answer: launch as before
    if (!r?.available || !r.ok) return true;
    if (!r.blocking && !r.needs_provisioning && !r.attention) return true;
    const d = wizardDialog(), $ = id => d.querySelector("#" + id), Modal = window.RH?.UI?.Modal;
    render(r);
    $("pf-msg").textContent = "";
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (done) return; done = true; for (const b of ["pf-go", "pf-cancel", "pf-recheck", "pf-boot"]) $(b).onclick = null;
        if (Modal) Modal.close(d); else d.close(); resolve(v); };
      const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { $("pf-msg").textContent = e.message; } finally { btn.disabled = btn.id === "pf-go" && !!r.blocking; } };
      const recheck = async () => { r = await preflight(system, path, opts); render(r); };
      $("pf-cancel").onclick = () => finish(false);
      $("pf-recheck").onclick = () => busy($("pf-recheck"), async () => { await recheck(); $("pf-msg").textContent = "Checked again."; });
      $("pf-boot").onclick = () => busy($("pf-boot"), async () => {
        await setup("first-boot", system, path, opts);
        $("pf-msg").textContent = `${r.label} is open: finish its own first-run window, close it, then press Check again.`;
      });
      $("pf-go").onclick = () => busy($("pf-go"), async () => {
        const s = await setup("provision", system, path, opts);
        if (s.blocking) { await recheck(); throw new Error("Something is still missing (❌)."); }
        finish(true);
      });
      if (Modal) Modal.open(d, { focus: "#pf-go", onClose: () => finish(false) }); else d.showModal();
    });
  }

  window.RH = Object.assign(window.RH || {}, { Native: { status, launch, stop, capture, showWindow, Bridge, preflight, setup, wizard } });
})();
