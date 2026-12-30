// 🏆 High score boards (Pond event boards + Flock boards), local to this hub: cache/scores.json.
// A board is one exact ROM: (console, CRC32 of the file), so hacks, translations and bad dumps never share a board.
// Every entry today is typed in by the player ("manual") and is always UNVERIFIED; "verified" is reserved for scores
// RetroDuck reads itself (picked games, CRC-checked) and station runs, which come later. The two never mix: a board
// can hide unverified entries, and verified ones are flagged only by code paths that set them.
// Flock boards show you and mutual flockmates only. Flock lists live in each browser and reach the hub only while
// someone is online, so the hub keeps each account's last-sent list (ids only) to check "both added each other" later.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const CRC_RE = /^[0-9A-F]{8}$/;
const MAX_ENTRIES = 50000, RUNS_PER_BOARD = 25, PER_MINUTE = 8, MAX_SCORE = 1e12;

export function createScores({ cacheDir, log = console }) {
  const file = path.join(cacheDir, "scores.json");
  let st = { entries: [], flock: {} };
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    st = { entries: Array.isArray(j.entries) ? j.entries.slice(-MAX_ENTRIES) : [], flock: j.flock && typeof j.flock === "object" ? j.flock : {} };
  } catch {}
  let saveTimer = null;
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const tmp = `${file}.${process.pid}.tmp`;
      try { fs.writeFileSync(tmp, JSON.stringify(st)); fs.renameSync(tmp, file); }
      catch (e) { log.warn?.(`scores: couldn't save ${path.basename(file)}: ${e.message}`); }
    }, 1500);
  }

  // ---- flock lists (ids only, as the Flock List already sends them)
  function rememberFlock(key, ids) {
    const list = [...ids].slice(0, 200).sort();
    const prev = st.flock[key];
    if (prev && prev.length === list.length && prev.every((x, i) => x === list[i])) return;
    st.flock[key] = list; save();
  }
  const mutual = (a, b) => a === b || (!!st.flock[a]?.includes(b) && !!st.flock[b]?.includes(a));

  // ---- CRC32 of a library file, cached by path + size + time (streamed: CD images can be big)
  const crcCache = new Map();
  async function crcOf(f) {
    const s = await fs.promises.stat(f);
    const k = `${f}|${s.size}|${s.mtimeMs}`;
    if (crcCache.has(k)) return crcCache.get(k);
    let crc = 0;
    for await (const chunk of fs.createReadStream(f, { highWaterMark: 1 << 20 })) crc = zlib.crc32(chunk, crc);
    const hex = (crc >>> 0).toString(16).toUpperCase().padStart(8, "0");
    if (crcCache.size > 2000) crcCache.clear();
    crcCache.set(k, hex);
    return hex;
  }

  // ---- entries
  const recent = new Map();                 // account -> [times of the last submissions]
  function add({ acct, name, system, crc, title, score, source = "manual", verified = false }) {
    if (!CRC_RE.test(crc)) throw new Error("Unknown game.");
    const n = Number(score);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_SCORE) throw new Error("Type a whole number score.");
    const now = Date.now();
    const times = (recent.get(acct) || []).filter(t => now - t < 60e3);
    if (times.length >= PER_MINUTE) throw new Error("Too many scores in a minute: wait a moment.");
    times.push(now); recent.set(acct, times);
    const e = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), acct, name: String(name || "").slice(0, 40),
      system, crc, title: String(title || "").slice(0, 120), score: n, verified: !!verified, source, at: now };
    st.entries.push(e);
    // Keep each player's best plus their most recent runs per board, and the file bounded.
    const mine = st.entries.filter(x => x.acct === acct && x.system === system && x.crc === crc);
    if (mine.length > RUNS_PER_BOARD) {
      const best = mine.reduce((a, b) => (b.score > a.score ? b : a));
      const keep = new Set([best.id, ...mine.slice(-(RUNS_PER_BOARD - 1)).map(x => x.id)]);
      st.entries = st.entries.filter(x => !(x.acct === acct && x.system === system && x.crc === crc) || keep.has(x.id));
    }
    if (st.entries.length > MAX_ENTRIES) st.entries = st.entries.slice(-MAX_ENTRIES);
    save();
    return e;
  }

  // Personal bests: highest score per player, ties to whoever got it first. scope "flock" = viewer + mutual flockmates.
  function board({ system, crc, viewer, scope = "event", verifiedOnly = false, limit = 50 }) {
    const best = new Map();
    for (const e of st.entries) {
      if (e.system !== system || e.crc !== crc) continue;
      if (verifiedOnly && !e.verified) continue;
      if (scope === "flock" && !mutual(viewer, e.acct)) continue;
      const b = best.get(e.acct);
      if (!b || e.score > b.score || (e.score === b.score && e.at < b.at)) best.set(e.acct, e);
    }
    return [...best.values()].sort((a, b) => b.score - a.score || a.at - b.at).slice(0, limit)
      .map((e, i) => ({ rank: i + 1, name: e.name, score: e.score, at: e.at, verified: e.verified, source: e.source, me: e.acct === viewer }));
  }
  function myRuns({ system, crc, viewer, limit = 10 }) {
    return st.entries.filter(e => e.acct === viewer && e.system === system && e.crc === crc).slice(-limit).reverse()
      .map(e => ({ score: e.score, at: e.at, verified: e.verified, source: e.source }));
  }
  // Boards where you or a mutual flockmate has a score (for the Flock List's 🏆 Scores).
  function flockBoards(viewer) {
    const boards = new Map();
    for (const e of st.entries) {
      if (!mutual(viewer, e.acct)) continue;
      const k = e.system + "/" + e.crc;
      const b = boards.get(k) || { system: e.system, crc: e.crc, title: e.title, players: new Set(), top: null };
      b.players.add(e.acct);
      if (!b.top || e.score > b.top.score) b.top = e;
      boards.set(k, b);
    }
    return [...boards.values()].map(b => ({ system: b.system, crc: b.crc, title: b.title, players: b.players.size,
      top: { name: b.top.name, score: b.top.score, me: b.top.acct === viewer } })).sort((a, b) => a.title.localeCompare(b.title));
  }
  return { rememberFlock, crcOf, add, board, myRuns, flockBoards, CRC_RE };
}
