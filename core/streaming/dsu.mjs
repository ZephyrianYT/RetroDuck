// 🎮 DSU ("cemuhook") motion + touch server for native emulators, host side.
// Cemu, Dolphin, Ryujinx and Azahar can read controller motion (gyro + accelerometer) and touch from a DSU server.
// The virtual Xbox pads the input bridge makes can't carry motion, so guests' motion / touch (input frame v2, see
// public/netplay.js) comes here instead: one DSU slot per seat (P1..P4 = slot 0..3).
//
// Security: binds 127.0.0.1 ONLY (never 0.0.0.0), so nothing outside this computer can read or poll it. Replies go
// only to loopback senders that asked; subscriptions expire after 5 s like every DSU server; at most 16 clients.
// It starts lazily (first motion / touch value from a guest) and stops with the input bridge.
// If the port is taken (DS4Windows, BetterJoy and similar tools use 26760 too), it says so once and stays off.
//
// Protocol (cemuhook UDP, version 1001): 16-byte header "DSUS"/"DSUC", u16 version, u16 length after the header,
// u32 CRC-32 of the whole packet with the CRC field zeroed, u32 sender id; then u32 message type.
import dgram from "node:dgram";
import zlib from "node:zlib";

export const DSU_PORT = 26760;
const VERSION = 1001;
const T_VERSION = 0x100000, T_PORTS = 0x100001, T_DATA = 0x100002;
const SLOTS = 4, MAX_CLIENTS = 16, SUB_MS = 5000;

// Node 22 has zlib.crc32; a small table fallback keeps older Node working.
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export const crc32 = buf => {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
  let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0;
};

// Finishes a server packet: header + payload (payload starts with the u32 message type).
export function packet(serverId, payload) {
  const out = Buffer.alloc(16 + payload.length);
  out.write("DSUS", 0, "latin1");
  out.writeUInt16LE(VERSION, 4);
  out.writeUInt16LE(payload.length, 6);
  out.writeUInt32LE(serverId >>> 0, 12);
  payload.copy(out, 16);
  out.writeUInt32LE(crc32(out), 8);
  return out;
}

// Checks a client packet; returns { type, body } or null.
export function parseClient(msg) {
  if (!Buffer.isBuffer(msg) || msg.length < 20 || msg.length > 512) return null;
  if (msg.toString("latin1", 0, 4) !== "DSUC" || msg.readUInt16LE(4) !== VERSION) return null;
  const len = msg.readUInt16LE(6);
  if (16 + len > msg.length || len < 4) return null;
  const want = msg.readUInt32LE(8), copy = Buffer.from(msg.subarray(0, 16 + len));
  copy.writeUInt32LE(0, 8);
  if (crc32(copy) !== want) return null;
  return { type: msg.readUInt32LE(16), body: msg.subarray(20, 16 + len) };
}

// 11-byte "shared response": slot, state (2 = connected), model (2 = full gyro), connection (1 = USB), MAC, battery.
function shared(slot, connected) {
  const b = Buffer.alloc(11);
  b[0] = slot; b[1] = connected ? 2 : 0; b[2] = connected ? 2 : 0; b[3] = connected ? 1 : 0;
  if (connected) Buffer.from([0x02, 0x52, 0x44, 0x00, 0x00, slot + 1]).copy(b, 4);   // locally administered "RD" MAC per slot
  b[10] = connected ? 0x05 : 0;                                                          // battery: full
  return b;
}

const u8 = x => Math.max(0, Math.min(255, Math.round(x)));
const stick = (pos, neg) => u8(128 + ((pos || 0) - (neg || 0)) / 32767 * 127);

