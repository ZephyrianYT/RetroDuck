// 📥 Runs setup/getstuff.py for the setup wizard's "Get emulators & free games" step: one job at a time, its JSON
// lines kept in memory for the page to poll. Owner-only routes in server.mjs call this; nothing here is reachable
// by guests. getstuff.py never prints folder paths, and every line is re-checked here before the page sees it.
import { spawn, execFile } from "node:child_process";
import path from "node:path";

const ID = /^[a-z0-9-]{1,40}$/;
const clean = v => String(v ?? "").replace(/[\x00-\x1f<>]/g, "").replace(/[A-Za-z]:\\[^\s"']*|\/(?:home|Users|mnt|media|srv|var|tmp|opt)\/[^\s"']*/g, "…").slice(0, 300);

export function createGetJob({ root, emulatorsDir, romsDir, cacheDir, findPython, onDone = () => {}, log = console }) {
  const SCRIPT = path.join(root, "setup", "getstuff.py");
  const env = () => ({ ...process.env, EMULATORS_DIR: emulatorsDir, RD_ROMS_DIR: romsDir, RD_CACHE_DIR: cacheDir, PYTHONIOENCODING: "utf-8" });
  let job = null;          // {ids, started, lines: [], done: false, ok: [], failed: [], child}
  let listMemo = { at: 0, value: null };

  async function list() {
    if (listMemo.value && Date.now() - listMemo.at < 3000) return listMemo.value;
    const py = await findPython();
    if (!py) return { ok: false, error: "Python 3 wasn't found. Install it from python.org (launch.bat offers to)." };
    const args = [...(py === "py" ? ["-3"] : []), "-I", SCRIPT, "list"];
    const value = await new Promise(resolve => execFile(py, args, { timeout: 20000, windowsHide: true, env: env(), maxBuffer: 1 << 20 }, (err, out) => {
      try { resolve(JSON.parse(String(out).trim().split("\n").pop())); } catch { resolve({ ok: false, error: "Couldn't read the download list." }); }
    }));
    listMemo = { at: Date.now(), value };
    return value;
  }

  async function start(ids) {
    if (job && !job.done) return { ok: false, error: "A download is already running." };
    ids = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(x => ID.test(x)))].slice(0, 40);
    if (!ids.length) return { ok: false, error: "Pick something to download first." };
    const py = await findPython();
    if (!py) return { ok: false, error: "Python 3 wasn't found. Install it from python.org (launch.bat offers to)." };
    const child = spawn(py, [...(py === "py" ? ["-3"] : []), "-I", SCRIPT, "get", ...ids], { windowsHide: true, env: env(), stdio: ["ignore", "pipe", "pipe"] });
    job = { ids, started: Date.now(), lines: [], done: false, ok: [], failed: [], child };
    const me = job;
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", d => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(raw); } catch { continue; }
        if (!m || typeof m !== "object") continue;
        const line = { t: ["step", "progress", "done", "end"].includes(m.t) ? m.t : "step", id: ID.test(String(m.id || "")) ? m.id : "",
          ...(m.msg != null ? { msg: clean(m.msg) } : {}), ...(Number.isFinite(m.pct) ? { pct: Math.max(-1, Math.min(100, Math.round(m.pct))) } : {}),
          ...(Number.isFinite(m.mb) ? { mb: m.mb } : {}), ...(typeof m.ok === "boolean" ? { ok: m.ok } : {}) };
        if (m.t === "end") { me.ok = (m.ok || []).filter(x => ID.test(x)); me.failed = (m.failed || []).filter(x => ID.test(x)); }
        if (line.t === "progress" && me.lines.at(-1)?.t === "progress" && me.lines.at(-1).id === line.id) me.lines[me.lines.length - 1] = line;
        else me.lines.push(line);
        if (me.lines.length > 400) me.lines.splice(0, me.lines.length - 400);
      }
    });
    child.stderr.on("data", () => {});
    child.on("close", code => { me.done = true; me.code = code; me.child = null; listMemo.at = 0; try { onDone(me.ok); } catch {} log.log?.(`setup downloads finished: ${me.ok.length} ok, ${me.failed.length} not`); });
    child.on("error", () => { me.done = true; me.child = null; me.lines.push({ t: "done", id: "", ok: false, msg: "Couldn't start the downloader." }); });
    return { ok: true };
  }

  function status() {
    if (!job) return { running: false, lines: [] };
    return { running: !job.done, ids: job.ids, lines: job.lines, ok: job.ok, failed: job.failed, since: job.started };
  }

  function stop() { try { job?.child?.kill(); } catch {} }

  return { list, start, status, stop };
}
