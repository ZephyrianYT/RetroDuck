// 🧩 Patches & variants: the owner's own patch files for a library game, applied to a COPY (cache/variants/), never to
// the ROM. Patch formats and the patchers are romhack.mjs's (IPS, BPS, UPS, PPF). Nothing is downloaded: the hub
// only uses patch files that are already on this computer.
//
// Where patches are looked for (each folder two levels deep, case-insensitive names):
//   game folders  : <rom folder>/<game>/, <rom folder>/patches/<game>/, <console folder>/patches/<game>/,
//                   <hub>/patches/<game>/, <hub>/patches/<console>/<game>/   -> every patch file in them counts
//   shared folders: <rom folder>, <rom folder>/patches/, <console folder>/patches/, <hub>/patches/, <hub>/patches/<console>/
//                   -> a file counts if it was made for this exact ROM (BPS/UPS source checksum) or its name matches the game
// <game> = the ROM's file name without extension, or the same simplified the way the randomizer list matches names.
// A sub-folder name (or the file name) also sets the group: Co-op, Randomizer, Translation, QoL, Other.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { crc32, n64Normalize, applyPatch, PatchError } from "./romhack.mjs";

export const PATCH_EXTS = new Set(["ips", "ebp", "bps", "ups", "ppf", "aps", "xdelta", "xdelta3", "vcdiff", "bdf", "bsdiff"]);
const MAX_ROM = 128 * 1024 * 1024;       // bigger files are disc images: out of scope here
const MAX_PATCH = 64 * 1024 * 1024;
const MAX_FILES = 400;                   // per lookup, so a huge shared folder can't stall the hub
const NOT_PATCHABLE = new Set(["zip", "7z", "rar", "chd", "cue", "ccd", "gdi", "m3u", "iso", "cso", "rvz", "wbfs", "wua", "nsp", "xci"]);

// Same as matchKey() in public/app.js and match_key() in scripts/update_randomizers.py.
export const matchKey = name => String(name).normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase()
  .replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/,\s*the\b/g, " ").replace(/&/g, " and ").replace(/^\s*the\s+/, "")
  .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+version$/, "");

const CATS = [
  ["coop", /co-?op|multi-?player|netplay|2p\b|splitscreen|split-screen|versus/i],
  ["rando", /rando(mi[sz]er)?|seed|archipelago|smz3|multiworld/i],
  ["translation", /translat|english|\beng\b|\b(en|t-?en)\b|\bfan ?tl\b/i],
  ["qol", /\bqol\b|quality|fix|restor|improv|widescreen|60 ?fps|unlock|uncensor|enhanc|redux|music|font|sprite/i],
];
export const CATEGORY_LABEL = { coop: "Co-op / multiplayer", rando: "Randomizers", translation: "Translations", qol: "QoL & fixes", other: "Other" };
function category(rel) {
  for (const [id, re] of CATS) if (re.test(rel)) return id;
  return "other";
}
const isPatchablePath = p => !NOT_PATCHABLE.has(path.extname(p).slice(1).toLowerCase());
const n64Sys = s => /^n64/.test(String(s || ""));

// Child folder by name, ignoring case (Windows doesn't care, Samba/Linux does).
async function child(dir, name) {
  try {
    const want = name.toLowerCase();
    for (const d of await fs.readdir(dir, { withFileTypes: true })) if (d.isDirectory() && d.name.toLowerCase() === want) return path.join(dir, d.name);
  } catch {}
  return null;
}
async function childByKey(dir, stem, key) {
  try {
    for (const d of await fs.readdir(dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      if (d.name.toLowerCase() === stem.toLowerCase() || (key && matchKey(d.name) === key)) return path.join(dir, d.name);
    }
  } catch {}
  return null;
}
async function listPatches(dir, depth, out, seen) {
  let ents; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const d of ents) {
    if (out.length >= MAX_FILES) return;
    const f = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth > 0) await listPatches(f, depth - 1, out, seen); continue; }
    if (!PATCH_EXTS.has(path.extname(d.name).slice(1).toLowerCase())) continue;
    const k = f.toLowerCase(); if (seen.has(k)) continue;
    seen.add(k); out.push(f);
  }
}

// Reads a ROM the way it is patched: N64 dumps in big-endian (.z64) order.
async function readRom(file, system) {
  const st = await fs.stat(file);
  if (st.size > MAX_ROM) throw new PatchError("This file is too big to patch here (disc images aren't supported).");
  const buf = await fs.readFile(file);
  return n64Sys(system) || /\.(n64|v64|z64)$/i.test(file) ? n64Normalize(buf) : buf;
}

// Patch file facts, cached by path + size + time (patch folders get listed on every pick).
const metaCache = new Map();
async function patchMeta(file) {
  const st = await fs.stat(file);
  const ck = `${file}|${st.size}|${st.mtimeMs}`;
  if (metaCache.has(ck)) return metaCache.get(ck);
  if (st.size > MAX_PATCH) return null;
  const data = await fs.readFile(file);
  const fmt = path.extname(file).slice(1).toLowerCase();
  const m = { file, size: st.size, format: fmt, id: crypto.createHash("sha256").update(data).digest("hex").slice(0, 16), source: null };
  // BPS / UPS end with source CRC32, target CRC32, patch CRC32.
  if ((fmt === "bps" || fmt === "ups") && data.length >= 16) m.source = data.readUInt32LE(data.length - 12) >>> 0;
  if (metaCache.size > 2000) metaCache.clear();
  metaCache.set(ck, m);
  return m;
}

