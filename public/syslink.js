// 🎮 Xbox 360 System Link rooms: 2-4 hubs, each running its own Xenia (netplay build) with its own copy of the game.
// The server does the work (core/net/syslink.mjs, syslink-routes.mjs); this panel only exists for the owner on the
// hub's own PC (GET /api/syslink answers { available: false } to anyone else).
(function () {
  "use strict";
  const { guard, toast } = window.RH.UI;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let st = null, timer = null, games = null;

  const post = (route, body) => fetch(`/api/syslink/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "syslink" },
    body: JSON.stringify(body || {}) }).then(async r => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `Request failed (${r.status})`); e.warn = j.warn; throw e; }
    return j;
  });

  const idLine = id => id ? `Title ${esc(id.titleId)} · media ${esc(id.mediaId || "?")} · v${esc(id.version || "?")}${id.tu ? " · TU " + esc(id.tu) : " · no TU"}` : "";
  const matchBadge = m => !m ? "" : m.level === "ok" ? '<span class="badge sl-ok" title="Same game, release, build and title update">✔ match</span>'
    : m.level === "warn" ? `<span class="badge sl-warn" title="${esc(m.diffs.join(" "))}">⚠ differs</span>` : `<span class="badge full" title="${esc(m.diffs.join(" "))}">✖ different game</span>`;

  // Plain words first (✔ Same game / ⚠ Different version / ✖ Wrong game); ids, addresses and hashes under Details.
  const gameBadge = m => !m.match ? '<span class="badge sl-ok" title="The room host: everyone else is compared with this copy">✔ Room game</span>'
    : m.match.level === "ok" ? '<span class="badge sl-ok">✔ Same game</span>'
    : m.match.level === "warn" ? '<span class="badge sl-warn">⚠ Different version</span>' : '<span class="badge full">✖ Wrong game</span>';
  void matchBadge;
  function membersHtml(v) {
    return `<ul class="list sl-members">${v.members.map(m => `<li>
      <div class="grow"><div class="title">P${m.slot + 1} · ${esc(m.name)}${m.host ? " (host)" : ""}${v.you === m.slot ? " · you" : ""}</div>
      ${m.match?.level === "warn" ? `<div class="sub small">${esc(m.match.diffs.join(" "))}</div>` : ""}
      <details class="sub small sl-tech"><summary>Details</summary><span class="id">${esc(m.lanIp)}</span> · ${idLine(m.identity)}</details></div>
      ${gameBadge(m)}
      <span class="badge ${m.ready ? "sl-ok" : ""}">${v.phase === "started" ? (m.playing ? "Playing" : "In match") : m.ready ? "Ready" : "Not ready"}</span>
    </li>`).join("")}</ul>`;
  }
  function progressHtml(v) {
    const ready = v.members.filter(m => m.ready).length, n = v.members.length;
    return `<div class="sl-progress" role="progressbar" aria-valuemin="0" aria-valuemax="4" aria-valuenow="${ready}" aria-label="Hubs ready">
      ${[0, 1, 2, 3].map(i => `<span class="${i < ready ? "on" : i < n ? "in" : ""}"></span>`).join("")}</div>
      <div class="small"><b>${ready} of ${n} ready</b> · ${n}/4 players · at least 2 ready to start</div>`;
  }
  // Network choice without adapters: LAN = the home network; Remote = a virtual LAN (Radmin VPN, ZeroTier, Hamachi).
  const VIRTUAL = /radmin|zerotier|hamachi|vpn|wireguard|openvpn|tap-|wintun|tailscale/i;
  const PRIV = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
  const netKind = n => n.routed ? "tunnel" : VIRTUAL.test(n.name) || !PRIV.test(n.ip) ? "remote" : "lan";
  let manualNet = false;
  function pickNet() {
    const where = document.querySelector('input[name="sl-where"]:checked')?.value || "lan";
    const nets = st?.nets || [], sel = $("sl-net");
    if (!manualNet) { const n = nets.find(x => netKind(x) === where); if (n) sel.value = n.ip; }
    const cur = nets.find(x => x.ip === sel.value);
    $("sl-net-sum").textContent = !nets.length ? "No network found."
      : !manualNet && !nets.some(x => netKind(x) === where) ? (where === "lan" ? "No home network found: pick one under Advanced."
        : "No virtual LAN found: install Radmin VPN or ZeroTier, join the same network as your friends, then reopen this.")
      : cur ? `Using ${cur.name}` + (netKind(cur) === "tunnel" ? " (won't work: no broadcasts)" : "") : "";
  }
  function stepsHtml(v, mySlot) {
    const host = v.members.find(m => m.slot === 0);
    return `<div class="sl-steps"><b>Now in the game:</b> ${mySlot === 0
      ? "you are P1: open the game's <b>System Link</b> menu and <b>create</b> a game. The others join it from their System Link menu."
      : `P1 (${esc(host?.name || "host")}, <span class="id">${esc(host?.lanIp || v.hostIp)}</span>) creates the game in the <b>System Link</b> menu; then open <b>System Link</b> and <b>join</b> it.`}
      Allow Xenia through Windows Firewall (private networks) if Windows asks. If no game shows up, check everyone picked the same network.</div>`;
  }

  function render() {
    const box = $("sl-box");
    if (!box) return;
    box.hidden = !st?.available;
    if (box.hidden) return;
    const v = st.hosting || st.joined?.view, busy = !!(st.hosting || st.joined);
    $("sl-setup").hidden = busy; $("sl-room").hidden = !busy;
    const np = st.netplay || {};
    $("sl-help").innerHTML = np.ok
      ? "Each player runs their own Xenia with their own copy of the game, on one LAN or virtual LAN (Radmin VPN, ZeroTier, Hamachi). Host a room here, or join one under <i>Other hubs nearby</i> or by its address."
      : `⚠ System Link needs the Xenia Canary <b>netplay</b> build: ${esc(np.fix || np.detail || "not found")}`;
    if (!busy) {
      const nets = $("sl-net"), keepNet = nets.value;
      nets.textContent = "";
      for (const n of st.nets || []) { const o = document.createElement("option"); o.value = n.ip; o.textContent = `${n.name} · ${n.ip}${n.routed ? " (no broadcasts: System Link won't work)" : ""}`; nets.appendChild(o); }
      if (keepNet) nets.value = keepNet;
      pickNet();
      const sel = $("sl-game"), keep = sel.value;
      sel.textContent = "";
      for (const g of games || []) { const o = document.createElement("option"); o.value = g.path; o.textContent = g.name; sel.appendChild(o); }
      if (keep) sel.value = keep;
      $("sl-host").disabled = !(games || []).length || !(st.nets || []).length;
      if (games && !games.length) $("sl-help").innerHTML += "<br>No Xbox 360 games in the server library yet.";
      return;
    }
    const mine = st.hosting ? st.hosting.members.find(m => m.slot === 0) : v?.members?.find(m => m.slot === v.you);
    const head = st.hosting ? `Hosting <b>${esc(st.hosting.game)}</b> on <span class="id">${esc(st.hosting.hostIp)}</span>`
      : `In <b>${esc(st.joined.host)}</b>'s room · your copy: <b>${esc(st.joined.game)}</b> on <span class="id">${esc(st.joined.lanIp)}</span>`;
    let html = `<div>${head}</div>` + (v ? progressHtml(v) : `<div class="small muted">Connecting…</div>`);
    if (st.joined?.error) html += `<div class="sl-err">${esc(st.joined.error)}</div>`;
    if (v) html += membersHtml(v);
    if (v?.phase === "started") html += stepsHtml(v, v.you);
    else if (st.hosting) html += `<div class="small muted">${v.canStart ? (v.warnings.length ? "⚠ Some hubs differ: Start asks first." : "Ready to start.") : esc(v.startWhy)}</div>`;
    $("sl-status").innerHTML = html;
    const started = v?.phase === "started";
    $("sl-ready").hidden = started || !!st.joined?.closed;
    $("sl-ready").textContent = mine?.ready ? "Not ready" : "Ready";
    $("sl-ready").classList.toggle("primary", !mine?.ready);
    $("sl-copy").hidden = !st.hosting || started;
    $("sl-start").hidden = !st.hosting || started;
    $("sl-start").disabled = !v?.canStart;
    $("sl-launch").hidden = !started || st.running;
    $("sl-leave").textContent = st.hosting ? "Close room" : "Leave room";
  }

  async function refresh() {
    try { st = await fetch("/api/syslink", { cache: "no-store" }).then(r => r.json()); } catch { st = null; }
    if (st?.available && !st.hosting && !st.joined && !games) {
      try { const r = await fetch("/api/library", { cache: "no-store" }); if (r.ok) games = (await r.json()).filter(g => g.system === "xbox360" && !g.app); } catch {}
    }
    render();
    clearTimeout(timer);
    if (st?.available) timer = setTimeout(() => { if (!document.hidden) refresh(); else timer = setTimeout(refresh, 5000); }, st.hosting || st.joined ? 2000 : 15000);
  }

  async function act(route, body, okMsg) {
    try { const r = await post(route, body); if (okMsg) toast(okMsg, { ms: 4000 }); return r; }
    catch (e) {
      if (route === "start" && e.warn?.length) {
        if (confirm(`Some hubs have a different copy:\n\n${e.warn.join("\n")}\n\nThey may not see each other's game, or may desync. Start anyway?`)) return act("start", { force: true }, "Started: Xenia is opening on every ready hub.");
        return null;
      }
      toast(e.message, { kind: "bad", ms: 8000 });
      return null;
    } finally { refresh(); }
  }

  function init() {
    if (!$("sl-box")) return;
    $("sl-host").addEventListener("click", guard($("sl-host"), () => act("host", { path: $("sl-game").value, lan_ip: $("sl-net").value }, "System Link room open. Press Ready, then Start when 2-4 hubs are ready.")));
    $("sl-join-form").addEventListener("submit", e => { e.preventDefault(); const a = $("sl-addr").value.trim(); if (a) act("join", { address: a }, "You have a seat. Press Ready."); });
    $("sl-ready").addEventListener("click", guard($("sl-ready"), () => {
      const v = st?.hosting || st?.joined?.view, me = st?.hosting ? v?.members.find(m => m.slot === 0) : v?.members.find(m => m.slot === v.you);
      return act("ready", { ready: !me?.ready });
    }));
    $("sl-start").addEventListener("click", guard($("sl-start"), () => act("start", {}, "Started: Xenia is opening on every ready hub.")));
    $("sl-launch").addEventListener("click", guard($("sl-launch"), () => act("launch", {}, "Starting Xenia again.")));
    $("sl-leave").addEventListener("click", guard($("sl-leave"), () => act("leave", {})));
    document.querySelectorAll('input[name="sl-where"]').forEach(r => r.addEventListener("change", () => { manualNet = false; pickNet(); }));
    $("sl-net").addEventListener("change", () => { manualNet = true; pickNet(); });
    // The room address the others paste under Join room: this hub on the room's network.
    $("sl-copy").addEventListener("click", async () => {
      const addr = `${st?.hosting?.hostIp || ""}:${location.port || (location.protocol === "https:" ? 443 : 80)}`;
      try { await navigator.clipboard.writeText(addr); toast(`Copied ${addr}: send it to the other players.`, { kind: "ok" }); }
      catch { prompt("Room address to send to the other players:", addr); }
    });
    refresh();
  }

  // "Join room" on a System Link room under Other hubs nearby (app.js renderLan).
  async function join(l, btn) {
    btn.disabled = true;
    await act("join", { lobby_id: l.lobby_id }, "You have a seat. Press Ready.");
    btn.disabled = false;
  }

  window.RH = Object.assign(window.RH || {}, { Syslink: { refresh, join, get available() { return !!st?.available; } } });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
