// 🖥 Station controllers (Duckling Mode, phase 2b).
//
// A station is a duckling with its own browser window (stations.py). Chrome on Windows gives controllers only to the
// focused window, so the station windows never read the PC's controllers themselves: stations.py runs one pad router
// (it reads XInput, which works in the background) and sends each station only ITS controller, as player 1.
//
//   router  --POST /api/station/pad-->  this duckling  --WebSocket /station-input-->  the station's own window
//
// Who may do what:
//   - POST /api/station/pad: the router only. This computer (loopback, not relayed by a proxy), addressed as
//     localhost with this port, no browser markers (a web page can't send it: Origin / Sec-Fetch-* would be set,
//     and the X-Station-Secret header would need a CORS preflight this hub never answers), and the station secret
//     that stations.py made for this start (RH_STATION_SECRET, never stored outside run/, never logged).
//   - /station-input: the station's window only. This computer, same origin, and the seat token stations.py put
//     after the # of the window's address (RH_SEAT_TOKEN; the part after # is never sent to a server by the browser).
//     Player mode also needs a signed-in account: the pad belongs to that account until it signs out.
// The station never trusts a page for which pad is whose: the router decides, the page only shows the result.
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import * as Guard from "../net/localguard.mjs";

const HEX = /^[0-9a-f]{32,128}$/;
const HOLD_MS = 10000;            // a page that reloads or moves to the lobby keeps its player 1 this long
const HELLO_MS = 5000;            // a station socket must show its seat token this fast
const ROUTER_MS = 1000;           // no word from the router this long: let go of the pad
const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const num = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0);

/** Reads and REMOVES the station settings from process.env (emulators and helpers started later must not inherit
 *  the secrets). Returns a disabled station when this is not a station duckling. */
