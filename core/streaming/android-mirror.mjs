// Android in the page: the hub runs scrcpy's own server on the device (the scrcpy-server file from the owner's
// scrcpy zip) through adb, reads its H.264 video and Opus audio, and relays them to the host's page over a
// loopback-only WebSocket. The page decodes them (WebCodecs), plays them, and streams them to guests like a browser
// game. Taps and the Back button go the other way, as scrcpy control messages.
//
// scrcpy protocol (tunnel_forward=true): the client opens three connections to the forwarded port, in order video,
// audio, control. The first one starts with a dummy 0 byte, then the 64-byte device name. Audio sends [u32 codec id]
// (0 = audio off, e.g. Android < 11; 1 = error). Every packet: [u64 pts and flags][u32 size][data].
//   scrcpy 2.x / 3.x: video sends [u32 codec id][u32 width][u32 height]; flags: bit 63 config, bit 62 key frame.
//   scrcpy 4.0 and newer: video sends [u32 codec id] only; the size comes in 12-byte "session" packets
//   [u32 flags with bit 31 set][u32 width][u32 height] (no data), again after every rotation / resize;
//   packet flags: bit 63 session, bit 62 config, bit 61 key frame.
import net from "node:net";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { WebSocketServer } from "ws";

const WIN = process.platform === "win32";
const DEVICE_JAR = "/data/local/tmp/retrohub-scrcpy-server.jar";
const MAX_PACKET = 8 << 20;
// Control messages the page may send, by type: exact sizes (scrcpy 2.x / 3.x).
//   0 inject keycode   [type][action][u32 keycode][u32 repeat][u32 metastate]                        14 bytes
//   2 inject touch     [type][action][u64 pointer][i32 x][i32 y][u16 w][u16 h][u16 pressure][u32 action button][u32 buttons]   32
//   4 back/screen on   [type][action]                                                                 2
const CONTROL_SIZES = new Map([[0, 14], [2, 32], [4, 2]]);

const run = (exe, args, timeout = 30000) => new Promise(resolve => {
  execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
    resolve({ ok: !err, out: String(stdout || "") + String(stderr || "") }));
});
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Reads exact byte counts from a socket.
function reader(sock) {
  let buf = Buffer.alloc(0), want = 0, wake = null, ended = false;
  sock.on("data", d => { buf = buf.length ? Buffer.concat([buf, d]) : d; if (wake && buf.length >= want) { const w = wake; wake = null; w(); } });
  const end = () => { ended = true; if (wake) { const w = wake; wake = null; w(); } };
  sock.on("end", end); sock.on("close", end); sock.on("error", end);
  return async n => {
    while (buf.length < n) {
      if (ended) return null;
      want = n; await new Promise(r => { wake = r; });
    }
    const out = buf.subarray(0, n); buf = buf.subarray(n);
    return out;
  };
}

