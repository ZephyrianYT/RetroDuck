// Library scanner rules: what counts as a game, and what is only part of one.
//
// The library shows one entry per playable game, never the pieces a game is made of:
//   - disc images split into tracks: a .cue / .ccd / .gdi / .m3u describes the disc and is the entry; the
//     .bin / .img / .sub / .wav / .raw ... files it names (and multi-disc .cue / .chd named by an .m3u) are hidden
//   - Wii U games extracted to a folder (code/ content/ meta/): the folder is the entry (its code/*.rpx is what
//     Cemu runs); updates and DLC folders aren't games
//   - BIOS and system files (scph*.bin, gba_bios.bin, neogeo.zip ...)
//   - Switch updates and DLC (.nsp with an update / DLC title id)
//   - a 3DS .cia next to a .3ds / .cci of the same game
// Zip / 7z archives are one entry each (never opened and listed file by file).
//
// Browser games made of several files (a .cue and its tracks) are sent to EmulatorJS as one zip, built while it
// is sent (stored, not compressed); EmulatorJS unpacks it and boots the .cue / .m3u inside. See zipBundle().
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const DESCRIPTOR_EXTS = new Set(["cue", "ccd", "gdi", "m3u"]);
// Files a descriptor can name: tracks, subchannel data, CD audio, and the discs of an .m3u.
const PART_EXTS = new Set(["bin", "img", "sub", "iso", "wav", "ogg", "mp3", "flac", "ape", "raw", "cue", "ccd", "chd", "pbp", "cdi"]);
const MAX_DESCRIPTOR = 256 * 1024;

// ---------------------------------------------------------------- BIOS / system files
// "bios.bin", "bios7.bin", "BIOS (USA).bin", "bios_cd.bin", No-Intro's "[BIOS] CX4 (World).zip" - but not "BioShock.iso".
const BIOS_RE = /^(scph.*\.bin|bios(?![a-z]).*|\[bios\].*|.*_bios\.bin|gba_bios\.bin|disksys\.rom|syscard.*\.pce|dc_(boot|flash)\.bin|sega_101\.bin|mpr-\d+.*\.bin|7800 bios.*|lynxboot\.img|kick.*\.rom)$/i;
// Arcade BIOS / device sets: needed next to the games, never games themselves.
const ARCADE_BIOS = new Set(["neogeo", "neocdz", "pgm", "decocass", "skns", "stvbios", "cpzn1", "cpzn2", "tps", "taitofx1", "taitogn",
  "naomi", "naomi2", "naomigd", "awbios", "hod2bios", "f355bios", "f355dlx", "airlbios", "isgsm", "nmk004", "ym2608", "qsound",
  "konamigx", "coh1000a", "coh1000c", "coh1000t", "coh1001l", "coh1002e", "coh1002m", "coh1002v", "coh3002c", "coh3002t", "macsbios",
  "megaplay", "megatech", "playch10", "sys573", "hng64", "segasp", "triforce", "chihiro", "ar_bios", "alg_bios", "crysbios",
  "bubsys", "cchip", "pgm2", "atarisy1", "galgames", "cubo", "aleck64", "konamigv", "nss", "gq863", "midssio",
  "namcoc69", "namcoc70", "namcoc74", "namcoc75", "namcoc76", "lindbios"]);
export function isBios(name) {
  const lower = name.toLowerCase(), ext = path.extname(lower).slice(1), stem = lower.slice(0, lower.length - ext.length - 1);
  return BIOS_RE.test(lower) || ((ext === "zip" || ext === "7z") && ARCADE_BIOS.has(stem));
}

