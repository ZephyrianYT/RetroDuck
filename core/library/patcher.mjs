// 🩹 Patcher: applies a patch to a library ROM and saves the result NEXT TO it, in
//   <rom folder>/patched/<category>/<Game> [<Patch>].<ext>
// so the library lists it under its game (server.mjs tags files in patched/<category>/). The base ROM is never written.
// Formats: romhack.mjs + patchfmt.mjs (IPS BPS UPS PPF xdelta APS BSDiff, Archipelago .ap* zips).
// Online patches come only from the patch catalog (core/patch-catalog.json + the owner's patches/catalog.json):
// fixed GitHub URLs with a pinned SHA-256. ROMs are never downloaded.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { n64Normalize, applyPatch, patchFormat, romHashes, snesHeadered, PatchError } from "./romhack.mjs";
import { readArchipelago, readZip } from "./patchfmt.mjs";

export const CATEGORIES = { coop: "Co-op & split-screen", randomizer: "Randomizers", translation: "Translations", qol: "QoL, widescreen & fixes", custom: "Other / custom" };
const GUESS = [
  ["coop", /co-?op|multi-?player|netplay|\b[24]p\b|split-?screen|versus/i],
  ["randomizer", /rando(mi[sz]er)?|seed|smz3|ootmm|archipelago|multiworld|\.ap[a-z0-9]+$/i],
  ["translation", /translat|english|\beng?\b|t-?en\b|fan ?tl/i],
  ["qol", /\bqol\b|60 ?fps|widescreen|fix|restor|improv|enhanc|redux|unlock|uncensor/i],
];
export const guessCategory = name => (GUESS.find(([, re]) => re.test(String(name))) || ["custom"])[0];
export const PATCH_UPLOAD_EXTS = /\.(ips|ebp|bps|ups|ppf|aps|xdelta3?|vcdiff|delta|bdf|bsdiff4?|ap[a-z0-9]{1,8})$/i;   // .ebp = IPS + a JSON note

const MAX_ROM = 128 * 1024 * 1024, MAX_PATCH = 64 * 1024 * 1024;
const NOT_PATCHABLE = /\.(7z|rar|chd|cue|ccd|gdi|m3u|iso|cso|rvz|wbfs|wua|nsp|xci|rpx|xml|exe)$/i;
const isN64 = (system, name) => /^n64/.test(String(system || "")) || /\.(n64|v64|z64)$/i.test(name);
const isSnes = (system, name) => /^snes/.test(String(system || "")) || /\.(sfc|smc|swc|fig)$/i.test(name);
const safeName = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 150);
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");

/** The ROM bytes as they are patched: N64 in .z64 order; a .zip holding a single ROM is opened. {buf, name} */
export async function readBase(file, system) {
  if (NOT_PATCHABLE.test(file)) throw new PatchError("Disc images, archives and folders can't be patched here (only cartridge-style ROM files).");
  const st = await fs.stat(file);
  if (st.size > MAX_ROM) throw new PatchError("This file is too big to patch here.");
  let buf = await fs.readFile(file), name = path.basename(file);
  if (/\.zip$/i.test(file)) {
    const z = readZip(buf), inner = [...z.keys()].filter(n => !n.endsWith("/") && !/\.(txt|nfo|diz|jpg|png)$/i.test(n));
    if (inner.length !== 1) throw new PatchError("This zip holds more than one file: unzip the ROM to patch it.");
    buf = z.get(inner[0])(); name = path.basename(inner[0]);
    if (buf.length > MAX_ROM) throw new PatchError("This file is too big to patch here.");
  }
  if (isN64(system, name)) { buf = n64Normalize(buf); name = name.replace(/\.(n64|v64)$/i, ".z64"); }
  return { buf, name };
}

// ---------------------------------------------------------------- catalog
export async function loadCatalog(files) {
  const out = [];
  for (const f of files) {
    try {
      const j = JSON.parse(await fs.readFile(f, "utf8"));
      for (const e of Array.isArray(j.patches) ? j.patches : []) {
        if (!e || !e.id || !e.url || !/^[0-9a-f]{64}$/i.test(String(e.sha256 || "")) || !e.base) continue;
        out.push({ ...e, sha256: e.sha256.toLowerCase(), _from: path.basename(path.dirname(f)) === "patches" ? "yours" : "built-in" });
      }
    } catch {}
  }
  return out;
}
const eq = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const baseHit = (base, h) => !!h && (eq(base.sha1, h.sha1) || eq(base.md5, h.md5) || eq(base.crc32, h.crc32));
function catalogMatches(catalog, system, hashes, alt) {
  return catalog.filter(e => (!e.system || !system || e.system === system || String(system).startsWith(e.system)) && (baseHit(e.base, hashes) || baseHit(e.base, alt)))
    .map(e => ({ id: e.id, name: e.name, category: CATEGORIES[e.category] ? e.category : guessCategory(e.name), format: e.format || "", size: e.size || 0,
      page: e.page || "", author: e.author || "", license: e.license || "", note: e.note || "", from: e._from, exact: baseHit(e.base, hashes) }));
}