export function createAndroidMirror({ log = console } = {}) {
  let session = null;            // { info, sockets, proc, port, ws, closed, meta }

  async function connectFirst(port, deadline) {
    // The server needs a moment to start listening; until then adb accepts and closes at once, so wait for the
    // dummy byte before counting the connection as real.
    while (Date.now() < deadline) {
      const sock = net.connect(port, "127.0.0.1");
      const read = reader(sock);
      const ok = await new Promise(resolve => { sock.once("connect", () => resolve(true)); sock.once("error", () => resolve(false)); });
      if (ok) {
        const b = await Promise.race([read(1), sleep(3000).then(() => null)]);
        if (b && b[0] === 0) return { sock, read };
      }
      sock.destroy();
      await sleep(250);
    }
    throw new Error("The scrcpy server on the device didn't answer. Check that the scrcpy version in emulators/scrcpy matches its scrcpy-server file.");
  }
  async function connect(port) {
    const sock = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => { sock.once("connect", resolve); sock.once("error", reject); });
    return { sock, read: reader(sock) };
  }

  // info: { adb, serial, server (scrcpy-server path), version, maxSize }
  async function start(info) {
    stop();
    const s = { info, sockets: [], proc: null, port: 0, ws: null, closed: false, meta: null, pending: [], log: [] };
    session = s;
    const adb = (...a) => run(info.adb, ["-s", info.serial, ...a]);
    const scid = (crypto.randomInt(1, 0x7fffffff)).toString(16).padStart(8, "0");
    try {
      const push = await adb("push", info.server, DEVICE_JAR);
      if (!push.ok) throw new Error(`Couldn't copy scrcpy-server to the device: ${push.out.trim().slice(-200)}`);
      s.port = await freePort();
      const fwd = await adb("forward", `tcp:${s.port}`, `localabstract:scrcpy_${scid}`);
      if (!fwd.ok) throw new Error(`adb forward failed: ${fwd.out.trim().slice(-200)}`);
      const args = [`CLASSPATH=${DEVICE_JAR}`, "app_process", "/", "com.genymobile.scrcpy.Server", info.version,
        `scid=${scid}`, "log_level=info", "tunnel_forward=true", "video_codec=h264", "audio_codec=opus",
        `max_size=${info.maxSize || 1280}`, "max_fps=60", "video_bit_rate=8000000", "control=true",
        "clipboard_autosync=false", "power_off_on_close=false"];
      s.proc = spawn(info.adb, ["-s", info.serial, "shell", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      const keep = d => { s.log.push(String(d)); if (s.log.length > 40) s.log.shift(); };
      s.proc.stdout.on("data", keep); s.proc.stderr.on("data", keep);
      s.proc.on("exit", code => { if (!s.closed) { log.warn(`android: scrcpy server ended (${code}): ${s.log.join("").trim().slice(-300)}`); stop(s); } });
      const deadline = Date.now() + 15000;
      const video = await connectFirst(s.port, deadline);
      const audio = await connect(s.port);
      const control = await connect(s.port);
      s.sockets.push(video.sock, audio.sock, control.sock);
      s.control = control.sock;
      control.sock.on("data", () => {});                    // device messages (clipboard): not used
      // Video or control gone = the mirror is over. Audio may close on its own (Android 10 and older have none).
      for (const x of [video.sock, control.sock]) x.on("close", () => { if (!s.closed) stop(s); });
      s.v4 = Number(String(info.version).split(".")[0]) >= 4;
      const name = await video.read(64);
      const vmeta = await video.read(s.v4 ? 4 : 12);
      // 4.0+: the size is in the first session packet.
      const first = s.v4 && vmeta ? await video.read(12) : null;
      if (!name || !vmeta || (s.v4 && !first)) throw new Error("The scrcpy server closed the video stream. " + s.log.join("").trim().slice(-200));
      if (first && !(first.readUInt32BE(0) & 0x80000000)) throw new Error("Unexpected data from the scrcpy server (no session packet). Is emulators/scrcpy a matching scrcpy and scrcpy-server?");
      const amEta = await audio.read(4);
      s.meta = { device: name.toString("utf8").replace(/\0.*$/s, ""), codec: vmeta.readUInt32BE(0),
        width: first ? first.readUInt32BE(4) : vmeta.readUInt32BE(4), height: first ? first.readUInt32BE(8) : vmeta.readUInt32BE(8),
        audio: amEta ? amEta.readUInt32BE(0) : 0 };
      if (s.meta.codec !== 0x68323634) throw new Error("The scrcpy server didn't send H.264 video.");
      log.log(`android: mirroring ${s.meta.device} (${s.meta.width}x${s.meta.height}, audio ${s.meta.audio === 0x6f707573 ? "opus" : "off"})`);
      pump(s, 2, video.read);
      if (s.meta.audio === 0x6f707573) pump(s, 4, audio.read);
      return { device: s.meta.device, width: s.meta.width, height: s.meta.height, audio: s.meta.audio === 0x6f707573 };
    } catch (e) {
      stop(s);
      throw e;
    }
  }

  // Packets -> page: [u8 kind (2 video / 4 audio)][u8 flags: 1 config, 2 key][f64 pts µs][data]
  async function pump(s, kind, read) {
    for (;;) {
      const h = await read(12);
      if (!h || s.closed) return;
      const hi = h.readUInt32BE(0), lo = h.readUInt32BE(4), size = h.readUInt32BE(8);
      if (s.v4 && hi & 0x80000000) {                       // 4.0+ session packet: new size (rotation), no data
        s.meta.width = lo; s.meta.height = size;
        if (s.ws?.readyState === 1) s.ws.send(JSON.stringify({ t: "size", width: lo, height: size }));
        continue;
      }
      if (size > MAX_PACKET) { log.warn("android: oversized packet, stopping"); return stop(s); }
      const data = await read(size);
      if (!data || s.closed) return;
      const flags = s.v4 ? (hi & 0x40000000 ? 1 : 0) | (hi & 0x20000000 ? 2 : 0) : (hi & 0x80000000 ? 1 : 0) | (hi & 0x40000000 ? 2 : 0);
      const pts = flags & 1 ? 0 : (hi & (s.v4 ? 0x1fffffff : 0x3fffffff)) * 4294967296 + lo;
      const head = Buffer.alloc(10);
      head[0] = kind; head[1] = flags; head.writeDoubleBE(pts, 2);
      const msg = Buffer.concat([head, data]);
      // Config packets are kept, so a page that connects (or reconnects) late can still start decoding.
      if (flags & 1) s[kind === 2 ? "vconfig" : "aconfig"] = msg;
      if (s.ws?.readyState === 1) {
        if (kind === 2 && s.ws.bufferedAmount > 4 << 20 && !(flags & 3)) continue;     // page falling behind: drop delta frames
        s.ws.send(msg);
      }
    }
  }

  function stop(which = session) {
    const s = which;
    if (!s || s.closed) return;
    s.closed = true;
    if (session === s) session = null;
    for (const x of s.sockets) try { x.destroy(); } catch {}
    try { s.proc?.kill(); } catch {}
    try { s.ws?.close(1000, "stopped"); } catch {}
    if (s.port) run(s.info.adb, ["-s", s.info.serial, "forward", "--remove", `tcp:${s.port}`], 10000);
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 });
  wss.on("connection", ws => {
    // A socket error (e.g. a message over maxPayload) must not crash the hub: without a listener Node throws it.
    ws.on("error", () => {});
    const s = session;
    if (!s || !s.meta) { ws.close(4004, "Android isn't running"); return; }
    try { s.ws?.close(4001, "another tab took over"); } catch {}
    s.ws = ws;
    ws.send(JSON.stringify({ t: "meta", device: s.meta.device, width: s.meta.width, height: s.meta.height, audio: s.meta.audio === 0x6f707573 }));
    if (s.vconfig) ws.send(s.vconfig);
    if (s.aconfig) ws.send(s.aconfig);
    ws.on("message", (data, isBinary) => {
      if (!isBinary || s.closed || !s.control) return;
      const size = CONTROL_SIZES.get(data[0]);
      if (size !== data.length) return;
      s.control.write(Buffer.from(data));
    });
    ws.on("close", () => { if (s.ws === ws) s.ws = null; });
  });
  function handleUpgrade(req, socket, head) {
    if (!session?.meta) { socket.write("HTTP/1.1 409 Conflict\r\n\r\n"); return socket.destroy(); }
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws));
  }
  return { start, stop: () => stop(), handleUpgrade, active: () => !!session?.meta };
}