// ---------------------------------------------------------------- arcade boards Flycast runs
// MAME set names (zip stem) of NAOMI, NAOMI 2 and Atomiswave games. FBNeo (the browser arcade console) can't run
// them, so in an arcade folder they're listed under "naomi" (Flycast) instead. Only well-known sets: a set that
// isn't here stays an arcade game, and the host can still pick NAOMI under "Console" (it takes .zip).
export const NAOMI_SETS = new Set([
  // NAOMI (cartridge and GD-ROM)
  "hotd2", "crzytaxi", "mvsc2", "capsnk", "cvs2", "doa2", "doa2m", "pstone", "pstone2", "18wheelr", "zombrvn", "cspike",
  "gwing2", "ggram2", "toyfight", "dybbnao", "smlg99", "vtennis", "sstrkfgt", "spawn", "pjustic", "f355", "f355twin",
  "alpilot", "derbyoc", "wwfroyal", "jambo", "samba", "samba2k", "puyoda", "shootopl", "confmiss", "ninjaslt", "zerogu2",
  "ggx", "ggxx", "ggxxrl", "ggxxsla", "ggxxac", "meltyb", "meltybld", "ikaruga", "trizeal", "radirgy", "chocomk",
  "sgtetris", "tetkiwam", "virnbao", "gundmct", "gundmgd", "vathlete", "kurucham", "suchie3", "moeru", "inunoos",
  // NAOMI 2
  "vf4", "vf4evo", "vf4tuned", "vstrik3", "beachspi", "initd", "initdv2j", "initdv3j", "initdexp", "clubkrt", "kingrt66",
  "soulsurf", "wldrider",
  // Atomiswave
  "mslug6", "kofnw", "kofnwj", "kofxi", "ngbc", "samsptk", "fotns", "rumblef", "rumblef2", "xtrmhunt", "xtrmhnt2",
  "sprtshot", "demofist", "anmlbskt", "ggisuka", "salmankt", "basschal", "ftspeed", "vfurlong", "sushibar", "kov7sprt",
  "maxspeed", "waidrive", "rangrmsn", "claychal",
]);
export const naomiSet = name => NAOMI_SETS.has(String(name).toLowerCase().replace(/\.(zip|7z)$/, ""));

// ---------------------------------------------------------------- TeknoParrot game profiles
// A game set up in TeknoParrot has UserProfiles/<Game>.xml with its <GamePath>; GameProfiles/ holds the empty
// templates for every supported game, which aren't games you have. The name comes from TeknoParrot's
// Metadata/<Game>.json ("game_name") when it's there, else the profile's file name.
const MAX_PROFILE = 512 * 1024;
export async function tpProfile(abs) {
  let text;
  try {
    const st = await fs.promises.stat(abs);
    if (st.size > MAX_PROFILE) return null;
    text = await fs.promises.readFile(abs, "utf8");
  } catch { return null; }
  if (!/<GameProfile\b/.test(text)) return null;
  const gp = /<GamePath>([^<]*)<\/GamePath>/.exec(text)?.[1]?.trim();
  if (!gp) return null;
  const stem = path.basename(abs).replace(/\.xml$/i, "");
  let name = stem;
  try {
    const meta = JSON.parse(await fs.promises.readFile(path.join(path.dirname(abs), "..", "Metadata", stem + ".json"), "utf8"));
    if (typeof meta?.game_name === "string" && meta.game_name.trim()) name = meta.game_name.trim().slice(0, 100);
  } catch {}
  return { name };
}

// ---------------------------------------------------------------- Switch: updates and DLC aren't games
// Title ids: base game ends in 000, its update in 800, DLC in anything else (the low 12 bits).
export function switchExtra(name) {
  const m = /\[(01[0-9a-f]{14})\]/i.exec(name);
  if (!m) return /\b(update|upd|dlc)\b/i.test(name) && /\[v\d+\]/i.test(name) ? "extra" : null;
  const low = m[1].slice(-3).toLowerCase();
  return low === "000" ? null : low === "800" ? "update" : "dlc";
}

