// 📦 Box settings: Wi-Fi, Bluetooth controllers, storage and power for a RetroDuck *appliance* (a Linux TV box or
// handheld that boots straight into Big Screen, e.g. an Allwinner H618 box on Armbian). Off unless RD_BOX=1.
//
// Only the box's own screen may use it (server.mjs: loopback, not relayed by a tunnel/proxy, same origin, custom
// header, signed in). Every command runs through execFile with an argument list (never a shell), with timeouts,
// and every value from the page is checked first. Tools: NetworkManager's nmcli, BlueZ's bluetoothctl, systemctl.
// The hub's user needs: the bluetooth group, and a polkit rule for NetworkManager + reboot/power-off
// (the box installer writes /etc/polkit-1/rules.d/50-retroduck-box.rules).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

const MAC_RE = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
const CTRL = /[\u0000-\u001f\u007f]/;

function run(cmd, args, { timeout = 15000, input } = {}) {
  return new Promise(resolve => {
    const p = execFile(cmd, args, { timeout, maxBuffer: 1 << 20, env: { ...process.env, LC_ALL: "C" } }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || ""), err: String(stderr || "") }));
    if (input != null) { p.stdin.on("error", () => {}); p.stdin.end(input); }
  });
}
// nmcli -t output: fields split on ":" with "\:" and "\\" escaped
function nmFields(line) {
  const f = []; let cur = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) { cur += line[++i]; continue; }
    if (c === ":") { f.push(cur); cur = ""; continue; }
    cur += c;
  }
  f.push(cur); return f;
}
const has = cmd => (process.env.PATH || "/usr/bin:/bin").split(":").some(d => { try { fs.accessSync(`${d}/${cmd}`, fs.constants.X_OK); return true; } catch { return false; } });

