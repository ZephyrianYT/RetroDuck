// 🖼 Bezels for the OBS overlay / pop-out, from The Bezel Project (github.com/thebezelproject): one PNG per game,
// drawn around the game picture, with a console bezel when a game has none. Nothing is shipped with RetroDuck: a
// bezel is fetched only when an overlay that asked for bezels (bezel=1) shows a game, one at a time, and kept in
// cache/bezels/<pack>/. Only PNGs (checked by their first bytes, under 12 MB) from raw.githubusercontent.com are
// saved; nothing fetched is run. The pack's file list comes from the GitHub API once a week (60 calls an hour
// without an account is plenty: one call per console per week).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const OWNER = "thebezelproject";
const UA = "RetroHub (self-hosted game hub)";
const API = "https://api.github.com/repos/";
const RAW = "https://raw.githubusercontent.com/";
// RetroDuck console -> Bezel Project packs to try, in order (RetroArch packs first; SA = standalone-emulator packs).
const PACKS = {
  nes: ["NES", "Famicom"], fds: ["FDS"], snes: ["SNES", "SFC"], n64: ["N64"], gb: ["GB"], gbc: ["GBC"], gba: ["GBA"],
  nds: ["NDS"], ndsnative: ["NDS"], vb: ["Virtualboy"], gc: ["GC"], wii: ["Wii"], n3ds: ["N3DS"],
  psx: ["PSX"], ps2: ["PS2"], psp: ["SA-PSP"],
  segaMD: ["MegaDrive"], segaMS: ["MasterSystem"], segaGG: ["GameGear"], segaCD: ["SegaCD"], sega32x: ["Sega32X"],
  segaSaturn: ["Saturn"], dreamcast: ["Dreamcast"], sg1000: ["SG-1000"],
  atari2600: ["Atari2600"], atari5200: ["Atari5200"], atari7800: ["Atari7800"], lynx: ["AtariLynx"], jaguar: ["AtariJaguar"],
  pce: ["PCEngine", "TG16"], pcecd: ["PCE-CD", "TG-CD"], ngp: ["NGP"], ngc: ["NGPC"], ws: ["WonderSwan"], wsc: ["WonderSwanColor"],
  coleco: ["ColecoVision"], intellivision: ["Intellivision"], vectrex: ["GCEVectrex"], msx: ["MSX"], c64: ["C64"],
  arcade: ["MAME"], mame: ["MAME"], neogeo: ["MAME"], naomi: ["Naomi"], atomiswave: ["Atomiswave"], "3do": ["3DO"],
};
const packsFor = (system, ext) => {
  if ((system === "gb" || system === "gbalink") && ext === "gbc") return PACKS.gbc;
  if (system === "gbalink") return ext === "gba" ? PACKS.gba : PACKS.gb;
  if (system === "ngp" && ext === "ngc") return PACKS.ngc;
  if (system === "ws" && ext === "wsc") return PACKS.wsc;
  return PACKS[system] || null;
};
const repoOf = p => OWNER + "/" + (p.startsWith("SA-") ? "bezelprojectSA-" + p.slice(3) : "bezelproject-" + p);
// "Legend of Zelda, The - A Link to the Past (USA)" ~ "The Legend of Zelda: A Link to the Past"
const norm = s => String(s).toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/^(.*), the\b/, "the $1")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
const REGION_PREF = ["(USA)", "(USA, Europe)", "(World)", "(Europe)", "(Japan, USA)", "(Japan)"];
const isPng = b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const WEEK = 7 * 86400e3;
// 📐 A RetroArch .cfg's game rectangle (custom_viewport_x/y/width/height, in the bezel's own pixels). Most Bezel Project
// game .cfgs only point at their PNG (no viewport): then the overlay finds the see-through hole in the art itself.
export function parseViewport(text) {
  const v = {};
  for (const m of String(text).slice(0, 64 * 1024).matchAll(/^\s*custom_viewport_(x|y|width|height)\s*=\s*"?(-?\d{1,5})"?\s*$/gm)) v[m[1]] = Number(m[2]);
  return ["x", "y", "width", "height"].every(k => Number.isFinite(v[k])) && v.width > 32 && v.height > 32 && v.x >= 0 && v.y >= 0
    ? { x: v.x, y: v.y, w: v.width, h: v.height } : null;
}
// A PNG's size from its header (IHDR), or null.
function pngSize(f) {
  try {
    const fd = fs.openSync(f, "r"), b = Buffer.alloc(24);
    try { fs.readSync(fd, b, 0, 24, 0); } finally { fs.closeSync(fd); }
    return isPng(b) && b.toString("latin1", 12, 16) === "IHDR" ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null;
  } catch { return null; }
}

