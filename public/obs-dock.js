// 🎛 RetroDuck control dock for OBS (Docks > Custom Browser Docks). Reads the same live state as the overlay
// (/overlay/events, video=0) and sends actions to /overlay/dock/act with the DOCK key (not the overlay key, which can
// only read). Everything is shown with textContent: chat is untrusted text.
(function () {
  "use strict";
  const q = new URLSearchParams(location.search);
  const key = (q.get("key") || "").replace(/[^0-9a-f]/gi, "").slice(0, 64);
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const hms = ms => { const t = Math.max(0, Math.floor(ms)), h = Math.floor(t / 3600e3), m = Math.floor(t / 60e3) % 60, s = Math.floor(t / 1e3) % 60;
    return `${h ? h + ":" + String(m).padStart(2, "0") : m}:${String(s).padStart(2, "0")}.${String(Math.floor(t / 10) % 100).padStart(2, "0")}`; };
  const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  let st = null, fxList = [], msgT = 0;

  function msg(text, bad) {
    const m = $("d-msg"); m.textContent = text; m.className = "msg" + (bad ? " bad" : ""); m.hidden = false;
    clearTimeout(msgT); msgT = setTimeout(() => { m.hidden = true; }, 3500);
  }
  async function act(a, extra) {
    try {
      const r = await fetch(`/overlay/dock/act?key=${encodeURIComponent(key)}`, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Retro-Hub": "overlay" }, body: JSON.stringify({ act: a, ...extra }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) msg(j.error || `Didn't work (${r.status})`, true);
    } catch { msg("Can't reach RetroDuck.", true); }
  }

  function render() {
    const d = st || {};
    $("d-game").textContent = d.on ? `${d.game || "Picking a game…"}${d.system ? " · " + d.system : ""}` : d.offline ? "Reconnecting to RetroDuck…" : "Waiting for a game lobby…";
    $("d-state").textContent = d.on ? `${d.phase || ""}${d.watching ? ` · ${d.watching} watching` : ""}${d.feed ? " · 🎬 hosted here" : ""}` : "";
    // timer
    const t = d.timer;
    $("d-time").dataset.since = t?.state === "run" ? t.startAt : "";
    $("d-time").textContent = t ? hms(t.ms) : "0:00.00";
    $("d-time").className = "time " + (t?.state || "");
    $("d-splits").replaceChildren(...(t?.splits || []).slice(-5).map((ms, i, arr) => { const li = el("li"); li.append(el("span", "muted", `#${t.n - arr.length + i + 1}`), el("span", "", hms(ms))); return li; }));
    // seats
    $("d-seats").replaceChildren(...(d.on ? d.seats : []).map(s => { const li = el("li"); li.append(el("b", "", `P${s.slot + 1}`), el("span", "dot " + s.status), el("span", "", s.name));
      if (s.ends) { const x = el("span", "muted", mmss(s.ends - Date.now())); x.dataset.ends = s.ends; li.append(x); } return li; }));
    const fq = $("d-qr"); if (fq) { fq.setAttribute("aria-pressed", String(!!d.forceQr)); fq.textContent = d.forceQr ? "🔳 Force QR: on" : "🔳 Force QR"; }
    $("d-rot").dataset.ends = d.rotateAt || ""; $("d-rot").textContent = d.rotateAt ? `rotate in ${mmss(d.rotateAt - Date.now())}` : d.streamer ? "Streamer Mode" : "";
    $("d-next").textContent = d.streamer ? (d.next.length ? `Up next: ${d.next.join(", ")}${d.waiting > d.next.length ? ` +${d.waiting - d.next.length}` : ""}` : "Nobody waiting") : "Rotation needs Streamer Mode (lobby's Match card).";
    // effects
    const nativeSys = /^(ps2|gc|wii|ps3|xbox360|wiiu|switch|xbox|n3ds|dreamcast|pc|android|gbalink|ndsnative|pspnative|n64native|naomi|teknoparrot)$/.test(d.systemId || "");
    const running = new Set((d.fx || []).map(f => f.code));
    if ($("d-fx").dataset.key !== JSON.stringify([fxList.length, nativeSys])) {
      $("d-fx").dataset.key = JSON.stringify([fxList.length, nativeSys]);
      $("d-fx").replaceChildren(...fxList.filter(f => f.native || !nativeSys).map(f => { const b = el("button", "", f.label); b.dataset.fx = f.code; return b; }));
    }
    $("d-fx").querySelectorAll("button").forEach(b => b.classList.toggle("on", running.has(b.dataset.fx)));
    const ch = $("d-chat").firstChild;
    if (ch?.classList?.contains("muted")) ch.textContent = d.chat ? "Chat connected: messages show here." : "Connect your Twitch or YouTube channel in the hub (OBS overlay → Chat on stream).";
    $("d-fx-on").textContent = (d.fx || []).length ? "Running: " + d.fx.map(f => `${f.label} (${f.by})`).join(", ") : d.phase === "playing" ? "" : "Effects work while the game runs.";
  }
  setInterval(() => {
    const now = Date.now();
    for (const e of document.querySelectorAll("[data-since]")) if (e.dataset.since) e.textContent = hms(now - Number(e.dataset.since));
    for (const e of document.querySelectorAll("[data-ends]")) if (e.dataset.ends) e.textContent = (e.id === "d-rot" ? "rotate in " : "") + mmss(Number(e.dataset.ends) - now);
  }, 50);

  function chatLine(m) {
    const box = $("d-chat");
    if (box.firstChild?.classList?.contains("muted")) box.replaceChildren();
    const li = el("div", "cl");
    if (Number.isInteger(m.k)) li.dataset.k = m.k;
    const n = el("b", "", m.name); if (/^#[0-9a-f]{6}$/i.test(m.color || "")) n.style.color = m.color;
    li.append(...(m.sys ? [el("span", "badge hub", "HUB")] : []), ...(m.src === "yt" ? [el("span", "badge yt", "YT")] : []), ...(m.mod && !m.sys ? [el("span", "badge", "MOD")] : []), n, el("span", "", (m.me ? " " : ": ") + m.text),
      ...(m.paid ? [el("span", "badge", m.paid)] : []));
    box.append(li);
    while (box.children.length > 60) box.firstChild.remove();
    box.scrollTop = box.scrollHeight;
  }

  document.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.fx) return act("fx", { code: b.dataset.fx });
    if (b.dataset.act === "timer:reset" && !confirm("Reset the timer?")) return;
    if (b.dataset.act) act(b.dataset.act);
  });
  // Keys while the dock has focus (OBS docks get keys only when clicked into).
  let resetArm = 0;
  document.addEventListener("keydown", e => {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key;
    if (k === " ") { e.preventDefault(); act(st?.timer?.state === "run" ? "timer:pause" : "timer:start"); }
    else if (k === "Enter") { e.preventDefault(); act("timer:split"); }
    else if (k === "Backspace") { e.preventDefault(); act("timer:undo"); }
    else if (k === "p" || k === "P") act("timer:pause");
    else if (k === "r" || k === "R") { if (Date.now() - resetArm < 1500) { act("timer:reset"); resetArm = 0; } else { resetArm = Date.now(); msg("Press R again to reset the timer."); } }
  });

  // live state (same stream as the overlay, no video)
  let es = null, wait = 1000;
  function connect() {
    es = new EventSource(`/overlay/events?key=${encodeURIComponent(key)}&video=0`);
    es.addEventListener("open", () => { wait = 1000; });
    es.addEventListener("state", e => { try { st = JSON.parse(e.data); render(); } catch {} });
    es.addEventListener("fxlist", e => { try { const l = JSON.parse(e.data); if (Array.isArray(l)) { fxList = l.slice(0, 40); render(); } } catch {} });
    es.addEventListener("chat", e => { try { chatLine(JSON.parse(e.data)); } catch {} });
    es.addEventListener("chatdel", e => { try {
      const d = JSON.parse(e.data), box = $("d-chat");
      if (d?.all) box.replaceChildren(); else for (const k of Array.isArray(d?.ks) ? d.ks : []) box.querySelector(`[data-k="${Number(k)}"]`)?.remove();
    } catch {} });
    es.addEventListener("error", () => { es.close(); st = { on: false, offline: true }; render(); setTimeout(connect, wait); wait = Math.min(15000, wait * 2); });
  }
  if (!key) $("d-game").textContent = "Copy the dock link from RetroDuck (☰ > 📺 OBS overlay > Control dock).";
  else { render(); connect(); }
})();
