// 🐣 Duckling node page (/node.html): this PC's side of MommaDock adoption. Owner, on this computer only.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ago = ms => { const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
  async function post(path, body, button) {
    if (button) button.disabled = true;
    try {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "node" }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) window.alert(j.error || `That didn't work (${r.status}).`);
    } finally { if (button) button.disabled = false; refresh(); }
  }
  function card(m) {
    const li = el("li", `momma-duck is-${m.accepted ? "up" : "pending"}`);
    const head = el("div", "momma-head");
    head.append(el("span", "momma-name trunc", `🦆 ${m.name}`), el("span", `momma-state st-${m.online ? "up" : "down"}`, m.online ? "Answering" : "Not answering"));
    li.append(head, el("div", "small muted momma-facts", m.address.replace(/^https?:\/\//, "")));
    if (m.code) { const c = el("div", "momma-code"); c.append(el("span", "small muted", "Code "), el("b", "", m.code)); li.append(c); }
    if (m.error) li.append(el("div", "small momma-result bad", m.error));
    const row = el("div", "row end");
    if (m.accepted) li.append(el("div", "small muted", m.state === "approved" || m.state === "adopted" ? "Finishing…" : "Accepted here. Now press Approve on the MommaDock board."));
    else if (m.code) { const b = el("button", "small primary", "Accept"); b.onclick = () => post("/api/node/accept", { fp: m.fp }, b); row.append(b); }
    li.append(row);
    return li;
  }
  let t = 0;
  async function refresh() {
    clearTimeout(t);
    try {
      const r = await fetch("/api/node/state", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent("/node.html"); return; }
      if (!r.ok) { const m = $("node-msg"); m.hidden = false; m.className = "msg error"; m.textContent = j.error || `Not available (${r.status}).`; return; }
      $("node-msg").hidden = true;
      $("node-title").textContent = `This PC: ${j.name}`;
      $("node-id").textContent = `node ${String(j.id).slice(0, 8)}`;
      $("node-adopted").hidden = !j.adopted; $("node-wait").hidden = !!j.adopted;
      if (j.adopted) {
        $("node-md").textContent = j.adopted.name;
        $("node-md-seen").textContent = `(${j.adopted.online ? "answering" : "not answering right now"}, since ${ago(j.adopted.at)})`;
      } else {
        const list = Array.isArray(j.mommas) ? j.mommas : [];
        $("node-list").replaceChildren(...list.map(card));
        $("node-empty").hidden = list.length > 0;
      }
    } catch { /* retry */ }
    t = setTimeout(refresh, document.hidden ? 10000 : 2000);
  }
  $("node-leave").onclick = e => { if (window.confirm("Leave this MommaDock? It can't control this PC any more until you accept it again.")) post("/api/node/leave", {}, e.target); };
  refresh();
})();