export function createStation({ duckling, port, log = console.log }) {
  const secret = String(process.env.RH_STATION_SECRET || "").toLowerCase();
  const seat = String(process.env.RH_SEAT_TOKEN || "").toLowerCase();
  const mode = process.env.RH_STATION_MODE === "seat" ? "seat" : "player";
  for (const k of ["RH_STATION_SECRET", "RH_SEAT_TOKEN", "RH_STATION_MODE"]) delete process.env[k];
  const enabled = !!duckling && HEX.test(secret) && HEX.test(seat);
  if (!enabled) return { enabled: false, handlePost: null, handleUpgrade: null };

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const socks = new Set();        // sockets that showed the seat token
  let holder = null;              // player mode: account id that owns player 1
  let lastSeen = 0;               // last time a valid socket was open
  let slot = null;                // router's pad for this station (0-3), or null
  let hint = "a";                 // the claim gesture the router asks for
  let padOn = false;              // the bound pad is connected
  let lastFrame = "";
  let lastState = "";
  let lastPost = 0;               // last time the router posted
  let sentWith = "";              // the state message the last pad frame went out after (resend after a change)

  const holderHash = () => (holder ? crypto.createHash("sha256").update(holder).digest("hex").slice(0, 16) : null);
  const present = () => socks.size > 0 || Date.now() - lastSeen < HOLD_MS;
  function state() {
    if (!present()) return "off";
    if (mode === "player" && !holder) return "off";
    if (slot === null) return mode === "seat" ? "nopad" : "waiting";
    return padOn ? "playing" : "nopad";
  }
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(msg); };
  function pushState(force = false) {
    const msg = JSON.stringify({ t: "state", mode, state: state(), hint, pad: slot === null ? null : slot + 1 });
    if (!force && msg === lastState) return;
    lastState = msg;
    for (const ws of socks) send(ws, msg);
  }

  wss.on("connection", (ws, session) => {
    let ok = false;
    const timer = setTimeout(() => { if (!ok) ws.close(4001, "seat token"); }, HELLO_MS);
    ws.on("message", raw => {
      if (ok) return;                                       // the page has nothing else to say
      let m; try { m = JSON.parse(String(raw)); } catch { return ws.close(4001, "seat token"); }
      if (m?.t !== "hello" || !sameSecret(String(m.seat || "").toLowerCase(), seat)) return ws.close(4001, "seat token");
      if (mode === "player" && !session) return ws.close(4002, "sign in");
      ok = true; clearTimeout(timer);
      if (mode === "player" && holder !== session.id) {
        if (holder) log(`station ${duckling}: a different account signed in; player 1 is free again.`);
        holder = session.id; slot = null; padOn = false;     // the router sees the new holder and releases the pad
      }
      socks.add(ws); lastSeen = Date.now();
      send(ws, JSON.stringify({ t: "state", mode, state: state(), hint, pad: slot === null ? null : slot + 1 }));
      if (lastFrame && state() === "playing") send(ws, lastFrame);
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (socks.delete(ws)) lastSeen = Date.now();
    });
    ws.on("error", () => {});
  });

  // A holder whose window stayed away past HOLD_MS is gone (signed out, window closed): player 1 is free.
  // The router posts at least every 250 ms: silence for ROUTER_MS means it stopped, and the last frame must not stay
  // pressed (a button held when the router died would otherwise be held forever).
  setInterval(() => {
    if (mode === "player" && holder && !present()) { holder = null; slot = null; padOn = false; lastFrame = ""; }
    if (slot !== null && Date.now() - lastPost > ROUTER_MS) { slot = null; padOn = false; lastFrame = ""; }
    pushState();
  }, 250).unref();

  function handleUpgrade(req, socket, head, session) {
    if (!Guard.isLoopbackAddr(req) || Guard.viaProxy(req) || !Guard.loopbackHost(req, port) || !sameOriginWs(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, session));
  }

  async function handlePost(req, res, readBody, json) {
    const allowed = Guard.isLoopbackAddr(req) && !Guard.viaProxy(req) && !Guard.fromBrowser(req)
      && Guard.loopbackHost(req, port) && sameSecret(String(req.headers["x-station-secret"] || "").toLowerCase(), secret);
    if (!allowed) return json(res, 403, { error: "Forbidden" });
    let body; try { body = JSON.parse(await readBody(req, 2048)); } catch { return json(res, 400, { error: "Bad request" }); }
    lastPost = Date.now();
    const s =Number.isInteger(body.slot) && body.slot >= 0 && body.slot <= 3 ? body.slot : null;
    if (["a", "up", "right", "down", "left"].includes(body.hint)) hint = body.hint;
    // Player mode: the router may only give player 1 to someone who is there to take it, and only to the account it
    // claimed it for ("for" = the holder hash it saw), so a pad never carries over to the next account.
    const who0 = holderHash();
    slot = mode === "player" && (state() === "off" || !who0 || body.for !== who0) ? null : s;
    const pad = body.pad;
    padOn = slot !== null && !!pad && Array.isArray(pad.b) && Array.isArray(pad.a);
    if (padOn) {
      const b = Array.from({ length: 17 }, (_, i) => Math.round(num(pad.b[i], 0, 1) * 1000) / 1000);
      const a = Array.from({ length: 4 }, (_, i) => Math.round(num(pad.a[i], -1, 1) * 10000) / 10000);
      const frame = JSON.stringify({ t: "pad", b, a });
      pushState();                       // "playing" first: the page ignores pad frames until it has been told
      if (frame !== lastFrame || lastState !== sentWith) {
        lastFrame = frame; sentWith = lastState;
        if (state() === "playing") for (const ws of socks) send(ws, frame);
      }
    } else { lastFrame = ""; pushState(); }
    // The holder goes out as a hash: the router only needs to notice when it changes.
    return json(res, 200, { state: state(), mode, holder: holderHash() });
  }

  log(`station ${duckling}: ${mode} mode, controller from stations.py.`);
  return { enabled: true, mode, handlePost, handleUpgrade };
}

function sameOriginWs(req) {
  const o = String(req.headers.origin || "");
  try { const u = new URL(o); return u.protocol === "http:" && u.host === req.headers.host; } catch { return false; }
}
