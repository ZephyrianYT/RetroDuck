// 🦆 MommaDock board: every RetroDuck and duckling this hub hears on the LAN (GET /api/momma/ducks, owner only).
// Read only. Everything from the network goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const list = $("momma-list"), msg = $("momma-msg"), empty = $("momma-empty"), sum = $("momma-sum");
  const LABEL = { up: "Up", down: "Down", stopped: "Stopped" };
  const ago = s => (s < 5 ? "just now" : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function card(d) {
    const li = el("li", `momma-duck is-${d.state}`);
    const head = el("div", "momma-head");
    head.append(el("span", "momma-name trunc", d.name ? `🐣 ${d.name}` : "🦆 Main hub"),
      el("span", `momma-state st-${d.state}`, LABEL[d.state] || d.state));
    li.append(head);
    const facts = el("div", "small muted momma-facts");
    facts.textContent = [d.address.replace(/^https?:\/\//, ""), d.version ? `v${d.version}` : "", `seen ${ago(d.seen_s)}`]
      .filter(Boolean).join(" · ");
    li.append(facts);
    if (d.state === "up") {
      const play = el("div", "momma-play");
      play.textContent = d.lobbies ? `${d.lobbies} lobb${d.lobbies === 1 ? "y" : "ies"}, ${d.players} playing` : "Idle: no lobbies";
      li.append(play);
      if (d.games.length) li.append(el("div", "small momma-games trunc", d.games.join(", ")));
      const row = el("div", "row end");
      const a = el("a", "btn small", "Open ↗");
      // Only http(s) origins come from the server (the beacon's source address + its port).
      if (/^https?:\/\/[0-9.]+(:\d+)?$/.test(d.address)) { a.href = d.address + "/"; a.target = "_blank"; a.rel = "noopener noreferrer"; row.append(a); }
      li.append(row);
    }
    return li;
  }

  // ---------------------------------------------------------------- duckling nodes (adoption + commands)
  const nList = $("nodes-list"), nMsg = $("nodes-msg"), nEmpty = $("nodes-empty"), nSelf = $("nodes-self");
  const NSTATE = { pending: "Waiting", accepted: "Accepted on the node", approved: "Approved here", adopted: "Adopted" };
  async function act(path, body, button) {
    if (button) button.disabled = true;
    try {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "momma" },
        body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) window.alert(j.error || `That didn't work (${r.status}).`);
    } finally { if (button) button.disabled = false; refreshNodes(); }
  }
  function nodeCard(n) {
    const li = el("li", `momma-duck is-${n.state === "adopted" ? (n.online ? "up" : "down") : "pending"}`);
    const head = el("div", "momma-head");
    head.append(el("span", "momma-name trunc", `🐣 ${n.name}`),
      el("span", `momma-state st-${n.state === "adopted" ? (n.online ? "up" : "down") : "pending"}`,
        n.state === "adopted" ? (n.online ? "Online" : "Offline") : NSTATE[n.state] || n.state));
    li.append(head);
    li.append(el("div", "small muted momma-facts", [n.ip, n.version ? `v${n.version}` : "", n.seen_s == null ? "" : `seen ${ago(n.seen_s)}`]
      .filter(Boolean).join(" · ")));
    const row = el("div", "row end");
    if (n.state !== "adopted") {
      const code = el("div", "momma-code");
      code.append(el("span", "small muted", "Code "), el("b", "", n.code));
      li.append(code);
      li.append(el("div", "small muted", n.state === "approved" ? "Now press Accept on that PC (☰ > 🐣 Duckling node) if it shows this code."
        : "Approve only if that PC shows exactly this code."));
      if (n.state !== "approved") {
        const ok = el("button", "small primary", "Approve");
        ok.onclick = () => act("/api/momma/nodes/approve", { id: n.id }, ok);
        row.append(ok);
      }
    } else {
      for (const [cmd, label, args] of [["stations.status", "Status", {}], ["stations.start", "▶ Start stations", {}], ["stations.stop", "■ Stop stations", {}]]) {
        const b = el("button", "small", label);
        b.onclick = () => act("/api/momma/nodes/command", { id: n.id, cmd, args }, b);
        row.append(b);
      }
      if (n.queued.length) li.append(el("div", "small muted", `Waiting to run: ${n.queued.join(", ")}`));
      const last = n.results[0];
      if (last) {
        const r = el("div", `small momma-result ${last.ok ? "ok" : "bad"}`);
        r.textContent = `${last.ok ? "✓" : "✗"} ${last.cmd}: ${last.out || (last.ok ? "done" : "failed")}`;
        li.append(r);
      }
    }
    const forget = el("button", "small ghost", "Forget");
    forget.onclick = () => { if (window.confirm(`Forget "${n.name}"? It stops taking orders from this MommaDock and can be adopted again.`)) act("/api/momma/nodes/forget", { id: n.id }, forget); };
    row.append(forget);
    li.append(row);
    return li;
  }
  async function refreshNodes() {
    try {
      const r = await fetch("/api/momma/nodes", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { $("nodes-card").hidden = r.status === 404 || r.status === 403; return; }
      $("nodes-card").hidden = false;
      nSelf.textContent = `This MommaDock: ${j.self.name} · ${j.self.id.slice(0, 8)}`;
      const nodes = Array.isArray(j.nodes) ? j.nodes : [];
      nList.replaceChildren(...nodes.map(nodeCard));
      nEmpty.hidden = nodes.length > 0;
      nMsg.hidden = true;
    } catch { nMsg.hidden = false; nMsg.className = "msg error"; nMsg.textContent = "Can't load nodes right now. Retrying…"; }
  }

  let timer = 0;
  async function refresh() {
    refreshNodes();
    clearTimeout(timer);
    try {
      const r = await fetch("/api/momma/ducks", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        msg.hidden = false; msg.className = "msg error";
        msg.textContent = j.error || `The board is not available (${r.status}).`;
        list.replaceChildren(); empty.hidden = true; sum.textContent = "";
        if (r.status === 401) location.href = "/login.html?next=" + encodeURIComponent("/momma.html");
        return;                                              // 403 / 404: nothing will change by itself
      }
      msg.hidden = true;
      if (!j.self?.lan) {
        msg.hidden = false; msg.className = "msg";
        msg.textContent = "LAN discovery is off on this hub (LAN_DISCOVERY=0, or it only listens on this computer), so it can't hear other ducks.";
      }
      const ducks = Array.isArray(j.ducks) ? j.ducks : [];
      list.replaceChildren(...ducks.map(card));
      empty.hidden = ducks.length > 0;
      const up = ducks.filter(d => d.state === "up").length, down = ducks.filter(d => d.state === "down").length;
      const players = ducks.reduce((n, d) => n + (d.players || 0), 0);
      sum.textContent = ducks.length ? `${up} up${down ? `, ${down} down` : ""} · ${players} playing` : "";
    } catch {
      msg.hidden = false; msg.className = "msg error"; msg.textContent = "Can't reach this hub right now. Retrying…";
    }
    timer = setTimeout(refresh, document.hidden ? 15000 : 3000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  refresh();
})();
