// 🏆 High score boards: /scores.html?path=<library path> shows one game's board (everyone at this hub, or your Flock),
// /scores.html alone lists your Flock boards. Names and titles always go in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const UI = window.RH?.UI || {};
  const toast = (t, o) => (UI.toast ? UI.toast(t, o) : console.log(t));
  const q = new URLSearchParams(location.search);
  const gamePath = q.get("path");
  let scope = q.get("scope") === "flock" ? "flock" : "event";
  const fmt = n => Number(n).toLocaleString();
  const when = t => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const showErr = t => { $("sc-err").hidden = !t; $("sc-err").textContent = t || ""; };

  function boardUrl() {
    const u = new URLSearchParams({ scope });
    if (gamePath) u.set("path", gamePath);
    else { u.set("system", q.get("system") || ""); u.set("crc", q.get("crc") || ""); u.set("title", q.get("title") || ""); }
    if ($("sc-verified").checked) u.set("verified", "1");
    return "/api/scores/board?" + u;
  }

  async function loadBoard() {
    const r = await fetch(boardUrl(), { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { showErr(j.error || "Couldn't load the board."); return; }
    showErr("");
    $("sc-title").textContent = "🏆 " + (j.key.title || "High scores");
    document.title = (j.key.title || "High scores") + " · RetroDuck";
    $("sc-sub").textContent = `${j.systemLabel} · ROM ${j.key.crc}` + (scope === "flock" ? " · you and your flockmates" : " · everyone on this hub");
    $("sc-tab-event").setAttribute("aria-selected", String(scope === "event"));
    $("sc-tab-flock").setAttribute("aria-selected", String(scope === "flock"));
    $("sc-tab-event").disabled = !gamePath;                 // a Flock board opened by its key has no event view
    const ol = $("sc-list");
    ol.textContent = "";
    for (const e of j.entries) {
      const li = el("li", "sc-row" + (e.me ? " sc-me" : ""));
      li.append(el("span", "sc-rank", "#" + e.rank), el("span", "sc-name trunc", e.name + (e.me ? " (you)" : "")),
        el("span", "sc-badge " + (e.verified ? "ok" : "unv"), e.verified ? "✔ Verified" : "Unverified"),
        el("span", "sc-score", fmt(e.score)), el("span", "small muted sc-when", when(e.at)));
      ol.append(li);
    }
    $("sc-empty").hidden = j.entries.length > 0;
    $("sc-empty-title").textContent = $("sc-verified").checked ? "No verified scores yet" : "No scores yet";
    $("sc-empty-text").textContent = $("sc-verified").checked ? "Verified scores come from games RetroDuck reads itself." : (j.canAdd ? "Be the first: add yours below." : "");
    $("sc-add-card").hidden = !j.canAdd;
    const mine = $("sc-mine");
    mine.textContent = "";
    for (const m of j.mine || []) mine.append(el("li", "", `${fmt(m.score)} · ${when(m.at)} · ${m.verified ? "✔ Verified" : "Unverified"}`));
    if (!(j.mine || []).length) mine.append(el("li", "muted", "None yet."));
  }

  async function addScore(ev) {
    ev.preventDefault();
    const n = Number(String($("sc-score").value).replace(/[\s,.]/g, ""));
    if (!Number.isSafeInteger(n) || n < 0) { toast("Type a whole number.", { kind: "bad" }); return; }
    const r = await fetch("/api/scores", { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "scores" },
      body: JSON.stringify({ path: gamePath, score: n }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || "Couldn't add the score.", { kind: "bad", ms: 5000 }); return; }
    $("sc-score").value = "";
    toast(`Added ${fmt(j.score)} (unverified).`, { kind: "ok" });
    loadBoard();
  }

  async function loadFlock() {
    const r = await fetch("/api/scores/flock", { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { showErr(j.error || "Couldn't load your Flock scores."); return; }
    const ul = $("sc-flock-list");
    ul.textContent = "";
    for (const b of j.boards) {
      const li = el("li", "row nowrap");
      const a = el("a", "grow trunc", b.title || b.crc);
      a.href = "/scores.html?" + new URLSearchParams({ scope: "flock", system: b.system, crc: b.crc, title: b.title });
      li.append(a, el("span", "small muted", `${b.systemLabel} · ${b.players} ${b.players === 1 ? "player" : "players"} · top ${fmt(b.top.score)} by ${b.top.me ? "you" : b.top.name}`));
      ul.append(li);
    }
    $("sc-flock-empty").hidden = j.boards.length > 0;
  }

  if (gamePath || q.get("crc")) {
    $("sc-board").hidden = false;
    $("sc-tab-event").addEventListener("click", () => { scope = "event"; loadBoard(); });
    $("sc-tab-flock").addEventListener("click", () => { scope = "flock"; loadBoard(); });
    $("sc-verified").addEventListener("change", loadBoard);
    $("sc-add").addEventListener("submit", addScore);
    if (!gamePath) $("sc-back").href = "/scores.html";
    loadBoard();
  } else {
    $("sc-flock").hidden = false;
    $("sc-back").href = "/";
    $("sc-back").textContent = "← Hub";
    loadFlock();
  }
})();
