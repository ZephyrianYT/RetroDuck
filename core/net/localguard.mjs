// 🛡️ Guards for the routes that have NO account login: the OBS overlay (this computer only) and the hub-to-hub
// routes (System Link, GBA link cable: other hubs on the same LAN). A loopback / LAN source address alone is not
// enough: with DNS rebinding a website you visit can make your own browser send requests to this hub from
// 127.0.0.1 or your LAN address. Defenses, from the professional guidance this follows:
//   - NCC Group, "Preventing DNS Rebinding Attacks": accept only an allowlist of Host values (host AND port).
//     https://github.com/nccgroup/singularity/wiki/Preventing-DNS-Rebinding-Attacks
//   - Chrome, "Private Network Access": never answer its preflight (Access-Control-Allow-Private-Network) and never
//     send Access-Control-Allow-Origin for private resources. https://developer.chrome.com/blog/private-network-access-preflight
//   - Authentication even for local-only endpoints: the overlay URL carries a per-install secret key.
// None of these routes ever sends CORS headers.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PROXY_HEADERS = ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "forwarded", "x-forwarded-host"];
export const viaProxy = req => PROXY_HEADERS.some(h => req.headers[h]);

export function isLoopbackAddr(req) {
  const a = req.socket.remoteAddress || "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

/** Host header is exactly localhost / 127.0.0.1 / [::1] with this hub's port (port may be left out only for 80). */
export function loopbackHost(req, port) {
  const h = String(req.headers.host || "").toLowerCase();
  for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
    if (h === `${name}:${port}` || (Number(port) === 80 && h === name)) return true;
  }
  return false;
}

// Sec-Fetch-Site (sent by all current browsers): "cross-site" / "same-site" = another website asked for it.
// A top-level load in OBS is "none"; the hub's own preview frame and the overlay's own stream are "same-origin".
export const crossSite = req => /^(cross-site|same-site)$/i.test(String(req.headers["sec-fetch-site"] || ""));

/** The OBS overlay: this computer only, addressed as localhost, not relayed, not requested by another website. */
export function overlayAllowed(req, port) {
  return isLoopbackAddr(req) && loopbackHost(req, port) && !viaProxy(req) && !crossSite(req);
}

// Hub-to-hub routes are called by another hub's server (Node fetch), never by a web page: a request with browser
// markers is refused, and the Host must be an address or a LAN-only name, because DNS rebinding needs a public
// domain name. Browsers always send Sec-Fetch-Site and Sec-Fetch-Dest (and Origin on POST); Node's fetch sends only
// Sec-Fetch-Mode, so that one is not a browser marker (checked 2026-11-19 with Node 24).
const IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
export function fromBrowser(req) {
  const h = req.headers;
  return !!(h.origin || h["sec-fetch-site"] || h["sec-fetch-dest"] || h["sec-fetch-user"] || h.referer);
}
export function lanHostName(req) {
  const h = String(req.headers.host || "").toLowerCase();
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.replace(/:\d+$/, "");
  if (!name) return false;
  if (IP4.test(name) || /^\[[0-9a-f:.]+\]$/.test(name) || name === "localhost") return true;
  if (!name.includes(".")) return /^[a-z0-9-]{1,63}$/.test(name);                 // single-label LAN name (DESKTOP-AB12)
  return /\.(local|lan|home\.arpa|internal)$/.test(name);                          // names no website can own
}
export const hubPeerAllowed = req => !viaProxy(req) && !fromBrowser(req) && lanHostName(req);