// ---------------------------------------------------------------- descriptors
// The file names a descriptor refers to (relative to its folder), from its text.
export function parseRefs(ext, text, stem) {
  const refs = [];
  if (ext === "cue") {
    for (const m of text.matchAll(/^\s*FILE\s+(?:"([^"]+)"|(\S+))/gim)) refs.push(m[1] || m[2]);
  } else if (ext === "gdi") {
    // "1 0 4 2352 track01.bin 0" (the name may be quoted and contain spaces)
    for (const line of text.split(/\r?\n/).slice(1)) {
      const m = /^\s*\d+\s+\d+\s+\d+\s+\d+\s+(?:"([^"]+)"|(\S+))/.exec(line);
      if (m) refs.push(m[1] || m[2]);
    }
  } else if (ext === "m3u") {
    for (const line of text.split(/\r?\n/)) { const l = line.trim(); if (l && !l.startsWith("#")) refs.push(l); }
  } else if (ext === "ccd") {
    for (const e of ["img", "sub", "cue"]) refs.push(`${stem}.${e}`);       // CloneCD: same name, .img / .sub
  }
  return refs.map(r => r.replace(/\\/g, "/")).filter(r => r && !r.startsWith("/") && !/^[a-z]:/i.test(r) && !r.split("/").includes(".."));
}
export async function readDescriptor(file) {
  try {
    const st = await fs.promises.stat(file);
    if (st.size > MAX_DESCRIPTOR) return "";
    return await fs.promises.readFile(file, "latin1");
  } catch { return ""; }
}
// Folder entries -> lowercased absolute paths of the files the folder's descriptors use (hide those), plus
// files named like "<descriptor name> (Track 2).bin" whose descriptor names them differently (renamed dumps).
export async function partsIn(dir, files) {
  const hide = new Set();
  const descs = files.filter(f => DESCRIPTOR_EXTS.has(path.extname(f).slice(1).toLowerCase()));
  for (const d of descs) {
    const ext = path.extname(d).slice(1).toLowerCase(), stem = d.slice(0, d.length - ext.length - 1);
    for (const r of parseRefs(ext, await readDescriptor(path.join(dir, d)), stem))
      if (PART_EXTS.has(path.extname(r).slice(1).toLowerCase()) && r.toLowerCase() !== d.toLowerCase()) hide.add(path.join(dir, r).toLowerCase());
    if (ext !== "m3u") {
      const s = stem.toLowerCase();
      for (const f of files) {
        const fl = f.toLowerCase(), fe = path.extname(fl).slice(1);
        if (fe !== "cue" && fe !== "ccd" && fe !== "chd" && PART_EXTS.has(fe) && fl.startsWith(s) && fl !== d.toLowerCase()) hide.add(path.join(dir, f).toLowerCase());
      }
    }
  }
  // 3DS: an installable .cia next to a bootable .3ds / .cci of the same game.
  const stems = new Set(files.filter(f => /\.(3ds|cci)$/i.test(f)).map(f => f.replace(/\.[^.]+$/, "").toLowerCase()));
  for (const f of files) if (/\.cia$/i.test(f) && stems.has(f.slice(0, -4).toLowerCase())) hide.add(path.join(dir, f).toLowerCase());
  return hide;
}

// Every file a game needs, for a descriptor: itself, what it names, and (.m3u) what its discs name. Absolute paths;
// only files inside the descriptor's folder (or below it).
export async function descriptorFiles(file) {
  const base = path.dirname(path.resolve(file)), out = [], seen = new Set();
  const add = async f => {
    f = path.resolve(f);
    const key = f.toLowerCase();
    if (seen.has(key) || !f.startsWith(base + path.sep)) return;
    let st; try { st = await fs.promises.stat(f); } catch { return; }
    if (!st.isFile()) return;
    seen.add(key); out.push({ file: f, size: st.size, mtime: st.mtimeMs });
    const ext = path.extname(f).slice(1).toLowerCase();
    if (!DESCRIPTOR_EXTS.has(ext)) return;
    const stem = path.basename(f).slice(0, -(ext.length + 1));
    for (const r of parseRefs(ext, await readDescriptor(f), stem)) await add(path.join(path.dirname(f), r));
  };
  await add(file);
  return out;
}

