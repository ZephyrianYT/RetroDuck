// 📺 OBS overlay (owner, on the hub's own computer): the hub's "OBS overlay" buttons open the 🎬 Overlay Studio
// (/overlay/studio, public/obs-studio.js), which holds everything that used to be in this dialog: scenes and saved
// layouts, the Browser Source / dock / pop-out links, Streamer Mode QR + chat bot, the speedrun timer and chat on stream
// (moved 2026-12-06). Left here, on every hub page: the 📌 overlay PiP (turned on from the Studio) and sending the
// hub's theme colors to the overlay.
(function () {
  "use strict";
  const { toast } = window.RH.UI;
  let link = null;
  const st = { pipOpen: false, pipQuery: "", pipX: -1, pipY: -1, pipW: 560, pipH: 380, pipScale: 1 };
  const load = () => { try { Object.assign(st, JSON.parse(localStorage.getItem("rh-obs") || "{}")); } catch {} };
  load();
  // Merge into what's there: the Studio keeps its pop-out settings in the same entry.
  const save = () => { try { localStorage.setItem("rh-obs", JSON.stringify({ ...JSON.parse(localStorage.getItem("rh-obs") || "{}"), ...st })); } catch {} };
  const api = (url, body) => fetch(url, body ? { method: "POST", headers: { "X-Retro-Hub": "overlay", "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`); return j; });

  // One Studio tab: a second click brings the same tab back instead of opening another.
  function open() {
    const w = window.open("/overlay/studio", "rh-overlay-studio");
    if (!w) { location.href = "/overlay/studio"; return; }
    try { w.focus(); } catch {}
  }

// Shown to the owner on the hub's own computer only (the API answers 403 to anyone else).
  async function init() {
    const btns = document.querySelectorAll("[data-open-obs]");
    if (!btns.length) return;
    const ok = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && await fetch("/api/overlay/link", { cache: "no-store" }).then(r => r.ok ? r.json() : {}).then(j => !!j.key).catch(() => false);
    btns.forEach(b => { b.hidden = !ok; b.addEventListener("click", open); });
    // the Studio turns the PiP on / off (or changes what it shows) through this browser's rh-obs entry
    if (ok) addEventListener("storage", async e => {
      if (e.key !== "rh-obs") return;
      load();
      if (st.pipOpen && !link) { try { link = await api("/api/overlay/link"); } catch {} }
      if (st.pipOpen && link?.key) pipOpen(); else if (!st.pipOpen && pip) { pip.el.remove(); pip = null; }
    });
    if (ok && st.pipOpen) {
      try { link = await api("/api/overlay/link"); } catch {}
      if (link && link.key) pipOpen();
    }
  }
  // 📌 Overlay PiP: the overlay inside the hub page itself, for one-monitor streamers who capture their screen
  // (community request: a PiP in the main RetroDuck page, without showing anything sensitive). The frame takes no
  // clicks (they go to the hub under it); its toolbar shows only while the mouse is over it. It never shows the room
  // code, and its 🙈 button is the same "Hide the code, invite link and passwords on my screen" switch as in the
  // lobby. Position, size and open/closed are kept in this browser (rh-obs), so it comes back after a reload.
  let pip = null;
  const Settings = window.RH.UI.Settings;
  const safeOn = () => !!(Settings && Settings.get("streamerSafe"));
  function setSafe(on) {
    if (Settings) Settings.set("streamerSafe", on);
    document.body.classList.toggle("streamer-safe", on);
    const cb = document.getElementById("st-safe"); if (cb) cb.checked = on;
    if (pip) { const b = pip.el.querySelector("[data-pip=safe]"); b.setAttribute("aria-pressed", String(on)); b.textContent = on ? "🙈 Codes hidden" : "👁 Codes shown"; }
  }
  // What the PiP shows comes from the Studio (pipQuery: the scene's options); never a room code, game or layout.
  function pipParams() {
    const p = new URLSearchParams(st.pipQuery || "");
    for (const k of ["key", "layout", "pos", "aspect", "cam", "chat", "audio", "bezel", "look", "code", "popout", "webs", "studio", "preset", "demo"]) p.delete(k);
    p.set("key", link.key); p.set("video", "0"); p.set("pip", "1");
    if (st.pipScale !== 1) p.set("scale", String(st.pipScale));
    return p.toString();
  }
  function pipPlace() {
    if (!pip) return;
    const el = pip.el, vw = innerWidth, vh = innerHeight;
    const w = Math.max(260, Math.min(vw - 8, st.pipW)), h = Math.max(160, Math.min(vh - 8, st.pipH));
    const x = st.pipX < 0 ? vw - w - 16 : st.pipX * vw, y = st.pipY < 0 ? vh - h - 16 : st.pipY * vh;
    el.style.width = w + "px"; el.style.height = h + "px";
    el.style.left = Math.max(0, Math.min(vw - w, x)) + "px"; el.style.top = Math.max(0, Math.min(vh - h, y)) + "px";
  }
  function pipSaveGeo() {
    const r = pip.el.getBoundingClientRect();
    st.pipX = r.left / innerWidth; st.pipY = r.top / innerHeight; st.pipW = Math.round(r.width); st.pipH = Math.round(r.height); save();
  }
  function pipDrag(handle, onMove) {
    handle.addEventListener("pointerdown", e => {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault(); handle.setPointerCapture(e.pointerId);
      const sx = e.clientX, sy = e.clientY, r = pip.el.getBoundingClientRect();
      const mv = ev => onMove(r, ev.clientX - sx, ev.clientY - sy);
      const up = () => { handle.removeEventListener("pointermove", mv); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", up); pipSaveGeo(); };
      handle.addEventListener("pointermove", mv); handle.addEventListener("pointerup", up); handle.addEventListener("pointercancel", up);
    });
  }
  function pipOpen() {
    if (!link || !link.key) return;
    st.pipOpen = true; save();
    if (pip) { pip.frame.src = `/overlay?${pipParams()}`; return; }
    const el = document.createElement("div");
    el.className = "ovpip"; el.setAttribute("role", "group"); el.setAttribute("aria-label", "Overlay picture-in-picture");
    el.innerHTML = `<iframe title="RetroDuck overlay" tabindex="-1" referrerpolicy="no-referrer"></iframe>
      <div class="ovpip-bar" title="Drag to move">
        <span class="ovpip-name">📌 Overlay</span>
        <button type="button" class="small" data-pip="safe" aria-pressed="false" title="Blur the lobby code, invite link and passwords on this screen (for streaming)"></button>
        <button type="button" class="small icon" data-pip="smaller" title="Smaller text" aria-label="Smaller text">A−</button>
        <button type="button" class="small icon" data-pip="bigger" title="Bigger text" aria-label="Bigger text">A+</button>
        <button type="button" class="small icon" data-pip="close" title="Close the overlay window" aria-label="Close the overlay window">✕</button>
      </div>
      <div class="ovpip-resize" title="Drag to resize"></div>`;
    const frame = el.querySelector("iframe"), bar = el.querySelector(".ovpip-bar");
    frame.src = `/overlay?${pipParams()}`;
    // While the pointer rests on the toolbar it stays (no hiding under a click).
    bar.addEventListener("pointerenter", () => { clearTimeout(pip?.hideT); if (pip) pip.onBar = true; });
    bar.addEventListener("pointerleave", () => { if (!pip) return; pip.onBar = false; pip.hideT = setTimeout(() => { if (pip && !pip.onBar) pip.el.classList.remove("show-bar"); }, 2500); });
    (document.fullscreenElement || document.body).appendChild(el);
    pip = { el, frame, hideT: 0 };
    setSafe(safeOn());
    pipPlace();
    pipDrag(el.querySelector(".ovpip-bar"), (r, dx, dy) => {
      el.style.left = Math.max(0, Math.min(innerWidth - r.width, r.left + dx)) + "px";
      el.style.top = Math.max(0, Math.min(innerHeight - r.height, r.top + dy)) + "px";
    });
    pipDrag(el.querySelector(".ovpip-resize"), (r, dx, dy) => {
      el.style.width = Math.max(260, Math.min(innerWidth - r.left, r.width + dx)) + "px";
      el.style.height = Math.max(160, Math.min(innerHeight - r.top, r.height + dy)) + "px";
    });
    el.addEventListener("click", e => {
      const b = e.target.closest("[data-pip]"); if (!b) return;
      const act = b.dataset.pip;
      if (act === "safe") setSafe(!safeOn());
      else if (act === "close") pipClose();
      else {
        st.pipScale = Math.round(Math.max(0.6, Math.min(2.5, st.pipScale + (act === "bigger" ? 0.1 : -0.1))) * 10) / 10;
        save(); frame.src = `/overlay?${pipParams()}`;
      }
    });
  }
  function pipClose() {
    st.pipOpen = false; save();
    if (pip) pip.el.remove();
    pip = null;
  }
  // The toolbar shows only while the mouse is over the window (the frame itself takes no clicks or hover).
  document.addEventListener("pointermove", e => {
    if (!pip) return;
    const r = pip.el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    pip.el.classList.add("show-bar"); clearTimeout(pip.hideT);
    if (!pip.onBar) pip.hideT = setTimeout(() => { if (pip && !pip.onBar) pip.el.classList.remove("show-bar"); }, 2500);
  }, { passive: true });
  addEventListener("resize", pipPlace);
  // Fullscreen shows only the fullscreen element's contents: move the window in and out with it.
  document.addEventListener("fullscreenchange", () => { if (pip) { (document.fullscreenElement || document.body).appendChild(pip.el); pipPlace(); } });

  // 🎨 Send this hub's theme colors to the overlay (OBS's browser has its own storage, so it can't read the hub's
  // theme itself). Owner on the hub's own computer only: the hub answers 403 to anyone else.
  let themeT = 0, themeSent = "";
  function pushTheme() {
    clearTimeout(themeT);
    themeT = setTimeout(() => {
      const cs = getComputedStyle(document.documentElement);
      const hex = v => {
        v = String(v || "").trim();
        if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
        if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + v.slice(1).split("").map(c => c + c).join("").toLowerCase();
        const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/i.exec(v);
        return m ? "#" + m.slice(1, 4).map(n => Math.min(255, +n).toString(16).padStart(2, "0")).join("") : "";
      };
      const t = { bg: hex(cs.getPropertyValue("--bg")), panel: hex(cs.getPropertyValue("--surface")), line: hex(cs.getPropertyValue("--line")),
        text: hex(cs.getPropertyValue("--text")), muted: hex(cs.getPropertyValue("--muted")), accent: hex(cs.getPropertyValue("--accent")),
        onAccent: hex(cs.getPropertyValue("--on-accent")), font: cs.getPropertyValue("--font-head").trim(), radius: parseFloat(cs.getPropertyValue("--radius")) || 0 };
      const j = JSON.stringify(t);
      if (!t.accent || j === themeSent) return;
      themeSent = j;
      api("/api/overlay/theme", t).catch(() => { themeSent = ""; });
    }, 400);
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    window.addEventListener("rh-theme", pushTheme);
    if (document.readyState === "complete") pushTheme(); else window.addEventListener("load", pushTheme);
  }
  window.RH = Object.assign(window.RH || {}, { ObsSetup: { open } });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