export function createBox({ romsDir, port, stateDir }) {
  const enabled = process.env.RD_BOX === "1" && process.platform === "linux";
  const tools = enabled ? { nmcli: has("nmcli"), bt: has("bluetoothctl"), systemctl: has("systemctl") } : {};
  let scanUntil = 0;
  // First-run wizard state (/box-setup.html): { done: true, at } in <state>/box-setup.json. Delete it to run setup again.
  const setupFile = stateDir ? `${stateDir}/box-setup.json` : null;
  const setupDone = () => { try { return JSON.parse(fs.readFileSync(setupFile, "utf8")).done === true; } catch { return false; } };
  function setSetup(b) {
    if (!setupFile) return { status: 500, body: { error: "No place to save the setup." } };
    try {
      if (b?.done === false) fs.rmSync(setupFile, { force: true });
      else fs.writeFileSync(setupFile, JSON.stringify({ done: true, at: new Date().toISOString() }));
      return { status: 200, body: { ok: true, done: b?.done !== false } };
    } catch (e) { return { status: 500, body: { error: "Couldn't save: " + e.code } }; }
  }

  function lanAddrs() {
    return Object.entries(os.networkInterfaces()).flatMap(([n, l]) => (l || [])
      .filter(i => i.family === "IPv4" && !i.internal).map(i => ({ iface: n, ip: i.address })));
  }

  async function status() {
    if (!enabled) return { enabled: false };
    const r = { enabled: true, setupDone: setupDone(), tools, host: os.hostname(), addrs: lanAddrs(), port, share: process.env.RD_BOX_SHARE || "RetroDuck" };
    if (tools.nmcli) {
      const d = await run("nmcli", ["-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device"]);
      r.net = d.out.split("\n").filter(Boolean).map(nmFields).filter(f => ["ethernet", "wifi"].includes(f[1]))
        .map(([dev, type, state, conn]) => ({ dev, type, state, conn: conn || "" }));
      const w = await run("nmcli", ["-t", "-f", "WIFI", "radio"]);
      r.wifiOn = w.out.trim() === "enabled";
    }
    if (tools.bt) { const s = await run("bluetoothctl", ["show"], { timeout: 5000 }); r.btOn = /Powered: yes/.test(s.out); r.btScanning = Date.now() < scanUntil; }
    try { const s = fs.statfsSync(romsDir); r.storage = { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch {}
    return r;
  }

  async function wifiScan() {
    if (!tools.nmcli) return { status: 409, body: { error: "NetworkManager (nmcli) isn't on this box." } };
    const r = await run("nmcli", ["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "yes"], { timeout: 25000 });
    if (!r.ok) return { status: 502, body: { error: (r.err || "Wi-Fi scan failed").trim().slice(0, 200) } };
    const seen = new Map();
    for (const f of r.out.split("\n").filter(Boolean).map(nmFields)) {
      const [inUse, ssid, signal, sec] = f;
      if (!ssid) continue;                                   // hidden networks
      const n = { ssid, signal: +signal || 0, secure: !!sec && sec !== "--", security: sec === "--" ? "" : sec, connected: inUse === "*" };
      const o = seen.get(ssid);
      if (!o || n.connected || (!o.connected && n.signal > o.signal)) seen.set(ssid, n);
    }
    const saved = await run("nmcli", ["-t", "-f", "NAME,TYPE", "connection", "show"]);
    const known = new Set(saved.out.split("\n").map(nmFields).filter(f => f[1] === "802-11-wireless").map(f => f[0]));
    return { status: 200, body: { networks: [...seen.values()].map(n => ({ ...n, saved: known.has(n.ssid) })).sort((a, b) => b.connected - a.connected || b.signal - a.signal).slice(0, 40) } };
  }

  async function wifiConnect(b) {
    if (!tools.nmcli) return { status: 409, body: { error: "NetworkManager (nmcli) isn't on this box." } };
    const ssid = typeof b?.ssid === "string" ? b.ssid : "", pw = typeof b?.password === "string" ? b.password : "";
    if (!ssid || Buffer.byteLength(ssid) > 32 || CTRL.test(ssid)) return { status: 400, body: { error: "That network name isn't valid." } };
    if (pw && (pw.length < 8 || pw.length > 63 || CTRL.test(pw))) return { status: 400, body: { error: "Wi-Fi passwords are 8 to 63 characters." } };
    // The password goes in on stdin (--ask), so it never shows up in the process list.
    const args = pw ? ["--ask", "device", "wifi", "connect", ssid] : ["device", "wifi", "connect", ssid];
    const r = await run("nmcli", args, { timeout: 45000, input: pw ? pw + "\n" : undefined });
    if (r.ok) return { status: 200, body: { ok: true } };
    const msg = (r.err || r.out).replace(/Password:\s*/g, "").trim();
    return { status: 502, body: { error: /Secrets were required|802-1x|psk/i.test(msg) ? "Wrong password, or the network needs a password." : msg.slice(0, 200) || "Couldn't connect." } };
  }

  async function wifiForget(b) {
    const ssid = typeof b?.ssid === "string" ? b.ssid : "";
    if (!ssid || Buffer.byteLength(ssid) > 32 || CTRL.test(ssid)) return { status: 400, body: { error: "That network name isn't valid." } };
    const r = await run("nmcli", ["connection", "delete", "id", ssid]);
    return r.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { error: (r.err || "Couldn't forget it.").trim().slice(0, 200) } };
  }

  async function wifiRadio(b) {
    const r = await run("nmcli", ["radio", "wifi", b?.on ? "on" : "off"]);
    return r.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { error: (r.err || "Couldn't switch Wi-Fi.").trim().slice(0, 200) } };
  }

  async function btDevices() {
    if (!tools.bt) return { status: 409, body: { error: "Bluetooth (bluetoothctl) isn't on this box." } };
    const l = await run("bluetoothctl", ["devices"], { timeout: 8000 });
    const list = l.out.split("\n").map(s => /^Device ([0-9A-F:]{17}) (.*)$/.exec(s.trim())).filter(Boolean).slice(0, 60);
    const out = [];
    for (const [, mac, name] of list) {
      const i = (await run("bluetoothctl", ["info", mac], { timeout: 5000 })).out;
      const icon = /Icon: (\S+)/.exec(i)?.[1] || "";
      const input = /^input-/.test(icon) || /Human Interface Device/.test(i);
      const rssi = +(/RSSI: (?:0x[0-9a-f]+ )?\((-?\d+)\)/.exec(i)?.[1] || /RSSI: (-?\d+)/.exec(i)?.[1] || 0);
      out.push({ mac, name: name.slice(0, 60), icon, input, paired: /Paired: yes/.test(i), connected: /Connected: yes/.test(i), trusted: /Trusted: yes/.test(i), rssi });
    }
    // Named devices first; nameless ones (shown as their address) are noise unless they are input devices.
    const named = d => d.name.replace(/-/g, ":") !== d.mac;
    out.sort((a, b) => b.connected - a.connected || b.paired - a.paired || b.input - a.input || named(b) - named(a) || (b.rssi || -999) - (a.rssi || -999));
    return { status: 200, body: { devices: out.filter(d => d.paired || d.input || named(d)), scanning: Date.now() < scanUntil } };
  }

  function btScan(b) {
    if (!tools.bt) return { status: 409, body: { error: "Bluetooth (bluetoothctl) isn't on this box." } };
    const secs = Math.max(10, Math.min(120, Math.round(+b?.seconds || 60)));
    if (Date.now() < scanUntil) return { status: 200, body: { ok: true, until: scanUntil } };
    scanUntil = Date.now() + secs * 1000;
    const p = spawn("bluetoothctl", ["--timeout", String(secs), "scan", "on"], { stdio: "ignore" });
    p.on("error", () => { scanUntil = 0; }); p.on("exit", () => { scanUntil = 0; });
    return { status: 200, body: { ok: true, until: scanUntil } };
  }

  async function btAct(what, b) {
    if (!tools.bt) return { status: 409, body: { error: "Bluetooth (bluetoothctl) isn't on this box." } };
    const mac = String(b?.mac || "").toUpperCase();
    if (!MAC_RE.test(mac)) return { status: 400, body: { error: "That isn't a Bluetooth address." } };
    if (what === "remove") { const r = await run("bluetoothctl", ["remove", mac]); return r.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { error: "Couldn't forget it." } }; }
    if (what === "disconnect") { const r = await run("bluetoothctl", ["disconnect", mac]); return r.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { error: "Couldn't disconnect it." } }; }
    // pair: pair (if needed) + trust (so it reconnects by itself) + connect
    const info = (await run("bluetoothctl", ["info", mac], { timeout: 5000 })).out;
    if (!/Paired: yes/.test(info)) {
      const p = await run("bluetoothctl", ["pair", mac], { timeout: 40000 });
      if (!/Pairing successful|AlreadyExists/.test(p.out + p.err)) return { status: 502, body: { error: "Pairing didn't work. Put the controller in pairing mode and try again." } };
    }
    await run("bluetoothctl", ["trust", mac]);
    const c = await run("bluetoothctl", ["connect", mac], { timeout: 20000 });
    return { status: 200, body: { ok: true, connected: /Connection successful|already connected/i.test(c.out + c.err) } };
  }

  function power(b) {
    const a = b?.action === "reboot" ? "reboot" : b?.action === "poweroff" ? "poweroff" : "";
    if (!a || !tools.systemctl) return { status: 400, body: { error: "Unknown power action." } };
    setTimeout(() => run("systemctl", [a], { timeout: 10000 }), 800);       // let the reply reach the page first
    return { status: 200, body: { ok: true } };
  }

  return { enabled, setSetup, status, wifiScan, wifiConnect, wifiForget, wifiRadio, btDevices, btScan, btAct, power };
}