// ---------------------------------------------------------------- Wii U extracted titles
// A folder with code/*.rpx is one game. Its name: meta/meta.xml <shortname_en>, else the folder name without
// the [Game] [title id] tags. Update (0005000E) and DLC (0005000C) folders have code/ too, but aren't games.
const xmlTag = (xml, tag) => { const m = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "i").exec(xml); return m ? m[1].trim() : ""; };
const XML_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// One pass, so "&amp;lt;" becomes "&lt;" (not "<").
const xmlText = s => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => XML_ENT[e]).replace(/\s+/g, " ").trim();
export async function wiiuTitle(dir, entries) {
  const sub = name => entries.find(e => e.isDirectory() && e.name.toLowerCase() === name);
  const code = sub("code");
  if (!code) return null;
  let codeFiles = [];
  try { codeFiles = await fs.promises.readdir(path.join(dir, code.name)); } catch {}
  const rpxs = codeFiles.filter(f => /\.rpx$/i.test(f));
  if (!rpxs.length) return null;
  const meta = sub("meta");
  let metaXml = "", cos = "";
  if (meta) try { metaXml = await fs.promises.readFile(path.join(dir, meta.name, "meta.xml"), "utf8"); } catch {}
  const cosName = codeFiles.find(f => f.toLowerCase() === "cos.xml");
  if (cosName) try { cos = await fs.promises.readFile(path.join(dir, code.name, cosName), "utf8"); } catch {}
  const folder = path.basename(dir);
  const titleId = (xmlTag(metaXml, "title_id") || (/\[([0-9a-f]{16})\]/i.exec(folder) || [])[1] || "").toLowerCase();
  const kind = titleId.slice(0, 8);
  if (kind === "0005000e" || kind === "0005000c" || /\[(update|dlc)\]/i.test(folder)) return { skip: true };
  // The rpx the title boots (cos.xml <argstr>), else the only / biggest one.
  const arg = xmlTag(cos, "argstr").toLowerCase();
  let rpx = rpxs.find(f => f.toLowerCase() === arg);
  if (!rpx) {
    const sized = await Promise.all(rpxs.map(async f => { try { return [f, (await fs.promises.stat(path.join(dir, code.name, f))).size]; } catch { return [f, 0]; } }));
    rpx = sized.sort((a, b) => b[1] - a[1])[0][0];
  }
  const name = xmlText(xmlTag(metaXml, "shortname_en") || xmlTag(metaXml, "longname_en"))
    || folder.replace(/\s*\[(game|update|dlc|[0-9a-f]{16})\]/gi, "").trim() || folder;
  return { rpx: `${code.name}/${rpx}`, name };
}