/** The patch files for one library ROM. romFile: path on disk; system: its console id; hubPatches: <hub>/patches. */
export async function findPatches({ romFile, system, hubPatches }) {
  if (!isPatchablePath(romFile)) return { rom: null, patches: [], reason: "Disc images and archives can't be patched here." };
  const stem = path.basename(romFile, path.extname(romFile)), key = matchKey(stem);
  const romDir = path.dirname(romFile), consoleDir = path.dirname(romDir);
  const gameDirs = [], sharedDirs = [romDir];
  const add = (list, d) => { if (d && !list.includes(d)) list.push(d); };
  add(gameDirs, await childByKey(romDir, stem, key));
  for (const base of [romDir, consoleDir, hubPatches]) {
    const p = await child(base, "patches");
    if (p) { add(sharedDirs, p); add(gameDirs, await childByKey(p, stem, key)); }
  }
  if (hubPatches) {
    add(sharedDirs, hubPatches);
    add(gameDirs, await childByKey(hubPatches, stem, key));
    const sys = system && await child(hubPatches, system);
    if (sys) { add(sharedDirs, sys); add(gameDirs, await childByKey(sys, stem, key)); }
  }
  const files = [], seen = new Set();
  for (const d of gameDirs) await listPatches(d, 2, files, seen);
  const fromGameDir = new Set(files.map(f => f.toLowerCase()));
  for (const d of sharedDirs) await listPatches(d, d === romDir ? 0 : 1, files, seen);

  let rom = null;
  try { const buf = await readRom(romFile, system); rom = { crc32: crc32(buf) >>> 0, size: buf.length }; }
  catch (e) { return { rom: null, patches: [], reason: e.message }; }

  const out = [];
  for (const f of files) {
    let m; try { m = await patchMeta(f); } catch { continue; }
    if (!m) continue;
    const name = path.basename(f, path.extname(f));
    const forThis = m.source != null && m.source === rom.crc32;
    const named = !!key && (matchKey(name).includes(key) || matchKey(path.basename(path.dirname(f))) === key);
    const inGameDir = fromGameDir.has(f.toLowerCase());
    if (!forThis && !named && !inGameDir) continue;            // a shared folder's patch for some other game
    const where = path.relative(path.dirname(romDir), f);
    out.push({ id: m.id, name, format: m.format, size: m.size, where: where.startsWith("..") ? path.relative(hubPatches || romDir, f) : where,
      category: category(path.relative(romDir, f) + " " + name),
      // match: made for this exact ROM. other: a BPS/UPS made for a different ROM (won't apply). unknown: IPS/PPF have no checksum.
      status: m.source == null ? "unknown" : forThis ? "match" : "other", _file: f });
  }
  out.sort((a, b) => (a.status === "other") - (b.status === "other") || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return { rom: { crc32: rom.crc32.toString(16).toUpperCase().padStart(8, "0"), size: rom.size }, patches: out };
}

const VAR_ID = /^[0-9a-f]{16}$/;
const safeName = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 150);

/** Makes (or reuses) the patched copy. ids: patch ids in the order they are applied. Returns {id, file, name, cached}. */
export async function makeVariant({ romFile, system, hubPatches, ids, variantsDir }) {
  ids = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(x => /^[0-9a-f]{16}$/.test(x)).slice(0, 12);
  if (!ids.length) throw new PatchError("Pick at least one patch.");
  const found = await findPatches({ romFile, system, hubPatches });
  if (!found.rom) throw new PatchError(found.reason || "Can't read that ROM.");
  const byId = new Map(found.patches.map(p => [p.id, p]));
  let list = ids.map(i => byId.get(i));
  if (list.some(p => !p)) throw new PatchError("A patch you picked isn't there any more. Pick again.");
  // A BPS/UPS made for this exact ROM needs it unpatched, so it goes first; the rest keep the order they were ticked.
  list = [...list.filter(p => p.status === "match"), ...list.filter(p => p.status !== "match")];
  ids = list.map(p => p.id);
  // Same ROM + same patches in the same order = same copy: reuse it.
  const vid = crypto.createHash("sha256").update(`${found.rom.crc32}|${found.rom.size}|${ids.join(",")}`).digest("hex").slice(0, 16);
  const dir = path.join(variantsDir, vid);
  const ext = n64Sys(system) || /\.(n64|v64|z64)$/i.test(romFile) ? "z64" : path.extname(romFile).slice(1);
  const stem = path.basename(romFile, path.extname(romFile));
  const tag = list.map(p => p.name).join(" + ");
  const name = safeName(`${stem} [${tag}]`);
  const out = path.join(dir, `${name}.${ext}`);
  try { await fs.access(out); return { id: vid, file: out, name, cached: true }; } catch {}
  let rom = await readRom(romFile, system);
  for (const [i, p] of list.entries()) {
    try { rom = applyPatch(p.format, rom, await fs.readFile(p._file)); }
    catch (e) {
      const stacked = i > 0 && /source checksum/i.test(e.message);
      throw new PatchError(stacked ? `${p.name} only applies to the unpatched ROM, so it can't be stacked after ${list[i - 1].name}. Use it on its own (or first).`
        : `${p.name}: ${e.message}`);
    }
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(out + ".part", rom);
  await fs.rename(out + ".part", out);
  await fs.writeFile(path.join(dir, "variant.json"), JSON.stringify({ base: path.basename(romFile), baseCrc32: found.rom.crc32,
    patches: list.map(p => ({ name: p.name, format: p.format, id: p.id })), made: new Date().toISOString() }, null, 2));
  return { id: vid, file: out, name, cached: false };
}

/** The patched copy for an id (from makeVariant), or null. */
export async function variantFile(variantsDir, vid) {
  if (!VAR_ID.test(String(vid))) return null;
  const dir = path.join(variantsDir, vid);
  try {
    const f = (await fs.readdir(dir)).find(n => n !== "variant.json" && !n.endsWith(".part"));
    return f ? path.join(dir, f) : null;
  } catch { return null; }
}

export { PatchError };
