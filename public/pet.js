// 🐣 Pocket Duck: a small virtual pet (original design: the RetroDuck mascot on a 4-shade LCD). It hatches, grows
// (egg -> duckling -> duck -> elder) and gets hungry, bored, tired and messy in real time, also while the page is closed
// (caught up in 10-minute steps, at most a week). It never dies: neglect makes it sick and sad until you care for it.
// Saved in this browser per account (localStorage rh-pet:<account id>). Keys / mouse / touch / gamepad.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const cv = $("pet-cv"), cx = cv.getContext("2d");
  const C = ["#9bbc0f", "#8bac0f", "#306230", "#0f380f"];          // LCD shades: background … darkest
  const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
  let key = "rh-pet:guest", s = null, sel = 0, game = null, msgT = 0, frame = 0;

  // ---- sprites (16 x 16; . = clear, 1-3 = LCD shades)
  const SPR = {
    egg: ["......3333......", "....33111133....", "...3111111113...", "..311111111113..", "..311112211113..", ".31111111111113.",
      ".31112111111113.", ".31111111121113.", ".31111111111113.", ".31111211111113.", "..311111111113..", "..311111111113..",
      "...3111111113...", "....33111133....", "......3333......", "................"],
    duck: ["................", ".....3333.......", "....311113......", "...31113113.....", "...3111111333...", "...311111132223.",
      "...3333333322223", "...3222223.3333.", "..31111111113...", ".3111111111113..", ".31111111111113.", ".31111111111113.",
      "..311111111113..", "...3311111133...", ".....32..23.....", "....333..333...."],
    sleep: ["................", "................", "................", "................", ".....3333.......", "....311113......",
      "...3333333......", "...3222223333...", "..31111111113...", ".3111111111113..", ".31111111111113.", ".31111111111113.",
      "..311111111113..", "...3311111133...", ".....32..23.....", "....333..333...."],
  };
  const SMALL = (rows) => rows.map(r => r.replace(/\./g, "."));   // duckling uses the same art drawn smaller

  // ---- state
  const fresh = () => ({ born: Date.now(), last: Date.now(), food: 80, fun: 80, energy: 90, clean: 100, poop: 0, sick: false, asleep: false, low: 0, name: "Duck" });
  function save() { try { localStorage.setItem(key, JSON.stringify(s)); } catch {} }
  function stage() {
    const age = Date.now() - s.born;
    return age < 2 * MIN ? "egg" : age < DAY ? "duckling" : age < 7 * DAY ? "duck" : "elder";
  }
  const clamp = v => Math.max(0, Math.min(100, v));
  function step(ms) {                       // ms of time passing
    const h = ms / HOUR;
    if (stage() === "egg") return;
    s.food = clamp(s.food - 12 * h); s.fun = clamp(s.fun - 10 * h);
    if (s.asleep) { s.energy = clamp(s.energy + 25 * h); if (s.energy >= 100) s.asleep = false; }
    else s.energy = clamp(s.energy - 8 * h);
    s.clean = clamp(s.clean - (6 + 8 * s.poop) * h);
    s.poopT = (s.poopT || 0) + (s.asleep ? 0 : ms);
    if (s.poopT > 3 * HOUR && s.poop < 4) { s.poop++; s.poopT = 0; }
    const neglected = s.food < 1 || s.clean < 1 || s.poop >= 3;
    s.low = neglected ? (s.low || 0) + ms : 0;
    if (s.low > 2 * HOUR) s.sick = true;
  }
  function catchUp() {
    let gap = Math.min(Date.now() - s.last, 7 * DAY);
    while (gap > 0) { const d = Math.min(gap, 10 * MIN); step(d); gap -= d; }
    s.last = Date.now();
  }

  // ---- actions
  const ACTS = [
    { id: "feed", label: "🍞 Feed", ok: () => !s.asleep, run: () => { if (s.food > 95) return say("Not hungry!"); s.food = clamp(s.food + 30); s.poopT = (s.poopT || 0) + HOUR; say("Yum!"); } },
    { id: "play", label: "🎾 Play", ok: () => !s.asleep && !s.sick, run: () => startGame() },
    { id: "clean", label: "🧽 Clean", ok: () => !s.asleep, run: () => { if (!s.poop && s.clean > 90) return say("Already clean"); s.poop = 0; s.clean = 100; say("Squeaky!"); } },
    { id: "lights", label: "💡 Lights", ok: () => true, run: () => { s.asleep = !s.asleep; say(s.asleep ? "Zzz…" : "Good morning!"); } },
    { id: "meds", label: "💊 Medicine", ok: () => s.sick, run: () => { s.sick = false; s.low = 0; s.fun = clamp(s.fun - 10); say("Feeling better"); } },
    { id: "name", label: "✏️ Name", ok: () => true, run: () => { const n = prompt("Your duck's name:", s.name || "Duck"); if (n) { s.name = n.replace(/[^\p{L}\p{N} '\-]/gu, "").slice(0, 16) || s.name; say(`Hi, ${s.name}!`); } } },
  ];
  function act(i) {
    if (game) return;
    const a = ACTS[i]; if (!a || stage() === "egg" || !a.ok()) return;
    a.run(); save(); render();
  }
  function say(t, ms = 2200) { $("pet-msg").textContent = t; clearTimeout(msgT); msgT = setTimeout(() => { $("pet-msg").textContent = ""; }, ms); }

  // mini-game: which way will the duck look? 5 rounds, 3 right = a win
  function startGame() { game = { round: 0, wins: 0, dir: 0 }; say("Left or right? ← →", 4000); render(); }
  function guess(d) {
    if (!game) return;
    game.dir = Math.random() < .5 ? -1 : 1;
    const ok = game.dir === d; if (ok) game.wins++;
    game.round++;
    say(ok ? "Yes! ♪" : "Nope!", 900);
    if (game.round >= 5) {
      const won = game.wins >= 3;
      s.fun = clamp(s.fun + (won ? 35 : 15)); s.energy = clamp(s.energy - 8); s.food = clamp(s.food - 4);
      setTimeout(() => { game = null; say(won ? `${s.name} won! So happy!` : "Fun anyway!"); save(); render(); }, 900);
    }
    render();
  }

  // ---- drawing
  function sprite(rows, x, y, scale = 1, flip = false) {
    rows.forEach((r, j) => [...r].forEach((ch, i) => {
      if (ch === ".") return;
      cx.fillStyle = C[+ch]; cx.fillRect(x + (flip ? 15 - i : i) * scale, y + j * scale, scale, scale);
    }));
  }
  function draw() {
    frame++;
    cx.fillStyle = s?.asleep ? C[2] : C[0]; cx.fillRect(0, 0, 64, 48);
    if (!s) return;
    const st = stage(), bob = frame % 2;
    if (st === "egg") { sprite(SPR.egg, 24, 14 + (frame % 4 === 0 ? 1 : 0)); return; }
    const look = game && game.dir ? game.dir < 0 : frame % 6 < 3;
    const x = game ? 24 : 18 + (frame % 10 < 5 ? frame % 5 : 5 - frame % 5) * 3, y = 18 + (s.asleep ? 0 : bob);
    const rows = s.asleep ? SPR.sleep : SPR.duck;
    if (st === "duckling") sprite(SMALL(rows).filter((_, j) => j % 2 === 0).map(r => [...r].filter((_, i) => i % 2 === 0).join("")), x + 4, y + 10, 1, look);
    else sprite(rows, x, y - (st === "elder" ? 0 : 2), 1, look);
    if (st === "elder") { cx.fillStyle = C[3]; cx.fillRect(x + 2, y + 4, 2, 1); }     // little eyebrow: wisdom
    for (let i = 0; i < s.poop; i++) { cx.fillStyle = C[3]; cx.fillRect(48 + (i % 2) * 6, 38 - Math.floor(i / 2) * 5, 4, 3); cx.fillRect(49 + (i % 2) * 6, 36 - Math.floor(i / 2) * 5, 2, 2); }
    if (s.sick) { cx.fillStyle = C[3]; cx.fillRect(4, 4, 5, 1); cx.fillRect(6, 2, 1, 5); }          // + sign
    if (s.asleep) { cx.fillStyle = C[1]; ["Z", "z"].forEach((_, i) => cx.fillRect(44 + i * 5, 8 + i * 4 - bob, 3, 3)); }
    const mood = (s.food + s.fun + s.clean) / 3;
    cx.fillStyle = C[3]; if (mood < 30 && !s.asleep) cx.fillRect(x + 14, y - 2, 1, 3);     // sweat drop when unhappy
  }
  function render() {
    const st = stage();
    const bars = [["🍞", "Food", s.food], ["🎾", "Fun", s.fun], ["⚡", "Energy", s.energy], ["🧽", "Clean", s.clean]];
    $("pet-stats").replaceChildren(...bars.map(([ic, n, v]) => {
      const li = document.createElement("li"); if (v < 25) li.className = "low";
      const b = document.createElement("span"); b.className = "bar"; const i = document.createElement("i"); i.style.width = Math.round(v) + "%"; b.append(i);
      li.title = `${n}: ${Math.round(v)}%`; li.append(document.createTextNode(ic), b); return li;
    }));
    $("pet-btns").replaceChildren(...ACTS.map((a, i) => {
      const b = document.createElement("button"); b.type = "button"; b.textContent = a.label;
      b.className = i === sel ? "on" : ""; b.disabled = st === "egg" || !!game || !a.ok();
      b.addEventListener("click", () => { sel = i; act(i); }); return b;
    }));
    const age = Date.now() - s.born, days = Math.floor(age / DAY);
    $("pet-info").textContent = st === "egg" ? "An egg… it's about to hatch."
      : `${s.name} · ${st}${days ? ` · ${days} day${days === 1 ? "" : "s"} old` : ""}${s.sick ? " · sick" : ""}${s.asleep ? " · asleep" : ""}`;
  }

  // ---- input
  function move(d) { if (game) return guess(d); sel = (sel + d + ACTS.length) % ACTS.length; render(); }
  document.addEventListener("keydown", e => {
    if (e.target.closest("input, textarea")) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); move(1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); act(sel); }
  });
  const held = {};
  (function poll() {
    const p = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null;
    if (p) {
      const now = { l: p.buttons[14]?.pressed || p.axes[0] < -.6, r: p.buttons[15]?.pressed || p.axes[0] > .6, a: p.buttons[0]?.pressed };
      if (now.l && !held.l) move(-1); if (now.r && !held.r) move(1); if (now.a && !held.a) act(sel);
      Object.assign(held, now);
    }
    requestAnimationFrame(poll);
  })();

  // ---- start
  (async () => {
    try { const me = await (await fetch("/api/me", { cache: "no-store" })).json(); if (me?.id) key = "rh-pet:" + me.id; } catch {}
    try { s = JSON.parse(localStorage.getItem(key) || "null"); } catch { s = null; }
    if (!s || typeof s.born !== "number") { s = fresh(); say("A new egg!"); }
    catchUp(); save(); render(); draw();
    setInterval(() => { catchUp(); save(); render(); }, 30e3);
    setInterval(draw, 500);
    setInterval(() => { if (stage() !== "egg" && !game) render(); }, 5000);
  })();
})();