// ---------------------------------------------------------------- zip bundle for EmulatorJS
// Stored (uncompressed) zip with CRCs in the local headers. CRCs are cached by path + size + mtime, so the second
// launch of a disc streams straight away. Plain zip: total size under 4 GB (no zip64).
const crcCache = new Map();
const crc32 = zlib.crc32 || (() => {
  const T = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; T[n] = c; }
  return (buf, crc = 0) => { crc = ~crc; for (let i = 0; i < buf.length; i++) crc = T[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8); return ~crc >>> 0; };
})();
async function fileCrc(f) {
  const key = `${f.file}|${f.size}|${f.mtime}`;
  if (crcCache.has(key)) return crcCache.get(key);
  let crc = 0;
  for await (const chunk of fs.createReadStream(f.file, { highWaterMark: 1 << 20 })) crc = crc32(chunk, crc);
  if (crcCache.size > 2000) crcCache.clear();
  crcCache.set(key, crc >>> 0);
  return crc >>> 0;
}
const dosTime = ms => { const d = new Date(ms);
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; };
// files: [{ file, size, mtime }] (first one is the descriptor), names inside the zip relative to `base`.
// The size is known at once (HEAD answers straight away); each file's CRC is worked out just before it's sent.
export function zipBundle(files, base) {
  const entries = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(path.relative(base, f.file).split(path.sep).join("/"), "utf8");
    entries.push({ ...f, name, t: dosTime(f.mtime), offset, crc: 0 });
    offset += 30 + name.length + f.size;
  }
  const cdSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  const total = offset + cdSize + 22;
  if (total >= 0xffffffff || entries.length >= 0xffff) throw new Error("This game is too big to send to the browser in one piece (over 4 GB).");
  async function* body() {
    for (const e of entries) {
      e.crc = await fileCrc(e);
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(0, 8);
      head.writeUInt16LE(e.t.time, 10); head.writeUInt16LE(e.t.date, 12); head.writeUInt32LE(e.crc, 14);
      head.writeUInt32LE(e.size, 18); head.writeUInt32LE(e.size, 22); head.writeUInt16LE(e.name.length, 26); head.writeUInt16LE(0, 28);
      yield head; yield e.name;
      let sent = 0;
      for await (const chunk of fs.createReadStream(e.file, { highWaterMark: 1 << 20 })) { sent += chunk.length; yield chunk; }
      if (sent !== e.size) throw new Error(`${path.basename(e.file)} changed while it was being sent.`);
    }
    for (const e of entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
      c.writeUInt16LE(e.t.time, 12); c.writeUInt16LE(e.t.date, 14); c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.size, 20);
      c.writeUInt32LE(e.size, 24); c.writeUInt16LE(e.name.length, 28); c.writeUInt32LE(e.offset, 42);
      yield c; yield e.name;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
    yield end;
  }
  return { size: total, body };
}

// 🎮 PS4 (shadPS4): a game is an installed folder, <CUSAxxxxx>/eboot.bin + sce_sys/param.sfo (+ sce_sys/icon0.png).
// param.sfo (PSF): "\0PSF", version, key table offset, data table offset, entry count; 16-byte entries
// {u16 key offset, u16 format (0x0204 utf-8 text, 0x0404 u32), u32 length, u32 max, u32 data offset}.
// Returns { title, id, icon } or null; reads only that small file. ™ / ® are dropped from the title.
export function ps4Info(gameDir) {
  let b;
  try {
    const f = path.join(gameDir, "sce_sys", "param.sfo");
    if (fs.statSync(f).size > 64 * 1024) return null;
    b = fs.readFileSync(f);
  } catch { return null; }
  if (b.length < 20 || b.readUInt32BE(0) !== 0x00505346) return null;
  const keys = b.readUInt32LE(8), data = b.readUInt32LE(12), n = b.readUInt32LE(16), out = {};
  for (let i = 0; i < n && 20 + i * 16 + 16 <= b.length; i++) {
    const e = 20 + i * 16, ko = keys + b.readUInt16LE(e), fmt = b.readUInt16LE(e + 2), len = b.readUInt32LE(e + 4), off = data + b.readUInt32LE(e + 12);
    const end = b.indexOf(0, ko);
    if (end < 0 || off + len > b.length) continue;
    const k = b.toString("latin1", ko, end);
    if (fmt === 0x0204 || fmt === 0x0004) out[k] = b.toString("utf8", off, off + len).replace(/\0+$/, "");
  }
  const title = String(out.TITLE || "").replace(/[\u2122\u00ae\u00a9]/g, "").replace(/[\x00-\x1f]/g, "").trim().slice(0, 120);
  let icon = false;
  try { icon = fs.statSync(path.join(gameDir, "sce_sys", "icon0.png")).isFile(); } catch {}
  return { title, id: String(out.TITLE_ID || "").replace(/[^A-Z0-9]/gi, "").slice(0, 12), icon };
}