/** What the Patcher shows for a ROM: hashes (and the headerless ones for a headered SNES ROM) + catalog patches for it. */
export async function inspect({ romFile, system, catalog }) {
  const { buf, name } = await readBase(romFile, system);
  const hashes = romHashes(buf);
  const headered = isSnes(system, name) && snesHeadered(buf);
  const alt = headered ? romHashes(buf.subarray(512)) : null;
  return { name, hashes, snes: isSnes(system, name) ? { headered, headerless: alt } : null, online: catalogMatches(catalog, system, hashes, alt) };
}

// ---------------------------------------------------------------- applying
const CHECKED = new Set(["bps", "ups", "xdelta", "aps", "apsgba"]);         // formats that notice a wrong ROM
const wrongRom = e => /isn't the one|didn't come out right|too small|size\)/i.test(e.message);

/**
 * Applies a patch and saves the result in <rom folder>/patched/<category>/.
 * header: "auto" | "keep" | "remove" | "add" (SNES copier header). expect: catalog base hashes, to pick the right header.
 * Returns {file, name, category, hashes, header, reused, archipelago}.
 */
export async function applyToLibrary({ romFile, system, patch, patchName, category, label, header = "auto", expect = null }) {
  if (patch.length > MAX_PATCH) throw new PatchError("That patch file is too big.");
  const ext0 = path.extname(patchName).slice(1);
  let fmt = patchFormat(ext0, patch), ap = null;
  if (fmt === "zip") { ap = readArchipelago(patch); patch = ap.delta; fmt = "bsdiff"; }
  if (!["ips", "bps", "ups", "ppf", "xdelta", "aps", "apsgba", "bsdiff"].includes(fmt)) throw new PatchError("That isn't a patch file the hub knows (IPS, BPS, UPS, PPF, xdelta, APS, BSDiff or an Archipelago .ap* file).");
  const { buf, name } = await readBase(romFile, system);
  // The ROM as-is first; for SNES also without / with a 512-byte copier header.
  const tries = [];
  const snes = isSnes(system, name), headered = snes && snesHeadered(buf);
  const strip = () => buf.subarray(512), add = () => Buffer.concat([Buffer.alloc(512), buf]);
  if (!snes || header === "keep") tries.push(["as-is", buf]);
  else if (header === "remove") tries.push(["removed", headered ? strip() : buf]);
  else if (header === "add") tries.push(["added", headered ? buf : add()]);
  else {
    tries.push(["as-is", buf]);
    tries.push(headered ? ["removed", strip()] : ["added", add()]);
    // Patch formats with no checksum (IPS, PPF, BSDiff): only switch when the catalog says which one it wants,
    // or for Archipelago (always made for the headerless ROM).
    if (!CHECKED.has(fmt)) {
      if (ap && headered) tries.reverse();
      else if (expect) tries.sort((a, b) => baseHit(expect, romHashes(b[1])) - baseHit(expect, romHashes(a[1])));
      tries.length = 1;
    }
  }
  if (expect && !tries.some(([, b]) => baseHit(expect, romHashes(b)))) throw new PatchError("This ROM isn't the version the patch was made for (its checksums don't match the catalog). Nothing was saved.");
  let out = null, used = null, lastErr = null;
  for (const [how, b] of tries) {
    try { out = applyPatch(fmt, b, patch); used = how; break; }
    catch (e) { lastErr = e; if (!(e instanceof PatchError) || !wrongRom(e)) break; }
  }
  if (!out) throw lastErr || new PatchError("The patch didn't apply.");

  const cat = CATEGORIES[category] ? category : guessCategory(patchName + " " + (label || ""));
  const stem = path.basename(romFile).replace(/\.[^.]+$/, ""), ext = path.extname(name).slice(1) || "bin";
  const tag = safeName(label || path.basename(patchName, path.extname(patchName))) || "patched";
  const dir = path.join(path.dirname(romFile), "patched", cat);
  await fs.mkdir(dir, { recursive: true });
  const outSha = sha256(out);
  let file, reused = false;
  for (let n = 1; n < 50; n++) {
    file = path.join(dir, `${safeName(`${stem} [${tag}]${n > 1 ? ` (${n})` : ""}`)}.${ext}`);
    let have; try { have = await fs.readFile(file); } catch { break; }
    if (sha256(have) === outSha) { reused = true; break; }                    // same result as before
  }
  if (!reused) {
    await fs.writeFile(file + ".part", out);
    await fs.rename(file + ".part", file);
    if (sha256(await fs.readFile(file)) !== outSha) throw new PatchError("The patched file didn't save correctly (read-back check failed).");
  }
  // What each patched file is (kept beside them; dot-files aren't listed in the library).
  const idx = path.join(dir, ".retrohub-patched.json");
  let index = {}; try { index = JSON.parse(await fs.readFile(idx, "utf8")); } catch {}
  const bh = romHashes(buf);
  index[path.basename(file)] = { base: path.basename(romFile), baseCrc32: bh.crc32, baseSha1: bh.sha1, patch: patchName, format: fmt, header: used,
    sha1: romHashes(out).sha1, made: new Date().toISOString(), ...(ap ? { archipelago: { game: ap.game, player: ap.player } } : {}) };
  await fs.writeFile(idx, JSON.stringify(index, null, 2));
  return { file, name: path.basename(file), category: cat, hashes: romHashes(out), header: used, reused, archipelago: ap ? { game: ap.game, player: ap.player } : null };
}