// RetroPad state (ids 0..23 + Controllers 2.0 ids 24..34, see public/input.js) -> the 84-byte pad data payload.
export function padData(slot, st, packetNo, nowUs) {
  const v = st.v, x = st.x;
  const p = Buffer.alloc(84);
  let o = 0;
  p.writeUInt32LE(T_DATA, o); o += 4;
  shared(slot, true).copy(p, o); o += 11;
  p[o++] = 1;                                                  // connected
  p.writeUInt32LE(packetNo >>> 0, o); o += 4;
  // Buttons 1 (MSB->LSB): Left, Down, Right, Up, Options, R3, L3, Share
  p[o++] = (v[6] ? 0x80 : 0) | (v[5] ? 0x40 : 0) | (v[7] ? 0x20 : 0) | (v[4] ? 0x10 : 0) | (v[3] ? 0x08 : 0) | (v[15] ? 0x04 : 0) | (v[14] ? 0x02 : 0) | (v[2] ? 0x01 : 0);
  // Buttons 2: Y (west), B (south), A (east), X (north), R1, L1, R2, L2 (RetroPad 1 Y, 0 B, 8 A, 9 X)
  p[o++] = (v[1] ? 0x80 : 0) | (v[0] ? 0x40 : 0) | (v[8] ? 0x20 : 0) | (v[9] ? 0x10 : 0) | (v[11] ? 0x08 : 0) | (v[10] ? 0x04 : 0) | (v[13] ? 0x02 : 0) | (v[12] ? 0x01 : 0);
  p[o++] = 0;                                                  // home / PS
  p[o++] = x[10] ? 1 : 0;                                      // touchpad click = a touch is down
  p[o++] = stick(v[16], v[17]); p[o++] = stick(v[19], v[18]);  // LX, LY (up = 255)
  p[o++] = stick(v[20], v[21]); p[o++] = stick(v[23], v[22]);  // RX, RY
  for (const id of [6, 5, 7, 4, 1, 0, 8, 9]) p[o++] = v[id] ? 255 : 0;   // analog D-pad L D R U, face Y B A X
  p[o++] = v[11] ? 255 : 0; p[o++] = v[10] ? 255 : 0;
  const trig = (a, d) => (a > 1 ? u8(a / 32767 * 255) : d ? 255 : 0);
  p[o++] = trig(x[1], v[13]); p[o++] = trig(x[0], v[12]);      // R2, L2
  // Touch 1: active, id, x, y on a DS4-sized pad (1920 x 942); touch 2 unused.
  p[o++] = x[10] ? 1 : 0; p[o++] = st.touchId & 0xFF;
  p.writeUInt16LE(Math.round((x[8] || 0) / 32767 * 1919), o); o += 2;
  p.writeUInt16LE(Math.round((x[9] || 0) / 32767 * 941), o); o += 2;
  o += 6;
  p.writeBigUInt64LE(BigInt(Math.max(0, Math.floor(nowUs))), o); o += 8;
  // Accelerometer in g (frame value / 4096), gyro in deg/s (frame value / 16): pitch, yaw, roll.
  for (let i = 5; i <= 7; i++) { p.writeFloatLE((x[i] || 0) / 4096, o); o += 4; }
  for (let i = 2; i <= 4; i++) { p.writeFloatLE((x[i] || 0) / 16, o); o += 4; }
  return p;
}

