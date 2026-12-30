// 🏠 Wi-Fi name: open this hub as http://<name>.local on your own network, with no IP address and no :8080 to remember.
// Two small parts, both LAN-only and both off until the owner picks a name:
//   1. A tiny mDNS responder (RFC 6762, "Multicast DNS"): when a phone or PC on this network asks "who is
//      <name>.local?", it answers with this computer's LAN address. It answers for that ONE name only, only with an
//      IPv4 address on the asker's own subnet, and nothing else (no services, no computer name, no other records).
//      mDNS packets are link-local (224.0.0.251, TTL 255): routers never forward them, so the internet never sees it.
//   2. A "front door" on port 80 (only when the hub itself isn't on 80): a request for http://<name>.local is
//      redirected to http://<name>.local:<hub port>/. It serves nothing else: any other Host gets a plain 404, and the
//      redirect is built from the saved name, never from the request (no open redirect, nothing for DNS rebinding).
// The hub itself already listens on the LAN, so this adds no new access: it only makes the address easy to type.
// Before answering, the name is checked: if another device on the network already answers for it, it isn't used.
import dgram from "node:dgram";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const MDNS_ADDR = "224.0.0.251", MDNS_PORT = 5353, TYPE_A = 1, TYPE_ANY = 255, CLASS_IN = 1;
export const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

/** "Zephyr Duck.local" -> "zephyr-duck"; "" when nothing usable is left. */
export function cleanName(s) {
  const n = String(s ?? "").trim().toLowerCase().replace(/\.local\.?$/, "").replace(/[\s_.]+/g, "-")
    .replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 32).replace(/-$/, "");
  return NAME_RE.test(n) ? n : "";
}

/** This computer's LAN IPv4 addresses with their netmasks. */
function lanAddrs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if ((a.family === "IPv4" || a.family === 4) && !a.internal && !a.address.startsWith("169.254.")) out.push({ address: a.address, netmask: a.netmask });
  }
  return out;
}
const ip4 = s => s.split(".").reduce((n, x) => (n << 8) + Number(x), 0) >>> 0;
const sameNet = (a, b, mask) => ((ip4(a) & ip4(mask)) >>> 0) === ((ip4(b) & ip4(mask)) >>> 0);

