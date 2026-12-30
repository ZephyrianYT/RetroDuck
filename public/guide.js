// 📖 Setup guide: a step-by-step tutorial for first-time owners and players (games, BIOS, emulators, arcade, Triforce,
// friends and streaming). The owner on the hub's own computer also gets a live checklist (GET /api/setup-status:
// console and folder names only). Static text is ours; anything from the server goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const dlg = $("guide-dlg");
  if (!dlg) return;
  const Modal = window.RH?.UI?.Modal;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let status = null;

  // Each chapter: [id, tab label, html (our own static text)]
  const CH = [
    ["start", "Start", `
      <p>RetroDuck runs games on the <b>host's computer</b> and streams them to friends in the browser. Three kinds of games:</p>
      <table><tr><th>Kind</th><th>Runs in</th><th>Needs</th></tr>
        <tr><td>Browser consoles (NES … PS1, PSP, arcade)</td><td>this browser (EmulatorJS)</td><td>just the game file</td></tr>
        <tr><td>Native consoles (PS2, GameCube, Switch, Triforce…)</td><td>an emulator program on the host PC</td><td>the emulator in <code>emulators/</code>, often a BIOS</td></tr>
        <tr><td>Web players (Flash, Java, ScummVM, DOS)</td><td>their own page (Off Site Games tab)</td><td>the game in <code>roms/&lt;player&gt;/</code></td></tr></table>
      <h3>Playing with friends</h3>
      <ol><li><b>Host a game</b>: pick it, choose how to play, <b>Open lobby</b>.</li>
        <li><b>Copy invite link</b> and send it. Friends open it and press Join.</li>
        <li>Everyone presses <b>Ready</b>; the host presses <b>Start match</b>.</li></ol>
      <div id="guide-checklist"></div>`],
    ["games", "Your games", `
      <p>Keep one folder per console. The owner picks where each console's games are with <b>☰ Menu &gt; Library folders</b>
        (any drive, network shares too). Consoles without one use their folder inside <code>roms/</code>.</p>
      <div class="guide-tree">Games/
  Nintendo/SNES/          → SNES
  Nintendo/GameCube/Games/        → GameCube
  Nintendo/GameCube/Games/triforce/ → Arcade: Triforce (its own console)
  Arcade/fbneo/            → Arcade (FBNeo)
  Arcade/mame/             → Arcade (MAME 2003-Plus)</div>
      <p><b>Tip:</b> a folder named after a console <i>inside</i> a library folder sorts its games into that console:
        <code>triforce</code>, <code>fbneo</code>, <code>mame</code>, <code>naomi</code>, <code>model3</code>, <code>dos</code>, <code>msx</code>…</p>
      <p>Disc games: keep the <code>.cue</code> / <code>.gdi</code> / <code>.m3u</code> next to their tracks; only the descriptor is listed.
        BIOS files are never listed as games.</p>`],
    ["bios", "BIOS", `
      <p>Put your <b>own</b> BIOS, firmware and key files in <code>roms/bios/&lt;console&gt;/</code>. Before each game RetroDuck copies
        what the emulator needs to the right place (it never replaces a file that is already there), or tells you exactly
        which file to pick when the emulator has to install it itself.</p>
      <table><tr><th>Folder</th><th>Put in it</th><th>RetroDuck does</th></tr>
        <tr><td><code>bios/</code> (top) or <code>bios/all_mame_bios/</code></td><td>arcade BIOS sets: <code>neogeo.zip</code>, <code>pgm.zip</code>…</td><td>FBNeo / MAME games load them automatically</td></tr>
        <tr><td><code>bios/ps2/</code></td><td>PS2 BIOS <code>.bin</code> (+ <code>.mec</code> / <code>.nvm</code>)</td><td>copies them into PCSX2's bios folder and selects one</td></tr>
        <tr><td><code>bios/triforce/</code> or <code>bios/dolphin/</code></td><td><code>segaboot.gcm</code></td><td>copies it into Dolphin's Triforce folder</td></tr>
        <tr><td><code>bios/switch/</code></td><td><code>prod.keys</code>, <code>title.keys</code>, firmware <code>.zip</code></td><td>copies the keys for Ryujinx / Eden; names the newest firmware zip to install</td></tr>
        <tr><td><code>bios/wiiu/</code></td><td><code>keys.txt</code></td><td>copies it next to Cemu</td></tr>
        <tr><td><code>bios/ps3/</code></td><td><code>PS3UPDAT.PUP</code> (free from playstation.com)</td><td>tells you to install it in RPCS3 (File &gt; Install Firmware)</td></tr>
        <tr><td><code>bios/psv/</code></td><td><code>PSVUPDAT.PUP</code>, <code>PSP2UPDAT.PUP</code></td><td>Vita3K's check points at them</td></tr>
        <tr><td><code>bios/xemu/</code></td><td><code>mcpx_1.0.bin</code>, flash BIOS, HDD image</td><td>checks xemu's settings point at them</td></tr>
        <tr><td><code>bios/&lt;anything&gt;/</code></td><td>RetroArch core BIOS (Amiga Kickstart, <code>5200.rom</code>, Palm ROM…)</td><td>copies the files a core asks for into RetroArch's <code>system</code> folder</td></tr></table>
      <p class="small muted">RetroDuck never downloads BIOS files and never ships them: use dumps from hardware you own.</p>`],
    ["emus", "Emulators", `
      <p>Native consoles need their emulator program in <code>emulators/&lt;name&gt;/</code> (a portable build, unzipped as it comes).
        <b>Check for Emus</b> (Play tab) lists what's found. The first time you host a native game, a <b>pre-flight check</b>
        shows what's ready and what's missing, and sets controllers up for the players.</p>
      <h3>RetroArch</h3>
      <p>One RetroArch runs many extra consoles (ZX Spectrum, Amiga, DOS, MSX, PC-98, Palm OS, TIC-80, WASM-4…). RetroDuck finds it by
        itself: <code>emulators/retroarch/</code>, your Steam library, or the usual install folders. Each console lights up once
        RetroArch has its core (RetroArch &gt; Online Updater &gt; Core Downloader). Your own <code>retroarch.cfg</code> is never changed.</p>
      <h3>Wii U online (Pretendo)</h3>
      <p>🌐 Online &gt; Cemu: import the <code>otp.bin</code> / <code>seeprom.bin</code> dumped from your own Wii U, then pick Pretendo.
        <i>Optional:</i> the community tool <b>Pretendo Account Generator</b> (github.com/TheCraZyDuDee/Pretendo-Account-Generator) can make Cemu's
        <code>account.dat</code> without the console. It isn't part of RetroDuck: it asks for your Pretendo password and sends your username
        to a third-party lookup service. Details: <code>emulators/ONLINE.md</code>.</p>
      <h3>Controllers</h3>
      <p>Guests' controllers reach native emulators as virtual Xbox pads (install ViGEmBus once: <code>setup/deps.ps1</code>).
        Without it they arrive as keyboard keys (see <code>emulators/KEYBOARD.md</code>).</p>`],
    ["arcade", "Arcade", `
      <table><tr><th>Console</th><th>Runs</th><th>Games folder</th></tr>
        <tr><td>Arcade (FBNeo)</td><td>browser</td><td><code>fbneo/</code> (or the arcade library folder)</td></tr>
        <tr><td>Arcade (MAME 2003-Plus)</td><td>browser</td><td><code>mame/</code>: needs MAME 2003-Plus (0.78) romsets</td></tr>
        <tr><td>NAOMI / Atomiswave</td><td>Flycast</td><td>found automatically in arcade folders; BIOS <code>naomi.zip</code> / <code>awbios.zip</code> in Flycast's <code>data/</code></td></tr>
        <tr><td>Sega Model 3</td><td>Supermodel</td><td><code>model3/</code></td></tr>
        <tr><td>Triforce</td><td>Dolphin 2512-395+</td><td><code>triforce/</code> (see the Triforce chapter)</td></tr>
        <tr><td>Arcade PC</td><td>TeknoParrot</td><td>its <code>UserProfiles</code> folder</td></tr></table>
      <p>Romsets must match the emulator's version (a set for a newer MAME may not boot in MAME 2003-Plus: try it under FBNeo).
        BIOS sets (<code>neogeo.zip</code>…) go in <code>roms/bios/</code>.</p>`],
    ["triforce", "Triforce", `
      <ol>
        <li><b>Dolphin 2512-395 or newer</b> in <code>emulators/dolphin/</code>. Older ones can't run Triforce: open Dolphin, Help &gt; Check for Updates (Dev), or get the newest build from dolphin-emu.org.</li>
        <li>Your Triforce dumps (<code>.iso</code>) in a folder called <code>triforce</code> (for example inside your GameCube games folder).
          They show as <b>Arcade: Triforce (Dolphin)</b>.</li>
        <li>Optional: <code>segaboot.gcm</code> in <code>roms/bios/triforce/</code> for the cabinet's test menu.</li>
        <li>Coin / Test / Service buttons: once in Dolphin, Options &gt; Configuration &gt; Triforce &gt; Controllers &gt; Configure.</li>
        <li>Host it like any native game, then <b>Share the window</b> and pick Dolphin.</li></ol>
      <table><tr><th>Game</th><th>Controls (pad 1)</th></tr>
        <tr><td>Mario Kart Arcade GP 1 / 2</td><td>steer = left stick, gas = R, brake = L, item = A</td></tr>
        <tr><td>F-Zero AX</td><td>steer = left stick, gas = R, brake = L, boost = Y</td></tr>
        <tr><td>Virtua Striker 4</td><td>move = left stick, pass = A / X, shoot = B, dash = Y</td></tr></table>
      <p class="small muted">Full notes: <code>docs/TRIFORCE.md</code> in the hub's folder.</p>`],
    ["stream", "Friends & streaming", `
      <p><b>Friends on the internet:</b> start the hub with the <i>Internet (Cloudflare Tunnel)</i> option in the RetroDuck window, then
        <b>Copy invite link</b> in a lobby. A <code>localhost</code> link only works on your own computer.</p>
      <p><b>OBS / Discord:</b> ☰ Menu &gt; 📺 OBS overlay gives one Browser Source with the game, players, chat and clocks.
        The <b>Projector</b> layout (game, P1-P4 cards, scrolling Up next) works as a pop-out window for a Discord screen share.</p>
      <p><b>Game nights:</b> queue games in the lobby's <b>📋 Up next</b>; Streamer Mode lets viewers wait for a seat.</p>`],
  ];

  function renderChecklist(box) {
    box.replaceChildren();
    if (!status?.owner) return;
    box.append(el("h3", "", "Your setup"));
    const ul = el("ul", "guide-check");
    const item = (ok, title, sub) => { const li = el("li"); li.append(el("span", "gi", ok === true ? "✅" : ok === false ? "⚠️" : "ℹ️"));
      const t = el("span", "gt", title); if (sub) t.append(el("small", "", sub)); li.append(t); ul.append(li); };
    const L = status.library || { folders: 0, missing: [] };
    item(L.folders > 0 && !L.missing.length, `${L.folders} library folder${L.folders === 1 ? "" : "s"} set`,
      L.missing.length ? "Can't be opened right now: " + L.missing.join(", ") + " (drive not connected?)" : L.folders ? "" : "☰ Menu > Library folders: pick where each console's games are.");
    const B = status.bios || [];
    item(B.length > 0, B.length ? `BIOS folder: ${B.map(b => `${b.name} (${b.files})`).join(", ")}` : "BIOS folder is empty",
      B.length ? "" : "Put your own BIOS files in roms/bios/<console>/ (see the BIOS chapter).");
    if (status.natives) {
      item(status.natives.installed.length > 0, `${status.natives.installed.length} native console${status.natives.installed.length === 1 ? "" : "s"} ready`,
        status.natives.missing.length ? "Have games but no emulator: " + status.natives.missing.join(", ") : "");
      item(!!status.retroarch, status.retroarch ? "RetroArch found" : "RetroArch not found",
        status.retroarch ? "" : "Optional: install RetroArch (retroarch.com or Steam) for the extra consoles.");
      item(!!status.bridge, status.bridge ? "Guest controllers ready" : "Guest controllers for native games are off", status.bridge ? "" : "Run setup/deps.ps1 (ViGEmBus) or see emulators/KEYBOARD.md.");
    }
    const T = status.triforce || {};
    item(T.dolphin ? true : null, T.dolphin ? "Dolphin can run Triforce" : "Dolphin is too old for Triforce (needs 2512-395+)",
      T.segaboot ? "segaboot.gcm found in roms/bios" : "segaboot.gcm not in roms/bios (optional, for the test menu)");
    box.append(ul);
  }

  let cur = "start";
  function show(id) {
    cur = CH.some(c => c[0] === id) ? id : "start";
    $("guide-tabs").querySelectorAll("[role=tab]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.ch === cur)));
    $("guide-body").innerHTML = CH.find(c => c[0] === cur)[2];      // static text from this file only
    const box = $("guide-checklist");
    if (box) renderChecklist(box);
    $("guide-body").scrollTop = 0;
  }
  function build() {
    const tabs = $("guide-tabs");
    tabs.replaceChildren(...CH.map(([id, label]) => { const b = el("button", "", label); b.type = "button"; b.setAttribute("role", "tab"); b.dataset.ch = id; return b; }));
    tabs.addEventListener("click", e => { const b = e.target.closest("[data-ch]"); if (b) show(b.dataset.ch); });
    tabs.addEventListener("keydown", e => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const i = CH.findIndex(c => c[0] === cur), n = CH[(i + (e.key === "ArrowRight" ? 1 : CH.length - 1)) % CH.length][0];
      show(n); tabs.querySelector(`[data-ch="${n}"]`).focus();
    });
    $("guide-close").addEventListener("click", () => Modal ? Modal.close(dlg) : dlg.close());
  }
  async function open(ch) {
    if (!$("guide-tabs").children.length) build();
    show(ch || cur);
    if (Modal) Modal.open(dlg); else dlg.showModal();
    try { status = await (await fetch("/api/setup-status", { cache: "no-store" })).json(); } catch { status = null; }
    const box = $("guide-checklist");
    if (box) renderChecklist(box);
  }
  document.addEventListener("click", e => { const b = e.target.closest?.("[data-open-guide]"); if (b) { e.preventDefault(); open(b.dataset.openGuide); } });
  window.RH = Object.assign(window.RH || {}, { Guide: { open } });
})();
