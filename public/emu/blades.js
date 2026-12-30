// 🦆 RetroDuck in-game Guide: four sliding blades over the game. Talks to the emulator only through emu-core
// and the page's emu-bridge (progress / ready / error / frameMetrics); page actions reuse the HUD's own buttons,
// so their rules (host only, confirmations...) stay in one place.
//
//   Open / close: ☰ Guide (HUD), ` key, pad Guide button or Select+Start held; Esc / B / Start closes.
//   Blades: LB / RB, Q / E, PageUp / PageDown, ← / → (unless a slider or list has focus), tabs, swipe.
//   Items: ↑ / ↓ or D-pad (150 ms repeat lock), Enter / A; ← / → change a focused slider or list.
// While open, this page's own controllers are held at "nothing pressed" (gate()); guests keep playing.
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const BLADES = [
    { id: "play", label: "Quick Play", hint: "Game, saves, loading" },
    { id: "input", label: "Controls", hint: "Pads, keys, touch" },
    { id: "av", label: "Display & Audio", hint: "Picture and sound" },
    { id: "sys", label: "System & Netplay", hint: "Core, BIOS, speed, log" },
  ];
  const store = {
    get(k, d) { try { return { ...d, ...(JSON.parse(localStorage.getItem(k) || "{}") || {}) }; } catch { return { ...d }; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const disp = store.get("rd-display", { aspect: "auto", shader: "disabled", scan: false });
  const vpad = store.get("rd-vpad", { op: 1, scale: 1 });

  let ctx = null, built = false, isOpen = false, cur = 0;
  let root, shell, stageEl, dockL, dockR, blades = [], refreshT = 0, padT = 0, padRaf = 0, hideT = 0;
  const offs = [];
  const log = [];
  const fps = [];
  let prog = { pct: 0, stage: "", err: "", ready: false };

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const addLog = (kind, text) => {
    log.push(`${new Date().toLocaleTimeString([], { hour12: false })} ${kind.padEnd(8)} ${text}`);
    if (log.length > 80) log.shift();
  };
  const fmtSize = n => !n ? "" : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  const hud = id => { const b = $(id); return b && !b.hidden ? b : null; };

  // ------------------------------------------------------------------ building blocks
  // An item row: a button (act) or a label holding a control. desc/now feed the preview pane.
  function item(b, o) {
    const row = el(o.control ? "label" : "button", "bl-item");
    if (!o.control) row.type = "button";
    const lbl = el("span", "lbl", o.label);
    row.append(lbl);
    if (o.control) row.append(o.control);
    else if (o.now) { const v = el("span", "val"); row.append(v); row.__val = v; }
    row.__o = o;
    if (o.act) row.addEventListener("click", e => { if (row.getAttribute("aria-disabled") === "true") return; e.preventDefault(); o.act(row); });
    const show = () => preview(b, row);
    row.addEventListener("focusin", show);
    row.addEventListener("pointerenter", show);
    b.items.push(row);
    return row;
  }
  function preview(b, row) {
    b.items.forEach(r => r.classList.toggle("sel", r === row));
    b.sel = row;
    const o = row.__o;
    b.pvTitle.textContent = o.label;
    b.pvText.textContent = (typeof o.desc === "function" ? o.desc() : o.desc) || "";
    b.pvNow.textContent = o.now ? o.now() || "" : "";
  }
  // Live values of the open blade: its own refresh, then every row's "now" text and the preview.
  function refreshBlade(b) {
    try { b.refresh(); } catch (e) { addLog("guide", `refresh: ${e.message}`); }
    for (const r of b.items) if (r.__val && r.__o.now) r.__val.textContent = r.__o.now() || "";
    if (b.sel?.__o.now) b.pvNow.textContent = b.sel.__o.now() || "";
  }
  function section(title) { const s = el("div", "bl-sec"); if (title) s.append(el("h3", "", title)); const ul = el("div", "bl-list"); s.append(ul); s.list = ul; return s; }
  function acc(title) { const d = el("details", "bl-acc"); d.append(el("summary", "", title)); const inn = el("div", "in"); d.append(inn); d.inner = inn; return d; }
  function slider(min, max, step, value, onInput) {
    const r = el("input"); r.type = "range"; r.min = min; r.max = max; r.step = step; r.value = value;
    r.addEventListener("input", () => onInput(Number(r.value)));
    return r;
  }
  function select(options, value, onChange) {
    const s = el("select");
    for (const [v, t] of options) { const o = el("option", "", t); o.value = v; s.append(o); }
    s.value = value;
    s.addEventListener("change", () => onChange(s.value));
    return s;
  }
  function check(value, onChange) {
    const c = el("input"); c.type = "checkbox"; c.checked = !!value;
    c.addEventListener("change", () => onChange(c.checked));
    return c;
  }

  // ------------------------------------------------------------------ the 4 blades
  function buildPlay(b) {
    const status = el("div", "bl-status");
    const state = el("b"), detail = el("span");
    status.append(state, detail);
    const bar = el("div", "bl-bar"); bar.append(el("i"));
    b.refresh = () => {
      const running = window.EmuCore?.isRunning?.();
      state.textContent = prog.err ? "Problem" : running || ctx.mode !== "emu" ? "Playing" : "Loading";
      state.className = prog.err ? "bad" : "";
      detail.textContent = prog.err ? prog.err : running || ctx.mode !== "emu" ? `${ctx.title || ""}` : `${Math.round(prog.pct)}%${prog.stage ? ` · ${prog.stage}` : ""}`;
      bar.style.setProperty("--p", String((running || ctx.mode !== "emu") && !prog.err ? 1 : prog.pct / 100));
      bar.hidden = ctx.mode !== "emu";
    };
    const s1 = section("Now");
    s1.list.append(
      item(b, { label: "▶ Resume", desc: "Close the Guide and go back to the game.", act: () => close() }),
      item(b, { label: "💾 Save now", desc: "Save the game right now. A copy goes to every player, so whoever hosts next can carry on.",
        now: () => hud("g-save") ? "" : "Only the host of a co-op game can save here", act: () => { const x = hud("g-save"); if (x) { x.click(); } } }),
      item(b, { label: "📂 Saved games", desc: "Pick a save to load, rename or delete it.", now: () => hud("g-saves") ? "" : "Not in this mode",
        act: () => { const x = hud("g-saves"); if (x) { close(); x.click(); } } }),
      item(b, { label: "↻ Play again", desc: "Back to the lobby with the same game and settings; everyone readies up again.", now: () => hud("g-rematch") ? "" : "Host only",
        act: () => hud("g-rematch")?.click() }),
    );
    const s2 = section("Game");
    s2.list.append(
      item(b, { label: "Game file", desc: "The file this game runs from.", now: () => {
        const g = ctx.game?.(); if (!g) return ctx.mode === "guest" ? "Streamed from the host" : "";
        return [g.name, fmtSize(g.size), g.source].filter(Boolean).join(" · ");
      } }),
      item(b, { label: "Load my own ROM", desc: "Late joiners in Single-Player Ghost need their own copy of the game: drop it in the box on the loading screen.",
        now: () => $("load-rom") && !$("load-rom").hidden ? "Needed now" : "Not needed", act: () => { if ($("load-rom") && !$("load-rom").hidden) close(); } }),
      item(b, { label: "🔗 Copy invite link", desc: "Copies a link friends can open to join this lobby (the password isn't included).", act: () => $("g-invite")?.click() }),
      item(b, { label: "⛶ Fullscreen", desc: "Fill the screen with the game. Press it again (or Esc) to go back.", act: () => $("g-full")?.click() }),
      item(b, { label: "🚪 Leave", desc: "Leave the game. If you're the host, the match ends for everyone.", act: () => { close(); $("g-leave")?.click(); } }),
    );
    b.body.append(status, bar, s1, s2);
  }

  function buildInput(b) {
    const pads = section("Controllers (live)");
    const padRows = [];
    for (let i = 0; i < 4; i++) {
      const r = item(b, { label: `Controller ${i + 1}`, desc: "Plug in or press a button on a pad and it shows up here. Seats follow the order controllers were connected (Settings can give real pads seats first).",
        now: () => padText(i) });
      padRows.push(r); pads.list.append(r);
    }
    const keys = section("Keyboard");
    keys.list.append(item(b, { label: "Keys", desc: () => ctx.keyHelp?.() || "Keyboard keys for this console.", act: () => {} }));
    const more = acc("Seats and calibration");
    const l = el("div", "bl-list");
    const pf = $("s-padsfirst");
    if (pf) l.append(item(b, { label: "Real controllers get seats first", desc: "Gamepads take seats before wheels, pedals and other devices, which only get a seat once they're actually used.",
      control: check(pf.checked, v => { if (pf.checked !== v) pf.click(); }) }));
    l.append(item(b, { label: "🕹 Set up a controller's buttons", desc: "Fight sticks / arcade pads, guitars, drum kits, dance mats: press each button once and RetroDuck remembers the layout for that device (in this browser).",
      now: () => window.RH?.Instruments ? "" : "Not on this page", act: () => { if (window.RH?.Instruments) { close(); window.RH.Instruments.open(); } } }));
    l.append(item(b, { label: "🎯 Calibrate controllers", desc: "Measure each controller's lag and dead zones so several players on one computer feel the same.",
      act: () => { close(); ctx.calibrate?.(); } }));
    more.inner.append(l);
    const touch = acc("Touch pad");
    const tl = el("div", "bl-list");
    tl.append(
      item(b, { label: "Show the touch pad", desc: "On-screen buttons for phones and tablets.", now: () => hud("g-touch") ? "" : "Only when you join someone's game",
        act: () => hud("g-touch")?.click() }),
      item(b, { label: "Opacity", desc: "How see-through the touch buttons are.", control: slider(0.2, 1, 0.05, vpad.op, v => { vpad.op = v; applyVpad(); store.set("rd-vpad", vpad); }) }),
      item(b, { label: "Size", desc: "How big the touch buttons are.", control: slider(0.7, 1.5, 0.05, vpad.scale, v => { vpad.scale = v; applyVpad(); store.set("rd-vpad", vpad); }) }),
    );
    touch.inner.append(tl);
    b.body.append(pads, keys, more, touch);
  }
  function padText(i) {
    const list = Array.from(navigator.getGamepads?.() || []).filter(Boolean);
    const gp = list[i];
    if (!gp) return "—";
    const name = gp.id.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Gamepad";
    const seats = ctx.localSeats?.() || [];
    const seat = seats[i] != null ? `P${seats[i] + 1}` : "no seat";
    return `${name} · ${gp.mapping === "standard" ? "standard" : "custom"} · ${seat}`;
  }

  function buildAV(b) {
    const snd = section("Sound");
    const vol = $("s-volume");
    snd.list.append(item(b, { label: "🔊 Volume", desc: "Game volume on this computer (guests set their own).",
      control: slider(0, 1, 0.05, vol ? vol.value : 1, v => { if (vol) { vol.value = String(v); vol.dispatchEvent(new Event("input", { bubbles: true })); } }) }));
    const pic = section("Picture");
    pic.list.append(
      item(b, { label: "Shape", desc: "Auto lets the console keep its own shape. 4:3 and 16:9 lock the frame; Integer uses whole-number zoom for even, sharp pixels (smaller picture). Turned off while a bezel is shown.",
        control: select([["auto", "Auto"], ["4:3", "4:3"], ["16:9", "16:9"], ["int", "Integer"]], disp.aspect, v => { disp.aspect = v; store.set("rd-display", disp); fit(); }) }),
      item(b, { label: "Shader", desc: "Picture filters from the emulator: CRT looks or smoothing. Only for games running in this page.",
        control: (b.shaderSel = select([["disabled", "Off"]], "disabled", v => { disp.shader = v; store.set("rd-display", disp); window.EmuCore?.setShader(v); })) }),
      item(b, { label: "Scanlines", desc: "Light TV lines over the picture. Works for streamed games too, and costs almost nothing.",
        control: check(disp.scan, v => { disp.scan = v; store.set("rd-display", disp); applyScan(); }) }),
      item(b, { label: "🖼 Bezel", desc: "Show or hide the art frame around the game.", now: () => hud("g-bezel") ? "" : "No bezel for this game",
        act: () => hud("g-bezel")?.click() }),
    );
    b.body.append(snd, pic);
    b.refresh = () => {
      const sel = b.shaderSel, names = window.EmuCore?.shaders?.() || [];
      if (names.length && sel.options.length !== names.length + 1) {
        for (const n of names) { const o = el("option", "", n.replace(/\.glslp$/, "")); o.value = n; sel.append(o); }
        sel.value = names.includes(disp.shader) ? disp.shader : "disabled";
      }
      sel.disabled = !names.length;
    };
  }

  // ------------------------------------------------------------------ 🔄 updates, 🧭 paths, 📦 move (owner only)
  // Owner on this PC or the home network: Update & Restart. Owner on this PC: program paths and Move RetroDuck.
  // Folder paths stay hidden until "Show paths" (the Guide can be on stream).
  async function hubApi(url, body, tag) {
    const o = body ? { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": tag }, body: JSON.stringify(body) } : {};
    const r = await fetch(url, { ...o, credentials: "same-origin", cache: "no-store" });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok && !j.error) j.error = `The hub answered ${r.status}.`;
    return { status: r.status, ...j };
  }
  function buildAdmin(b) {
    const box = acc("RetroDuck: updates, paths, move");
    box.hidden = true;                                  // shown only to the owner (first answer from /api/update)
    const st = el("p", "bl-status");
    const upd = section("Updates");
    let up = null, armedUp = 0, armedMove = 0, busy = false;
    const say = t => { st.textContent = t; };
    const upText = () => {
      if (!up) return "Checking…";
      if (up.state === "error") return `Couldn't check: ${up.error}`;
      const name = up.latest?.name || "";
      return up.state === "newer" || up.state === "unknown" ? `${name} is out (this is ${up.version}).`
        : up.state === "manual" ? `${name} is out; it needs a fresh download from its page.` : `Up to date (${up.version}).`;
    };
    async function check(fresh) {
      up = await hubApi("/api/update" + (fresh ? "?fresh=1" : "")).catch(() => null);
      if (!up?.available) { box.hidden = true; return; }
      box.hidden = false;
      const l = up.last;
      say(upText() + (l ? `  Last ${l.action === "apply" ? "update" : l.action}: ${l.ok ? (l.rolledBack ? "undone" : `${l.release} installed`) : `not done (${l.error})`}, ${l.at.replace("T", " ")}.` : ""));
    }
    upd.list.append(
      item(b, { label: "🔎 Check for updates", desc: "Asks GitHub for the newest RetroDuck release.", now: upText, act: () => check(true) }),
      item(b, { label: "🔄 Update & Restart", desc: "Downloads the newest release (GitHub only, SHA-256 and Defender checked), backs up every file it replaces, installs it while the hub is stopped and starts it again. If the new version doesn't start, the old files go back by themselves. Everyone in a lobby is disconnected for a minute. Press twice.",
        now: () => !up ? "" : !up.canRestart ? "Use the RetroDuck window (this hub can't restart itself)" : armedUp > Date.now() ? "Press again to update now" : "",
        act: async row => {
          if (busy || !up?.canRestart) return;
          if (!(armedUp > Date.now())) { armedUp = Date.now() + 4000; row.__val && (row.__val.textContent = "Press again to update now"); return; }
          armedUp = 0; busy = true; say("Starting the update…");
          const r = await hubApi("/api/update/apply", {}, "update").catch(e => ({ error: e.message }));
          if (!r.ok) { busy = false; say(r.error || "The update didn't start."); return; }
          say("Updating. The hub restarts by itself; this page reloads when it's back.");
          addLog("update", "Update & Restart pressed");
          waitBack();
        } }),
    );
    // Program paths (this PC)
    const paths = section("Program paths");
    const list = el("div", "bl-list");
    const show = el("input"); show.type = "checkbox";
    let lastPaths = null;
    const showRow = el("label", "bl-item"); showRow.append(el("span", "lbl", "Show paths (not on stream)"), show);
    function drawPaths() {
      list.replaceChildren();
      const items = lastPaths?.items || [];
      if (!items.length) { list.append(el("p", "bl-hint", lastPaths?.error || "Nothing stored outside RetroDuck's folder.")); return; }
      for (const it of items) {
        const row = el("div", "bl-item" + (it.ok ? "" : " bad"));
        row.append(el("span", "lbl", `${it.ok ? "✓" : "✗"} ${it.label}${it.kind === "library" ? " (library folder)" : ""}` + (show.checked ? `: ${it.path}` : "")));
        list.append(row);
        if (!it.ok && it.kind !== "library") for (const sug of it.suggest || []) {
          const fix = item(b, { label: `Use ${show.checked ? sug : "the copy found " + (sug.slice(0, 2) !== it.path.slice(0, 2) ? "on " + sug.slice(0, 2) : "in the scanned folder")}`,
            desc: "Points RetroDuck at this copy of the program.", act: async () => {
              const r = await hubApi("/api/paths/relink", { kind: it.kind, id: it.id, exe: sug }, "paths").catch(e => ({ error: e.message }));
              say(r.ok ? `${it.label} fixed.` : r.error); loadPaths();
            } });
          list.append(fix);
        }
        if (!it.ok && it.kind === "library") list.append(el("p", "bl-hint", "Fix it in Library folders (owner menu)."));
      }
    }
    async function loadPaths(scan) {
      const r = scan ? await hubApi("/api/paths/scan", { dir: scan }, "paths").catch(e => ({ error: e.message }))
        : await hubApi("/api/paths").catch(e => ({ error: e.message }));
      if (r.available === false) { paths.hidden = move.hidden = true; return; }
      if (scan && r.ok) { const lib = (lastPaths?.items || []).filter(i => i.kind === "library"); r.items = [...r.items, ...lib]; }
      lastPaths = r; drawPaths();
      const miss = (r.items || []).filter(i => !i.ok).length;
      say(r.error ? r.error : miss ? `${miss} path${miss > 1 ? "s" : ""} missing.` : "Every program path and library folder is there.");
    }
    show.addEventListener("change", drawPaths);
    const scanIn = el("input"); scanIn.type = "text"; scanIn.placeholder = "Folder to look in, e.g. D:\\Emulators";
    scanIn.setAttribute("aria-label", "Folder to look in for missing programs");
    paths.list.append(
      item(b, { label: "🧭 Check program paths", desc: "Checks every emulator, PC game and library folder RetroDuck keeps outside its own folder. Missing ones get suggestions (the same path on another drive letter).", act: () => loadPaths() }),
      showRow,
      item(b, { label: "Look in this folder", control: scanIn, desc: "Searches 3 folders deep for programs that are missing (read only)." }),
      item(b, { label: "🔎 Search it", desc: "Looks in the folder above for the missing programs.", act: () => scanIn.value.trim() && loadPaths(scanIn.value.trim()) }),
    );
    paths.append(list);
    // Move RetroDuck (this PC)
    const move = section("Move RetroDuck");
    const to = el("input"); to.type = "text"; to.placeholder = "New folder, e.g. D:\\Games\\RetroDuck";
    to.setAttribute("aria-label", "New folder for RetroDuck");
    let plan = null;
    move.list.append(
      item(b, { label: "New folder", control: to, desc: "The whole RetroDuck folder goes here: your settings, emulators, saves and library lists come along." }),
      item(b, { label: "Check that place", desc: "Size, free space, and how it moves: one rename on the same drive; on another drive copy, check every file, test-start the copy, and only then delete the old folder.",
        now: () => plan ? (plan.ok ? `${Math.round(plan.bytes / 2 ** 30 * 10) / 10} GB · ${plan.how}` : plan.error) : "",
        act: async () => { const input = to.value.trim(); plan = await hubApi("/api/relocate", { to: input }, "paths").catch(e => ({ error: e.message })); plan.input = input; say(plan.ok ? `OK to move: ${plan.how}.` : plan.error); } }),
      item(b, { label: "📦 Move RetroDuck now", desc: "Stops the hub (everyone is disconnected), moves RetroDuck and starts it again from the new folder. If anything fails, it stays where it is. Press twice.",
        now: () => armedMove > Date.now() ? "Press again to move now" : plan?.ok ? "" : "Check the place first",
        act: async row => {
          if (busy || !plan?.ok || plan.input !== to.value.trim()) { say("Check the place first."); return; }
          if (!(armedMove > Date.now())) { armedMove = Date.now() + 4000; row.__val && (row.__val.textContent = "Press again to move now"); return; }
          armedMove = 0; busy = true; say("Moving…");
          const r = await hubApi("/api/relocate", { to: to.value.trim(), go: true }, "paths").catch(e => ({ error: e.message }));
          if (!r.ok) { busy = false; say(r.error || "The move didn't start."); return; }
          say("Moving. RetroDuck starts again from the new folder by itself (a copy to another drive can take a while).");
          addLog("move", "Move RetroDuck pressed");
        } }),
    );
    box.inner.append(st, upd, paths, move);
    box.addEventListener("toggle", () => { if (box.open && !lastPaths) loadPaths(); });
    b.body.append(box);
    check(false);
  }
  // After Update & Restart: wait for the hub to go away and come back, then reload (2 minutes at most).
  function waitBack() {
    const t0 = Date.now();
    let gone = false;
    const tick = async () => {
      let up = false;
      try { up = (await fetch("/api/instance", { cache: "no-store" })).ok; } catch {}
      if (!up) gone = true;
      if (gone && up) return location.reload();
      if (Date.now() - t0 < 180000) setTimeout(tick, 2500);
    };
    setTimeout(tick, 2500);
  }

  function buildSys(b) {
    const kv = el("dl", "bl-kv");
    const rows = {};
    for (const [k, t] of [["mode", "Mode"], ["core", "Core"], ["bios", "BIOS"], ["fps", "Speed"], ["net", "Network"]]) {
      kv.append(el("dt", "", t)); rows[k] = el("dd", "", "—"); kv.append(rows[k]);
    }
    const spark = el("div", "bl-spark");
    for (let i = 0; i < 30; i++) spark.append(el("i"));
    const s = section("Status");
    s.append(kv, spark);
    const tools = section("Tools");
    let armed = 0;
    tools.list.append(
      item(b, { label: "⟲ Reset the game", desc: "Restarts the game from power-on, like the console's reset button. Press twice to confirm. Host only.",
        now: () => ctx.isHost && ctx.mode === "emu" ? (armed > Date.now() ? "Press again to reset" : "") : "Host of a browser game only",
        act: row => {
          if (!(ctx.isHost && ctx.mode === "emu")) return;
          if (armed > Date.now()) { armed = 0; window.EmuCore?.reset(); addLog("action", "game reset"); close(); }
          else { armed = Date.now() + 3000; row.__val && (row.__val.textContent = "Press again to reset"); }
        } }),
      item(b, { label: "📶 Stream details", desc: "Stream quality and live connection numbers.", now: () => hud("g-stream") ? "" : "Not in this mode",
        act: () => { const x = hud("g-stream"); if (x) { close(); x.click(); } } }),
    );
    const dbg = acc("Debug log");
    const pre = el("pre", "bl-log");
    const copy = el("button", "small", "Copy log"); copy.type = "button";
    copy.addEventListener("click", () => navigator.clipboard?.writeText(log.join("\n")).then(() => window.RH?.UI?.toast?.("Log copied."), () => {}));
    dbg.inner.append(pre, copy);
    b.body.append(s, tools, dbg);
    buildAdmin(b);
    b.refresh = () => {
      const i = window.EmuCore?.info?.() || {};
      rows.mode.textContent = [ctx.mode === "emu" ? "Browser emulator" : ctx.mode === "native" ? "Desktop emulator" : "Watching the host's stream",
        ctx.isHost ? "host" : "guest", ctx.ghost ? "ghost run" : ""].filter(Boolean).join(" · ");
      rows.core.textContent = ctx.mode === "emu" ? [i.core || ctx.system, i.version && `EmulatorJS ${i.version}`, i.threads ? "threads" : ""].filter(Boolean).join(" · ") : ctx.system || "—";
      const g = ctx.game?.();
      rows.bios.textContent = !g?.bios ? "Not needed" : g.biosMissing ? `Missing: ${g.bios}.zip (put it in roms/bios)` : `${g.bios}.zip found`;
      rows.bios.className = g?.biosMissing ? "bad" : "";
      const last = fps[fps.length - 1];
      rows.fps.textContent = last ? `${last} fps · ${(1000 / Math.max(1, last)).toFixed(1)} ms a frame${document.hidden ? " (tab in background)" : ""}` : ctx.mode === "emu" ? "—" : "Not measured here";
      rows.net.textContent = $("g-net")?.textContent?.trim() || "—";
      const top = Math.max(60, ...fps);
      [...spark.children].forEach((bar, k) => {
        const v = fps[fps.length - 30 + k];
        bar.style.setProperty("--h", v ? `${Math.round(v / top * 100)}%` : "0%");
        bar.classList.toggle("low", !!v && v < 50);
      });
      if (dbg.open) pre.textContent = log.join("\n") || "Nothing yet.";
    };
    dbg.addEventListener("toggle", () => { if (dbg.open) pre.textContent = log.join("\n") || "Nothing yet."; });
  }

  // ------------------------------------------------------------------ shell
  function build() {
    if (built) return;
    built = true;
    root = el("div", "blades"); root.id = "blades"; root.hidden = true;
    root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Guide");
    const scrim = el("div", "bl-scrim");
    scrim.addEventListener("click", () => close());
    shell = el("div", "bl-shell");
    dockL = el("div", "bl-dock left"); dockR = el("div", "bl-dock right");
    stageEl = el("div", "bl-stage");
    shell.append(dockL, stageEl, dockR);
    root.append(scrim, shell);
    BLADES.forEach((d, i) => {
      const sec = el("section", "blade"); sec.dataset.i = i; sec.setAttribute("aria-label", d.label);
      const head = el("div", "bl-head");
      head.append(el("h2", "", d.label), el("span", "spacer"), el("span", "bl-hint", "LB / RB · Q / E: switch"));
      const body = el("div", "bl-body");
      const split = el("div", "bl-split");
      const main = el("div");
      const pv = el("aside", "bl-preview");
      const b = { def: d, sec, body: main, items: [], refresh: () => {}, sel: null,
        pvTitle: el("h3"), pvText: el("p"), pvNow: el("div", "now") };
      pv.append(b.pvTitle, b.pvText, b.pvNow);
      split.append(main, pv);
      body.append(split);
      const foot = el("div", "bl-foot");
      for (const [k, t] of [["Esc", "close"], ["↑↓", "move"], ["Enter", "choose"], ["Q E", "switch blade"]]) {
        const s = el("span"); s.append(el("kbd", "", k), document.createTextNode(" " + t)); foot.append(s);
      }
      sec.append(head, body, foot);
      stageEl.append(sec);
      blades.push(b);
      [buildPlay, buildInput, buildAV, buildSys][i](b);
      if (b.items[0]) preview(b, b.items[0]);
    });
    // Swipe between blades on touch screens.
    let sx = null, sy = 0;
    stageEl.addEventListener("pointerdown", e => { if (e.pointerType === "touch") { sx = e.clientX; sy = e.clientY; } });
    stageEl.addEventListener("pointerup", e => {
      if (sx == null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) go(cur + (dx < 0 ? 1 : -1));
    });
    $("game").append(root);
    // Scanline layer for the Display blade.
    const scan = el("div", "rd-scan"); scan.id = "rd-scan"; scan.hidden = true;
    $("stage").append(scan);
  }

  function renderTabs() {
    dockL.replaceChildren(); dockR.replaceChildren();
    BLADES.forEach((d, i) => {
      if (i === cur) return;
      const t = el("button", "bl-tab"); t.type = "button"; t.dataset.i = i;
      t.append(el("span", "n", String(i + 1)), document.createTextNode(d.label));
      t.title = `${d.label}: ${d.hint}`;
      t.addEventListener("click", () => go(i));
      (i < cur ? dockL : dockR).append(t);
    });
  }

  function go(i, focus = true) {
    if (!built) return;
    cur = (i + BLADES.length) % BLADES.length;
    blades.forEach((b, k) => {
      b.sec.classList.toggle("cur", k === cur);
      b.sec.classList.toggle("before", k < cur);
      b.sec.inert = k !== cur;
    });
    renderTabs();
    const b = blades[cur];
    refreshBlade(b);
    if (focus && isOpen) (b.sel || b.items[0])?.focus({ preventScroll: false });
  }

  // EmulatorJS's own ⛶ button puts only its player box in fullscreen, and the browser then draws nothing outside it:
  // the Guide (a child of #game) opened invisibly and swallowed the pads (community 2026-12-09). Follow the fullscreen
  // element while it's inside the game view, and come back to #game when it ends.
  function place() {
    const game = $("game");
    if (!root || !game) return;
    const fe = document.fullscreenElement || document.webkitFullscreenElement;
    const host = fe && fe !== game && game.contains(fe) ? fe : game;
    if (root.parentNode !== host) host.append(root);
    root.classList.toggle("in-fs", host !== game);
  }
  document.addEventListener("fullscreenchange", place);
  document.addEventListener("webkitfullscreenchange", place);

  function open(i = cur) {
    if (!ctx) return;
    build();
    if (isOpen) { go(i); return; }
    isOpen = true;
    clearTimeout(hideT); hideT = 0;                   // a quick close -> open must not hide it a moment later
    place();
    root.hidden = false;
    $("game").classList.add("blades-open");
    window.dispatchEvent(new CustomEvent("rd-blades", { detail: { open: true } }));
    go(i, false);
    // Commit the closed position before sliding in. Without this the first frame sometimes already had .on (no
    // slide, or a half-drawn shell on slower browsers / TV boxes).
    void root.offsetWidth;
    root.classList.add("on");
    requestAnimationFrame(() => (blades[cur].sel || blades[cur].items[0])?.focus());
    clearInterval(refreshT);
    refreshT = setInterval(() => { if (isOpen && !document.hidden) refreshBlade(blades[cur]); }, 500);  // only the open blade, 2x a second
    startPadNav();
    addLog("guide", "opened");
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    clearInterval(refreshT); refreshT = 0;
    cancelAnimationFrame(padRaf); padRaf = 0;
    root.classList.remove("on");
    $("game").classList.remove("blades-open");
    clearTimeout(hideT);
    hideT = setTimeout(() => { hideT = 0; if (!isOpen) root.hidden = true; }, 280);
    window.dispatchEvent(new CustomEvent("rd-blades", { detail: { open: false } }));
    try { document.activeElement?.blur?.(); } catch {}
  }

  // ------------------------------------------------------------------ keyboard (capture: runs before the game's keys)
  const typing = t => t && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/^(range|checkbox)$/.test(t.type)) || t.isContentEditable);
  const adjusts = t => t && ((t.tagName === "INPUT" && t.type === "range") || t.tagName === "SELECT");
  // ` / ~ by physical key, by character, or by legacy keyCode (some remote/IME setups send no code).
  const guideKey = e => e.code === "Backquote" || e.key === "`" || e.key === "~" || e.keyCode === 192;
  function onKey(e) {
    if (!ctx || $("game")?.hidden) return;
    if (!isOpen) {
      if (guideKey(e) && !typing(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault(); e.stopImmediatePropagation();         // EmulatorJS uses this key for its own hotkeys
        if (e.type === "keydown" && !e.repeat) open();
      }
      return;
    }
    if (typing(e.target)) return;
    // Every key stays in the Guide while it's open (the game never sees it).
    e.stopImmediatePropagation();
    if (e.type !== "keydown") return;
    const k = e.code;
    if (k === "Escape" || guideKey(e) || (k === "Backspace" && !typing(e.target))) { e.preventDefault(); close(); }
    else if (k === "KeyQ" || k === "PageUp" || (k === "ArrowLeft" && !adjusts(e.target))) { e.preventDefault(); go(cur - 1); }
    else if (k === "KeyE" || k === "PageDown" || (k === "ArrowRight" && !adjusts(e.target))) { e.preventDefault(); go(cur + 1); }
    else if (k === "ArrowDown" || k === "ArrowUp") { if (e.target?.tagName === "SELECT") return; e.preventDefault(); move(k === "ArrowDown" ? 1 : -1); }
    else if (/^Digit[1-4]$/.test(k)) { e.preventDefault(); go(Number(k.slice(5)) - 1); }
  }
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);

  function focusables() {
    const b = blades[cur];
    return [...b.sec.querySelectorAll("button, summary, select, input, [tabindex]")].filter(x => x.offsetParent !== null && !x.disabled);
  }
  function move(d) {
    const list = focusables();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    const next = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + d))];
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }
  function nudge(t, d) {
    if (t?.tagName === "INPUT" && t.type === "range") { d > 0 ? t.stepUp() : t.stepDown(); t.dispatchEvent(new Event("input", { bubbles: true })); return true; }
    if (t?.tagName === "SELECT") { const i = Math.max(0, Math.min(t.options.length - 1, t.selectedIndex + d)); if (i !== t.selectedIndex) { t.selectedIndex = i; t.dispatchEvent(new Event("change", { bubbles: true })); } return true; }
    return false;
  }

  // ------------------------------------------------------------------ gamepads
  // Closed: a light 8 Hz check for Guide (button 16) or Select+Start held 0.5 s. Open: every frame, with edges
  // and a 150 ms repeat lock (first repeat after 350 ms).
  const held = new Map();
  let comboSince = 0;
  const pressed = (gp, i) => { const b = gp.buttons[i]; return !!b && (typeof b === "object" ? b.pressed || b.value > 0.5 : b > 0.5); };
  function pollClosed() {
    if (isOpen || !ctx || $("game")?.hidden || document.hidden) { comboSince = 0; return; }
    // Inside an app that has its own Guide on this chord (Swan sets this), only that app opens it: one menu, not two.
    if (window.RD_HOST_GUIDE) { comboSince = 0; return; }
    for (const gp of navigator.getGamepads?.() || []) {
      if (!gp || gp.mapping !== "standard") continue;
      if (pressed(gp, 16)) { if (!held.get("guide")) { held.set("guide", 1); open(); } return; }
      if (pressed(gp, 8) && pressed(gp, 9)) { if (!comboSince) comboSince = performance.now(); else if (performance.now() - comboSince > 500) { comboSince = 0; held.set("start", performance.now()); open(); } return; }
    }
    held.delete("guide"); comboSince = 0;
  }
  padT = setInterval(pollClosed, 125);
  function startPadNav() {
    cancelAnimationFrame(padRaf);
    const now0 = performance.now();
    // Buttons already down when the Guide opened don't count until they're let go.
    for (const gp of navigator.getGamepads?.() || []) if (gp) gp.buttons.forEach((_, i) => { if (pressed(gp, i)) held.set(`${gp.index}:${i}`, now0 + 1e9); });
    const tick = () => {
      if (!isOpen) return;
      padRaf = requestAnimationFrame(tick);
      const now = performance.now();
      for (const gp of navigator.getGamepads?.() || []) {
        if (!gp || gp.mapping !== "standard") continue;
        const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
        const dir = { up: pressed(gp, 12) || ay < -0.6, down: pressed(gp, 13) || ay > 0.6, left: pressed(gp, 14) || ax < -0.6, right: pressed(gp, 15) || ax > 0.6 };
        const fire = (key, on, fn, repeat) => {
          const id = `${gp.index}:${key}`, t = held.get(id);
          if (!on) { held.delete(id); return; }
          if (t === undefined) { held.set(id, now + 350); fn(); }
          else if (repeat && now >= t) { held.set(id, now + 150); fn(); }
        };
        fire(4, pressed(gp, 4), () => go(cur - 1), false);
        fire(5, pressed(gp, 5), () => go(cur + 1), false);
        fire("up", dir.up, () => move(-1), true);
        fire("down", dir.down, () => move(1), true);
        fire("left", dir.left, () => { if (!nudge(document.activeElement, -1)) go(cur - 1); }, true);
        fire("right", dir.right, () => { if (!nudge(document.activeElement, 1)) go(cur + 1); }, true);
        fire(0, pressed(gp, 0), () => { const a = document.activeElement; if (a?.tagName === "INPUT" && a.type === "checkbox") a.click(); else if (a?.tagName !== "SELECT") a?.click?.(); }, false);
        fire(1, pressed(gp, 1), () => close(), false);
        fire(9, pressed(gp, 9), () => close(), false);
        fire(16, pressed(gp, 16), () => close(), false);
      }
    };
    padRaf = requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------------ display (game layer)
  let fitRaf = 0, ro = null, sizeT = 0;
  function fit() {
    cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(() => {
      const stage = $("stage"), player = $("ejs-player");
      if (!stage || !player) return;
      const off = !ctx || ctx.mode !== "emu" || disp.aspect === "auto" || stage.classList.contains("has-bezel");
      if (off) { stage.classList.remove("rd-fit"); player.style.width = player.style.height = ""; return; }
      const W = stage.clientWidth, H = stage.clientHeight;
      if (!W || !H) return;
      let w, h;
      if (disp.aspect === "int") {
        const v = window.EmuCore?.videoSize?.();
        if (!v) { stage.classList.remove("rd-fit"); player.style.width = player.style.height = ""; return; }
        const dpr = window.devicePixelRatio || 1;
        const k = Math.max(1, Math.floor(Math.min(W * dpr / v.w, H * dpr / v.h)));
        w = v.w * k / dpr; h = v.h * k / dpr;
        if (w > W || h > H) { const s = Math.min(W / w, H / h); w *= s; h *= s; }       // smaller than 1x: just fit
      } else {
        const r = disp.aspect === "16:9" ? 16 / 9 : 4 / 3;
        w = Math.min(W, H * r); h = w / r;
      }
      stage.classList.add("rd-fit");
      player.style.width = Math.floor(w) + "px"; player.style.height = Math.floor(h) + "px";
    });
  }
  function applyScan() { const s = $("rd-scan"); if (s) s.hidden = !disp.scan; }
  function applyVpad() { const st = $("stage"); if (!st) return; st.style.setProperty("--rd-vpad-op", String(vpad.op)); st.style.setProperty("--rd-vpad-scale", String(vpad.scale)); }

  // ------------------------------------------------------------------ page hooks
  // app.js calls attach() when the game view opens. ctx: {mode: "emu"|"native"|"guest", system, title, isHost, ghost,
  // bus?, game?(), localSeats?(), keyHelp?(), calibrate?()}.
  function attach(c) {
    ctx = c;
    build();
    while (offs.length) offs.pop()();
    if (c.bus) {
      offs.push(c.bus.on("progress", d => {
        prog.stage = d.stage; prog.pct = d.stage === "rom" ? d.pct * 0.4 : d.stage === "core" ? 40 + d.pct * 0.45 : 85 + d.pct * 0.15;
        if (d.pct === 100 || d.stage === "extract") addLog("progress", `${d.stage} ${Math.round(d.pct)}%${d.total ? ` of ${fmtSize(d.total)}` : ""}`);
      }));
      offs.push(c.bus.on("ready", () => {
        prog.pct = 100; prog.ready = true; addLog("ready", "game running");
        if (disp.shader && disp.shader !== "disabled") window.EmuCore?.setShader(disp.shader);
        fit();
        clearInterval(sizeT); sizeT = setInterval(() => { if (disp.aspect === "int") fit(); }, 2000);   // the core can change its size mid-game
      }));
      offs.push(c.bus.on("error", e => { if (e.code !== "aborted") { prog.err = e.message; addLog("error", `${e.code}: ${e.message}`); } }));
      offs.push(c.bus.on("frameMetrics", m => { fps.push(m.fps); if (fps.length > 120) fps.shift(); }));
      offs.push(c.bus.on("state", s => addLog("state", s.paused ? "paused" : "playing")));
    }
    if (!ro && window.ResizeObserver) { ro = new ResizeObserver(() => fit()); ro.observe($("stage")); }
    applyScan(); applyVpad(); fit();
    const btn = $("g-blades"); if (btn) { btn.hidden = false; btn.onclick = () => (isOpen ? close() : open()); }
  }
  // Held local controller values while the Guide is open: nothing pressed.
  const gate = v => (isOpen ? v.map(() => 0) : v);

  window.addEventListener("error", e => addLog("page", String(e.message || e.error || "error").slice(0, 200)));
  globalThis.RDBlades = { attach, open, close, toggle: () => (isOpen ? close() : open()), isOpen: () => isOpen, gate, fit, go: i => go(i) };
})();
