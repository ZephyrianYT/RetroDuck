// 🧭 Wii U online, guided (owner on the hub's own computer): 1. pick your files, 2. choose the server, 3. save & open Cemu.
// The files are YOUR Wii U's (Dumpling dump): otp.bin and seeprom.bin are console keys. They are read here in the
// browser and sent only to this hub on this computer (POST /api/online/cemu/files), which copies them into the
// folder Cemu reads and backs up whatever it replaces. Nothing is uploaded anywhere else, stored by the page or logged.
(function () {
  "use strict";
  const { Modal, toast } = window.RH.UI;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const WANT = {
    "otp.bin": { size: 1024, need: true, what: "console key file (1024 bytes)" },
    "seeprom.bin": { size: 512, need: true, what: "console key file (512 bytes)" },
    "account.dat": { max: 16384, need: false, what: "your Wii U profile (Mii name, network ID)" },
    "network_services.xml": { max: 16384, need: false, what: "only for a custom server (SmmServer)" },
  };
  let dlg = null, w = null;

  const b64 = buf => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const fields = text => Object.fromEntries(text.split(/\r?\n/).map(l => l.split("=")).filter(p => p.length > 1).map(([k, ...v]) => [k.trim(), v.join("=").trim()]));
  // The Mii name in account.dat is UTF-16BE hex.
  const mii = hex => { try { let s = ""; for (let i = 0; i + 3 < hex.length; i += 4) { const c = parseInt(hex.slice(i, i + 4), 16); if (!c) break; s += String.fromCharCode(c); } return s.slice(0, 20); } catch { return ""; } };

  function build() {
    dlg = document.createElement("dialog");
    dlg.id = "wiiu-dlg"; dlg.className = "wiiu-dlg";
    dlg.setAttribute("aria-labelledby", "wiiu-title");
    dlg.innerHTML = `<form method="dialog" class="pt-head"><h2 id="wiiu-title">🧭 Wii U online setup</h2><button class="icon-btn" value="close" aria-label="Close">✕</button></form>
      <ol class="wz-steps" aria-label="Steps"><li data-step="1">Your files</li><li data-step="2">Server</li><li data-step="3">Save &amp; open</li></ol>
      <div class="wz-body"></div>
      <div class="row wz-foot"><button type="button" class="small" data-wz="back">Back</button><span class="spacer"></span><button type="button" class="small primary" data-wz="next">Next</button></div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("click", onClick);
    dlg.addEventListener("change", onChange);
    dlg.addEventListener("dragover", e => { const z = e.target.closest(".pt-drop"); if (z) { e.preventDefault(); z.classList.add("drop"); } });
    dlg.addEventListener("dragleave", e => e.target.closest(".pt-drop")?.classList.remove("drop"));
    dlg.addEventListener("drop", e => { const z = e.target.closest(".pt-drop"); if (!z) return; e.preventDefault(); z.classList.remove("drop"); take([...e.dataTransfer.files]); });
  }

  async function take(list) {
    for (const f of list) {
      const name = f.name.toLowerCase(), spec = WANT[name];
      if (!spec) continue;
      if (spec.size && f.size !== spec.size) { toast(`${f.name} should be exactly ${spec.size} bytes: this one is ${f.size}. Use the file from your Wii U dump.`, { kind: "bad", ms: 7000 }); continue; }
      if (spec.max && f.size > spec.max) { toast(`${f.name} is too big to be the right file.`, { kind: "bad" }); continue; }
      const buf = await f.arrayBuffer();
      if (name === "account.dat") {
        const text = new TextDecoder().decode(buf), k = fields(text);
        if (!/^8[0-9a-f]{7}$/i.test(k.PersistentId || "")) { toast("That account.dat has no PersistentId: use the one in usr/save/system/act/8000000X.", { kind: "bad", ms: 7000 }); continue; }
        w.files[name] = { text, id: k.PersistentId.toLowerCase(), nnid: k.AccountId || "", mii: mii(k.MiiName || "") };
      } else if (name === "network_services.xml") w.files[name] = { text: new TextDecoder().decode(buf) };
      else w.files[name] = { b64: b64(buf) };
    }
    w.conflict = null;
    render();
  }

  function step1() {
    const tick = n => w.files[n] ? `<span class="badge sl-ok">✔ found</span>` : WANT[n].need ? `<span class="badge">needed</span>` : `<span class="badge">optional</span>`;
    const a = w.files["account.dat"];
    return `<p class="small">Drop the files from <b>your own</b> Wii U dump (Dumpling): pick the whole dump folder, or the files one by one. They are read here and copied into Cemu on this computer only.</p>
      <label class="pt-drop" data-kind="wiiu"><input type="file" multiple hidden data-wz-pick>
        <input type="file" hidden data-wz-dir webkitdirectory>Drop files here or <u>choose files</u></label>
      <div class="row"><button type="button" class="small" data-wz="dir">📂 Choose the dump folder…</button></div>
      <ul class="list wz-files">${Object.entries(WANT).map(([n, spec]) => `<li><div class="grow"><div class="title mono">${n}</div><div class="sub small">${esc(spec.what)}${n === "account.dat" && a ? ` · ${esc(a.mii || "Mii")}${a.nnid ? ` (${esc(a.nnid)})` : ""}` : ""}</div></div>${tick(n)}</li>`).join("")}</ul>`;
  }
  function step2() {
    const s = w.service, a = w.files["account.dat"];
    const opt = (v, label, sub) => `<label class="wz-opt"><input type="radio" name="wz-svc" value="${v}"${s === v ? " checked" : ""}><span><b>${label}</b><br><span class="small muted">${sub}</span></span></label>`;
    return `<p class="small">Which online server should Cemu use?</p>
      ${opt("pretendo", "Pretendo Network", "The free community replacement for Nintendo's servers (recommended).")}
      ${opt("own", "My own Pretendo server", "A pretendo-docker server you run.")}
      ${s === "own" ? `<label class="small wz-proxy">Server address <input type="text" data-wz-proxy placeholder="http://192.168.1.20:8080" value="${esc(w.proxy)}" spellcheck="false"></label>` : ""}
      ${w.files["network_services.xml"] ? opt("custom", "Custom (network_services.xml)", "The server named in your network_services.xml, e.g. SmmServer.") : ""}
      ${opt("keep", "Don't change it", "Only copy the files.")}
      ${a ? `<p class="small muted">Profile: <b>${esc(a.mii || "Mii")}</b>${a.nnid ? ` (${esc(a.nnid)})` : ""}, account ${esc(a.id)}.</p>` : `<p class="small muted">No account.dat: Cemu keeps its current profile.</p>`}
      <details class="small"><summary>Advanced</summary><p class="muted">Files go to the folder Cemu reads (its portable folder, or the settings.xml folder next to Cemu.exe, else %APPDATA%\\Cemu); the profile goes to mlc01/usr/save/system/act/${esc(a?.id || "8000000X")}. Anything replaced is copied to RetroDuck's backup folder first.</p></details>`;
  }
  function step3() {
    const a = w.files["account.dat"], c = w.conflict;
    return `<p class="small">Ready. Close Cemu if it's open (it rewrites its settings when it exits).</p>
      <ul class="small wz-sum"><li>Copy ${["otp.bin", "seeprom.bin", "account.dat", "network_services.xml"].filter(n => w.files[n]).join(", ")} into Cemu (backups first).</li>
        <li>Server: ${esc({ pretendo: "Pretendo Network", own: `your server ${w.proxy}`, custom: "network_services.xml", keep: "unchanged" }[w.service])}.</li>
        <li>Then open Cemu once so you can check the profile signs in.</li></ul>
      ${c ? `<div class="wz-warn small">⚠ Cemu already has a profile <b>${esc(c.id)}</b>${c.networkId ? ` (${esc(c.networkId)})` : ""}. Saves are kept per profile number, so if that profile is someone else's, their saves would be used by yours.
        <label class="check"><input type="checkbox" data-wz-replace${w.replace ? " checked" : ""}> Replace it with ${esc(a?.mii || "this profile")} (the old one is backed up)</label></div>` : ""}
      <div class="wz-result" aria-live="polite">${w.result || ""}</div>`;
  }

  function render() {
    dlg.querySelectorAll("[data-step]").forEach(li => li.classList.toggle("on", Number(li.dataset.step) <= w.step));
    dlg.querySelector(".wz-body").innerHTML = w.step === 1 ? step1() : w.step === 2 ? step2() : step3();
    const next = dlg.querySelector("[data-wz=next]");
    dlg.querySelector("[data-wz=back]").hidden = w.step === 1 || w.done;
    next.textContent = w.step < 3 ? "Next" : w.done ? "Done" : "💾 Save & open Cemu";
    next.disabled = w.busy || (w.step === 1 && !(w.files["otp.bin"] && w.files["seeprom.bin"])) || (w.step === 2 && w.service === "own" && !/^https?:\/\/\S+$/.test(w.proxy))
      || (w.step === 3 && !w.done && w.conflict && !w.replace);
  }

  async function save() {
    w.busy = true; w.result = `<span class="muted">Copying…</span>`; render();
    const f = w.files;
    try {
      const r = await fetch("/api/online/cemu/files", { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "online" },
        body: JSON.stringify({ otp: f["otp.bin"].b64, seeprom: f["seeprom.bin"].b64, account: f["account.dat"]?.text || "", services: f["network_services.xml"]?.text || "",
          service: w.service, proxy: w.proxy, replace: !!w.replace }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409 && j.conflict) { w.conflict = j.conflict; w.result = ""; return; }
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      w.done = true;
      w.result = `<div class="pt-ok">✓ Copied ${esc((j.copied || []).concat((j.accounts || []).map(a => "profile " + a)).join(", "))}${j.backup ? `. Old files backed up in backup/${esc(j.backup)}` : ""}.
        ${j.serviceError ? `<br>⚠ The server wasn't switched: ${esc(j.serviceError)}` : j.status?.ready ? "Cemu is ready to go online." : esc((j.status?.problems || [])[0] || "")}</div>`;
      // Open Cemu with no game so the owner can check the profile (same as the pre-flight "Open Cemu once").
      fetch("/api/native/setup", { method: "POST", headers: { "Content-Type": "application/json", "X-Retro-Hub": "native" }, body: JSON.stringify({ action: "first-boot", system: "wiiu" }) })
        .then(x => x.ok ? toast("Opening Cemu…", { kind: "ok" }) : x.json().then(e => toast(e.error || "Couldn't open Cemu.", { kind: "bad" }))).catch(() => {});
      window.RH.Online?.refresh?.();
    } catch (e) { w.result = `<div class="coop-miss small">${esc(e.message)}</div>`; }
    finally { w.busy = false; render(); }
  }

  function onClick(e) {
    const b = e.target.closest("[data-wz]"); if (!b) return;
    const a = b.dataset.wz;
    if (a === "dir") return dlg.querySelector("[data-wz-dir]").click();
    if (a === "back") { w.step = Math.max(1, w.step - 1); return render(); }
    if (a === "next") {
      if (w.step < 3) { w.step++; return render(); }
      if (w.done) { forget(); return Modal.close(dlg); }
      return save();
    }
  }
  function onChange(e) {
    if (e.target.matches("[data-wz-pick], [data-wz-dir]")) { take([...e.target.files]); e.target.value = ""; return; }
    if (e.target.name === "wz-svc") { w.service = e.target.value; return render(); }
    if (e.target.matches("[data-wz-proxy]")) { w.proxy = e.target.value.trim(); return render(); }
    if (e.target.matches("[data-wz-replace]")) { w.replace = e.target.checked; return render(); }
  }
  // Drop the key files from the page as soon as the wizard is closed.
  const forget = () => { if (w) w.files = {}; };

  function open() {
    if (!dlg) build();
    w = { step: 1, files: {}, service: "pretendo", proxy: "", replace: false, conflict: null, busy: false, done: false, result: "" };
    render();
    Modal.open(dlg, { onClose: forget });
  }
  window.RH = Object.assign(window.RH || {}, { WiiuWizard: { open } });
})();
