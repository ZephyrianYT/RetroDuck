// 🔗 Group controllers (Settings > Sound, controls & stream > 🔗 Group): a wheel, its pedals and a shifter are
// separate USB devices, so each used to take its own seat (P1, P2, P3). Ticked devices in one group share one seat.
// Stored per browser in localStorage rh-padgroups (see public/input.js). Nothing is sent anywhere.
(function () {
  "use strict";
  let dlg = null, timer = 0;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // "Logitech G29 Driving Force Racing Wheel (Vendor: 046d Product: c24f)" -> "Logitech G29 Driving Force Racing Wheel"
  const nice = id => String(id).replace(/\s*\((?:STANDARD GAMEPAD\s*)?Vendor:.*\)$/i, "").replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, "").trim() || String(id);

  function build() {
    dlg = document.createElement("dialog");
    dlg.id = "padgroups-dlg";
    dlg.innerHTML = `
      <h3>🔗 Group controllers</h3>
      <p class="small muted">A wheel, its pedals and a shifter are separate devices, so each one took its own player seat.
        Tick the devices that belong together and press <b>Make one player</b>: they then share one seat.
        Saved on this computer only.</p>
      <div id="pg-list" class="col" style="gap:6px;margin:10px 0"></div>
      <div id="pg-groups" class="small"></div>
      <div class="row" style="margin-top:12px;gap:8px;justify-content:flex-end">
        <button class="small" type="button" id="pg-clear">Ungroup all</button>
        <button class="small primary" type="button" id="pg-make">Make one player</button>
        <button class="small" type="button" id="pg-close">Close</button>
      </div>`;
    document.body.appendChild(dlg);
    dlg.querySelector("#pg-close").onclick = () => dlg.close();
    dlg.querySelector("#pg-clear").onclick = () => { window.RH.Input.savePadGroups([]); render(true); };
    dlg.querySelector("#pg-make").onclick = () => {
      const ids = [...dlg.querySelectorAll("#pg-list input:checked")].map(i => i.value);
      if (ids.length < 2) { dlg.querySelector("#pg-groups").textContent = "Tick at least 2 devices."; return; }
      // A device can only be in one group: take it out of any older one first.
      const old = window.RH.Input.padGroups().map(g => g.filter(id => !ids.includes(id)));
      window.RH.Input.savePadGroups([...old, ids]);
      render(true);
    };
    dlg.addEventListener("close", () => { clearInterval(timer); timer = 0; });
  }

  function render(force) {
    const list = Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter(Boolean);
    const ids = [...new Set(list.map(g => g.id))];
    const box = dlg.querySelector("#pg-list");
    const key = ids.join("\n");
    if (force || box.dataset.key !== key) {
      const ticked = new Set([...box.querySelectorAll("input:checked")].map(i => i.value));
      box.dataset.key = key;
      box.innerHTML = ids.length
        ? ids.map((id, i) => `<label class="check"><input type="checkbox" value="${esc(id)}" ${ticked.has(id) && !force ? "checked" : ""}> ${esc(nice(id))}</label>`).join("")
        : `<span class="small muted">No controllers seen yet: press a button on each one.</span>`;
    }
    const groups = window.RH.Input.padGroups();
    dlg.querySelector("#pg-groups").innerHTML = groups.length
      ? "<b>Groups:</b><br>" + groups.map((g, i) => `${i + 1}. ${g.map(id => esc(nice(id))).join(" + ")}`).join("<br>")
      : `<span class="muted">No groups: every device gets its own seat.</span>`;
  }

  function open() {
    if (!dlg) build();
    render(true);
    if (!dlg.open) dlg.showModal();
    clearInterval(timer); timer = setInterval(() => render(false), 1000);   // devices show up after their first press
  }

  document.addEventListener("click", e => { if (e.target.closest?.("[data-open-padgroups]")) open(); });
  window.RH = Object.assign(window.RH || {}, { PadGroups: { open } });
})();
