// 🌊 Pond: the event join page. Players scan the QR code, pick a game from the owner's short list (it runs on
// their own device) or join an open game. The owner sets the list up here too. Player and network text always
// goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const UI = window.RH?.UI || {};
  const toast = (t, o) => (UI.toast ? UI.toast(t, o) : console.log(t));
  const tv = new URLSearchParams(location.search).get("tv") === "1";
  const LOCAL_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;
  let me = null, cfg = {}, pond = { on: false, games: [] }, rooms = [], library = null;

  const coverUrl = c => "/covers/" + String(c).split("/").map(encodeURIComponent).join("/");
  const sysName = id => (cfg.systems && cfg.systems[id]) || id;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // The address people should open: the hub's public link (tunnel), else the 🏠 Wi-Fi name when this page was
  // opened on the hub PC itself (a localhost link only works here), else the address this page came from.
  function pondUrl() {
    const base = cfg.publicUrl || (LOCAL_HOST_RE.test(location.hostname) && cfg.localUrl ? cfg.localUrl : location.origin);
    return base.replace(/\/+$/, "") + "/pond.html";
  }

  function drawQr(text) {
    const box = $("pond-qr");
    box.textContent = "";
    if (typeof window.qrcode !== "function") { box.append(el("span", "small muted", "(QR code unavailable)")); return; }
    const q = window.qrcode(0, "M");
    q.addData(text); q.make();
    const n = q.getModuleCount(), quiet = 2, size = n + quiet * 2;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("shape-rendering", "crispEdges");
    const bg = document.createElementNS(NS, "rect");
    bg.setAttribute("width", size); bg.setAttribute("height", size); bg.setAttribute("class", "qr-bg");
    svg.append(bg);
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d); path.setAttribute("class", "qr-fg");
    svg.append(path);
    box.append(svg);
  }

  function renderJoin() {
    const url = pondUrl();
    $("pond-join").hidden = !pond.on && !pond.owner;
    $("pond-url").textContent = url;
    drawQr(url);
    const warn = $("pond-url-warn");
    const localOnly = LOCAL_HOST_RE.test(new URL(url).hostname);
    warn.hidden = !localOnly;
    if (localOnly) warn.textContent = "This link only works on this computer. Turn on ☰ Menu > 🏠 Wi-Fi name in the hub (or open this page from another device) so phones can reach it.";
  }

  // Open games of Pond titles: join a free seat, or watch when it's full.
  function renderLobbies() {
    const names = new Set(pond.games.map(g => g.system + "\u0000" + g.name));
    const list = rooms.filter(r => names.has(r.system + "\u0000" + r.game));
    const ul = $("pond-lobbies");
    ul.textContent = "";
    $("pond-lobbies-empty").hidden = list.length > 0;
    for (const r of list) {
      const li = el("li", "pond-lobby");
      const info = el("div", "grow");
      info.append(el("div", "pond-lobby-game trunc", r.game));
      info.append(el("div", "small muted trunc", `${sysName(r.system)} · hosted by ${r.host} · ${r.players}/${r.max} players${r.phase === "playing" ? " · playing" : ""}`));
      li.append(info);
      const free = r.open > 0 && !r.locked;
      const a = el("a", free ? "btn primary" : "btn", free ? "Join" : r.watchable ? "Watch" : "Full");
      if (free || r.watchable) a.href = "/?join=" + encodeURIComponent(r.code); else a.setAttribute("aria-disabled", "true");
      if (r.locked) a.textContent = "🔒 Locked", a.removeAttribute("href");
      li.append(a);
      ul.append(li);
    }
  }

  // Rooms and open units on other ducks of this LAN (only sent to people on the LAN itself). Each link goes to that
  // duck: its own lobby, or its own Pond to start a game there. Addresses stay in the links, never on screen.
  function renderNetwork() {
    const net = pond.network;
    $("pond-net-card").hidden = !net || (!pond.on && !pond.owner);
    if (!net) return;
    const ul = $("pond-net");
    ul.textContent = "";
    const rows = (net.rooms || []).length + (net.units || []).length;
    $("pond-net-empty").hidden = rows > 0;
    for (const r of net.rooms || []) {
      const li = el("li", "pond-lobby");
      const info = el("div", "grow");
      info.append(el("div", "pond-lobby-game trunc", r.game || "A game"));
      const where = r.duck ? `on ${r.duck}` : "on another RetroDuck";
      info.append(el("div", "small muted trunc", `${sysName(r.system)} · ${where} · hosted by ${r.host} · ${r.players}/${r.max} players${r.phase === "playing" ? " · playing" : ""}`));
      li.append(info);
      const free = r.players < r.max && !r.locked;
      const a = el("a", free ? "btn primary" : "btn", r.locked ? "🔒 Locked" : free ? "Join" : "In use");
      if (free) { a.href = r.url; a.rel = "noopener"; } else { a.setAttribute("aria-disabled", "true"); a.title = r.locked ? "This room is locked." : "Every seat is taken. Try again when it ends."; }
      li.append(a);
      ul.append(li);
    }
    for (const u of net.units || []) {
      const li = el("li", "pond-lobby");
      const info = el("div", "grow");
      info.append(el("div", "pond-lobby-game trunc", "🐣 " + (u.duck || "RetroDuck")));
      info.append(el("div", "small muted trunc", "Open: nobody is playing here"));
      li.append(info);
      const a = el("a", "btn", "Play here");
      a.href = u.url; a.rel = "noopener"; a.title = "Opens that duck's own Pond";
      li.append(a);
      ul.append(li);
    }
  }

  function renderGames() {
    const box = $("pond-games");
    box.textContent = "";
    $("pond-games-empty").hidden = pond.games.length > 0;
    for (const g of pond.games) {
      const a = el("a", "pond-game");
      a.href = "/?bighost=" + encodeURIComponent(g.path) + "&mode=coop";
      a.title = `Start ${g.name}`;
      const art = el("div", "pond-art");
      if (g.cover) { const img = el("img"); img.src = coverUrl(g.cover); img.alt = ""; img.loading = "lazy"; art.append(img); }
      else art.append(el("span", "pond-art-sys", sysName(g.system)));
      a.append(art, el("span", "pond-game-name", g.name), el("span", "small muted", sysName(g.system)));
      const wrap = el("div", "pond-game-wrap");
      const sc = el("a", "btn small pond-scores-link", "🏆 Scores");
      sc.href = "/scores.html?" + new URLSearchParams({ path: g.path });
      sc.title = `High scores for ${g.name}`;
      wrap.append(a, sc);
      box.append(wrap);
    }
  }

  function render() {
    $("pond-title").textContent = "🌊 " + (pond.title || "Pond");
    document.title = (pond.title || "Pond") + " · RetroDuck";
    $("pond-closed").hidden = pond.on;
    $("pond-lobbies-card").hidden = !pond.on && !pond.owner;
    $("pond-games-card").hidden = !pond.on && !pond.owner;
    $("pond-who").textContent = me?.name ? `Playing as ${me.name}` : "";
    $("pond-tv-btn").hidden = !pond.owner || tv;
    $("pond-hub").hidden = !pond.owner;
    renderJoin(); renderGames(); renderLobbies(); renderNetwork();
    if (pond.owner && !tv) renderOwner();
  }

  async function loadPond() {
    const r = await fetch("/api/pond", { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't load the Pond.");
    pond = await r.json();
  }

  // ---- owner: open / close, name, and the game list
  function renderOwner() {
    $("pond-owner").hidden = false;
    $("pond-on").checked = pond.on;
    if (document.activeElement !== $("pond-name")) $("pond-name").value = pond.title || "";
    $("pond-max").textContent = pond.max || 60;
    renderResults();
  }
  async function save(body) {
    const r = await fetch("/api/pond", { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "pond" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || "Couldn't save the Pond.", { kind: "bad", ms: 6000 }); return false; }
    await loadPond(); render();
    return true;
  }
  function renderResults() {
    const ul = $("pond-results");
    ul.textContent = "";
    const inPond = new Set(pond.games.map(g => g.path));
    const q = $("pond-search").value.trim().toLowerCase();
    let list;
    if (!q) list = pond.games;                               // nothing typed: the Pond's own list, to remove from
    else {
      if (!library) { ul.append(el("li", "small muted", "Loading your library…")); return; }
      const native = new Set(cfg.nativeSystems || []);
      list = library.filter(g => !g.app && !g.native && !g.hidden && !native.has(g.system) && (g.name || "").toLowerCase().includes(q)).slice(0, 40);
      if (!list.length) ul.append(el("li", "small muted", "No browser games match. (Native games like PS2 or GameCube can't be in the Pond.)"));
    }
    for (const g of list) {
      const li = el("li", "row nowrap");
      li.append(el("span", "grow trunc", g.name), el("span", "small muted", sysName(g.system)));
      const has = inPond.has(g.path);
      const b = el("button", has ? "small ghost" : "small", has ? "Remove" : "+ Add");
      b.type = "button";
      b.addEventListener("click", () => save(has ? { remove: [g.path] } : { add: [g.path] }));
      li.append(b);
      ul.append(li);
    }
  }
  function wireOwner() {
    $("pond-on").addEventListener("change", e => save({ on: e.target.checked }));
    $("pond-name-save").addEventListener("click", () => save({ title: $("pond-name").value }).then(ok => ok && toast("Saved.", { kind: "ok" })));
    $("pond-name").addEventListener("keydown", e => { if (e.key === "Enter") $("pond-name-save").click(); });
    let t = 0;
    $("pond-search").addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        if (!library && $("pond-search").value.trim()) {
          try { library = await (await fetch("/api/library", { cache: "no-store" })).json(); } catch { library = []; }
        }
        renderResults();
      }, 200);
    });
  }

  // ---- live list of open games (the same feed the hub's Lobby Browser uses)
  let retry = 1000;
  function lobbySocket() {
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
    ws.onopen = () => { retry = 1000; $("pond-live").textContent = "Live"; ws.send(JSON.stringify({ t: "lobby" })); };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === "rooms") { rooms = Array.isArray(m.rooms) ? m.rooms : []; renderLobbies(); }
    };
    ws.onclose = () => { $("pond-live").textContent = "Reconnecting…"; setTimeout(lobbySocket, retry); retry = Math.min(15000, retry * 2); };
  }

  // ---- 🌐 MommaDock Pond board (only when the hub has a TETHER_URL and this account is a member of that Pond).
  // Shows this Pond's listed lobbies and the ones from linked Ponds (origin_pond). ⭐ = on my Flock List (kept in
  // this browser, never sent anywhere). Join links open the host's own hub.
  let mesh = null, meshRetry = 3000;
  const pretty = id => String(id).replace(/(.{4})(?=.)/g, "$1-");
  function flockIds() {
    try { const f = (UI.Settings?.get("friends") || {})[me?.id]; return new Set((f?.list || []).map(x => x.id)); } catch { return new Set(); }
  }
  function renderMesh(list) {
    const ul = $("pond-mesh"); ul.textContent = "";
    $("pond-mesh-empty").hidden = list.length > 0;
    const flock = flockIds();
    const sorted = list.slice().sort((x, y) => (flock.has(y.host_id) - flock.has(x.host_id)) || (y.seats_free - x.seats_free));
    for (const l of sorted) {
      const li = el("li", "pond-lobby" + (flock.has(l.host_id) ? " flock" : ""));
      const info = el("div", "grow");
      info.append(el("div", "pond-lobby-game trunc", (flock.has(l.host_id) ? "⭐ " : "") + l.title));
      const from = l.origin_pond && l.origin_pond !== mesh?.pond ? ` · 🔗 ${l.origin_pond}` : "";
      info.append(el("div", "small muted trunc", `${sysName(l.system)} · hosted by ${l.host || "someone"} · ${l.seats_free} seat${l.seats_free === 1 ? "" : "s"} free · ${l.spectators} watching${from}`));
      li.append(info);
      let ok = false;
      try { const u = new URL(l.join); ok = u.protocol === "https:" || u.protocol === "http:"; } catch {}
      const a = el("a", ok && l.seats_free > 0 ? "btn primary" : "btn", ok ? (l.seats_free > 0 ? "Join" : "Watch") : "Ask for the link");
      if (ok) { a.href = l.join; a.target = "_blank"; a.rel = "noopener noreferrer"; } else a.setAttribute("aria-disabled", "true");
      li.append(a);
      ul.append(li);
    }
  }
  function renderMembers(m) {
    $("pond-mesh-key").textContent = `This Pond's key (give it to Ponds you link with): ${m.pondKey}${m.open ? " · open to every signed-in account" : ""}`;
    const ul = $("pond-mesh-members"); ul.textContent = "";
    for (const id of m.fixed) ul.append(el("li", "small muted", `${pretty(id)} (set in the MommaDock's settings)`));
    for (const id of m.list) {
      const li = el("li", "row nowrap"); li.append(el("span", "grow mono", pretty(id)));
      const b = el("button", "small ghost", "Remove"); b.type = "button"; b.addEventListener("click", () => mesh?.setMember(id, false));
      li.append(b); ul.append(li);
    }
  }
  async function meshStart() {
    if (!cfg.tether?.url || !window.RH.PondLink || !window.RH.Accounts?.current()) return;
    const link = new window.RH.PondLink(cfg.tether.url, {
      onBoard: list => { if (mesh === link) renderMesh(list); },
      onMembers: m => { if (mesh === link) renderMembers(m); },
      onClose: () => { if (mesh !== link) return; mesh = null; $("pond-mesh-live").textContent = "Reconnecting…"; setTimeout(meshStart, meshRetry); meshRetry = Math.min(60000, meshRetry * 2); },
    });
    try { await link.start(); } catch (e) { console.info("Pond board not shown:", e?.message || e); return; }   // not a member (or no dock): the card stays hidden
    mesh = link; meshRetry = 3000;
    $("pond-mesh-card").hidden = false;
    $("pond-mesh-title").textContent = `🌐 ${link.pond}`;
    $("pond-mesh-live").textContent = "Live";
    renderMesh(link.board);
    // Owners manage the Pond (Flock keys, linked Ponds, hubs, SeaDuck) on the MommaDock's own owner panel.
    if (link.admin && !tv) { try { const u = new URL(cfg.tether.url); $("pond-mesh-owner").href = `${u.protocol === "wss:" ? "https:" : "http:"}//${u.host}/admin.html`; $("pond-mesh-owner").hidden = false; } catch {} }
  }
  function wireMesh() {
    const add = () => {
      const id = $("pond-mesh-add").value.replace(/[^0-9a-f]/gi, "").toUpperCase();
      if (!/^[0-9A-F]{16}$/.test(id)) return toast("An account ID is 16 letters and digits (shown next to a name in the hub).", { kind: "bad", ms: 4000 });
      mesh?.setMember(id, true); $("pond-mesh-add").value = "";
    };
    $("pond-mesh-add-btn").addEventListener("click", add);
    $("pond-mesh-add").addEventListener("keydown", e => { if (e.key === "Enter") add(); });
    window.addEventListener("storage", () => mesh && renderMesh(mesh.board));   // Flock List changed in another tab
  }

  async function boot() {
    if (tv) document.body.classList.add("pond-tv");
    try {
      [me, cfg] = await Promise.all([
        fetch("/api/me", { cache: "no-store" }).then(r => r.ok ? r.json() : null),
        fetch("/api/config", { cache: "no-store" }).then(r => r.ok ? r.json() : {})]);
      await loadPond();
    } catch (e) { $("pond-closed").hidden = false; $("pond-closed").textContent = e.message; return; }
    $("pond-copy").addEventListener("click", () => UI.copy ? UI.copy(pondUrl(), "Link copied.") : navigator.clipboard?.writeText(pondUrl()));
    if (pond.owner && !tv) wireOwner();
    render();
    lobbySocket();
    wireMesh(); meshStart();
    // The owner may change the list in another tab: refresh it now and then.
    // The owner may change the list in another tab, and rooms on other ducks come and go (their beacons arrive every
    // 5 s): refresh while the page is visible.
    setInterval(() => { if (!document.hidden) loadPond().then(render, () => {}); }, 6000);
  }
  boot();
})();
