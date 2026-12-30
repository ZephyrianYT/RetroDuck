// 📺 Big screen mode: a 10-foot, controller-first launcher for the hub (original design; colors from the hub theme).
// Categories across (Continue, Lobbies, one per console with games, Web players), games down, details on the right.
// Gamepad: D-pad / left stick move, A select, B back, LB/RB jump category, LT/RT jump letter, Y search, Start menu.
// Keyboard: arrows, Enter / Space, Esc / Backspace, Q / E (or PageUp / PageDown), [ ], /, F (fullscreen), M (menu).
// Hosting / joining hand off to the normal hub page (/?bighost=… / /?join=…) with sessionStorage "rh-big" set, so the
// lobby comes back here when it ends. Everything from the server goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const enc = p => String(p).split("/").map(encodeURIComponent).join("/");
  const fmtSize = n => n > 1 << 30 ? (n / (1 << 30)).toFixed(1) + " GB" : n > 1 << 20 ? (n / (1 << 20)).toFixed(0) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  try { sessionStorage.setItem("rh-big", "1"); } catch {}
  // 🧭 Layouts (public/big-layouts.css): "standard", "crossbar" (categories across, items down, centered) and "panels"
  // (categories as stacked side panels, the selected one opens). Saved per browser in localStorage rh-big-layout.
  // "auto" (the default) picks the layout that belongs to the theme: Bootup = Dial, NetRunner = Terminal (3-pane file
  // browser), Cubic = Cube grid, every other theme = Carousel (cover row over the game's art, lobbies strip).
  const LAYOUTS = [["auto", "Match theme"], ["standard", "Standard"], ["crossbar", "Crossbar"], ["panels", "Panels"], ["dial", "Dial"],
    ["terminal", "Terminal"], ["cubes", "Cube grid"], ["carousel", "Carousel"]];
  const THEME_LAYOUT = { bootup: "dial", netrunner: "terminal", cubic: "cubes" };
  let layout = (() => { try { return localStorage.getItem("rh-big-layout") || "auto"; } catch { return "auto"; } })();
  if (!LAYOUTS.some(l => l[0] === layout)) layout = "auto";
  const resolve = () => layout !== "auto" ? layout : THEME_LAYOUT[document.documentElement.dataset.theme || "coal"] || "carousel";
  let eff = resolve(), gridCols = 1;
  document.body.dataset.layout = eff;

  let config = { systems: {}, nativeSystems: [] }, me = null, lib = [], rooms = [], cats = [], ci = 0, pos = {}, mode = "list", ai = 0;
  const isNative = s => (config.nativeSystems || []).includes(s);
  const recent = () => { try { return (JSON.parse(localStorage.getItem("rh-settings") || "{}").recent || []); } catch { return []; } };

  const WEB = [
    { kind: "web", name: "Flash games", sub: "Ruffle · .swf", href: "/flash.html", ic: "🎞️", note: "Classic Flash games from this hub's swf folder or your own file." },
    { kind: "web", name: "Phone games", sub: "J2ME · .jar", href: "/j2me.html", ic: "📱", note: "Old Java phone games. Needs internet (the Java runtime loads from its maker)." },
    { kind: "web", name: "Java applets", sub: "CheerpJ", href: "/applet/", ic: "☕", note: "Old Java browser games from this hub's applets folder. Needs internet." },
    { kind: "web", name: "ScummVM", sub: "Adventure games", href: "/scummvm.html", ic: "🗝️", note: "Point-and-click adventures from this hub's ScummVM folder." },
    { kind: "web", name: "PC (DOS / Windows 9x)", sub: "v86", href: "/x86.html", ic: "🖥️", note: "Boot DOS or Windows 95/98 disk images." },
    { kind: "web", name: "Pocket Duck", sub: "Virtual pet", href: "/pet.html", ic: "🐣", note: "A little pet duck to feed, play with and look after. It grows up while you're away." },
  ];
  const ICON = { lobbies: "🎮", recent: "⏱️", web: "🌐", search: "🔎" };

  // ---------------------------------------------------------------- data
  async function load() {
    const r = await fetch("/api/me", { cache: "no-store" });
    if (r.status === 401) return location.replace("/login.html?next=" + encodeURIComponent("/big.html"));
    me = await r.json().catch(() => null);
    config = await (await fetch("/api/config", { cache: "no-store" })).json().catch(() => config);
    $("big-me").textContent = me?.name || "";
    const lr = await fetch("/api/library", { cache: "no-store" });
    lib = lr.ok ? (await lr.json()).filter(g => !g.hidden && !g.patched) : [];
    if (!lr.ok) status("The library is only open to accounts the owner allows. Lobbies and web players still work.");
    build(); lobbySocket();
  }
  function lobbySocket() {
    let retry = 1500;
    const open = () => {
      const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
      ws.onopen = () => { retry = 1500; ws.send(JSON.stringify({ t: "lobby" })); };
      ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.t === "rooms") { rooms = m.rooms || []; refreshLobbies(); } };
      ws.onclose = () => setTimeout(open, retry = Math.min(retry * 2, 10000));
    };
    open();
  }

  function build() {
    const keep = cats[ci]?.id;
    const bySys = new Map();
    for (const g of lib) { if (!bySys.has(g.system)) bySys.set(g.system, []); bySys.get(g.system).push({ kind: "game", ...g }); }
    const rec = recent().map(p => lib.find(g => g.path === p)).filter(Boolean).slice(0, 20).map(g => ({ kind: "game", ...g }));
    cats = [];
    if (rec.length) cats.push({ id: "recent", label: "Continue", ic: ICON.recent, items: rec });
    cats.push({ id: "lobbies", label: "Lobbies", ic: ICON.lobbies, items: roomItems() });
    const order = Object.keys(config.systems || {});
    for (const sys of [...bySys.keys()].sort((a, b) => (order.indexOf(a) - order.indexOf(b)) || a.localeCompare(b))) {
      const items = bySys.get(sys).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
      cats.push({ id: "sys:" + sys, label: config.systems[sys] || sys, ic: sysIcon(sys), items, sys });
    }
    cats.push({ id: "web", label: "Web players", ic: ICON.web, items: WEB });
    ci = Math.max(0, cats.findIndex(c => c.id === keep));
    if (ci < 0 || !keep) ci = cats.findIndex(c => c.id === (rec.length ? "recent" : "lobbies"));
    renderCats(); render(); strip(); boot();
  }
  function roomItems() {
    return rooms.filter(r => r.hostKey !== me?.id).map(r => ({ kind: "room", code: r.code, name: r.game || "Untitled game", sys: r.system,
      host: r.host, open: r.open, max: r.max, phase: r.phase, locked: r.locked, watchable: r.watchable }));
  }
  function refreshLobbies() {
    const c = cats.find(x => x.id === "lobbies");
    if (!c) return;
    c.items = roomItems();
    renderCats(); strip();
    if (cats[ci] === c) render();
    status(rooms.length ? `${rooms.length} lobb${rooms.length === 1 ? "y" : "ies"} open` : "");
  }
  function sysIcon(sys) {
    const s = String(sys).toLowerCase();
    if (/arcade|mame|naomi|triforce|model3|teknoparrot/.test(s)) return "🕹️";
    if (/gb|gba|nds|n3ds|psp|psvita|ngp|ws|lynx|gg|pokemini|supervision|ngage|symbian/.test(s)) return "🎮";
    if (/dos|pc|x68000|pc98|amiga|zx|msx|palm|ios|android/.test(s)) return "💾";
    return isNative(sys) ? "🖥️" : "📼";
  }

  // ---------------------------------------------------------------- render
  function status(t) { if (t != null) $("big-status").textContent = t; }
  function renderCats() {
    const nav = $("big-cats");
    nav.replaceChildren(...cats.map((c, i) => {
      const b = el("button", "big-cat" + (i === ci ? " on" : "")); b.type = "button"; b.tabIndex = -1;
      b.append(el("span", "ic", c.ic), el("span", "lb", c.label), el("span", "ct", String(c.items.length)));
      b.addEventListener("click", () => { ci = i; mode = "list"; renderCats(); render(); });
      return b;
    }));
    const on = nav.children[ci];
    if (!on) return;
    // keep the selected category in view on the axis this layout scrolls (panels stack vertically)
    if (eff === "panels" || eff === "terminal") nav.scrollTop = on.offsetTop - nav.clientHeight / 2 + on.offsetHeight / 2;
    else nav.scrollLeft = on.offsetLeft - nav.clientWidth / 2 + on.offsetWidth / 2;
  }
  const cur = () => cats[ci];
  const curIndex = () => Math.min(pos[cur()?.id] || 0, Math.max(0, (cur()?.items.length || 1) - 1));
  const curItem = () => cur()?.items[curIndex()];
  function render() {
    const c = cur(); if (!c) return;
    $("big-cat-title").textContent = c.label;
    const list = $("big-list"), items = c.items, i = curIndex();
    $("big-empty").hidden = items.length > 0;
    $("big-empty").textContent = c.id === "lobbies" ? "Nobody is hosting right now. Pick a game and start one!" : c.id === "search" ? "No games match." : "Nothing here yet.";
    // a window of rows around the selection (the list never renders thousands of rows)
    const fs = parseFloat(getComputedStyle(document.body).fontSize);
    let visible, start;
    if (eff === "carousel") {
      visible = Math.max(3, Math.floor(list.clientWidth / (fs * 8.6)) || 7);
      start = Math.max(0, Math.min(i - 1, items.length - visible));
    } else if (eff === "cubes") {
      // the columns the grid really has (auto-fill), so up/down always moves exactly one row
      const ls = getComputedStyle(list), padV = parseFloat(ls.paddingTop) + parseFloat(ls.paddingBottom);
      gridCols = Math.max(1, ls.gridTemplateColumns.split(" ").filter(Boolean).length || Math.floor((list.clientWidth + fs * .8) / (fs * 9.8)) || 4);
      const rows = Math.max(1, Math.floor((list.clientHeight - padV + fs * .8) / (fs * 9.8)) || 2);
      visible = gridCols * rows;
      start = Math.max(0, Math.min((Math.floor(i / gridCols) - Math.floor((rows - 1) / 2)) * gridCols, Math.ceil(items.length / gridCols) * gridCols - visible));
    } else {
      visible = Math.max(5, Math.floor(list.clientHeight / Math.max(28, fs * 3.1)) || 9);
      start = Math.max(0, Math.min(i - Math.floor(visible / 2), items.length - visible));
    }
    list.replaceChildren(...items.slice(start, start + visible).map((it, k) => row(it, start + k === i, start + k)));
    detail(items[i]);
    hero(items[i]);
    help();
  }
  function row(it, on, idx) {
    const li = el("li", "big-item" + (on ? " on" : "")); li.setAttribute("role", "option"); li.setAttribute("aria-selected", String(on));
    const th = el("span", "th"), initials = (it.name || "?").replace(/^(the|a)\s+/i, "").slice(0, 2).toUpperCase();
    if (it.kind === "game" && it.cover) { const im = new Image(); im.alt = ""; im.src = "/covers/" + enc(it.cover); im.onerror = () => { im.remove(); th.textContent = initials; }; th.append(im); }
    else th.textContent = it.kind === "web" ? it.ic : it.kind === "room" ? "🎮" : initials;
    li.append(th, el("span", "nm", it.name));
    const tag = it.kind === "game" ? (config.systems[it.system] || it.system).replace(/\s*\(.*\)$/, "") : it.kind === "room" ? `${it.host} · ${it.max - it.open}/${it.max}` : it.sub;
    if (cur().id === "recent" || cur().id === "search" || it.kind !== "game") li.append(el("span", "tg", tag));
    if (it.kind === "game") li.append(el("span", "sz", fmtSize(it.size || 0)));
    li.addEventListener("click", () => { pos[cur().id] = idx; if (mode === "list" && idx === curIndex() && li.classList.contains("on")) select(); else { mode = "list"; render(); } });
    return li;
  }
  function detail(it) {
    const cov = $("big-cover"); cov.querySelectorAll("img").forEach(x => x.remove());
    $("big-cover-ph").textContent = "";
    $("big-actions").replaceChildren(); $("big-title").textContent = ""; $("big-sub").textContent = ""; $("big-note").textContent = "";
    $("big-facts").replaceChildren();
    if (!it) return;
    facts(it);
    $("big-title").textContent = it.name;
    if (it.kind === "game") {
      $("big-sub").textContent = config.systems[it.system] || it.system;
      $("big-note").textContent = [fmtSize(it.size || 0), isNative(it.system) ? "Runs in an emulator on this computer; friends get the stream." : "Runs in the browser; friends join the lobby.",
        it.biosMissing ? `Needs ${it.bios}.zip in roms/bios.` : ""].filter(Boolean).join(" · ");
      if (it.cover) { const im = new Image(); im.alt = ""; im.src = "/covers/" + enc(it.cover); im.onload = () => { if (im.naturalWidth / im.naturalHeight > 1.55) im.classList.add("wrap"); }; im.onerror = () => im.remove(); cov.append(im); }
      else $("big-cover-ph").textContent = it.name.replace(/^(the|a)\s+/i, "").slice(0, 2);
    } else if (it.kind === "room") {
      $("big-sub").textContent = config.systems[it.sys] || it.sys || "";
      $("big-note").textContent = `Hosted by ${it.host} · ${it.max - it.open} of ${it.max} seats taken · ${it.phase === "playing" ? "playing now" : "in the lobby"}${it.locked ? " · password" : ""}`;
      $("big-cover-ph").textContent = "🎮";
    } else if (it.kind === "web") {
      $("big-sub").textContent = it.sub; $("big-note").textContent = it.note; $("big-cover-ph").textContent = it.ic;
    } else if (it.kind === "action") {
      $("big-note").textContent = it.note || ""; $("big-cover-ph").textContent = it.ic || "";
    }
    const acts = actions(it); ai = Math.min(ai, acts.length - 1);
    $("big-actions").replaceChildren(...acts.map((a, k) => {
      const b = el("button", "big-act" + (a.primary ? " primary" : "") + (k === ai ? " on" : ""), a.label); b.type = "button"; b.tabIndex = -1;
      b.addEventListener("click", () => a.run()); return b;
    }));
    $("big-actions").classList.toggle("focus", mode === "actions");
    document.body.classList.toggle("detail-open", mode === "actions");
  }
  function facts(it) {
    const rows = it.kind === "game" ? [["SYS", config.systems[it.system] || it.system], ["SIZE", fmtSize(it.size || 0)],
      ["RUNS", isNative(it.system) ? "this PC · friends get the stream" : "browser · friends join the lobby"],
      ["LAST", (() => { const k = recent().indexOf(it.path); return k < 0 ? "not yet played here" : k === 0 ? "most recent" : "#" + (k + 1) + " in Continue"; })()]]
      : it.kind === "room" ? [["HOST", it.host], ["SEATS", `${it.max - it.open}/${it.max}`], ["STATE", it.phase === "playing" ? "playing" : "lobby"], ["LOCK", it.locked ? "password" : "open"]]
      : it.kind === "web" ? [["TYPE", it.sub]] : [];
    $("big-facts").replaceChildren(...rows.map(([k, v]) => { const d = el("div"); d.append(el("dt", "", k), el("dd", "", v)); return d; }));
  }
  // Carousel: the selected game's cover, blurred, fills the background
  function hero(it) {
    const h = $("big-hero"); if (!h) return;
    const url = eff === "carousel" && it?.kind === "game" && it.cover ? `url("/covers/${enc(it.cover)}")` : "";
    if (h.dataset.url !== url) { h.dataset.url = url; h.style.backgroundImage = url; h.classList.toggle("on", !!url); }
  }
  // Carousel: open lobbies strip
  function strip() {
    const s = $("big-strip"); if (!s) return;
    const rs = roomItems().slice(0, 4);
    s.replaceChildren(el("span", "hd", "Lobbies"), ...(rs.length ? rs.map(r => el("span", "chip" + (r.phase === "playing" ? " play" : ""), `${r.host} · ${r.name} (${r.max - r.open}/${r.max})`))
      : [el("span", "chip none", "Nobody is hosting. Pick a game and press A.")]));
  }
  function actions(it) {
    if (!it) return [];
    if (it.kind === "game") {
      const a = [{ label: "▶ Play (open a lobby)", primary: true, run: () => host(it, "coop") }];
      if (!isNative(it.system)) a.push({ label: "⏱ Race / speedrun", run: () => host(it, "race") });
      return a;
    }
    if (it.kind === "room") return [{ label: it.open > 0 ? "Join" : it.watchable ? "Watch" : "Full", primary: true, run: () => (it.open > 0 || it.watchable) && go("/?join=" + encodeURIComponent(it.code)) }];
    if (it.kind === "web") return [{ label: "Open", primary: true, run: () => go(it.href) }];
    return [];
  }
  function host(it, m) { go(`/?bighost=${encodeURIComponent(it.path)}&mode=${m}`); }
  function go(href) { try { sessionStorage.setItem("rh-big", "1"); } catch {} location.href = href; }
  function help() {
    const parts = mode === "box" ? window.RDBox.help()
      : mode === "search" ? [["A", "Type"], ["B", "Close"], ["X", "Delete"], ["Start", "Done"]]
      : mode === "menu" ? [["A", "Select"], ["B", "Close"]]
      : mode === "actions" ? [["A", "Go"], ["B", "Back"], ["◀ ▶", "Choose"]]
      : eff === "carousel" ? [["A", "Select"], ["◀ ▶", "Game"], ["▲ ▼", "Category"], ["LT RT", "Letter"], ["Y", "Search"], ["Start", "Menu"]]
      : eff === "cubes" ? [["A", "Select"], ["✥", "Move"], ["LB RB", "Category"], ["LT RT", "Letter"], ["Y", "Search"], ["Start", "Menu"]]
      : [["A", "Select"], ["◀ ▶", "Category"], ["LB RB", "Jump"], ["LT RT", "Letter"], ["Y", "Search"], ["Start", "Menu"]];
    $("big-help").replaceChildren(...parts.map(([k, t]) => { const s = el("span"); s.append(el("b", "", k), document.createTextNode(t)); return s; }));
  }

  // ---------------------------------------------------------------- actions
  function move(d) {
    if (mode === "actions") { const n = $("big-actions").children.length; if (n) { ai = (ai + d + n) % n; detail(curItem()); } return; }
    const c = cur(); if (!c?.items.length) return;
    pos[c.id] = Math.max(0, Math.min(c.items.length - 1, curIndex() + d)); render();
  }
  function cat(d) { if (!cats.length) return; ci = (ci + d + cats.length) % cats.length; mode = "list"; ai = 0; renderCats(); render(); }
  function letter(d) {
    const c = cur(); if (!c?.items.length) return;
    const L = it => (it.name || "").replace(/^(the|a)\s+/i, "").charAt(0).toUpperCase();
    const here = L(c.items[curIndex()]);
    let i = curIndex();
    do { i += d; } while (i >= 0 && i < c.items.length && L(c.items[i]) === here);
    pos[c.id] = Math.max(0, Math.min(c.items.length - 1, d < 0 && i >= 0 ? c.items.findIndex(it => L(it) === L(c.items[i])) : i)); render();
  }
  function select() {
    const it = curItem(); if (!it) return;
    const acts = actions(it);
    if (mode === "list") { if (acts.length === 1 && it.kind !== "game") return acts[0].run(); mode = "actions"; ai = 0; render(); return; }
    if (mode === "actions") acts[ai]?.run();
  }
  function back() {
    if (mode === "actions") { mode = "list"; render(); return; }
    if (mode === "search") return closeSearch();
    if (mode === "menu") return closeMenu();
    openMenu();
  }

  // ---------------------------------------------------------------- search (keyboard or on-screen keys)
  const KEYS = [..."ABCDEFGHIJ", ..."KLMNOPQRST", ..."UVWXYZ0123", ..."456789", "SPACE", "⌫", "DONE"];
  let ki = 0, before = null;
  function openSearch() {
    before = { ci, mode }; mode = "search"; $("big-search").hidden = false; $("big-q").value = ""; ki = 0; keys(); help();
    setTimeout(() => $("big-q").focus(), 0);
  }
  function keys() {
    $("big-keys").replaceChildren(...KEYS.map((k, i) => { const b = el("button", "big-key" + (k.length > 1 ? " wide" : "") + (i === ki ? " on" : ""), k === "SPACE" ? "Space" : k === "DONE" ? "Done" : k);
      b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => { ki = i; press(); }); return b; }));
  }
  function press() {
    const k = KEYS[ki], q = $("big-q");
    if (k === "DONE") return finishSearch();
    q.value = k === "⌫" ? q.value.slice(0, -1) : q.value + (k === "SPACE" ? " " : k.toLowerCase());
    runSearch();
  }
  function runSearch() {
    const q = $("big-q").value.trim().toLowerCase();
    let c = cats.find(x => x.id === "search");
    const items = !q ? [] : lib.filter(g => g.name.toLowerCase().includes(q)).slice(0, 300).map(g => ({ kind: "game", ...g }));
    if (!c) { c = { id: "search", label: "Search", ic: ICON.search, items }; cats.unshift(c); if (before) before.ci++; ci++; }
    c.items = items; c.label = q ? `“${$("big-q").value.trim()}”` : "Search"; pos.search = 0;
  }
  function finishSearch() { $("big-search").hidden = true; mode = "list"; const i = cats.findIndex(x => x.id === "search"); if (i >= 0 && cats[i].items.length) ci = i; else if (before) ci = before.ci; renderCats(); render(); }
  function closeSearch() { $("big-search").hidden = true; mode = before?.mode === "actions" ? "list" : "list"; if (before) ci = Math.min(before.ci, cats.length - 1); renderCats(); render(); }
  $("big-q").addEventListener("input", () => runSearch());
  $("big-q").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); finishSearch(); } if (e.key === "Escape") { e.preventDefault(); closeSearch(); } e.stopPropagation(); });

  // ---------------------------------------------------------------- menu
  // 📺 OBS overlay from big screen (owner on this computer only, like the hub's ☰ > OBS overlay): the pop-out capture
  // window and the on-screen overlay box use the options saved by the hub's OBS dialog (localStorage rh-obs).
  let ovLink = null, pipEl = null;
  async function overlayLink() {
    if (ovLink !== null) return ovLink;
    ovLink = false;
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return ovLink;
    try { const j = await (await fetch("/api/overlay/link", { cache: "no-store" })).json(); if (j.key) ovLink = j; } catch {}
    return ovLink;
  }
  const obsSt = () => { try { return JSON.parse(localStorage.getItem("rh-obs") || "{}"); } catch { return {}; } };
  function popOut() {
    const st = obsSt(), p = new URLSearchParams({ key: ovLink.key, popout: "1" });
    if (st.layout && st.layout !== "corner") p.set("layout", st.layout);
    if (st.popBg && st.popBg !== "transparent") p.set("bg", st.popBg);
    if (st.popFlipX) p.set("flipX", "1"); if (st.popFlipY) p.set("flipY", "1");
    if (st.popAudio) p.set("audio", "1");
    const [w, h] = String(st.popSize || "1280x720").split("x"); p.set("w", w); p.set("h", h);
    window.open("/overlay?" + p, "rh-overlay-popout", `popup=1,width=${w},height=${h}`);
  }
  function pip(on) {
    try { localStorage.setItem("rh-big-pip", on ? "1" : "0"); } catch {}
    if (!on) { pipEl?.remove(); pipEl = null; return; }
    if (pipEl || !ovLink) return;
    const p = new URLSearchParams({ key: ovLink.key, video: "0", pip: "1" });
    pipEl = el("iframe", "big-pip"); pipEl.title = "Overlay"; pipEl.src = "/overlay?" + p; pipEl.tabIndex = -1;
    document.body.append(pipEl);
  }
  overlayLink().then(l => { if (l) { try { if (localStorage.getItem("rh-big-pip") === "1") pip(true); } catch {} } });

  // 📦 Box settings (Wi-Fi, controllers, storage, power): only on a RetroDuck appliance's own screen (hub RD_BOX=1).
  let boxOk = false;
  window.RDBox?.available().then(ok => { boxOk = ok; });
  function openBox() { closeMenu(); mode = "box"; window.RDBox.open(() => { mode = "list"; render(); help(); }); help(); }

  let mi = 0, menu = [];
  function openMenu(keep) {   // keep = the item to stay on after toggling a setting
    menu = [
      ...(boxOk ? [{ label: "⚙ Box settings (Wi-Fi, controllers, storage)", run: openBox }] : []),
      ...(ovLink ? [{ label: "🪟 OBS pop-out window", run: () => { popOut(); closeMenu(); } },
        { label: pipEl ? "📌 Overlay on screen: on" : "📌 Overlay on screen: off", run: () => { pip(!pipEl); openMenu(mi); } }] : []),
      { label: document.fullscreenElement ? "🗗 Leave fullscreen" : "⛶ Fullscreen", run: () => { toggleFull(); closeMenu(); } },
      { label: "🧭 Layout: " + LAYOUTS.find(l => l[0] === layout)[1] + (layout === "auto" ? " (" + LAYOUTS.find(l => l[0] === eff)[1] + ")" : ""), run: () => {
        layout = LAYOUTS[(LAYOUTS.findIndex(l => l[0] === layout) + 1) % LAYOUTS.length][0];
        eff = resolve(); document.body.dataset.layout = eff; try { localStorage.setItem("rh-big-layout", layout); } catch {}
        renderCats(); render(); openMenu(mi); } },
      { label: sfxOn ? "🔊 Menu sounds: on" : "🔈 Menu sounds: off", run: () => { sfxOn = !sfxOn; try { localStorage.setItem("rh-big-sfx", sfxOn ? "1" : "0"); } catch {} if (sfxOn) sfx("select"); openMenu(mi); } },
      { label: "🎞 Screensaver", run: () => { closeMenu(); attract(true); } },
      { label: "🔎 Search", run: () => { closeMenu(); openSearch(); } },
      { label: "🔄 Reload the library", run: () => { closeMenu(); status("Reloading…"); load(); } },
      { label: "☕ Support RetroDuck (Ko-fi)", run: () => { window.open("https://ko-fi.com/zephyrian", "_blank", "noopener"); closeMenu(); } },
      { label: "▶ Zephyrian on YouTube", run: () => { window.open("https://www.youtube.com/@Zephyrian1st", "_blank", "noopener"); closeMenu(); } },
      { label: "🖱 Exit big screen", run: () => { try { sessionStorage.removeItem("rh-big"); } catch {} location.href = "/?nobig=1"; } },
      { label: "Close", run: () => closeMenu() },
    ];
    mi = Math.min(keep || 0, menu.length - 1); mode = "menu"; $("big-menu").hidden = false; drawMenu(); help();
  }
  function drawMenu() {
    const box = $("big-menu-box");
    box.replaceChildren(el("h2", "", "Menu"), ...menu.map((m, i) => { const b = el("button", "big-act" + (i === mi ? " on" : ""), m.label); b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => m.run()); return b; }));
    box.classList.add("big-actions", "focus");
  }
  function closeMenu() { $("big-menu").hidden = true; mode = "list"; render(); }
  function toggleFull() { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else document.documentElement.requestFullscreen?.().catch(() => {}); }

  // ---------------------------------------------------------------- input: one set of verbs for pad, keyboard, mouse
  function act(v) {
    if (splashOff()) return;
    if (wake()) return;
    sfx(/^(up|down|left|right|lb|rb|lt|rt|pgup|pgdn)$/.test(v) ? "move" : v === "a" ? "select" : v === "b" ? "back" : v === "start" || v === "y" ? "open" : "");
    if (mode === "box") { window.RDBox.act(v); if (mode === "box") help(); return; }
    if (mode === "search") {
      const cols = 10, n = KEYS.length;
      if (v === "left") ki = (ki - 1 + n) % n; else if (v === "right") ki = (ki + 1) % n;
      else if (v === "up") ki = Math.max(0, ki - cols); else if (v === "down") ki = Math.min(n - 1, ki + cols);
      else if (v === "a") return press(); else if (v === "b") return closeSearch(); else if (v === "x") { $("big-q").value = $("big-q").value.slice(0, -1); runSearch(); }
      else if (v === "start") return finishSearch();
      return keys();
    }
    if (mode === "menu") {
      if (v === "up" || v === "left") mi = (mi - 1 + menu.length) % menu.length; else if (v === "down" || v === "right") mi = (mi + 1) % menu.length;
      else if (v === "a") return menu[mi]?.run(); else if (v === "b" || v === "start") return closeMenu();
      return drawMenu();
    }
    if (mode === "list" && (eff === "carousel" || eff === "cubes")) {
      const row = eff === "cubes" ? gridCols : 0;
      if (v === "left") return move(-1);
      if (v === "right") return move(1);
      if (v === "up") return row ? move(-row) : cat(-1);
      if (v === "down") return row ? move(row) : cat(1);
    }
    switch (v) {
      case "up": return mode === "actions" ? move(-1) : move(-1);
      case "down": return move(1);
      case "left": return mode === "actions" ? move(-1) : cat(-1);
      case "right": return mode === "actions" ? move(1) : cat(1);
      case "lb": return cat(-1);
      case "rb": return cat(1);
      case "lt": return letter(-1);
      case "rt": return letter(1);
      case "pgup": return move(-8);
      case "pgdn": return move(8);
      case "a": return select();
      case "b": return back();
      case "y": return openSearch();
      case "start": return openMenu();
      case "select": return toggleFull();
    }
  }
  document.addEventListener("keydown", e => {
    if (e.target === $("big-q")) return;
    const map = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "a", " ": "a", Escape: "b", Backspace: "b",
      q: "lb", e: "rb", PageUp: "pgup", PageDown: "pgdn", "[": "lt", "]": "rt", "/": "y", f: "select", m: "start" };
    const v = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!v) return;
    e.preventDefault(); act(v);
  });
  document.addEventListener("wheel", e => { if (mode === "list") { move(e.deltaY > 0 ? 1 : -1); } }, { passive: true });
  let idleT = 0;
  document.addEventListener("mousedown", () => wake(), true);
  document.addEventListener("mousemove", e => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 3) wake(); document.body.classList.remove("idle-mouse"); clearTimeout(idleT); idleT = setTimeout(() => document.body.classList.add("idle-mouse"), 2500); });

  // gamepads: standard mapping, edge-triggered buttons, held directions repeat (350 ms, then every 90 ms)
  const BTN = { 0: "a", 1: "b", 2: "x", 3: "y", 4: "lb", 5: "rb", 6: "lt", 7: "rt", 8: "select", 9: "start", 12: "up", 13: "down", 14: "left", 15: "right" };
  const held = {};
  function poll(t) {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
    const now = {};
    for (const p of pads) {
      p.buttons.forEach((b, i) => { if (BTN[i] && (b.pressed || b.value > .5)) now[BTN[i]] = true; });
      const x = p.axes[0] || 0, y = p.axes[1] || 0;
      if (y < -.6) now.up = true; if (y > .6) now.down = true; if (x < -.6) now.left = true; if (x > .6) now.right = true;
    }
    for (const v of Object.keys(now)) {
      const h = held[v];
      if (!h) { held[v] = { at: t, next: t + 350 }; if (!document.hidden) act(v); }
      else if (["up", "down", "left", "right"].includes(v) && t >= h.next) { h.next = t + 90; act(v); }
    }
    for (const v of Object.keys(held)) if (!now[v]) delete held[v];
    requestAnimationFrame(poll);
  }
  requestAnimationFrame(poll);
  window.addEventListener("gamepadconnected", () => status("🎮 Controller connected"));

  // ---------------------------------------------------------------- 🔊 menu sounds (public/art/sfx-*.mp3): Web Audio, quiet,
  // on by default, Start > Menu sounds. Browsers only allow sound after a key press or click on the page.
  let sfxOn = (() => { try { return localStorage.getItem("rh-big-sfx") !== "0"; } catch { return true; } })();
  let actx = null; const sbuf = {};
  function sfx(name) {
    if (!sfxOn || !name || document.hidden) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume().catch(() => {});
      const play = b => { const src = actx.createBufferSource(), g = actx.createGain(); g.gain.value = name === "move" ? .22 : .32; src.buffer = b; src.connect(g).connect(actx.destination); src.start(); };
      if (sbuf[name] instanceof AudioBuffer) return play(sbuf[name]);
      if (!sbuf[name]) sbuf[name] = fetch(`/art/sfx-${name}.mp3`).then(r => r.ok ? r.arrayBuffer() : Promise.reject()).then(a => actx.decodeAudioData(a))
        .then(b => { sbuf[name] = b; }).catch(() => { sbuf[name] = null; });
    } catch {}
  }
  ["keydown", "pointerdown"].forEach(t => document.addEventListener(t, () => { if (actx?.state === "suspended") actx.resume().catch(() => {}); }, { capture: true }));
  ["move", "select", "back", "open"].forEach(n => setTimeout(() => { if (sfxOn) { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); } catch {} if (actx && !sbuf[n]) sbuf[n] = fetch(`/art/sfx-${n}.mp3`).then(r => r.arrayBuffer()).then(a => actx.decodeAudioData(a)).then(b => { sbuf[n] = b; }).catch(() => { sbuf[n] = null; }); } }, 400));

  // ---------------------------------------------------------------- 🦆 RetroDuck splash: logo + PRESS START, once per tab
  // session, 1.8 s or any input (that input does nothing else). Terminal (NetRunner) has its boot scan instead.
  let splash = null;
  (function showSplash() {
    if (eff === "terminal") return;
    try { if (sessionStorage.getItem("rh-big-splash")) return; sessionStorage.setItem("rh-big-splash", "1"); } catch { return; }
    splash = el("div", "big-splash"); splash.setAttribute("aria-hidden", "true");
    const logo = new Image(); logo.src = "/icon.svg"; logo.alt = ""; logo.className = "logo";
    splash.append(logo, el("div", "word", "RetroDuck"), el("div", "tag", "Play retro games with friends"), el("div", "press", "Press start"));
    document.body.append(splash);
    splash.addEventListener("pointerdown", e => { e.stopPropagation(); splashOff(); });
    setTimeout(splashOff, 1800);
  })();
  function splashOff() {
    if (!splash) return false;
    const s = splash; splash = null; s.classList.add("out"); setTimeout(() => s.remove(), 350);
    return true;
  }

  // ---------------------------------------------------------------- Terminal boot scan (once per tab session)
  function boot() {
    if (eff !== "terminal") return;
    try { if (sessionStorage.getItem("rh-big-boot")) return; sessionStorage.setItem("rh-big-boot", "1"); } catch { return; }
    const nSys = new Set(lib.map(g => g.system)).size;
    const lines = ["> retrohub boot", "> mounting library … ok", `> ${lib.length} titles across ${nSys} consoles`,
      `> lobbies: ${rooms.length} open`, `> user: ${me?.name || "guest"}`, "> ready_"];
    const box = el("div", "big-boot"); box.setAttribute("aria-hidden", "true"); document.body.append(box);
    const quick = matchMedia("(prefers-reduced-motion: reduce)").matches;
    lines.forEach((t, k) => setTimeout(() => box.append(el("div", "ln", t)), quick ? 0 : k * 170));
    setTimeout(() => { box.classList.add("out"); setTimeout(() => box.remove(), 400); }, quick ? 700 : lines.length * 170 + 600);
  }

  // ---------------------------------------------------------------- 🎞 screensaver: after 2 idle minutes on the list,
  // covers from the library drift by full screen; any button, key or mouse move wakes it (that input does nothing else).
  let lastInput = Date.now(), saver = null;
  function wake() {
    lastInput = Date.now();
    if (!saver) return false;
    clearInterval(saver.t); saver.el.remove(); saver = null; document.body.classList.remove("attract");
    return true;
  }
  function attract(force) {
    const pool = lib.filter(g => g.cover);
    if (saver || (!force && (mode !== "list" || document.hidden)) || !pool.length) return;
    const box = el("div", "big-attract"); box.setAttribute("aria-hidden", "true");
    const show = () => {
      const g = pool[Math.floor(Math.random() * pool.length)];
      const card = el("div", "slide"), bg = el("div", "bg"), im = new Image();
      bg.style.backgroundImage = `url("/covers/${enc(g.cover)}")`; im.alt = ""; im.src = "/covers/" + enc(g.cover);
      const tx = el("div", "tx"); tx.append(el("div", "nm", g.name), el("div", "sy", config.systems[g.system] || g.system), el("div", "hint", "Press any button"));
      card.append(bg, im, tx);
      box.querySelectorAll(".slide").forEach(c => { c.classList.add("out"); setTimeout(() => c.remove(), 1200); });
      box.append(card);
    };
    document.body.append(box); document.body.classList.add("attract");
    saver = { el: box, t: setInterval(show, 8000) }; show();
    lastInput = Date.now() - 1000;   // the click that opened it from the menu must not close it
  }
  setInterval(() => { if (Date.now() - lastInput > 120000) attract(false); }, 5000);

  // ---------------------------------------------------------------- clock + start
  const tick = () => { $("big-clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
  tick(); setInterval(tick, 10000);
  window.addEventListener("resize", () => render());
  help();
  load().catch(e => status("Couldn't load the hub: " + (e?.message || e)));
})();
