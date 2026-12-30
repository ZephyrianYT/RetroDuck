// Xbox 360 game identity: which game, which disc/release, which build, which title update.
//
// Used by the System Link room (core/net/syslink.mjs) to check that every PC runs the same game before Start.
// System Link only finds sessions of the same title, and two different builds of one game usually don't see each
// other (or desync), so the room compares these fields instead of hashing whole discs (7-8 GB over a network drive).
//
// Sources read (headers only, a few KB per game):
//   ISO (XDVDFS)  "MICROSOFT*XBOX*MEDIA" at sector 32 of the game partition; the partition starts at one of the byte
//                 offsets xenia's DiscImageDevice tries (0, 0xFB20, 0x20600, 0x2080000 XGD3, 0xFD90000 XGD2).
//                 Volume descriptor: root dir sector u32 LE @20, size u32 LE @24. Dir entry: left u16, right u16
//                 (in 4-byte units), sector u32, length u32, attributes u8 (0x10 = dir), name length u8, name.
//                 The game is <root>/default.xex.
//   XEX2          "XEX2", u32 BE header size @8 (= PE data offset), optional header count @20, then (key, value)
//                 pairs. Key 0x00040006 = execution info: media id, version, base version, title id (u32 BE),
//                 platform, executable type, disc number, disc count (u8).
//   STFS          "CON " / "LIVE" / "PIRS" packages (XBLA / Games on Demand / title updates): media id @0x354,
//                 version @0x358, base version @0x35C, title id @0x360 (u32 BE), content type @0x344,
//                 display name @0x411 (UTF-16 BE).
//   Title update  Xenia keeps installed title updates in <storage root>/content/<profile>/<TITLEID>/000B0000/
//                 (portable Windows builds: the storage root is the exe's folder).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SECTOR = 2048;
const PARTITIONS = [0x00000000, 0x0000FB20, 0x00020600, 0x02080000, 0x0FD90000];
const MAGIC = Buffer.from("MICROSOFT*XBOX*MEDIA");
const EXEC_INFO = 0x00040006;
const STFS_MAGIC = new Set(["CON ", "LIVE", "PIRS"]);
const hex8 = n => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
// Xbox version word: major 4 bits . minor 4 bits . build 16 bits . qfe 8 bits
export const verStr = v => `${(v >>> 28) & 0xF}.${(v >>> 24) & 0xF}.${(v >>> 8) & 0xFFFF}.${v & 0xFF}`;

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

function parseXex(buf) {
  if (buf.length < 24 || buf.toString("latin1", 0, 4) !== "XEX2") return null;
  const count = buf.readUInt32BE(20);
  for (let i = 0; i < count && 24 + i * 8 + 8 <= buf.length; i++) {
    const key = buf.readUInt32BE(24 + i * 8), val = buf.readUInt32BE(28 + i * 8);
    if (key !== EXEC_INFO || val + 24 > buf.length) continue;
    return {
      mediaId: hex8(buf.readUInt32BE(val)), version: verStr(buf.readUInt32BE(val + 4)), baseVersion: verStr(buf.readUInt32BE(val + 8)),
      titleId: hex8(buf.readUInt32BE(val + 12)), discNumber: buf[val + 18], discCount: buf[val + 19],
      // The executable's header (security info, imports, all optional headers) identifies the exact build.
      xexHash: crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16),
    };
  }
  return null;
}

async function readXexFile(fh, pos, size) {
  const head = await readAt(fh, pos, Math.min(size, 24));
  if (head.length < 24 || head.toString("latin1", 0, 4) !== "XEX2") return null;
  const hdrSize = head.readUInt32BE(8);
  return parseXex(await readAt(fh, pos, Math.min(size, Math.max(24, Math.min(hdrSize, 256 * 1024)))));
}

