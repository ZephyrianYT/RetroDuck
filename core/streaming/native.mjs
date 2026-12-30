// Native apps: desktop emulators (PCSX2, Dolphin, RPCS3, Xenia, Cemu, Ryujinx, ...) and PC games (.exe).
//
// They are too heavy for the browser, so the hub runs them as ordinary desktop programs on the host's own
// computer and reuses the existing netplay pipeline for everything else:
//   1. apps.py (the app runner) starts the chosen emulator + game, or a registered PC game, inside a container
//      (a Windows Job Object): everything it spawns stays inside, and stopping ends all of it. The runner only
//      passes arguments; nothing in the emulator's folder is changed. Which emulators and consoles exist comes
//      from core/runner/catalog.json plus the owner's emulators/apps.json (`python apps.py` edits that).
//   2. The host's browser captures the app's window (getDisplayMedia) and hands that track to HostNet, so guests
//      get the same WebRTC stream, quality presets, codec choice, TURN, stats and voice as always.
//   3. Guest inputs arrive at the host's browser over the data channel; it forwards them to this server on a
//      loopback-only WebSocket, and core/streaming/input_bridge.py turns them into local input: virtual gamepads
//      (vgamepad/ViGEmBus on Windows, uinput on Linux) or, with nothing installed, one set of keyboard keys per
//      guest seat (Windows SendInput, typed only into windows inside the app's container).
// Game files never leave the host's disk, and nothing here is reachable from another computer.
import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { WebSocketServer } from "ws";
import { createAndroidMirror } from "./android-mirror.mjs";
import { createDsu } from "./dsu.mjs";

const WIN = process.platform === "win32";
const FRAME_BYTES = 2 + 24 * 2;            // [u8 slot][u8 version=1][24 x u16 LE], same values as the netplay wire
const MAX_PADS = 4;

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
// A folder that holds an emulator folder or an apps.json.
const hasEmulators = dir => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).some(d => (d.isDirectory() && !d.name.startsWith(".")) || d.name.toLowerCase() === "apps.json"); }
  catch { return false; }
};
// EMULATORS_DIR, else ./emulators. Same rule as apps.py emu_dir(): a configured folder that is missing or empty
// (a .env copied from an older RetroDuck folder, an unplugged drive) falls back to ./emulators when that has emulators.
const warned = new Set();
export const emuDirOf = (root, emulatorsDir) => {
  const own = path.resolve(root, "emulators");
  if (!emulatorsDir) return own;
  const p = path.resolve(emulatorsDir);
  if (p.toLowerCase() !== own.toLowerCase() && !hasEmulators(p) && hasEmulators(own)) {
    if (!warned.has(p)) { warned.add(p); console.warn(`EMULATORS_DIR ${p} is missing or empty; using ${own} instead. Fix it in Settings (or .env).`); }
    return own;
  }
  return p;
};

// Consoles for library detection and lobbies: built-in catalog + consoles the owner added in apps.json.
// Read once at startup (a newly added console needs a restart; new games and emulators don't).
export function nativeSystems(root, emulatorsDir) {
  const cat = readJson(path.join(root, "core", "runner", "catalog.json"), { systems: {} });
  const user = readJson(path.join(emuDirOf(root, emulatorsDir), "apps.json"), {});
  const out = {};
  for (const [id, s] of Object.entries({ ...cat.systems, ...(user.systems || {}) })) {
    if (!/^[a-z0-9]{1,20}$/i.test(id) || !s || typeof s !== "object") continue;
    const list = v => (Array.isArray(v) ? v : []).map(x => String(x).toLowerCase().replace(/^\./, "")).filter(x => /^[a-z0-9]{1,10}$/.test(x));
    out[id] = { label: String(s.label || id).slice(0, 40), ext: list(s.ext), dirs: (Array.isArray(s.dirs) ? s.dirs : []).map(String).slice(0, 10),
      // 🏆 A console the owner added for a RetroAchievements emulator (apps.py add-ra-emulator): the browser console
      // whose games it plays, so achievements look the game up on the right RetroAchievements console.
      ...(typeof s.raOf === "string" && /^[a-z0-9]{1,20}$/i.test(s.raOf) ? { raOf: s.raOf } : {}),
      // 🕹 Only games in this console's own folders count (DOS .exe/.bat, MSX .rom...: too common to guess from).
      ...(s.folderOnly === true ? { folderOnly: true } : {}) };
  }
  return out;
}