export function createDsu({ port = DSU_PORT, log = () => {} } = {}) {
  let sock = null, failed = false;
  const serverId = (Math.random() * 0xFFFFFFFF) >>> 0;
  const seats = new Map();        // slot -> { v: number[24], x: number[11], packet, touchId, wasDown }
  const clients = new Map();      // "port" -> { port, until, slots: Set|null (null = all) }

  const seat = slot => { let s = seats.get(slot); if (!s) seats.set(slot, s = { v: new Array(24).fill(0), x: new Array(11).fill(0), packet: 0, touchId: 0, wasDown: false }); return s; };
  const nowUs = () => Number(process.hrtime.bigint() / 1000n);

  function send(buf, rport) { try { sock?.send(buf, rport, "127.0.0.1"); } catch {} }
  function push(slot) {
    if (!sock) return;
    const st = seats.get(slot); if (!st) return;
    const t = Date.now();
    for (const [k, c] of clients) {
      if (c.until < t) { clients.delete(k); continue; }
      if (c.slots && !c.slots.has(slot)) continue;
      send(packet(serverId, padData(slot, st, st.packet++, nowUs())), c.port);
    }
  }

  function onMessage(msg, rinfo) {
    // Bound to 127.0.0.1, but check anyway: only this computer may talk to it.
    if (rinfo.address !== "127.0.0.1" && rinfo.address !== "::ffff:127.0.0.1") return;
    const m = parseClient(msg); if (!m) return;
    if (m.type === T_VERSION) {
      const b = Buffer.alloc(6); b.writeUInt32LE(T_VERSION, 0); b.writeUInt16LE(VERSION, 4);
      send(packet(serverId, b), rinfo.port);
    } else if (m.type === T_PORTS) {
      if (m.body.length < 4) return;
      const n = Math.min(SLOTS, Math.max(0, m.body.readInt32LE(0)));
      for (let i = 0; i < n && 4 + i < m.body.length; i++) {
        const slot = m.body[4 + i]; if (slot >= SLOTS) continue;
        const b = Buffer.alloc(16); b.writeUInt32LE(T_PORTS, 0); shared(slot, seats.has(slot)).copy(b, 4);
        send(packet(serverId, b), rinfo.port);
      }
    } else if (m.type === T_DATA) {
      if (m.body.length < 2) return;
      const flags = m.body[0], slot = m.body[1];
      const key = String(rinfo.port);
      if (!clients.has(key) && clients.size >= MAX_CLIENTS) return;
      const c = clients.get(key) || { port: rinfo.port, until: 0, slots: new Set() };
      c.until = Date.now() + SUB_MS;
      if (flags === 0 || (flags & 2 && !(flags & 1))) c.slots = null;          // all slots (MAC-based asks get all: our MACs are per slot anyway)
      else if (flags & 1 && slot < SLOTS && c.slots) c.slots.add(slot);
      clients.set(key, c);
      for (const s of seats.keys()) if (!c.slots || c.slots.has(s)) push(s);
    }
  }

  function start() {
    if (sock || failed) return;
    sock = dgram.createSocket({ type: "udp4", reuseAddr: false });
    sock.on("error", e => {
      if (!failed) log(e.code === "EADDRINUSE" ? `🎮 Motion (DSU) server: port ${port} is already used (DS4Windows / BetterJoy?), so RetroDuck's is off.` : `🎮 Motion (DSU) server stopped: ${e.message}`);
      failed = true; try { sock.close(); } catch {} sock = null;
    });
    sock.on("message", onMessage);
    sock.bind(port, "127.0.0.1", () => log(`🎮 Motion (DSU) server on 127.0.0.1:${port}: point Cemu / Dolphin / Ryujinx / Azahar's motion source here.`));
  }

  return {
    // v1 frame values (24 RetroPad ids): buttons + sticks, only while the server runs.
    buttons(slot, values) { if (!sock || slot >= SLOTS) return; const st = seat(slot); for (let i = 0; i < 24; i++) st.v[i] = values[i] | 0; push(slot); },
    // ext frame values (11): motion + touch. The first non-zero one starts the server.
    ext(slot, x) {
      if (slot >= SLOTS) return;
      if (!sock && !failed && x.some(Boolean)) start();
      if (!sock) return;
      const st = seat(slot);
      for (let i = 0; i < 11; i++) st.x[i] = x[i] | 0;
      const down = !!st.x[10];
      if (down && !st.wasDown) st.touchId = (st.touchId + 1) & 0xFF;   // every new touch gets a new id
      st.wasDown = down;
      push(slot);
    },
    unplug(slot) { seats.delete(slot); },
    running: () => !!sock,
    stop() { try { sock?.close(); } catch {} sock = null; failed = false; seats.clear(); clients.clear(); },
  };
}
