// 🧭 Setup wizard + simple mode (2026-12-13 simple pass; community: "overcomplicated").
// A short click-through on first visit (reopen: ☰ Menu > 🧭 Setup wizard). It explains by doing: it opens the
// hub's own dialogs (library folders, Check for Emus, Internet link, Wi-Fi name) instead of copying them.
// Simple mode = body.rd-simple, which hides every [data-adv] element (style.css). Nothing is removed, only hidden.
// New browsers start simple; browsers that already used the hub keep everything and get a one-time offer.
(function () {
  "use strict";
  const UI = window.RH?.UI; if (!UI) return;
  const { Settings, Modal, toast } = UI;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gb = n => Number.isFinite(n) && n >= 0 ? (n >= 1e9 ? (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB") : "?";

  let ctx = { owner: false }, step = 0, steps = [], goal = "", dlg = null;

  // 📥 The installer's one-time owner link (http://localhost:<port>/#claim=…): kept for this tab only, removed from
  // the address bar at once, and used after you sign in (POST /api/owner/claim makes this account the owner).
  try {
    const m = /^#claim=([A-Za-z0-9_-]{24,64})$/.exec(location.hash);
    if (m) { sessionStorage.setItem("rd-claim", m[1]); history.replaceState(null, "", location.pathname + location.search); }
  } catch {}
  async function claimOwner() {
    let t = ""; try { t = sessionStorage.getItem("rd-claim") || ""; } catch {}
    if (!t) return false;
    setTimeout(() => { try { sessionStorage.removeItem("rd-claim"); } catch {} }, 0);   // after init has seen it
    const r = await fetch("/api/owner/claim", { method: "POST", headers: { "content-type": "application/json", "x-retro-hub": "claim" }, body: JSON.stringify({ token: t }) })
      .then(x => x.json().catch(() => ({}))).catch(() => ({}));
    if (r.ok) { Settings.set("wizardSeen", false); Settings.set("introSeen", false); location.reload(); return true; }
    if (r.error) toast(r.error, { ms: 6000 });
    return false;
  }

  // ---------------------------------------------------------------- simple / advanced
  const isSimple = () => Settings.get("simple") !== false;
  function applySimple() {
    document.body.classList.toggle("rd-simple", isSimple());
    const b = $("adv-btn");
    if (b) { b.textContent = isSimple() ? "⚙ Show advanced features" : "⚙ Hide advanced features"; b.setAttribute("aria-pressed", String(!isSimple())); }
  }
  function setSimple(on) { Settings.set("simple", !!on); applySimple(); }

  // ---------------------------------------------------------------- the dialog
  function build() {
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = "welcome-dlg"; dlg.className = "wide welcome-dlg"; dlg.setAttribute("aria-labelledby", "wz-title");
    dlg.innerHTML = `<div class="wz-dots" id="wz-dots" aria-hidden="true"></div>
      <h2 id="wz-title"></h2><div class="wz-body" id="wz-body"></div>
      <div class="row end wz-nav"><button type="button" class="ghost small" id="wz-skip">Skip setup</button><span class="spacer"></span>
        <button type="button" id="wz-back">Back</button><button type="button" class="primary" id="wz-next">Next</button></div>`;
    document.body.append(dlg);
    dlg.querySelector("#wz-skip").addEventListener("click", () => finish(false));
    dlg.querySelector("#wz-back").addEventListener("click", () => go(step - 1));
    dlg.querySelector("#wz-next").addEventListener("click", () => go(step + 1));
    return dlg;
  }
  // Open another hub dialog on top of the wizard (they stack), by pressing its own button.
  const press = id => { const b = $(id); if (b) b.click(); };

  const STEP = {
    welcome: {
      title: "🦆 Welcome to RetroDuck",
      html: () => `<p class="wz-lead">Play retro games with friends from a link. One PC runs the games, friends just open the link in a browser. Nothing for them to install.</p>
        <div class="wz-size"><h3>💾 How much space it needs</h3>
          <table><tbody>
            <tr><td>RetroDuck itself</td><td>about 50 MB</td></tr>
            <tr><td>Browser consoles <small>(NES, SNES, Game Boy, GBA, Genesis, N64, PS1…)</small></td><td>almost nothing extra</td></tr>
            <tr><td>PC emulators <small>(PS2, GameCube / Wii, Switch, PS3, Xbox 360…)</small></td><td>0.1 to 0.4 GB each, <b>plus what they install</b>: PS3 and Xbox 360 can grow to 5 to 15 GB each</td></tr>
            <tr><td>Your games</td><td>1 MB (NES) up to 50 GB+ (PS3, Switch) per game</td></tr>
          </tbody></table>
          <p class="small muted" id="wz-space">${ctx.owner ? "Checking this PC…" : "Only the PC that runs the games needs this space. Joining a friend needs none."}</p></div>`,
      after: async () => {
        if (!ctx.owner) return;
        // The hub answers fast with what it has counted so far (partial) and keeps counting: ask again until done.
        for (let i = 0; i < 40; i++) {
          const j = await fetch("/api/space", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
          const el = dlg?.open && dlg.querySelector("#wz-space"); if (!el) return;
          if (!j || j.free == null) { el.textContent = "Couldn't measure this PC's free space."; return; }
          const more = j.partial ? "+" : "";
          el.innerHTML = `<b>This PC:</b> ${gb(j.free)} free of ${gb(j.total)} · emulators folder ${gb(j.emulators)}${more} · games folder ${gb(j.roms)}${more}`
            + (j.partial ? ` <i>(still counting…)</i>` : "")
            + (j.free < 20e9 ? `<br><span class="wz-warn">⚠ Under 20 GB free: browser consoles are fine, but PC emulators and big games need more room.</span>` : "");
          if (!j.partial) return;
          await new Promise(r => setTimeout(r, 3000));
        }
      },
    },
    goal: {
      title: "What do you want to do?",
      html: () => `<div class="wz-choices">
          <button type="button" class="wz-choice" data-goal="join"><b>🔗 Join a friend</b><span>Someone sent you a link or a code.</span></button>
          ${ctx.owner ? `<button type="button" class="wz-choice" data-goal="host"><b>🎮 Host games on this PC</b><span>Your games, your PC. Friends join from a link.</span></button>
          <button type="button" class="wz-choice" data-goal="stream"><b>📺 Host and stream</b><span>Same, plus OBS tools and viewers taking turns.</span></button>` : ""}
        </div>
        ${ctx.owner ? "" : `<p class="small muted">Hosting is set up on the PC that runs RetroDuck.</p>`}`,
      after: () => dlg.querySelectorAll("[data-goal]").forEach(b => {
        b.classList.toggle("on", b.dataset.goal === goal);
        b.addEventListener("click", () => { goal = b.dataset.goal; Settings.set("wizardGoal", goal); if (goal === "stream") setSimple(false); plan(); go(step + 1); });
      }),
      needsChoice: true,
    },
    games: {
      title: "📁 Where are your games?",
      html: () => `<p class="wz-lead">RetroDuck has a <b>roms</b> folder with one folder per console. Put games there, or point each console at a folder you already have.</p>
        <div class="wz-actions"><button type="button" class="primary" id="wz-libdirs">📁 Pick game folders</button></div>
        <p class="small muted">No games yet? That's fine: add them any time, then press 🔄 in the game list. Only play games you own.</p>`,
      after: () => dlg.querySelector("#wz-libdirs")?.addEventListener("click", () => press("libdirs-btn")),
    },
    emus: {
      title: "🧩 Emulators",
      html: () => `<p class="wz-lead">Browser consoles work right away. Bigger consoles need a PC emulator; RetroDuck finds the ones you have.</p>
        <div class="wz-emus" id="wz-emus" aria-live="polite">Checking…</div>
        <div class="wz-actions"><button type="button" id="wz-emu-full">See the full list</button></div>`,
      after: async () => {
        dlg.querySelector("#wz-emu-full")?.addEventListener("click", () => { finish(true, true); press("emu-check-btn"); $("emu-check-btn")?.scrollIntoView({ block: "center" }); });
        const j = await fetch("/api/emulators", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
        const box = dlg.querySelector("#wz-emus"); if (!box) return;
        const cons = (j?.consoles || []).filter(c => !c.otherOs);
        if (!cons.length) { box.textContent = "Couldn't check right now. The full list is under Check for Emus."; return; }
        const ready = cons.filter(c => c.installed), miss = cons.filter(c => !c.installed);
        box.innerHTML = `<p><b>${ready.length} of ${cons.length}</b> PC-emulator consoles ready.</p>`
          + (ready.length ? `<p class="small">✔ ${ready.slice(0, 14).map(c => esc(c.label)).join(", ")}${ready.length > 14 ? "…" : ""}</p>` : "")
          + (miss.length ? `<p class="small muted">Not yet: ${miss.slice(0, 14).map(c => esc(c.label)).join(", ")}${miss.length > 14 ? "…" : ""}. Add them only for consoles you play.</p>` : "");
      },
    },
    get: {
      title: "📥 Get emulators & free games",
      html: () => `<p class="wz-lead">Pick what to download. Everything comes from each project's own site and is checked first
          (publisher's checksum and a virus scan). Your own emulator folders are never touched.</p>
        <div id="wz-get" class="wz-get" aria-live="polite">Loading the list…</div>`,
      after: () => Get.render(dlg.querySelector("#wz-get")),
    },
    friends: {
      title: () => goal === "join" ? "🔗 Join a friend" : "👥 How will friends join?",
      html: () => goal === "join"
        ? `<p class="wz-lead">Paste the link or code your friend sent you.</p>
           <form class="row nowrap" id="wz-code-form" autocomplete="off"><input id="wz-code" maxlength="300" placeholder="e.g. K7QM2X or the whole link" spellcheck="false" aria-label="Link or code">
           <button type="submit" class="primary">Join</button></form>
           <p class="small muted">No code yet? Open games are under 🌊 <b>Open games</b> next to Play.</p>`
        : `<div class="wz-choices">
            <div class="wz-choice static"><b>🏠 Same Wi-Fi</b><span>Works now. Copy an invite link from your lobby.</span>
              ${$("lname-btn") && !$("lname-btn").hidden ? `<button type="button" class="small" id="wz-lname">Give this PC an easy name</button>` : ""}</div>
            <div class="wz-choice static"><b>🌍 Anywhere</b><span>Turn on the free internet link, then invite links work everywhere.</span>
              ${$("net-btn") && !$("net-btn").hidden ? `<button type="button" class="small" id="wz-net">Internet link…</button>` : `<span class="small muted">The PC that runs RetroDuck turns this on.</span>`}</div>
          </div>`,
      after: () => {
        dlg.querySelector("#wz-lname")?.addEventListener("click", () => press("lname-btn"));
        dlg.querySelector("#wz-net")?.addEventListener("click", () => press("net-btn"));
        dlg.querySelector("#wz-code-form")?.addEventListener("submit", e => {
          e.preventDefault();
          const v = String(dlg.querySelector("#wz-code").value || "").trim().slice(0, 300);
          if (!v) return;
          finish(true, true);
          const inp = $("code-input"), form = $("code-form");
          if (inp && form) { inp.value = v; form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit", { cancelable: true })); }
        });
      },
    },
    done: {
      title: "✅ You're set",
      html: () => `<p class="wz-lead">${goal === "join" ? "Join from a link, or pick a game under 🌊 Open games." : "Pick a game under <b>Host a game</b>, open the lobby, and send friends the invite link."}</p>
        <label class="wz-adv"><input type="checkbox" id="wz-adv" ${isSimple() ? "" : "checked"}> <span><b>Show advanced features</b><br>
          <small>Streaming tools, link cable, races and shuffle, instruments, cheats, lobby server. Off keeps the screen simple; nothing is removed.</small></span></label>
        <p class="small muted">Open this again any time: ☰ Menu > 🧭 Setup wizard.</p>`,
      after: () => dlg.querySelector("#wz-adv")?.addEventListener("change", e => setSimple(!e.target.checked)),
    },
  };

  // ---------------------------------------------------------------- 📥 downloads (setup/getstuff.py via /api/get/*)
  const Get = (() => {
    const H = { "content-type": "application/json", "x-retro-hub": "get" };
    let box = null, poll = 0, list = null;
    const sizeOf = i => i.mb ? `${i.mb} MB` : i.kb ? `${i.kb} KB` : "";
    const badge = i => i.state === "installed" ? `<span class="wz-ok">✔ Installed</span>`
      : i.state === "yours" ? `<span class="muted">Your own copy</span>` : "";
    function row(i) {
      const can = i.how === "download" && i.state !== "yours";
      const page = `<a href="${esc(i.home)}" target="_blank" rel="noopener noreferrer">site ↗</a>`;
      const what = i.kind === "game" ? `${esc(i.console.toUpperCase())} · by ${esc(i.by)} · ${esc(i.license)}` : i.kind === "bios" ? `${esc(i.license)}` : `${esc(i.for)} · ${esc(i.license)}`;
      return `<label class="wz-get-row${can ? "" : " off"}">${can ? `<input type="checkbox" data-get="${esc(i.id)}"${i.state === "installed" && i.kind !== "emulator" ? " disabled" : ""}>` : `<span class="wz-get-pad"></span>`}
        <span><b>${esc(i.name)}</b> <small class="muted">${what}${sizeOf(i) ? " · " + sizeOf(i) : ""}</small> ${badge(i)}
        ${i.about ? `<br><small>${esc(i.about)}</small>` : ""}${i.needs ? `<br><small class="muted">Needs: ${esc(i.needs)}</small>` : ""}
        ${i.how === "page" ? `<br><small class="muted">No download for this system here: get it from its ${page}.</small>` : ` <small>${page}</small>`}</span>
        <span class="wz-get-st" data-st="${esc(i.id)}"></span></label>`;
    }
    async function render(el) {
      box = el;
      list = await fetch("/api/get/list", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
      if (!box?.isConnected) return;
      if (!list?.ok) { box.textContent = list?.error || "Only the owner, on the PC that runs RetroDuck, can download emulators."; return; }
      const it = k => list.items.filter(i => i.kind === k);
      const bc = list.browserCores;
      box.innerHTML = `
        <details open><summary><b>🎮 Free games</b> <small class="muted">(their authors allow sharing)</small></summary>
          <div class="row"><button type="button" class="small" id="wz-get-allgames">Pick all free games</button></div>${it("game").map(row).join("")}</details>
        <details><summary><b>🧩 PC emulators</b> <small class="muted">(only for consoles you play)</small></summary>${it("emulator").map(row).join("")}</details>
        <details><summary><b>💾 BIOS</b> <small class="muted">(free, legal ones only)</small></summary>${it("bios").map(row).join("")}
          <p class="small">Already built in, nothing to download:</p><ul class="small">${list.builtin.map(b => `<li>${esc(b)}</li>`).join("")}</ul>
          <p class="small">Free from the console maker's own site:</p><ul class="small">${list.links.map(l => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name)} ↗</a> for ${esc(l.for)}. ${esc(l.how)}</li>`).join("")}</ul>
          <p class="small muted">Not offered: ${list.not_offered.map(n => `<b>${esc(n.what)}</b>: ${esc(n.why)}`).join(" ")}</p></details>
        ${bc && bc.files ? `<details><summary><b>🌐 Browser consoles for offline play</b></summary>
          <p class="small">NES, SNES, Genesis, PlayStation and the other browser consoles download their part the first time a game starts. Get them all now (${bc.missingMb} MB to go) for LAN parties without internet.</p>
          <div class="row"><button type="button" class="small" id="wz-get-cores" ${bc.have >= bc.files ? "disabled" : ""}>${bc.have >= bc.files ? "✔ All downloaded" : "Download browser consoles"}</button><span class="small" id="wz-cores-st"></span></div></details>` : ""}
        ${list.scanner ? "" : `<p class="small muted">No virus scanner was found here, so only downloads with a published checksum can be used.</p>`}
        <div class="row wz-get-go"><button type="button" class="primary" id="wz-get-go" disabled>Download selected</button><span class="small" id="wz-get-sum"></span></div>
        <div id="wz-get-log" class="small wz-get-log"></div>`;
      box.addEventListener("change", sum);
      box.querySelector("#wz-get-allgames")?.addEventListener("click", () => { box.querySelectorAll('[data-get]').forEach(c => { if (!c.disabled && it("game").some(g => g.id === c.dataset.get)) c.checked = true; }); sum(); });
      box.querySelector("#wz-get-go").addEventListener("click", start);
      box.querySelector("#wz-get-cores")?.addEventListener("click", cores);
      sum(); watch();
    }
    function picked() { return [...box.querySelectorAll("[data-get]:checked")].map(c => c.dataset.get); }
    function sum() {
      const ids = picked(), mb = ids.reduce((n, id) => { const i = list.items.find(x => x.id === id); return n + (i?.mb || (i?.kb || 0) / 1000); }, 0);
      const go = box.querySelector("#wz-get-go"); go.disabled = !ids.length;
      box.querySelector("#wz-get-sum").textContent = ids.length ? `${ids.length} picked, about ${mb >= 1 ? Math.round(mb) + " MB" : "1 MB"}` : "";
    }
    async function start() {
      const ids = picked(); if (!ids.length) return;
      const r = await fetch("/api/get/start", { method: "POST", headers: H, body: JSON.stringify({ ids }) }).then(x => x.json()).catch(() => ({ error: "Couldn't start." }));
      if (!r.ok) return toast(r.error || "Couldn't start.", { ms: 4000 });
      box.querySelector("#wz-get-go").disabled = true;
      watch();
    }
    async function cores() {
      await fetch("/api/get/cores", { method: "POST", headers: H, body: "{}" }).catch(() => {});
      box.querySelector("#wz-get-cores").disabled = true; watch();
    }
    function watch() {
      clearTimeout(poll);
      poll = setTimeout(async () => {
        if (!box?.isConnected) return;
        const s = await fetch("/api/get/status", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!s) return;
        const last = {};
        for (const l of s.lines || []) if (l.id) last[l.id] = l;
        for (const [id, l] of Object.entries(last)) {
          const el = box.querySelector(`[data-st="${CSS.escape(id)}"]`); if (!el) continue;
          el.textContent = l.t === "done" ? (l.ok ? "✔" : "✖") : l.t === "progress" ? (l.pct >= 0 ? `${l.pct}%` : `${l.mb} MB`) : "…";
          el.title = l.msg || "";
        }
        box.querySelector("#wz-get-log").innerHTML = (s.lines || []).filter(l => l.t === "done").map(l => `<div class="${l.ok ? "" : "wz-warn"}">${l.ok ? "✔" : "✖"} ${esc(l.msg)}</div>`).join("");
        const c = s.cores, cs = box.querySelector("#wz-cores-st");
        if (c && cs) cs.textContent = c.done ? `✔ ${c.got} downloaded${c.failed ? `, ${c.failed} failed (they still download when a game starts)` : ""}` : `${c.got} of ${c.total}…`;
        if (s.running || (c && !c.done)) watch();
        else if (s.lines?.length) { box.querySelector("#wz-get-go").disabled = !picked().length; }
      }, 900);
    }
    return { render };
  })();

  function plan() {
    steps = ["welcome", "goal"];
    if (ctx.owner && goal !== "join") steps.push("games", "emus", "get");
    steps.push("friends", "done");
  }
  function go(i) {
    if (i < 0) return;
    if (i >= steps.length) return finish(true);
    const id = steps[i];
    if (i > step && STEP[steps[step]]?.needsChoice && !goal) return;   // pick a choice first
    step = i;
    const s = STEP[id];
    dlg.querySelector("#wz-title").textContent = typeof s.title === "function" ? s.title() : s.title;
    dlg.querySelector("#wz-body").innerHTML = s.html();
    dlg.querySelector("#wz-dots").innerHTML = steps.map((_, k) => `<i class="${k === step ? "on" : k < step ? "done" : ""}"></i>`).join("");
    dlg.querySelector("#wz-back").hidden = step === 0;
    const nx = dlg.querySelector("#wz-next");
    nx.textContent = step === steps.length - 1 ? (goal === "join" ? "Done" : "Start playing") : "Next";
    nx.hidden = !!s.needsChoice && !goal;
    try { s.after?.(); } catch (e) { console.error(e); }
    (dlg.querySelector(".wz-choice.on, [data-goal], #wz-code, #wz-next:not([hidden])") || nx).focus?.();
  }
  function finish(completed, quiet) {
    Settings.set("wizardSeen", true);
    Settings.set("introSeen", true);
    if ($("intro")) $("intro").hidden = true;
    if (dlg && Modal.isOpen(dlg)) Modal.close(dlg);
    if (quiet) return;
    if (completed && goal && goal !== "join") $("empty-host")?.click();
    else if (completed && goal === "join") { $("code-input")?.focus(); }
    else toast("Setup skipped. It's under ☰ Menu > 🧭 Setup wizard.", { ms: 4000 });
  }
  function openAt(id) {
    build();
    goal = Settings.get("wizardGoal") || ""; plan();
    if (!steps.includes(id)) steps = [id];
    step = steps.indexOf(id);
    Modal.open(dlg, { focus: "#wz-next" });
    go(step);
  }
  function open() {
    build();
    goal = Settings.get("wizardGoal") || ""; plan(); step = 0;
    Modal.open(dlg, { focus: "#wz-next" });
    go(0);
  }

  // ---------------------------------------------------------------- start (app.js calls init once it knows who you are)
  let inited = false;
  function init(c) {
    ctx = { owner: !!c?.owner };
    if ($("get-btn")) $("get-btn").hidden = !ctx.owner;
    if (!ctx.owner && c?.local) { claimOwner(); }
    if (inited) return; inited = true;
    $("get-btn")?.addEventListener("click", () => openAt("get"));
    const fresh = !Settings.get("introSeen") && !Settings.get("wizardSeen");
    if (Settings.get("simple") === undefined) Settings.set("simple", fresh);   // new browsers simple, old ones unchanged
    applySimple();
    $("wizard-btn")?.addEventListener("click", open);
    $("intro-wizard")?.addEventListener("click", open);
    $("adv-btn")?.addEventListener("click", () => { setSimple(!isSimple()); toast(isSimple() ? "Simple view: advanced features hidden (not removed)." : "Advanced features shown.", { ms: 3000 }); });
    let claiming = false; try { claiming = !!sessionStorage.getItem("rd-claim"); } catch {}
    if (fresh && !claiming && !new URLSearchParams(location.search).has("join")) setTimeout(open, 400);
    else if (!fresh && !isSimple() && !Settings.get("simpleOffered")) {
      Settings.set("simpleOffered", true);
      toast("New: a simpler view. ☰ Menu > ⚙ Hide advanced features, or 🧭 Setup wizard for a walk-through.", { ms: 8000 });
    }
  }
  applySimple();
  window.RH.Welcome = { init, open, openAt, setSimple, isSimple };
})();