// ---------------------------------------------------------------- DNS packet bits (only what an A answer needs)
function readName(buf, off, depth = 0) {
  const labels = [];
  let jumped = false, end = off;
  for (let guard = 0; guard < 128; guard++) {
    if (off >= buf.length) return null;
    const len = buf[off];
    if (len === 0) { if (!jumped) end = off + 1; return { name: labels.join(".").toLowerCase(), end }; }
    if ((len & 0xc0) === 0xc0) {                      // compression pointer
      if (off + 1 >= buf.length || depth > 8) return null;
      const ptr = ((len & 0x3f) << 8) | buf[off + 1];
      if (!jumped) end = off + 2;
      jumped = true; depth++; off = ptr; continue;
    }
    if (len > 63 || off + 1 + len > buf.length) return null;
    labels.push(buf.toString("latin1", off + 1, off + 1 + len));
    off += 1 + len;
  }
  return null;
}
function encName(name) {
  const parts = name.split(".").map(l => Buffer.from(l, "latin1"));
  return Buffer.concat([...parts.flatMap(p => [Buffer.from([p.length]), p]), Buffer.from([0])]);
}
/** -> { id, response, questions: [{ name, type, qu }], answers: [{ name, type }] } or null for junk. */
export function parsePacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.length > 9000) return null;
  const id = buf.readUInt16BE(0), flags = buf.readUInt16BE(2);
  const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6);
  if (qd > 32 || an > 64) return null;
  let off = 12;
  const questions = [], answers = [];
  for (let i = 0; i < qd; i++) {
    const n = readName(buf, off); if (!n || n.end + 4 > buf.length) return null;
    questions.push({ name: n.name, type: buf.readUInt16BE(n.end), qu: !!(buf.readUInt16BE(n.end + 2) & 0x8000) });
    off = n.end + 4;
  }
  for (let i = 0; i < an; i++) {
    const n = readName(buf, off); if (!n || n.end + 10 > buf.length) return null;
    const type = buf.readUInt16BE(n.end), rdlen = buf.readUInt16BE(n.end + 8);
    const rd = n.end + 10;
    if (rd + rdlen > buf.length) return null;
    answers.push({ name: n.name, type, addr: type === TYPE_A && rdlen === 4 ? [...buf.subarray(rd, rd + 4)].join(".") : "" });
    off = rd + rdlen;
  }
  return { id, response: !!(flags & 0x8000), questions, answers };
}
/** An mDNS answer: "<fqdn> A <address>". legacy = reply to a one-shot query (echo its id + question, short TTL). */
export function buildAnswer(fqdn, address, { id = 0, legacy = false } = {}) {
  const name = encName(fqdn);
  const head = Buffer.alloc(12);
  head.writeUInt16BE(legacy ? id : 0, 0); head.writeUInt16BE(0x8400, 2);      // response, authoritative
  head.writeUInt16BE(legacy ? 1 : 0, 4); head.writeUInt16BE(1, 6);
  const q = legacy ? Buffer.concat([name, Buffer.from([0, TYPE_A, 0, CLASS_IN])]) : Buffer.alloc(0);
  const rr = Buffer.alloc(10);
  rr.writeUInt16BE(TYPE_A, 0); rr.writeUInt16BE(legacy ? CLASS_IN : 0x8000 | CLASS_IN, 2);   // cache-flush on multicast
  rr.writeUInt32BE(legacy ? 10 : 120, 4); rr.writeUInt16BE(4, 8);
  return Buffer.concat([head, q, name, rr, Buffer.from(address.split(".").map(Number))]);
}
function buildQuery(fqdn) {
  const head = Buffer.alloc(12); head.writeUInt16BE(1, 4);
  return Buffer.concat([head, encName(fqdn), Buffer.from([0, TYPE_A, 0, CLASS_IN])]);
}

