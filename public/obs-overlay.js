// RetroDuck OBS overlay: live lobby state pushed by the hub (/overlay/events, Server-Sent Events), no polling, and the
// game itself (🎬 game feed: WebRTC straight from the host's lobby page on this computer), so one Browser Source holds
// the game, the players, the seat-rotation / race / speedrun clock and the stream's chat.
// Safe for stream by default: shows names, the game, the console and seat states only; never paths, IPs or account
// ids, and the room code only with code=1. Every value goes in with textContent (never innerHTML): chat is untrusted.
(function () {
  "use strict";
  const q = new URLSearchParams(location.search);
  const opt = {
    key: (q.get("key") || "").replace(/[^0-9a-f]/gi, "").slice(0, 64),
    room: (q.get("room") || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24),
    layout: ["corner", "bar", "frame", "game", "vertical", "projector"].includes(q.get("layout")) ? q.get("layout") : "corner",
    look: ["sharp", "crt"].includes(q.get("look")) ? q.get("look") : "", inputs: q.get("inputs") === "1",
    pos: ["tl", "tr", "bl", "br"].includes(q.get("pos")) ? q.get("pos") : "tl",
    wide: q.get("aspect") === "16:9",
    // 🪟 popout=1: a plain browser window for Window Capture / other apps (see the pop-out block below). Its game
    // sound and pop-up tones are OFF unless audio=1 / mute=0, so a second window never doubles the stream's audio.
    popout: q.get("popout") === "1",
    video: q.get("video") !== "0", audio: q.get("popout") === "1" ? q.get("audio") === "1" : q.get("audio") !== "0", cover: q.get("fit") === "cover",
    cam: q.get("cam") !== "0", chat: q.get("chat") !== "0", chatbox: q.get("chatbox") !== "0", clock: q.get("clock") !== "0",
    queue: q.get("queue") !== "0", toasts: q.get("toasts") !== "0",
    code: q.get("code") === "1", mute: q.get("popout") === "1" ? q.get("mute") !== "0" : q.get("mute") === "1", demo: q.get("demo") === "1",
    scale: Math.min(3, Math.max(0.5, Number(q.get("scale")) || 1)),
    // 🖼 bezel=1: The Bezel Project art around the game (not in Full frame / Vertical, which draw their own frame).
    // theme=0: the classic colors instead of the hub's theme.
    bezel: q.get("bezel") === "1" && ["corner", "bar", "game"].includes(q.get("layout") || "corner") && q.get("video") !== "0",
    theme: q.get("theme") !== "0",
    // 📌 pip=1: shown inside the hub page itself (one-monitor streamers capture their screen): text keeps a fixed
    // size instead of following the frame's height, and it never shows the room code.
    pip: q.get("pip") === "1",
    // 🔳 Streamer Mode: preset=qr|couch|arcade|custom, qr=1 (join QR), pads=1 (this PC's controllers), gpv=1
    // (gamepadviewer.com frame), mock=waiting|full|started (demo / customizer preview only)
    preset: ["qr", "couch", "arcade", "custom"].includes(q.get("preset")) ? q.get("preset") : "",
    qr: q.get("qr") === "1" || ["qr", "couch", "arcade", "custom"].includes(q.get("preset")),
    pads: q.get("pads") === "1", gpv: q.get("gpv") === "1",
    mock: ["waiting", "full", "started"].includes(q.get("mock")) ? q.get("mock") : "",
    // 🎬 inside the Overlay Studio: webs=0 (the studio draws the widget frames above its cameras), studio=1 (its look)
    webs: q.get("webs") !== "0", studio: q.get("studio") === "1",
    // 🎬 dir=1: the scene director (lobby card -> loading -> game -> intermission), grace=0-10 s of real frames before
    // the game scene, gameqr=badge|hide|keep. crt=1: a CRT/glass frame (integer-scaled) when the game has no bezel.
    dir: q.get("dir") === "1", grace: Math.min(10, Math.max(0, Number(q.get("grace") ?? 3) || 0)),
    gameqr: ["badge", "hide", "keep"].includes(q.get("gameqr")) ? q.get("gameqr") : "badge", crt: q.get("crt") === "1",
    // 🔳 join QR (Studio › Join QR): qrmode=lobby|persist (persist: stays up in game as a smaller badge while a seat is
    // open), qrc=tl|tr|bl|br|custom (custom: qrx/qry on the 1920x1080 canvas), qrs=its size at 1080p (110-420 px)
    qrmode: q.get("qrmode") === "persist" ? "persist" : "lobby",
    qrc: ["tl", "tr", "bl", "br", "custom"].includes(q.get("qrc")) ? q.get("qrc") : "bl",
    qrs: Math.min(420, Math.max(110, Number(q.get("qrs")) || 220)),
    qrx: Math.min(1810, Math.max(0, Number(q.get("qrx")) || 0)), qry: Math.min(970, Math.max(0, Number(q.get("qry")) || 0)),
  };
  if (opt.qrmode === "persist") opt.gameqr = "badge";
  if (opt.pip) opt.code = false;
  // Presets: Bottom-Left QR (keeps the chosen layout) / Couch (seat bar + controllers) / Arcade (projector) / Custom
  if (opt.preset === "couch") { opt.layout = "bar"; opt.inputs = true; }
  else if (opt.preset === "arcade") opt.layout = "projector";
  else if (opt.preset === "custom") { opt.layout = "corner"; opt.inputs = true; }
  // 🕒 the hub's clock: timers (rotation, race, speedrun) are hub timestamps; a second PC's own clock can be off by
  // seconds, so count from the hub's time (every state / tick carries `now`). Off by the one-way delay only (ms).
  let skew = 0;
  const srvNow = () => Date.now() + skew;
  const clockFrom = d => { if (typeof d?.now === "number" && !opt.demo) skew = d.now - Date.now(); };
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---- timers. OBS never throttles its Browser Source, so there these are the plain browser timers (as before).
  // A pop-out window is a normal browser window: covered by a game or unfocused, the browser slows its timers to
  // once a second (Chrome: once a minute after 5 min). A Web Worker's timer isn't slowed, so in the pop-out a tiny
  // worker ticks every 50 ms and drives the clock, fades and reconnects (a 250 ms page timer is the fallback).
  const T = (() => {
    const native = { set: (f, ms) => setTimeout(f, ms), clear: id => clearTimeout(id), every: (f, ms) => setInterval(f, ms) };
    if (!opt.popout) return native;
    const jobs = new Map(); let n = 0;
    const run = () => {
      const now = performance.now();
      for (const [id, j] of jobs) if (now >= j.at) { if (j.every) j.at = now + j.every; else jobs.delete(id); try { j.f(); } catch (e) { console.warn(e); } }
    };
    try {
      const w = new Worker(URL.createObjectURL(new Blob(["setInterval(function(){postMessage(0)},50)"], { type: "text/javascript" })));
      w.onmessage = run;
    } catch (e) { console.warn("pop-out worker timer", e); }
    setInterval(run, 250);
    return { set: (f, ms) => { jobs.set(++n, { f, at: performance.now() + ms }); return n; }, clear: id => { jobs.delete(id); },
      every: (f, ms) => { jobs.set(++n, { f, at: performance.now() + ms, every: ms }); return n; } };
  })();

  document.documentElement.style.setProperty("--scale", String(opt.scale));
  if (opt.pip) { document.documentElement.style.setProperty("--u", `calc(13px * ${opt.scale})`); document.body.classList.add("pip"); }
  document.body.classList.add("l-" + opt.layout);
  if (opt.preset) document.body.classList.add("preset-" + opt.preset);
  if (opt.wide) document.body.classList.add("a169");
  if (opt.demo) document.body.classList.add("demo");
  if (opt.cover) document.body.classList.add("fit-cover");
  if (opt.look) document.body.classList.add("look-" + opt.look);
  $("hud").classList.add(opt.pos);
  $("chatbox").classList.add(opt.pos[1] === "l" ? "right" : "left");
  $("clock").classList.add(opt.pos[1] === "l" ? "right" : "left");
  // Where an element sits in the page's own (unflipped) coordinates: the pop-out's mirror / flip transforms the
  // stage, and getBoundingClientRect reports the flipped position.
  function rect(n) {
    const r = n.getBoundingClientRect(), W = innerWidth, H = innerHeight, cl = document.body.classList;
    const fx = cl.contains("pop-flipx"), fy = cl.contains("pop-flipy");
    return { left: fx ? W - r.right : r.left, right: fx ? W - r.left : r.right, top: fy ? H - r.bottom : r.top, bottom: fy ? H - r.top : r.bottom, width: r.width, height: r.height };
  }
  if (opt.popout) popout();
  if (opt.layout === "projector") $("proj").hidden = false;      // 📽 game + P1-P4 seat cards + Up next ticker
  if (opt.layout === "frame") {
    $("frame").hidden = false;
    $("fr-hud-slot").appendChild($("hud"));
    $("fr-hud-slot").appendChild($("clock"));
    $("fr-cam").hidden = !opt.cam; $("fr-chat").hidden = !opt.chat;
    if (opt.chat) $("fr-chat").appendChild($("chatbox"));
    const cut = () => {                    // panel colour everywhere except the game, camera and chat holes
      const W = innerWidth, H = innerHeight;
      let d = `M0 0H${W}V${H}H0Z`;
      for (const id of ["fr-game", "fr-cam", "fr-chat"]) {
        const n = $(id); if (n.hidden) continue;
        const r = rect(n), b = 2;
        d += `M${r.left + b} ${r.top + b}H${r.right - b}V${r.bottom - b}H${r.left + b}Z`;
      }
      $("fr-bg").style.clipPath = `path(evenodd, "${d}")`;
      // the game video sits exactly in the game hole
      const g = rect($("fr-game")), fb = $("feed-box").style;
      fb.left = g.left + "px"; fb.top = g.top + "px"; fb.width = g.width + "px"; fb.height = g.height + "px";
    };
    addEventListener("resize", cut); addEventListener("rh-popflip", cut); requestAnimationFrame(cut);
  }

  // ---- sound: two short tones made in the page (no files). mute=1 for streams that already play desktop audio.
  let ac = null;
  function beep(kind) {
    if (opt.mute || opt.demo) return;
    try {
      ac = ac || new AudioContext();
      const notes = kind === "ach" ? [660, 990] : kind === "leave" ? [440, 330] : kind === "fx" ? [392, 523, 659] : [520, 780];
      notes.forEach((f, i) => {
        const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.09;
        o.type = "triangle"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.18);
      });
    } catch {}
  }
  function toast(kind, text) {
    if (!opt.toasts) return;
    const box = $("toasts");
    while (box.children.length >= 3) box.firstChild.remove();
    const t = el("div", "toast " + kind, text);
    box.appendChild(t);
    t.addEventListener("animationend", () => t.remove());
    if (opt.popout) T.set(() => t.remove(), 5000);      // a hidden window may skip the animation's end
    beep(kind);
  }

  // ---- render
  const PHASE = { lobby: "In the lobby", loading: "Loading", countdown: "Starting", playing: "Playing" };
  let prev = null, coverKey = null, last = null;
  const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const hms = (ms, cs) => { const t = Math.max(0, Math.floor(ms)), h = Math.floor(t / 3600e3), m = Math.floor(t / 60e3) % 60, s = Math.floor(t / 1e3) % 60;
    return `${h ? h + ":" + String(m).padStart(2, "0") : m}:${String(s).padStart(2, "0")}${cs ? "." + String(Math.floor(t / 10) % 100).padStart(2, "0") : ""}`; };
  function render(d) {
    last = d;
    if (opt.theme) applyTheme(d?.theme);
    if (opt.bezel) setBezel(d?.on ? d.bezel : null);
    const on = !!d?.on;
    $("hud").hidden = !on || opt.layout === "game" || opt.layout === "projector";
    if (opt.layout === "projector") renderProj(d);
    $("standby").hidden = on || (d?.timer && !d.offline);
    renderClock(d); renderFx(d);
    $("chatbox").hidden = !opt.chatbox || !(d?.chat || Date.now() - lastChat < 60000) || (opt.layout === "frame" && !opt.chat);
    if (!on) { $("standby-text").textContent = d?.offline ? "Reconnecting to RetroDuck…" : "Waiting for a game lobby…"; return; }
    $("sys").textContent = d.system || "";
    $("sys").hidden = !d.system;
    $("phase").textContent = d.race ? "Race" : PHASE[d.phase] || "";
    $("code").hidden = !d.code; $("code").textContent = d.code || "";
    $("game").textContent = d.game || "Picking a game…";
    if (d.cover !== coverKey) {
      coverKey = d.cover;
      const img = $("cover");
      if (d.cover && !opt.demo) { img.onload = () => { img.hidden = false; }; img.onerror = () => { img.hidden = true; };
        img.src = `/overlay/cover?key=${encodeURIComponent(opt.key)}&k=${encodeURIComponent(d.cover)}`; }
      else { img.hidden = true; img.removeAttribute("src"); }
    }
    const seats = d.seats.map(s => {
      const li = el("li");
      li.append(el("span", "slot", `P${s.slot + 1}`), el("span", "st " + s.status), el("span", "name", s.name));
      if (s.host) li.append(el("span", "tag", "host"));
      if (s.status === "lag") li.append(el("span", "tag", "lag"));
      if (s.status === "away") li.append(el("span", "tag", "away"));
      if (s.voice) li.append(el("span", "mic", "🎙"));
      if (s.ends) { const t = el("span", "t", mmss(s.ends - srvNow())); t.dataset.ends = s.ends; li.append(t); }
      return li;
    });
    $("seats").replaceChildren(...(seats.length ? seats : [el("li", "", "Seats open")]));
    $("watch").hidden = !d.watching; $("watch").textContent = `${d.watching} watching`;
    $("queue").hidden = !opt.queue || !d.streamer;
    if (d.streamer) {
      const n = d.next.map((name, i) => { const li = el("li"); li.append(el("span", "slot", `${i + 1}.`), el("span", "name", name)); return li; });
      if (d.waiting > d.next.length) n.push(el("li", "", `+${d.waiting - d.next.length} more`));
      $("next").replaceChildren(...(n.length ? n : [el("li", "", "Nobody waiting: join the lobby!")]));
    }
    // toasts from what changed
    if (prev?.on) {
      if (prev.game !== d.game && d.game) toast("game", `Now playing: ${d.game}`);
      const was = new Set(prev.seats.map(s => s.name)), now = new Set(d.seats.map(s => s.name));
      for (const s of d.seats) if (!was.has(s.name)) toast("join", `${s.name} took P${s.slot + 1}`);
      for (const s of prev.seats) if (!now.has(s.name)) toast("leave", `${s.name} left`);
      if (d.shuffle && prev.shuffle && d.shuffle.cur && d.shuffle.cur !== prev.shuffle.cur) toast("game", `🔀 Swap! ${d.shuffle.cur}`);
      if (d.shuffle?.done && !prev.shuffle?.done) toast("ach", `🔀 All ${d.shuffle.n} games beaten!`);
    }
  }

  // ---- 📽 projector layout: four fixed seat cards (open seats dashed) and a bottom bar that scrolls the game queue
  // (the lobby's 📋 Up next list; else Streamer Mode's waiting line). Text only, via textContent.
  let pjSig = "";
  function renderProj(d) {
    const on = !!d?.on;
    $("pj-sys").hidden = !on || !d.system; $("pj-sys").textContent = on ? d.system || "" : "";
    $("pj-phase").textContent = on ? (d.race ? "Race" : PHASE[d.phase] || "") : "";
    $("pj-game").textContent = on ? d.game || "Picking a game…" : (d?.offline ? "Reconnecting to RetroDuck…" : "Waiting for a game lobby…");
    const cards = [];
    for (let slot = 0; slot < 4; slot++) {
      const s = on ? d.seats.find(x => x.slot === slot) : null, li = el("li", `pj-seat p${slot + 1}` + (s ? " taken" : " open"));
      const head = el("div", "pj-head"); head.append(el("span", "pj-p", `P${slot + 1}`));
      if (s) {
        head.append(el("span", "pj-st " + s.status, s.status === "lag" ? "LAG" : s.status === "away" ? "AWAY" : s.host ? "HOST" : "PLAYING"));
        li.append(head, el("div", "pj-name", s.name));
        const meta = el("div", "pj-meta");
        if (s.voice) meta.append(el("span", "", "🎙"));
        if (s.ends) { const t = el("span", "t", mmss(s.ends - srvNow())); t.dataset.ends = s.ends; meta.append(t); }
        li.append(meta);
      } else { head.append(el("span", "pj-st", "OPEN")); li.append(head, el("div", "pj-name", "Open seat"), el("div", "pj-meta", "Join the lobby to play")); }
      cards.push(li);
    }
    $("pj-seats").replaceChildren(...cards);
    // the ticker: rebuilt only when its text changes, so the scroll doesn't jump on every state push
    const games = on ? d.upNext || [] : [], line = on && d.streamer ? d.next || [] : [];
    const items = games.length ? games.map((g, i) => [`#${i + 1}`, g.game, g.system])
      : line.length ? line.map((n, i) => [`${i + 1}.`, n, ""]) : [["", on ? "Nothing queued yet" : "", ""]];
    const badge = games.length ? "Up next" : line.length ? "In line" : "Up next";
    const sig = JSON.stringify([badge, items]);
    if (sig === pjSig) return;
    pjSig = sig;
    $("pj-badge").textContent = badge;
    const track = $("pj-track"), one = () => items.map(([n, t, s]) => {
      const e = el("span", "pj-item"); if (n) e.append(el("span", "pj-n", n)); e.append(el("b", "", t)); if (s) e.append(el("span", "pj-s", s)); return e; });
    track.classList.remove("scroll"); track.replaceChildren(...one());
    requestAnimationFrame(() => {
      const w = track.scrollWidth, view = track.parentNode.clientWidth;
      if (w <= view) return;                                   // fits: no scrolling
      track.append(...one());                                  // two copies + translate -50% = a seamless loop
      const px = parseFloat(getComputedStyle(track).fontSize) || 20;
      track.style.setProperty("--pj-dur", `${Math.max(12, w / (px * 4)).toFixed(1)}s`);
      track.classList.add("scroll");
    });
  }

  // ---- ⏱ clock widget: speedrun timer, race clock, seat rotation countdown, shuffle progress (whatever applies)
  function renderClock(d) {
    const box = $("clock"), rows = [];
    if (opt.clock && d) {
      if (d.timer) {
        const t = d.timer, r = el("div", "ck-row ck-timer " + t.state);
        r.append(el("span", "ck-label", t.state === "done" ? "Final" : t.state === "pause" ? "Paused" : "Time"), el("span", "ck-big", hms(t.ms, true)));
        if (t.state === "run") r.lastChild.dataset.since = t.startAt;
        rows.push(r);
        if (t.splits?.length) {
          const ol = el("ol", "ck-splits"), base = t.n - t.splits.length;
          t.splits.slice(-4).forEach((ms, i, arr) => { const li = el("li"); li.append(el("span", "slot", `#${base + t.splits.length - arr.length + i + 1}`), el("span", "name", hms(ms, true))); ol.append(li); });
          rows.push(ol);
        }
      }
      if (d.on && d.raceClock) {
        const rc = d.raceClock, r = el("div", "ck-row");
        r.append(el("span", "ck-label", rc.over ? "Race over" : "Race"), el("span", "ck-big", hms(srvNow() - rc.goAt, true)));
        if (!rc.over) r.lastChild.dataset.since = rc.goAt;
        rows.push(r);
        rc.done.forEach((f, i) => { const li = el("div", "ck-row ck-small"); li.append(el("span", "slot", `${i + 1}.`), el("span", "name", f.name), el("span", "t", hms(f.ms, true))); rows.push(li); });
      }
      if (d.on && d.rotateAt) {
        const r = el("div", "ck-row"); r.append(el("span", "ck-label", "Seats rotate in"), el("span", "ck-big", mmss(d.rotateAt - srvNow())));
        r.lastChild.dataset.ends = d.rotateAt; rows.push(r);
      }
      if (d.on && d.shuffle) {
        const s = d.shuffle, r = el("div", "ck-row");
        r.append(el("span", "ck-label", "🔀 Shuffle"), el("span", "ck-big", `${s.beaten}/${s.n}`));
        rows.push(r);
        if (s.cur && !s.done) rows.push(el("div", "ck-row ck-small", `Now: ${s.cur}`));
      }
    }
    box.replaceChildren(...rows);
    box.hidden = !rows.length;
  }
  T.every(() => {
    const now = srvNow();
    for (const t of document.querySelectorAll("[data-ends]")) t.textContent = mmss(Number(t.dataset.ends) - now);
    for (const t of document.querySelectorAll("[data-since]")) t.textContent = hms(now - Number(t.dataset.since), true);
  }, 50);

  // ---- 🎲 viewer / chat effects: the picture effects are applied to the game video here too (the stream's canvas
  // doesn't carry the hub page's CSS), with a banner saying who did it.
  const VISUAL = ["flip", "mirror", "gray", "negative", "tiny"];
  let fxKey = "";
  function renderFx(d) {
    const list = d?.on && Array.isArray(d.fx) ? d.fx : [];
    const key = JSON.stringify(list.map(f => [f.code, f.by]));
    if (key === fxKey) return;
    fxKey = key;
    const box = $("feed-box");
    for (const c of VISUAL) box.classList.toggle("fx-" + c, list.some(f => f.code === c));
    const b = $("fx-banner");
    b.hidden = !list.length;
    b.textContent = list.map(f => `🎲 ${f.label}${f.by ? " · " + f.by : ""}`).join("   ");
  }

  // ---- 💬 chat (from the hub: the streamer's Twitch chat, read-only). Plain text, newest at the bottom, old lines fade.
  const CHAT_MAX = 12;
  let lastChat = 0;
  function chatLine(m) {
    if (!opt.chatbox) return;
    const box = $("chatbox");
    const li = el("div", "cl" + (m.hl ? " hl" : "") + (m.me ? " me" : "") + (m.bits ? " bits" : "") + (m.sys ? " sys" : ""));
    if (Number.isInteger(m.k)) li.dataset.k = m.k;
    const n = el("span", "cl-name", m.name);
    if (/^#[0-9a-f]{6}$/i.test(m.color || "")) n.style.color = m.color;
    if (m.sys) li.append(el("span", "cl-badge hub", "HUB"));
    else if (m.mod) li.append(el("span", "cl-badge", "MOD"));
    else if (m.vip) li.append(el("span", "cl-badge vip", "VIP"));
    else if (m.sub) li.append(el("span", "cl-badge sub", "SUB"));
    if (m.src === "yt") li.append(el("span", "cl-src yt", "▶"));
    li.append(n, el("span", "cl-text", (m.me ? " " : ": ") + m.text));
    if (m.bits) li.append(el("span", "cl-bits", ` ◆${m.bits}`));
    if (m.paid) li.append(el("span", "cl-bits", ` ${m.paid}`));
    box.append(li);
    while (box.children.length > CHAT_MAX) box.firstChild.remove();
    T.set(() => li.classList.add("old"), 60000);
    lastChat = Date.now();
    if (opt.chatbox && !(opt.layout === "frame" && !opt.chat)) box.hidden = false;
  }

  // A moderator deleted it on Twitch / YouTube: take it off the stream too.
  function chatDel(d) {
    const box = $("chatbox");
    if (d?.all) box.replaceChildren();
    else for (const k of Array.isArray(d?.ks) ? d.ks : []) box.querySelector(`[data-k="${Number(k)}"]`)?.remove();
  }

  // ---- 🎮 controller display (inputs=1): what each seat presses, sent by the host page over the game feed.
  // Ids follow input.js (RetroPad): 0 B, 1 Y, 2 Select, 3 Start, 4-7 D-pad, 8 A, 9 X, 10 L, 11 R, 12 L2, 13 R2,
  // 16-19 left stick right/left/down/up. N64: 0 A, 1 B, 3 Start, 10 L, 11 R, 12 Z, 20-23 C right/left/down/up.
  const PAD_RETRO = [["u", 4, "▲"], ["d", 5, "▼"], ["l", 6, "◀"], ["r", 7, "▶"], ["fa", 8, "A"], ["fb", 0, "B"], ["fx", 9, "X"], ["fy", 1, "Y"],
    ["sh-l", 10, "L"], ["sh-r", 11, "R"], ["sel", 2, "SEL"], ["sta", 3, "START"]];
  const PAD_N64 = [["u", 4, "▲"], ["d", 5, "▼"], ["l", 6, "◀"], ["r", 7, "▶"], ["fa", 0, "A"], ["fb", 1, "B"], ["fx", 23, "C▲"], ["fy", 21, "C◀"],
    ["sh-l", 10, "L"], ["sh-r", 11, "R"], ["sel", 12, "Z"], ["sta", 3, "START"]];
  const padEls = new Map();
  let padSys = "";
  function padFor(slot) {
    let e = padEls.get(slot);
    if (e) return e;
    const box = $("inputs");
    const root = el("div", "pad"), map = (last?.systemId === "n64" ? PAD_N64 : PAD_RETRO);
    root.append(el("span", "pad-p", `P${slot + 1}`));
    const keys = {};
    for (const [cls, id, label] of map) { const k = el("span", "k " + cls, label); root.append(k); keys[id] = k; }
    const stick = el("span", "stick"), dot = el("span", "dot"); stick.append(dot); root.append(stick);
    e = { root, keys, dot, at: 0 };
    padEls.set(slot, e);
    box.append(root);
    [...box.children].sort((a, b) => a.firstChild.textContent.localeCompare(b.firstChild.textContent)).forEach(c => box.append(c));
    return e;
  }
  function onInputs(data, local) {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m?.t !== "in" || !Array.isArray(m.p)) return;
    if (!local) lastRemoteIn = Date.now();
    if ((last?.systemId || "") !== padSys) { padSys = last?.systemId || ""; padEls.clear(); $("inputs").replaceChildren(); }
    for (const row of m.p.slice(0, 4)) {
      const [slot, b, a] = row;
      if (!Number.isInteger(slot) || slot < 0 || slot > 3 || !Number.isInteger(b) || !Array.isArray(a)) continue;
      const e = padFor(slot);
      for (const [id, k] of Object.entries(e.keys)) {
        const n = Number(id), on = n < 16 ? !!(b & (1 << n)) : (Number(a[n - 16]) || 0) > 64;
        k.classList.toggle("on", on);
      }
      const ax = i => Math.max(0, Math.min(255, Number(a[i]) || 0)) / 255;
      e.dot.style.transform = `translate(${(ax(0) - ax(1)) * 70}%, ${(ax(2) - ax(3)) * 70}%)`;
      e.at = Date.now();
    }
    $("inputs").hidden = !padEls.size;
  }

  // ---- 🎬 game feed (WebRTC from the host's page on this computer; the hub only relays the setup)
  const video = $("feed");
  video.muted = !opt.audio || opt.demo;
  let pc = null, feedId = null, pendingIce = [];
  function feedClose() { hold("gone"); try { pc?.close(); } catch {} pc = null; pendingIce = []; video.srcObject = null; $("feed-box").classList.remove("live"); }

  // ---- 📺 no-signal standby: when the game stops (emulator closed, core swap between games, Studio window gone),
  // freeze the last clean frame for 500 ms, then crossfade to a RetroDuck standby card in the game's own rectangle:
  // never a 0x0 box or a black flash. The sender says so over the feed's data channel ({t:"src", on}); 4 s without a
  // frame counts too. The first new frame clears it.
  let lastFrame = 0, held = false, holdT = 0, framesSince = 0, heldAt = 0;
  const freeze = $("feed-freeze");
  function onFrame() {
    const t = performance.now();
    // frames still in flight right after "stopped" don't count: only frames that keep coming 0.7 s later end the hold
    if (held && (t - heldAt < 700 || t - lastFrame > 200)) { lastFrame = t; return; }
    lastFrame = t;
    if (!framesSince) framesSince = lastFrame;
    if (held) unhold();
  }
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    const loop = () => { onFrame(); video.requestVideoFrameCallback(loop); };
    video.requestVideoFrameCallback(loop);
  } else video.addEventListener("timeupdate", onFrame);
  function hold(why) {
    const box = $("feed-box");
    if (held || !box.classList.contains("live") || opt.demo) return;
    held = true; framesSince = 0; heldAt = performance.now();
    try {
      const w = video.videoWidth, h = video.videoHeight;
      if (w > 2 && h > 2) { freeze.width = w; freeze.height = h; freeze.getContext("2d").drawImage(video, 0, 0, w, h); freeze.hidden = false; }
    } catch {}
    box.classList.add("held");
    $("feed-standby-text").textContent = why === "gone" ? "Next game soon" : "Switching games…";
    clearTimeout(holdT);
    holdT = setTimeout(() => { if (held) box.classList.add("held-standby"); }, 500);
  }
  function unhold() {
    held = false; clearTimeout(holdT);
    const box = $("feed-box"); box.classList.remove("held", "held-standby"); freeze.hidden = true;
  }
  // gone for good (no lobby any more): let the box fade out
  function holdEnd() { if (!held) return; unhold(); $("feed-box").classList.remove("live"); }
  setInterval(() => { if (pc && !held && lastFrame && performance.now() - lastFrame > 4000) hold("stall"); }, 500);
  function onSrc(m) { if (m.on === false) hold("swap"); }
  const signal = data => fetch(`/overlay/signal?key=${encodeURIComponent(opt.key)}`, { method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Retro-Hub": "overlay" }, body: JSON.stringify({ id: feedId, data }) }).catch(() => {});
  async function onSignal(m) {
    if (!opt.video || m.id !== feedId || !m.data) return;
    try {
      if (m.data.sdp?.type === "offer") {
        feedClose();
        pc = new RTCPeerConnection({ iceServers: Array.isArray(m.ice) ? m.ice : [] });
        pc.ontrack = e => {
          const s = video.srcObject instanceof MediaStream ? video.srcObject : new MediaStream();
          for (const t of s.getTracks()) if (t.kind === e.track.kind) s.removeTrack(t);
          s.addTrack(e.track);
          if (video.srcObject !== s) video.srcObject = s;
          play();
        };
        pc.onicecandidate = e => { if (e.candidate) signal({ c: e.candidate.toJSON() }); };
        pc.ondatachannel = e => {
          if (e.channel.label !== "inputs") return;
          e.channel.onmessage = ev => {
            if (typeof ev.data === "string" && ev.data.length < 200 && ev.data.startsWith('{"t":"src"')) { try { onSrc(JSON.parse(ev.data)); } catch {} return; }
            if (opt.inputs) onInputs(ev.data);
          };
        };
        pc.onconnectionstatechange = () => { if (pc?.connectionState === "failed") pc.restartIce?.(); };
        await pc.setRemoteDescription(m.data.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        signal({ sdp: pc.localDescription.toJSON() });
        for (const c of pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (m.data.c) {
        if (pc?.remoteDescription) await pc.addIceCandidate(m.data.c).catch(() => {}); else pendingIce.push(m.data.c);
      }
    } catch (e) { console.warn("game feed", e); }
  }
  function play() {
    video.play().then(() => $("feed-box").classList.add("live")).catch(() => {
      // Autoplay with sound refused (a normal browser, not OBS): play muted rather than not at all.
      video.muted = true; video.play().then(() => $("feed-box").classList.add("live")).catch(() => {});
    });
  }
  // A paused track (game not loaded yet, window not shared) shows nothing rather than a frozen black box.
  video.addEventListener("resize", () => { $("feed-box").classList.toggle("live", video.videoWidth > 2); fitScreen(); });
  // The game's own rectangle inside the source (letterboxed), so looks like CRT scanlines stay on the picture and
  // never stripe the transparent bars beside it. fit=cover / the dialog preview: the whole box.
  function fitScreen() {
    const box = $("feed-box"), s = $("scr").style, W = box.clientWidth, H = box.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
    if (bz.hole && W && H) {
      // The bezel fills the source (kept in shape), and the game goes exactly in its screen hole.
      const k = Math.min(W / bz.iw, H / bz.ih), bw = bz.iw * k, bh = bz.ih * k, bx = (W - bw) / 2, by = (H - bh) / 2, b = bzImg.style;
      b.left = Math.round(bx) + "px"; b.top = Math.round(by) + "px"; b.width = Math.round(bw) + "px"; b.height = Math.round(bh) + "px";
      s.left = Math.round(bx + bz.hole.x * bw) + "px"; s.top = Math.round(by + bz.hole.y * bh) + "px";
      s.width = Math.round(bz.hole.w * bw) + "px"; s.height = Math.round(bz.hole.h * bh) + "px";
      document.body.classList.remove("crt-frame");
      return;
    }
    // 🖥 no bezel for this game (crt=1): a clean CRT/glass frame around the picture, integer-scaled when the game is
    // small enough (a 256x224 SNES frame at exactly 4x), so pixels stay even.
    const crt = opt.crt && !opt.cover && vw > 2 && vh > 2 && W && H;
    document.body.classList.toggle("crt-frame", !!crt);
    if (opt.cover || opt.demo || !vw || !vh || !W || !H) { s.left = s.top = "0px"; s.width = W + "px"; s.height = H + "px"; return; }
    const pad = crt ? Math.round(Math.min(W, H) * 0.035) : 0, fitK = Math.min((W - pad * 2) / vw, (H - pad * 2) / vh);
    const k = crt && fitK >= 2 ? Math.floor(fitK) : fitK, w = Math.round(vw * k), h = Math.round(vh * k);
    s.left = Math.round((W - w) / 2) + "px"; s.top = Math.round((H - h) / 2) + "px"; s.width = w + "px"; s.height = h + "px";
  }
  new ResizeObserver(fitScreen).observe($("feed-box"));

  // ---- 🖼 bezel: the hub sends {id, kind} once the art for this game (or its console) is on this PC.
  const bzImg = $("bezel"), bz = { id: null, hole: null, iw: 0, ih: 0, kind: "" };
  // The see-through screen in the art: walk out from the middle until the pixels turn solid. Same origin, so the
  // canvas can read them. No hole in the middle (an odd bezel) = don't use it rather than cover the game.
  function findHole(img) {
    const w = Math.max(64, Math.round(img.naturalWidth / 4)), h = Math.max(36, Math.round(img.naturalHeight / 4));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
    const a = g.getImageData(0, 0, w, h).data, al = (x, y) => a[(y * w + x) * 4 + 3];
    const cx = w >> 1, cy = h >> 1;
    if (al(cx, cy) > 64) return null;
    let l = cx, r = cx, t = cy, b = cy;
    while (l > 0 && al(l - 1, cy) <= 64) l--;
    while (r < w - 1 && al(r + 1, cy) <= 64) r++;
    while (t > 0 && al(cx, t - 1) <= 64) t--;
    while (b < h - 1 && al(cx, b + 1) <= 64) b++;
    const hole = { x: l / w, y: t / h, w: (r - l + 1) / w, h: (b - t + 1) / h };
    return hole.w > 0.15 && hole.h > 0.15 && (hole.w < 0.995 || hole.h < 0.995) ? hole : null;
  }
  function setBezel(b) {
    const id = b && typeof b.id === "string" && /^[0-9a-f]{16}$/.test(b.id) ? b.id : null;
    if (id === bz.id) return;
    bz.id = id;
    const off = () => { bz.hole = null; bz.kind = ""; bzImg.hidden = true; bzImg.removeAttribute("src"); document.body.classList.remove("has-bezel"); fitScreen(); };
    if (!id) return off();
    // 📐 the pack's .cfg rectangle (custom_viewport_*, sent as parts of the art) wins; else the see-through hole
    const v = b.vp, vpOk = v && [v.x, v.y, v.w, v.h].every(n => typeof n === "number" && n >= 0 && n <= 1) && v.w > 0.1 && v.h > 0.1 && v.x + v.w <= 1.001 && v.y + v.h <= 1.001;
    const img = new Image();
    img.onload = () => {
      if (bz.id !== id) return;
      let hole = vpOk ? { x: v.x, y: v.y, w: v.w, h: v.h } : null;
      if (!hole) try { hole = findHole(img); } catch (e) { console.warn("bezel", e); }
      if (!hole) return off();
      bz.hole = hole; bz.iw = img.naturalWidth; bz.ih = img.naturalHeight; bz.kind = vpOk ? "cfg" : b.kind === "console" ? "console" : "game";
      bzImg.src = img.src; bzImg.hidden = false; document.body.classList.add("has-bezel"); fitScreen();
    };
    img.onerror = () => { if (bz.id === id) off(); };
    img.src = `/overlay/bezel?key=${encodeURIComponent(opt.key)}&b=${id}`;
  }

  // ---- 📡 feed stats for the Studio's diagnostics line (what this end really gets): every 5 s while connected.
  let statPrev = null;
  setInterval(async () => {
    if (!pc || !feedId || opt.demo) return;
    try {
      const st = { w: 0, h: 0, fps: 0, kbps: 0, audio: false, net: "", dir: dirState, bezel: bz.hole ? bz.kind : document.body.classList.contains("crt-frame") ? "crt" : "none" };
      const by = new Map(); let pair = null, bytes = 0;
      (await pc.getStats()).forEach(s => {
        by.set(s.id, s);
        if (s.type === "inbound-rtp" && s.kind === "video") { st.w = s.frameWidth || 0; st.h = s.frameHeight || 0; st.fps = s.framesPerSecond || 0; bytes += s.bytesReceived || 0; }
        if (s.type === "inbound-rtp" && s.kind === "audio") { st.audio = (s.bytesReceived || 0) > 0; bytes += s.bytesReceived || 0; }
        if (s.type === "transport" && s.selectedCandidatePairId) pair = s.selectedCandidatePairId;
      });
      const cp = pair ? by.get(pair) : [...by.values()].find(s => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");
      if (cp) {
        const lt = by.get(cp.localCandidateId)?.candidateType, rt = by.get(cp.remoteCandidateId)?.candidateType;
        st.net = lt === "relay" || rt === "relay" ? "relay" : lt === "host" && rt === "host" ? "lan" : "nat";
      }
      const t = performance.now();
      if (statPrev && t > statPrev.t) st.kbps = Math.round((bytes - statPrev.bytes) * 8 / (t - statPrev.t));
      statPrev = { t, bytes };
      fetch(`/overlay/signal?key=${encodeURIComponent(opt.key)}`, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Retro-Hub": "overlay" }, body: JSON.stringify({ id: feedId, stats: st }) }).catch(() => {});
    } catch {}
  }, 5000);

  // ---- 🎬 scene director (dir=1): LOBBY (game shrinks to a corner, a big card with the join QR, Up next and the
  // seats) -> LOADING ("Loading <game>…", the bezel loads meanwhile) -> GAME (this scene: the game in its bezel, the
  // QR as a small badge or hidden) -> INTERMISSION (8 s "Up next" after a game, then the lobby). From the hub's lobby
  // phase + the game's own frames: GAME only once real frames have run for `grace` seconds (20 s at most).
  let dirState = "off", dirGame = "", loadSince = 0, interUntil = 0, sim = null, dirLast = null;
  const dirOn = () => opt.dir || !!sim;
  function dirSet(s) {
    if (s === dirState) return;
    dirState = s;
    const b = document.body;
    for (const k of ["lobby", "loading", "game", "inter"]) b.classList.toggle("dir-" + k, s === k);
    b.classList.toggle("dir", s !== "off");
    b.classList.toggle("dir-qr-badge", s === "game" && opt.gameqr === "badge");
    b.classList.toggle("dir-qr-hide", s === "game" && opt.gameqr === "hide");
    dirPaint();
  }
  let dcQrUrl = "";
  function dirPaint() {
    const d = sim?.d || dirLast || {}, card = $("dir-card"), ban = $("dir-banner");
    card.hidden = !(dirState === "lobby" || dirState === "inter");
    ban.hidden = dirState !== "loading";
    if (dirState === "loading") $("dir-banner-text").textContent = `Loading ${d.game || "the next game"}${d.system ? " · " + d.system : ""}…`;
    if (card.hidden) return;
    const qr = d.qr, url = d.on && qr?.url && (qr.open > 0 || d.streamer || qr.force || d.forceQr) ? qr.url : "";
    $("dc-qr").hidden = !url;
    if (url && url !== dcQrUrl) {
      dcQrUrl = url;
      try { const g = window.qrcode(0, "M"); g.addData(url); g.make(); $("dc-qrimg").src = g.createDataURL(12, 2); } catch { $("dc-qr").hidden = true; dcQrUrl = ""; }
    }
    $("dc-qrtext").textContent = !qr ? "" : qr.open > 0 ? `Scan to join · ${qr.open} seat${qr.open === 1 ? "" : "s"} open` : d.streamer ? "Scan to join the queue" : "Scan to watch";
    $("dc-kicker").textContent = dirState === "inter" ? "Intermission" : d.on ? (d.game ? "Up next" : "Picking a game") : "RetroDuck";
    $("dc-title").textContent = dirState === "inter" ? (dirGame ? `That was ${dirGame}` : "Thanks for playing") : d.on ? (d.game || "Next game soon") : "Next game soon";
    const nx = $("dc-next"); nx.replaceChildren();
    for (const u of (d.upNext || []).slice(0, 5)) { const li = el("li"); li.append(el("b", "", u.game), el("span", "", u.system ? " · " + u.system : "")); nx.append(li); }
    $("dc-next-t").hidden = !nx.children.length;
    const se = $("dc-seats"); se.replaceChildren();
    for (const s of d.seats || []) se.append(el("li", "", `P${s.slot + 1} ${s.name}`));
    $("dc-seats-t").hidden = !se.children.length;
  }
  function director(d) {
    dirLast = d;
    if (!dirOn() || sim) return;
    const playing = !!d?.on && ["loading", "countdown", "playing"].includes(d.phase);
    if (playing) {
      if (d.game !== dirGame || dirState === "lobby" || dirState === "inter" || dirState === "off") { dirGame = d.game || ""; loadSince = performance.now(); framesSince = 0; dirSet("loading"); }
    } else if (dirState === "game" || dirState === "loading") { interUntil = performance.now() + 8000; dirSet("inter"); }
    else if (dirState !== "inter") dirSet("lobby");
    if (!d?.on) holdEnd();
    dirPaint();
  }
  setInterval(() => {
    if (!dirOn() || sim) return;
    const now = performance.now();
    if (dirState === "inter" && now > interUntil) dirSet("lobby");
    if (dirState === "loading" && dirLast?.phase === "playing") {
      const frames = !opt.video || opt.demo || (framesSince && now - lastFrame < 1500);
      if ((frames && now - Math.max(framesSince || now, loadSince) >= opt.grace * 1000) || now - loadSince > 20000) dirSet("game");
    }
  }, 250);
  // 🧪 the Studio's "Simulate a game switch": lobby -> loading -> game -> intermission with sample data, then back
  // to the real lobby. Nothing is sent anywhere.
  window.RD_DIRECTOR_SIM = () => {
    clearTimeout(sim?.t);
    const now = Date.now(), base = dirLast?.on ? dirLast : { on: true, seats: [{ slot: 0, name: "You" }, { slot: 1, name: "Player Two" }] };
    const d = { ...base, on: true, game: "Mario Kart 64", system: "Nintendo 64", qr: base.qr || { open: 2, url: "https://duck.example.com/?join=DEMO&sit=1" },
      upNext: base.upNext?.length ? base.upNext : [{ game: "Bomberman '94", system: "PC Engine" }, { game: "Contra III", system: "SNES" }] };
    const steps = [["lobby", 3000], ["loading", 2500], ["game", 5000], ["inter", 3500]];
    let i = 0;
    const step = () => {
      if (i >= steps.length) { sim = null; dirState = "off"; dirGame = ""; for (const k of ["dir", "dir-lobby", "dir-loading", "dir-game", "dir-inter", "dir-qr-badge", "dir-qr-hide"]) document.body.classList.remove(k); $("dir-card").hidden = $("dir-banner").hidden = true; if (dirLast) director(dirLast); return; }
      const [s, ms] = steps[i++];
      dirGame = d.game; sim.d = d; dirSet(s);
      sim.t = setTimeout(step, ms);
    };
    sim = { d, t: 0, at: now }; dirState = "off"; step();
    return true;
  };

  // ---- 🎨 the hub's theme (sent by the hub page; theme=0 keeps the classic look). Colors only go in as CSS
  // custom properties, after the hub checked each is a #rrggbb color.
  let themeJ = "", lastTheme = null;
  function applyTheme(t) {
    lastTheme = t;
    if (opt.studio && custom?.studio?.useLook) return;     // the Studio's own look wins (studioLook)
    const j = t ? JSON.stringify(t) : "";
    if (j === themeJ) return;
    themeJ = j;
    const rs = document.documentElement.style, H = /^#[0-9a-f]{6}$/i;
    const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
    for (const k of ["--accent", "--ink", "--muted", "--panel", "--line", "--on-accent", "--ov-font"]) rs.removeProperty(k);
    document.body.classList.remove("hub-theme");
    if (!t || !H.test(t.accent || "")) return;
    rs.setProperty("--accent", t.accent);
    if (H.test(t.text || "")) rs.setProperty("--ink", t.text);
    if (H.test(t.muted || "")) rs.setProperty("--muted", t.muted);
    if (H.test(t.panel || t.bg || "")) rs.setProperty("--panel", rgba(t.panel || t.bg, .86));
    if (H.test(t.line || "")) rs.setProperty("--line", rgba(t.line, .9));
    if (H.test(t.onAccent || "")) rs.setProperty("--on-accent", t.onAccent);
    if (typeof t.font === "string" && /^[A-Za-z0-9 ,"'-]{1,200}$/.test(t.font)) { rs.setProperty("--ov-font", t.font); document.body.classList.add("hub-theme"); }
  }
  if (opt.video) $("feed-box").hidden = false;

  // ---- 🔳 Streamer Mode: join QR, 🎨 custom layout + 🖼 PNG layers, local pads, gamepadviewer (rebuilt 2026-11-30)
  let qrUrl = "", custom = null, lastRemoteIn = 0;
  function renderQr(d) {
    const box = $("qrbox");
    if (!opt.qr) { box.hidden = true; return; }
    const st = d?.qr, force = !!(st?.force || d?.forceQr);
    // shown while seats are open and the game hasn't started; a full Streamer Mode lobby still has the line; Force QR = always.
    // No public address = no link from the hub = no QR (never a LAN address on stream).
    let show = !!(d?.on && st?.url) && (force || (!st.started && (st.open > 0 || !!d.streamer)));
    // persist: also in game while a seat is open (as a badge); gone once every seat is taken, back when one opens
    const badge = opt.qrmode === "persist" && !force && !!(d?.on && st?.url && st.started) && st.open > 0;
    if (badge) show = true;
    box.hidden = !show;
    box.classList.toggle("qr-badge", badge);
    if (!show) return;
    $("qrtext").textContent = st.open === 0 ? (d.streamer ? "Scan to Join Queue" : "Scan to watch") : `Scan to join · ${st.open} seat${st.open === 1 ? "" : "s"} open`;
    if (st.url !== qrUrl) {
      qrUrl = st.url;
      // a 4-module quiet zone (the QR standard's) inside the white card, so phones lock on fast from across a room
      try { const g = window.qrcode(0, "M"); g.addData(st.url); g.make(); $("qrimg").src = g.createDataURL(8, 4); }
      catch (e) { console.warn("join QR", e); box.hidden = true; qrUrl = ""; }
    }
    qrPlace();
  }
  // 🔳 the QR's size and spot (not in 🎨 Custom, which has its own box). Never under 110 px at 1080p (a phone across
  // the room can't read smaller); in game 60% of its lobby size. It never covers the game picture: if its corner (or
  // custom spot) lands on it, it moves into the widest free margin beside it, shrinking down to the 110 px floor.
  function qrPlace() {
    const box = $("qrbox");
    if (box.hidden || opt.preset === "custom" || !opt.qr) return;
    const vert = document.body.classList.contains("l-vertical"), base = vert ? innerWidth : innerHeight;
    const k = base / 1080, u = base / 54 * opt.scale, m = Math.round(u);
    const badge = box.classList.contains("qr-badge") || (document.body.classList.contains("dir-qr-badge"));
    const floor = Math.round(110 * k), pad = Math.round(u);          // the card's padding: 0.5u each side
    const st = box.style;
    st.width = Math.max(floor, Math.round((badge ? opt.qrs * 0.6 : opt.qrs) * k)) + pad + "px";
    st.left = st.top = st.right = st.bottom = "";
    let bw = box.offsetWidth, bh = box.offsetHeight;
    if (!bw) return;                                                  // hidden by a scene (director lobby)
    const lift = document.body.classList.contains("l-bar") && !vert ? Math.round(u * 5.5) : m;
    let x, y;
    if (opt.qrc === "custom") { x = opt.qrx * innerWidth / 1920; y = opt.qry * innerHeight / 1080; }
    else { x = opt.qrc[1] === "l" ? m : innerWidth - bw - m; y = opt.qrc[0] === "t" ? m : innerHeight - bh - lift; }
    x = Math.max(0, Math.min(innerWidth - bw, x)); y = Math.max(0, Math.min(innerHeight - bh, y));
    const fb = $("feed-box"), g = !fb.hidden && fb.offsetWidth ? $("scr").getBoundingClientRect() : null;
    const hit = (x0, y0, w, h) => g && g.width > 2 && g.height > 2 && x0 < g.right && x0 + w > g.left && y0 < g.bottom && y0 + h > g.top;
    if (hit(x, y, bw, bh)) {
      const text = bh - bw;                                          // the line under the code
      const sides = [["l", g.left - 2 * m], ["r", innerWidth - g.right - 2 * m], ["t", g.top - 2 * m - text], ["b", innerHeight - g.bottom - 2 * m - text]]
        .map(([s, room]) => [s, Math.min(bw, room)]).filter(([, w]) => w >= floor + pad).sort((a, b) => b[1] - a[1]);
      if (sides.length) {
        const [s, w] = sides[0];
        if (w < bw) { st.width = w + "px"; bh = box.offsetHeight; bw = box.offsetWidth; }
        if (s === "l") x = g.left - m - bw; else if (s === "r") x = g.right + m;
        else if (s === "t") y = g.top - m - bh; else y = g.bottom + m;
        if (s === "l" || s === "r") y = Math.max(0, Math.min(innerHeight - bh, y)); else x = Math.max(0, Math.min(innerWidth - bw, x));
      }                                                               // no free margin at all (a full-frame game): its corner
    }
    st.left = Math.round(x) + "px"; st.top = Math.round(y) + "px"; st.right = st.bottom = "auto";
  }
  addEventListener("resize", qrPlace);
  setInterval(qrPlace, 1000);          // the picture moves (bezel loaded, new game size, a scene change): follow it
  // preset=custom: the owner's boxes (1920x1080 canvas, scaled to this page) + up to 3 PNG layers
  function applyCustom(c) {
    if (opt.preset !== "custom" || !c?.widgets) return;
    custom = c;
    const sx = innerWidth / 1920, sy = innerHeight / 1080;
    const place = (node, b) => {
      if (!node || !b) return;
      const st = node.style;
      st.position = "absolute"; st.left = b.x * sx + "px"; st.top = b.y * sy + "px"; st.width = b.w * sx + "px"; st.height = b.h * sy + "px";
      st.right = "auto"; st.bottom = "auto"; st.transform = "none"; st.maxWidth = "none";
      node.classList.toggle("cust-off", !b.on);
    };
    place($("qrbox"), c.widgets.qr); place($("hud"), c.widgets.seats); place($("inputs"), c.widgets.inputs); place($("gpv"), c.widgets.inputs);
    place($("feed-box"), c.widgets.game);
    const wrap = $("pngs");
    wrap.querySelectorAll("img").forEach(n => n.remove());
    webLayers(wrap, opt.webs ? c.webs : [], sx, sy);      // webs=0: the Overlay Studio draws them itself, on top
    if (opt.studio) studioLook(c.studio);
    for (const p of c.pngs || []) {
      if (!p?.v || !p.on || !opt.key) continue;
      const img = el("img"); img.alt = "";
      img.src = `/overlay/png?key=${encodeURIComponent(opt.key)}&slot=${p.slot}&v=${p.v}`;
      Object.assign(img.style, { left: p.x * sx + "px", top: p.y * sy + "px", width: p.w * sx + "px", height: p.h * sy + "px",
        opacity: String((p.opacity ?? 100) / 100), zIndex: String(p.z ?? 1) });
      wrap.append(img);
    }
  }
  // 🌐 web layers (an alerts box, a chat widget): a frame per layer, kept alive across updates so an alert that is
  // playing isn't reloaded; moved/resized in place, rebuilt only when its address changes. The page's CSP only
  // allows the origins saved when it loaded, so a new one reloads the overlay once (not in previews).
  let webOrigins = null;
  function webLayers(wrap, list, sx, sy) {
    const want = new Map();
    for (const w of Array.isArray(list) ? list : []) if (w?.on && typeof w.url === "string" && /^https:\/\//.test(w.url)) want.set(String(w.slot), w);
    const origins = [...want.values()].map(w => { try { return new URL(w.url).origin; } catch { return ""; } }).filter(Boolean);
    if (!opt.demo) {
      if (webOrigins && origins.some(o => !webOrigins.includes(o))) return location.reload();
      if (!webOrigins) webOrigins = origins;
    }
    for (const f of [...wrap.querySelectorAll("iframe")]) { const w = want.get(f.dataset.slot); if (!w || f.dataset.url !== w.url) f.remove(); }
    for (const [slot, w] of want) {
      let f = wrap.querySelector(`iframe[data-slot="${slot}"]`);
      if (!f) {
        f = el("iframe"); f.dataset.slot = slot; f.dataset.url = w.url; f.title = `Web layer ${slot}`; f.tabIndex = -1;
        // its own origin's scripts only: no top navigation, popups, forms to us, camera or mic; no overlay key in the Referer
        f.setAttribute("sandbox", "allow-scripts allow-same-origin");
        // credentialless: this page is cross-origin isolated (COEP require-corp), which refuses outside frames that
        // don't opt in (widget sites don't). A credentialless frame loads without cookies and is allowed (fixed 2026-12-06).
        f.setAttribute("credentialless", "");
        f.referrerPolicy = "no-referrer"; f.allow = "autoplay"; f.loading = "eager";
        f.src = w.url; wrap.append(f);
      }
      Object.assign(f.style, { left: w.x * sx + "px", top: w.y * sy + "px", width: w.w * sx + "px", height: w.h * sy + "px",
        opacity: String((w.opacity ?? 100) / 100), zIndex: String(w.z ?? 2) });
    }
  }
  addEventListener("resize", () => { if (custom) applyCustom(custom); });
  // 🎬 the Studio's look (when "Restyle the HUD" is on): only checked #rrggbb colors and a font from a fixed list.
  const ST_FONT = { bahnschrift: '"Bahnschrift SemiCondensed", "Bahnschrift", Arial, sans-serif', pixel: '"Press Start 2P", "Pixel Operator", ui-monospace, monospace',
    rajdhani: '"Rajdhani", "Bahnschrift SemiCondensed", Arial, sans-serif', mono: '"JetBrains Mono", Consolas, ui-monospace, monospace', inter: '"Inter", "Segoe UI", Arial, sans-serif' };
  function studioLook(s) {
    const rs = document.documentElement.style, H = /^#[0-9a-f]{6}$/i;
    for (const k of ["--st-font", "--st-radius"]) rs.removeProperty(k);
    document.body.classList.toggle("studio-look", !!s?.useLook); document.body.classList.remove("studio-font");
    if (!s?.useLook) { applyTheme(lastTheme); return; }
    themeJ = "studio";
    const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
    if (H.test(s.accent || "")) rs.setProperty("--accent", s.accent);
    if (H.test(s.text || "")) rs.setProperty("--ink", s.text);
    if (H.test(s.surface || "")) rs.setProperty("--panel", rgba(s.surface, Math.min(100, Math.max(0, Number(s.bgAlpha) || 0)) / 100));
    if (H.test(s.line || "")) rs.setProperty("--line", rgba(s.line, .16));
    const f = s.font === "custom" && /^[A-Za-z0-9 ,'-]{1,80}$/.test(s.fontCustom || "") ? s.fontCustom + ", sans-serif" : ST_FONT[s.font];
    if (f) { rs.setProperty("--st-font", f); document.body.classList.add("studio-font"); }
  }
  // 🎮 pads=1: this PC's own controllers (local couch) in the controller display; a remote feed wins for 2 s
  if (opt.pads) {
    // standard gamepad button -> the hub's input bit (B Y SELECT START UP DOWN LEFT RIGHT A X L R L2 R2 L3 R3)
    const MAP = [[0, 0], [1, 8], [2, 1], [3, 9], [4, 10], [5, 11], [6, 12], [7, 13], [8, 2], [9, 3], [10, 14], [11, 15], [12, 4], [13, 5], [14, 6], [15, 7]];
    const v = n => Math.round(Math.max(0, Math.min(1, n)) * 255);
    const tick = () => {
      if (Date.now() - lastRemoteIn > 2000) {
        const rows = [];
        for (const g of navigator.getGamepads?.() || []) {
          if (!g || g.index > 3) continue;
          let b = 0;
          for (const [i, bit] of MAP) if (g.buttons[i]?.pressed) b |= 1 << bit;
          const x = g.axes[0] || 0, y = g.axes[1] || 0;
          rows.push([g.index, b, [v(x), v(-x), v(y), v(-y)]]);
        }
        if (rows.length) onInputs(JSON.stringify({ t: "in", p: rows }), true);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  // 🎮 gpv=1: gamepadviewer.com in a frame (its own page; it reads the controllers of the PC running OBS)
  if (opt.gpv) { const f = $("gpv"); f.setAttribute("credentialless", ""); f.src = "https://gamepadviewer.com/?p=1&s=7"; f.hidden = false; }

  // ---- live connection: reconnect with backoff (1 s, 2 s, 4 s ... 15 s); a clean standby while it's down.
  let es = null, wait = 1000, retryT = 0, staleT = 0;
  function connect() {
    T.clear(retryT);
    const url = `/overlay/events?key=${encodeURIComponent(opt.key)}${opt.room ? "&room=" + opt.room : ""}${opt.code ? "&code=1" : ""}${opt.video ? "" : "&video=0"}${opt.bezel ? "&bezel=1" : ""}${opt.qr ? "&qr=1" : ""}`;
    es = new EventSource(url);
    es.addEventListener("open", () => { wait = 1000; });
    es.addEventListener("state", e => {
      let d = null; try { d = JSON.parse(e.data); } catch { return; }
      T.clear(staleT); staleT = 0;
      clockFrom(d);
      render(d); prev = d;
      renderQr(d); applyCustom(d.custom); director(d);
    });
    es.addEventListener("tick", e => { try { clockFrom(JSON.parse(e.data)); } catch {} });
    es.addEventListener("toast", e => {
      try {
        const t = JSON.parse(e.data);
        if (!t.room) return toast(t.kind === "ach" ? "ach" : t.kind === "leave" ? "leave" : t.kind === "fx" ? "fx" : t.kind === "join" ? "join" : "save", t.text);
        toast(t.kind === "ach" ? "ach" : t.kind === "fx" ? "fx" : "save", t.kind === "ach" ? `🏆 ${t.name} ${t.text}` : t.kind === "fx" ? `🎲 ${t.name}: ${t.text}` : `💾 ${t.name}: ${t.text}`);
      } catch {}
    });
    es.addEventListener("chat", e => { try { chatLine(JSON.parse(e.data)); } catch {} });
    es.addEventListener("chatdel", e => { try { chatDel(JSON.parse(e.data)); } catch {} });
    es.addEventListener("feed", e => { try { const f = JSON.parse(e.data); if (f.id !== feedId) { feedClose(); feedId = f.id; } if (!f.on) feedClose(); } catch {} });
    es.addEventListener("signal", e => { try { onSignal(JSON.parse(e.data)); } catch {} });
    es.addEventListener("error", () => {
      es.close();
      // 2.5 s after the FIRST drop (not reset by each failed retry): standby instead of stale data; brief blips don't flash.
      if (!staleT) staleT = T.set(() => { render({ on: false, offline: true }); prev = null; feedClose(); }, 2500);
      retryT = T.set(connect, wait);
      wait = Math.min(15000, wait * 2);
    });
  }

  // ---- 🪟 Pop-out capture window (popout=1): the same overlay in a plain browser window, for apps that capture a
  // window rather than host a Browser Source (OBS Window Capture, Streamlabs, Discord, Firefox / Chrome screen share,
  // virtual cameras). Background: transparent (default; a normal window shows its own blank colour there), chroma
  // green #00FF00, chroma magenta #FF00FF or black. Mirror (scaleX(-1)) / flip (scaleY(-1)) for captures that come out
  // reversed. URL: bg=transparent|green|magenta|black, flipX=1, flipY=1, w= h= (window size). The toolbar shows only
  // while the mouse moves over the window (drag it by holding it anywhere but a button); keys B background, 1-4 pick
  // one, X mirror, Y flip, H keep the toolbar shown. Only 2D transforms and flat colours: no backdrop-filter, 3D or
  // WebGL, which come out black in Windows Graphics Capture / BitBlt. Changes go in the URL (replaceState), so a
  // reload keeps them, and the hub's OBS dialog can change them live over a BroadcastChannel (same browser only).
  function popout() {
    const BGS = [["transparent", "Transparent"], ["green", "Green"], ["magenta", "Magenta"], ["black", "Black"]];
    const look = { bg: BGS.some(b => b[0] === q.get("bg")) ? q.get("bg") : "transparent", flipX: q.get("flipX") === "1", flipY: q.get("flipY") === "1" };
    document.body.classList.add("popout");
    // Everything the overlay draws goes in one stage, so mirror / flip turn the whole picture but not the toolbar.
    const stage = el("div"); stage.id = "stage";
    for (const n of [...document.body.children]) if (n.tagName !== "SCRIPT") stage.append(n);
    document.body.prepend(stage);

    const bar = el("div", "pop-bar"); bar.setAttribute("role", "toolbar"); bar.setAttribute("aria-label", "Pop-out window");
    const grip = el("span", "pop-grip", "⠿"); grip.title = "Hold and drag to move this bar out of the way (double-click: back to the top)";
    const bgBtns = BGS.map(([id, label], i) => { const b = el("button", "pop-b", label); b.type = "button"; b.dataset.bg = id; b.title = `Background: ${label} (key ${i + 1})`; return b; });
    bgBtns.forEach(b => { const s = el("span", "pop-sw pop-sw-" + b.dataset.bg); s.setAttribute("aria-hidden", "true"); b.prepend(s); });
    const mx = el("button", "pop-b", "⇋ Mirror"); mx.type = "button"; mx.title = "Mirror left/right (key X)";
    const my = el("button", "pop-b", "⇵ Flip"); my.type = "button"; my.title = "Flip upside down (key Y)";
    const size = el("select", "pop-size"); size.title = "Window size (works on windows the hub opened)";
    for (const [w, h] of [[1280, 720], [1920, 1080], [960, 540], [1080, 1920], [540, 960]]) { const o = el("option", "", `${w} × ${h}`); o.value = `${w}x${h}`; size.append(o); }
    const now = el("span", "pop-now");
    const pin = el("button", "pop-b", "📌"); pin.type = "button"; pin.title = "Keep this bar shown (key H). It shows in the capture while it's shown!";
    bar.append(grip, ...bgBtns, el("span", "pop-sep"), mx, my, el("span", "pop-sep"), size, now, pin, el("span", "pop-keys", "Keys: B · 1-4 · X · Y · H"));
    document.body.append(bar);

    let bc = null;
    try { bc = new BroadcastChannel("rh-overlay-popout"); } catch {}
    function apply(tell) {
      const h = document.documentElement;
      for (const [id] of BGS) h.classList.toggle("pop-bg-" + id, look.bg === id);
      document.body.classList.toggle("pop-flipx", look.flipX); document.body.classList.toggle("pop-flipy", look.flipY);
      bgBtns.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.bg === look.bg)));
      mx.setAttribute("aria-pressed", String(look.flipX)); my.setAttribute("aria-pressed", String(look.flipY));
      const u = new URL(location.href);
      if (look.bg === "transparent") u.searchParams.delete("bg"); else u.searchParams.set("bg", look.bg);
      for (const k of ["flipX", "flipY"]) if (look[k]) u.searchParams.set(k, "1"); else u.searchParams.delete(k);
      try { history.replaceState(null, "", u); } catch {}
      document.title = `RetroDuck · Pop-out (${BGS.find(b => b[0] === look.bg)[1]}${look.flipX ? ", mirrored" : ""}${look.flipY ? ", flipped" : ""})`;
      dispatchEvent(new Event("rh-popflip"));
      if (tell) try { bc?.postMessage({ t: "state", ...look }); } catch {}
    }
    if (bc) bc.onmessage = e => {
      const m = e.data || {};
      if (m.t === "hello") return bc.postMessage({ t: "state", ...look });
      if (m.t !== "look") return;
      if (BGS.some(b => b[0] === m.bg)) look.bg = m.bg;
      if (typeof m.flipX === "boolean") look.flipX = m.flipX;
      if (typeof m.flipY === "boolean") look.flipY = m.flipY;
      apply(false);
    };

    // Size: the window.open size is the page size in most browsers; correct the rest once it's loaded.
    function fit(w, h) { try { resizeBy(w - innerWidth, h - innerHeight); } catch {} }
    const showSize = () => { now.textContent = `${innerWidth} × ${innerHeight}`; size.value = `${innerWidth}x${innerHeight}`; };
    addEventListener("resize", showSize); showSize();
    const W = Number(q.get("w")) || 0, H = Number(q.get("h")) || 0;
    if (W >= 320 && H >= 240 && W <= 3840 && H <= 3840) addEventListener("load", () => setTimeout(() => { if (innerWidth !== W || innerHeight !== H) fit(W, H); }, 200));
    size.addEventListener("change", () => { const [w, h] = size.value.split("x").map(Number); fit(w, h); });

    // The toolbar: shown while the mouse moves over the window (and 2.5 s after), never otherwise.
    let hideT = 0, pinned = false, over = false, drag = null;
    const hide = () => { if (pinned || over || drag) return; document.body.classList.remove("pop-ui"); };
    const show = () => { document.body.classList.add("pop-ui"); T.clear(hideT); hideT = T.set(hide, 2500); };
    addEventListener("mousemove", show);
    document.documentElement.addEventListener("mouseleave", () => { over = false; T.clear(hideT); hide(); });
    bar.addEventListener("mouseenter", () => { over = true; });
    bar.addEventListener("mouseleave", () => { over = false; show(); });
    const setPin = v => { pinned = v; pin.setAttribute("aria-pressed", String(v)); if (v) document.body.classList.add("pop-ui"); else show(); };
    bar.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b === pin) return setPin(!pinned);
      if (b.dataset.bg) look.bg = b.dataset.bg; else if (b === mx) look.flipX = !look.flipX; else if (b === my) look.flipY = !look.flipY;
      apply(true);
    });
    addEventListener("keydown", e => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.target.closest?.("select")) return;
      const k = e.key.toLowerCase();
      if (k === "b") look.bg = BGS[(BGS.findIndex(b => b[0] === look.bg) + 1) % BGS.length][0];
      else if (/^[1-4]$/.test(k)) look.bg = BGS[Number(k) - 1][0];
      else if (k === "x" || k === "m") look.flipX = !look.flipX;
      else if (k === "y" || k === "f") look.flipY = !look.flipY;
      else if (k === "h") return setPin(!pinned);
      else return;
      e.preventDefault(); apply(true);       // keys change the picture without showing the toolbar
    });

    // Drag the toolbar out of the way: press and hold it anywhere but a button / the size list, then move. Where it
    // was left is remembered in this browser (a convenience only: without it the bar sits at the top centre).
    const place = (x, y) => {
      const r = bar.getBoundingClientRect();
      x = Math.max(0, Math.min(innerWidth - r.width, x)); y = Math.max(0, Math.min(innerHeight - r.height, y));
      bar.style.left = x + "px"; bar.style.top = y + "px"; bar.classList.add("moved");
      return [Math.round(x), Math.round(y)];
    };
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("rh-popbar") || "null"); } catch {}
    if (Array.isArray(saved)) { bar.style.left = saved[0] + "px"; bar.style.top = saved[1] + "px"; bar.classList.add("moved"); }
    bar.addEventListener("pointerdown", e => {
      if (e.button !== 0 || e.target.closest("button, select")) return;
      const r = bar.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
      try { bar.setPointerCapture(e.pointerId); } catch {}
      bar.classList.add("dragging"); e.preventDefault();
    });
    bar.addEventListener("pointermove", e => { if (drag && e.pointerId === drag.id) drag.at = place(e.clientX - drag.dx, e.clientY - drag.dy); });
    const drop = e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.at) try { localStorage.setItem("rh-popbar", JSON.stringify(drag.at)); } catch {}
      drag = null; bar.classList.remove("dragging"); show();
    };
    bar.addEventListener("pointerup", drop); bar.addEventListener("pointercancel", drop);
    grip.addEventListener("dblclick", () => { bar.style.left = bar.style.top = ""; bar.classList.remove("moved"); try { localStorage.removeItem("rh-popbar"); } catch {} });
    addEventListener("resize", () => { if (bar.classList.contains("moved") && document.body.classList.contains("pop-ui")) place(parseFloat(bar.style.left) || 0, parseFloat(bar.style.top) || 0); });

    // Covered / minimised and back: make sure the game video is still playing.
    document.addEventListener("visibilitychange", () => { if (!document.hidden && video.srcObject && video.paused) play(); });
    apply(true);
  }

  if (opt.demo) {          // the hub's OBS dialog preview: sample data, nothing fetched
    const now = Date.now(), dm = q.get("demomode") || "";
    const demo = { on: true, game: "Super Mario World", system: "SNES", phase: "playing", watching: 3, streamer: true, waiting: 4, cover: null,
      code: opt.code ? "K7QM2X" : undefined, next: ["PixelPal", "Koopa_Kid"], chat: true,
      upNext: [{ game: "Mario Kart 64", system: "Nintendo 64" }, { game: "Bomberman '94", system: "PC Engine" }, { game: "Contra III", system: "SNES" }, { game: "Sonic 2", system: "Genesis" }],
      seats: [{ slot: 0, name: "You", host: true, status: "ok", voice: true }, { slot: 1, name: "Player Two", status: "ok", ends: now + 272000 },
        { slot: 2, name: "LaggyLuigi", status: "lag" }],
      rotateAt: dm === "speedrun" ? null : now + 272000, fx: dm === "chaos" ? [{ code: "flip", label: "Upside down", by: "ChatGremlin", until: now + 9e9 }] : [],
      shuffle: dm === "shuffle" ? { n: 5, cur: "Super Mario World", beaten: 2, done: false } : null,
      timer: dm === "speedrun" ? { state: "run", startAt: now - 754321, ms: 754321, splits: [201000, 455500, 640250], n: 3 } : null };
    if (dm === "speedrun") { demo.streamer = false; demo.seats = [demo.seats[0]]; demo.watching = 0; }
    if (opt.qr) {             // the customizer's / OBS dialog's lobby states: waiting (QR shows), full, started
      const mk = opt.mock || "waiting";
      demo.qr = { total: 4, open: mk === "full" ? 0 : 2, started: mk === "started", force: false, url: "https://duck.example.com/?join=K7QM2X&sit=1" };
      demo.phase = mk === "started" ? "playing" : "lobby";
    }
    try { const lj = q.get("layoutjson"); if (lj) demo.custom = JSON.parse(lj); } catch {}
    $("feed-box").classList.add("live", "demo-game");
    render(demo); prev = demo;
    renderQr(demo); applyCustom(demo.custom); director(demo);
    [["PixelPal", "#ff7ab6", "gg that jump"], ["Koopa_Kid", "#7dd3fc", "!flip"], ["ModDuck", "#a3e635", "welcome in everyone", true]]
      .forEach(([name, color, text, mod]) => chatLine({ name, color, text, mod }));
    if (opt.inputs) {                    // a few fake presses so the preview shows the controller display
      let i = 0; const seq = [[1 << 8, [0, 0, 0, 0]], [1 << 7, [255, 0, 0, 0]], [(1 << 7) | (1 << 0), [255, 0, 0, 200]], [0, [0, 0, 0, 0]]];
      setInterval(() => { const [b, a] = seq[i++ % seq.length]; onInputs(JSON.stringify({ t: "in", p: [[0, b, a], [1, (b >> 1), a.slice().reverse()]] })); }, 400);
    }
    if (q.get("demotoast") !== "0") setTimeout(() => toast("ach", "🏆 Player Two unlocked \"Star Road\""), 600);
  } else if (!opt.key) {
    render({ on: false }); $("standby-text").textContent = "Copy this overlay's link from RetroDuck (☰ > 📺 OBS overlay).";
  } else connect();
})();
