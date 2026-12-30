// ☕ Java applets page: lists the owner's applet games in <roms>/applets (GET /api/applet-games) and runs one with
// CheerpJ (loader pinned below, loaded only on this page; the server allows that one host for /applet/ only).
// ?game=<folder> runs it: a <cheerpj-applet> tag with the game's code / archive / size / params, then cheerpjInit().
// Every value from the server goes in as an attribute or textContent, never as HTML.
"use strict";
(async () => {
  const LOADER = "https://cjrtnc.leaningtech.com/5.0/loader.js";
  const $ = id => document.getElementById(id);
  const enc = p => p.split("/").map(encodeURIComponent).join("/");
  let data = { games: [] };
  try { data = await (await fetch("/api/applet-games", { cache: "no-store" })).json(); } catch {}
  const games = data.games || [];
  const want = new URLSearchParams(location.search).get("game");
  const game = want != null ? games.find(g => g.folder === want) : null;

  if (!game) {
    for (const g of games) {
      const a = document.createElement("a");
      a.className = "btn fl-game";
      a.href = "?game=" + encodeURIComponent(g.folder);
      if (!g.code) { a.setAttribute("aria-disabled", "true"); a.title = "No applet tag found: add the game's .html page or an applet.json"; a.addEventListener("click", e => e.preventDefault()); }
      if (g.cover) { const im = document.createElement("img"); im.src = "/applet/files/" + enc(g.folder + "/" + g.cover); im.alt = ""; im.loading = "lazy"; a.appendChild(im); }
      const t = document.createElement("span"); t.textContent = g.name; a.appendChild(t);
      const s = document.createElement("small"); s.className = "muted"; s.textContent = g.code ? `${g.width} × ${g.height}` : "needs applet.json"; a.appendChild(s);
      $("ap-lib").appendChild(a);
    }
    $("ap-lib-wrap").hidden = !games.length;
    const empty = $("ap-empty");
    empty.hidden = games.length > 0;
    empty.textContent = data.locked ? "This hub's games are only for accounts the owner allows." : "No applet games on this hub yet.";
    if (want != null) { empty.hidden = false; empty.textContent = "That game isn't on this hub."; }
    return;
  }

  // ---- run one
  $("ap-setup").hidden = true; $("ap-run").hidden = false;
  $("ap-name").textContent = game.name;
  document.title = "RetroDuck · " + game.name;       // 🌐 web page lobbies key on this title
  const tag = document.createElement("cheerpj-applet");
  tag.setAttribute("codebase", "/applet/files/" + enc(game.folder) + "/" + (game.codebase ? enc(game.codebase) + "/" : ""));
  tag.setAttribute("code", game.code);
  if (game.archive.length) tag.setAttribute("archive", game.archive.map(enc).join(","));
  tag.setAttribute("width", String(game.width)); tag.setAttribute("height", String(game.height));
  for (const [k, v] of Object.entries(game.params || {})) { const p = document.createElement("param"); p.setAttribute("name", k); p.setAttribute("value", v); tag.appendChild(p); }
  $("ap-stage").appendChild(tag);
  $("ap-full").hidden = false;
  $("ap-full").onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else $("ap-stage").requestFullscreen?.().catch(() => {}); };
  const s = document.createElement("script");
  s.src = LOADER;
  s.onload = async () => {
    try { await window.cheerpjInit(); }                 // applets run on Java 8, CheerpJ's default
    catch (e) { showErr("CheerpJ couldn't start: " + (e?.message || e)); }
  };
  s.onerror = () => showErr("CheerpJ couldn't be loaded from cjrtnc.leaningtech.com. Applets need internet.");
  document.head.appendChild(s);
  function showErr(text) { $("ap-error").hidden = false; $("ap-error").textContent = text; }
})();
