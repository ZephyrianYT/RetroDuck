// 🖥 Station window (Duckling Mode, phase 2b). Loaded first on the hub, Big screen and sign-in pages.
//
// stations.py opens each station window at <duckling>/big.html?station=<name>#seat=<token>. The part after # never
// reaches a server; this script keeps it in sessionStorage (this tab only) and removes it from the address bar.
// A window without that token is an ordinary RetroDuck page and nothing here runs.
//
// In a station window the PC's real controllers are hidden: Chrome only gives controllers to the focused window,
// so with four stations on one PC they would follow the mouse, not the player. Instead the station gets ITS
// controller from stations.py's pad router (over /station-input) as one standard gamepad, player 1. Everything
// that reads controllers (input.js, Big screen, calibration, EmulatorJS) sees that gamepad and nothing else.
(function () {
  "use strict";
  const KEY = "rh-station-seat";
  let seat = null;
  const m = /(?:^#|&)seat=([0-9a-f]{32,128})(?=&|$)/i.exec(location.hash);
  if (m) {
    seat = m[1].toLowerCase();
    try { sessionStorage.setItem(KEY, seat); } catch { /* private mode: works for this page only */ }
    const rest = location.hash.slice(1).split("&").filter(p => !/^seat=/i.test(p)).join("&");
    try { history.replaceState(history.state, "", location.pathname + location.search + (rest ? "#" + rest : "")); } catch { /* ignore */ }
  } else {
    try { seat = sessionStorage.getItem(KEY); } catch { seat = null; }
  }
  if (!seat || !/^[0-9a-f]{32,128}$/.test(seat)) return;
  if (location.pathname === "/login.html") return;          // keep the token for after sign-in; nothing to play here

  // ------------------------------------------------------------ one gamepad: this station's
  let pad = null;
  const list = () => [pad, null, null, null];
  try { Object.defineProperty(navigator, "getGamepads", { value: list, configurable: true, writable: true }); }
  catch { try { navigator.getGamepads = list; } catch { /* ignore */ } }
  // Real connect / disconnect events of the PC's controllers would make pages re-read pads: stop them first.
  for (const type of ["gamepadconnected", "gamepaddisconnected"]) {
    window.addEventListener(type, e => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
  }
  const fire = (type, gp) => { const e = new Event(type); e.gamepad = gp; window.dispatchEvent(e); };
  function setPad(b, a) {
    const first = !pad;
    pad = {
      id: "RetroDuck station controller (STANDARD GAMEPAD)", index: 0, connected: true, mapping: "standard",
      timestamp: performance.now(), axes: a.slice(0, 4),
      buttons: b.slice(0, 17).map((v, i) => {
        const pressed = v > ((i === 6 || i === 7) ? 0.12 : 0.5);
        return { pressed, touched: pressed, value: v };
      }),
      vibrationActuator: null, hapticActuators: [],
    };
    if (first) fire("gamepadconnected", pad);
  }
  function dropPad() {
    if (!pad) return;
    const old = pad; pad = null;
    fire("gamepaddisconnected", Object.assign({}, old, { connected: false }));
  }

  // ------------------------------------------------------------ banner ("Player 1: press A")
  let banner = null, hideAt = 0;
  function show(text, ms) {
    if (!document.body) { document.addEventListener("DOMContentLoaded", () => show(text, ms), { once: true }); return; }
    if (!banner) {
      banner = document.createElement("div");
      banner.setAttribute("role", "status");
      Object.assign(banner.style, {
        position: "fixed", left: "50%", bottom: "28px", transform: "translateX(-50%)", zIndex: "2147483000",
        padding: "12px 22px", borderRadius: "999px", background: "var(--surface-2)", color: "var(--text)",
        border: "2px solid var(--accent)", font: "600 20px var(--font-head, var(--font))", letterSpacing: ".02em",
        boxShadow: "0 6px 24px rgba(0,0,0,.45)", pointerEvents: "none", whiteSpace: "nowrap",
      });
      document.body.appendChild(banner);
    }
    banner.textContent = text;
    banner.hidden = false;
    hideAt = ms ? Date.now() + ms : 0;
    if (ms) setTimeout(() => { if (hideAt && Date.now() >= hideAt && banner) banner.hidden = true; }, ms + 20);
  }
  const hide = () => { if (banner) banner.hidden = true; hideAt = 0; };
  const HINT = { a: "press A", up: "hold ↑ and press A", right: "hold → and press A", down: "hold ↓ and press A",
    left: "hold ← and press A" };
  let shown = "";
  function onState(s) {
    const key = s.state + "|" + s.hint + "|" + s.pad;
    if (key === shown) return;
    const was = shown.split("|")[0];
    shown = key;
    if (s.state === "playing") {
      if (was !== "playing") show(`🎮 Player 1 ready (controller ${s.pad})`, 2500);
    } else {
      dropPad();
      if (s.state === "waiting") show(`🎮 Player 1: ${HINT[s.hint] || HINT.a} on your controller`);
      else if (s.state === "nopad") show(s.pad ? `🎮 Controller ${s.pad} is not connected` : "🎮 Waiting for a controller");
      else hide();
    }
  }

  // ------------------------------------------------------------ link to this station's duckling
  let retry = 500, lostTimer = 0, playing = false;
  function connect() {
    let ws;
    try { ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/station-input"); }
    catch { return setTimeout(connect, 5000); }
    ws.onopen = () => { retry = 500; ws.send(JSON.stringify({ t: "hello", seat })); };
    ws.onmessage = e => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.t === "pad" && playing && Array.isArray(msg.b) && Array.isArray(msg.a)) setPad(msg.b, msg.a);
      else if (msg.t === "state") {
        clearTimeout(lostTimer);
        playing = msg.state === "playing";
        onState(msg);
      }
    };
    ws.onclose = e => {
      playing = false; dropPad(); shown = "";
      if (e.code === 4001) {                                 // this window's token is from an older start
        try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
        show("🎮 This station window is out of date. Restart it: python stations.py start");
        return;
      }
      if (e.code === 4002) { hide(); retry = 5000; }         // player mode, not signed in yet
      else { clearTimeout(lostTimer); lostTimer = setTimeout(() => show("🎮 Station controller link lost, reconnecting…"), 3000); }
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 5000);
    };
  }
  connect();
})();
