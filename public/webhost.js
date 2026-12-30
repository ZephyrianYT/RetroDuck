// 🌐 "📡 Host a lobby" on RetroDuck's web player pages (Flash, phone games, ScummVM, PC): opens the hub in a new tab
// with a Web page lobby for the game on this page. Friends then watch and play it there: the host shares this tab,
// and their buttons arrive here as keys. Shown only to the owner on the hub's own computer (where it can work).
(function () {
  "use strict";
  // 🔑 While this computer's web page lobby runs, its lobby tab announces a key (same-origin BroadcastChannel); this
  // page adds "🔑 KEY" to its tab title so the keyboard bridge knows guests' keys may go here. The game's own title
  // changes (flash.js / x86.js set "RetroDuck · <game>") are followed.
  let key = "", seen = 0;
  const mark = () => {
    const base = document.title.replace(/ · 🔑 [A-Z0-9]{8,16}$/, "");
    const want = key ? `${base} · 🔑 ${key}` : base;
    if (document.title !== want) document.title = want;
  };
  try {
    const ch = new BroadcastChannel("rh-webhost");
    ch.onmessage = e => {
      const m = e.data || {};
      if (m.t === "key" && /^[A-Z0-9]{8,16}$/.test(m.key || "")) { key = m.key; seen = Date.now(); mark(); }
      else if (m.t === "end" && m.key === key) { key = ""; mark(); }
    };
  } catch {}
  setInterval(() => { if (key && Date.now() - seen > 6000) key = ""; mark(); }, 1000);   // lobby tab gone: drop it

  const bar = document.querySelector("header.topbar");
  if (!bar) return;
  fetch("/api/native", { cache: "no-store" }).then(r => r.json()).then(st => {
    if (!st?.available || !st.systems?.webpage) return;
    const a = document.createElement("a");
    a.className = "btn small"; a.href = "/"; a.target = "_blank"; a.rel = "noopener";
    a.textContent = "📡 Host a lobby";
    a.title = "Open a lobby for this game so friends can watch and play it (opens the hub in a new tab)";
    a.addEventListener("click", () => {
      const game = document.title.replace(/ · 🔑 [A-Z0-9]{8,16}$/, "").replace(/^(?:Retro ?Hub|RetroDuck) · /, "").trim();
      a.href = "/?webhost=" + encodeURIComponent(game || "Web page game");
    });
    const back = [...bar.querySelectorAll("a")].find(x => x.getAttribute("href") === "/" && !x.classList.contains("brand"));
    bar.insertBefore(a, back || null);
  }).catch(() => {});
})();