// Find a file in an XDVDFS directory table (a binary tree of entries).
function findEntry(dir, want) {
  const seen = new Set(), stack = [0];
  while (stack.length) {
    const ord = stack.pop();
    const p = ord * 4;
    if (seen.has(p) || p + 14 > dir.length) continue;
    seen.add(p);
    const left = dir.readUInt16LE(p), right = dir.readUInt16LE(p + 2);
    if (left === 0xFFFF && right === 0xFFFF) continue;      // padding
    const sector = dir.readUInt32LE(p + 4), length = dir.readUInt32LE(p + 8), attr = dir[p + 12], nlen = dir[p + 13];
    const name = dir.toString("latin1", p + 14, p + 14 + nlen);
    if (name.toLowerCase() === want && !(attr & 0x10)) return { sector, length };
    if (left && left !== 0xFFFF) stack.push(left);
    if (right && right !== 0xFFFF) stack.push(right);
  }
  return null;
}

async function readIso(fh, size) {
  for (const base of PARTITIONS) {
    const vd = await readAt(fh, base + 32 * SECTOR, 32);
    if (vd.length < 28 || !vd.subarray(0, 20).equals(MAGIC)) continue;
    const rootSector = vd.readUInt32LE(20), rootSize = vd.readUInt32LE(24);
    if (!rootSize || rootSize > 4 * 1024 * 1024) return { error: "The disc's file table looks damaged." };
    const dir = await readAt(fh, base + rootSector * SECTOR, rootSize);
    const e = findEntry(dir, "default.xex");
    if (!e) return { error: "No default.xex on this disc (not an Xbox 360 game disc?)." };
    const pos = base + e.sector * SECTOR;
    if (pos + 24 > size) return { error: "The disc image is cut short." };
    const x = await readXexFile(fh, pos, e.length);
    return x ? { kind: "iso", ...x } : { error: "default.xex on this disc couldn't be read." };
  }
  return { error: "Not a readable Xbox 360 disc image (no Xbox file system found: an encrypted/raw dump?)." };
}

function readStfs(buf) {
  if (buf.length < 0x500) return null;
  const name = buf.subarray(0x411, 0x411 + 256);
  let display = "";
  for (let i = 0; i + 1 < name.length; i += 2) { const c = name.readUInt16BE(i); if (!c) break; display += String.fromCharCode(c); }
  return { kind: "stfs", mediaId: hex8(buf.readUInt32BE(0x354)), version: verStr(buf.readUInt32BE(0x358)),
    baseVersion: verStr(buf.readUInt32BE(0x35C)), titleId: hex8(buf.readUInt32BE(0x360)), contentType: hex8(buf.readUInt32BE(0x344)),
    discNumber: 0, discCount: 0, display: display.replace(/[\x00-\x1f<>]/g, "").trim().slice(0, 80),
    xexHash: crypto.createHash("sha1").update(buf.subarray(0x22C, 0x400)).digest("hex").slice(0, 16) };
}

const cache = new Map();   // abs -> { key, id }

/** Identity of an Xbox 360 game file (.iso, .xex, or an STFS package). Never throws; { error } when unreadable. */
export async function readX360Identity(abs) {
  let st;
  try { st = await fs.promises.stat(abs); } catch { return { error: "The game file isn't there any more." }; }
  const key = `${st.size}:${st.mtimeMs}`;
  const c = cache.get(abs);
  if (c?.key === key) return c.id;
  let id;
  let fh;
  try {
    fh = await fs.promises.open(abs, "r");
    const head = await readAt(fh, 0, 0x1000);
    const magic = head.toString("latin1", 0, 4);
    if (magic === "XEX2") { const x = await readXexFile(fh, 0, st.size); id = x ? { kind: "xex", ...x } : { error: "This .xex couldn't be read." }; }
    else if (STFS_MAGIC.has(magic)) id = readStfs(head) || { error: "This package couldn't be read." };
    else id = await readIso(fh, st.size);
  } catch (e) {
    id = { error: `Couldn't read the game: ${e.code || e.message}` };
  } finally { await fh?.close().catch(() => {}); }
  if (cache.size > 500) cache.clear();
  cache.set(abs, { key, id });
  return id;
}

