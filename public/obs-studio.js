// 🎬 RetroDuck Overlay Studio = the hub's OBS overlay page (2026-12-06; ☰ › 📺 OBS overlay opens it). One window that
// holds the whole stream, so OBS captures a single window. Layers on the stage: 0 game picture (the RetroDuck game via
// the overlay, or an emulator window picked with getDisplayMedia) · 1 the real RetroDuck overlay (one of 5 ready scenes,
// or 🎨 Custom = free boxes) in a same-origin frame · 2 up to 2 cameras · 3 up to 3 widget frames + a mock alert · 4 edit boxes.
// The layout is the saved overlay layout (POST /api/overlay/custom, owner on this PC) + its `studio` part (scene, look,
// cameras); 💾 saved customs are named copies (/api/overlay/saved). Also here (moved from the old OBS dialog): Streamer
// Mode QR + chat bot, the speedrun timer, chat on stream, the OBS control dock, the pop-out window and the hub-page PiP.
// Camera choices stay in this browser (localStorage). transparent=1: OBS Browser Source version (no game, see-through,
// camera frames only, always play mode).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  // 📡 /overlay/live = the read-only output for a second PC's OBS (its own key in ?t=): always see-through, play mode.
  const LIVE = location.pathname === "/overlay/live";
  const TRANSPARENT = LIVE || q.get("transparent") === "1" || q.get("transparent") === "true";
  const GRID = 10;
  let W = 1920, H = 1080;
  const toast = (t, o) => (window.RH?.UI?.toast ? window.RH.UI.toast(t, o) : console.log(t));
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const api = (url, opts = {}) => fetch(url, { cache: "no-store", ...opts }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`); return j; });
  const post = (url, body) => api(url, { method: "POST", headers: { "X-Retro-Hub": "overlay", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const snap = v => Math.round(v / GRID) * GRID;
  const msg = (text, bad) => { $("msg").hidden = !text; $("msg").textContent = text || ""; $("msg").className = "msg" + (bad ? " error" : ""); };
  const webOk = v => {      // the hub's rule (ovWebUrl): https, no user:password, a public dotted host name
    let x; try { x = new URL(v); } catch { return false; }
    const h = x.hostname.toLowerCase().replace(/\.+$/, "");
    return x.protocol === "https:" && !x.username && !x.password && h.includes(".") && !/^[\d.]+$/.test(h) && !h.includes(":") && !h.startsWith("[")
      && !/(^|\.)(localhost|local|lan|home|internal|intranet|corp|home\.arpa|localdomain)$/.test(h);
  };
  const originOf = u => { try { return new URL(u).origin; } catch { return ""; } };
  const webOrigins = c => [...new Set((c.webs || []).filter(w => w.on && w.url).map(w => originOf(w.url)))];

  // 🎬 5 ready scenes (the old OBS dialog's presets: they set the overlay's layout + options) and 🎨 Custom (free boxes)
  const SCENES = [
    ["night", "🎮 Game night", "Friends in seats, who's up next, joins and achievements.", { layout: "corner", queue: true, toasts: true, clock: true, chatbox: true, inputs: false }],
    ["shuffle", "🔀 Shuffle / chairs", "A seat bar along the bottom; the rotation countdown and shuffle progress are big.", { layout: "bar", queue: true, toasts: true, clock: true, chatbox: false, inputs: false }],
    ["speedrun", "⏱ Speedrun", "The game with the timer, splits and the controller display; nothing else in the way.", { layout: "game", queue: false, toasts: false, clock: true, chatbox: false, inputs: true }],
    ["chaos", "🎲 Chat chaos", "A frame with room for your camera and chat; chat spends points on effects.", { layout: "frame", queue: false, toasts: true, clock: true, chatbox: true, chat: true, inputs: false }],
    ["projector", "📽 Projector", "Game, four seat cards and Up next scrolling along the bottom (great for Discord or a second screen).", { layout: "projector", queue: true, toasts: true, clock: true, chatbox: false, inputs: false }],
    ["custom", "🎨 Custom", "Your own layout: drag the seat bar, QR, controllers, game and PNG layers anywhere.", null],
  ];
  const LAYOUTS = [["corner", "Corner"], ["bar", "Bottom bar"], ["frame", "Full frame"], ["game", "Game only"], ["vertical", "Vertical (1080 × 1920)"], ["projector", "Projector"]];
  const BEZEL_LAYOUTS = ["corner", "bar", "game"];
  const THEMES = {            // a theme sets the colors (still editable) and a class for the stage-drawn parts
    classic: { accent: "#ffd60a", text: "#f3f4f6", surface: "#0f1219", line: "#ffffff", bgAlpha: 80, border: "neon" },
    "arcade-crt": { accent: "#39ff14", text: "#eaffe0", surface: "#06110a", line: "#39ff14", bgAlpha: 85, border: "crt" },
    glass: { accent: "#9ad7ff", text: "#ffffff", surface: "#1a2030", line: "#ffffff", bgAlpha: 45, border: "solid" },
    cyber: { accent: "#ff3df2", text: "#e9fbff", surface: "#0b0420", line: "#3df2ff", bgAlpha: 78, border: "gradient" },
    broadcast: { accent: "#2f80ed", text: "#ffffff", surface: "#101418", line: "#ffffff", bgAlpha: 90, border: "solid" },
  };
  const FONTS = { theme: "", bahnschrift: '"Bahnschrift SemiCondensed", "Bahnschrift", Arial, sans-serif', pixel: '"Press Start 2P", "Pixel Operator", ui-monospace, monospace',
    rajdhani: '"Rajdhani", "Bahnschrift SemiCondensed", Arial, sans-serif', mono: '"JetBrains Mono", Consolas, ui-monospace, monospace', inter: '"Inter", "Segoe UI", Arial, sans-serif' };
  const HUD_NAMES = { qr: "🔳 Join QR", seats: "🪑 Seat bar", inputs: "🎮 Controllers" };
  const KINDS = { widget: "Widget", alerts: "Alert box", events: "Event list / recent subs", chat: "Chat box" };
  const RATIO = { "16:9": 9 / 16, "4:3": 3 / 4, "1:1": 1, circle: 1 };

  let key = (q.get(LIVE ? "t" : "key") || "").replace(/[^0-9a-f]/gi, "").slice(0, 64);
  let link = {}, owner = false, cfg = null, dirty = false, mode = "play", mock = "", sel = null, scale = 1, saved = [];
  let loadOrigins = null;                 // web origins this page's CSP allows (the ones saved when it loaded)
  let gameStream = null;
  const camStreams = {};                  // slot -> MediaStream
  const camDev = (() => { try { return JSON.parse(localStorage.getItem("rd-studio-cams") || "{}") || {}; } catch { return {}; } })();
  const saveDev = () => { try { localStorage.setItem("rd-studio-cams", JSON.stringify(camDev)); } catch {} };
  // pop-out window look + the hub-page PiP: kept in this browser (rh-obs, shared with the hub pages' obs-setup.js)
  const pop = { popSize: "1280x720", popBg: "transparent", popFlipX: false, popFlipY: false, popAudio: false };
  const obsLs = () => { try { return JSON.parse(localStorage.getItem("rh-obs") || "{}") || {}; } catch { return {}; } };
  Object.assign(pop, Object.fromEntries(Object.entries(obsLs()).filter(([k]) => k in pop)));
  const obsLsSet = o => { try { localStorage.setItem("rh-obs", JSON.stringify({ ...obsLs(), ...o })); } catch {} };

  if (TRANSPARENT) { document.body.classList.add("transparent"); document.documentElement.classList.add("transparent"); }
  const hudOf = () => cfg.studio.hud;
  const isCustom = () => hudOf().scene === "custom";
  const vertical = () => !isCustom() && hudOf().layout === "vertical";

  // ---- stage scaling: W x H fitted (letterboxed) next to the bar and panel while editing, the whole window in play
  function fit() {
    if (cfg) { [W, H] = vertical() ? [1080, 1920] : [1920, 1080]; }
    const st = $("stage").style; st.width = W + "px"; st.height = H + "px";
    const top = $("bar").hidden ? 0 : $("bar").offsetHeight, right = $("panel").hidden ? 0 : $("panel").offsetWidth;
    const aw = innerWidth - right, ah = innerHeight - top;
    scale = Math.min(aw / W, ah / H);
    st.transform = `translate(${(aw - W * scale) / 2}px, ${top + (ah - H * scale) / 2}px) scale(${scale})`;
    if (cfg) boxes();
  }
  addEventListener("resize", fit); fit();

  // ---- look: CSS custom properties on :root (stage parts) and, live, inside the overlay frame (HUD)
  const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
  const fontOf = s => s.font === "custom" && /^[A-Za-z0-9 ,'-]{1,80}$/.test(s.fontCustom || "") ? s.fontCustom + ", sans-serif" : FONTS[s.font] || "";
  function applyLook() {
    const s = cfg.studio, rs = document.documentElement.style;
    rs.setProperty("--rd-accent", s.accent); rs.setProperty("--rd-text", s.text);
    rs.setProperty("--rd-surface", rgba(s.surface, s.bgAlpha / 100)); rs.setProperty("--rd-line", rgba(s.line, .16));
    const f = fontOf(s); if (f) rs.setProperty("--rd-font", f); else rs.removeProperty("--rd-font");
    $("stage").className = "st-stage th-" + s.theme;
    pokeHud();
  }
  // Unsaved look changes go straight into the (same-origin) overlay frame; after Save it gets them from the hub itself.
  function pokeHud() {
    try {
      const d = $("hud").contentDocument, s = cfg.studio; if (!d?.body) return;
      const rs = d.documentElement.style;
      if (!s.useLook) { if (dirty) for (const k of ["--accent", "--ink", "--panel", "--line", "--st-font"]) rs.removeProperty(k); d.body.classList.remove("studio-look", "studio-font"); return; }
      rs.setProperty("--accent", s.accent); rs.setProperty("--ink", s.text); rs.setProperty("--panel", rgba(s.surface, s.bgAlpha / 100)); rs.setProperty("--line", rgba(s.line, .16));
      const f = fontOf(s); if (f) rs.setProperty("--st-font", f); else rs.removeProperty("--st-font");
      d.body.classList.add("studio-look"); d.body.classList.toggle("studio-font", !!f);
    } catch {}
  }
  $("hud").addEventListener("load", () => setTimeout(pokeHud, 300));

  // ---- layer 1: the real overlay with this scene's options. Live, or a demo lobby for the test buttons.
  // part "pop": the pop-out window's version (the overlay alone, its own window look).
  function hudParams(part = "") {
    const h = hudOf(), p = new URLSearchParams();
    p.set("key", key);
    if (part !== "pop") { p.set("webs", "0"); p.set("studio", "1"); }
    // 📡 LIVE (second PC): the game video comes over its own broadcast peer for both sources (the hosted lobby, or the
    // window picked in the Studio on the gaming PC). Here, the window is the Studio's own layer 0 (no frame video).
    const video = part === "pop" ? cfg.studio.game === "hub" : LIVE ? cfg.studio.game !== "none" : cfg.studio.game === "hub" && !TRANSPARENT;
    if (isCustom()) p.set("preset", "custom");
    else {
      if (h.layout !== "corner") p.set("layout", h.layout);
      if ((h.layout === "corner" || h.layout === "game") && h.pos !== "tl") p.set("pos", h.pos);
      if (h.layout === "frame") { if (h.aspect === "16:9") p.set("aspect", "16:9"); if (!h.cam) p.set("cam", "0"); if (!h.chat) p.set("chat", "0"); }
      if (h.qr) {
        p.set("preset", "qr");
        if (h.qrMode === "persist") p.set("qrmode", "persist");
        if (h.qrCorner !== "bl") p.set("qrc", h.qrCorner);
        if (h.qrSize !== 220) p.set("qrs", String(h.qrSize));
        if (h.qrCorner === "custom") { p.set("qrx", String(h.qrX)); p.set("qry", String(h.qrY)); }
      }
      if (h.inputs) p.set("inputs", "1");
    }
    if (!video) p.set("video", "0");
    else {
      if (!h.audio) p.set("audio", "0"); if (h.look) p.set("look", h.look); if (h.bezel && !isCustom() && BEZEL_LAYOUTS.includes(h.layout)) p.set("bezel", "1");
      if (h.crt) p.set("crt", "1");
    }
    // 🎬 scene director (not in the pop-out: that's a plain capture window)
    if (h.director && part !== "pop") { p.set("dir", "1"); p.set("grace", String(h.grace)); p.set("gameqr", h.gameQr); }
    if (!h.theme) p.set("theme", "0");
    if (!h.chatbox) p.set("chatbox", "0");
    if (!h.clock) p.set("clock", "0");
    if (!h.queue) p.set("queue", "0");
    if (!h.toasts) p.set("toasts", "0");
    if (h.code) p.set("code", "1");
    if (h.mute) p.set("mute", "1");
    if (h.pads) p.set("pads", "1");
    if (h.gpv) p.set("gpv", "1");
    if (part === "pop") {
      p.delete("audio"); p.set("popout", "1");
      if (pop.popBg !== "transparent") p.set("bg", pop.popBg);
      if (pop.popFlipX) p.set("flipX", "1");
      if (pop.popFlipY) p.set("flipY", "1");
      if (pop.popAudio && video) p.set("audio", "1");
      const [w, hh] = pop.popSize.split("x"); p.set("w", w); p.set("h", hh);
    }
    if (part === "demo") { p.set("demo", "1"); p.set("mock", mock); p.set("demotoast", "0"); p.set("layoutjson", JSON.stringify(cfg)); }
    return p;
  }
  let hudSrc = "";
  function hud() {
    const src = "/overlay?" + hudParams(mock ? "demo" : "");
    if (src !== hudSrc) { hudSrc = src; $("hud").src = src; }
  }

  // ---- layer 0: an emulator window (getDisplayMedia). The browser asks the user which window; nothing is saved.
  const place = (node, b) => Object.assign(node.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
  function game() {
    const g = cfg.studio.game, b = isCustom() ? cfg.widgets.game : { x: 0, y: 0, w: W, h: H }, v = $("game"), empty = $("game-empty");
    const win = g === "window" && !TRANSPARENT;
    v.hidden = !(win && gameStream); empty.hidden = !(win && !gameStream && owner);
    place(v, b); place(empty, b);
    $("b-stop").hidden = !gameStream;
  }
  async function pickWindow() {
    if (!navigator.mediaDevices?.getDisplayMedia) return msg("This browser can't capture a window. Use Chrome, Edge or Firefox.", true);
    try {
      // 📡 audio: on, so a second PC gets the game's sound too. Windows browsers can only share sound with a whole
      // screen or a tab (tick "Also share system audio"); a single window comes without it.
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "window", frameRate: { ideal: 60 } },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
        systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include", monitorTypeSurfaces: "include" });
      stopWindow(); gameStream = s; $("game").srcObject = s;
      s.getVideoTracks()[0]?.addEventListener("ended", () => { if (gameStream === s) { gameStream = null; $("game").srcObject = null; game(); } });
      if (cfg.studio.game !== "window") { cfg.studio.game = "window"; changed(); }
      msg(""); game();
    } catch (e) { if (e?.name !== "NotAllowedError") msg("Couldn't capture that window: " + (e?.message || e), true); }
  }
  function stopWindow() { if (gameStream) { gameStream.getTracks().forEach(t => t.stop()); gameStream = null; $("game").srcObject = null; } if (cfg) game(); }

  // ---- layer 2: cameras (getUserMedia). Device ids are remembered in this browser only.
  async function startCam(slot) {
    if (TRANSPARENT || !navigator.mediaDevices?.getUserMedia) return;
    stopCam(slot);
    const id = camDev[slot];
    try {
      camStreams[slot] = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      if (!id) { camDev[slot] = camStreams[slot].getVideoTracks()[0]?.getSettings().deviceId || ""; saveDev(); }
    } catch (e) {
      if (e?.name === "OverconstrainedError" && id) { delete camDev[slot]; saveDev(); return startCam(slot); }   // that camera is gone
      msg(`Camera ${slot}: ` + (e?.name === "NotAllowedError" ? "the browser wasn't allowed to use it." : e?.message || e), true);
    }
    cams(); if (owner) lists();
  }
  function stopCam(slot) { camStreams[slot]?.getTracks().forEach(t => t.stop()); delete camStreams[slot]; }
  function cams() {
    const wrap = $("l2");
    for (const c of cfg.studio.cams) {
      let n = wrap.querySelector(`.cam[data-slot="${c.slot}"]`);
      if (!c.on) { n?.remove(); continue; }
      if (!n) { n = el("div", "cam"); n.dataset.slot = c.slot; const v = el("video"); v.muted = true; v.playsInline = true; v.autoplay = true; n.append(v, el("div", "cam-empty", `📷 Camera ${c.slot}`)); wrap.append(n); }
      n.className = `cam b-${c.border} shape-${c.shape === "circle" ? "circle" : "box"}${c.mirror ? " mirror" : ""}`;
      place(n, c);
      n.style.setProperty("--cam-bw", c.bw + "px"); n.style.setProperty("--cam-radius", c.radius + "px"); n.style.setProperty("--cam-glow", c.glow + "px");
      const v = n.querySelector("video"), s = camStreams[c.slot] || null;
      if (v.srcObject !== s) v.srcObject = s;
      v.hidden = !s; n.querySelector(".cam-empty").hidden = !!s || TRANSPARENT;
    }
  }

  // ---- layer 3: widget frames. Kept alive (an alert that's playing isn't reloaded); a new site needs Save + reload (CSP).
  function webs() {
    const wrap = $("l3");
    const want = new Map((cfg.webs || []).filter(w => w.on && w.url && loadOrigins?.includes(originOf(w.url))).map(w => [String(w.slot), w]));
    for (const f of [...wrap.querySelectorAll("iframe")]) { const w = want.get(f.dataset.slot); if (!w || f.dataset.url !== w.url) f.remove(); }
    for (const [slot, w] of want) {
      let f = wrap.querySelector(`iframe[data-slot="${slot}"]`);
      if (!f) {
        f = el("iframe"); f.dataset.slot = slot; f.dataset.url = w.url; f.title = w.label || KINDS[w.kind] || `Widget ${slot}`; f.tabIndex = -1;
        f.setAttribute("sandbox", "allow-scripts allow-same-origin");   // its own scripts only: no popups, top navigation or forms
        f.setAttribute("credentialless", "");                            // no cookies: a widget link carries its own token
        f.referrerPolicy = "no-referrer"; f.allow = "autoplay"; f.src = w.url; wrap.prepend(f);
      }
      place(f, w); f.style.opacity = String(w.opacity / 100); f.style.zIndex = String(w.z);
    }
  }
  function mockAlert() {
    const a = $("alert"), w = (cfg.webs || []).find(x => x.on && x.url && x.kind === "alerts");
    if (w) place(a, w); else Object.assign(a.style, { left: (W - 600) / 2 + "px", top: "80px", width: "600px", height: "" });
    a.hidden = true; void a.offsetWidth; a.hidden = false;        // restart the animation
    clearTimeout(mockAlert.t); mockAlert.t = setTimeout(() => { a.hidden = true; }, 4100);
  }

  // ---- layer 4: edit boxes (owner, edit mode). HUD boxes only in 🎨 Custom (the ready scenes place them).
  function items() {
    const out = [];
    if (isCustom() && cfg.studio.game !== "none") out.push({ key: "game", label: "🎬 Game picture", b: cfg.widgets.game, cls: "game" });
    if (isCustom()) for (const [k, label] of Object.entries(HUD_NAMES)) if (cfg.widgets[k].on) out.push({ key: k, label, b: cfg.widgets[k] });
    if (!isCustom() && hudOf().qr) out.push({ key: "qr", label: "🔳 Join QR", b: qrBox(), cls: "qr", qr: true });
    for (const c of cfg.studio.cams) if (c.on) out.push({ key: "cam" + c.slot, label: `📷 Camera ${c.slot}`, b: c, cls: "cam", cam: c });
    for (const w of cfg.webs || []) if (w.on && w.url) out.push({ key: "web" + w.slot, cls: "web", b: w,
      label: `🌐 ${w.label || KINDS[w.kind]}` + (loadOrigins?.includes(originOf(w.url)) ? "" : " (Save to load it)") });
    return out;
  }
  function boxes() {
    const wrap = $("edit"); wrap.replaceChildren();
    if (mode !== "edit") return;
    for (const it of items()) {
      const d = el("div", `st-box ${it.cls || ""}${sel === it.key ? " sel" : ""}`, it.label); place(d, it.b);
      const grip = el("span", "st-grip"); d.append(grip);
      d.addEventListener("pointerdown", e => drag(e, it, e.target === grip));
      wrap.append(d);
    }
  }
  function drag(e, it, resize) {
    e.preventDefault(); sel = it.key;
    const sx = e.clientX, sy = e.clientY, b0 = { ...it.b }, node = e.currentTarget;
    const move = ev => {
      const dx = (ev.clientX - sx) / scale, dy = (ev.clientY - sy) / scale;
      if (it.qr) {                 // 🔳 the join QR: square, 110-420 px, magnetic to the corners, edges and centre lines
        if (resize) { const s = Math.max(QR_MIN, Math.min(QR_MAX, snap(b0.w - QR_PAD + dx))); it.b.w = s + QR_PAD; it.b.h = s + QR_PAD + QR_TEXT; }
        else { it.b.x = Math.max(0, Math.min(W - it.b.w, b0.x + dx)); it.b.y = Math.max(0, Math.min(H - it.b.h, b0.y + dy)); guides(qrMagnet(it.b)); }
        place(node, it.b); return;
      }
      if (resize) {
        it.b.w = Math.max(40, snap(b0.w + dx));
        it.b.h = it.cam ? Math.round(it.b.w * RATIO[it.cam.shape]) : Math.max(40, snap(b0.h + dy));
      } else { it.b.x = Math.max(-200, Math.min(W - 40, snap(b0.x + dx))); it.b.y = Math.max(-200, Math.min(H - 40, snap(b0.y + dy))); }
      place(node, it.b); live();
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); guides([]);
      if (JSON.stringify(b0) === JSON.stringify(it.b)) return boxes();
      if (it.qr) qrStore(it.b, resize);
      changed();
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  }
  // 🔳 the join QR's edit box in the ready scenes. The overlay draws it at 1080p: the code (qrSize) + the card's padding
  // + the "Scan to join" line; a corner keeps a 20 px margin (the overlay's own; it lifts it above a seat bar itself).
  const QR_MIN = 110, QR_MAX = 420, QR_PAD = 20, QR_TEXT = 34, QR_M = 20, MAG = 24;
  function qrBox() {
    const h = hudOf(), w = h.qrSize + QR_PAD, hh = w + QR_TEXT, c = h.qrCorner;
    if (c === "custom") return { x: Math.min(h.qrX, W - w), y: Math.min(h.qrY, H - hh), w, h: hh };
    return { x: c[1] === "l" ? QR_M : W - w - QR_M, y: c[0] === "t" ? QR_M : H - hh - QR_M, w, h: hh };
  }
  // magnetic snapping: within 24 px of a corner margin, an edge margin or the centre line it jumps there (and a guide shows)
  function qrMagnet(b) {
    const g = [];
    const xs = [[QR_M, "v", QR_M], [(W - b.w) / 2, "v", W / 2], [W - b.w - QR_M, "v", W - QR_M]];
    const ys = [[QR_M, "h", QR_M], [(H - b.h) / 2, "h", H / 2], [H - b.h - QR_M, "h", H - QR_M]];
    for (const [v, dir, at] of xs) if (Math.abs(b.x - v) <= MAG) { b.x = Math.round(v); g.push([dir, at]); break; }
    for (const [v, dir, at] of ys) if (Math.abs(b.y - v) <= MAG) { b.y = Math.round(v); g.push([dir, at]); break; }
    return g;
  }
  function guides(list) {
    const wrap = $("edit"); wrap.querySelectorAll(".st-guide").forEach(n => n.remove());
    for (const [dir, at] of list) { const n = el("div", "st-guide " + dir); n.style[dir === "v" ? "left" : "top"] = at + "px"; wrap.append(n); }
  }
  // where the box ended: snapped into a corner = that corner (anchorCorner); anywhere else = a custom spot
  function qrStore(b, resized) {
    const h = hudOf(), near = (a, v) => Math.abs(a - v) <= 1;
    h.qrSize = b.w - QR_PAD;
    if (resized) return;                    // a new size keeps its corner
    const L = near(b.x, QR_M), R = near(b.x, W - b.w - QR_M), T = near(b.y, QR_M), B = near(b.y, H - b.h - QR_M);
    if ((L || R) && (T || B)) h.qrCorner = (T ? "t" : "b") + (L ? "l" : "r");
    else { h.qrCorner = "custom"; h.qrX = Math.max(0, Math.min(1810, Math.round(b.x))); h.qrY = Math.max(0, Math.min(970, Math.round(b.y))); }
  }

  // ---- 🎬 scenes + 💾 saved customs
  function scenes() {
    const g = $("scenes"); g.replaceChildren();
    for (const [id, label, tip] of SCENES) {
      const b = el("button"); b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(hudOf().scene === id)); b.title = tip;
      b.append(el("b", "", label));
      b.addEventListener("click", () => pickScene(id));
      g.append(b);
    }
    $("scene-tip").textContent = SCENES.find(s => s[0] === hudOf().scene)?.[2] || "";
    const sv = $("saved"); sv.replaceChildren();
    if (!saved.length) sv.append(el("span", "small muted", "None yet: set a layout up, name it and press Save as."));
    for (const s of saved) {
      const c = el("span", "chipbtn"), go = el("button", "small", s.name), rm = el("button", "small", "✕");
      go.type = rm.type = "button"; go.title = "Use this layout now"; rm.title = `Delete “${s.name}”`; rm.setAttribute("aria-label", `Delete ${s.name}`);
      go.addEventListener("click", () => useSaved(s));
      rm.addEventListener("click", async () => {
        if (!confirm(`Delete the saved layout “${s.name}”? This can't be undone.`)) return;
        try { saved = (await post("/api/overlay/saved", { remove: s.id })).saved; scenes(); } catch (e) { msg(e.message, true); }
      });
      c.append(go, rm); sv.append(c);
    }
  }
  // A scene (or a saved layout) goes live at once: it's what you'd click between games.
  async function pickScene(id) {
    const s = SCENES.find(x => x[0] === id); if (!s) return;
    const h = hudOf(); h.scene = id;
    if (s[3]) Object.assign(h, { chat: true, cam: true }, s[3]);
    await saveNow(`${s[1]} is live.`);
  }
  async function useSaved(s) {
    const l = s.layout || {};
    const pngs = cfg.pngs.map(p => ({ ...p, ...((l.pngs || []).find(x => x.slot === p.slot) || {}), v: p.v }));   // pictures stay; positions come back
    cfg = { ...cfg, widgets: { ...cfg.widgets, ...l.widgets }, webs: l.webs || cfg.webs, studio: { ...cfg.studio, ...l.studio }, pngs };
    $("save-name").value = s.name;
    await saveNow(`“${s.name}” is live.`);
  }
  $("b-saveas").addEventListener("click", async () => {
    const name = $("save-name").value.trim();
    if (!name) { $("save-name").focus(); return msg("Give the layout a name first.", true); }
    try {
      if (saved.some(s => s.name.toLowerCase() === name.toLowerCase()) && !confirm(`Replace your saved layout “${name}”?`)) return;
      saved = (await post("/api/overlay/saved", { name, layout: cfg })).saved; msg(""); scenes();
      toast(`Saved as “${name}”.`, { kind: "ok" });
    } catch (e) { msg(e.message, true); }
  });

  // ---- the panel
  const opt = (sel0, list, val) => { for (const [v, t] of list) { const o = el("option", "", t); o.value = v; if (v === val) o.selected = true; sel0.append(o); } return sel0; };
  function numRow(b, onlyW) {
    const r = el("div", "row");
    for (const k of onlyW ? ["x", "y", "w"] : ["x", "y", "w", "h"]) {
      const l = el("label", "small"); l.append(k.toUpperCase() + " ");
      const i = el("input"); i.type = "number"; i.step = GRID; i.value = b[k];
      i.addEventListener("change", () => { const v = Number(i.value); if (Number.isFinite(v)) { b[k] = k === "w" || k === "h" ? Math.max(40, v) : v; if (b.shape) b.h = Math.round(b.w * RATIO[b.shape]); changed(); } });
      l.append(i); r.append(l);
    }
    return r;
  }
  const check = (b, prop, text, after, tip) => { const l = el("label", "check small"); if (tip) l.title = tip; const c = el("input"); c.type = "checkbox"; c.checked = !!b[prop];
    c.addEventListener("change", () => { b[prop] = c.checked; after?.(); changed(); }); l.append(c, " " + text); return l; };
  const select = (b, prop, text, list, after) => { const l = el("label", "small"); const s = opt(el("select"), list, b[prop]);
    s.addEventListener("change", () => { b[prop] = s.value; after?.(); changed(); }); l.append(text + " ", s); return l; };
  const slider = (b, prop, text, min, max) => { const l = el("label", "small"); const i = el("input"); i.type = "range"; i.min = min; i.max = max; i.value = b[prop];
    i.addEventListener("input", () => { b[prop] = Number(i.value); live(); }); i.addEventListener("change", changed); l.append(text + " ", i); return l; };
  async function camList() { try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput"); } catch { return []; } }
  function hudOpts() {
    const h = hudOf(), go = $("game-opts"), ho = $("hud-opts"), sm = $("sm-opts");
    go.replaceChildren(); ho.replaceChildren(); sm.replaceChildren();
    if (cfg.studio.game === "hub") {
      go.append(check(h, "audio", "Game sound", null, "The game's sound plays in this window (OBS: add an Application Audio Capture of the browser)"));
      go.append(select(h, "look", "Pixels", [["", "Smooth"], ["sharp", "Sharp pixels"], ["crt", "CRT scanlines"]]));
      if (!isCustom() && BEZEL_LAYOUTS.includes(h.layout)) go.append(check(h, "bezel", "🖼 Bezel", null, "Art around the game from The Bezel Project (one per game, or the console's)"));
    }
    if (!isCustom()) {
      const r = el("div", "obs-opts small");
      r.append(select(h, "layout", "Layout", LAYOUTS, fit));
      if (h.layout === "corner" || h.layout === "game") r.append(select(h, "pos", "Corner", [["tl", "Top left"], ["tr", "Top right"], ["bl", "Bottom left"], ["br", "Bottom right"]]));
      if (h.layout === "frame") r.append(select(h, "aspect", "Game shape", [["4:3", "4:3 (retro)"], ["16:9", "16:9 (widescreen)"]]), check(h, "cam", "Camera hole"), check(h, "chat", "Chat area"));
      r.append(check(h, "inputs", "🎮 Controller display", null, "Every seat's buttons and stick, live"));
      ho.append(r);
    } else ho.append(el("p", "small muted", "🎨 Custom: the boxes are yours (Layout boxes). These still apply:"));
    const r2 = el("div", "obs-opts small");
    r2.append(check(h, "clock", "⏱ Clock", null, "Speedrun timer, race clock, seat-rotation countdown, shuffle progress"),
      check(h, "chatbox", "💬 Chat box", null, "Your stream chat (Chat on stream, below)"), check(h, "queue", "Up next"),
      check(h, "toasts", "Pop-ups", null, "Joins, new game, achievements, effects"), check(h, "mute", "No pop-up sounds"),
      check(h, "theme", "🎨 My hub theme", null, "The overlay uses your RetroDuck theme's colors (unless Look › Restyle the HUD is on)"),
      check(h, "code", "Show the room code", null, "Off by default: anyone watching could join with it"));
    ho.append(r2);
    if (!isCustom()) {
      sm.append(check(h, "qr", "🔳 Join QR", null, "Viewers scan it to take a seat (or join the line)"));
      if (h.qr) {
        const r = el("div", "obs-opts small");
        r.append(select(h, "qrMode", "Show it", [["lobby", "In the lobby only"], ["persist", "Also in game (small, while a seat is open)"]]),
          select(h, "qrCorner", "Where", [["bl", "Bottom left"], ["br", "Bottom right"], ["tl", "Top left"], ["tr", "Top right"], ["custom", "Where I dragged it"]]),
          slider(h, "qrSize", "Size", QR_MIN, QR_MAX));
        const c = el("button", "small", "⊕ Center"), z = el("button", "small ghost", "↺ Reset QR position");
        c.type = z.type = "button";
        c.title = "Bottom centre of the screen"; z.title = "Bottom left, normal size";
        c.addEventListener("click", () => { Object.assign(h, { qrCorner: "custom", qrX: Math.round((W - h.qrSize - QR_PAD) / 2), qrY: H - h.qrSize - QR_PAD - QR_TEXT - QR_M }); changed(); });
        z.addEventListener("click", () => { Object.assign(h, { qrCorner: "bl", qrSize: 220 }); changed(); });
        sm.append(r, c, " ", z, el("p", "small muted", "Edit mode: drag the 🔳 box on the stage (it snaps to corners and the centre lines) and pull its corner to resize. It never goes under 110 px, and on stream it steps aside if it would cover the game."));
      }
    }
    sm.append(check(h, "pads", "🎮 This PC's controllers", null, "Local couch players' controllers in the controller display"),
      check(h, "gpv", "🎮 gamepadviewer.com", null, "Adds gamepadviewer.com's controller picture (a frame from that site)"));
    // 🎬 scene director: this scene is the IN-GAME look; the director adds the lobby card, loading banner and intermission
    const dr = $("dir-opts"); dr.replaceChildren();
    dr.append(check(h, "director", "🎬 Switch scenes by itself", null, "Lobby: big join QR, Up next and seats, the game in a corner · Loading: a banner · In game: this scene · After a game: Up next for 8 s"));
    if (h.director) {
      const r = el("div", "obs-opts small");
      const gr = { grace: String(h.grace) };      // the select works in strings; the hub keeps a whole number
      r.append(select(gr, "grace", "Game scene after", [["0", "the first frame"], ["2", "2 s of play"], ["3", "3 s of play"], ["5", "5 s of play"]], () => { h.grace = Number(gr.grace) || 0; }),
        select(h, "gameQr", "Join QR in game", [["badge", "Small badge"], ["hide", "Hidden"], ["keep", "As set above"]]));
      dr.append(r);
    }
    dr.append(check(h, "crt", "🖥 CRT frame when a game has no bezel", null, "A clean CRT/glass frame, the picture scaled in whole steps so pixels stay even"));
  }
  async function lists() {
    if (!owner) return;
    const s = cfg.studio;
    scenes(); hudOpts(); links();
    document.querySelectorAll('input[name="game"]').forEach(r => { r.checked = r.value === s.game; });
    document.querySelectorAll("[data-for]").forEach(n => { n.hidden = n.dataset.for !== s.game; });
    $("theme").value = s.theme; $("font").value = s.font; $("font-custom").hidden = s.font !== "custom"; $("font-custom").value = s.fontCustom;
    $("c-accent").value = s.accent; $("c-text").value = s.text; $("c-surface").value = s.surface; $("c-line").value = s.line; $("c-alpha").value = s.bgAlpha;
    $("use-look").checked = s.useLook;
    // HUD boxes (Custom only)
    const hl = $("hudlist"); hl.replaceChildren();
    if (isCustom()) for (const [k, label] of Object.entries({ game: "🎬 Game picture", ...HUD_NAMES })) {
      const it = el("div", "st-item"), head = el("div", "row"); head.append(el("b", "grow", label));
      if (k !== "game") head.append(check(cfg.widgets[k], "on", "Show"));
      it.append(head, numRow(cfg.widgets[k])); hl.append(it);
    }
    // cameras
    const devs = await camList(), cl = $("cams"); cl.replaceChildren();
    for (const c of s.cams) {
      const it = el("div", "st-item"), head = el("div", "row");
      head.append(el("b", "grow", `📷 Camera ${c.slot}`), check(c, "on", "Show", () => { if (!c.on) stopCam(c.slot); }));
      it.append(head);
      if (c.on) {
        const r1 = el("div", "row"), dv = el("select");
        dv.setAttribute("aria-label", `Camera ${c.slot} device`);
        opt(dv, [["", "Default camera"], ...devs.map((d, i) => [d.deviceId, d.label || `Camera ${i + 1}`])], camDev[c.slot] || "");
        dv.addEventListener("change", () => { camDev[c.slot] = dv.value; saveDev(); startCam(c.slot); });
        const go = el("button", "small" + (camStreams[c.slot] ? " ghost" : " primary"), camStreams[c.slot] ? "Stop" : "▶ Start"); go.type = "button";
        go.addEventListener("click", () => { if (camStreams[c.slot]) { stopCam(c.slot); cams(); lists(); } else startCam(c.slot); });
        r1.append(dv, go);
        const r2 = el("div", "row");
        r2.append(select(c, "shape", "Shape", [["16:9", "16:9"], ["4:3", "4:3"], ["1:1", "Square"], ["circle", "Circle"]], () => { c.h = Math.round(c.w * RATIO[c.shape]); }),
          select(c, "border", "Border", [["none", "No border"], ["solid", "Solid"], ["neon", "Neon glow"], ["gradient", "Animated gradient"], ["crt", "CRT bezel"]]));
        it.append(r1, r2, slider(c, "bw", "Border width", 0, 24), slider(c, "radius", "Corner radius", 0, 200), slider(c, "glow", "Glow / shadow", 0, 60),
          check(c, "mirror", "Mirror (like a selfie)"), numRow(c, true));
      }
      cl.append(it);
    }
    // widgets
    const wl = $("webs"); wl.replaceChildren();
    for (const w of cfg.webs || []) {
      const it = el("div", "st-item"), head = el("div", "row");
      head.append(el("b", "grow", `Widget ${w.slot}` + (w.url ? "" : " (empty)")));
      if (w.url) { const rm = el("button", "small ghost", "Remove"); rm.type = "button"; rm.addEventListener("click", () => { w.url = ""; changed(); }); head.append(check(w, "on", "Show"), rm); }
      const k = select(w, "kind", "Type", Object.entries(KINDS), () => {
        if (w.kind === "alerts" && w.w === 420 && w.h === 180) Object.assign(w, { x: 560, y: 60, w: 800, h: 300 });   // alerts: wide, top centre
      });
      const u = el("input"); u.type = "url"; u.className = "mono"; u.placeholder = "https://… widget link"; u.value = w.url || ""; u.spellcheck = false;
      u.setAttribute("aria-label", `Widget ${w.slot} link`);
      u.addEventListener("change", () => {
        const v = u.value.trim();
        if (v && !webOk(v)) return msg("Use a public https:// link (no IP addresses, localhost or home-network names).", true);
        msg(""); w.url = v; if (v) w.on = true; changed();
      });
      const lb = el("input"); lb.type = "text"; lb.placeholder = "Name (only you see it)"; lb.maxLength = 40; lb.value = w.label || "";
      lb.addEventListener("change", () => { w.label = lb.value.replace(/[^\p{L}\p{N} &'!?.,:()-]/gu, "").slice(0, 40); changed(); });
      it.append(head, k, u, lb);
      if (w.url) it.append(numRow(w), slider(w, "opacity", "Opacity", 0, 100));
      wl.append(it);
    }
  }
  // look controls
  $("theme").addEventListener("change", () => {
    const t = THEMES[$("theme").value]; if (!t) return;
    Object.assign(cfg.studio, { theme: $("theme").value, accent: t.accent, text: t.text, surface: t.surface, line: t.line, bgAlpha: t.bgAlpha });
    for (const c of cfg.studio.cams) c.border = t.border;
    changed();
  });
  $("font").addEventListener("change", () => { cfg.studio.font = $("font").value; changed(); });
  $("font-custom").addEventListener("change", () => {
    const v = $("font-custom").value.trim();
    if (v && !/^[A-Za-z0-9 ,'-]{1,80}$/.test(v)) return msg("A font name: letters, numbers, spaces, commas, ' and - only.", true);
    msg(""); cfg.studio.fontCustom = v; changed();
  });
  for (const [id, k] of [["c-accent", "accent"], ["c-text", "text"], ["c-surface", "surface"], ["c-line", "line"], ["c-alpha", "bgAlpha"]]) {
    $(id).addEventListener("input", () => { cfg.studio[k] = id === "c-alpha" ? Number($(id).value) : $(id).value; live(); });
    $(id).addEventListener("change", changed);
  }
  $("use-look").addEventListener("change", () => { cfg.studio.useLook = $("use-look").checked; changed(); });
  document.querySelectorAll('input[name="game"]').forEach(r => r.addEventListener("change", () => {
    cfg.studio.game = r.value; if (r.value !== "window") stopWindow(); changed();
  }));
  $("b-pick").addEventListener("click", pickWindow);
  $("b-stop").addEventListener("click", stopWindow);

  // ---- links: the Studio as a Browser Source, the plain overlay, the dock, the chat bot, the pop-out
  const botUrl = () => link.publicUrl && link.bot ? `${link.publicUrl}/api/bot/seat?k=${link.bot}` : "";
  function links() {
    $("obs-url").value = `${location.origin}/overlay/studio?key=${key}&transparent=1`;
    const ov = hudParams(); ov.delete("webs"); ov.delete("studio");
    $("ov-url").value = `${location.origin}/overlay?${ov}`;
    if (!$("help").hidden) $("help-url").value = $("obs-url").value;
    $("dock-url").value = link.dock ? `${location.origin}/overlay/dock?key=${link.dock}` : "";
    $("pop-url").value = `${location.origin}/overlay?${hudParams("pop")}`;
    $("b-forceqr").setAttribute("aria-pressed", String(!!link.forceQr)); $("b-forceqr").textContent = link.forceQr ? "🔳 Force QR: on" : "🔳 Force QR";
    const u = botUrl(), box = $("bot");
    box.innerHTML = !u ? `<p class="small muted">Set the hub's public address first (☰ › 🌍 Internet link, or PUBLIC_URL): a chat bot can't reach this PC's local address.</p>`
      : `<label class="small">Nightbot<div class="row"><input type="text" id="bot-nb" class="mono grow" readonly spellcheck="false" aria-label="Nightbot command"><button type="button" class="small" data-copy="bot-nb">📋 Copy</button></div></label>
         <label class="small">StreamElements<div class="row"><input type="text" id="bot-se" class="mono grow" readonly spellcheck="false" aria-label="StreamElements command"><button type="button" class="small" data-copy="bot-se">📋 Copy</button></div></label>`;
    if (u) { $("bot-nb").value = `!addcom !join $(urlfetch ${u})`; $("bot-se").value = `!cmd add !join \${customapi.${u}}`; }
    const po = $("pop-opts"); po.replaceChildren();
    const popSel = (k, text, list) => { const l = el("label", "small"); const s = opt(el("select"), list, pop[k]); s.addEventListener("change", () => { pop[k] = s.value; popSave(); }); l.append(text + " ", s); return l; };
    const popCk = (k, text, tip) => { const l = el("label", "check small"); l.title = tip || ""; const c = el("input"); c.type = "checkbox"; c.checked = !!pop[k]; c.addEventListener("change", () => { pop[k] = c.checked; popSave(); }); l.append(c, " " + text); return l; };
    po.append(popSel("popSize", "Size", [["1280x720", "1280 × 720"], ["1920x1080", "1920 × 1080"], ["960x540", "960 × 540"], ["1080x1920", "1080 × 1920 (vertical)"], ["540x960", "540 × 960 (vertical)"]]),
      popSel("popBg", "Background", [["transparent", "Transparent"], ["green", "Chroma green #00FF00"], ["magenta", "Chroma magenta #FF00FF"], ["black", "Solid black"]]),
      popCk("popFlipX", "⇋ Mirror"), popCk("popFlipY", "⇵ Flip"), popCk("popAudio", "Game sound in the window", "Off by default so the window never doubles the stream's sound"));
    $("b-pip").textContent = obsLs().pipOpen ? "📌 Hide it from my RetroDuck screen" : "📌 Show the overlay on my RetroDuck screen";
  }
  let popBc = null; try { popBc = new BroadcastChannel("rh-overlay-popout"); } catch {}
  function popSave() {
    obsLsSet(pop); links();
    try { popBc?.postMessage({ t: "look", bg: pop.popBg, flipX: !!pop.popFlipX, flipY: !!pop.popFlipY }); } catch {}
  }
  if (popBc) popBc.onmessage = e => {          // the pop-out's own toolbar / keys changed its look
    const m = e.data || {};
    if (m.t !== "state" || !["transparent", "green", "magenta", "black"].includes(m.bg)) return;
    Object.assign(pop, { popBg: m.bg, popFlipX: !!m.flipX, popFlipY: !!m.flipY }); obsLsSet(pop); if (cfg && owner) links();
  };
  $("b-pop").addEventListener("click", () => {
    const [w, h] = pop.popSize.split("x").map(Number);
    if (!window.open($("pop-url").value, "rh-overlay-popout", `popup=1,width=${w},height=${h}`)) toast("The browser blocked the pop-out: allow pop-ups for the hub, or copy the link.", { kind: "bad", ms: 6000 });
  });
  // 📌 PiP on the hub page: the hub tabs' obs-setup.js opens it (it hears this browser's rh-obs change)
  $("b-pip").addEventListener("click", () => {
    const on = !obsLs().pipOpen, p = hudParams();
    for (const k of ["key", "layout", "pos", "aspect", "cam", "chat", "audio", "bezel", "look", "code", "webs", "studio", "preset"]) p.delete(k);
    obsLsSet({ pipOpen: on, pipQuery: p.toString() }); links();
    toast(on ? "Shown on your RetroDuck screen (in your other hub tabs)." : "Hidden from your RetroDuck screen.", { kind: "ok" });
  });
  $("b-forceqr").addEventListener("click", async () => {
    try { link.forceQr = (await post("/api/overlay/qr", { on: !link.forceQr })).force; links(); } catch (e) { msg(e.message, true); }
  });
  $("b-reset").addEventListener("click", async () => {
    if (!confirm("Make new overlay, dock and bot links? OBS sources, docks and bot commands with the old links stop working until you paste the new ones.")) return;
    try { await post("/api/overlay/link/reset", {}); dirty = false; location.replace("/overlay/studio"); } catch (e) { msg(e.message, true); }
  });
  document.addEventListener("click", async e => {
    const b = e.target.closest("[data-copy]"); if (!b) return;
    const inp = $(b.dataset.copy); if (!inp?.value) return;
    try { await navigator.clipboard.writeText(inp.value); toast("Copied.", { kind: "ok" }); }
    catch { inp.select(); document.execCommand?.("copy"); toast("Copied (or press Ctrl+C now).", { kind: "ok" }); }
  });

  // ---- 📡 second PC (owner): turn it on, which networks, the links (hidden until 👁), who's connected
  let liveI = null, liveShow = false, liveT = 0;
  const maskUrl = u => u.replace(/\/\/[^/]+/, "//•••••:•••").replace(/t=[0-9a-f]+/, "t=•••••");
  async function liveLoad(body) {
    try { liveI = await (body ? post("/api/overlay/live", body) : api("/api/overlay/live")); } catch (e) { return msg(e.message, true); }
    liveRender();
  }
  function liveRender() {
    const i = liveI; if (!i) return;
    $("live-listen").innerHTML = i.listen === "all" ? "✅ This hub listens on your network (players and a second PC can reach it)."
      : i.listen === "local" ? "⚠ This hub only listens on this computer: set <code>HOST=::</code> in <code>.env</code> and restart it for a second PC."
      : "ℹ This hub listens on one address only (HOST in .env): the second PC must use that one.";
    $("live-on").checked = i.on; $("live-body").hidden = !i.on;
    $("live-lan").checked = !!i.nets.lan; $("live-vpn").checked = !!i.nets.vpn;
    $("live-offline").value = cfg.studio.offline || "hide";
    const box = $("live-addrs"); box.replaceChildren();
    const list = i.addrs.filter(a => a.net === "name" || i.nets[a.net]);
    if (!list.length) box.append(el("p", "small muted", "No address on an allowed network: is this PC on a home network or VPN? (Tick the right network above.)"));
    for (const a of list) {
      const row = el("div", "st-addr"), c = el("code", "", liveShow ? a.url : maskUrl(a.url));
      const tag = el("span", "small muted", a.net === "name" ? "🏷 name" : a.net === "vpn" ? "🔐 VPN" : "🏠 LAN");
      const cp = el("button", "small", "📋"); cp.type = "button"; cp.title = "Copy this link"; cp.setAttribute("aria-label", "Copy link");
      cp.addEventListener("click", async () => { try { await navigator.clipboard.writeText(a.url); toast("Copied: paste it into the second PC's Browser Source.", { kind: "ok" }); } catch { toast("Couldn't copy: press 👁 and copy it by hand.", { kind: "bad" }); } });
      row.append(tag, c, cp); box.append(row);
    }
    const eye = el("button", "small ghost", liveShow ? "🙈 Hide" : "👁 Show"); eye.type = "button";
    eye.addEventListener("click", () => { liveShow = !liveShow; liveRender(); }); if (list.length) box.append(eye);
    const t = d => new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    $("live-clients").textContent = i.clients.length ? i.clients.map(x => `${x.who} · ${x.kind} · since ${t(x.since)}`).join("  |  ") + ` (${i.clients.length}/${i.max})` : "nobody yet";
  }
  $("live-sec").addEventListener("toggle", () => {
    clearInterval(liveT); liveT = 0;
    if ($("live-sec").open) { liveLoad(); liveT = setInterval(() => { if (!document.hidden) liveLoad(); }, 5000); }
  });
  $("live-on").addEventListener("change", () => liveLoad({ on: $("live-on").checked }));
  $("live-lan").addEventListener("change", () => liveLoad({ nets: { lan: $("live-lan").checked, vpn: $("live-vpn").checked } }));
  $("live-vpn").addEventListener("change", () => liveLoad({ nets: { lan: $("live-lan").checked, vpn: $("live-vpn").checked } }));
  $("live-offline").addEventListener("change", () => { cfg.studio.offline = $("live-offline").value; changed(); });
  $("live-reload").addEventListener("click", async () => { await liveLoad({ reload: true }); toast("Second PCs reload now.", { kind: "ok" }); });
  $("live-rotate").addEventListener("click", async () => {
    if (!confirm("Make a new second-PC link? Second PCs with the old link disconnect until you paste the new one.")) return;
    liveShow = false; await liveLoad({ rotate: true }); toast("New link made: copy it into the second PC again.", { kind: "ok" });
  });

  // ---- ⏱ timer (moved from the OBS dialog)
  let tm = null, timerT = 0;
  const hms = ms => { const t = Math.max(0, Math.floor(ms)), h = Math.floor(t / 3600e3), m = Math.floor(t / 60e3) % 60, s = Math.floor(t / 1e3) % 60;
    return `${h ? h + ":" + String(m).padStart(2, "0") : m}:${String(s).padStart(2, "0")}.${String(Math.floor(t / 10) % 100).padStart(2, "0")}`; };
  function renderTimer() {
    $("time").textContent = !tm ? "0:00.00" : hms(tm.state === "run" ? Date.now() - tm.startAt : tm.ms) + (tm.n ? `  ·  ${tm.n} split${tm.n === 1 ? "" : "s"}` : "")
      + (tm.state === "pause" ? "  ·  paused" : tm.state === "done" ? "  ·  finished" : "");
  }
  async function timer(act) {
    try { tm = (await (act ? post("/api/overlay/timer", { act }) : api("/api/overlay/timer"))).timer; } catch (e) { toast(e.message, { kind: "bad" }); }
    renderTimer();
    if (!timerT) timerT = setInterval(() => { if (!$("timer-sec").open) return; renderTimer(); }, 50);
  }
  document.querySelectorAll("[data-tm]").forEach(b => b.addEventListener("click", () => timer(b.dataset.tm)));
  $("timer-sec").addEventListener("toggle", () => { if ($("timer-sec").open) timer(); });

  // ---- 💬 chat on stream (moved from the OBS dialog; every value goes in escaped)
  let chat = null;
  async function loadChat(body) {
    try { chat = await (body ? post("/api/streamchat", body) : api("/api/streamchat")); } catch (e) { toast(e.message, { kind: "bad" }); return; }
    renderChat();
  }
  function renderChat() {
    const c = chat;
    const status = { live: '<span class="ok">● Connected</span>', connecting: "Connecting…", retrying: `Reconnecting… ${esc(c.why || "")}`, error: `<span class="bad">${esc(c.why || "Error")}</span>`, off: "Off" }[c.status] || esc(c.status);
    const alias = code => Object.keys(c.aliases).find(a => c.aliases[a] === code) || code;
    const ck = (k, label, tip) => `<label class="check" title="${esc(tip || "")}"><input type="checkbox" data-chat="${k}"${c[k] ? " checked" : ""}> ${label}</label>`;
    const num = (k, label, min, max, tip) => `<label title="${esc(tip)}">${label} <input type="number" data-chat="${k}" value="${esc(c[k])}" min="${min}" max="${max}" style="width:5em"></label>`;
    const ytStatus = { live: '<span class="ok">● Reading the live chat</span>', connecting: "Connecting…", waiting: esc(c.ytWhy || "Not live right now."), retrying: `Reconnecting… ${esc(c.ytWhy || "")}`, error: `<span class="bad">${esc(c.ytWhy || "Error")}</span>`, off: "Off" }[c.ytStatus] || esc(c.ytStatus);
    $("chat").innerHTML = `<p class="small muted">RetroDuck reads your channel's chat the way anyone with the page open can: <b>no login, no token, it can't post</b>. Messages show as plain text.</p>
      <div class="row"><label class="small" style="flex:1">Twitch channel <input type="text" class="obs-chan" value="${esc(c.channel)}" placeholder="your_channel" maxlength="40" spellcheck="false" autocomplete="off"></label>
        <button type="button" class="small primary" data-chat-save>${c.channel ? "Change" : "Connect"}</button>${c.channel ? '<button type="button" class="small" data-chat-off>Disconnect</button>' : ""}</div>
      <p class="small">Twitch: ${status}</p>
      <div class="row"><label class="small" style="flex:1">YouTube channel or live video <input type="text" class="obs-yt" value="${esc(c.youtube)}" placeholder="@yourchannel or a youtube.com/watch?v=… link" maxlength="200" spellcheck="false" autocomplete="off"></label>
        <button type="button" class="small primary" data-yt-save>${c.youtube ? "Change" : "Connect"}</button>${c.youtube ? '<button type="button" class="small" data-yt-off>Disconnect</button>' : ""}</div>
      <p class="small">YouTube: ${ytStatus}</p>
      <p class="small muted">YouTube has no official way to read chat without an account, so the hub reads the public chat the way youtube.com's own chat box does, from this PC only (unofficial: it may stop if YouTube changes its page). Super Chats and Super Stickers add 5 points; channel-point rewards are Twitch only.</p>
      <p class="small"><button type="button" class="small" data-chat-test title="Shows a test line in the overlay's chat box (and the dock)">💬 Send a test message</button>${c.channel || c.youtube ? ` · ${esc(c.chatters)} chatter${c.chatters === 1 ? "" : "s"} seen` : ""}</p>
      <div class="obs-opts small">${ck("show", "Show chat in the overlay")}${ck("links", "Show links", "Off: links in chat show as 🔗, so nobody can put a scam link on your stream")}${ck("commands", "Chat commands", "!flip, !mirror … spend chat points on effects; !points; !fx lists them")}${ck("modsFree", "Mods and you: free", "Moderators and the broadcaster fire effects without points")}</div>
      <label class="small obs-blocked-l">Hide messages with these words (one per line: names and text, any case)
        <textarea class="obs-blocked mono" rows="3" maxlength="3200" spellcheck="false" placeholder="word&#10;a phrase">${esc((c.blocked || []).join("\n"))}</textarea></label>
      <div class="row"><button type="button" class="small" data-chat-blocked>Save words</button><span class="small muted">${(c.blocked || []).length} word${(c.blocked || []).length === 1 ? "" : "s"} · hidden messages can't use chat commands either.</span></div>
      <fieldset class="obs-fx small"><legend>Effects chat can use (<code>!name</code>, costs points)</legend>${c.catalog.map(e =>
        `<label class="chip" title="${esc(e.label)} · ${esc(e.cost)} points${e.native ? "" : " · browser games only"}"><input type="checkbox" data-chatfx="${esc(e.code)}"${c.effects.includes(e.code) ? " checked" : ""}> !${esc(alias(e.code))} <span class="muted">${esc(e.cost)}</span></label>`).join("")}</fieldset>
      <div class="obs-opts small">${num("startPoints", "Start points", 0, 30, "Points a chatter has the first time they talk")}${num("earnMin", "+1 point every (min)", 1, 30, "For everyone who chatted in the last 10 minutes")}${num("bitsPerPoint", "Bits per point", 1, 1000, "Cheering bits adds points")}</div>
      <details class="small"><summary>🎁 Channel-point rewards → effects</summary>
        <p class="muted">Make a custom reward on Twitch with <b>Require viewer to enter text</b> ticked. Then pick an effect here, press <b>Link</b>, and redeem the reward once within 2 minutes.</p>
        <div class="row"><select class="obs-learn">${c.catalog.map(e => `<option value="${esc(e.code)}">${esc(e.label)}</option>`).join("")}</select>
          <button type="button" class="small" data-chat-learn>${c.learning ? "Waiting for a redemption…" : "Link"}</button></div>
        <ul class="obs-rewards">${c.rewards.map(r => `<li>Reward <code>${esc(r.id)}</code> → ${esc(c.catalog.find(e => e.code === r.code)?.label || r.code)} <button type="button" class="small" data-chat-rm="${esc(r.key)}">Remove</button></li>`).join("") || '<li class="muted">None linked yet.</li>'}</ul>
      </details>
      <p class="small muted">Chat effects go to the game you host from this PC, only while it runs. One command per person every 1.5 s, one effect every 8 s.</p>`;
  }
  $("chat-sec").addEventListener("toggle", () => { if ($("chat-sec").open && !chat) loadChat(); });
  $("chat").addEventListener("change", e => {
    const ck = e.target.dataset.chat;
    if (ck) return loadChat({ [ck]: e.target.type === "checkbox" ? e.target.checked : Number(e.target.value) });
    if (e.target.dataset.chatfx) loadChat({ effects: [...$("chat").querySelectorAll("[data-chatfx]")].filter(x => x.checked).map(x => x.dataset.chatfx) });
  });
  $("chat").addEventListener("click", async e => {
    const box = $("chat"), t = s => e.target.closest(s);
    if (t("[data-chat-save]")) {
      const ch = box.querySelector(".obs-chan").value.trim();
      if (ch && !/^#?[a-z0-9_]{3,25}$/i.test(ch.replace(/^https?:\/\/(www\.)?twitch\.tv\//i, ""))) return toast("That isn't a Twitch channel name.", { kind: "bad" });
      return loadChat({ channel: ch });
    }
    if (t("[data-chat-off]")) return loadChat({ channel: "" });
    if (t("[data-chat-blocked]")) { await loadChat({ blocked: box.querySelector(".obs-blocked").value.split(/\n/).map(w => w.trim()).filter(Boolean).slice(0, 100) }); return toast("Saved.", { kind: "ok" }); }
    if (t("[data-yt-save]")) {
      const v = box.querySelector(".obs-yt").value.trim();
      const ok = !v || /^@?[A-Za-z0-9._-]{3,30}$/.test(v) || /^UC[A-Za-z0-9_-]{22}$/.test(v) || /^(https?:\/\/)?((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(v);
      if (!ok) return toast("That isn't a YouTube @handle, channel or video link.", { kind: "bad" });
      await loadChat({ youtube: v });
      if (v && !chat.youtube) toast("That isn't a YouTube @handle, channel or video link.", { kind: "bad" });
      return;
    }
    if (t("[data-yt-off]")) return loadChat({ youtube: "" });
    if (t("[data-chat-test]")) { await loadChat({ test: true }); return toast("Sent: look at the overlay's chat box.", { kind: "ok" }); }
    if (t("[data-chat-learn]")) return loadChat({ learn: chat.learning ? null : box.querySelector(".obs-learn").value });
    const rm = t("[data-chat-rm]"); if (rm) return loadChat({ removeReward: rm.dataset.chatRm });
  });

  // ---- ❓ How it works (a drawer: the OBS link, the one-PC / two-PC checklists, a fake join to test the pop-ups)
  const helpShow = on => { $("help").hidden = !on; $("b-help").setAttribute("aria-expanded", String(on)); if (on) $("help-url").value = $("obs-url").value; };
  $("b-help").addEventListener("click", () => helpShow($("help").hidden));
  $("b-help-x").addEventListener("click", () => helpShow(false));
  $("b-testjoin").addEventListener("click", async () => {
    try { await post("/api/overlay/testjoin", {}); toast("🦆 TestDuck joined: look at the overlay (and OBS).", { kind: "ok" }); } catch (e) { toast(e.message, { kind: "bad" }); }
  });
  $("b-help-wiz").addEventListener("click", () => { helpShow(false); resetWizard(); });
  $("b-rewizard").addEventListener("click", resetWizard);
  // ↺ Restore defaults: the default layout (scene, look, QR, cameras, widget links) + the wizard from step 1. Saved
  // layouts, PNG pictures, chat and blocked words stay.
  async function resetWizard() {
    if (!confirm("Reset the overlay to its defaults and run the setup wizard? Your saved layouts and PNG pictures stay.")) return;
    try { cfg = (await post("/api/overlay/custom", { onboarded: false })).custom; dirty = false; pv(); render(); wizOpen(); } catch (e) { msg(e.message, true); }
  }

  // ---- 🦆 first-run setup wizard (owner, opens while the saved layout isn't `onboarded`): 1 channel + safety,
  // 2 can viewers reach the QR, 3 QR behaviour + corner, 4 a 3-card tour, then 💾 Save My First Overlay.
  // A starter list for "hide these names/words" (whole words, any case); the owner edits it before it's saved.
  const BLOCK_SEED = ["fuck", "shit", "cunt", "bitch", "whore", "slut", "nigger", "nigga", "faggot", "fag", "retard", "tranny", "kike", "spic", "chink",
    "nazi", "hitler", "rape", "rapist", "porn", "pedo", "kys", "killyourself"];
  const STEPS = ["Channel & safety", "Can viewers reach the QR?", "QR behaviour", "Quick tour"];
  let wiz = null;
  async function wizOpen() {
    let chat0 = null; try { chat0 = await api("/api/streamchat"); } catch {}
    wiz = { step: 0, chat: chat0 || { channel: "", youtube: "", blocked: [] }, reach: null, reachT: 0, err: "", test: "" };
    wiz.blocked = (wiz.chat.blocked || []).length ? wiz.chat.blocked.join("\n") : BLOCK_SEED.join("\n");
    wiz.chatUrl = (cfg.webs || []).find(w => w.kind === "chat" && w.url)?.url || "";
    const h = hudOf(); wiz.qr = { on: h.qr !== false, mode: h.qrMode, corner: h.qrCorner === "custom" ? "bl" : h.qrCorner };
    if (!$("wiz").open) $("wiz").showModal();
    wizPaint();
  }
  function wizPaint() {
    const s = wiz.step, b = $("wiz-body");
    $("wiz-step").textContent = `Step ${s + 1} of 4 · ${STEPS[s]}`;
    $("wiz-dots").innerHTML = STEPS.map((_, i) => `<span class="${i === s ? "on" : i < s ? "done" : ""}"></span>`).join("");
    $("wiz-back").hidden = s === 0;
    $("wiz-next").textContent = s === 3 ? "▶ Start the tour" : "Next →";
    clearInterval(wiz.reachT); wiz.reachT = 0;
    const err = wiz.err ? `<p class="small bad" role="alert">${esc(wiz.err)}</p>` : "";
    if (s === 0) {
      b.innerHTML = `<p class="small">Where you stream, and what must never show on it.</p>
        <label class="small">Twitch channel <input type="text" id="wz-tw" value="${esc(wiz.chat.channel)}" placeholder="your_channel" maxlength="40" spellcheck="false" autocomplete="off"></label>
        <label class="small">YouTube @handle or live link <input type="text" id="wz-yt" value="${esc(wiz.chat.youtube)}" placeholder="@yourchannel" maxlength="200" spellcheck="false" autocomplete="off"></label>
        <label class="small">Chat box link (optional: a StreamElements / Streamlabs chat widget instead of RetroDuck's own)
          <input type="url" id="wz-chat" class="mono" value="${esc(wiz.chatUrl)}" placeholder="https://…" spellcheck="false" autocomplete="off"></label>
        <label class="small">🛡 Blocked words (one per line). A player or chatter name with one of these shows as “Player 2” etc. on stream, and chat lines with them are hidden.
          <textarea id="wz-block" class="mono" rows="5" maxlength="3200" spellcheck="false">${esc(wiz.blocked)}</textarea></label>
        <div class="row"><input type="text" id="wz-name" placeholder="Try a name" maxlength="40" spellcheck="false" autocomplete="off" aria-label="Try a player name">
          <button type="button" class="small" id="wz-try">Test it</button></div>
        <p class="small" id="wz-try-out" aria-live="polite">${esc(wiz.test)}</p>${err}`;
      $("wz-try").addEventListener("click", async () => {
        try { await wizSafety(); const r = await post("/api/overlay/namecheck", { name: $("wz-name").value });
          wiz.test = r.blocked ? `🛡 Blocked: the stream shows “${r.shown}”.` : `✅ Fine: the stream shows “${r.shown}”.`; } catch (e) { wiz.test = e.message; }
        $("wz-try-out").textContent = wiz.test;
      });
    } else if (s === 1) {
      const r = wiz.reach;
      b.innerHTML = `<p class="small">The join QR has to open on a viewer's phone, out on the internet. RetroDuck only ever puts your <b>public</b> address in it (never your home network's).</p>
        <div id="wz-reach" class="st-reach ${!r ? "" : r.verified ? "ok" : r.mode === "local" ? "local" : "warn"}" aria-live="polite">${!r ? "Checking…"
          : r.verified ? `<b>✅ QR Verified Reachable</b><span>Your hub answered from its public address${r.source === "tunnel" ? " (🌍 Internet link)" : ""}. Phones can join.</span>`
          : r.mode === "local" ? `<b>📴 Offline / Local Mode</b><span>The QR will connect when a tunnel or public address is active: turn on ☰ › 🌍 Internet link on the hub (or set PUBLIC_URL). Until then no QR shows, and that's fine for a couch session.</span>`
          : `<b>⚠ Not reachable yet</b><span>${esc(r.why || "The public address didn't answer.")}</span>`}</div>
        <p class="small muted">This checks again every few seconds: turn the Internet link on in another tab and watch it change.</p>
        <button type="button" class="small" id="wz-recheck">⟳ Check now</button>${err}`;
      const poll = async () => { try { wiz.reach = await api("/api/overlay/reach"); } catch { wiz.reach = { mode: "local", verified: false }; } if (wiz?.step === 1 && $("wiz").open) wizReach(); };
      if (!r) poll();
      wiz.reachT = setInterval(() => { if (!document.hidden) poll(); }, 4000);
      $("wz-recheck").addEventListener("click", poll);
    } else if (s === 2) {
      const q = wiz.qr, rad = (v, t, d) => `<label class="chip"><input type="radio" name="wz-mode" value="${v}"${q.mode === v ? " checked" : ""}> <span><b>${t}</b><br><span class="muted">${d}</span></span></label>`;
      const corner = c => `<button type="button" class="st-corner c-${c}" data-c="${c}" aria-pressed="${q.corner === c}" aria-label="${{ tl: "Top left", tr: "Top right", bl: "Bottom left", br: "Bottom right" }[c]}">🔳</button>`;
      b.innerHTML = `<label class="check small"><input type="checkbox" id="wz-qr"${q.on ? " checked" : ""}> Show a join QR on stream</label>
        <div class="st-wiz-modes">${rad("lobby", "Lobby only", "Big while seats are open, gone when the game starts.")}${rad("persist", "Persistent", "Also in game: shrinks to a small badge in the safe corner, hides when every seat is taken, comes back when one opens.")}</div>
        <p class="small"><b>Safe corner</b> (you can drag it anywhere later; it never sits on the game picture):</p>
        <div class="st-corners">${["tl", "tr", "bl", "br"].map(corner).join("")}<span class="st-corners-game">game</span></div>${err}`;
      $("wz-qr").addEventListener("change", e => { q.on = e.target.checked; });
      b.querySelectorAll('input[name="wz-mode"]').forEach(r => r.addEventListener("change", () => { q.mode = r.value; }));
      b.querySelectorAll(".st-corner").forEach(n => n.addEventListener("click", () => { q.corner = n.dataset.c; wizPaint(); }));
    } else {
      b.innerHTML = `<p>Three quick cards show where things live: scenes, the look, and the QR. After the last one, <b>💾 Save My First Overlay</b> makes it live.</p>
        <p class="small muted">OBS and second PCs only ever show what you've pushed live, so trying things out here is safe.</p>${err}`;
    }
  }
  function wizReach() {                        // repaint step 2 only (keeps focus out of the way)
    const keep = wiz.err; wiz.err = ""; const t = wiz.reachT; wiz.reachT = 0;
    const was = document.activeElement?.id; clearInterval(t);
    wizPaint(); wiz.err = keep; if (was && $(was)) $(was).focus();
  }
  // step 1's choices go to the hub at once (chat settings are their own; the layout waits for the final Save)
  async function wizSafety() {
    const tw = $("wz-tw").value.trim(), yt = $("wz-yt").value.trim(), ch = $("wz-chat").value.trim();
    if (tw && !/^#?[a-z0-9_]{3,25}$/i.test(tw.replace(/^https?:\/\/(www\.)?twitch\.tv\//i, ""))) throw new Error("That isn't a Twitch channel name.");
    if (yt && !(/^@?[A-Za-z0-9._-]{3,30}$/.test(yt) || /^UC[A-Za-z0-9_-]{22}$/.test(yt) || /^(https?:\/\/)?((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(yt))) throw new Error("That isn't a YouTube @handle, channel or video link.");
    if (ch && !webOk(ch)) throw new Error("The chat box link must be a public https:// link.");
    wiz.blocked = $("wz-block").value;
    const words = wiz.blocked.split(/\n/).map(w => w.trim()).filter(Boolean).slice(0, 100);
    if (tw !== wiz.chat.channel) wiz.chat = await post("/api/streamchat", { channel: tw });
    if (yt !== wiz.chat.youtube) wiz.chat = await post("/api/streamchat", { youtube: yt });
    wiz.chat = await post("/api/streamchat", { blocked: words });
    wiz.chatUrl = ch;
  }
  function wizApply() {                        // the wizard's layout choices, into the (unsaved) layout
    const h = hudOf(), q = wiz.qr;
    if (!isCustom()) { h.qr = q.on; h.qrMode = q.mode; h.qrCorner = q.corner; }
    if (wiz.chatUrl) {
      const w = (cfg.webs || []).find(x => x.kind === "chat" && x.url) || (cfg.webs || []).find(x => !x.url);
      if (w && w.url !== wiz.chatUrl) Object.assign(w, { url: wiz.chatUrl, kind: "chat", on: true, x: 1460, y: 140, w: 420, h: 620 });
      h.chatbox = false;                       // their widget replaces RetroDuck's own chat box
    }
    dirty = true; pv(); render();
  }
  $("wiz-next").addEventListener("click", async () => {
    wiz.err = "";
    try {
      if (wiz.step === 0) await wizSafety();
      if (wiz.step === 3) { wizApply(); $("wiz").close(); return tour(0); }
      wiz.step++; wizPaint();
    } catch (e) { wiz.err = e.message; wizPaint(); }
  });
  $("wiz-back").addEventListener("click", () => { wiz.err = ""; wiz.step = Math.max(0, wiz.step - 1); wizPaint(); });
  $("wiz-skip").addEventListener("click", async () => {
    $("wiz").close(); cfg.onboarded = true;
    try { cfg = (await post("/api/overlay/custom", cfg)).custom; dirty = false; pv(); render(); toast("Setup skipped: ❓ (top bar) has the basics, and Profile › ↺ runs it again.", { ms: 6000 }); } catch (e) { msg(e.message, true); }
  });
  $("wiz").addEventListener("close", () => { if (wiz) { clearInterval(wiz.reachT); wiz.reachT = 0; } });

  // the tour: a spotlight over one part of the Studio at a time, with a card next to it
  const TOUR = [
    { at: () => $("scenes"), t: "🎬 Scenes", d: "A ready scene sets the whole layout in one click (Game night, Shuffle, Speedrun…), or 🎨 Custom for free boxes. 🎬 Switch scenes by itself adds the lobby card between games. Seat rotation and shuffle are set on the lobby's Match card." },
    { at: () => { const d = $("theme").closest("details"); d.open = true; return d; }, t: "🎨 Themes + 🖼 bezels", d: "Pick a theme (colors, borders, font). The Bezel Project art goes around the game by itself (🎮 Game picture › Bezel); a game without art gets a clean CRT frame." },
    { at: () => { setMode("edit"); return document.querySelector(".st-box.qr") || $("sm-opts"); }, t: "🔳 Your join QR", d: "Drag it on the stage (it snaps to corners), pull its corner to resize, or use the Size slider in Streamer Mode. ⊕ Center / ↺ Reset put it back." },
  ];
  function tour(i) {
    const spot = $("spot"), card = $("spot-card");
    if (i >= TOUR.length) { spot.hidden = true; return; }
    const step = TOUR[i], target = step.at();
    target?.scrollIntoView?.({ block: "nearest" });
    spot.hidden = false;
    let hole = spot.querySelector(".st-spot-hole"); if (!hole) { hole = el("div", "st-spot-hole"); spot.prepend(hole); }
    const r = target?.getBoundingClientRect() || { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0, right: innerWidth / 2, bottom: innerHeight / 2 };
    Object.assign(hole.style, { left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
    const last = i === TOUR.length - 1;
    card.innerHTML = `<span class="small muted">${i + 1} / ${TOUR.length}</span><h3>${esc(step.t)}</h3><p class="small">${esc(step.d)}</p>
      <div class="row"><button type="button" class="small ghost" data-t="back"${i ? "" : " hidden"}>← Back</button><span class="spacer"></span>
      <button type="button" class="small primary" data-t="next">${last ? "💾 Save My First Overlay" : "Next →"}</button></div>`;
    const cw = 340, left = r.left - cw - 18 > 10 ? r.left - cw - 18 : Math.min(innerWidth - cw - 10, r.right + 18);
    Object.assign(card.style, { left: Math.max(10, left) + "px", top: Math.max(60, Math.min(innerHeight - 260, r.top)) + "px", width: cw + "px" });
    card.querySelector('[data-t="back"]').onclick = () => tour(i - 1);
    card.querySelector('[data-t="next"]').onclick = async () => {
      if (!last) return tour(i + 1);
      spot.hidden = true; cfg.onboarded = true;
      await saveNow("💾 Your first overlay is live: OBS shows it now.");
    };
    card.querySelector('[data-t="next"]').focus();
  }

  // ---- redraw
  function live() { applyLook(); game(); cams(); webs(); boxes(); }      // cheap: no panel rebuild (sliders / drags)
  function render() { fit(); live(); hud(); lists(); }
  // 🔴 Program vs ✏ Preview: edits stay on this screen (preview) until 🚀 Push to live; OBS and second PCs only ever
  // show the pushed layout, so viewers never see a box being dragged.
  function pv() {
    $("b-save").textContent = dirty ? "🚀 Push to live*" : "🚀 Push to live";
    const b = $("pv-state"); b.textContent = dirty ? "✏ PREVIEW: not live yet" : "🔴 LIVE = this layout"; b.className = "st-pv " + (dirty ? "pv-edit" : "pv-live");
  }
  function changed() { dirty = true; pv(); render(); }

  // ---- mode: Edit (boxes, bar, panel) / Play (locked, nothing but the stream). F8 switches.
  function setMode(m) {
    mode = owner && !TRANSPARENT ? m : "play";
    document.body.classList.toggle("play", mode === "play");
    $("bar").hidden = mode !== "edit"; $("panel").hidden = mode !== "edit" || $("b-panel").getAttribute("aria-expanded") === "false";
    $("hint").hidden = !owner || TRANSPARENT || mode === "edit";
    $("diag").hidden = mode !== "edit"; if (mode === "edit") diag();
    $("b-mode").textContent = mode === "edit" ? "🔓 Edit mode (F8)" : "🔒 Play mode";
    fit();
  }
  addEventListener("keydown", e => { if (e.key === "F8" && owner && !TRANSPARENT) { e.preventDefault(); setMode(mode === "edit" ? "play" : "edit"); } });
  $("b-mode").addEventListener("click", () => setMode(mode === "edit" ? "play" : "edit"));
  $("b-panel").addEventListener("click", () => { const open = $("b-panel").getAttribute("aria-expanded") !== "true"; $("b-panel").setAttribute("aria-expanded", String(open)); $("panel").hidden = !open; fit(); });
  $("b-full").addEventListener("click", () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {}); });
  document.querySelectorAll("[data-mock]").forEach(b => b.addEventListener("click", () => { mock = b.dataset.mock; hud(); toast(mock ? "Preview: sample players (not live)." : "Back to the live lobby."); }));
  // 🧪 Simulate a game switch on this screen only: lobby card -> loading -> in game -> intermission (~14 s)
  $("b-sim").addEventListener("click", () => {
    let ok = false; try { ok = !!$("hud").contentWindow?.RD_DIRECTOR_SIM?.(); } catch {}
    toast(ok ? "Simulating: lobby → loading → in game → intermission (this screen only)." : "The overlay is still loading: try again in a second.", { kind: ok ? "ok" : "bad" });
  });

  // ---- 📡 diagnostics footer (owner, edit mode): the second-PC broadcast as that PC sees it, every 5 s
  const SRC_TEXT = { hub: "🎮 your hosted lobby", "hub-off": "⚠ no lobby hosted on this PC", window: "🪟 the window picked here",
    "window-off": "⚠ the Studio isn't sending (reopen it)", none: "no game picture" };
  const DIR_TEXT = { lobby: "Lobby", loading: "Loading", game: "In game", inter: "Intermission", off: "Fixed" };
  async function diag() {
    if (!owner || TRANSPARENT || mode !== "edit") return;
    let i; try { i = await api("/api/overlay/live"); } catch { return; }
    const box = $("diag"); box.hidden = false;
    if (!i.on) { box.textContent = "📡 Second-PC output: off (Panel › 📡 Second PC)"; return; }
    const c = i.clients.find(x => x.video && x.stats) || i.clients.find(x => x.video) || i.clients[0];
    const parts = [`📡 Second PC: ${i.clients.length ? `${i.clients.length} connected` : "nobody connected"}`, `Video from ${SRC_TEXT[i.source] || i.source}`];
    if (c?.stats) {
      const s = c.stats;
      parts.push(`Peer: connected (${s.net === "lan" ? "LAN" : s.net === "relay" ? "relay ⚠" : "direct"})`,
        s.w ? `Video ${s.w}×${s.h} ${s.fps} fps ${(s.kbps / 1000).toFixed(1)} Mbps` : "Video: waiting for frames",
        `Audio: ${s.audio ? "✔" : "—"}`, `Scene: ${DIR_TEXT[s.dir] || "Fixed"}`);
    } else if (c?.video) parts.push(c.feed ? "Peer: connecting…" : "Peer: waiting for a source");
    else if (c) parts.push(`Video: off here (max ${i.videoMax} second PCs with video)`);
    parts.push(i.game ? `Bezel: ${i.game} (${i.bezel === "game" ? "game art" : i.bezel === "console" ? "console art" : "none yet"})` : "Bezel: no game yet");
    box.textContent = parts.join(" · ");
  }
  setInterval(() => { if (!document.hidden) diag(); }, 5000);
  $("b-alert").addEventListener("click", mockAlert);

  // ---- 🎮 controllers this page can see (they also reach an emulator with background input on)
  const padList = () => { const p = [...(navigator.getGamepads?.() || [])].filter(Boolean); $("pads").textContent = p.length ? p.map(x => `P${x.index + 1}: ${x.id.replace(/\(.*?\)/g, "").trim().slice(0, 40)}`).join(" · ") : "none yet (press a button)"; };
  addEventListener("gamepadconnected", padList); addEventListener("gamepaddisconnected", padList);

  // ---- profile: export / import (.json) and save
  $("b-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ format: "retroduck-studio", version: 1, schemaVersion: cfg.schemaVersion, layout: cfg }, null, 1)], { type: "application/json" });
    const a = el("a"); a.href = URL.createObjectURL(blob); a.download = "retroduck-studio.json"; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $("b-import").addEventListener("click", () => { $("f-import").value = ""; $("f-import").click(); });
  $("f-import").addEventListener("change", async () => {
    const f = $("f-import").files[0]; if (!f) return;
    if (f.size > 64 * 1024) return msg("That file is too big for a Studio profile.", true);
    try {
      const j = JSON.parse(await f.text()), l = j?.layout || j;
      if (!l?.widgets || !l?.studio) throw new Error("not a Studio profile");
      // positions, look, scene, cameras and widget links; the hub checks every value again on Save. PNG pictures aren't in a profile.
      cfg = { ...cfg, widgets: { ...cfg.widgets, ...l.widgets }, studio: { ...cfg.studio, ...l.studio }, webs: Array.isArray(l.webs) ? l.webs.filter(w => !w?.url || webOk(w.url)) : cfg.webs };
      msg(""); toast("Profile loaded: check it, then Save.", { kind: "ok" }); changed();
    } catch (e) { msg("Couldn't read that profile: " + e.message, true); }
  });
  async function saveNow(okText) {
    try {
      cfg = (await post("/api/overlay/custom", cfg)).custom; dirty = false; pv(); msg("");
      if (webOrigins(cfg).some(o => !loadOrigins.includes(o))) { toast("Saved. Reloading to load the new widget site…", { kind: "ok" }); setTimeout(() => location.reload(), 700); return; }
      toast(okText || "Live: OBS, the overlay and second PCs show it now.", { kind: "ok" }); render();
    } catch (e) { msg(e.message, true); }
  }
  $("b-save").addEventListener("click", () => saveNow());
  addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

  // ---- live data: the saved layout over the overlay's event stream (works in OBS, where nobody is signed in)
  // Reconnects with backoff (1 s, 2 s, 4 s … 30 s). After 5 s without the hub the page goes see-through (or shows
  // "Be right back", Studio › 📡 Second PC), so OBS never shows an error on stream; it comes back by itself.
  let wait = 1000, offT = 0;
  function hostOff(off) {
    clearTimeout(offT); offT = 0;
    if (!off) { document.body.classList.remove("host-off"); $("offline").hidden = true; return; }
    offT = setTimeout(() => { document.body.classList.add("host-off"); $("offline").hidden = cfg?.studio?.offline !== "badge"; }, 5000);
  }
  // 📡 the Studio as a broadcast source: second PCs' pages ask (via the hub) for the emulator window picked here, and
  // this page sends it to each over its own WebRTC peer (public/obs-feed.js, the same sender a hosted lobby uses).
  const srcOn = () => owner && !TRANSPARENT && !LIVE;
  let feedApi = null; const srcH = {};
  const srcSock = {
    send: m => fetch(`/overlay/src-signal?key=${encodeURIComponent(key)}`, { method: "POST", cache: "no-store",
      headers: { "Content-Type": "application/json", "X-Retro-Hub": "overlay" }, body: JSON.stringify(m) }).catch(() => {}),
    on: (t, fn) => { srcH[t] = fn; },
  };
  // the sender code loads only when a second PC first asks (signed-in owner pages only: OBS pages never need it)
  const loadFeed = () => loadFeed.p || (loadFeed.p = new Promise(res => { const s = document.createElement("script"); s.src = "/obs-feed.js"; s.onload = s.onerror = res; document.head.append(s); }));
  async function onSrcMsg(m) {
    await loadFeed();
    if (!feedApi && window.RH?.ObsFeed) feedApi = window.RH.ObsFeed.attach({ sock: srcSock, tracks: () => gameStream ? gameStream.getTracks() : [], ice: [] });
    srcH[m?.t]?.(m);
  }
  function connect() {
    const es = new EventSource(`/overlay/events?key=${encodeURIComponent(key)}&qr=1&video=0${srcOn() ? "&src=1" : ""}`);
    es.addEventListener("src", e => { try { onSrcMsg(JSON.parse(e.data)); } catch {} });
    es.addEventListener("open", () => { wait = 1000; hostOff(false); });
    es.addEventListener("reload", () => { if (!dirty) location.reload(); });
    es.addEventListener("error", () => {
      if (!document.body.classList.contains("host-off") && !offT) hostOff(true);
      if (es.readyState === EventSource.CLOSED) { setTimeout(connect, wait); wait = Math.min(30000, wait * 2); }
    });
    es.addEventListener("state", e => {
      let d = null; try { d = JSON.parse(e.data); } catch { return; }
      hostOff(false);
      if (!d?.custom?.studio || dirty) return;
      if (typeof d.forceQr === "boolean") link.forceQr = d.forceQr;
      const first = !cfg, same = cfg && JSON.stringify(cfg) === JSON.stringify(d.custom);
      if (same) return;          // keep the same object: the panel's controls point into it
      cfg = d.custom;
      if (!loadOrigins) loadOrigins = webOrigins(cfg);
      else if (webOrigins(cfg).some(o => !loadOrigins.includes(o))) return location.reload();
      render();
      if (first) start();
    });
  }
  function start() {      // cameras that were in use last time (the browser remembers the permission for this address)
    if (TRANSPARENT) return;
    for (const c of cfg.studio.cams) if (c.on && camDev[c.slot]) startCam(c.slot);
  }

  (async () => {
    if (!LIVE) try { link = await api("/api/overlay/link"); if (link?.key) { owner = true; key = key || link.key; } } catch {}
    if (!key) { document.body.classList.remove("play"); $("panel").hidden = false; $("bar").hidden = true; msg("The OBS overlay is set up by the hub's owner, on the hub's own computer (open it from the hub as http://localhost), or with the full Studio link and its key.", true); return; }
    if (owner && !TRANSPARENT) {
      try {
        [cfg, saved] = await Promise.all([api("/api/overlay/custom").then(j => j.custom), api("/api/overlay/saved").then(j => j.saved).catch(() => [])]);
        loadOrigins = webOrigins(cfg);
        render(); start();
      } catch (e) { msg(e.message, true); }
      setMode("edit"); padList(); pv();
      if (cfg && cfg.onboarded !== true) wizOpen();         // 🦆 first run (or after ↺ Reset): the setup wizard
    } else setMode("play");
    connect();
  })();
})();
