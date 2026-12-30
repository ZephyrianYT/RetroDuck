// "Wave" theme: slow light ribbons drawn on a canvas behind the hub. Only runs while the Wave theme is on, the
// tab is visible and no game is running (body.playing), so it never costs anything during play. Colors follow the
// theme accent. With "reduce motion" it draws one still frame.
(function () {
  "use strict";
  const FPS = 30, SCALE = 0.5;   // half-resolution canvas, blurred by the browser's upscale: soft and cheap
  let cv = null, ctx = null, raf = 0, last = 0, t0 = performance.now();
  const reduce = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  const on = () => document.documentElement.getAttribute("data-theme") === "wave" || document.documentElement.getAttribute("data-fx") === "ribbons";
  const playing = () => document.body && document.body.classList.contains("playing");

  function accent() {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--canary").trim();
    const m = /^#([0-9a-f]{6})$/i.exec(v);
    const n = m ? parseInt(m[1], 16) : 0x8ab4ff;
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }

  function size() {
    if (!cv) return;
    cv.width = Math.max(1, Math.round(innerWidth * SCALE));
    cv.height = Math.max(1, Math.round(innerHeight * SCALE));
  }

  // Three ribbons; each is a bundle of thin lines following summed sines, fading toward the bundle's edges.
  const RIBBONS = [
    { y: .55, amp: .11, len: 1.3, speed: .00011, phase: 0, lines: 16, spread: .07, alpha: .42 },
    { y: .62, amp: .07, len: 1.8, speed: -.00008, phase: 2.1, lines: 12, spread: .045, alpha: .32 },
    { y: .45, amp: .06, len: 2.4, speed: .00006, phase: 4.2, lines: 8, spread: .035, alpha: .22 },
  ];
  function draw(now) {
    const w = cv.width, h = cv.height, [r, g, b] = accent(), t = now - t0;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    const step = Math.max(4, Math.round(w / 90));
    for (const R of RIBBONS) {
      // Soft glow band under the lines.
      const glow = ctx.createLinearGradient(0, (R.y - R.amp - R.spread) * h, 0, (R.y + R.amp + R.spread) * h);
      glow.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
      glow.addColorStop(.5, `rgba(${r}, ${g}, ${b}, ${(R.alpha * .18).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      for (let x = 0; x <= w + step; x += step) {
        const u = x / w, y = R.y - R.spread + R.amp * Math.sin(u * Math.PI * R.len + t * R.speed * 10 + R.phase);
        if (x === 0) ctx.moveTo(x, y * h); else ctx.lineTo(x, y * h);
      }
      for (let x = w + step; x >= 0; x -= step) {
        const u = x / w, y = R.y + R.spread * 1.6 + R.amp * Math.sin(u * Math.PI * R.len + t * R.speed * 10 + R.phase + .5);
        ctx.lineTo(x, y * h);
      }
      ctx.closePath(); ctx.fill();
      for (let i = 0; i < R.lines; i++) {
        const k = i / (R.lines - 1) - .5;                 // -0.5 .. 0.5 across the bundle
        const a = R.alpha * (1 - Math.abs(k) * 1.6);
        if (a <= 0) continue;
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= w + step; x += step) {
          const u = x / w;
          const y = R.y + k * R.spread * (1 + .6 * Math.sin(u * 3 + t * R.speed * 7 + R.phase))
            + R.amp * Math.sin(u * Math.PI * R.len + t * R.speed * 10 + R.phase)
            + R.amp * .45 * Math.sin(u * Math.PI * R.len * 2.3 - t * R.speed * 6 + R.phase * 1.7);
          if (x === 0) ctx.moveTo(x, y * h); else ctx.lineTo(x, y * h);
        }
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function loop(now) {
    raf = 0;
    if (!run()) return;
    if (now - last >= 1000 / FPS) { last = now; draw(now); }
    if (!reduce.matches) raf = requestAnimationFrame(loop);
  }
  function run() { return on() && !playing() && !document.hidden; }

  function update() {
    if (!on()) {
      if (cv) { cancelAnimationFrame(raf); raf = 0; cv.remove(); cv = ctx = null; }
      return;
    }
    if (!cv) {
      cv = document.createElement("canvas");
      cv.className = "wave-bg";
      cv.setAttribute("aria-hidden", "true");
      ctx = cv.getContext("2d");
      if (!ctx) { cv = null; return; }
      document.body.prepend(cv);
      size();
    }
    cv.hidden = playing();
    if (run() && !raf) { last = 0; raf = requestAnimationFrame(loop); }
  }

  function start() {
    update();
    window.addEventListener("rh-theme", update);
    window.addEventListener("storage", () => setTimeout(update, 0));   // theme.js applies first, then we follow
    document.addEventListener("visibilitychange", update);
    window.addEventListener("resize", () => { size(); if (cv && reduce.matches && run()) draw(performance.now()); });
    if (reduce.addEventListener) reduce.addEventListener("change", update);
    // body.playing comes and goes with the in-game view.
    new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    // Live previews in the Custom editor change these without an rh-theme event.
    new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-fx"] });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