/** Title updates Xenia has installed for this title, in any of the given Xenia folders (newest version first). */
export async function installedTitleUpdates(xeniaDirs, titleId) {
  if (!/^[0-9A-F]{8}$/.test(String(titleId || ""))) return [];
  const out = [];
  for (const dir of xeniaDirs) {
    let profiles = [];
    try { profiles = await fs.promises.readdir(path.join(dir, "content"), { withFileTypes: true }); } catch { continue; }
    for (const p of profiles.filter(d => d.isDirectory())) {
      for (const tid of [titleId, titleId.toLowerCase()]) {
        const tuDir = path.join(dir, "content", p.name, tid, "000B0000");
        let files = [];
        try { files = await fs.promises.readdir(tuDir, { withFileTypes: true }); } catch { continue; }
        for (const f of files) {
          const abs = path.join(tuDir, f.name);
          let fh;
          try {
            fh = await fs.promises.open(abs, "r");
            const s = readStfs(await readAt(fh, 0, 0x1000));
            if (s && s.titleId === titleId) out.push({ version: s.version, file: f.name });
          } catch { /* a folder (extracted TU) or unreadable: skip */ } finally { await fh?.close().catch(() => {}); }
        }
        break;
      }
    }
  }
  const num = v => v.split(".").reduce((a, n) => a * 65536 + Number(n), 0);
  return out.sort((a, b) => num(b.version) - num(a.version));
}

/**
 * Compare a player's game with the host's. level: "ok" | "warn" (may not see each other / may desync) |
 * "block" (a different game: System Link can't work). diffs: plain-language lines for the room.
 */
/** 🤝 Fair play lock version (core/runner/adapters/fairplay.py VERSION): every PC of a System Link room must boot
 *  Xenia with the same lock (no patches/plugins), so a peer whose RetroDuck locks differently can't take a seat. */
export const FAIR_PLAY = 1;

export function compareIdentity(host, mine) {
  if (!host || !mine || mine.error || !mine.titleId) return { level: "block", diffs: [mine?.error || "This game couldn't be read."] };
  if (host.titleId !== mine.titleId) return { level: "block", diffs: [`A different game (title ID ${mine.titleId}, the host has ${host.titleId}).`] };
  if ((host.fair || 0) !== (mine.fair || 0)) return { level: "block", diffs: [`A different RetroDuck fair play lock (v${mine.fair || 0}, the host has v${host.fair || 0}). Update RetroDuck on both PCs so everyone plays without patches or cheats.`] };
  const diffs = [];
  if (host.mediaId && mine.mediaId && host.mediaId !== mine.mediaId) diffs.push(`Different release/region of the game (media ID ${mine.mediaId}, the host has ${host.mediaId}).`);
  if ((host.discNumber || 0) !== (mine.discNumber || 0) && host.discNumber && mine.discNumber) diffs.push(`Disc ${mine.discNumber}, the host is on disc ${host.discNumber}.`);
  if (host.version !== mine.version) diffs.push(`Different game build (version ${mine.version}, the host has ${host.version}).`);
  else if (host.xexHash && mine.xexHash && host.xexHash !== mine.xexHash) diffs.push("Same version number but a different executable (a modified or differently dumped copy).");
  const tuH = host.tu || "none", tuM = mine.tu || "none";
  if (tuH !== tuM) diffs.push(`Different title update (${tuM === "none" ? "none installed" : "TU " + tuM}; the host has ${tuH === "none" ? "none" : "TU " + tuH}).`);
  return { level: diffs.length ? "warn" : "ok", diffs };
}

/** Only the fields that go over the network, every value checked (they come from other hubs too). */
export function cleanIdentity(x) {
  if (!x || typeof x !== "object") return null;
  const h8 = v => (/^[0-9A-F]{8}$/i.test(String(v || "")) ? String(v).toUpperCase() : "");
  const ver = v => (/^\d{1,2}\.\d{1,2}\.\d{1,5}\.\d{1,3}$/.test(String(v || "")) ? String(v) : "");
  const titleId = h8(x.titleId);
  if (!titleId) return null;
  return { titleId, mediaId: h8(x.mediaId), version: ver(x.version), baseVersion: ver(x.baseVersion),
    discNumber: Math.max(0, Math.min(9, x.discNumber | 0)), discCount: Math.max(0, Math.min(9, x.discCount | 0)),
    xexHash: /^[0-9a-f]{16}$/.test(String(x.xexHash || "")) ? String(x.xexHash) : "", tu: ver(x.tu) || "",
    fair: Math.max(0, Math.min(99, x.fair | 0)) };
}