/** A finished ROM made elsewhere (samus.link SMZ3, OoTMM...) saved under a base game's patched/<category>/. */
export async function importRom({ romFile, data, fileName, category = "randomizer", okExt }) {
  if (data.length > MAX_ROM) throw new PatchError("That file is too big.");
  if (data.length < 1024) throw new PatchError("That file is too small to be a ROM.");
  const ext = path.extname(fileName).slice(1).toLowerCase();
  if (!okExt(ext)) throw new PatchError(`A .${ext || "?"} file can't be played on this console.`);
  const cat = CATEGORIES[category] ? category : "randomizer";
  const dir = path.join(path.dirname(romFile), "patched", cat);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${safeName(path.basename(fileName, path.extname(fileName))) || "imported"}.${ext}`);
  try { await fs.access(file); if (sha256(await fs.readFile(file)) !== sha256(data)) throw new PatchError("A different file with that name is already there. Rename it first."); }
  catch (e) { if (e instanceof PatchError) throw e; await fs.writeFile(file, data); }
  return { file, name: path.basename(file), category: cat, hashes: romHashes(data) };
}

// ---------------------------------------------------------------- downloading a catalog patch
const HOSTS = new Set(["github.com", "raw.githubusercontent.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "codeload.github.com"]);
/** Downloads a catalog entry's patch (GitHub only, https, SHA-256 checked) into dir; reused when already there. */
export async function fetchCatalogPatch(entry, dir) {
  const fname = safeName(entry.file || decodeURIComponent(new URL(entry.url).pathname.split("/").pop() || "") || `${entry.id}.patch`);
  const dest = path.join(dir, fname);
  try { const have = await fs.readFile(dest); if (sha256(have) === entry.sha256) return { file: dest, data: have, cached: true }; } catch {}
  let url = new URL(entry.url);
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) throw new PatchError(`The hub only downloads patches from GitHub (this one points at ${url.hostname}).`);
    const r = await fetch(url, { redirect: "manual", headers: { "User-Agent": "RetroHub-Patcher" }, signal: AbortSignal.timeout(60000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), url); continue; }
    if (!r.ok) throw new PatchError(`Download failed (${r.status}).`);
    const limit = Math.min(MAX_PATCH, entry.size ? entry.size + 1 : MAX_PATCH);
    const chunks = []; let n = 0;
    for await (const c of r.body) { n += c.length; if (n > limit) throw new PatchError("The download is bigger than the catalog says. Nothing was saved."); chunks.push(c); }
    const data = Buffer.concat(chunks);
    if (sha256(data) !== entry.sha256) throw new PatchError("The downloaded file's SHA-256 doesn't match the catalog. Nothing was saved.");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(dest, data);
    return { file: dest, data, cached: false };
  }
  throw new PatchError("Too many redirects.");
}

export { PatchError };