// localDir: 🗂 Bezel Project packs the owner downloaded and unzipped into RetroDuck's bezels/ folder (any depth: the
// pack's own retroarch/overlay/GameBezels/<Folder>/<Game>.png + retroarch/config/<core>/<Game>.cfg layout), or simple
// bezels/<Pack>/<Game>.png + bezels/<Pack>/_console.png folders. They win over downloads and work offline. Read only:
// regular files only (no links), PNGs checked by their first bytes before use.
export function createBezels({ cacheDir, localDir = null, log = console, onReady = () => {} }) {
  const dir = path.join(cacheDir, "bezels");
  fs.mkdirSync(dir, { recursive: true });
  const safe = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 150);
  const lists = new Map();             // pack -> { branch, games: Map(norm -> [repo path]), exact: Map(name -> path), system }
  const ids = new Map();               // id -> absolute file (only files this module saved)
  const missed = new Map();            // "<system>/<name>" -> time of the last failed lookup (retried after a day)
  const queue = []; let running = false;

  const idFor = f => { const id = crypto.createHash("sha1").update(f).digest("hex").slice(0, 16); ids.set(id, f); return id; };
  const fileById = id => ids.get(String(id || "")) || null;

  async function getJson(url) {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return r.json();
  }
  // The pack's bezel files: GameBezels/<Folder>/<Game>.png and the console bezel overlay/<Console>.png.
  async function listing(pack) {
    const e = lists.get(pack);
    if (e && Date.now() - e.at < WEEK) return e;
    const f = path.join(dir, `_list-${safe(pack)}.json`);
    let raw = null;
    try { const st = fs.statSync(f); if (Date.now() - st.mtimeMs < WEEK) raw = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
    if (!raw) {
      const repo = repoOf(pack);
      const info = await getJson(API + repo);
      const branch = /^[\w.-]{1,60}$/.test(info.default_branch || "") ? info.default_branch : "master";
      const tree = await getJson(`${API}${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      const pngs = (tree.tree || []).filter(x => x.type === "blob" && /^retroarch\/overlay\/.+\.png$/i.test(x.path)).map(x => x.path);
      const cfgs = (tree.tree || []).filter(x => x.type === "blob" && /^retroarch\/config\/[^/]+\/[^/]+\.cfg$/i.test(x.path)).map(x => x.path);
      raw = { branch, pngs, cfgs, truncated: !!tree.truncated };
      try { fs.writeFileSync(f, JSON.stringify(raw)); } catch {}
    }
    const cfgByName = new Map();          // "<Game>" -> its first core's .cfg (they're all the same game)
    for (const p of raw.cfgs || []) { const n = p.slice(p.lastIndexOf("/") + 1, -4); if (!cfgByName.has(n)) cfgByName.set(n, p); }
    const games = new Map(), exact = new Map();
    let system = null, folder = null;
    for (const p of raw.pngs) {
      const m = /^retroarch\/overlay\/GameBezels\/([^/]+)\/(.+)\.png$/i.exec(p);
      if (m) {
        folder = folder || m[1];
        exact.set(m[2], p);
        const k = norm(m[2]);
        if (!games.has(k)) games.set(k, []);
        games.get(k).push(p);
      } else if (/^retroarch\/overlay\/[^/]+\.png$/i.test(p) && !system) system = p;
    }
    const out = { at: Date.now(), repo: repoOf(pack), branch: raw.branch, games, exact, system, folder, truncated: raw.truncated, cfgByName };
    lists.set(pack, out);
    return out;
  }
  function bestMatch(l, name) {
    if (l.exact.has(name)) return l.exact.get(name);
    const hits = l.games.get(norm(name));
    if (!hits) return null;
    for (const r of REGION_PREF) { const h = hits.find(p => p.includes(r)); if (h) return h; }
    return hits.slice().sort((a, b) => a.length - b.length)[0];
  }
  async function download(l, p, text = false) {
    const url = RAW + l.repo + "/" + encodeURIComponent(l.branch) + "/" + p.split("/").map(encodeURIComponent).join("/");
    const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (text) return buf.length < 64 * 1024 ? buf.toString("utf8") : null;      // a .cfg: only read for numbers, never run
    return buf.length < 12 * 1024 * 1024 && isPng(buf) ? buf : null;
  }
  const gameFile = (system, name) => path.join(dir, safe(system), safe(name) + ".png");
  const systemFile = system => path.join(dir, safe(system), "_console.png");
  const vpFile = png => png.slice(0, -4) + ".vp.json";
  const save = (f, buf) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, f); };

  async function fetchOne(g) {
    const packs = packsFor(g.system, g.ext) || [];
    let consoleDone = fs.existsSync(systemFile(g.system));
    for (const pack of packs) {
      const l = await listing(pack);
      let p = bestMatch(l, g.name);
      if (!p && l.truncated && l.folder) p = `retroarch/overlay/GameBezels/${l.folder}/${g.name}.png`;   // big pack: try the exact name
      const buf = p ? await download(l, p) : null;
      if (buf) {
        // 📐 the game's RetroArch .cfg, if it sets an exact game rectangle (most don't): kept next to the PNG
        const c = l.cfgByName?.get(p.slice(p.lastIndexOf("/") + 1, -4));
        const vp = c ? parseViewport(await download(l, c, true).catch(() => null) || "") : null;
        if (vp) save(vpFile(gameFile(g.system, g.name)), Buffer.from(JSON.stringify(vp)));
        save(gameFile(g.system, g.name), buf); return true;
      }
      if (!consoleDone && l.system) { const b = await download(l, l.system); if (b) { save(systemFile(g.system), b); consoleDone = true; } }
    }
    return consoleDone;
  }
  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const g = queue.shift();
      const key = `${g.system}/${g.name}`;
      let ok = false;
      try { ok = await fetchOne(g); } catch (e) { log.warn(`bezels: ${e.message}`); }
      if (!fs.existsSync(gameFile(g.system, g.name))) missed.set(key, Date.now());
      if (ok) onReady();
      await new Promise(r => setTimeout(r, 300));
    }
    running = false;
  }
  // The bezel for a game: { id, kind: "game" | "console" } when one is in the cache, else null (and it's fetched in
  // the background; onReady() fires when it lands). The game's own bezel wins over the console's.
  // ---- 🗂 local packs (bezels/ folder): indexed in the background, again every 2 minutes when asked
  const local = { at: 0, busy: false, games: new Map(), consoles: new Map(), cfgs: new Map(), checked: new Map() };
  const LOCAL_MAX = 80000;
  async function indexLocal() {
    if (!localDir || local.busy) return;
    local.busy = true;
    const games = new Map(), consoles = new Map(), cfgs = new Map();
    let n = 0;
    const addGame = (pack, stem, file, root) => {
      const k = pack.toLowerCase();
      if (!games.has(k)) games.set(k, { exact: new Map(), norm: new Map() });
      const g = games.get(k); if (g.exact.has(stem)) return;
      g.exact.set(stem, { file, root });
      const nk = norm(stem); if (!g.norm.has(nk)) g.norm.set(nk, []); g.norm.get(nk).push({ file, root, stem });
    };
    async function walk(d, depth, root) {
      if (depth > 7 || n > LOCAL_MAX) return;
      let list; try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
      const parent = path.basename(d), gp = path.basename(path.dirname(d));
      for (const e of list) {
        if (++n > LOCAL_MAX) return;
        const f = path.join(d, e.name);
        if (e.isDirectory()) {        // a pack's own folder name says which pack it is: bezelproject-SNES(-master)
          const m = /^bezelproject(sa)?-(.+?)(?:-(?:master|main))?$/i.exec(e.name);
          await walk(f, depth + 1, m ? (m[1] ? "SA-" : "") + m[2] : root);
        } else if (e.isFile()) {
          const ext = path.extname(e.name).toLowerCase(), stem = e.name.slice(0, -ext.length);
          if (ext === ".png") {
            if (gp.toLowerCase() === "gamebezels") addGame(parent, stem, f, root);
            else if (stem === "_console") { if (!consoles.has(parent.toLowerCase())) consoles.set(parent.toLowerCase(), f); }
            else if (parent.toLowerCase() === "overlay" && root) { if (!consoles.has(root.toLowerCase())) consoles.set(root.toLowerCase(), f); }
            else if (path.dirname(d) === localDir) addGame(parent, stem, f, parent);          // bezels/<Pack>/<Game>.png
          } else if (ext === ".cfg" && root && gp.toLowerCase() === "config") {
            const k = root.toLowerCase() + "\0" + stem; if (!cfgs.has(k)) cfgs.set(k, f);
          }
        }
      }
    }
    try { await walk(localDir, 0, ""); } catch (e) { log.warn(`bezels (local): ${e.message}`); }
    const was = local.games.size + local.consoles.size;
    Object.assign(local, { at: Date.now(), busy: false, games, consoles, cfgs });
    if (games.size + consoles.size !== was) onReady();
  }
  // A local PNG is used only if it really is a PNG (checked once per file).
  const pngOk = f => { if (!local.checked.has(f)) local.checked.set(f, !!pngSize(f)); return local.checked.get(f); };
  function localFind(system, name, ext) {
    if (!localDir) return null;
    if (Date.now() - local.at > 120e3) indexLocal();
    for (const pack of packsFor(system, ext) || []) {
      const g = local.games.get(pack.toLowerCase()) || local.games.get(pack.replace(/^SA-/, "").toLowerCase());
      let hit = g?.exact.get(name) || null;
      if (!hit && g) { const hits = g.norm.get(norm(name)); if (hits) hit = REGION_PREF.map(r => hits.find(h => h.stem.includes(r))).find(Boolean) || hits[0]; }
      if (hit && pngOk(hit.file)) return { file: hit.file, kind: "game", cfg: local.cfgs.get(String(hit.root).toLowerCase() + "\0" + (hit.stem || name)) || null };
    }
    for (const pack of packsFor(system, ext) || []) {
      const c = local.consoles.get(pack.toLowerCase());
      if (c && pngOk(c)) return { file: c, kind: "console", cfg: null };
    }
    return null;
  }
  // 📐 The game rectangle as parts of the bezel (0..1), from its .cfg (local) or the saved .vp.json (downloaded).
  const vps = new Map();
  function viewportOf(png, cfg) {
    const k = png + "|" + (cfg || "");
    if (vps.has(k)) return vps.get(k);
    let vp = null;
    try {
      const raw = cfg ? parseViewport(fs.readFileSync(cfg, "utf8")) : fs.existsSync(vpFile(png)) ? JSON.parse(fs.readFileSync(vpFile(png), "utf8")) : null;
      const sz = raw && pngSize(png);
      if (sz && [raw.x, raw.y, raw.w, raw.h].every(Number.isFinite) && raw.x + raw.w <= sz.w && raw.y + raw.h <= sz.h)
        vp = { x: raw.x / sz.w, y: raw.y / sz.h, w: raw.w / sz.w, h: raw.h / sz.h };
    } catch {}
    vps.set(k, vp);
    return vp;
  }
  const out = (file, kind, cfg = null) => { const vp = kind === "console" && !cfg ? null : viewportOf(file, cfg); return { id: idFor(file), kind, ...(vp ? { vp } : {}) }; };

  function lookup(system, name, ext) {
    if (!system || !name || !packsFor(system, ext)) return null;
    const lf = localFind(system, name, ext);
    if (lf?.kind === "game") return out(lf.file, "game", lf.cfg);
    const gf = gameFile(system, name), cf = systemFile(system);
    if (fs.existsSync(gf)) return out(gf, "game");
    if (lf) return out(lf.file, "console");
    const key = `${system}/${name}`;
    if (Date.now() - (missed.get(key) || 0) > 86400e3 && !queue.some(q => `${q.system}/${q.name}` === key) && queue.length < 20) {
      queue.push({ system, name, ext }); pump();
    }
    return fs.existsSync(cf) ? out(cf, "console") : null;
  }
  return { lookup, fileById, packsFor, indexLocal };
}
