// RetroAchievements in the hub: your account (username + Web API key, kept in this browser only), the game's
// achievement set, your progress, and a toast (optionally a chat line) when something unlocks.
// Unlocking itself only happens inside an emulator RetroAchievements approves, signed in there by the player
// (PCSX2, PPSSPP, Dolphin, Flycast among the hub's emulators; RetroArch, RALibretro, RANes… when the owner adds them).
// EmulatorJS in the browser can't award achievements, so for browser games this panel is for browsing the set and
// tracking progress. public/achievements.js says per console / emulator what works and why; the hub never fakes or
// relays an unlock and never handles a RetroAchievements password.
(function () {
  "use strict";
  const { Settings, Modal, toast, offsite } = window.RH.UI;
  const RAH = window.RH.RAHash, ACH = window.RH.Achievements;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const creds = () => Settings.get("ra") || {};
  const configured = () => !!(creds().user && creds().key);
  async function api(url) {
    const c = creds();
    const r = await fetch(url, { cache: "no-store", headers: { "X-RA-User": c.user || "", "X-RA-Key": c.key || "" } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j;
  }
  const media = p => p ? "/api/ra/media/" + String(p).replace(/^\//, "") : "";
  // Offsite links to retroachievements.org: the player's own profile and the game's page there.
  const RA_SITE = "https://retroachievements.org";
  const profileLink = user => offsite({ href: `${RA_SITE}/user/${encodeURIComponent(user)}`, label: "Your RetroAchievements profile",
    note: "Points, rank and every game you've played." });
  const gameLink = id => offsite({ href: `${RA_SITE}/game/${encodeURIComponent(id)}`, label: "This game on RetroAchievements",
    note: "Leaderboards, guides and comments." });
  const badge = (b, locked) => b ? `/api/ra/media/Badge/${encodeURIComponent(b)}${locked ? "_lock" : ""}.png` : "";

  // ---- 🏆 Achievements: ✔ / ⚠ / ✖ per console and emulator (public/achievements.js), plus, for the owner on the
  // hub's computer, the emulator's own state (switched on? signed in?) and a button to switch it on.
  let nat = null, natAt = 0, natP = null;
  function natSystems(fresh) {           // GET /api/native: which emulator each native console uses (owner only)
    if (!fresh && (natP || Date.now() - natAt < 60e3)) return natP || Promise.resolve(nat);
    natP = fetch("/api/native", { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(j => j?.available ? j.systems || null : null)
      .catch(() => null).then(s => { nat = s; natAt = Date.now(); natP = null; return s; });
    return natP;
  }
  function supportFor(system) {
    const cfg = window.RH.config || {}, raOf = cfg.raOf?.[system];
    const native = (cfg.nativeSystems || []).includes(system), s = nat?.[system];
    return ACH.support(raOf || system, { native, emulator: s?.emulator || "", exe: s?.exeName || "", raClient: !!raOf, raBuild: s?.raBuild || "" });
  }
  const supportShort = system => supportFor(system).short;
  const linksHtml = list => (list || []).map(l => offsite({ href: l.href, label: l.label })).join("");
  function supportHtml(sp, { detailsOpen = false } = {}) {
    return `<div class="ach ach-${sp.level}"><b>${esc(sp.short)}</b>
      <details${detailsOpen ? " open" : ""}><summary class="small">Why${sp.how ? " · how" : ""}</summary>
        <p class="small">${esc(sp.why)}</p>${sp.how ? `<p class="small">${esc(sp.how)}</p>` : ""}
        ${sp.hash ? `<p class="small muted">RetroAchievements identifies this console's games by ${esc(sp.hash)}${sp.hubHash ? " (RetroDuck checks it for you when you have a Web API key in 🏆)" : " (the emulator checks it when the game starts)"}.</p>` : ""}
        <div class="ra-links">${linksHtml(sp.links)}</div></details></div>`;
  }
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "native" }, body: JSON.stringify(body) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`); return j; });
  // The emulator's own RetroAchievements state, with "Switch on" / "Open it to sign in" buttons (owner, native).
  async function emulatorState(box, system) {
    const r = await fetch(`/api/native/achievements?system=${encodeURIComponent(system)}`, { cache: "no-store" }).then(x => x.ok ? x.json() : null).catch(() => null);
    if (!r?.available || !r.supported) return;
    box.querySelector(".ach-emu")?.remove();
    const line = document.createElement("div"); line.className = "small ach-emu";
    const say = r.enabled && r.signed_in ? `✔ ${esc(r.label)}: achievements on, signed in${r.hardcore ? " (hardcore)" : r.hardcore === false ? " (casual: hardcore off)" : ""}.`
      : r.signed_in ? `⚠ ${esc(r.label)}: signed in, but achievements are switched off.`
      : `ℹ ${esc(r.label)}: ${r.enabled ? "achievements on, but " : ""}not signed in. Sign in once in the emulator: ${esc(r.login)}. RetroDuck never asks for that password.`;
    line.innerHTML = `${say} ${!r.enabled ? '<button type="button" class="ach-on">Switch on in ' + esc(r.label) + "</button>" : ""}
      ${!r.signed_in ? '<button type="button" class="ach-open">Open ' + esc(r.label) + " to sign in</button>" : ""}`;
    line.querySelector(".ach-on")?.addEventListener("click", async e => {
      e.target.disabled = true;
      try { await post("/api/native/setup", { action: "achievements", system, on: true }); toast(`RetroAchievements switched on in ${r.label}.`, { kind: "ok" }); emulatorState(box, system); }
      catch (err) { toast(err.message, { kind: "bad", ms: 6000 }); e.target.disabled = false; }
    });
    line.querySelector(".ach-open")?.addEventListener("click", async e => {
      e.target.disabled = true;
      try { await post("/api/native/setup", { action: "first-boot", system }); toast(`${r.label} is open: sign in under ${r.login.split(" > ").slice(1).join(" > ")}, then close it.`, { kind: "ok", ms: 9000 }); }
      catch (err) { toast(err.message, { kind: "bad", ms: 6000 }); }
      e.target.disabled = false;
    });
    box.appendChild(line);
  }
  // A library game's ROM against RetroAchievements' list (needs the player's Web API key): recognised dump or not.
  async function hashCheck(box, path) {
    if (!configured() || !path) return;
    let r; try { r = await api("/api/ra/lookup?" + new URLSearchParams({ path })); } catch { return; }
    const line = document.createElement("div"); line.className = "small ach-hash";
    if (r.game?.matchedBy === "hash") line.innerHTML = `✔ Recognised dump: <b>${esc(r.game.title)}</b> (${Number(r.game.achievements) || 0} achievements).`;
    else if (r.hashMismatch) line.innerHTML = mismatchHtml(r);
    else if (r.game) line.innerHTML = `ℹ Matched by title: <b>${esc(r.game.title)}</b>. The emulator checks the exact dump when the game starts.`;
    else line.innerHTML = `ℹ ${esc(r.reason || "No RetroAchievements set found for this game.")}`;
    box.appendChild(line);
    if (r.hashMismatch && r.game) supportedFiles(line, r.game.id);
  }
  function mismatchHtml(r) {
    return `⚠ <b>Not a recognised dump.</b> This ROM's RetroAchievements hash (<code>${esc(String(r.md5 || "").slice(0, 12))}…</code>) isn't one RetroAchievements accepts${r.game ? ` for <b>${esc(r.game.title)}</b>` : ""}, so the emulator won't load achievements for it.
      ${r.hint === "patched" ? "It looks patched, translated or hacked: those only work when RetroAchievements lists that patch." : "Usually it's a patched or bad dump, another revision or region, or a leftover header."}
      ${r.game ? "Use one of the files RetroAchievements lists:" : ""}`;
  }
  async function supportedFiles(line, id) {
    let h; try { h = await api(`/api/ra/hashes?game=${encodeURIComponent(id)}`); } catch { h = null; }
    const list = h?.hashes || [];
    const ul = document.createElement("ul"); ul.className = "ach-files small";
    ul.innerHTML = list.slice(0, 8).map(x => `<li>${esc(x.name || x.md5)}${x.labels?.length ? ` <span class="muted">(${esc(x.labels.join(", "))})</span>` : ""}${x.patch ? " · needs a patch" : ""}</li>`).join("")
      + `<li>${offsite({ href: `${RA_SITE}/game/${encodeURIComponent(id)}/hashes`, label: "Supported game files on RetroAchievements" })}</li>`;
    line.appendChild(ul);
  }
  // Host a game: the line under Console. key avoids re-rendering (and re-asking the hub) for the same pick.
  let hostKey = "";
  async function hostLine(box, { system, path }) {
    const key = `${system}|${path || ""}|${configured()}`;
    if (!box || key === hostKey) return;
    hostKey = key;
    if (!system) { box.hidden = true; box.innerHTML = ""; return; }
    await natSystems();
    if (hostKey !== key) return;
    const sp = supportFor(system);
    box.hidden = false; box.innerHTML = supportHtml(sp);
    if (sp.level !== "no" && (window.RH.config?.nativeSystems || []).includes(system)) emulatorState(box, system);
    const realSys = window.RH.config?.raOf?.[system] || system;
    if (ACH.CONSOLES[realSys]?.hubHash) hashCheck(box, path);
  }

  // ---- account dialog (🏆 in the top bar)
  function openSettings() {
    const dlg = $("ra-dlg"), c = creds();
    $("ra-user").value = c.user || ""; $("ra-key").value = c.key || ""; $("ra-share").checked = c.share !== false;
    $("ra-result").hidden = true;
    Modal.open(dlg, { focus: c.user ? "#ra-key" : "#ra-user" });
  }
  function bindSettings() {
    const save = () => Settings.set("ra", { user: $("ra-user").value.trim(), key: $("ra-key").value.trim(), share: $("ra-share").checked });
    const show = (ok, html) => { const r = $("ra-result"); r.hidden = false; r.className = "msg " + (ok ? "info" : "error"); r.innerHTML = html; };
    $("ra-test").onclick = async () => {
      save();
      if (!configured()) return show(false, "Enter both your username and your Web API key.");
      $("ra-test").disabled = true;
      try {
        const p = await api("/api/ra/profile");
        show(true, `${p.avatar ? `<img class="ra-ava" alt="" src="${esc(media(p.avatar))}">` : ""}Signed in as <b>${esc(p.user)}</b> · ${Number(p.points || 0).toLocaleString()} points${profileLink(p.user)}`);
      } catch (e) { show(false, esc(e.message)); }
      $("ra-test").disabled = false;
    };
    $("ra-save").onclick = () => { save(); Modal.close($("ra-dlg")); toast(configured() ? "RetroAchievements saved in this browser." : "RetroAchievements turned off.", { kind: "ok" }); };
    $("ra-clear").onclick = () => { Settings.set("ra", {}); $("ra-user").value = $("ra-key").value = ""; $("ra-result").hidden = true; };
    $("ra-cancel").onclick = () => Modal.close($("ra-dlg"));
    $("ra-lists").hidden = !isOwner();
    $("ra-lists").onclick = async () => {
      $("ra-lists").disabled = true;
      try { const n = await refreshLists(); toast(`RetroAchievements lists refreshed${n ? ` (${n} console list${n === 1 ? "" : "s"} cleared)` : ""}: the next lookups fetch them again.`, { kind: "ok", ms: 5000 }); }
      catch (e) { toast(e.message, { kind: "bad", ms: 5000 }); }
      $("ra-lists").disabled = false;
    };
  }
  const isOwner = () => window.RH.config?.role === "admin" || window.RH.me?.role === "admin" || document.getElementById("libdirs-btn")?.hidden === false;
  // Owner only: the hub forgets its cached game lists (they're kept a day). Resolves with how many were cleared.
  async function refreshLists() {
    const r = await fetch("/api/ra/refresh", { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "ra" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j.removed || 0;
  }

  // ---- the game being played. params(): Promise<{ path } | { file, system, ext, name } | { system, ext, name }>
  // Library games are hashed by the hub; a file from this computer is hashed here (it never leaves the browser).
  async function lookupFor(p) {
    const qs = new URLSearchParams();
    if (p.path) qs.set("path", p.path);
    else {
      qs.set("system", p.system || ""); qs.set("ext", p.ext || ""); qs.set("name", p.name || "");
      if (p.file && p.file.size <= RAH.MAX_BYTES) {
        const data = RAH.hashData(p.system, p.ext, new Uint8Array(await p.file.arrayBuffer()));
        if (data) qs.set("md5", RAH.md5(data));
      }
    }
    return api("/api/ra/lookup?" + qs);
  }

  function createGame({ params, chat, isBrowserGame, system }) {
    let game = null, info = null, timer = 0, known = null, closed = false, reason = "", loading = true, lookup = null;
    const sp = system ? supportFor(system) : null;
    const top = () => (sp ? supportHtml(sp) : "") + (lookup?.hashMismatch ? `<div class="small ach-hash">${mismatchHtml(lookup)}</div>` : "");
    const btn = $("g-ra"), panel = $("ra-panel");
    btn.hidden = !configured();
    if (!configured()) return { close() {} };
    btn.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden && $("friends-panel")) $("friends-panel").hidden = true; btn.setAttribute("aria-expanded", String(!panel.hidden)); if (!panel.hidden) render(); };
    $("ra-close").onclick = () => { panel.hidden = true; btn.setAttribute("aria-expanded", "false"); };
    $("ra-refresh").onclick = () => poll(true);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !panel.hidden && !document.querySelector("dialog[open]")) { panel.hidden = true; btn.setAttribute("aria-expanded", "false"); }
    });
    function render() {
      const body = $("ra-body");
      $("ra-title").textContent = info?.title || game?.title || "RetroAchievements";
      if (loading) { body.innerHTML = top() + '<p class="small muted">Looking up this game…</p>'; return; }
      if (!game) {
        body.innerHTML = `${top()}<p class="small muted">${esc(reason || "No RetroAchievements set found for this game.")}</p>`
          + (isOwner() ? `<p class="small"><button type="button" class="small" id="ra-relook">↻ Refresh lists and look again</button>
            <span class="muted">The hub keeps the lists for a day: a set added since then shows up after a refresh.</span></p>` : "")
          + profileLink(creds().user);
        $("ra-relook")?.addEventListener("click", relook);
        return;
      }
      if (!info) { body.innerHTML = top() + '<p class="small muted">Loading achievements…</p>'; return; }
      const pct = info.total ? Math.round(100 * info.earned / info.total) : 0;
      body.innerHTML = `${top()}
        <div class="ra-game">${info.icon ? `<img alt="" src="${esc(media(info.icon))}">` : ""}<div class="grow">
          <div class="small muted">${esc(info.console || "")}${game.matchedBy === "title" ? " · matched by title" : ""}</div>
          <div><b>${info.earned}</b> / ${info.total} unlocked${info.earnedHardcore ? ` · ${info.earnedHardcore} hardcore` : ""}</div>
          <div class="bar"><i style="width:${pct}%"></i></div></div></div>
        ${isBrowserGame && !sp ? '<p class="small muted">Browser games can\'t unlock achievements (EmulatorJS has no RetroAchievements support). Play in an emulator with RetroAchievements built in to earn them; progress shows up here.</p>' : ""}
        <ul class="ra-list">${info.achievements.map(a => `
          <li class="${a.earned ? "got" : ""}" title="${esc(a.desc)}">
            <img alt="" loading="lazy" src="${esc(badge(a.badge, !a.earned))}">
            <div class="grow"><div class="ra-a-title">${esc(a.title)} <span class="muted small">${a.points} pts${a.type ? " · " + esc(a.type) : ""}</span></div>
              <div class="small muted">${esc(a.desc)}</div>
              ${a.earned ? `<div class="small ra-when">Unlocked ${esc(new Date(String(a.hardcore || a.earned).replace(" ", "T") + "Z").toLocaleString())}${a.hardcore ? " · hardcore" : ""}</div>`
                : a.rarity != null ? `<div class="small muted">${Math.round(a.rarity * 1000) / 10}% of players</div>` : ""}</div></li>`).join("")}</ul>
        <div class="ra-links">${gameLink(game.id)}${profileLink(creds().user)}</div>`;
    }
    async function poll(manual) {
      if (closed || !game) return;
      try {
        const next = await api(`/api/ra/progress?game=${game.id}`);
        const earned = new Set(next.achievements.filter(a => a.earned).map(a => a.id));
        if (known) for (const a of next.achievements) if (earned.has(a.id) && !known.has(a.id)) {
          toast(`🏆 ${a.title} (${a.points} pts)`, { kind: "ok", ms: 6000 });
          if (creds().share !== false) chat?.(`🏆 unlocked "${a.title}" (${a.points} pts) in ${next.title}`);
        }
        known = earned; info = next;
        if (!panel.hidden) render();
      } catch (e) { if (manual) toast(e.message, { kind: "bad", ms: 5000 }); }
    }
    async function relook() {
      loading = true; render();
      try { await refreshLists(); } catch (e) { toast(e.message, { kind: "bad", ms: 5000 }); }
      await find();
    }
    async function find() {
      try {
        const p = await params();
        const r = await lookupFor(p);
        game = r.game; reason = r.reason || ""; lookup = r;
      } catch (e) { reason = e.message; }
      loading = false;
      btn.classList.toggle("has-set", !!game);
      btn.title = (game ? `RetroAchievements: ${game.title} (${game.achievements} achievements)` : "RetroAchievements: no set found for this game")
        + (sp ? `\n${sp.short}` : "") + (lookup?.hashMismatch ? "\nNot a recognised dump" : "");
      if (!panel.hidden) render();
      if (game) { await poll(); clearInterval(timer); timer = setInterval(() => { if (!document.hidden) poll(); }, 60e3); }
    }
    find();
    return { close() { closed = true; clearInterval(timer); panel.hidden = true; btn.hidden = true; } };
  }

  document.addEventListener("DOMContentLoaded", bindSettings);
  if (document.readyState !== "loading") bindSettings();
  window.RH = Object.assign(window.RH || {}, { RA: { configured, openSettings, createGame, hostLine, supportFor, supportShort, natSystems } });
})();