export function createNative({ root, emulatorsDir, log = console }) {
  // 🎮 Guests' motion + touch for Cemu / Dolphin / Ryujinx / Azahar (loopback-only DSU server, starts on first use).
  const dsu = createDsu({ log: m => log.log(m) });
  const EMU_DIR = emuDirOf(root, emulatorsDir);
  const APPS = path.join(root, "apps.py");
  const BRIDGE = path.join(root, "core", "streaming", "input_bridge.py");
  const JOB = `Local\\RetroHub-App-${process.pid}`;      // the app container's name (Windows)
  const mirror = createAndroidMirror({ log });            // Android shown in the page (scrcpy server over adb)

  // PC games registered with apps.py: listed in the library as "app/<id>" under the "pc" console.
  let gamesCache = { at: 0, list: [] };
  function pcGames() {
    if (Date.now() - gamesCache.at < 3000) return gamesCache.list;
    const games = readJson(path.join(EMU_DIR, "apps.json"), {}).games || {};
    const list = Object.entries(games).filter(([id, g]) => /^[a-z0-9-]{1,48}$/.test(id) && g && typeof g === "object")
      .map(([id, g]) => ({ path: `app/${id}`, app: id, name: String(g.name || id).replace(/[\x00-\x1f<>]/g, "").slice(0, 80),
        ext: "exe", system: "pc", size: 0, cover: null, native: true }));
    gamesCache = { at: Date.now(), list };
    return list;
  }

  // ---- Python (runs apps.py and the input bridge)
  const pythons = () => [process.env.NATIVE_PYTHON, process.env.RH_PYTHON, ...(WIN ? ["python", "py"] : ["python3", "python"])].filter(Boolean);
  const pyArgs = (py, script, extra) => [...(py === "py" ? ["-3"] : []), "-I", script, ...extra];
  const env = () => ({ ...process.env, EMULATORS_DIR: EMU_DIR });
  function pyJson(py, script, extra) {
    return new Promise(resolve => {
      execFile(py, pyArgs(py, script, extra), { timeout: 15000, windowsHide: true, env: env(), maxBuffer: 1 << 20 }, (err, stdout) => {
        let r = null; try { r = JSON.parse(String(stdout).trim().split("\n").pop()); } catch {}
        resolve(r && typeof r === "object" ? { ...r, python: py } : null);
      });
    });
  }
  let python = null;
  async function findPython() {
    if (python) return python;
    for (const py of pythons()) if ((await pyJson(py, APPS, ["status"]))?.ok) return (python = py);
    return null;
  }

  // ---- installed emulators / consoles / PC games (apps.py status, cached briefly)
  // 🔎 apps.py discover / use-install (owner only, from the hub's Check for Emus): {ok, ...} or {ok:false, error}.
  async function appsRun(args, ms = 30000) {
    const py = await findPython();
    if (!py) return { ok: false, error: "Python 3 wasn't found, and the app runner needs it. Install it from python.org." };
    return new Promise(resolve => {
      execFile(py, pyArgs(py, APPS, args), { timeout: ms, windowsHide: true, env: env(), maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        let r = null; try { r = JSON.parse(String(stdout).trim().split("\n").pop()); } catch {}
        if (r && typeof r === "object") { appsCache.at = 0; return resolve(r); }
        resolve({ ok: false, error: String(stderr || err?.message || "apps.py failed").trim().split("\n").pop().slice(0, 300) });
      });
    });
  }
  let appsCache = { at: 0, value: null, pending: null };
  async function appsStatus() {
    if (appsCache.value && Date.now() - appsCache.at < 4000) return appsCache.value;
    if (appsCache.pending) return appsCache.pending;
    appsCache.pending = (async () => {
      const py = await findPython();
      const value = py ? await pyJson(py, APPS, ["status"]) : null;
      appsCache = { at: Date.now(), value, pending: null };
      return value;
    })();
    return appsCache.pending;
  }

  // ---- the running app (one at a time: it is the host's own computer)
  let running = null;      // { proc, label, system, name, started }
  let lastExit = null;     // { name, emulator, code, at, quick }: the last program that closed by itself (not stopped by the hub)
  function stopGame(why = "stopped") {
    const r = running; running = null;
    if (!r) return false;
    mirror.stop();
    log.log(`native: ${r.label} ${why}`);
    try { r.proc.stdin.write("stop\n"); } catch {}          // the runner closes the windows politely first
    // If it hangs, ending the runner closes its container, and Windows ends everything inside.
    setTimeout(() => { try { r.proc.kill(); } catch {} }, 8000).unref();
    return true;
  }
  // link: { host, port, players, role } for a link-cable session (the emulator's catalog "link" block).
  // opts.headless: keep the program's windows off-screen (apps.py run --headless); the host's page shows it.
  async function launch(entry, absFile, link = null, opts = {}) {
    const st = await appsStatus();
    if (!st?.ok) throw new Error("Python 3 wasn't found, and the app runner needs it. Install it from python.org.");
    let app, label, game;
    if (entry.system === "pc") {
      const g = st.games.find(x => x.id === entry.app);
      if (!g) throw new Error("That PC game isn't registered any more. Run `python apps.py` to add it.");
      if (!g.installed) throw new Error(`${g.name}: its .exe isn't there any more. Run \`python apps.py\` to fix the path.`);
      app = g.id; label = g.name;
    } else {
      const sys = st.systems[entry.system];
      if (!sys) throw new Error("That game isn't for a native emulator.");
      if (!sys.installed && entry.system === "android") throw new Error("adb wasn't found. Unzip scrcpy (it includes adb) into emulators/scrcpy/, or set ANDROID_ADB in .env. See emulators/README.md.");
      if (!sys.installed) throw new Error(`${sys.emulatorLabel || "Its emulator"} isn't installed. Put a portable build in emulators/${sys.emulator || ""}/ or add one with \`python apps.py\`.`);
      app = sys.emulator; label = sys.emulatorLabel; game = absFile;
    }
    stopGame("replaced by a new game");
    lastExit = null;
    const linkArgs = link ? Object.entries(link).flatMap(([k, v]) => ["--link", `${k}=${v}`]) : [];
    const headless = !!opts.headless && WIN;
    const gbaArgs = opts.gba ? ["--gba-bios", String(opts.gba.bios), "--gba-players", String(opts.gba.players || 4)] : [];
    // Seats in use = the host + the guest seats whose virtual pads are plugged in (the page connects the bridge
    // before launching), so the adapter sets up controller ports/profiles for exactly those players. opts.players:
    // the page's own count of who is really playing (PS3 / PS4 / Switch get pads only for seated guests, so the
    // pad slots can have gaps); never more than the pads that are plugged in.
    const players = String(opts.players ? Math.max(1, Math.min(seats(), Math.trunc(Number(opts.players)) || 1)) : seats());
    // 🤝 opts.fair: the fair play lock (cheats/patches off, stock timing; core/runner/adapters/fairplay.py).
    const args = pyArgs(python, APPS, ["run", "--app", app, ...(game ? ["--game", game] : []), "--job", JOB, ...linkArgs, ...(headless ? ["--headless"] : []), ...gbaArgs, "--players", players, ...(opts.fair ? ["--fair"] : [])]);
    const proc = spawn(python, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: env() });
    const r = { proc, label, system: entry.system, name: entry.name, started: Date.now(), headless, hidden: headless, gba: opts.gba ? opts.gba.players || 4 : 0 };
    running = r;
    proc.stdin.on("error", () => {});
    proc.stderr.on("data", d => log.warn("app runner: " + String(d).trim()));
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      readline.createInterface({ input: proc.stdout }).on("line", line => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.t === "window") { r.hidden = !!m.hidden; return; }
        if (m.t === "provision") {
          if (m.error) log.warn(`native: ${m.error}`);
          else if (m.written?.length) log.log(`native: set up ${m.written.join(", ")} for ${label}`);
          r.provision = { written: m.written || [], kept: m.kept || [], error: m.error || "", fair: Array.isArray(m.fair) ? m.fair.map(String).slice(0, 6) : null };
          return;
        }
        // Still getting ready (Android: emulator booting, APK installing): wait longer, and show the step to the host.
        if (m.t === "progress") { r.progress = String(m.message || "").slice(0, 160); if (!settled) arm(); return; }
        if (m.t === "started" && m.mirror && !settled) {
          // Android in the page: the game runs; now connect scrcpy's server on the device and relay it to the page.
          log.log(`native: started ${label} for "${entry.name}" on ${m.device}; connecting the in-page view`);
          r.progress = "Connecting the Android screen…"; arm();
          mirror.start(m.mirror).then(view => {
            if (running !== r) return done(reject, new Error("The game was stopped."));
            r.progress = ""; r.mirror = view;
            done(resolve, { emulator: label, pid: m.pid, mirror: view });
          }, e => { if (running === r) stopGame("closed: the in-page view failed"); done(reject, e); });
        }
        else if (m.t === "started") { r.progress = ""; log.log(`native: started ${label} for "${entry.name}" (pid ${m.pid}${m.container ? ", contained" : ""})`); done(resolve, { emulator: label, pid: m.pid, ...(r.provision?.fair ? { fair: r.provision.fair } : {}) }); }
        else if (m.t === "error") { if (running === r) running = null; done(reject, new Error(m.error)); }
        else if (m.t === "exited" || m.t === "stopped") {
          log.log(`native: ${label} ${m.t === "exited" ? `exited (${m.code})` : "closed"}`);
          // Closed by itself (window closed, game quit, crash): let the host's page know so it isn't left waiting.
          if (m.t === "exited") lastExit = { name: entry.name, emulator: label, code: m.code, at: Date.now(), quick: Date.now() - r.started < 10000 };
          if (running === r) { running = null; mirror.stop(); }
        }
      });
      proc.on("error", e => { if (running === r) running = null; done(reject, new Error(`Couldn't start the app runner: ${e.message}`)); });
      proc.on("exit", () => { if (running === r) running = null; done(reject, new Error("The app runner stopped before the program started.")); });
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        if (Date.now() - r.started > 30 * 60000) return done(reject, new Error("The program took too long to start."));
        timer = setTimeout(() => done(reject, new Error("The program took too long to start.")), 20000);
        timer.unref();
      };
      arm();
    });
  }

  // ---- input bridge (Python helper that owns the virtual gamepads / keyboard keys)
  // auto: virtual gamepads when vgamepad/ViGEmBus (or evdev) is there, else keyboard keys (Windows, no installs).
  const MODE = ["gamepad", "keyboard"].includes(process.env.NATIVE_INPUT) ? process.env.NATIVE_INPUT : "auto";
  const bridgeArgs = extra => ["--mode", MODE, "--emu-dir", EMU_DIR, ...(WIN ? ["--job", JOB] : []), ...extra];
  let pyCheck = { at: 0, result: null, pending: null };
  async function bridgeStatus() {
    if (pyCheck.result && Date.now() - pyCheck.at < 60e3) return pyCheck.result;
    if (pyCheck.pending) return pyCheck.pending;
    pyCheck.pending = (async () => {
      // Several Pythons are common on Windows ("python" can be a Store 3.13 while vgamepad went into the py
      // launcher's 3.15). Prefer one that can make virtual Xbox 360 pads over the first that runs; keyboard keys
      // only when none can.
      const py = await findPython();
      let r = py ? await pyJson(py, BRIDGE, bridgeArgs(["--check"])) : null;
      if (MODE !== "keyboard" && r?.mode !== "gamepad") {
        for (const other of pythons()) {
          if (other === py) continue;
          const o = await pyJson(other, BRIDGE, bridgeArgs(["--check"]));
          if (o?.ok && o.mode === "gamepad") { r = o; break; }
        }
      }
      const result = r || { ok: false, error: "Python 3 wasn't found. Install it from python.org (the launcher needs it anyway)." };
      pyCheck = { at: Date.now(), result, pending: null };
      return result;
    })();
    return pyCheck.pending;
  }

  let bridge = null;       // { proc, ws }
  function startBridge(slots, py, web = "") {
    const proc = spawn(py, pyArgs(py, BRIDGE, bridgeArgs([`--slots=${[...slots].join(",")}`, ...(web ? ["--web", web] : [])])), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    proc.stderr.on("data", d => log.warn("input bridge: " + String(d).trim()));
    proc.ready = new Promise(resolve => {
      readline.createInterface({ input: proc.stdout }).on("line", line => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.t === "pads") resolve(true);
      });
      proc.on("exit", () => resolve(false));
      setTimeout(() => resolve(false), 8000).unref();
    });
    proc.stdin.on("error", () => {});
    proc.on("exit", code => { if (bridge?.proc === proc) { log.warn(`native: input bridge exited (${code})`); try { bridge.ws.close(1011, "bridge exited"); } catch {} bridge = null; } });
    return proc;
  }
  function stopBridge() {
    dsu.stop();
    const b = bridge; bridge = null;
    if (!b) return;
    try { b.proc.stdin.end(); } catch {}
    setTimeout(() => { try { b.proc.kill(); } catch {} }, 1000).unref();
  }

  // Loopback-only socket from the host's own browser: binary frames of guest controller state.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  // slots = the seats that MAY get a virtual pad (the lobby's remote seats); plugged = the ones occupied right now.
  // 🪑 Pads exist only for occupied seats: the page sends control frames (byte 1 = 2, value 0 = 1 plug / 0 unplug)
  // when a guest sits down or leaves, so 0 seated guests = 0 virtual controllers.
  wss.on("connection", async (ws, slots, web = "", plugged = []) => {
    // A socket error (e.g. a message over maxPayload) must not crash the hub: without a listener Node throws it.
    ws.on("error", () => {});
    const st = await bridgeStatus();
    if (!st.ok) { ws.close(4000, String(st.error || "input bridge unavailable").slice(0, 120)); return; }
    if (ws.readyState !== 1) return;
    stopBridge();                                  // a newer tab of the same host takes over
    bridge = { ws, slots, plugged: new Set(plugged), proc: startBridge(plugged, st.python, web) };
    const me = bridge;
    const allowed = new Set(slots);
    ws.on("close", () => { if (bridge === me) stopBridge(); });
    // "ready" only once the virtual pads are plugged in, so the host page can launch the emulator after that.
    const padsUp = await me.proc.ready;
    if (bridge !== me || ws.readyState !== 1) return;
    ws.send(JSON.stringify({ t: "ready", backend: web ? "keyboard keys (web page)" : st.backend, mode: web ? "keyboard" : st.mode, slots: [...me.plugged].sort(), pads: padsUp }));
    ws.on("message", (data, isBinary) => {
      if (!isBinary || bridge !== me || data.length !== FRAME_BYTES || !allowed.has(data[0])) return;
      if (data[1] === 2) {                         // plug / unplug one seat
        const on = (data[2] | (data[3] << 8)) === 1;
        if (on === me.plugged.has(data[0])) return;
        on ? me.plugged.add(data[0]) : me.plugged.delete(data[0]);
        if (!on) dsu.unplug(data[0]);
      } else if (data[1] === 3) {                  // 🎮 motion + touch (11 x i16) -> DSU only, never the pad bridge
        if (!me.plugged.has(data[0]) || web) return;
        const x = []; for (let i = 0; i < 11; i++) x.push(data.readInt16LE(2 + i * 2));
        dsu.ext(data[0], x);
        return;
      } else if (data[1] !== 1 || !me.plugged.has(data[0])) return;
      else if (dsu.running()) { const v = []; for (let i = 0; i < 24; i++) v.push(data.readUInt16LE(2 + i * 2)); dsu.buttons(data[0], v); }
      try { me.proc.stdin.write(data); } catch {}
    });
  });
  function handleUpgrade(req, socket, head) {
    const q = new URL(req.url, "http://x").searchParams;
    const list = k => [...new Set(String(q.get(k) || "").split(",").filter(Boolean).map(Number))]
      .filter(n => Number.isInteger(n) && n >= 0 && n < MAX_PADS).sort();
    const slots = list("slots");
    if (!slots.length) { socket.write("HTTP/1.1 400 Bad Request\r\n\r\n"); return socket.destroy(); }
    // Older pages don't send plug=: then every allowed seat is plugged, as before.
    const plugged = q.has("plug") ? list("plug").filter(n => slots.includes(n)) : slots;
    // 🌐 web=<key>: a web page lobby (Flash, J2ME, ScummVM, PC, applet pages): keys for every seat, only into a browser
    // window whose title holds this lobby's key (8-16 capitals/digits; anything else = not a web lobby).
    const web = /^[A-Z0-9]{8,16}$/.test(q.get("web") || "") ? q.get("web") : "";
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, slots, web, plugged));
  }

  async function status() {
    const st = await appsStatus();
    return {
      emulators: st?.emulators || {},
      systems: st?.systems || {},
      games: st?.games || [],
      runner: st?.ok ? { ok: true } : { ok: false, error: "Python 3 wasn't found, and the app runner needs it." },
      bridge: await bridgeStatus(),
      running: running ? { name: running.name, system: running.system, emulator: running.label, since: running.started,
        headless: !!running.headless, hidden: !!running.hidden, progress: running.progress || "", mirror: running.mirror || null } : null,
      lastExit,
      folder: EMU_DIR,
    };
  }
  function shutdown() { stopBridge(); mirror.stop(); if (running) { try { running.proc.kill(); } catch {} running = null; } for (const ws of wss.clients) ws.terminate(); }

  const isRunning = () => !!running;
  // Headless games: put the emulator's window back on screen (to click its menus) or off it again.
  function setWindow(show) {
    if (!running?.headless) return false;
    try { running.proc.stdin.write(show ? "show\n" : "hide\n"); } catch { return false; }
    running.hidden = !show;
    return true;
  }
  // Pretendo Network readiness for Cemu (apps.py pretendo-status), cached briefly; switching needs Cemu closed.
  let pretendo = { at: 0, value: null };
  async function pretendoStatus(fresh = false) {
    if (!fresh && pretendo.value && Date.now() - pretendo.at < 15e3) return pretendo.value;
    const py = await findPython();
    const value = py ? await pyJson(py, APPS, ["pretendo-status"]) : null;
    pretendo = { at: Date.now(), value };
    return value;
  }
  // service: pretendo (default) | custom | offline; proxy: own Pretendo server URL, "" clears, undefined leaves it.
  async function pretendoEnable({ service = "pretendo", proxy } = {}) {
    if (running?.system === "wiiu") throw new Error("Close Cemu first: it rewrites its settings when it exits.");
    const py = await findPython();
    if (!py) throw new Error("Python 3 wasn't found.");
    const args = ["pretendo-enable", "--service", service];
    if (typeof proxy === "string") args.push("--proxy", proxy);
    const r = await pyJson(py, APPS, args);
    if (!r?.ok) throw new Error(r?.error || "Couldn't change Cemu's settings.");
    pretendo.at = 0;
    return r;
  }
  // 🗡️ Opens Dolphin (its own window, not tied to the hub) set up for GBA netplay: apps.py dolphin-netplay.
  async function dolphinNetplay({ bios, players = 4, nickname = "", hostCode = "", buffer = 0 }) {
    const py = await findPython();
    if (!py) throw new Error("Python 3 wasn't found.");
    const r = await pyJson(py, APPS, ["dolphin-netplay", "--gba-bios", String(bios), "--players", String(players), "--nickname", String(nickname),
      "--host-code", String(hostCode), "--buffer", String(buffer || 0)]);
    if (!r?.ok) throw new Error(r?.error || "Couldn't start Dolphin.");
    return r;
  }
  // ---- Emulator adapters (core/runner/adapters): pre-flight wizard data, setup, first start.
  // Seats really in use = up to the highest seat with a plugged-in pad (never the lobby's empty seats).
  const seats = () => (bridge?.plugged?.size ? Math.min(MAX_PADS, Math.max(...bridge.plugged) + 1) : 1);
  const adapterArgs = ({ system, app, game, players, headless }) => [
    ...(app ? ["--app", String(app)] : ["--system", String(system)]), ...(game ? ["--game", String(game)] : []),
    "--players", String(Math.max(1, Math.min(MAX_PADS, Number(players) || seats()))), ...(headless ? ["--headless"] : [])];
  async function adapterCall(cmd, opts) {
    if (!opts.app && !/^[a-z0-9]{1,20}$/i.test(String(opts.system || ""))) throw new Error("Pick a console.");
    const py = await findPython();
    if (!py) throw new Error("Python 3 wasn't found, and the app runner needs it. Install it from python.org.");
    const r = await pyJson(py, APPS, [cmd, ...adapterArgs(opts)]);
    if (!r?.ok) throw new Error(r?.error || "The emulator check didn't answer.");
    return r;
  }
  // 🎮 The 4-player line of the pre-flight check: can guests get virtual Xbox 360 pads (ViGEmBus + vgamepad in a
  // Python the hub can use), and does the host's own Xbox pad hold XInput slot 0 (player 1)? attention = show the
  // check even when the emulator itself is already set up.
  function padCheck(st, players) {
    const id = "pads", label = "4-player controllers";
    const fixPads = "Install the ViGEmBus driver (github.com/nefarius/ViGEmBus/releases, the official release) and run "
      + "\"py -m pip install vgamepad\" once, then restart RetroDuck.";
    if (!st?.ok) return { id, label, status: "missing", detail: String(st?.error || "The controller helper didn't answer."), fix: fixPads, blocking: false };
    if (st.mode !== "gamepad") return { id, label, status: "warn", detail: "Guests will press keyboard keys (no virtual Xbox pads), which most emulators need mapping for by hand.", fix: fixPads, blocking: false };
    const xi = Array.isArray(st.xinput) ? st.xinput : null;
    if (xi && !xi.includes(0)) return { id, label, status: "warn",
      detail: "Guests get virtual Xbox 360 pads, but no Xbox (XInput) controller of yours was found, so the first guest would become player 1.",
      fix: "Plug in your Xbox controller before the lobby starts. A PlayStation or Switch pad works too through Steam Input or DS4Windows (they make it an Xbox pad).", blocking: false };
    return { id, label, status: "ok", detail: `Guests get virtual Xbox 360 pads (${(players || 4) <= 2 ? "player 2" : `players 2-${Math.min(4, players || 4)}`})${xi ? ", and your Xbox pad is player 1" : ""}.`, fix: "", blocking: false };
  }
  async function preflight(opts) {
    const r = await adapterCall("preflight", opts);
    if (r && Array.isArray(r.checks)) {
      const pc = padCheck(await bridgeStatus(), opts.players);
      r.checks.push(pc);
      r.attention = (opts.players || 1) > 1 && pc.status !== "ok";
    }
    return r;
  }
  async function provision(opts) {
    if (running) throw new Error("Close the running game first: emulators rewrite their settings when they exit.");
    return adapterCall("provision", opts);
  }
  // 🏆 RetroAchievements in the emulator (apps.py achievements): its state, or switch it on/off (on = true/false).
  async function achievements(opts, on) {
    if (on != null && running) throw new Error("Close the running game first: emulators rewrite their settings when they exit.");
    if (!opts.app && !/^[a-z0-9]{1,20}$/i.test(String(opts.system || ""))) throw new Error("Pick a console.");
    const py = await findPython();
    if (!py) throw new Error("Python 3 wasn't found.");
    const r = await pyJson(py, APPS, ["achievements", ...(opts.app ? ["--app", String(opts.app)] : ["--system", String(opts.system)]),
      ...(on == null ? [] : [on ? "--on" : "--off"])]);
    if (!r?.ok) throw new Error(r?.error || "The emulator check didn't answer.");
    return r;
  }
  async function firstBoot(opts) {
    if (running) throw new Error("Close the running game first.");
    return adapterCall("first-boot", opts);
  }
  // Copies the owner's own otp.bin / seeprom.bin / accounts from a folder ("" = Cemu's exe folder) to where Cemu reads.
  async function pretendoImport(folder = "") {
    if (running?.system === "wiiu") throw new Error("Close Cemu first.");
    const py = await findPython();
    if (!py) throw new Error("Python 3 wasn't found.");
    const r = await pyJson(py, APPS, ["pretendo-import", String(folder || "")]);
    if (!r?.ok) throw new Error(r?.error || "Couldn't copy the files.");
    pretendo.at = 0;
    return r;
  }
  return { appsRun, findPython, status, launch, stopGame, setWindow, handleUpgrade, preflight, provision, firstBoot, achievements, mirrorUpgrade: (req, socket, head) => mirror.handleUpgrade(req, socket, head), shutdown, pcGames, isRunning, pretendoStatus, pretendoEnable, pretendoImport, dolphinNetplay,
    pretendoCached: () => pretendo.value };
}