// ---------------------------------------------------------------- 📡 second-PC overlay (opt-in, read-only)
// Which network a source address is on: "loop" (this PC), "lan" (RFC 1918 private ranges, IPv6 link-local),
// "vpn" (100.64.0.0/10 = Tailscale and other CGNAT-range VPNs, fd00::/8 IPv6 unique-local) or "" (public / unknown).
export function netOf(addr) {
  let a = String(addr || "").toLowerCase();
  if (a.startsWith("::ffff:") && IP4.test(a.slice(7))) a = a.slice(7);
  if (a === "::1" || /^127\./.test(a)) return "loop";
  if (IP4.test(a)) {
    const [p, q] = a.split(".").map(Number);
    if (p === 10 || (p === 192 && q === 168) || (p === 172 && q >= 16 && q <= 31)) return "lan";
    if (p === 100 && q >= 64 && q <= 127) return "vpn";
    return "";
  }
  if (/^fe[89ab][0-9a-f]:/.test(a)) return "lan";
  if (/^fd[0-9a-f]{2}:/.test(a)) return "vpn";
  return "";
}
/** A read-only second-PC overlay request: the source is on a network the owner allowed (`nets`: {lan, vpn}; this
 *  PC always counts), not relayed by a proxy / tunnel, addressed by an IP or a LAN-only name (no DNS rebinding:
 *  that needs a public domain name) and not asked for by another website. The caller still checks the live key. */
export function liveAllowed(req, nets = {}) {
  const n = netOf(req.socket.remoteAddress);
  return (n === "loop" || (n === "lan" && !!nets.lan) || (n === "vpn" && !!nets.vpn)) && !viaProxy(req) && !crossSite(req) && lanHostName(req);
}

// ---------------------------------------------------------------- overlay key
// 128-bit random, made on first use, kept in the hub's cache folder (never shipped, never logged). "Reset" makes a
// new one, so an old OBS link stops working.
// name: "overlay.key" (read-only overlay) or "dock.key" (the OBS control dock: can also run the timer, rotate seats,
// fire effects), so a leaked overlay URL can never control anything.
export function overlayKeyStore(dir, name = "overlay.key") {
  const file = path.join(dir, name);
  // The file is shared with ducklings (other RetroDuck servers started from this folder): the key is re-read when
  // the file changes, so a reset on any of them revokes the old OBS link on all of them.
  let key = null, seen = -1;
  const stamp = () => { try { return fs.statSync(file).mtimeMs; } catch { return -1; } };
  const read = () => { try { const k = fs.readFileSync(file, "utf8").trim(); if (/^[0-9a-f]{32}$/.test(k)) return k; } catch {} return null; };
  const load = () => {
    const now = stamp();
    if (key && now === seen) return key;
    const k = read();
    if (k) { seen = now; return (key = k); }
    // No key yet: create it, unless another process does so first (then use theirs).
    const fresh = crypto.randomBytes(16).toString("hex");
    fs.mkdirSync(dir, { recursive: true });
    try { fs.writeFileSync(file, fresh, { mode: 0o600, flag: "wx" }); }
    catch (e) { if (e.code !== "EEXIST") throw e; const theirs = read(); if (theirs) { seen = stamp(); return (key = theirs); } return reset(); }
    seen = stamp();
    return (key = fresh);
  };
  const reset = () => {
    key = crypto.randomBytes(16).toString("hex");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, key, { mode: 0o600 });
    seen = stamp();
    return key;
  };
  const check = given => {
    const a = Buffer.from(String(given || "")), b = Buffer.from(load());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  return { get: load, reset, check };
}

/** 🔒 Hub-to-hub replies (another hub on the LAN, which could be anyone's): the JSON body, at most `max` bytes
 *  (a bigger or broken body gives {}), so a rogue "hub" can't make this one buffer megabytes. Pair it with
 *  fetch(..., { redirect: "error" }): a redirect would resend our POST to an address the other hub picked,
 *  this hub's own loopback routes included. */
export async function peerJson(r, max = 65536) {
  if (Number(r.headers.get("content-length") || 0) > max) { r.body?.cancel().catch(() => {}); return {}; }
  const reader = r.body?.getReader();
  if (!reader) return {};
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel().catch(() => {}); return {}; }
    parts.push(value);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")) || {}; } catch { return {}; }
}
