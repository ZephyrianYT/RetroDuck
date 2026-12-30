// 🩹 Patcher (owner): patch a library game and save the result next to it, in <rom folder>/patched/<category>/.
// Three tabs: Online patches (the patch catalog, matched by the ROM's checksums), Patch file (your own .ips .bps
// .ups .ppf .aps .xdelta .bdf / Archipelago .ap*), Combo randomizers (SMZ3 / Archipelago: make the ROM or seed on
// their site, then bring the result here). The server does the patching (core/library/patcher.mjs).
(function () {
  "use strict";
  const { Modal, toast, offsite } = window.RH.UI;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const PATCH_ACCEPT = ".ips,.ebp,.bps,.ups,.ppf,.aps,.xdelta,.xdelta3,.vcdiff,.delta,.bdf,.bsdiff,.bsdiff4,.apsm,.aplttp,.apsmz3,.apsmw,.apz5,.apmm2,.apdkc3,.apsoe,.apl2ac,.apff1,.apsmz3,.zip";
  const CAT_GUESS = [["coop", /co-?op|multi-?player|netplay|\b[24]p\b|split-?screen|versus/i], ["randomizer", /rando|seed|smz3|ootmm|archipelago|multiworld|\.ap[a-z0-9]+$/i],
    ["translation", /translat|english|\beng?\b|t-?en\b|fan ?tl/i], ["qol", /\bqol\b|60 ?fps|widescreen|fix|restor|improv|enhanc|redux|unlock/i]];
  const guess = n => (CAT_GUESS.find(([, re]) => re.test(n)) || ["custom"])[0];
  const isPatch = n => /\.(ips|ebp|bps|ups|ppf|aps|xdelta3?|vcdiff|delta|bdf|bsdiff4?|ap[a-z0-9]{1,8})$/i.test(n);

  let dlg = null, cur = null;      // cur: { item, opts, info, tab }

  function post(url, body, type) {
    return fetch(url, { method: "POST", headers: { "Content-Type": type || "application/octet-stream", "X-Retro-Hub": "patcher",
      ...(body instanceof File ? { "X-File-Name": encodeURIComponent(body.name).slice(0, 300) } : {}) }, body })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || (r.status === 404 ? "This hub hasn't got the Patcher yet: restart RetroDuck." : `Request failed (${r.status})`)); return j; });
  }
  const q = (k, v) => `${k}=${encodeURIComponent(v)}`;

  function build() {
    dlg = document.createElement("dialog");
    dlg.id = "patcher-dlg"; dlg.className = "patcher-dlg";
    dlg.setAttribute("aria-labelledby", "patcher-title");
    dlg.innerHTML = `<form method="dialog" class="pt-head"><h2 id="patcher-title">🩹 Patcher</h2><button class="icon-btn" value="close" aria-label="Close">✕</button></form>
      <div class="pt-game small"></div>
      <div class="tabs pt-tabs" role="tablist">
        <button type="button" role="tab" data-pt-tab="online">Online patches</button>
        <button type="button" role="tab" data-pt-tab="file">Patch file</button>
        <button type="button" role="tab" data-pt-tab="combo">Combo randomizers</button>
      </div>
      <div class="pt-body"></div>
      <div class="pt-result" aria-live="polite"></div>
      <div class="pt-copies"></div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("click", onClick);
    dlg.addEventListener("change", onChange);
    dlg.addEventListener("dragover", e => { const z = e.target.closest(".pt-drop"); if (z) { e.preventDefault(); z.classList.add("drop"); } });
    dlg.addEventListener("dragleave", e => e.target.closest(".pt-drop")?.classList.remove("drop"));
    dlg.addEventListener("drop", e => {
      const z = e.target.closest(".pt-drop"); if (!z) return;
      e.preventDefault(); z.classList.remove("drop");
      const f = e.dataTransfer.files[0]; if (f) setFile(z.dataset.kind, f);
    });
  }

  // When RetroDuck can't apply a patch: web patchers that read a few more formats. They run in the browser on your
  // own files; save the result and add it to the library (or drop it on My files).
  const otherPatchers = () => `<p class="small muted">Other patchers can read a few formats RetroDuck can't:
    ${offsite({ href: "https://www.marcrobledo.com/RomPatcher.js/", label: "Rom Patcher JS", note: "RUP and xdelta with extra compression; can also make patches and fix ROM checksums", cls: "inline" })}
    ${offsite({ href: "https://hack64.net/tools/patcher.php", label: "Hack64 Web Patcher", note: "N64 hacks, Star Rod .mod (Paper Mario)", cls: "inline" })}
    Save the patched ROM, then add it to your library.</p>`;
  async function open(item, opts = {}) {
    if (!dlg) build();
    cur = { item, opts, info: null, tab: ["online", "file", "combo"].includes(opts.tab) ? opts.tab : "online", file: null, combo: null, busy: false };
    dlg.querySelector(".pt-result").innerHTML = "";
    render();
    Modal.open(dlg);
    const r = await fetch(`/api/patcher?${q("path", item.path)}`, { cache: "no-store" }).then(async x => x.ok ? x.json() : { reason: x.status === 404 ? "This hub hasn't got the Patcher yet: restart RetroDuck." : (await x.json().catch(() => ({}))).error || `Request failed (${x.status})` }).catch(e => ({ reason: e.message }));
    if (!cur || cur.item !== item) return;
    cur.info = r;
    if (!r.online?.length && !r.reason) cur.tab = "file";
    render();
  }

  function hashLine(i) {
    if (!i) return "Reading the ROM…";
    if (i.reason) return `<span class="coop-miss">${esc(i.reason)}</span>`;
    const h = i.hashes;
    let s = `CRC32 <span class="mono">${esc(h.crc32)}</span> · MD5 <span class="mono" title="${esc(h.md5)}">${esc(h.md5.slice(0, 12))}…</span> · SHA-1 <span class="mono" title="${esc(h.sha1)}">${esc(h.sha1.slice(0, 12))}…</span> · ${(h.size / 1048576).toFixed(2)} MB`;
    if (i.snes) s += i.snes.headered ? `<br>SNES copier header: <b>yes</b> (512 bytes). Without it: CRC32 <span class="mono">${esc(i.snes.headerless.crc32)}</span>. Patches that check the ROM get the right one automatically.`
      : `<br>SNES copier header: none.`;
    return s;
  }
  const catSelect = (sel) => `<select data-pt-cat aria-label="Save in folder">${Object.entries(cur.info?.categories || { coop: "Co-op", randomizer: "Randomizers", translation: "Translations", qol: "QoL", custom: "Other" })
    .map(([id, label]) => `<option value="${esc(id)}"${id === sel ? " selected" : ""}>patched/${esc(id)} · ${esc(label)}</option>`).join("")}</select>`;
  const headerSelect = () => cur.info?.snes ? `<label class="small">SNES header <select data-pt-header><option value="auto">Automatic</option><option value="keep">Keep as is</option>
    <option value="remove">Remove (headerless)</option><option value="add">Add one</option></select></label>` : "";

  function render() {
    if (!dlg || !cur) return;
    const i = cur.info;
    dlg.querySelector(".pt-game").innerHTML = `<b>${esc(cur.item.name)}</b><div class="muted">${hashLine(i)}</div>`;
    dlg.querySelectorAll("[data-pt-tab]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.ptTab === cur.tab)));
    const body = dlg.querySelector(".pt-body");
    const blocked = !i || i.reason;
    if (cur.tab === "online") {
      const list = i?.online || [];
      body.innerHTML = !i ? `<p class="small muted">Looking up patches…</p>`
        : !list.length ? `<p class="small muted">No catalog patches for this exact ROM. The catalog lists patch files on GitHub, matched by the ROM's checksums
            (ROMs are never downloaded). Add your own entries in <code>patches/catalog.json</code> (same layout as <code>core/patch-catalog.json</code>).</p>`
        : list.map(p => `<div class="pt-online"><div><b>${esc(p.name)}</b> <span class="var-fmt mono">${esc((p.format || "").toUpperCase())}</span>
              <span class="small muted">${esc((cur.info.categories || {})[p.category] || p.category)}${p.from === "yours" ? " · your catalog" : ""}${p.exact ? "" : " · needs the header removed"}</span>
              ${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ""}
              <div class="small muted">${p.author ? esc(p.author) : ""}${p.license ? ` · ${esc(p.license)}` : ""}</div>
              ${p.page ? offsite({ href: p.page, label: "Project page", cls: "inline" }) : ""}</div>
            <button type="button" data-pt-online="${esc(p.id)}"${blocked ? " disabled" : ""}>⬇ Download &amp; patch</button></div>`).join("");
    } else if (cur.tab === "file") {
      const f = cur.file;
      body.innerHTML = `<label class="pt-drop" data-kind="file"><input type="file" accept="${PATCH_ACCEPT}" data-pt-pick="file" hidden>
          ${f ? `📄 <b>${esc(f.name)}</b> (${(f.size / 1024).toFixed(1)} KB) <span class="small muted">· click to change</span>` : `Drop a patch file here or <u>choose one</u><br><span class="small muted">.ips .ebp .bps .ups .ppf .aps .xdelta .vcdiff .bdf, Archipelago .ap*</span>`}</label>
        <div class="pt-form"><label class="small">Name <input type="text" data-pt-label maxlength="80" value="${esc(cur.label || "")}" placeholder="e.g. English v1.3"></label>
          <label class="small">Save in ${catSelect(cur.cat || (f ? guess(f.name) : "custom"))}</label>${headerSelect()}</div>
        <p class="small muted">Saved as <code>patched/&lt;folder&gt;/${esc(cur.item.name)} [&lt;Name&gt;]</code> next to the ROM. The ROM itself is never changed. The patch file is also kept in the hub's <code>patches</code> folder.</p>
        <button type="button" class="primary" data-pt-apply${!f || blocked ? " disabled" : ""}>🩹 Patch &amp; save</button>`;
    } else {
      const c = cur.combo;
      body.innerHTML = `<p class="small">Combo randomizers join two games into one ROM (Super Metroid + A Link to the Past = SMZ3). Their own generators build it from <b>your</b> ROMs:
          make the seed there, then bring the result here and it's saved under this game in <code>patched/randomizer</code>.</p>
        <div class="pt-links">${offsite({ href: "https://samus.link/", label: "SMZ3 (samus.link)", cls: "inline" })} ${offsite({ href: "https://archipelago.gg/", label: "Archipelago", cls: "inline" })} ${offsite({ href: "https://multiworld.gg/", label: "Multiworld.GG", cls: "inline" })}</div>
        <label class="pt-drop" data-kind="combo"><input type="file" data-pt-pick="combo" hidden>
          ${c ? `🎲 <b>${esc(c.name)}</b> (${(c.size / 1048576).toFixed(2)} MB) <span class="small muted">· click to change</span>` : `Drop the finished ROM or the Archipelago patch (<code>.apsmz3</code>, <code>.aplttp</code>…) here, or <u>choose it</u>`}</label>
        <p class="small muted">A finished ROM is saved as it is. An Archipelago patch is applied to <b>this</b> game (pick the game it's for; SMZ3 patches need their combined base, which only the Archipelago launcher makes).</p>
        <button type="button" class="primary" data-pt-combo${!c || blocked ? " disabled" : ""}>💾 Save to the library</button>`;
    }
    const copies = cur.info?.copies || [];
    dlg.querySelector(".pt-copies").innerHTML = copies.length ? `<div class="var-cat">Patched copies of this game</div>` + copies.map(c =>
      `<div class="pt-copy"><span class="trunc" title="${esc(c.path)}">${esc(c.name)}</span><span class="small muted">patched/${esc(c.category)}</span>
        ${cur.opts.onPick ? `<button type="button" class="small" data-pt-play="${esc(c.path)}">▶ Launch patched</button>` : ""}</div>`).join("") : "";
  }

  function setFile(kind, f) {
    if (kind === "file") {
      if (!isPatch(f.name)) { toast("That isn't a patch file the Patcher knows.", { kind: "bad" }); return; }
      cur.file = f; cur.label = f.name.replace(/\.[^.]+$/, ""); cur.cat = guess(f.name);
    } else cur.combo = f;
    render();
  }

  function onChange(e) {
    if (e.target.matches("[data-pt-pick]")) { const f = e.target.files[0]; if (f) setFile(e.target.dataset.ptPick, f); e.target.value = ""; }
    else if (e.target.matches("[data-pt-label]")) cur.label = e.target.value;
    else if (e.target.matches("[data-pt-cat]")) cur.cat = e.target.value;
  }

  async function run(btn, work) {
    if (cur.busy) return;
    cur.busy = true; btn.disabled = true; btn.setAttribute("aria-busy", "true");
    const res = dlg.querySelector(".pt-result");
    res.innerHTML = `<div class="small muted">Patching…</div>`;
    try {
      const j = await work();
      res.innerHTML = `<div class="pt-ok">✓ ${j.reused ? "Already there (same result)" : "Saved"}: <b>${esc(j.name)}</b> in <code>patched/${esc(j.category)}</code>
        <div class="small muted">CRC32 <span class="mono">${esc(j.hashes.crc32)}</span> · SHA-1 <span class="mono">${esc(j.hashes.sha1)}</span>${j.header && j.header !== "as-is" ? ` · SNES header ${esc(j.header)}` : ""}${j.archipelago ? ` · Archipelago: ${esc(j.archipelago.game)}${j.archipelago.player ? ` (${esc(j.archipelago.player)})` : ""}` : ""}</div>
        <div class="small muted" title="${esc(j.folder)}">${esc(j.folder)}</div>
        ${cur.opts.onPick ? `<button type="button" class="small" data-pt-play="${esc(j.path)}">▶ Launch patched</button>` : ""}</div>`;
      toast(`Saved ${j.name}`, { kind: "ok" });
      cur.info.copies = [...(cur.info.copies || []).filter(c => c.path !== j.path), { path: j.path, name: j.name.replace(/\.[^.]+$/, ""), category: j.category }];
      cur.opts.onSaved?.(j);
      const keep = res.innerHTML; render(); res.innerHTML = keep;
    } catch (err) { res.innerHTML = `<div class="coop-miss small">${esc(err.message)}</div>${otherPatchers()}`; }
    finally { cur.busy = false; btn.removeAttribute("aria-busy"); if (btn.isConnected) btn.disabled = false; }
  }

  function onClick(e) {
    const t = e.target;
    const tab = t.closest("[data-pt-tab]");
    if (tab) { cur.tab = tab.dataset.ptTab; render(); return; }
    const play = t.closest("[data-pt-play]");
    if (play) { const p = play.dataset.ptPlay; Modal.close(dlg); cur.opts.onPick?.(p); return; }
    const path = q("path", cur.item.path), header = dlg.querySelector("[data-pt-header]")?.value || "auto";
    const on = t.closest("[data-pt-online]");
    if (on) return run(on, () => post(`/api/patcher/online?${path}&${q("id", on.dataset.ptOnline)}&${q("header", header)}`, "{}", "application/json"));
    const ap = t.closest("[data-pt-apply]");
    if (ap && cur.file) {
      const label = (dlg.querySelector("[data-pt-label]")?.value || "").trim(), cat = dlg.querySelector("[data-pt-cat]")?.value || "custom";
      return run(ap, () => post(`/api/patcher/apply?${path}&${q("category", cat)}&${q("label", label)}&${q("header", header)}`, cur.file));
    }
    const co = t.closest("[data-pt-combo]");
    if (co && cur.combo) {
      const f = cur.combo;
      return run(co, () => isPatch(f.name) || /\.zip$/i.test(f.name) && f.size < 32 * 1048576 && /^ap/i.test(f.name.split(".").pop())
        ? post(`/api/patcher/apply?${path}&${q("category", "randomizer")}&${q("header", header)}`, f)
        : post(`/api/patcher/import?${path}&${q("category", "randomizer")}`, f));
    }
  }

  window.RH = Object.assign(window.RH || {}, { Patcher: { open } });
})();
