// 🌍 "Internet link" from the hub page (owner on this PC only): starts / stops a Cloudflare quick tunnel
// (`cloudflared tunnel --url http://127.0.0.1:<port>`) while the hub runs, and reports its https address so invite
// links work for friends anywhere. Same tunnel as `launch.py --tunnel` (no account, a random *.trycloudflare.com
// name each time). Visitors coming through it are remote to the hub (cloudflared adds forwarding headers), so they
// never get the owner's local-only tools (localguard / localOwner). Nothing is downloaded or installed here: when
// cloudflared isn't found, the page says how to get it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WIN = process.platform === "win32";
const QUICK_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/** cloudflared on PATH, in the usual install folders, or in <hub>/runtime or <hub>/emulators/cloudflared. */
export function findCloudflared(root) {
  const exe = WIN ? "cloudflared.exe" : "cloudflared";
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (WIN) dirs.push(...[process.env["ProgramFiles(x86)"], process.env.ProgramFiles].filter(Boolean).map(b => path.join(b, "cloudflared")));
  else dirs.push("/usr/local/bin", "/opt/homebrew/bin", "/usr/bin");
  dirs.push(path.join(root, "runtime"), path.join(root, "emulators", "cloudflared"));
  if (process.env.EMULATORS_DIR) dirs.push(path.join(process.env.EMULATORS_DIR, "cloudflared"));
  for (const d of dirs) {
    const p = path.join(d, exe);
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

export function createQuickTunnel({ root, port, log = console, onUrl = () => {} }) {
  let proc = null, url = "", state = "off", error = "", timer = null;
  const set = (s, u = url, e = "") => { state = s; url = u; error = e; onUrl(state === "on" ? url : ""); };

  function start() {
    if (proc) return status();
    const exe = findCloudflared(root);
    if (!exe) { set("missing", "", "cloudflared isn't installed."); return status(); }
    // never pass the owner's TUNNEL_TOKEN to a quick tunnel (that would run their named tunnel instead)
    const env = { ...process.env }; delete env.TUNNEL_TOKEN;
    try {
      proc = spawn(exe, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`],
        { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, env });
    } catch (e) { proc = null; set("error", "", `cloudflared didn't start: ${e.message}`); return status(); }
    set("starting", "");
    let found = "", up = false;
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", chunk => {          // keep reading so cloudflared never blocks on a full pipe
      if (!found) { const m = QUICK_URL_RE.exec(chunk); if (m) found = m[0]; }
      if (/Registered tunnel connection/.test(chunk)) up = true;
      if (found && up && state === "starting") { clearTimeout(timer); set("on", found); log.log(`Internet link on: ${found}`); }
    });
    const me = proc;
    proc.on("exit", code => {
      if (proc !== me) return;
      proc = null; clearTimeout(timer);
      if (state !== "off") set(state === "starting" ? "error" : "off", "", state === "starting" ? `cloudflared stopped (code ${code}). Check the internet connection and try again.` : "");
      log.log("Internet link off.");
    });
    proc.on("error", e => { if (proc === me) { proc = null; set("error", "", `cloudflared didn't start: ${e.message}`); } });
    timer = setTimeout(() => { if (state === "starting") { stop(); set("error", "", "No internet link after 45 s. Check the internet connection and try again."); } }, 45000);
    timer.unref?.();
    return status();
  }
  function stop() {
    clearTimeout(timer);
    const p = proc; proc = null;
    if (p) try { p.kill(); } catch {}
    set("off", "");
    return status();
  }
  function status() { return { state, url: state === "on" ? url : "", error, found: !!findCloudflared(root) }; }
  process.on("exit", () => { try { proc?.kill(); } catch {} });
  return { start, stop, status };
}
