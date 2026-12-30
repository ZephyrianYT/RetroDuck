// 📺 TV & console browsers (0.6.0 part C): Xbox Edge, the PS4 / PS5 browser, smart TVs, TV boxes and the big screen.
//   - detect(): which kind of screen this is (UA only; nothing is sent anywhere). <html data-screen="xbox|ps|tv">.
//   - Xbox: ask Edge for real gamepad input where it supports it, and a one-time hint about game controls.
//   - PS4 / PS5: the browser has no Gamepad API, the pad only sends arrow keys + Enter (input.js maps them to P1).
//   - Back guard: Circle (PS) / B (Xbox) / a TV remote's Back press the browser's Back. In a lobby or a game, the
//     first Back only warns; a second one within 3 s leaves the proper way (same as the Leave button).
//   - Invite QR: a big QR of the invite link, so people on the couch join from their phones. Shown by itself in
//     the lobby on TVs / consoles / the big screen; 📱 QR buttons everywhere else.
(function () {
  "use strict";
  const UA = navigator.userAgent || "";
  function detect(ua = UA) {
    if (/Xbox/i.test(ua)) return "xbox";
    if (/PlayStation\s*[45]|PlayStation;\s*PlayStation/i.test(ua)) return "ps";
    if (/SMART-?TV|Tizen|Web0S|webOS|BRAVIA|NetCast|HbbTV|GoogleTV|Android TV|CrKey|AFT[A-Z]|Roku|Viera|AQUOS/i.test(ua)) return "tv";
    return "";
  }
  const kind = detect();
  const bigScreen = () => { try { return !!sessionStorage.getItem("rh-big"); } catch { return false; } };
  const onTv = () => !!kind || bigScreen();
  if (kind) document.documentElement.dataset.screen = kind;

  // Xbox: legacy Edge on Xbox turned the pad into a mouse pointer unless the page asked for gamepad input. Newer
  // Edge ignores this property; it's harmless either way.
  if (kind === "xbox") { try { if ("gamepadInputEmulation" in navigator) navigator.gamepadInputEmulation = "gamepad"; } catch {} }

  // One-time hints (per browser).
  const once = key => { try { if (localStorage.getItem(key)) return false; localStorage.setItem(key, "1"); return true; } catch { return false; } };
  function hint(toast) {
    if (kind === "xbox" && once("rh-tv-hint-xbox"))
      toast("🎮 Xbox: if your controller moves a pointer instead of playing, switch Edge to game controls (Edge's menu), then press A here once.", { ms: 10000 });
    else if (kind === "ps" && once("rh-tv-hint-ps"))
      toast("🎮 PlayStation browser: the D-pad moves and ✕ is the jump / confirm button (it can't read other buttons). For full controls, play on a phone, PC or TV box and use the PlayStation as the screen.", { ms: 10000 });
  }

  // ---- Back guard
  let guard = null;
  function armBack({ leave, toast, label = "leave" }) {
    disarmBack();
    const g = guard = { leave, toast, warned: 0 };
    try { history.pushState({ rdBack: 1 }, ""); } catch {}
    g.onPop = () => {
      if (guard !== g) return;
      const now = Date.now();
      if (now - g.warned < 3000) {
        disarmBack(); g.leave();
        // Leaving can be cancelled (the host's "Stop hosting?" question): then guard again.
        setTimeout(() => { if (!guard && document.visibilityState !== "hidden") armBack({ leave, toast, label }); }, 800);
        return;
      }
      g.warned = now;
      try { history.pushState({ rdBack: 1 }, ""); } catch {}
      g.toast(`↩ Press Back again to ${label}.`, { ms: 3000 });
    };
    window.addEventListener("popstate", g.onPop);
  }
  function disarmBack() { if (!guard) return; window.removeEventListener("popstate", guard.onPop); guard = null; }

  // ---- Invite QR
  function qrDataUrl(text, cell = 8) {
    if (typeof window.qrcode !== "function") return "";
    try { const q = window.qrcode(0, "M"); q.addData(text); q.make(); return q.createDataURL(cell, 4); } catch { return ""; }
  }
  let dlg = null;
  function showQr(url, title = "Scan to join") {
    const src = qrDataUrl(url, 10); if (!src) return false;
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.id = "tv-qr-dlg";
      dlg.innerHTML = `<h3 id="tvq-title"></h3><img id="tvq-img" alt="QR code of the invite link" style="display:block;margin:8px auto;width:min(52vmin,420px);height:auto;image-rendering:pixelated;background:#fff;border-radius:8px">
        <p class="small muted" id="tvq-url" style="text-align:center;word-break:break-all"></p>
        <p class="small muted" style="text-align:center">The lobby password (if any) is not in the code.</p>
        <div class="row" style="justify-content:center"><button class="small" type="button" id="tvq-close">Close</button></div>`;
      document.body.appendChild(dlg);
      dlg.querySelector("#tvq-close").onclick = () => dlg.close();
    }
    dlg.querySelector("#tvq-title").textContent = "📱 " + title;
    dlg.querySelector("#tvq-img").src = src;
    dlg.querySelector("#tvq-url").textContent = url;
    if (!dlg.open) dlg.showModal();
    dlg.querySelector("#tvq-close").focus();
    return true;
  }
  // Small QR inside the lobby header (TV / console / big screen only).
  function inlineQr(box, url) {
    if (!box) return;
    const src = onTv() ? qrDataUrl(url, 5) : "";
    box.hidden = !src;
    if (!src) { box.textContent = ""; return; }
    box.innerHTML = `<img alt="QR code of the invite link" style="width:132px;height:132px;image-rendering:pixelated;background:#fff;border-radius:6px;display:block"><span class="small muted">📱 Scan to join</span>`;
    box.querySelector("img").src = src;
  }

  window.RH = Object.assign(window.RH || {}, { TV: { kind, detect, onTv, hint, armBack, disarmBack, showQr, inlineQr, qrDataUrl } });
})();