// ---------------------------------------------------------------- the service
export function createLocalName({ stateDir, port, host, envName = "", enabled = true, log = console }) {
  const file = path.join(stateDir, "local-name.json");
  const fixed = cleanName(envName);
  let name = fixed;
  if (!fixed) { try { name = cleanName(JSON.parse(fs.readFileSync(file, "utf8")).name); } catch {} }
  let sock = null, door = null, doorState = "off", state = "off", error = "", conflictFrom = "", probing = null, rejoin = null;
  const sent = new Map();                               // "iface|asker" -> time: at most one answer a second each
  const fqdn = () => name + ".local";
  const mine = () => lanAddrs();

  function answerFor(asker) {
    const addrs = mine();
    return (addrs.find(a => sameNet(a.address, asker, a.netmask)) || null)?.address || "";
  }
  function onPacket(buf, rinfo) {
    const p = parsePacket(buf);
    if (!p || !name) return;
    const want = fqdn();
    if (p.response) {                                   // someone else answering for our name = it's taken
      const ours = new Set(mine().map(a => a.address));
      if (p.answers.some(a => a.name === want && a.type === TYPE_A && a.addr && !ours.has(a.addr) && !ours.has(rinfo.address))) {
        conflictFrom = rinfo.address;
        if (state === "probing" || state === "on") { stopResponder(); state = "taken"; error = `Another device on your network already uses ${want}. Pick another name.`; log.warn?.(`local name: ${error}`); }
      }
      return;
    }
    if (state !== "on") return;
    const q = p.questions.find(x => x.name === want && (x.type === TYPE_A || x.type === TYPE_ANY));
    if (!q) return;
    const addr = answerFor(rinfo.address);
    if (!addr) return;                                  // asker isn't on one of our subnets: say nothing
    const key = addr + "|" + rinfo.address + "|" + rinfo.port, now = Date.now();
    if (now - (sent.get(key) || 0) < 1000) return;
    sent.set(key, now); if (sent.size > 500) sent.clear();
    const legacy = rinfo.port !== MDNS_PORT;            // one-shot resolver: answer it directly (RFC 6762 6.7)
    const pkt = buildAnswer(want, addr, { id: p.id, legacy });
    try {
      if (legacy || q.qu) sock.send(pkt, rinfo.port, rinfo.address);
      else { sock.setMulticastInterface(addr); sock.send(pkt, MDNS_PORT, MDNS_ADDR); }
    } catch {}
  }
  function joinAll() {
    for (const a of mine()) { try { sock.addMembership(MDNS_ADDR, a.address); } catch {} }
  }
  function startResponder() {
    stopResponder();
    if (!name) return;
    state = "probing"; error = ""; conflictFrom = "";
    sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", e => { error = `Couldn't use the network name service (${e.code || e.message}).`; state = "error"; stopResponder(); });
    sock.on("message", onPacket);
    sock.bind(MDNS_PORT, () => {
      try { sock.setMulticastTTL(255); sock.setMulticastLoopback(true); } catch {}
      joinAll();
      rejoin = setInterval(joinAll, 60e3); rejoin.unref?.();
      // Probe: ask for the name 3 times; if nobody else answers within ~1 s it's ours (RFC 6762 8.1, simplified).
      let n = 0;
      const ask = () => { for (const a of mine()) { try { sock.setMulticastInterface(a.address); sock.send(buildQuery(fqdn()), MDNS_PORT, MDNS_ADDR); } catch {} } };
      ask();
      probing = setInterval(() => {
        if (state !== "probing") return clearInterval(probing);
        if (++n < 3) return ask();
        clearInterval(probing); probing = null;
        state = "on"; log.log?.(`Wi-Fi name: http://${fqdn()}${doorState === "on" ? "" : ":" + port}  (same network only)`);
      }, 350);
    });
  }
  function stopResponder() {
    clearInterval(probing); probing = null; clearInterval(rejoin); rejoin = null;
    if (sock) { try { sock.close(); } catch {} sock = null; }
    if (state !== "taken" && state !== "error") state = "off";
  }
  function startDoor() {
    if (door || Number(port) === 80) { doorState = Number(port) === 80 ? "same-port" : doorState; return; }
    door = http.createServer((req, res) => {
      const h = String(req.headers.host || "").toLowerCase().replace(/:80$/, "");
      const u = String(req.url || "/");
      if (!name || h !== fqdn() || !u.startsWith("/") || u.startsWith("//")) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
      res.writeHead(302, { Location: `http://${fqdn()}:${port}${u.slice(0, 2000)}`, "Cache-Control": "no-store", "Content-Type": "text/plain" });
      res.end("RetroDuck is on port " + port);
    });
    door.requestTimeout = 10e3; door.headersTimeout = 5e3;
    door.on("error", e => {
      doorState = e.code === "EADDRINUSE" ? "busy" : e.code === "EACCES" ? "blocked" : "error";
      try { door.close(); } catch {} door = null;
      log.log?.(`Wi-Fi name: port 80 is ${doorState === "busy" ? "used by another program" : "not available"}, so the address is http://${fqdn()}:${port}`);
    });
    door.listen(80, host, () => { doorState = "on"; });
  }
  function stopDoor() { if (door) { try { door.close(); } catch {} door = null; } if (doorState === "on") doorState = "off"; }

  function apply() {
    if (!enabled || !name) { stopResponder(); stopDoor(); state = enabled ? "off" : "unavailable"; return; }
    startDoor(); startResponder();
  }
  function url() {
    if (!name || state !== "on") return "";
    return `http://${fqdn()}${doorState === "on" || doorState === "same-port" ? "" : ":" + port}`;
  }
  function status() {
    return { name, fixed: !!fixed, state, error, url: url(), door: doorState, port, enabled };
  }
  function set(next) {
    if (fixed) return { ...status(), error: "This name is set with LOCAL_NAME in .env." };
    const n = String(next ?? "").trim() === "" ? "" : cleanName(next);
    if (String(next ?? "").trim() && !n) return { ...status(), error: "Use letters, numbers and dashes (up to 32), like zephyrduck." };
    name = n;
    try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ name })); } catch {}
    state = "off"; error = "";
    apply();
    return status();
  }
  apply();
  return { status, set, url, stop() { stopResponder(); stopDoor(); } };
}
