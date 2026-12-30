// 🎨 Streamer Mode overlay customizer (owner, on the hub's own computer): place the join QR, the seat bar, the
// controller display and the game picture on a 1920x1080 canvas, add up to 3 PNG layers, preview the three lobby
// states, then Save (POST /api/overlay/custom): every OBS overlay using preset=custom updates live.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const toast = (t, o) => (window.RH?.UI?.toast ? window.RH.UI.toast(t, o) : alert(t));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const NAMES = { qr: "🔳 Join QR", seats: "🪑 Seat bar", inputs: "🎮 Controllers", game: "🎬 Game picture" };
  const GRID = 10;
  let cfg = null, link = null, sel = null, dirty = false, mock = "waiting", pvT = 0;
  const api = (url, opts = {}) => fetch(url, { cache: "no-store", ...opts }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`); return j; });
  const post = (url, body) => api(url, { method: "POST", headers: { "X-Retro-Hub": "overlay", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const snap = v => Math.round(v / GRID) * GRID;
  const msg = (text, bad) => { $("oc-msg").hidden = !text; $("oc-msg").textContent = text || ""; $("oc-msg").className = "msg" + (bad ? " error" : ""); };

  // ---- preview: the real overlay (demo data, this layout, the chosen state), scaled into the stage
  function preview() {
    clearTimeout(pvT);
    pvT = setTimeout(() => {
      const p = new URLSearchParams({ demo: "1", preset: "custom", mock, demotoast: "0", layoutjson: JSON.stringify(cfg), ...(link?.key ? { key: link.key } : {}) });   // key: so the preview shows the PNG layers
      $("oc-preview").src = `/overlay?${p}`;
    }, 250);
  }
  function scale() { const w = $("oc-stage").clientWidth / 1920; $("oc-preview").style.transform = `scale(${w})`; return w; }
  new ResizeObserver(() => { scale(); boxes(); }).observe($("oc-stage"));

  // ---- the boxes
  const items = () => [...Object.keys(NAMES).map(k => ({ key: k, label: NAMES[k], b: cfg.widgets[k] })),
    ...cfg.pngs.filter(p => p.v).map(p => ({ key: "png" + p.slot, label: `🖼 PNG ${p.slot}`, b: p, png: true })),
    ...(cfg.webs || []).filter(w => w.url).map(w => ({ key: "web" + w.slot, label: `🌐 Web ${w.slot}`, b: w, png: true }))];
  function boxes() {
    if (!cfg) return;
    const s = scale(), wrap = $("oc-boxes");
    wrap.replaceChildren();
    for (const it of items()) {
      if (!it.b.on) continue;
      const d = el("div", "oc-box" + (it.png ? " png" : "") + (sel === it.key ? " sel" : ""), it.label);
      Object.assign(d.style, { left: it.b.x * s + "px", top: it.b.y * s + "px", width: it.b.w * s + "px", height: it.b.h * s + "px" });
      const grip = el("span", "oc-grip"); d.append(grip);
      d.addEventListener("pointerdown", e => drag(e, it, e.target === grip));
      wrap.append(d);
    }
  }
  function drag(e, it, resize) {
    e.preventDefault(); sel = it.key;
    const s = scale(), sx = e.clientX, sy = e.clientY, b0 = { ...it.b };
    const node = e.currentTarget; try { node.setPointerCapture(e.pointerId); } catch {}
    const move = ev => {
      const dx = (ev.clientX - sx) / s, dy = (ev.clientY - sy) / s;
      if (resize) { it.b.w = Math.max(40, snap(b0.w + dx)); it.b.h = Math.max(40, snap(b0.h + dy)); }
      else { it.b.x = Math.max(-200, Math.min(1920 - 40, snap(b0.x + dx))); it.b.y = Math.max(-200, Math.min(1080 - 40, snap(b0.y + dy))); }
      Object.assign(node.style, { left: it.b.x * s + "px", top: it.b.y * s + "px", width: it.b.w * s + "px", height: it.b.h * s + "px" });
    };
    // Followed on the whole window, so a fast drag that leaves the box (or a pointer that can't be captured) still works.
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); changed(); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  }
  function changed() { dirty = true; $("oc-save").textContent = "💾 Save*"; boxes(); lists(); preview(); }

  // ---- the side lists (exact numbers, on/off, PNG upload / opacity / layer)
  function numRow(b) {
    const r = el("div", "row");
    for (const k of ["x", "y", "w", "h"]) {
      const l = el("label", "small"); l.append(k.toUpperCase() + " ");
      const i = el("input"); i.type = "number"; i.step = GRID; i.value = b[k];
      i.addEventListener("change", () => { const v = Number(i.value); if (Number.isFinite(v)) { b[k] = k === "w" || k === "h" ? Math.max(40, v) : v; changed(); } });
      l.append(i); r.append(l);
    }
    return r;
  }
  function onBox(b) { const l = el("label", "check"); const c = el("input"); c.type = "checkbox"; c.checked = b.on; c.addEventListener("change", () => { b.on = c.checked; changed(); }); l.append(c, " Show"); return l; }
  function lists() {
    const w = $("oc-widgets"); w.replaceChildren();
    for (const [k, label] of Object.entries(NAMES)) {
      const li = el("li"), head = el("div", "row"); head.append(el("b", "grow", label), onBox(cfg.widgets[k]));
      li.append(head, numRow(cfg.widgets[k])); w.append(li);
    }
    const pl = $("oc-pngs"); pl.replaceChildren();
    for (const p of cfg.pngs) {
      const li = el("li"), head = el("div", "row");
      head.append(el("b", "grow", `PNG ${p.slot}` + (p.v ? "" : " (empty)")));
      const up = el("button", "small", p.v ? "Replace" : "⬆ Upload"); up.type = "button"; up.addEventListener("click", () => pick(p.slot));
      head.append(up);
      if (p.v) {
        const rm = el("button", "small ghost", "Remove"); rm.type = "button";
        rm.addEventListener("click", async () => { try { cfg = merge((await api(`/api/overlay/png?slot=${p.slot}&remove=1`, { method: "POST", headers: { "X-Retro-Hub": "overlay" } })).custom); render(); } catch (e) { msg(e.message, true); } });
        head.append(onBox(p), rm);
      }
      li.append(head);
      if (p.v) {
        li.append(numRow(p));
        const r = el("div", "row small");
        const op = el("input"); op.type = "range"; op.min = 0; op.max = 100; op.value = p.opacity; op.addEventListener("change", () => { p.opacity = Number(op.value); changed(); });
        const z = el("select"); for (let i = 0; i <= 9; i++) { const o = el("option", "", String(i)); o.value = i; if (i === p.z) o.selected = true; z.append(o); }
        z.addEventListener("change", () => { p.z = Number(z.value); changed(); });
        const lo = el("label"); lo.append("Opacity ", op); const lz = el("label"); lz.append("Layer ", z);
        r.append(lo, lz); li.append(r);
      }
      pl.append(li);
    }
    const wl = $("oc-webs"); wl.replaceChildren();
    for (const w of cfg.webs || []) {
      const li = el("li"), head = el("div", "row");
      head.append(el("b", "grow", `Web layer ${w.slot}` + (w.url ? "" : " (empty)")));
      if (w.url) {
        const rm = el("button", "small ghost", "Remove"); rm.type = "button";
        rm.addEventListener("click", () => { w.url = ""; changed(); });
        head.append(onBox(w), rm);
      }
      const u = el("input"); u.type = "url"; u.className = "mono grow"; u.placeholder = "https://… widget link"; u.value = w.url || "";
      u.spellcheck = false; u.setAttribute("aria-label", `Web layer ${w.slot} link`);
      u.addEventListener("change", () => {
        const v = u.value.trim();
        if (v && !webOk(v)) return msg("Use a public https:// link (no IP addresses, localhost or home-network names).", true);
        msg(""); w.url = v; if (v) w.on = true; changed();
      });
      const r0 = el("div", "row"); r0.append(u);
      li.append(head, r0);
      if (w.url) {
        li.append(numRow(w));
        const r = el("div", "row small");
        const op = el("input"); op.type = "range"; op.min = 0; op.max = 100; op.value = w.opacity; op.addEventListener("change", () => { w.opacity = Number(op.value); changed(); });
        const z = el("select"); for (let i = 0; i <= 9; i++) { const o = el("option", "", String(i)); o.value = i; if (i === w.z) o.selected = true; z.append(o); }
        z.addEventListener("change", () => { w.z = Number(z.value); changed(); });
        const lo = el("label"); lo.append("Opacity ", op); const lz = el("label"); lz.append("Layer ", z);
        r.append(lo, lz); li.append(r);
      }
      wl.append(li);
    }
  }
  // Same rule as the hub's (ovWebUrl): https, no user:password, a public dotted host name.
  function webOk(v) {
    let x; try { x = new URL(v); } catch { return false; }
    const h = x.hostname.toLowerCase();
    return x.protocol === "https:" && !x.username && !x.password && h.includes(".") && !/^[\d.]+$/.test(h) && !h.includes(":") && !h.startsWith("[")
      && !/(^|\.)(localhost|local|lan|home|internal|intranet|corp|home\.arpa|localdomain)$/.test(h);
  }
  // Keep unsaved box positions when the server sends back a new config (after an upload).
  const merge = fresh => { if (cfg) { for (const k of Object.keys(NAMES)) fresh.widgets[k] = cfg.widgets[k]; if (cfg.webs) fresh.webs = cfg.webs; } return fresh; };
  let pickSlot = 0;
  function pick(slot) { pickSlot = slot; $("oc-file").value = ""; $("oc-file").click(); }
  $("oc-file").addEventListener("change", async () => {
    const f = $("oc-file").files[0]; if (!f || !pickSlot) return;
    if (f.type !== "image/png" || f.size > 2 * 1024 * 1024) return msg("Pick a PNG image of 2 MB at most.", true);
    try {
      const j = await api(`/api/overlay/png?slot=${pickSlot}`, { method: "POST", headers: { "X-Retro-Hub": "overlay", "Content-Type": "image/png" }, body: f });
      cfg = merge(j.custom); msg(""); toast(`PNG ${pickSlot} added: drag it into place, then Save.`, { kind: "ok" }); render();
    } catch (e) { msg(e.message, true); }
  });

  function render() { boxes(); lists(); preview(); }
  document.querySelectorAll('input[name="oc-mock"]').forEach(r => r.addEventListener("change", () => { mock = r.value; preview(); }));
  $("oc-save").addEventListener("click", async () => {
    try { cfg = (await post("/api/overlay/custom", cfg)).custom; dirty = false; $("oc-save").textContent = "💾 Save"; toast("Saved: OBS shows it now.", { kind: "ok" }); render(); }
    catch (e) { msg(e.message, true); }
  });
  $("oc-copy").addEventListener("click", () => window.RH?.UI?.copy ? window.RH.UI.copy($("oc-url").value, "Copied.") : navigator.clipboard?.writeText($("oc-url").value));
  window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

  (async () => {
    try {
      link = await api("/api/overlay/link");
      if (!link.key) throw new Error("The overlay customizer is for the hub's owner, on the hub's own computer (open it as http://localhost).");
      cfg = (await api("/api/overlay/custom")).custom;
    } catch (e) { msg(e.message, true); $("oc-save").disabled = true; return; }
    $("oc-url").value = `${location.origin}/overlay?key=${link.key}&preset=custom`;
    render();
  })();
})();
