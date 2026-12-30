// Retro netplay hub server.
// - Local accounts: each browser holds its own Ed25519 key; the server only verifies a signed one-time
//   challenge and issues a session cookie. No passwords, no account database: nothing about accounts is stored.
// - Every host sets its own lobby password; guests must know it to join that lobby
// - Owner-only ROM library (ROMS_DIR): unlocked by ADMIN_KEYS (account IDs) or the ADMIN_PASSWORD unlock
// - EmulatorJS served locally; missing cores are fetched once from the official CDN and cached (CORES_CACHE)
// - Room signaling + live open-rooms list over WebSocket (/ws)
// - COOP/COEP/CORP headers so SharedArrayBuffer (threaded cores) works
import http from "node:http";
import net from "node:net";
import { pipeline } from "node:stream";
import https from "node:https";
import fs from "node:fs";
import { n64Id, findCheatFiles } from "./core/library/cheats.mjs";
import * as RomHack from "./core/library/romhack.mjs";
import * as Variants from "./core/library/variants.mjs";
import * as Patcher from "./core/library/patcher.mjs";
import * as Guard from "./core/net/localguard.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createNative, nativeSystems, emuDirOf } from "./core/streaming/native.mjs";
import { createStation } from "./core/streaming/station.mjs";
import * as Online from "./core/online/check.mjs";
import { gbaGame, findGbaBios } from "./core/streaming/gba.mjs";
import { createDiscovery, createMasterPool } from "./core/net/discovery.mjs";
import { createMomma } from "./core/net/momma.mjs";
import { createNodeAgent } from "./core/net/node-agent.mjs";
import { execFile } from "node:child_process";
import { createLink, sha1File, LINK_PORT, SEAT_BEAT_MS } from "./core/net/link.mjs";
import { createSyslinkRoutes } from "./core/net/syslink-routes.mjs";
import { createRetroAchievements } from "./core/net/retroachievements.mjs";
import { createCovers } from "./core/net/covers.mjs";
import { createScores } from "./core/net/scores.mjs";
import { createBezels } from "./core/net/bezels.mjs";
import { createStreamTools } from "./core/streaming/streamtools.mjs";
import { createQuickTunnel } from "./core/net/quicktunnel.mjs";
import { createLocalName } from "./core/net/localname.mjs";
import { createBox } from "./core/device/box.mjs";
import { createGetJob } from "./core/runner/getjob.mjs";
import { DESCRIPTOR_EXTS, isBios, switchExtra, partsIn, wiiuTitle, descriptorFiles, zipBundle, naomiSet, tpProfile, ps4Info } from "./core/library/rules.mjs";
import os from "node:os";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it. An empty or
// missing ROMS_DIR / EMULATORS_DIR then means those folders (set here, so every child process inherits them).
// Older installs and the dev copy are flat (everything in one folder): then this does nothing.
const LAYOUT_HOME = path.basename(ROOT).toLowerCase() === "app" && fs.existsSync(path.join(ROOT, "..", "roms")) ? path.dirname(ROOT) : "";
if (LAYOUT_HOME) for (const [k, d] of [["ROMS_DIR", "roms"], ["EMULATORS_DIR", "emulators"]]) if (!String(process.env[k] || "").trim()) process.env[k] = path.join(LAYOUT_HOME, d);
const PUBLIC_DIR = path.join(ROOT, "public");
const NATIVE_SYSTEMS = nativeSystems(path.dirname(fileURLToPath(import.meta.url)), process.env.EMULATORS_DIR);
const ROMS_DIR = path.resolve(process.env.ROMS_DIR || path.join(ROOT, "roms"));
const CORES_CACHE = path.resolve(process.env.CORES_CACHE || path.join(ROOT, "cache", "cores"));
const CACHE_DIR = path.dirname(CORES_CACHE);
// 🐣 Duckling: a second (third...) RetroDuck server started from this same folder, on its own port, for extra
// lobbies / stations. RH_INSTANCE=<name> makes this process one. It shares the library, the ROMs and the caches
// (covers, cores, sign-in key) with the main hub, but keeps its own run file (run/retro-hub.<name>.json, so stop.py
// and the RetroDuck window never mix the two up) and its own small state (cache/ducklings/<name>/: stream chat,
// overlay theme). The owner's library settings stay with the main hub: a duckling reads them and follows changes,
// but refuses to change them itself (two processes writing one file would undo each other's edits).
const DUCKLING = (() => {
  const raw = String(process.env.RH_INSTANCE ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(raw) || raw === "main") {
    console.error(`RH_INSTANCE ${JSON.stringify(process.env.RH_INSTANCE)} is not a usable duckling name: use 1-24 letters, digits or - (not "main").`);
    process.exit(2);
  }
  if (!process.env.PORT) {
    console.error(`Duckling "${raw}" needs its own port: set PORT (for example PORT=8081 RH_INSTANCE=${raw}).`);
    process.exit(2);
  }
  return raw;
})();
const STATE_DIR = DUCKLING ? path.join(CACHE_DIR, "ducklings", DUCKLING) : CACHE_DIR;
if (DUCKLING) { try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch (e) { console.warn(`Could not create ${STATE_DIR} (${e.code}); this duckling's stream chat and overlay theme won't be saved.`); } }
const overlayKey = Guard.overlayKeyStore(CACHE_DIR);
const dockKey = Guard.overlayKeyStore(CACHE_DIR, "dock.key");
// 🤖 Chat-bot link (GET /api/bot/seat): its OWN key (cache/bot.key). It only ever reads seat text, and it travels over
// the public address in a Nightbot / StreamElements command, so it must never be the overlay or dock key.
const botKey = Guard.overlayKeyStore(CACHE_DIR, "bot.key");
// 📡 Second-PC output (/overlay/live, 2026-12-06): OFF until the owner turns it on in the Studio. Its OWN read-only
// key (cache/live.key), accepted only from the networks the owner allowed (Guard.liveAllowed) and only on the read
// routes (the output page, the state stream, PNG/cover art, bezels): never the editor, the dock or any API.
// 📡 Broadcast feed (2026-12-06, later): a live page also gets the GAME VIDEO + sound over its own WebRTC peer, straight
// from this PC (the lobby page you host here, or the emulator window picked in the Studio), so the second PC needs no
// capture card. The hub only relays the connection setup, exactly like the local overlay's game feed.
const liveKey = Guard.overlayKeyStore(CACHE_DIR, "live.key");
const OV_LIVE_FILE = path.join(STATE_DIR, "overlay-live.json");
const OV_LIVE_MAX = 6;                                        // second-PC streams at once (of OV_MAX_STREAMS)
const OV_LIVE_VIDEO = 2;                                      // of those, with the game video (each one is an encode here)
let studioSrc = null;                                         // the Studio's src=1 stream: sends its picked window to live pages
let ovLive = (() => { try { const j = JSON.parse(fs.readFileSync(OV_LIVE_FILE, "utf8")); return { on: j.on === true, nets: { lan: j.nets?.lan !== false, vpn: j.nets?.vpn === true } }; }
  catch { return { on: false, nets: { lan: true, vpn: false } }; } })();
function saveOvLive() { try { fs.mkdirSync(path.dirname(OV_LIVE_FILE), { recursive: true }); fs.writeFileSync(OV_LIVE_FILE, JSON.stringify(ovLive)); } catch (e) { console.warn("second-PC setting not saved:", e.message); } }
// A request on the live side: turned on, an allowed network (this PC counts too), not this PC's own localhost overlay.
const liveReq = req => ovLive.on && Guard.liveAllowed(req, ovLive.nets);
// What the owner sees of a connected PC: the last part of its address only (the Studio panel can end up on stream).
const maskIp = a => { a = String(a || "").replace(/^::ffff:/, ""); return /^\d+(\.\d+){3}$/.test(a) ? "…" + a.slice(a.lastIndexOf(".")) : a.includes(":") ? "…:" + a.split(":").pop() : "?"; };
// 🔳 Streamer Mode join QR + 🎨 custom overlay layout (rebuilt 2026-11-30 after the 0.5.0 rollback).
let ovForceQr = false;                                        // Force QR (OBS dock / owner): show it even when full / started
const OV_CUSTOM_FILE = path.join(STATE_DIR, "overlay-custom.json");
const OV_ASSETS = path.join(STATE_DIR, "overlay-assets");     // slot_1.png .. slot_3.png (owner uploads, PNG only)
const OV_PNG_MAX = 2 * 1024 * 1024;
// Widget boxes on a 1920x1080 canvas (the overlay scales them to its own size).
const OV_WIDGETS = { qr: { x: 40, y: 760, w: 280, h: 280, on: true }, seats: { x: 1500, y: 40, w: 380, h: 320, on: true },
  inputs: { x: 40, y: 40, w: 560, h: 160, on: false }, game: { x: 0, y: 0, w: 1920, h: 1080, on: true } };
function cleanOvCustom(c, prev) {
  const num = (v, lo, hi, d) => Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d;
  const box = (b, d) => ({ x: num(b?.x, -1920, 3840, d.x), y: num(b?.y, -1080, 2160, d.y), w: num(b?.w, 20, 3840, d.w), h: num(b?.h, 20, 2160, d.h),
    on: typeof b?.on === "boolean" ? b.on : d.on });
  const widgets = {};
  for (const [k, d] of Object.entries(OV_WIDGETS)) widgets[k] = box(c?.widgets?.[k], d);
  const list = Array.isArray(c?.pngs) ? c.pngs : [];
  const pngs = [1, 2, 3].map(slot => {
    const p = list.find(x => x && x.slot === slot) || {};
    const old = (Array.isArray(prev?.pngs) ? prev.pngs : []).find(x => x && x.slot === slot);
    // v = the upload's version: only the server sets it (0 = no picture in that slot)
    const v = num(old?.v, 0, 1e15, 0) && fs.existsSync(path.join(OV_ASSETS, `slot_${slot}.png`)) ? num(old.v, 0, 1e15, 0) : 0;
    return { slot, ...box(p, { x: 120 * slot, y: 120 * slot, w: 400, h: 300, on: true }), opacity: num(p.opacity, 0, 100, 100), z: num(p.z, -1, 9, 1), v };
  });
  // 🌐 up to 3 web layers (an alerts box, an event list, a chat widget...): a public https page drawn in a frame
  const wl = Array.isArray(c?.webs) ? c.webs : [];
  const webs = [1, 2, 3].map(slot => {
    const p = wl.find(x => x && x.slot === slot) || {};
    return { slot, url: ovWebUrl(p.url), ...box(p, { x: 1460, y: 400 + 200 * (slot - 1), w: 420, h: 180, on: true }),
      opacity: num(p.opacity, 0, 100, 100), z: num(p.z, -1, 9, 2), kind: OV_WEB_KINDS.includes(p.kind) ? p.kind : "widget",
      label: typeof p.label === "string" ? p.label.replace(/[^\p{L}\p{N} &'!?.,:()-]/gu, "").slice(0, 40) : "" };
  });
  // schemaVersion: the layout format; an older file (no version, missing fields) is rebuilt with defaults by the
  // clean* functions above, never refused. onboarded: the Studio's first-run wizard was finished (or skipped).
  return { schemaVersion: OV_SCHEMA, onboarded: c?.onboarded === true, widgets, pngs, webs, studio: cleanStudio(c?.studio) };
}
const OV_SCHEMA = "0.5.6";
// 🎬 Overlay Studio (/overlay/studio, 2026-12-06): look + 2 camera frames. Names and colors only (each checked), so
// nothing from here can become markup or a URL. Camera device ids stay in the browser (they're per-browser anyway).
const OV_WEB_KINDS = ["widget", "alerts", "events", "chat"];
const ST_THEMES = ["classic", "arcade-crt", "glass", "cyber", "broadcast"];
const ST_FONTS = ["theme", "bahnschrift", "pixel", "rajdhani", "mono", "inter", "custom"];
const ST_SHAPES = ["16:9", "4:3", "1:1", "circle"];
const ST_BORDERS = ["none", "solid", "neon", "gradient", "crt"];
function cleanStudio(s) {
  const num = (v, lo, hi, d) => Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d;
  const hex = (v, d) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d;
  const pick = (v, list, d) => list.includes(v) ? v : d;
  const cl = Array.isArray(s?.cams) ? s.cams : [];
  const cams = [1, 2].map(slot => {
    const p = cl.find(x => x && x.slot === slot) || {};
    return { slot, on: typeof p.on === "boolean" ? p.on : slot === 1,
      x: num(p.x, -1920, 3840, slot === 1 ? 40 : 420), y: num(p.y, -1080, 2160, 820), w: num(p.w, 40, 3840, 360), h: num(p.h, 40, 2160, 202),
      shape: pick(p.shape, ST_SHAPES, "16:9"), border: pick(p.border, ST_BORDERS, "neon"), bw: num(p.bw, 0, 24, 3),
      radius: num(p.radius, 0, 200, 14), glow: num(p.glow, 0, 60, 18), mirror: p.mirror === true };
  });
  return {
    theme: pick(s?.theme, ST_THEMES, "classic"), font: pick(s?.font, ST_FONTS, "theme"),
    fontCustom: typeof s?.fontCustom === "string" && /^[A-Za-z0-9 ,'-]{1,80}$/.test(s.fontCustom) ? s.fontCustom : "",
    accent: hex(s?.accent, "#ffd60a"), text: hex(s?.text, "#f3f4f6"), surface: hex(s?.surface, "#0f1219"), line: hex(s?.line, "#ffffff"),
    bgAlpha: num(s?.bgAlpha, 0, 100, 80), useLook: s?.useLook === true,                     // useLook: restyle the HUD too
    game: pick(s?.game, ["hub", "window", "none"], "hub"), cams, hud: cleanHud(s?.hud),
    offline: pick(s?.offline, ["hide", "badge"], "hide"),        // 📡 a second PC while the hub is unreachable: see-through, or a "be right back" badge
  };
}
// 🎬 The Studio's scene: one of 5 ready scenes (the old OBS dialog's presets) or "custom" (the free boxes), plus the
// overlay options that go into the HUD frame's URL. Fixed lists and true/false only.
const ST_SCENES = ["night", "shuffle", "speedrun", "chaos", "projector", "custom"];
const ST_LAYOUTS = ["corner", "bar", "frame", "game", "vertical", "projector"];
function cleanHud(h) {
  const pick = (v, list, d) => list.includes(v) ? v : d;
  const b = (k, d) => typeof h?.[k] === "boolean" ? h[k] : d;
  return { scene: pick(h?.scene, ST_SCENES, "night"), layout: pick(h?.layout, ST_LAYOUTS, "corner"), pos: pick(h?.pos, ["tl", "tr", "bl", "br"], "tl"),
    aspect: pick(h?.aspect, ["4:3", "16:9"], "4:3"), look: pick(h?.look, ["", "sharp", "crt"], ""),
    cam: b("cam", true), chat: b("chat", true), queue: b("queue", true), toasts: b("toasts", true), clock: b("clock", true), chatbox: b("chatbox", true),
    inputs: b("inputs", false), code: b("code", false), mute: b("mute", false), audio: b("audio", true), bezel: b("bezel", true), theme: b("theme", true),
    qr: b("qr", true), pads: b("pads", false), gpv: b("gpv", false),
    // 🎬 scene director: lobby card (big QR, Up next, seats) -> "Loading <game>" -> this scene in game -> intermission.
    // grace = seconds of real game frames before the game scene; gameQr = the QR in game (small badge / hidden / as set);
    // crt = a CRT/glass frame around the game when there's no bezel for it.
    director: b("director", false), grace: Number.isInteger(h?.grace) && h.grace >= 0 && h.grace <= 10 ? h.grace : 3,
    gameQr: pick(h?.gameQr, ["badge", "hide", "keep"], "badge"), crt: b("crt", true),
    // 🔳 join QR (0.5.6): lobby = only before the game starts; persist = also in game as a compact badge (hidden when
    // every seat is taken). Corner, or "custom" = qrX/qrY on the 1920x1080 canvas; size in px there (110 = phones can
    // still scan it from a stream).
    qrMode: pick(h?.qrMode, ["lobby", "persist"], "lobby"), qrCorner: pick(h?.qrCorner, ["tl", "tr", "bl", "br", "custom"], "bl"),
    qrSize: Number.isFinite(Number(h?.qrSize)) && h.qrSize !== null ? Math.min(420, Math.max(110, Math.round(Number(h.qrSize)))) : 220,
    qrX: Number.isFinite(Number(h?.qrX)) && h.qrX !== null ? Math.min(1810, Math.max(0, Math.round(Number(h.qrX)))) : 40,
    qrY: Number.isFinite(Number(h?.qrY)) && h.qrY !== null ? Math.min(970, Math.max(0, Math.round(Number(h.qrY)))) : 760 };
}
// 💾 Saved customs: named copies of the whole layout (boxes, widgets, look, scene), owner only, at most 12.
const OV_SAVED_FILE = path.join(STATE_DIR, "overlay-saved.json");
const OV_SAVED_MAX = 12;
const cleanSavedName = v => typeof v === "string" ? v.replace(/[^\p{L}\p{N} &'!?.,:()#-]/gu, "").trim().slice(0, 30) : "";
let ovSaved = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(OV_SAVED_FILE, "utf8"));
    return (Array.isArray(raw) ? raw : []).slice(0, OV_SAVED_MAX).map(x => ({ id: /^[A-Za-z0-9_-]{6,24}$/.test(x?.id) ? x.id : crypto.randomBytes(6).toString("base64url"),
      name: cleanSavedName(x?.name) || "My layout", at: Number(x?.at) || 0, layout: x?.layout })).filter(x => x.layout);
  } catch { return []; }
})();
function saveOvSaved() {
  try { fs.mkdirSync(path.dirname(OV_SAVED_FILE), { recursive: true }); fs.writeFileSync(OV_SAVED_FILE, JSON.stringify(ovSaved, null, 1)); } catch (e) { console.warn("saved overlay layouts not saved:", e.message); }
}
// A web layer's address: https only, no user:password, a real public host name (no IPs, localhost or home-network
// names, so a layer can never point back at this PC, the hub or a router). Anything else is dropped ("").
function ovWebUrl(v) {
  if (typeof v !== "string" || !v.trim() || v.length > 1000) return "";
  let u; try { u = new URL(v.trim()); } catch { return ""; }
  const h = u.hostname.toLowerCase().replace(/\.+$/, "");   // "localhost." (trailing dot) is still localhost
  if (u.protocol !== "https:" || u.username || u.password || !h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")
    || /(^|\.)(localhost|local|lan|home|internal|intranet|corp|home\.arpa|localdomain)$/.test(h)) return "";
  return u.href;
}
// The frame-src origins the overlay page may load (the web layers that are on).
const ovWebOrigins = () => [...new Set((ovCustom.webs || []).filter(w => w.on && w.url).map(w => new URL(w.url).origin))];
let ovCustom = (() => { try { const raw = JSON.parse(fs.readFileSync(OV_CUSTOM_FILE, "utf8")); return cleanOvCustom(raw, raw); } catch { return cleanOvCustom(null, null); } })();
function saveOvCustom() {
  try { fs.mkdirSync(path.dirname(OV_CUSTOM_FILE), { recursive: true }); fs.writeFileSync(OV_CUSTOM_FILE, JSON.stringify(ovCustom, null, 1)); } catch (e) { console.warn("overlay layout not saved:", e.message); }
}
// A real PNG: the signature, an IHDR first, and a sane size (no SVG / HTML / huge images posing as PNG).
function pngOk(b) {
  if (!Buffer.isBuffer(b) || b.length < 33) return false;
  if (!b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return false;
  if (b.toString("latin1", 12, 16) !== "IHDR") return false;
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  return w >= 1 && h >= 1 && w <= 4096 && h <= 4096;
}
// The raw body up to `limit` bytes, or null when bigger (read to the end, so the 413 answer still reaches the sender).
function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0, big = false; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) big = true; else chunks.push(c); });
    req.on("end", () => resolve(big ? null : Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
// The join link a stream shows / a chat bot posts: the hub's PUBLIC address only (never a LAN IP), + sit=1.
function streamOrigin() { try { const u = new URL(publicUrlNow() || ""); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } }
// 🔳 Setup wizard: is the join QR reachable from a phone on mobile data? Asks the hub's own public address for
// /api/instance (no redirects, small answer only) and checks it's this very hub. Cached 15 s per address.
let ovReachCache = { at: 0, origin: "", out: null };
async function ovReach() {
  const origin = streamOrigin();
  if (!origin) return { mode: "local", verified: false, why: "No public address: the QR appears once 🌍 Internet link (or PUBLIC_URL) is on." };
  const source = PUBLIC_URL ? "public-url" : "tunnel";
  if (ovReachCache.origin === origin && Date.now() - ovReachCache.at < 15000) return ovReachCache.out;
  let verified = false, why = "";
  try {
    const r = await fetch(origin + "/api/instance", { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(6000) });
    const txt = r.ok ? (await r.text()).slice(0, 4096) : "";
    let j = null; try { j = JSON.parse(txt); } catch {}
    verified = j?.instance === INSTANCE_ID;
    why = verified ? "" : r.ok ? "That address answers, but it isn't this RetroDuck." : `That address answered ${r.status}.`;
  } catch (e) { why = e?.name === "TimeoutError" ? "No answer from the public address (6 s)." : "Couldn't reach the public address."; }
  const out = { mode: "public", source, origin, verified, why, sample: `${origin}/?join=CODE&sit=1` };
  ovReachCache = { at: Date.now(), origin, out };
  return out;
}
function streamJoinUrl(r) { const o = streamOrigin(); return o && r?.code ? `${o}/?join=${encodeURIComponent(r.code)}&sit=1` : null; }
function openSeats(r) {
  const out = [];
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (![...r.clients.values()].some(c => c.slot === slot) && !r.reserved.has(slot)) out.push(slot);
  return out;
}
// The overlay's QR state. The link goes only to overlays that asked for the QR (qr=1).
function ovQr(r, wantQr) {
  return { total: MAX_PLAYERS, open: openSeats(r).length, started: r.phase !== "lobby", force: ovForceQr, url: wantQr ? streamJoinUrl(r) : null };
}
function ovChanged() { for (const st of overlayStreams) st.last = ""; overlayPush(); }
// 🤖 What the chat bot says about the streamer's lobby (plain text, under 400 characters for chat).
function botSeatText() {
  const r = overlayRoom(null);
  if (!r || !overlayHostHere(r)) return "No game is loaded in RetroDuck right now!";
  const game = String(r.game || "the game").replace(/[\u0000-\u001f]/g, "").replace(/\.[^.\s]{1,5}$/, "").slice(0, 80) || "the game";
  const url = streamJoinUrl(r), open = openSeats(r).map(x => "P" + (x + 1));
  if (!open.length) return `All ${MAX_PLAYERS} seats in ${game} are full${isStreamer(r) ? `: join the line${url ? " at " + url : ""}` : ", watch for a free one"}!`.slice(0, 380);
  const list = open.length === 1 ? open[0] : open.slice(0, -1).join(", ") + " & " + open[open.length - 1];
  return `${list} seat${open.length === 1 ? " is" : "s are"} OPEN in ${game}! ${url ? "Jump in on phone or PC: " + url : "Ask the streamer for the link."}`.slice(0, 380);
}
const botCalls = new Map();                                   // ip -> call times in the last minute
function botLimited(ip) {
  const now = Date.now(), list = (botCalls.get(ip) || []).filter(t => now - t < 60000);
  list.push(now); botCalls.set(ip, list);
  if (botCalls.size > 2000) for (const [k, v] of botCalls) if (!v.some(t => now - t < 60000)) botCalls.delete(k);
  return list.length > 30;
}    // 🎛 OBS control dock (cache/dock.key): separate, it can act   // 📺 secret in the OBS overlay URL (cache/overlay.key)      // cache/ (Docker: /cache): covers and RetroAchievements lists live here too
const PORT = Number(process.env.PORT || 8080);
// 📦 Box settings (Wi-Fi, Bluetooth pads, storage, power) for a RetroDuck appliance: only with RD_BOX=1 on Linux.
const box = createBox({ romsDir: ROMS_DIR, port: PORT, stateDir: STATE_DIR });
// Default: every address, IPv4 and IPv6 ("::" is dual-stack). Browsers open "localhost" on IPv6 (::1) first
// (Firefox always, Chrome/Edge on Windows), so a hub listening on IPv4 only lets any other program that holds
// [::1]:PORT answer instead of it: that is the 0.3.3 report, where another web server showing freej2me-web
// took over http://localhost:8080. HOST=0.0.0.0 still means IPv4 only, for setups that want it.
const HOST = process.env.HOST || "::";
// Random per run: the start-up self-check (verifyLocalhost) asks every loopback address for it, so it knows
// the answer came from this process and not from another program on the same port.
const INSTANCE_ID = crypto.randomBytes(12).toString("hex");
const MAX_PLAYERS = Math.min(4, Math.max(2, Number(process.env.MAX_PLAYERS || 4)));
const LIBRARY_ACCESS = process.env.LIBRARY_ACCESS === "all" ? "all" : "admin";
// How many proxies stand in front of the hub (0 = none, 1 = the usual tunnel or reverse proxy). See clientIp().
const TRUST_PROXY = /^[1-5]$/.test(process.env.TRUST_PROXY || "") ? Number(process.env.TRUST_PROXY) : 0;
// Public address of this hub (e.g. a Cloudflare tunnel). Invite links use it, so a host who opened the hub
// on localhost still copies a link that works for friends. Only a plain https?://host[:port] origin is accepted.
// A duckling reads RH_PUBLIC_URL instead: PUBLIC_URL in .env is the main hub's address, and invites from a duckling
// that point at the main hub would send friends to the wrong lobby list.
const PUBLIC_URL = (() => {
  const raw = String((DUCKLING ? process.env.RH_PUBLIC_URL : process.env.PUBLIC_URL) || "").trim();
  if (!raw) return "";
  try { const u = new URL(raw); if (u.protocol === "https:" || u.protocol === "http:") return u.origin; } catch {}
  console.warn(`PUBLIC_URL ${JSON.stringify(raw)} is not an http(s) address; ignoring it.`);
  return "";
})();
const EJS_VERSION = "4.2.3";
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const CTRL_RE = /[\x00-\x1f<>]/g;

// ---------------------------------------------------------------- auth
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || "";   // optional server-wide access code
// Placeholder passwords from old examples count as unset, so a copied sample config never opens the library.
const WEAK_ADMIN = new Set(["change-me", "change-me-owner", "changeme", "owner", "password", "admin"]);
const ADMIN_PASSWORD = (() => {
  const p = process.env.ADMIN_PASSWORD || "";
  if (p && (WEAK_ADMIN.has(p.toLowerCase()) || p.length < 8)) {
    console.warn("ADMIN_PASSWORD is a placeholder or shorter than 8 characters; ignoring it. Set a real one in .env.");
    return "";
  }
  return p;
})();
// 🔑 Owners: account IDs (16 hex, dashes OK) or, stronger, full account keys (43 characters, pins that exact key).
const ADMIN_LIST = (process.env.ADMIN_KEYS || "").split(",").map(s => s.trim()).filter(Boolean);
const ADMIN_PUBS = new Set(ADMIN_LIST.filter(s => /^[A-Za-z0-9_-]{43}$/.test(s)));
const ADMIN_KEYS = new Set(ADMIN_LIST.filter(s => !ADMIN_PUBS.has(s)).map(s => s.replace(/-/g, "").toUpperCase()));
// 📥 One-time owner link from the installer (launch.py --setup): opened on this computer, it makes that signed-in
// account the owner for this session, like the owner password does. Once, within 30 minutes of start, only while no
// owner key is set, only from this computer (loopback + localhost Host + same origin + custom header).
let OWNER_CLAIM = /^[A-Za-z0-9_-]{24,64}$/.test(process.env.RD_OWNER_CLAIM || "") && !ADMIN_KEYS.size && !ADMIN_PUBS.size ? process.env.RD_OWNER_CLAIM : "";
const OWNER_CLAIM_UNTIL = Date.now() + 30 * 60e3;
delete process.env.RD_OWNER_CLAIM;    // not passed on to emulators, apps or ducklings
if (!ADMIN_PASSWORD && !ADMIN_KEYS.size && !ADMIN_PUBS.size) console.warn("Neither ADMIN_KEYS nor ADMIN_PASSWORD is set; nobody can use the server ROM library.");
// Cookie signing key: SESSION_SECRET, else a random key kept next to the core cache so sessions survive restarts
// (a host mid-game would otherwise be sent back to the account page).
function loadSecret() {
  if (process.env.SESSION_SECRET) return crypto.createHash("sha256").update(process.env.SESSION_SECRET).digest();
  const file = path.join(path.dirname(CORES_CACHE), "session.key");
  try { const k = fs.readFileSync(file); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  // "wx": if a duckling starting at the same moment saved its key first, use that one (one key = one sign-in for all).
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, k, { mode: 0o600, flag: "wx" }); }
  catch (e) {
    if (e.code === "EEXIST") { try { const theirs = fs.readFileSync(file); if (theirs.length === 32) return theirs; } catch {} }
    console.warn(`Could not save ${file} (${e.code}); everyone will be signed out when the server restarts.`);
  }
  return k;
}
const SECRET = loadSecret();
const SESSION_DAYS = 30;

// Constant-time compare of a submitted secret with the configured one. Nothing is stored: both sides go through
// scrypt under a random per-process salt (a slow password hash, so guesses stay expensive). The configured
// side is hashed once and cached; attempts are also rate-limited per IP.
const CMP_SALT = crypto.randomBytes(16);
const slowHash = s => crypto.scryptSync(String(s), CMP_SALT, 32);
const expectedHash = new Map();
const same = (a, b) => {
  if (b === "" || b == null) return false;
  let want = expectedHash.get(b);
  if (!want) { want = slowHash(b); expectedHash.set(b, want); }
  return crypto.timingSafeEqual(slowHash(a), want);
};
const sign = data => crypto.createHmac("sha256", SECRET).update(data).digest("base64url");

// 🎟 Guest pass (Concept #5): a one-tap visitor from an invite link. Their key lives only in that browser tab, and
// the hub stores nothing for them either: the cookie ends when the browser closes (no Max-Age) and is dead after 8 h.
const GUEST_MS = 8 * 3600e3;
function makeToken(name, role, id, guest = false) {
  const body = Buffer.from(JSON.stringify({ n: name, r: role, k: id, e: Date.now() + (guest ? GUEST_MS : SESSION_DAYS * 864e5), ...(guest ? { g: 1 } : {}) })).toString("base64url");
  return body + "." + sign(body);
}
const setSession = (req, res, name, role, id, guest = false) => res.setHeader("Set-Cookie",
  `hub=${makeToken(name, role, id, guest)}; Path=/; HttpOnly; SameSite=Lax${guest ? "" : `; Max-Age=${SESSION_DAYS * 86400}`}${isHttps(req) ? "; Secure" : ""}`);

// One-time challenges for the key handshake: nonce -> expiry
const challenges = new Map();
const CHALLENGE_MS = 120e3;
function newChallenge() {
  if (challenges.size > 5000) { const now = Date.now(); for (const [k, v] of challenges) if (v < now) challenges.delete(k); }
  if (challenges.size > 5000) return null;
  const nonce = crypto.randomBytes(24).toString("base64url");
  challenges.set(nonce, Date.now() + CHALLENGE_MS);
  return nonce;
}
const B64U = /^[A-Za-z0-9_-]+$/;
// Accounts are Ed25519 keys (tweetnacl in the browser, so it also works over plain-HTTP LAN addresses).
// Account ID = first 16 hex chars of SHA-512 over the raw public key, shown to users as ABCD-EF01-2345-6789.
const accountId = pubBytes => crypto.createHash("sha512").update(pubBytes).digest("hex").slice(0, 16).toUpperCase();
function verifyHello(body) {
  const { pub, nonce, sig } = body || {};
  if (typeof pub !== "string" || pub.length !== 43 || !B64U.test(pub)) return null;
  if (typeof nonce !== "string" || typeof sig !== "string" || sig.length !== 86 || !B64U.test(sig)) return null;
  const exp = challenges.get(nonce);
  challenges.delete(nonce);
  if (!exp || exp < Date.now()) return null;
  try {
    const key = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pub }, format: "jwk" });
    const ok = crypto.verify(null, Buffer.from(`retro-hub-login\n${nonce}`), key, Buffer.from(sig, "base64url"));
    return ok ? accountId(Buffer.from(pub, "base64url")) : null;
  } catch { return null; }
}
function readSession(req) {
  const m = /(?:^|;\s*)hub=([^;]+)/.exec(req.headers.cookie || "");
  if (!m) return null;
  const [body, mac] = m[1].split(".");
  if (!body || !mac) return null;
  const expect = sign(body);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString());
    return s.e > Date.now() && s.k ? { name: s.n, role: s.r, id: s.k, ...(s.g ? { guest: true } : {}) } : null;
  } catch { return null; }
}
const canLibrary = s => !!s && (s.role === "admin" || LIBRARY_ACCESS === "all");
// Behind a proxy every visitor arrives from the proxy's address, so rate limits would lump everyone together.
// Forwarded headers are trusted with TRUST_PROXY=1, or automatically when the proxy runs on this same computer
// (loopback peer: a local cloudflared / Caddy / nginx). Each proxy ADDS the address it saw at the END of
// X-Forwarded-For; everything before that is whatever the visitor typed. So the address is counted from the end
// (TRUST_PROXY=2 for two proxies in a row), and CF-Connecting-IP only counts when there is no X-Forwarded-For.
// A dual-stack socket reports IPv4 clients as ::ffff:1.2.3.4; everything here (rate limits, nearby hubs, link
// cable) keys on the plain IPv4 form.
const peerAddr = req => String(req.socket.remoteAddress || "").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
function clientIp(req) {
  const peer = peerAddr(req);
  const hops = TRUST_PROXY || (isLoopback(req) ? 1 : 0);
  if (!hops) return peer;
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean);
  const ip = xff.length ? xff[Math.max(0, xff.length - hops)] : String(req.headers["cf-connecting-ip"] || "").trim();
  return net.isIP(ip) ? ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "") : peer;
}
const isHttps = req => !!req.socket.encrypted || String(req.headers["x-forwarded-proto"] || "").startsWith("https");

const failures = new Map(); // ip -> { n, until }
const rateLimited = ip => { const f = failures.get(ip); return !!f && f.n >= 10 && f.until > Date.now(); };
function noteFailure(ip) {
  const f = failures.get(ip);
  if (!f || f.until < Date.now()) failures.set(ip, { n: 1, until: Date.now() + 15 * 60e3 });
  else f.n++;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of failures) if (v.until < now) failures.delete(k); }, 60e3).unref();

// ---------------------------------------------------------------- systems
// EmulatorJS system ids; recognised by folder name first, then by unambiguous extension.
// Browser (EmulatorJS) consoles: core/browser-systems.json (the RetroDuck window reads it too).
// Lookup tables keyed by values from requests and lobby messages have no prototype, so names like "constructor" or
// "__proto__" are simply not found (before, a lobby host could set system "constructor" and crash the hub).
const SYSTEMS = Object.assign(Object.create(null), JSON.parse(fs.readFileSync(path.join(ROOT, "core", "browser-systems.json"), "utf8")).systems);

// Native emulators and PC games (core/runner/catalog.json + emulators/apps.json, run by apps.py): they run on the
// host's computer, not in the browser. A built-in EmulatorJS console with the same id is never replaced.
for (const [id, s] of Object.entries(NATIVE_SYSTEMS)) if (!SYSTEMS[id]) SYSTEMS[id] = { label: s.label, ext: s.ext, dirs: s.dirs, native: true, ...(s.raOf ? { raOf: s.raOf } : {}), ...(s.folderOnly ? { folderOnly: true } : {}) };
const native = createNative({ root: ROOT, emulatorsDir: process.env.EMULATORS_DIR });
// 📥 Setup downloads (emulators from their official sites, free games, free BIOS replacements): owner on this PC only.
const getJob = createGetJob({ root: ROOT, emulatorsDir: emuDirOf(ROOT, process.env.EMULATORS_DIR), romsDir: ROMS_DIR, cacheDir: CACHE_DIR, findPython: native.findPython,
  onDone: ok => { if (ok.length) { invalidateLibrary(); refreshLibrary(); } } });
// 🖥 Station controllers (stations.py): only on a duckling started as a station. Reads and clears RH_STATION_*
// before any emulator is started, so no child process inherits the station secrets.
const station = createStation({ duckling: DUCKLING, port: PORT });
// 🌍 Internet link switched on from the hub page (0.4.4.4): its address is used in invite links while it runs.
// A PUBLIC_URL from .env / launch.py --tunnel always wins (that hub is already public).
let livePublicUrl = "";
const quickTunnel = createQuickTunnel({ root: ROOT, port: PORT, onUrl: u => { livePublicUrl = u; } });
const publicUrlNow = () => PUBLIC_URL || livePublicUrl;
let deepScanBusy = false;     // 🔍 "Deep scan" for emulators: one at a time
// Folder names each built-in emulator is found in (emulators/<folder>/), so "Check for Emus" can spot unknown folders.
const NATIVE_FOLDERS = (() => {
  try {
    const cat = JSON.parse(fs.readFileSync(path.join(ROOT, "core", "runner", "catalog.json"), "utf8"));
    return Object.fromEntries(Object.entries(cat.emulators || {}).map(([id, e]) => [id, e.folders || [id]]));
  } catch { return {}; }
})();
const LOCAL_ONLY = "Library folders can only be changed by the owner, from a browser on the hub's own computer.";
const ONLINE_LOCAL = "Online services are set up on the hub's own computer: only the owner can do it, from a browser on that computer.";
const COOP_LOCAL = "Co-op ROM hacks play in Project64 on the hub's computer: only the owner can set them up, from a browser on that computer.";
const COOP_FILE = path.join(ROOT, "core", "coop-hacks.json");
const VARIANTS_DIR = path.join(CACHE_DIR, "variants");      // 🧩 patched copies (core/library/variants.mjs); safe to delete
const PATCHES_DIR = path.join(ROOT, "patches");
const PATCH_CATALOGS = [path.join(ROOT, "core", "patch-catalog.json"), path.join(ROOT, "patches", "catalog.json")];   // 🩹 built-in + the owner's own       // the owner's patch files (never shipped, kept by the updater)
const isNativeSys = id => !!SYSTEMS[id]?.native;
// Taken by any console whose folder they're in (they say nothing about the console themselves).
const AMBIGUOUS = ["zip", "7z", "bin", "iso", "img"];
// Disc descriptors: several consoles use them, so only the folder decides (a stray .cue is never guessed as PS1).
const FOLDER_ONLY = new Set(["cue", "ccd", "m3u"]);
const norm = s => s.toLowerCase().replace(/[\s_.-]/g, "");
const EXT_TO_SYS = Object.create(null), DIR_TO_SYS = Object.create(null);
const FOLDER_EXTS = new Set();     // 🕹 extensions of "folderOnly" consoles (RetroArch DOS, MSX...): listed only from their folders
for (const [id, s] of Object.entries(SYSTEMS)) {
  if (s.folderOnly) { for (const e of s.ext) FOLDER_EXTS.add(e); for (const d of s.dirs) DIR_TO_SYS[norm(d)] = id; continue; }
  // First console wins an extension: built-in browser consoles come first, so a native alternative for the same
  // files (melonDS for .nds) only takes games from its own folders (dirs / library folder), never all of them.
  for (const e of s.ext) if (!EXT_TO_SYS[e] && !FOLDER_ONLY.has(e)) EXT_TO_SYS[e] = id;
  for (const d of s.dirs) DIR_TO_SYS[norm(d)] = id;
}
const ROM_EXTS = new Set([...Object.keys(EXT_TO_SYS), ...AMBIGUOUS, ...FOLDER_ONLY, ...FOLDER_EXTS]);
const COVER_EXTS = new Set(["png", "jpg", "jpeg", "webp"]);

// Can console `sys` take a file with this extension? Consoles without their own extensions (CD / arcade sets)
// take any ambiguous one (.zip .bin .iso ...).
// Archives (.zip .7z) only for consoles whose emulator opens them: EmulatorJS does (any browser console), most
// native emulators don't (Cemu, PCSX2, Dolphin need the game file), unless their catalog lists zip / 7z.
const ARCHIVES = new Set(["zip", "7z"]);
const takesExt = (sys, ext) => !!SYSTEMS[sys] && (SYSTEMS[sys].ext.includes(ext)
  || (AMBIGUOUS.includes(ext) && !(ARCHIVES.has(ext) && isNativeSys(sys))));
// The console a folder is named for (it or a folder above it), if any.
function dirSystem(rel) {
  const parts = String(rel || "").split("/");
  for (let i = parts.length - 1; i >= 0; i--) { const sys = DIR_TO_SYS[norm(parts[i])]; if (sys) return sys; }
  return null;
}
function detectSystem(relPath) {
  const ext = path.extname(relPath).slice(1).toLowerCase();
  const parts = relPath.split("/");
  for (let i = parts.length - 2; i >= 0; i--) {
    const sys = DIR_TO_SYS[norm(parts[i])];
    if (!sys) continue;
    // A folder named for one console holding another console's files (a .gbc in gb/, a .gb in gba/): the file's
    // own console wins, so Game Boy, Game Boy Color and GBA stay apart.
    if (!SYSTEMS[sys].ext.length || takesExt(sys, ext) || !EXT_TO_SYS[ext]) return sys;
    return EXT_TO_SYS[ext];
  }
  return EXT_TO_SYS[ext] || null;
}

// Per-console library folders, set by the owner in the hub ("Library folders"). A game in one of them gets the
// path "@<console>/<file inside it>"; everything else stays relative to ROMS_DIR.
const LIB_FOLDERS_FILE = path.join(ROOT, "library-folders.json");
let libFolders = Object.create(null);
function loadLibFolders() {
  const next = Object.create(null);
  try {
    const raw = JSON.parse(fs.readFileSync(LIB_FOLDERS_FILE, "utf8"));
    for (const [k, v] of Object.entries(raw || {})) if (SYSTEMS[k] && typeof v === "string" && path.isAbsolute(v)) next[k] = path.resolve(v);
  } catch {}
  libFolders = next;
}
loadLibFolders();
// 🕹 Arcade BIOS: which BIOS set an FBNeo game needs (core/library/arcade-bios.json, made from FBNeo's arcade DAT),
// and where the owner keeps BIOS zips: roms/bios (any folder below it), the hub's own bios/ folder, and a "bios"
// folder inside any library folder. Only real BIOS set names are ever served (GET /<set>.zip, library access).
let ARCADE_BIOS = { bios: new Set(), games: new Map() };
try {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "core", "library", "arcade-bios.json"), "utf8"));
  ARCADE_BIOS = { bios: new Set(j.bios || []), games: new Map(Object.entries(j.games || {})) };
} catch (e) { console.warn(`arcade BIOS list: ${e.message}`); }
let biosIdx = { at: 0, map: new Map() };
function biosIndex() {
  if (Date.now() - biosIdx.at < 30000) return biosIdx.map;
  const map = new Map();
  const add = (dir, depth) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      if (d.isFile() && /\.zip$/i.test(d.name)) { const k = d.name.slice(0, -4).toLowerCase(); if (ARCADE_BIOS.bios.has(k) && !map.has(k)) map.set(k, path.join(dir, d.name)); }
      else if (d.isDirectory() && depth > 0 && !d.name.startsWith(".")) add(path.join(dir, d.name), depth - 1);
    }
  };
  add(path.join(ROMS_DIR, "bios"), 3);
  add(path.join(ROOT, "bios"), 1);
  for (const dir of new Set(Object.values(libFolders))) add(path.join(dir, "bios"), 2);
  for (const sys of ["arcade", "neogeo"]) if (libFolders[sys]) add(libFolders[sys], 0);   // a BIOS zip right beside the games
  biosIdx = { at: Date.now(), map };
  return map;
}
// The BIOS an arcade game needs: { bios: "neogeo", found } or null.
function arcadeBios(system, name) {
  if (system !== "arcade" && system !== "mame") return null;      // FBNeo and MAME 2003-Plus use the same BIOS sets (neogeo.zip...)
  const b = ARCADE_BIOS.games.get(String(name).toLowerCase());
  return b ? { bios: b, found: biosIndex().has(b) } : null;
}
function saveLibFolders() {
  const tmp = LIB_FOLDERS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(libFolders, null, 2) + "\n");
  fs.renameSync(tmp, LIB_FOLDERS_FILE);
}
// Games the owner hid from the library (BIOS files, duplicates, bad dumps): library paths in library-hidden.json.
// Nothing on disk is moved or changed; the owner can show and unhide them any time.
// Kept in the hub folder; where that can't be written (Docker: /app is read-only for the server), in the cache volume.
const LIB_HIDDEN_FILE = (() => {
  const own = path.join(ROOT, "library-hidden.json");
  try { fs.accessSync(ROOT, fs.constants.W_OK); return own; } catch {}
  return fs.existsSync(own) ? own : path.join(CACHE_DIR, "library-hidden.json");
})();
let libHidden = new Set();
function loadLibHidden() {
  try { libHidden = new Set((JSON.parse(fs.readFileSync(LIB_HIDDEN_FILE, "utf8")) || []).filter(x => typeof x === "string").slice(0, 50000)); }
  catch { libHidden = new Set(); }
}
loadLibHidden();
function saveLibHidden() {
  const tmp = LIB_HIDDEN_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify([...libHidden].sort(), null, 2) + "\n");
  fs.renameSync(tmp, LIB_HIDDEN_FILE);
}
// 🌊 Pond: an event join site (/pond.html). The owner picks a short list of browser games; while the Pond is on,
// players without library access see and can play ONLY those games (their ROMs, covers and arcade BIOS sets),
// nothing else of the library. Stored next to library-hidden.json; re-read when the file changes (ducklings share it).
const POND_FILE = path.join(path.dirname(LIB_HIDDEN_FILE), "pond.json");
const POND_MAX = 60;
let pond = { on: false, title: "", games: new Set() }, pondMtime = -1;
function pondNow() {
  let m = 0; try { m = fs.statSync(POND_FILE).mtimeMs; } catch {}
  if (m !== pondMtime) {
    pondMtime = m;
    try {
      const j = JSON.parse(fs.readFileSync(POND_FILE, "utf8")) || {};
      pond = { on: !!j.on, title: String(j.title || "").slice(0, 60),
        games: new Set((Array.isArray(j.games) ? j.games : []).filter(x => typeof x === "string" && x.length < 1024).slice(0, POND_MAX)) };
    } catch { pond = { on: false, title: "", games: new Set() }; }
  }
  return pond;
}
function savePond() {
  const tmp = POND_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ on: pond.on, title: pond.title, games: [...pond.games] }, null, 2) + "\n");
  fs.renameSync(tmp, POND_FILE);
  try { pondMtime = fs.statSync(POND_FILE).mtimeMs; } catch {}
}
// Only browser games can be in the Pond: they run on the player's own device. Hidden games never count.
const pondPlayable = g => !!g && !g.app && !g.native && !!SYSTEMS[g.system] && !isNativeSys(g.system) && !libHidden.has(g.path);
function pondList() {
  const pd = pondNow();
  if (!pd.games.size) return [];
  return scanLibrary().filter(g => pd.games.has(g.path) && pondPlayable(g));
}
// A signed-in player without library access, while the Pond is on: gets the Pond's games only.
const pondGuest = s => !!s && !canLibrary(s) && pondNow().on;
// 🏆 High score boards (core/net/scores.mjs). A score is always for a library game this player may open (the whole
// library for the owner / library users, the Pond's games for Pond guests); the hub hashes the file itself, so the
// board key (console, CRC32) can't be made up by the page.
const scores = createScores({ cacheDir: CACHE_DIR });
async function scoreGame(session, rel) {
  if (!session || typeof rel !== "string" || rel.length > 1024) return null;
  await library();                                   // right after start the first scan may still be running
  const g = canLibrary(session) ? scanLibrary().find(x => x.path === rel && !x.app && !libHidden.has(x.path))
    : pondGuest(session) ? pondList().find(x => x.path === rel) : null;
  const f = g && romFile(g.path);
  return f ? { g, f } : null;
}
// Library path -> file on disk (null when it points outside its folder).
function romFile(rel) {
  const m = /^@([a-z0-9]{1,20})\/(.+)$/i.exec(rel);
  if (!m) return safeJoin(ROMS_DIR, rel);
  const base = libFolders[m[1]];
  return base ? safeJoin(base, m[2]) : null;
}

let libCache = { at: 0, list: [], gen: 0 };
// New auto covers: update the listed games' covers in place (a local cache lookup), instead of rescanning the
// library, which on a big network drive means reading every folder again. A cover next to the ROM still wins.
const coverArt = createCovers({ cacheDir: CACHE_DIR, download: !DUCKLING, onChange: () => {
  for (const g of libCache.list) {
    if (g.app || (g.cover && !g.cover.startsWith("~cache/"))) continue;
    const c = coverArt.find(g.system, g.name);
    g.cover = c ? "~cache/" + c : null;
  }
} });
const retroAch = await createRetroAchievements({ cacheDir: CACHE_DIR });
// 🖼 Bezels (The Bezel Project) for overlays that ask for them (bezel=1); fetched on demand, cached in cache/bezels/.
const bezels = createBezels({ cacheDir: CACHE_DIR, localDir: path.join(ROOT, "bezels"), onReady: () => { for (const s of overlayStreams) s.last = ""; overlayPush(); } });
// 🎨 The hub's theme colors for the overlay (OBS's browser has its own storage, so the hub page sends them here).
const OV_THEME_FILE = path.join(STATE_DIR, "overlay-theme.json");
const HEX6 = /^#[0-9a-f]{6}$/i;
function cleanOvTheme(t) {
  if (!t || typeof t !== "object") return null;
  const o = {};
  for (const k of ["bg", "panel", "line", "text", "muted", "accent", "onAccent"]) if (HEX6.test(t[k])) o[k] = t[k].toLowerCase();
  if (!o.accent) return null;
  const font = String(t.font || "").replace(/[^A-Za-z0-9 ,"'-]/g, "").slice(0, 200);
  if (font) o.font = font;
  if (Number.isFinite(+t.radius)) o.radius = Math.max(0, Math.min(20, Math.round(+t.radius)));
  return o;
}
let ovTheme = null;
try { ovTheme = cleanOvTheme(JSON.parse(fs.readFileSync(OV_THEME_FILE, "utf8"))); } catch {}
// Library entry + file on disk for a library path (owner / library users only).
function libEntry(rel, session) {
  if (!canLibrary(session)) return null;
  const entry = scanLibrary().find(g => g.path === String(rel || "") && !g.app);
  const file = entry && romFile(entry.path);
  return file ? { entry, file, system: entry.system, ext: entry.ext } : null;
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new Error("too big")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
// The library scan reads the disk without blocking the hub (a big library on a network drive can take a minute),
// so lobbies, chat and streams keep running while it works. scanLibrary() answers at once from the last scan and
// starts a new one in the background when that is over 30 s old; library() waits for the first scan, and
// library(true) for one that sees every change made so far (folders, covers).
let libGen = 1, libScan = null, libFoldersGen = 0;     // libFoldersGen: the library has to be rescanned before it is shown
const invalidateLibrary = () => { libGen++; libCache.at = 0; };
const scanProgress = { active: false, found: 0, since: 0 };      // shown in the library tab while the first scan runs
function refreshLibrary() {
  if (!libScan) libScan = scanLibraryNow().catch(e => { scanProgress.active = false; console.warn(`Library scan failed: ${e.message}`); })
    .finally(() => { libScan = null; });
  return libScan;
}
function scanLibrary() {
  if (Date.now() - libCache.at >= 30e3) refreshLibrary();
  return libCache.list;
}
async function library(fresh = false) {
  const want = fresh ? libGen : 1;
  for (let i = 0; i < 3 && libCache.gen < want; i++) await refreshLibrary();    // a scan already running may predate the change
  return scanLibrary();
}
// At most this many folder reads / file stats at a time: fast on network drives without flooding them.
const IO_SLOTS = 16;
let ioBusy = 0; const ioWait = [];
async function io(fn) {
  if (ioBusy >= IO_SLOTS) await new Promise(r => ioWait.push(r));
  ioBusy++;
  try { return await fn(); } finally { ioBusy--; ioWait.shift()?.(); }
}
const readDir = d => io(() => fs.promises.readdir(d, { withFileTypes: true })).catch(() => null);
async function scanLibraryNow() {
  const gen = libGen, t0 = Date.now();
  Object.assign(scanProgress, { active: true, found: 0, since: t0 });
  // Optional cover art: "<game>.png|jpg|jpeg|webp" next to the ROM, or in a covers/ boxart/ media/ subfolder.
  const imagesIn = async (dir, rel, entries) => {
    const map = new Map();
    const add = (es, r) => {
      for (const e of es || []) if (e.isFile() && COVER_EXTS.has(path.extname(e.name).slice(1).toLowerCase()))
        map.set(e.name.replace(/\.[^.]+$/, "").toLowerCase(), r ? r + "/" + e.name : e.name);
    };
    add(entries, rel);
    const subs = entries.filter(e => e.isDirectory() && /^(covers|boxart|media)$/i.test(e.name));
    for (const sub of subs) add(await readDir(path.join(dir, sub.name)), rel ? rel + "/" + sub.name : sub.name);
    return map;
  };
  // forced: a console's own library folder, so every matching file in it is that console's.
  // Returns this folder's games, then its subfolders' (in name order, so the result doesn't depend on timing).
  // Rules (core/library/rules.mjs): one entry per game; tracks, Wii U folder contents, BIOS files, Switch updates
  // and DLC are left out. hidden: files a descriptor (.cue .gdi .m3u ...) uses, by lowercased absolute path.
  const hidden = new Set();
  const walk = async (dir, rel, depth, forced) => {
    const entries = await readDir(dir);
    if (!entries) return [];
    // A Wii U game extracted to a folder (code/ content/ meta/): the folder is the game; nothing inside is listed.
    const ctx = forced || dirSystem(rel);
    if ((!ctx || ctx === "wiiu") && entries.some(e => e.isDirectory() && e.name.toLowerCase() === "code")) {
      const t = await wiiuTitle(dir, entries);
      if (t?.skip) return [];
      if (t) {
        const r = (rel ? rel + "/" : "") + t.rpx, covers = await imagesIn(dir, rel, entries);
        const local = covers.get(t.name.toLowerCase()), cached = local ? null : coverArt.find("wiiu", t.name);
        scanProgress.found++;
        return [{ abs: path.join(dir, ...t.rpx.split("/")), game: { path: r, name: t.name, ext: "rpx", system: "wiiu", size: 0,
          cover: local || (cached ? "~cache/" + cached : null), ...(isNativeSys("wiiu") ? { native: true } : {}) } }];
      }
    }
    const names = entries.filter(e => e.isFile() && !e.name.startsWith(".")).map(e => e.name);
    if (names.some(n => /\.(cue|ccd|gdi|m3u|cia)$/i.test(n))) for (const h of await partsIn(dir, names)) hidden.add(h);
    const files = [], subdirs = [];
    let covers = null;
    // A PS4 / PS Vita game folder (eboot.bin or sce_sys at its top, even an incomplete dump) holds nothing else to list: don't walk its thousands of
    // data files (that took the scan of a 33-game Vita library from ~10 s to ~56 s).
    const gameFolder = (ctx === "ps4" || ctx === "psvita") && entries.some(e => (e.isFile() && e.name.toLowerCase() === "eboot.bin") || (e.isDirectory() && e.name.toLowerCase() === "sce_sys"));
    for (const d of entries) {
      if (d.name.startsWith(".")) continue;
      const r = rel ? rel + "/" + d.name : d.name;
      if (d.isDirectory()) {
        if (ctx === "psvita" && !/(^|\/)app$/i.test(rel ? rel + "/" + d.name : d.name) && !/(^|\/)app\//i.test(rel + "/")) continue;   // a ux0: only app/ holds games
        if (depth < 5 && !gameFolder && !/^(bios|covers|boxart|media)$/i.test(d.name) && !(ctx === "wiiu" && /^(code|content|meta)$/i.test(d.name)))
          subdirs.push([path.join(dir, d.name), r]);
        continue;
      }
      if (!d.isFile()) continue;
      const ext = path.extname(d.name).slice(1).toLowerCase();
      if (!ROM_EXTS.has(ext) || isBios(d.name) || hidden.has(path.join(dir, d.name).toLowerCase())) continue;
      // In a console's own folder: its files are that console's. Another console's files (a .gbc in the Game Boy
      // folder) go to that console, unless it has a folder of its own (then they are listed from there).
      const other = EXT_TO_SYS[ext];
      // 🗂 A sub-folder named after another console (GameCube/Games/triforce, mamestuff/fbneo, mamestuff/mame) gives its
      // files to that console when it takes them: owners can sort one library folder into several consoles.
      const sub = forced ? dirSystem(rel) : null;
      let system = sub && sub !== forced && takesExt(sub, ext) ? sub
        : forced ? (takesExt(forced, ext) ? forced : other && !libFolders[other] ? other : null) : detectSystem(r);
      if (!system) continue;
      // .xml is only a game inside a TeknoParrot folder, and only a profile of a game that's set up there.
      let tp = null;
      if (ext === "xml") {
        if (system !== "teknoparrot" || (forced !== "teknoparrot" && dirSystem(rel) !== "teknoparrot")) continue;
        if (!(tp = await io(() => tpProfile(path.join(dir, d.name))))) continue;
      }
      // NAOMI / Atomiswave sets in an arcade folder: FBNeo can't run them, Flycast can.
      if ((system === "arcade" || system === "mame") && SYSTEMS.naomi && naomiSet(d.name)) system = "naomi";
      if (system === "switch" && switchExtra(d.name)) continue;          // updates and DLC aren't games
      if (system === "wiiu" && /\[0005000[ce][0-9a-f]{8}\]|\[(update|dlc)\b/i.test(d.name)) continue;
      if (ARCHIVES.has(ext) && isNativeSys(system) && !SYSTEMS[system].ext.includes(ext)) continue;   // its emulator can't open it
      let name = tp ? tp.name : d.name.replace(/\.[^.]+$/, "");
      // A loose Wii U .rpx (main.rpx): named after its folder (the one above code/), not "main".
      if (ext === "rpx") { const up = rel.split("/"); if (/^code$/i.test(up[up.length - 1] || "")) up.pop(); name = (up.pop() || name).replace(/\s*\[(game|update|dlc|[0-9a-f]{16})\]/gi, "").trim() || name; }
      if (system === "ps3" && ext === "bin") {
        // PS3 games are folders: list <Game>/PS3_GAME/USRDIR/EBOOT.BIN (or <Game>/USRDIR/EBOOT.BIN) as "<Game>".
        if (d.name.toLowerCase() !== "eboot.bin") continue;
        const up = r.split("/").slice(0, -1);
        if (up.pop()?.toUpperCase() !== "USRDIR") continue;
        if (up[up.length - 1]?.toUpperCase() === "PS3_GAME") up.pop();
        name = up[up.length - 1] || name;
      }
      // PS4 games are installed folders: list <CUSAxxxxx>/eboot.bin under the title in sce_sys/param.sfo, with
      // sce_sys/icon0.png as the cover. Anything else in a PS4 folder (archives, PKGs, other .bin) isn't a game.
      let ps4Icon = null;
      // PS Vita (Vita3K): the library is a ux0 folder; a game is app/<TITLE ID>/eboot.bin (+ sce_sys/param.sfo).
      // DLC (addcont), patches and anything else in it aren't games of their own.
      if (system === "psvita") {
        const up = r.split("/");
        if (d.name.toLowerCase() !== "eboot.bin" || up.length < 3 || up[up.length - 3].toLowerCase() !== "app" || /_dec$/i.test(up[up.length - 2])) continue;
        const info = await io(() => ps4Info(dir));
        name = info?.title || path.basename(dir) || name;
        if (info?.icon) ps4Icon = r.replace(/[^/]*$/, "sce_sys/icon0.png");
      }
      if (system === "ps4") {
        if (d.name.toLowerCase() !== "eboot.bin") continue;
        const info = await io(() => ps4Info(dir));
        name = info?.title || path.basename(dir) || name;
        if (info?.icon) ps4Icon = r.replace(/[^/]*$/, "sce_sys/icon0.png");
      }
      covers = covers || await imagesIn(dir, rel, entries);
      const local = ps4Icon || covers.get(name.toLowerCase());
      const cached = local ? null : coverArt.find(system, name);      // a cover next to the ROM wins
      scanProgress.found++;
      // 🩹 <rom folder>/patched/<category>/<Game> [<Patch>].<ext>: a patched copy, listed under its game.
      const pm = /(?:^|\/)patched\/([^/]+)\/[^/]+$/i.exec(r);
      const ab = arcadeBios(system, name);
      files.push({ abs: path.join(dir, d.name), game: { path: r, name, ext, system, size: 0, cover: local || (cached ? "~cache/" + cached : null),
        ...(ab ? { bios: ab.bios, ...(ab.found ? {} : { biosMissing: true }) } : {}),
        ...(isNativeSys(system) ? { native: true } : {}), ...(pm ? { patched: { cat: pm[1].toLowerCase(), of: name.replace(/\s*\[[^\]]*\](\s*\(\d+\))?$/, "") } } : {}) } });
    }
    // Size on disk; for a .cue / .gdi / .m3u, the whole game (it and every file it uses), not just the sheet.
    await Promise.all(files.map(f => DESCRIPTOR_EXTS.has(f.game.ext)
      ? io(() => descriptorFiles(f.abs)).then(parts => { f.game.size = parts.reduce((n, p) => n + p.size, 0); }, () => {})
      : io(() => fs.promises.stat(f.abs)).then(st => { f.game.size = st.size; }, () => {})));
    subdirs.sort(([a], [b]) => a.localeCompare(b));
    const below = await Promise.all(subdirs.map(([d, r]) => walk(d, r, depth + 1, forced)));
    return files.concat(...below);
  };
  // Browser consoles' folders first, then native ones: when two consoles share a folder (GBA and VBA-M link,
  // DS and melonDS), its games are listed once, under the browser console; "Console" when hosting picks the emulator.
  const roots = Object.entries(libFolders).sort(([a], [b]) => isNativeSys(a) - isNativeSys(b)).map(([sys, dir]) => [dir, "@" + sys, sys]);
  roots.push([ROMS_DIR, "", undefined]);
  const found = await Promise.all(roots.map(([dir, rel, sys]) => walk(dir, rel, 0, sys)));
  const seen = new Set(), out = [];
  for (const f of found.flat()) {
    const key = f.abs.toLowerCase();
    if (seen.has(key)) continue;        // a console folder inside ROMS_DIR, or two consoles sharing a folder: list each game once
    seen.add(key); out.push(f.game);
  }
  // Multi-track .bin dumps without a .cue: list track 1 only (with a .cue, the .cue is the entry and the tracks are hidden).
  const list = out.filter(r => !(r.ext === "bin" && /\(track 0*([2-9]|\d{2,})\)/i.test(r.name)));
  list.sort((a, b) => a.system.localeCompare(b.system) || a.name.localeCompare(b.name));
  list.push(...native.pcGames());     // PC games registered with apps.py (no file in the ROM folder)
  libCache = { at: Date.now(), list, gen };
  scanProgress.active = false;
  const secs = (Date.now() - t0) / 1000;
  if (secs > 5) console.log(`Library: ${list.length} games scanned in ${secs.toFixed(1)} s.`);
  coverArt.want(list.filter(g => !g.cover && !g.app));      // auto covers (when the owner turned them on)
  return list;
}

// ---------------------------------------------------------------- "What's new" (CHANGELOG.md sections)
const verNum = v => String(v || "").split(".").map(n => parseInt(n, 10) || 0).reduce((a, n) => a * 1000 + n, 0);
// The changelog's markdown, subset: ### headings, "- " bullets, **bold**, `code`. Everything is escaped first.
function mdLite(md) {
  const inline = t => t.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "", list = false;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const li = /^\s*- (.*)$/.exec(line);
    if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list && /^\s+\S/.test(line)) { html = html.replace(/<\/li>$/, " " + inline(line.trim()) + "</li>"); continue; }    // wrapped bullet
    if (list) { html += "</ul>"; list = false; }
    const h = /^###\s+(.*)$/.exec(line);
    if (h) html += `<h4>${inline(h[1])}</h4>`;
    else if (line.trim()) html += `<p>${inline(line.trim())}</p>`;
  }
  return html + (list ? "</ul>" : "");
}
function whatsNew(since) {
  let text = ""; try { text = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8"); } catch { return []; }
  const out = [];
  for (const part of text.split(/^## /m).slice(1)) {
    const [head, ...body] = part.split(/\r?\n/);
    const m = /^(\d+\.\d+\.\d+)\s*-?\s*(.*)$/.exec(head.trim());
    if (!m || verNum(m[1]) <= verNum(since)) continue;
    out.push({ version: m[1], date: m[2], html: mdLite(body.join("\n")) });
    if (out.length >= 3) break;
  }
  return out;
}

// ---------------------------------------------------------------- speedrun.com lookup (offsite link)
// "Super Mario World (USA) [!]" -> "Super Mario World": region / dump tags aren't part of speedrun.com's names.
// "Legend of Zelda, The - A Link to the Past" (No-Intro style) -> "The Legend of Zelda - A Link to the Past".
// Input is capped before any regex runs, and every pattern is linear (no nested or overlapping repeats).
function cleanGameName(n) {
  let s = String(n || "").slice(0, 300).replace(/^[0-9A-F]{8}__/i, "").replace(/[([][^()[\]]*[)\]]/g, " ").replace(/_/g, " ")
    .replace(/\s+/g, " ").trim();
  const dash = s.indexOf(" - "), head = dash < 0 ? s : s.slice(0, dash), comma = head.lastIndexOf(", ");
  const art = comma < 0 ? "" : head.slice(comma + 2);
  if (/^(the|a|an)$/i.test(art)) s = `${art} ${head.slice(0, comma)}${s.slice(head.length)}`;
  return s.slice(0, 100);
}
const srcCache = new Map();        // name -> { at, value }
async function speedrunFind(name) {
  const key = name.toLowerCase(), hit = srcCache.get(key);
  if (hit && Date.now() - hit.at < 864e5) return hit.value;
  const search = `https://www.speedrun.com/search?q=${encodeURIComponent(name)}`;
  let value = { url: null, search };
  // speedrun.com writes subtitles with a colon ("The Legend of Zelda: A Link to the Past"): try that too.
  for (const q of [...new Set([name, name.replace(/ - /g, ": ")])]) {
    try {
      const r = await fetch(`https://www.speedrun.com/api/v1/games?name=${encodeURIComponent(q)}&max=5`,
        { headers: { "User-Agent": `RetroHub/${APP_VERSION}`, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const games = (await r.json())?.data || [];
      const g = games.find(x => String(x?.names?.international || "").toLowerCase() === q.toLowerCase()) || games[0];
      const url = String(g?.weblink || "");
      if (/^https:\/\/www\.speedrun\.com\/[A-Za-z0-9_-]+$/.test(url)) { value = { url, title: String(g.names?.international || name).slice(0, 100), search }; break; }
    } catch {}
  }
  if (srcCache.size > 500) srcCache.clear();
  srcCache.set(key, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------- static files
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".wasm": "application/wasm", ".swf": "application/x-shockwave-flash",
  ".jar": "application/java-archive", ".jad": "text/vnd.sun.j2me.app-descriptor",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".zip": "application/zip", ".7z": "application/x-7z-compressed",
  ".ttf": "font/ttf", ".woff2": "font/woff2", ".mp3": "audio/mpeg",
};
function baseHeaders(res) {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), microphone=(self), fullscreen=(self), gamepad=(self)");
}
// Only this server's own scripts run: no inline scripts or handlers, no other hosts, and connections go to this
// server only ('self' covers its ws:/wss: socket too; it also blocks EmulatorJS's update check to its CDN).
// 'wasm-unsafe-eval' lets the emulator compile its WebAssembly cores; blob: is where EmulatorJS puts the core's
// unpacked script and its workers. 'unsafe-eval' is needed only because EmulatorJS's bundled 7-Zip decompressor
// (data/compression/extract7z.js, old Emscripten output) calls eval() inside a blob worker, which inherits this
// policy. Without it, cores never finish "Decompress Game Core".
// 🪢 Tether (optional): TETHER_URL = a standalone MommaDock's socket, e.g. wss://dock.example.com/tether.
// Lobby pages may then connect there (and only there) besides this hub. Bad values are ignored.
const TETHER = (() => {
  try {
    const u = new URL(String(process.env.TETHER_URL || "").trim());
    if ((u.protocol !== "wss:" && u.protocol !== "ws:") || u.username || u.password || u.search || u.hash || u.pathname !== "/tether") return null;
    return { url: u.href, origin: `${u.protocol}//${u.host}` };
  } catch { return null; }
})();
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: mediastream:",
  "font-src 'self' data:",
  // ws://localhost:* : the optional LiveSplit Server mirror (race / speedrun timer), on the player's own PC only.
  "connect-src 'self' blob: data: ws://localhost:* ws://127.0.0.1:*" + (TETHER ? " " + TETHER.origin : ""),
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const CHEERPJ = "https://cjrtnc.leaningtech.com";
const CSP_J2ME = CSP.replace("script-src 'self'", `script-src 'self' ${CHEERPJ}`)
  .replace("connect-src 'self'", `connect-src 'self' ${CHEERPJ}`).replace("worker-src 'self'", `worker-src 'self' ${CHEERPJ}`)
  .replace("style-src 'self'", `style-src 'self' ${CHEERPJ}`) + `; frame-src ${CHEERPJ}`;
// Flash / J2ME pages: the owner's games in one folder. "<dir>/<Game name>/<files>" (folder name = title, its biggest
// .<ext> = the game, a .png/.jpg/.webp = cover) or loose .<ext> files. Paths are relative to <dir>.
async function ownerGames(base, ext) {
  const games = [], isGame = n => n.toLowerCase().endsWith("." + ext);
  const stat = p => fs.promises.stat(p).catch(() => null);
  let ents = [];
  try { ents = await fs.promises.readdir(base, { withFileTypes: true }); } catch {}
  for (const e of ents) {
    if (e.isFile() && isGame(e.name)) {
      const st = await stat(path.join(base, e.name));
      games.push({ name: e.name.slice(0, -ext.length - 1).replace(/[_-]+/g, " "), file: e.name, size: st?.size || 0 });
    } else if (e.isDirectory()) {
      let inner = [];
      try { inner = await fs.promises.readdir(path.join(base, e.name), { withFileTypes: true }); } catch { continue; }
      let game = null, cover = null;
      for (const f of inner) {
        if (!f.isFile()) continue;
        if (isGame(f.name)) {
          const st = await stat(path.join(base, e.name, f.name));
          if (st && (!game || st.size > game.size)) game = { name: f.name, size: st.size };
        } else if (!cover && /\.(png|jpe?g|webp)$/i.test(f.name)) cover = f.name;
      }
      if (game) games.push({ name: e.name, file: `${e.name}/${game.name}`, size: game.size, ...(cover ? { cover: `${e.name}/${cover}` } : {}) });
    }
  }
  games.sort((a, b) => a.name.localeCompare(b.name));
  return games.slice(0, 2000);
}
// ☕ Java applets (public/applet/): one folder per game in <roms>/applets. What to run comes from applet.json
// ({code, archive[], width, height, params{}, codebase}) or the <applet> tag of an .html page in the folder. Every
// value is checked: class / file names only (no "..", no URLs), sizes 50-4096, at most 60 params of 200 chars.
const AP_NAME = /^[\w$.\-/]{1,160}$/;
const apRel = v => { const s = String(v || "").trim().replace(/^\.\//, "").replace(/\/+$/, ""); return s && AP_NAME.test(s) && !s.split("/").includes("..") && !s.startsWith("/") ? s : null; };
const apSize = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 50 && n <= 4096 ? n : d; };
function appletSpec(raw) {
  const code = apRel(String(raw?.code || "").replace(/\.class$/i, "") ) ? String(raw.code).trim() : null;
  if (!code || !AP_NAME.test(code)) return null;
  const archive = (Array.isArray(raw.archive) ? raw.archive : String(raw.archive || "").split(","))
    .map(apRel).filter(Boolean).slice(0, 12);
  const params = {};
  for (const [k, v] of Object.entries(raw.params && typeof raw.params === "object" ? raw.params : {}).slice(0, 60))
    if (/^[\w.\-]{1,60}$/.test(k)) params[k] = String(v ?? "").replace(CTRL_RE, "").slice(0, 200);
  const codebase = raw.codebase ? apRel(raw.codebase) : null;
  return { code, archive, width: apSize(raw.width, 640), height: apSize(raw.height, 480), params, ...(codebase ? { codebase } : {}) };
}
function appletFromHtml(html) {
  const m = /<applet\b([^>]*)>([\s\S]*?)<\/applet>/i.exec(html);
  if (!m) return null;
  const attrs = {}, params = {};
  for (const a of m[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
  for (const p of m[2].matchAll(/<param\b([^>]*)>/gi)) {
    const pa = {}; for (const a of p[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) pa[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
    if (pa.name) params[pa.name] = pa.value ?? "";
  }
  return appletSpec({ ...attrs, params });
}
async function appletGames() {
  const base = path.join(ROMS_DIR, "applets"), games = [];
  let ents = [];
  try { ents = await fs.promises.readdir(base, { withFileTypes: true }); } catch {}
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    let files = [];
    try { files = (await fs.promises.readdir(path.join(base, e.name), { withFileTypes: true })).filter(f => f.isFile()).map(f => f.name); } catch { continue; }
    let spec = null;
    const read = async n => { try { const st = await fs.promises.stat(path.join(base, e.name, n)); return st.size < 512 * 1024 ? await fs.promises.readFile(path.join(base, e.name, n), "utf8") : ""; } catch { return ""; } };
    if (files.includes("applet.json")) { try { spec = appletSpec(JSON.parse(await read("applet.json"))); } catch {} }
    for (const n of files) { if (spec) break; if (/\.html?$/i.test(n)) spec = appletFromHtml(await read(n)); }
    const jars = files.filter(n => /\.jar$/i.test(n));
    if (spec && !spec.archive.length && jars.length) spec.archive = jars.slice(0, 12);
    const cover = files.find(n => /\.(png|jpe?g|webp)$/i.test(n));
    games.push({ name: e.name, folder: e.name, ...(cover ? { cover } : {}), ...(spec || { code: null, archive: jars, width: 640, height: 480, params: {} }) });
  }
  games.sort((a, b) => a.name.localeCompare(b.name));
  return games.slice(0, 2000);
}
function safeJoin(base, urlPath) {
  const p = path.resolve(base, "." + path.posix.normalize("/" + urlPath));
  return p === base || p.startsWith(base + path.sep) ? p : null;
}
function sendFile(req, res, file, cache = "no-cache", onMissing) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      if (onMissing) return onMissing();
      res.writeHead(404); return res.end("Not found");
    }
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": cache };
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${st.size}` });
      return req.method === "HEAD" ? res.end() : pipeline(fs.createReadStream(file, { start, end }), res, () => {});
    }
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    req.method === "HEAD" ? res.end() : pipeline(fs.createReadStream(file), res, () => {});
  });
}

// ---------------------------------------------------------------- core cache (official CDN, pinned version AND hashes)
// The cores run inside the hub's pages, so a changed file on the CDN must never reach a player: every core file has
// a pinned size + SHA-256 (core/ejs-cores.json, same idea as the ScummVM files). Files not in that list are refused;
// a download that doesn't match is deleted; a cached file is checked once per run before it's served.
const CORE_FILE_RE = /^(?:[a-z0-9_]+(?:-thread)?(?:-legacy)?-wasm\.data|reports\/[a-z0-9_]+\.json)$/;
const CORE_PINS = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, "core", "ejs-cores.json"), "utf8"));
    if (j.version !== EJS_VERSION) { console.warn(`core/ejs-cores.json is for EmulatorJS ${j.version}, not ${EJS_VERSION}: no cores will be downloaded.`); return Object.create(null); }
    return Object.assign(Object.create(null), j.files);
  } catch (e) { console.warn(`core/ejs-cores.json: ${e.message} (no cores will be downloaded)`); return Object.create(null); }
})();
const coreChecked = new Map();       // cached file path -> "size:mtime" it was verified at
function coreFileOk(rel, file) {
  const pin = CORE_PINS[rel];
  if (!pin) return false;
  let st; try { st = fs.statSync(file); } catch { return false; }
  const stamp = `${st.size}:${st.mtimeMs}`;
  if (coreChecked.get(file) === stamp) return true;
  if (st.size !== pin[0]) return false;
  const ok = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") === pin[1];
  if (ok) coreChecked.set(file, stamp);
  return ok;
}
const inflight = new Map();
function fetchCore(rel) {
  if (inflight.has(rel)) return inflight.get(rel);
  const pin = CORE_PINS[rel];
  if (!pin) return Promise.reject(new Error(`core ${rel} isn't in core/ejs-cores.json, so it isn't downloaded`));
  const dest = path.join(CORES_CACHE, rel);
  const url = `https://cdn.emulatorjs.org/${EJS_VERSION}/data/cores/${rel}`;
  const p = new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + ".part-" + process.pid;
    https.get(url, { timeout: 30e3 }, r => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(`CDN ${r.statusCode} for ${rel}`)); }
      const out = fs.createWriteStream(tmp), h = crypto.createHash("sha256");
      let got = 0;
      r.on("data", c => { got += c.length; h.update(c); if (got > pin[0]) { r.destroy(); out.destroy(); fs.rmSync(tmp, { force: true }); reject(new Error(`core ${rel}: bigger than the pinned size`)); } });
      r.pipe(out);
      out.on("finish", () => {
        if (got !== pin[0] || h.digest("hex") !== pin[1]) { fs.rmSync(tmp, { force: true }); return reject(new Error(`core ${rel}: the download doesn't match the pinned hash, so it was deleted`)); }
        fs.renameSync(tmp, dest); console.log(`cached core ${rel} (hash checked)`); resolve(dest);
      });
      out.on("error", e => { fs.rmSync(tmp, { force: true }); reject(e); });
      r.on("error", e => { out.destroy(); fs.rmSync(tmp, { force: true }); reject(e); });
    }).on("error", reject).on("timeout", function () { this.destroy(new Error("CDN timeout")); });
  }).finally(() => inflight.delete(rel));
  inflight.set(rel, p);
  return p;
}
// 📥 Setup: download every browser-console core now (for LAN parties without internet), same pinned hashes as on demand.
const PREFETCH = () => Object.keys(CORE_PINS).filter(r => !/-legacy-/.test(r));
function coreCached(rel) { return fs.existsSync(path.join(PUBLIC_DIR, "data", "cores", rel)) || fs.existsSync(path.join(CORES_CACHE, rel)); }
function coresInfo() {
  const all = PREFETCH(), have = all.filter(coreCached);
  return { files: all.length, have: have.length, mb: Math.round(all.reduce((n, r) => n + (CORE_PINS[r][0] || 0), 0) / 1e6), missingMb: Math.round(all.filter(r => !coreCached(r)).reduce((n, r) => n + (CORE_PINS[r][0] || 0), 0) / 1e6) };
}
let coresJob = null;
async function startCores() {
  if (coresJob && !coresJob.done) return;
  const todo = PREFETCH().filter(r => !coreCached(r));
  coresJob = { total: todo.length, got: 0, failed: 0, done: false };
  const job = coresJob;
  for (let i = 0; i < todo.length; i += 3)
    await Promise.all(todo.slice(i, i + 3).map(r => fetchCore(r).then(() => job.got++, () => job.failed++)));
  job.done = true;
}
function serveCore(req, res, rel) {
  const cache = "public, max-age=86400";
  const fail = e => { console.warn(e.message); if (!res.headersSent) { res.writeHead(404); res.end(); } };
  const fetchAndSend = () => fetchCore(rel).then(f => sendFile(req, res, f, cache)).catch(fail);
  // A core shipped in public/data/cores is part of the release itself; anything in the cache is checked first.
  sendFile(req, res, path.join(PUBLIC_DIR, "data", "cores", rel), cache, () => {
    const cached = path.join(CORES_CACHE, rel);
    if (!fs.existsSync(cached)) return fetchAndSend();
    if (coreFileOk(rel, cached)) return sendFile(req, res, cached, cache);
    console.warn(`cached core ${rel} doesn't match its pinned hash: deleted, downloading again`);
    try { fs.rmSync(cached, { force: true }); } catch {}
    fetchAndSend();
  });
}

// ---------------------------------------------------------------- ScummVM (scummvm.html, /scummvm/)
// The official Emscripten build of ScummVM, prebuilt by chkuendig/scummvm-demo, is ~700 MB (every engine plugin,
// icons, fonts), so it isn't shipped: core/scummvm-files.json pins one commit and lists each file with its git blob
// hash. A file is downloaded from GitHub the first time something asks for it, checked, and kept in cache/scummvm/.
const SCUMMVM = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "core", "scummvm-files.json"), "utf8")); } catch { return null; } })();
const SCUMMVM_CACHE = path.join(path.dirname(CORES_CACHE), "scummvm", SCUMMVM?.commit || "none");
const svmInflight = new Map();
function fetchScummvm(rel) {
  if (svmInflight.has(rel)) return svmInflight.get(rel);
  const [size, sha] = SCUMMVM.files[rel];
  const dest = path.join(SCUMMVM_CACHE, ...rel.split("/"));
  const url = `https://raw.githubusercontent.com/${SCUMMVM.repo}/${SCUMMVM.commit}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  const p = new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + ".part-" + process.pid;
    https.get(url, { timeout: 60e3 }, r => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(`GitHub ${r.statusCode} for ScummVM ${rel}`)); }
      const h = crypto.createHash("sha1").update(`blob ${size}\0`);
      let got = 0;
      const out = fs.createWriteStream(tmp);
      r.on("data", c => { h.update(c); got += c.length; });
      r.pipe(out);
      out.on("finish", () => {
        if (got !== size || h.digest("hex") !== sha) { fs.rmSync(tmp, { force: true }); return reject(new Error(`ScummVM ${rel}: download doesn't match the pinned hash`)); }
        fs.renameSync(tmp, dest); resolve(dest);
      });
      out.on("error", e => { fs.rmSync(tmp, { force: true }); reject(e); });
      r.on("error", e => { out.destroy(); fs.rmSync(tmp, { force: true }); reject(e); });
    }).on("error", reject).on("timeout", function () { this.destroy(new Error("GitHub timeout")); });
  }).finally(() => svmInflight.delete(rel));
  svmInflight.set(rel, p);
  return p;
}
function serveScummvm(req, res, rel) {
  const dest = path.join(SCUMMVM_CACHE, ...rel.split("/"));
  const cache = "public, max-age=86400";
  sendFile(req, res, dest, cache, () => fetchScummvm(rel).then(f => sendFile(req, res, f, cache))
    .catch(e => { console.warn(e.message); res.writeHead(502); res.end(); }));
}
// ScummVM's web file system reads an index.json in each folder: { "file": size, "subfolder": {} }.
async function svmIndex(dir) {
  const out = {};
  let ents = [];
  try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) {
    if (e.name === "index.json" || e.name.startsWith(".")) continue;
    if (e.isDirectory()) out[e.name] = {};
    else if (e.isFile()) { const st = await fs.promises.stat(path.join(dir, e.name)).catch(() => null); if (st) out[e.name] = st.size; }
  }
  return out;
}

// ---------------------------------------------------------------- HTTP
const PUBLIC_PATHS =new Set(["/login.html", "/icon.svg", "/login.js", "/theme.js", "/station.js", "/account.js", "/vendor/nacl-fast.min.js", "/style.css",
  "/api/challenge", "/favicon.ico",
  // 🦆 RetroDuck brand art the sign-in page uses (static, no data): pixel font, meadow strip, clouds
  "/art/mood-mkii.ttf", "/art/scene-grassland.png", "/art/cloud_1.png", "/art/cloud_2.png", "/art/cloud_3.png"]);
// 🦆 RetroDuckOS first-run wizard: runs before any account exists (static files only; its /api/box routes have their own
// box-screen-only check). Only on a box (RD_BOX=1); ordinary hubs keep these pages behind sign-in.
if (box.enabled) for (const p of ["/box-setup.html", "/box-setup.js", "/box-setup.css", "/big-box.js", "/big.css", "/big-themes.css"]) PUBLIC_PATHS.add(p);
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new Error("too big")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}
function iceServers() {
  const list = (process.env.STUN_URLS || "stun:stun.l.google.com:19302")
    .split(",").map(s => s.trim()).filter(Boolean).map(urls => ({ urls }));
  if (process.env.TURN_URL) list.push({ urls: process.env.TURN_URL.split(",").map(s => s.trim()),
    username: process.env.TURN_USERNAME || "", credential: process.env.TURN_CREDENTIAL || "" });
  return list;
}

// One bad request must never take the hub down for everyone: an error in a route used to be an unhandled rejection,
// which stops Node (a sign-in with the body "null" was enough). It is logged and answered instead.
const guarded = route => (req, res) => route(req, res).catch(e => {
  console.warn(`${req.method} ${JSON.stringify(String(req.url || "").split("?")[0].slice(0, 120))} failed: ${String(e?.message || e).slice(0, 160)}`);
  if (res.headersSent) return res.destroy();
  res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error: "Something went wrong with that request." }));
});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const server = http.createServer(guarded(async (req, res) => {
  baseHeaders(res);
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname); }
  catch { res.writeHead(400); return res.end(); }

  // OBS browser source: /overlay/queue (page) and /api/overlay (its data). Only from this computer and not through
  // a tunnel / proxy (those add forwarding headers), so no account is needed and nothing is exposed online.
  if (urlPath === "/overlay/queue" || urlPath === "/overlay.js" || urlPath === "/api/overlay") {
    // Guard.overlayAllowed: loopback address AND Host localhost/127.0.0.1/[::1]:PORT (DNS rebinding) AND not asked for by another website.
    if (!Guard.overlayAllowed(req, PORT)) { res.writeHead(403); return res.end("Only on the hub's own computer, as http://localhost:" + PORT); }
    if (urlPath === "/api/overlay") return json(res, 200, overlayData(cleanCode(new URL(req.url, "http://x").searchParams.get("room"))));
    return sendFile(req, res, path.join(PUBLIC_DIR, urlPath === "/overlay.js" ? "overlay.js" : "overlay.html"), "no-cache");
  }
  // 📺 OBS overlay v2 (public/obs-overlay.*): /overlay = the page (layouts, live roster, toasts), /overlay/events =
  // Server-Sent Events pushed on every lobby change, /overlay/cover = the game's art. This computer only (Guard:
  // loopback + Host allowlist + not cross-site), and the data needs the per-install key from the URL OBS was given.
  // Never sends paths, IPs, account ids or CORS headers; the room code only when the streamer turned it on (code=1).
  // 🎬 The overlay's half of the game-feed connection setup (answer + ICE) for the host page. Same guard + key, plus a
  // custom header (a cross-site form or fetch can't send one without a preflight, which is never answered).
  // 📡 A second PC's overlay (live key, allowed network) answers only its own live stream's feed. Its `stats` (numbers
  // and fixed words only) show in the Studio's diagnostics line.
  // 📡 /overlay/src-signal: the Studio (this PC, overlay key) sending its picked emulator window to second PCs.
  if (urlPath === "/overlay/signal" || urlPath === "/overlay/src-signal") {
    const local = Guard.overlayAllowed(req, PORT);
    if (!(local || liveReq(req)) || req.method !== "POST" || req.headers["x-retro-hub"] !== "overlay") { res.writeHead(403); return res.end(); }
    const qs = new URL(req.url, "http://x").searchParams;
    const viaMain = local && overlayKey.check(qs.get("key")), viaLive = !viaMain && ovLive.on && liveKey.check(qs.get("key"));
    if (!viaMain && !viaLive) { res.writeHead(403); return res.end(); }
    if (urlPath === "/overlay/src-signal" && !viaMain) { res.writeHead(403); return res.end(); }
    let body; try { body = JSON.parse(await readBody(req, FEED_SIG_MAX + 1024)); } catch { res.writeHead(400); return res.end(); }
    if (urlPath === "/overlay/src-signal") {
      if (!studioSrc || !body || typeof body !== "object" || body.t !== "obs-signal" || typeof body.id !== "string") { res.writeHead(410); return res.end(); }
      feedFromHost(studioSrc, { t: "obs-signal", id: body.id, data: body.data }); res.writeHead(204); return res.end();
    }
    if (body?.stats) { res.writeHead(feedStats(String(body?.id || ""), body.stats, viaLive) ? 204 : 410); return res.end(); }
    res.writeHead(feedFromOverlay(String(body?.id || ""), body?.data, viaLive) ? 204 : 410); return res.end();
  }
  // 🎛 OBS control dock (OBS: Docks > Custom Browser Docks): the page, and its actions (timer, rotate seats, fire an
  // effect) on the lobby hosted from this PC. Same guard as the overlay + its OWN key + the X-Retro-Hub header.
  if (urlPath === "/overlay/dock" || urlPath === "/obs-dock.js" || urlPath === "/obs-dock.css" || urlPath === "/overlay/dock/act") {
    if (!Guard.overlayAllowed(req, PORT)) { res.writeHead(403); return res.end("Only on the hub's own computer, as http://localhost:" + PORT); }
    if (urlPath === "/overlay/dock/act") {
      const qs = new URL(req.url, "http://x").searchParams;
      if (req.method !== "POST" || req.headers["x-retro-hub"] !== "overlay" || !dockKey.check(qs.get("key"))) return json(res, 403, { error: "Old or wrong dock link: copy it again from the hub." });
      let b; try { b = JSON.parse(await readBody(req, 1024)); } catch { return json(res, 400, { error: "Bad request" }); }
      const why = dockAct(b && typeof b === "object" ? b : {});
      return json(res, why ? 409 : 200, why ? { error: why } : { ok: true });
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    if (urlPath === "/overlay/dock") res.setHeader("Referrer-Policy", "no-referrer");
    return sendFile(req, res, path.join(PUBLIC_DIR, urlPath === "/obs-dock.js" ? "obs-dock.js" : urlPath === "/obs-dock.css" ? "obs-dock.css" : "obs-dock.html"), "no-cache");
  }
  // 🎬 Overlay Studio: the single-window stream page (game picture, the overlay, cameras, widget frames). Same guard as
  // the overlay; its data comes over /overlay/events with the overlay key, so the page itself holds no secrets. The only
  // hub page allowed to ask for a camera / a window capture (the browser still asks the user each time).
  // 📡 /overlay/live = the Studio's clean output for a second PC's OBS (read-only: no editor, no cameras; the game video
  // comes over its own broadcast peer, see OV_LIVE_VIDEO).
  // The editor (/overlay/studio) stays on this computer only.
  if (urlPath === "/overlay/studio" || urlPath === "/overlay/live" || urlPath === "/obs-studio.js" || urlPath === "/obs-studio.css") {
    const local = Guard.overlayAllowed(req, PORT), live = !local && liveReq(req);
    if (!local && !(live && urlPath !== "/overlay/studio")) { res.writeHead(403); return res.end("Only on the hub's own computer, as http://localhost:" + PORT); }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    if (urlPath === "/overlay/live") {
      if (!ovLive.on) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("The second-PC output is turned off (RetroDuck › OBS overlay › 📡 Second PC)."); }
      if (!liveKey.check(new URL(req.url, "http://x").searchParams.get("t"))) { res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Old or wrong link: copy it again from the Studio (📡 Second PC)."); }
      res.setHeader("Content-Security-Policy", CSP + "; frame-src 'self'" + ovWebOrigins().map(o => " " + o).join(""));
      res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
      res.setHeader("Referrer-Policy", "no-referrer");
      return sendFile(req, res, path.join(PUBLIC_DIR, "obs-studio.html"), "no-cache");
    }
    if (urlPath === "/overlay/studio") {
      res.setHeader("Content-Security-Policy", CSP + "; frame-src 'self'" + ovWebOrigins().map(o => " " + o).join(""));
      res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), fullscreen=(self), gamepad=(self)");
      res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");   // widget sites don't send CORP/COEP headers
      res.setHeader("Referrer-Policy", "no-referrer");
    }
    return sendFile(req, res, path.join(PUBLIC_DIR, urlPath === "/obs-studio.js" ? "obs-studio.js" : urlPath === "/obs-studio.css" ? "obs-studio.css" : "obs-studio.html"), "no-cache");
  }
  if (urlPath === "/overlay" || urlPath === "/overlay/" || urlPath === "/overlay/events" || urlPath === "/overlay/cover" || urlPath === "/overlay/bezel"
    || urlPath === "/obs-overlay.js" || urlPath === "/obs-overlay.css" || urlPath === "/overlay/qrcode.js" || urlPath === "/overlay/png") {
    // local = this PC as localhost (overlay key, everything); live = 📡 a second PC (or this one) with the live key:
    // the page, the state stream (no game video, no bezel, room code only if the saved scene shows it) and PNG/cover art.
    const local = Guard.overlayAllowed(req, PORT), live = !local && liveReq(req);
    if (!local && !live) { res.writeHead(403); return res.end("Only on the hub's own computer, as http://localhost:" + PORT); }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    const qs = new URL(req.url, "http://x").searchParams;
    const viaLive = ovLive.on && liveKey.check(qs.get("key")), viaMain = local && overlayKey.check(qs.get("key"));
    // 🔳 the join QR's drawing code (qrcode-generator, already shipped for the Pond page)
    if (urlPath === "/overlay/qrcode.js") return sendFile(req, res, path.join(PUBLIC_DIR, "vendor", "qrcode.js"), "no-cache");
    if (live && (urlPath === "/overlay" || urlPath === "/overlay/") && !viaLive) { res.writeHead(403); return res.end("Old or wrong link: copy it again from the Studio (📡 Second PC)."); }
    // 🖼 the owner's PNG layers (custom preset): overlay key, PNG only, a CSP that allows nothing to run
    if (urlPath === "/overlay/png") {
      if (!viaMain && !viaLive) { res.writeHead(403); return res.end(); }
      const slot = Number(qs.get("slot")), f = path.join(OV_ASSETS, `slot_${slot}.png`);
      if (![1, 2, 3].includes(slot) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.setHeader("Content-Security-Policy", "default-src 'none'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return sendFile(req, res, f, "no-store");
    }
    if (urlPath === "/overlay/bezel") {
      if (!viaMain && !viaLive) { res.writeHead(403); return res.end(); }
      const f = bezels.fileById(qs.get("b"));
      if (!f) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, "private, max-age=86400");
    }
    if (urlPath === "/overlay/events" || urlPath === "/overlay/cover") {
      if (!viaMain && !viaLive && !(local && urlPath === "/overlay/events" && dockKey.check(qs.get("key")))) { res.writeHead(403); return res.end("Old or wrong overlay link: copy it again from the hub (OBS overlay)."); }
      // 📡 read-only state for a second PC: no room pick; the game video (📡 broadcast feed: the lobby you host here, or
      // the emulator window picked in the Studio) only when the Studio shows a game, for at most OV_LIVE_VIDEO pages.
      if (urlPath === "/overlay/events" && !viaMain && viaLive) {
        const video = qs.get("video") !== "0" && ovCustom.studio?.game !== "none" && liveStreams().filter(x => x.video).length < OV_LIVE_VIDEO;
        return overlayStream(req, res, null, !!ovCustom.studio?.hud?.code, video, qs.get("bezel") === "1", true,
          { at: Date.now(), who: maskIp(req.socket.remoteAddress), kind: /\bOBS\//.test(String(req.headers["user-agent"] || "")) ? "OBS Browser Source" : "Browser" });
      }
      // 📡 src=1: the owner's Studio on this PC, the source of the emulator window it picked (game = window)
      if (urlPath === "/overlay/events" && viaMain && qs.get("src") === "1")
        return overlayStream(req, res, null, false, false, false, true, null, true);
      if (urlPath === "/overlay/events") return overlayStream(req, res, cleanCode(qs.get("room")), qs.get("code") === "1", qs.get("video") !== "0", qs.get("bezel") === "1", qs.get("qr") === "1");
      const r = [...rooms.values()].find(x => x.ovKey && x.ovKey === qs.get("k"));
      const f = r && overlayCover(r);
      if (!f || !COVER_EXTS.has(path.extname(f).slice(1).toLowerCase())) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, "no-store");
    }
    const file = urlPath === "/obs-overlay.js" ? "obs-overlay.js" : urlPath === "/obs-overlay.css" ? "obs-overlay.css" : "obs-overlay.html";
    if (file.endsWith(".html")) {            // the hub's own OBS dialog shows it in a preview frame (same origin only)
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      // (+ gamepadviewer.com: the optional controller-display frame, gpv=1)
      res.setHeader("Content-Security-Policy", CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'") + "; frame-src 'self' https://gamepadviewer.com" + ovWebOrigins().map(o => " " + o).join(""));
      res.setHeader("Referrer-Policy", "no-referrer");
      // (COEP stays require-corp: the hub's own pages frame this one. Outside frames get the credentialless attribute.)
    }
    return sendFile(req, res, path.join(PUBLIC_DIR, file), "no-cache");
  }
  // Which program answers here: the launcher and the start-up self-check compare the id with this run's.
  if (urlPath === "/api/instance" && (req.method === "GET" || req.method === "HEAD"))
    return json(res, 200, { app: "retro-hub", version: APP_VERSION, instance: INSTANCE_ID, duckling: DUCKLING || null });
  // 🤖 Chat bot (Nightbot / StreamElements $(urlfetch ...)): plain text about the streamer's lobby + its join link.
  // No login (the bot fetches it over the public address): only its OWN key, 30 calls a minute per address.
  if (urlPath === "/api/bot/seat" && (req.method === "GET" || req.method === "HEAD")) {
    const txt = t => { res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); return res.end(req.method === "HEAD" ? undefined : t); };
    if (botLimited(clientIp(req))) return txt("Slow down: ask again in a minute.");
    if (!botKey.check(new URL(req.url, "http://x").searchParams.get("k"))) return txt("This !join link is old: the streamer can copy a new one in RetroDuck (OBS overlay).");
    return txt(botSeatText());
  }
  // 🖥 The pad router (stations.py) sends this station its controller. No login: core/streaming/station.mjs checks
  // loopback, Host, no browser markers and the station secret.
  if (urlPath === "/api/station/pad" && req.method === "POST" && station.enabled) return station.handlePost(req, res, readBody, json);
  // 🦆 Duckling nodes talking to this MommaDock: another computer on this LAN, never a web page (directLan), signed
  // by the node's key (core/net/momma.mjs checks), at most 200 calls a minute per address.
  if ((urlPath === "/api/momma/node/hello" || urlPath === "/api/momma/node/poll") && req.method === "POST") {
    if (!momma) return json(res, 404, { error: "Not a MommaDock" });
    const ip = peerAddr(req);
    if (!directLan(req)) return json(res, 403, { error: "Forbidden" });
    if (nodeThrottled(ip)) return json(res, 429, { error: "Too many requests" });
    let body; try { body = JSON.parse(await readBody(req, 64 * 1024)); } catch { return json(res, 400, { error: "Bad request" }); }
    const r = urlPath.endsWith("/hello") ? momma.hello(body, ip) : momma.poll(body, ip);
    return json(res, r.status, r.body);
  }
  // The MommaDock owner: approve / forget a node, queue a command for it. Same-origin page of a signed-in owner.
  if (urlPath.startsWith("/api/momma/nodes/") && req.method === "POST") {
    const s = readSession(req);
    if (!momma) return json(res, 404, { error: "This hub is not a MommaDock." });
    if (s?.role !== "admin" || !sameOrigin(req) || req.headers["x-retro-hub"] !== "momma") return json(res, 403, { error: "Only the hub's owner can manage nodes." });
    let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const what = urlPath.slice("/api/momma/nodes/".length), id = String(b?.id || "");
    const r = what === "approve" ? momma.approve(id) : what === "forget" ? momma.forget(id)
      : what === "command" ? momma.command(id, String(b?.cmd || ""), b?.args) : { status: 404, body: { error: "Not found" } };
    return json(res, r.status, r.body);
  }
  // 📦 Box settings: the box's own screen only (loopback address + loopback Host + no proxy + not cross-site), custom
  // header (a cross-site page can't send it without a CORS preflight we never answer), and for changes also same-origin.
  // No sign-in needed: the first-run wizard (/box-setup.html) sets up Wi-Fi and controllers before any account exists,
  // and only programs on the box itself can reach loopback. A guest session is still refused. Off (404) unless RD_BOX=1.
  // Friends on the LAN and tunnels can never reach it.
  if (urlPath.startsWith("/api/box/")) {
    if (!box.enabled) return json(res, 404, { error: "Box settings are off on this hub." });
    const s = readSession(req);
    res.setHeader("Cache-Control", "no-store");
    if (s?.guest || !Guard.overlayAllowed(req, PORT) || req.headers["x-retro-hub"] !== "box" || (req.method !== "GET" && !sameOrigin(req)))
      return json(res, 403, { error: "Box settings only work on the box's own screen." });
    const send = r => json(res, r.status, r.body);
    if (req.method === "GET") {
      if (urlPath === "/api/box/status") return json(res, 200, await box.status());
      if (urlPath === "/api/box/wifi") return send(await box.wifiScan());
      if (urlPath === "/api/box/bt") return send(await box.btDevices());
      return json(res, 404, { error: "Not found" });
    }
    if (req.method !== "POST") { res.writeHead(405); return res.end(); }
    let b; try { b = JSON.parse(await readBody(req, 4096)); } catch { return json(res, 400, { error: "Bad request" }); }
    switch (urlPath) {
      case "/api/box/wifi/connect": return send(await box.wifiConnect(b));
      case "/api/box/wifi/forget": return send(await box.wifiForget(b));
      case "/api/box/wifi/radio": return send(await box.wifiRadio(b));
      case "/api/box/bt/scan": return send(box.btScan(b));
      case "/api/box/bt/pair": return send(await box.btAct("pair", b));
      case "/api/box/bt/disconnect": return send(await box.btAct("disconnect", b));
      case "/api/box/bt/remove": return send(await box.btAct("remove", b));
      case "/api/box/power": return send(box.power(b));
      case "/api/box/setup": return send(box.setSetup(b));
    }
    return json(res, 404, { error: "Not found" });
  }
  // This PC's owner, on this PC: accept a MommaDock (after comparing the codes) or leave it.
  if ((urlPath === "/api/node/accept" || urlPath === "/api/node/leave") && req.method === "POST") {
    const s = readSession(req);
    if (!nodeAgent) return json(res, 404, { error: "Duckling node is off on this hub (RH_NODE=1 turns it on)." });
    if (!localOwner(req, s) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "node") return json(res, 403, { error: "Only the owner, on this computer, can do that." });
    let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const r = urlPath.endsWith("/accept") ? nodeAgent.accept(String(b?.fp || "")) : nodeAgent.leave();
    return json(res, r.status, r.body);
  }
  if (urlPath === "/api/challenge" && req.method === "GET") {
    const nonce = newChallenge();
    if (!nonce) return json(res, 503, { error: "Server busy. Try again in a minute." });
    return json(res, 200, { nonce, accessCode: !!ACCESS_PASSWORD });
  }
  if (urlPath === "/api/hello" && req.method === "POST") {
    const ip = clientIp(req);
    if (rateLimited(ip)) return json(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    if (!isObj(body)) return json(res, 400, { error: "Bad request" });
    const name = String(body.name || "").replace(CTRL_RE, "").trim().slice(0, 20);
    if (!name) return json(res, 400, { error: "Your account needs a name." });
    if (ACCESS_PASSWORD && !same(String(body.access || ""), ACCESS_PASSWORD)) {
      noteFailure(ip); return json(res, 401, { error: "Wrong server access code.", code: "access" });
    }
    const id = verifyHello(body);
    // Not counted toward the IP lockout: a bad signature can't be guessed into a good one, and one broken account
    // in a browser must not block every other account on that computer for 15 minutes.
    if (!id) return json(res, 401, { error: "The server couldn't verify this account's key. Reload the page and try again; if it keeps failing, remove the account and import a backup." });
    failures.delete(ip);
    const guest = body.guest === true;                  // 🎟 guest pass: never an owner, short session cookie
    const role = !guest && (ADMIN_KEYS.has(id) || ADMIN_PUBS.has(body.pub)) ? "admin" : "user";
    setSession(req, res, name, role, id, guest);
    return json(res, 200, { ok: true, name, role, id, guest });
  }
  if (urlPath === "/api/owner/claim" && req.method === "POST") {
    const s = readSession(req);
    if (!s || s.guest || !isLoopback(req) || !Guard.overlayAllowed(req, PORT) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "claim")
      return json(res, 403, { error: "Only on the hub's own computer." });
    let body; try { body = JSON.parse(await readBody(req, 512)); } catch { return json(res, 400, { error: "Bad request" }); }
    if (!isObj(body)) return json(res, 400, { error: "Bad request" });
    if (!OWNER_CLAIM || Date.now() > OWNER_CLAIM_UNTIL || !same(String(body.token || ""), OWNER_CLAIM))
      return json(res, 410, { error: "That setup link has expired. Use the owner password instead (ADMIN_PASSWORD in .env)." });
    OWNER_CLAIM = "";
    setSession(req, res, s.name, "admin", s.id);
    console.log(`${s.name} became the owner with the setup link.`);
    return json(res, 200, { ok: true });
  }
  if (urlPath === "/api/unlock" && req.method === "POST") {
    const s = readSession(req);
    if (!s) return json(res, 401, { error: "Login required" });
    const ip = clientIp(req);
    if (rateLimited(ip)) return json(res, 429, { error: "Too many attempts. Try again in 15 minutes." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    if (!isObj(body)) return json(res, 400, { error: "Bad request" });
    if (!same(String(body.password || ""), ADMIN_PASSWORD)) { noteFailure(ip); return json(res, 401, { error: "Wrong owner password." }); }
    failures.delete(ip);
    setSession(req, res, s.name, "admin", s.id);
    return json(res, 200, { ok: true });
  }
  // Master lobby pool (MASTER_SERVER=1): other hubs register their lobbies here; anyone may read the list.
  if (masterPool && urlPath === "/api/master/heartbeat" && req.method === "POST") {
    let body; try { body = JSON.parse(await readBody(req, 16384)); } catch { return json(res, 400, { error: "Bad request" }); }
    const r = masterPool.heartbeat(body, clientIp(req));
    return json(res, r.status, r.error ? { error: r.error } : { ok: true });
  }
  if (masterPool && urlPath === "/api/master/lobbies" && req.method === "GET") return json(res, 200, { lobbies: masterPool.lobbies() });
  // GBA link cable, hub to hub on this network: another hub asks for (or gives back) a seat in our session.
  // 🌐 Online services: Cemu setup actions (see GET /api/online below). Owner, on the hub's own computer.
  if (urlPath === "/api/online/cemu" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "online") return json(res, 403, { error: ONLINE_LOCAL });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    try {
      if (body.action === "import") return json(res, 200, { ...(await native.pretendoImport(typeof body.from === "string" ? body.from.trim().slice(0, 500) : "")),
        status: await native.pretendoStatus(true) });
      if (body.action === "service") return json(res, 200, { ...(await native.pretendoEnable({ service: String(body.service || "pretendo"),
        proxy: typeof body.proxy === "string" ? body.proxy.slice(0, 200) : undefined })), status: await native.pretendoStatus(true) });
      return json(res, 400, { error: "Unknown action" });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  // 🧭 Wii U guided setup (public/wiiu-wizard.js): the owner's OWN otp.bin / seeprom.bin / account.dat /
  // network_services.xml, read in their browser on this computer and copied into the folder Cemu reads by the same
  // import as above (apps.py pretendo-import, which backs up anything it replaces). These are console keys: owner on
  // this computer only, exact sizes checked, never logged or sent back, and the staging folder is always removed.
  // An existing profile with the same account number is only replaced when the owner said so (replace: true).
  if (urlPath === "/api/online/cemu/files" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "online") return json(res, 403, { error: ONLINE_LOCAL });
    let body; try { body = JSON.parse(await readBody(req, 96 * 1024)); } catch { return json(res, 400, { error: "Bad request (or the files are too big)." }); }
    const b64 = (v, size) => { try { const b = Buffer.from(String(v || ""), "base64"); return b.length === size ? b : null; } catch { return null; } };
    const otp = b64(body.otp, 1024), seeprom = b64(body.seeprom, 512);
    if (!otp || !seeprom) return json(res, 400, { error: "otp.bin must be 1024 bytes and seeprom.bin 512 bytes, from your own Wii U (Dumpling)." });
    const account = typeof body.account === "string" && body.account.length < 16384 ? body.account : "";
    const pid = /^PersistentId=(8[0-9a-fA-F]{7})\s*$/m.exec(account)?.[1]?.toLowerCase() || null;
    if (account && !pid) return json(res, 400, { error: "That account.dat has no PersistentId: use the one from usr/save/system/act/8000000X in your dump." });
    const services = typeof body.services === "string" && body.services.length < 16384 ? body.services : "";
    if (services && !/^\s*(<\?xml|<content)/.test(services)) return json(res, 400, { error: "That network_services.xml doesn't look right." });
    const service = ["pretendo", "own", "custom", "keep"].includes(body.service) ? body.service : "keep";   // own = Pretendo through your own server (proxy)
    const proxy = typeof body.proxy === "string" ? body.proxy.trim().slice(0, 200) : "";
    let before; try { before = await native.pretendoStatus(true); } catch (e) { return json(res, 409, { error: e.message }); }
    if (!before.installed) return json(res, 409, { error: "Cemu isn't installed (emulators/cemu/)." });
    const taken = pid && (before.accounts || []).find(a => (a.folder || "").toLowerCase() === pid || a.persistentId === parseInt(pid, 16));
    if (taken && body.replace !== true)
      return json(res, 409, { conflict: { id: pid, networkId: taken.networkId || "" }, error: `Cemu already has a Wii U profile ${pid}${taken.networkId ? ` (${taken.networkId})` : ""}.` });
    const stage = fs.mkdtempSync(path.join(CACHE_DIR, "cemu-import-"));
    let imported = null, importErr = null;
    try {
      fs.chmodSync(stage, 0o700);
      fs.writeFileSync(path.join(stage, "otp.bin"), otp, { mode: 0o600 });
      fs.writeFileSync(path.join(stage, "seeprom.bin"), seeprom, { mode: 0o600 });
      if (services) fs.writeFileSync(path.join(stage, "network_services.xml"), services, { mode: 0o600 });
      if (pid) {
        const act = path.join(stage, "mlc01", "usr", "save", "system", "act", pid);
        fs.mkdirSync(act, { recursive: true });
        fs.writeFileSync(path.join(act, "account.dat"), account, { mode: 0o600 });
      }
      imported = await native.pretendoImport(stage);
    } catch (e) { importErr = e; }
    finally { try { fs.rmSync(stage, { recursive: true, force: true }); } catch {} }   // keys never stay in the cache (removed before answering)
    if (importErr) return json(res, 400, { error: importErr.message });
    // The files are in; switching the server is a separate step that may need Cemu set up first (an active profile).
    let serviceError = null;
    if (service !== "keep") {
      try { await native.pretendoEnable(service === "own" ? { service: "pretendo", proxy } : { service, proxy: "" }); }
      catch (e) { serviceError = e.message; }
    }
    return json(res, 200, { ok: true, copied: imported.copied || [], accounts: imported.accounts || [], backup: imported.backup ? path.basename(imported.backup) : null,
      replaced: !!taken, serviceError, status: await native.pretendoStatus(true).catch(() => null) });
  }
  // 🏆 Owner: clear the cached RetroAchievements game lists (24 h cache) so new sets / hashes show up now.
  if (urlPath === "/api/ra/refresh" && req.method === "POST") {
    const session = readSession(req);
    if (session?.role !== "admin" || !sameOrigin(req) || req.headers["x-retro-hub"] !== "ra") return json(res, 403, { error: "Only the hub's owner can refresh the RetroAchievements lists." });
    return json(res, 200, { ok: true, removed: retroAch.clearLists() });
  }
  // 🗡️ Owner on this computer: open Dolphin set up for GBA netplay (Four Swords Adventures, everyone on their own PC).
  if (urlPath === "/api/online/dolphin-netplay" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "online") return json(res, 403, { error: ONLINE_LOCAL });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const bios = findGbaBios(ROOT);
    if (!bios.path) return json(res, 409, { error: bios.error });
    const ping = Number(body.ping) || 0;
    // Pad buffer: one unit = one frame (16.7 ms at 60 fps). Highest ping / 15, plus one frame of slack, as Dolphin's guide suggests.
    const buffer = ping > 0 ? Math.max(1, Math.min(40, Math.ceil(ping / 15) + 1)) : 0;
    try {
      const r = await native.dolphinNetplay({ bios: bios.path, players: Math.max(1, Math.min(4, Number(body.players) || 4)),
        nickname: String(session?.name || "").slice(0, 30), hostCode: String(body.hostCode || "").trim().slice(0, 8), buffer });
      return json(res, 200, { ok: true, buffer: buffer || null, settings: r.settings });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  // Owner on this computer: switch Cemu's active account to the Pretendo network service (backs up settings.xml).
  if (urlPath === "/api/pretendo/enable" && req.method === "POST") {
    const s = readSession(req);
    if (!localOwner(req, s) || req.headers["x-retro-hub"] !== "pretendo") return json(res, 403, { error: "Only the owner, on the hub's own computer, can change Cemu's settings." });
    try { await native.pretendoEnable(); return json(res, 200, { ok: true, ...(await native.pretendoStatus(true)) }); }
    catch (e) { return json(res, 409, { error: e.message }); }
  }
  // 🎮 Xbox 360 System Link rooms (core/net/syslink-routes.mjs): owner routes + hub-to-hub routes.
  if (urlPath.startsWith("/api/syslink") && await syslink.handle(req, res, urlPath)) return;
  // 🐝 RomSwarm path timing (core/net/discovery.mjs): another hub on this network times this tiny answer to pick
  // its fastest route to us. Hub-to-hub only (directLan), nothing about this hub in the reply, 120 a minute per address.
  if (urlPath === "/api/swarm/ping" && req.method === "GET") {
    if (!directLan(req)) return json(res, 403, { error: "Only for other hubs on this network." });
    if (pingThrottled(peerAddr(req))) return json(res, 429, { error: "Too many requests" });
    res.writeHead(204, { "Cache-Control": "no-store" }); return res.end();
  }
  if ((urlPath === "/api/link/claim" || urlPath === "/api/link/release") && req.method === "POST") {
    if (!directLan(req)) return json(res, 403, { error: "Link cable sessions only work between computers on the same network." });
    const ip = peerAddr(req);
    if (linkThrottled(ip)) return json(res, 429, { error: "Too many requests" });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const r = urlPath === "/api/link/claim" ? link.claim(body, ip) : link.release(body);
    if (r.status === 200) discovery.lobbiesChanged();
    const { status, ...rest } = r;
    return json(res, status, rest);
  }
  // Owner on this computer: host a link session, join one found on the LAN, or leave.
  if ((urlPath === "/api/link/host" || urlPath === "/api/link/join" || urlPath === "/api/link/stop") && req.method === "POST") {
    const s = readSession(req);
    if (!localOwner(req, s) || req.headers["x-retro-hub"] !== "link") return json(res, 403, { error: "Link sessions can only be started by the owner, from a browser on the hub's own computer." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    if (urlPath === "/api/link/stop") {
      if (link.joined) releaseSeat(link.joined);
      link.stop("stopped by the owner");
      native.stopGame();
      discovery.lobbiesChanged();
      return json(res, 200, { ok: true });
    }
    const lib = await library();
    try {
      if (urlPath === "/api/link/host") {
        const entry = lib.find(g => g.path === String(body.path || "") && isGbaGame(g));
        const file = entry && romFile(entry.path);
        if (!file) return json(res, 404, { error: "Pick a .gba, .gb or .gbc game from the server library." });
        const players = Math.max(2, Math.min(4, Number(body.players) | 0 || 4));
        const sha1 = await sha1File(file);
        if (link.joined) releaseSeat(link.joined);
        link.stop("replaced");
        await native.launch({ ...entry, system: "gbalink" }, file, { host: lanIp(), port: LINK_PORT, players, role: "server" });
        linkHostName = s.name;
        const h = link.host({ game: entry.name, system: entry.ext === "gba" ? "gba" : "gb", sha1, size: entry.size, players });
        discovery.lobbiesChanged();
        return json(res, 200, { ok: true, lobbyId: h.lobbyId, slot: 0, players, port: LINK_PORT, ip: lanIp() });
      }
      // join
      const l = discovery.list().find(x => x.is_lan && x.link && x.lobby_id === String(body.lobby_id || ""));
      if (!l) return json(res, 404, { error: "That link session isn't on the network any more." });
      const hostBase = new URL(l.connection_string).origin, hostIp = new URL(l.connection_string).hostname;
      let entry = null, file = null;
      for (const g of lib.filter(g => isGbaGame(g) && g.size === l.link.size)) {
        const f = romFile(g.path);
        if (f && await sha1File(f).catch(() => "") === l.link.sha1) { entry = g; file = f; break; }
      }
      if (!entry) return json(res, 404, { error: `You don't have this exact ROM ("${l.game_title}"). Link cables need the same file as the host: add it to your library (same SHA-1).` });
      const r = await fetch(`${hostBase}/api/link/claim`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lobby_id: l.lobby_id, hub: discovery.hubId, name: s.name, sha1: l.link.sha1, hb: 1 }), signal: AbortSignal.timeout(6000),
        redirect: "error" });
      const seat = await Guard.peerJson(r);
      if (!r.ok) return json(res, 409, { error: seat.error || `The host's hub said ${r.status}.` });
      const port = Number.isInteger(seat.port) && seat.port > 0 && seat.port < 65536 ? seat.port : LINK_PORT;
      const players = Math.max(2, Math.min(4, Number(seat.players) | 0 || 2));
      // 🐝 The emulator didn't start: give the seat back now instead of holding it for nobody.
      try { await native.launch({ ...entry, system: "gbalink" }, file, { host: hostIp, port, players, role: "client" }); }
      catch (e) { releaseSeat({ lobbyId: l.lobby_id, hostBase }); throw e; }
      link.setJoined({ lobbyId: l.lobby_id, game: l.game_title, host: l.host_name, hostIp, hostBase, slot: seat.slot, players, port,
        sha1: l.link.sha1, name: s.name });
      return json(res, 200, { ok: true, slot: seat.slot, players, host: hostIp, port });
    } catch (e) { return json(res, 409, { error: e.message || "Couldn't start the link session." }); }
  }
  if (urlPath === "/api/logout" && req.method === "POST") {
    res.setHeader("Set-Cookie", "hub=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    return json(res, 200, { ok: true });
  }
  // 🧭 Paths + 📦 Move RetroDuck (Guide > System): owner on this computer only (they read and change this PC's folders).
  if ((urlPath === "/api/paths/scan" || urlPath === "/api/paths/relink" || urlPath === "/api/relocate") && req.method === "POST") {
    const s = readSession(req);
    if (!localOwner(req, s) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "paths")
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    let b = null; try { b = JSON.parse(await readBody(req, 2048)); } catch {}
    // (never starting with "-": these go to apps.py / relocate.py as arguments and must not read as an option)
    const str = v => typeof v === "string" && v.length > 0 && v.length <= 600 && !/[\x00-\x1f]/.test(v) && !/^\s*-/.test(v);
    if (urlPath === "/api/paths/scan") {
      if (!str(b?.dir)) return json(res, 400, { error: "Pick a folder to look in." });
      const r = await native.appsRun(["paths", "--scan", b.dir], 60000);
      return json(res, r.ok ? 200 : 400, r);
    }
    if (urlPath === "/api/paths/relink") {
      if (!/^(install|custom|game|retroarch)$/.test(String(b?.kind)) || !/^[a-z0-9_-]{1,60}$/i.test(String(b?.id)) || !str(b?.exe))
        return json(res, 400, { error: "Bad request" });
      const r = await native.appsRun(["relink", b.kind, b.id, b.exe]);
      return json(res, r.ok ? 200 : 400, r);
    }
    // /api/relocate {to, go}: without go only checks (size, free space, same drive); with go the hub stops, and
    // launch.py hands the move to setup/relocate.py (copy -> check -> test start -> delete old, or one rename).
    if (!str(b?.to)) return json(res, 400, { error: "Type the new folder's full path." });
    const plan = await relocatePlan(b.to);
    if (!plan.ok || !b.go) return json(res, plan.ok ? 200 : 400, { ...plan, canRestart: updateCanRestart() });
    if (!updateCanRestart()) return json(res, 409, { error: UPDATE_NO_RESTART.replace("Update from", "Move it from") });
    try {
      fs.mkdirSync(path.join(ROOT, "run"), { recursive: true });
      fs.writeFileSync(path.join(ROOT, "run", "move-request.json"), JSON.stringify({ to: plan.to, at: Date.now() / 1000 }), { mode: 0o600 });
    } catch { return json(res, 500, { error: "Couldn't write the move request." }); }
    json(res, 202, { ok: true, to: plan.to });
    return shutdown(`the owner (${s.name}) is moving RetroDuck`, MOVE_EXIT, "RetroDuck is moving to a new folder. It starts again from there by itself.");
  }
  // 🔄 Update & Restart: launch.py installs the newest release while the hub is stopped (setup/update.py: GitHub
  // only, SHA-256, Defender, backup + journal, automatic rollback), then starts it again. The owner may press it on
  // this PC or from a device on the home network; never through a tunnel or proxy, never from another website.
  if (urlPath === "/api/update/apply" && req.method === "POST") {
    const s = readSession(req);
    if (!ownerNearby(req, s) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "update") return json(res, 403, { error: UPDATE_NEAR });
    if (!updateCanRestart()) return json(res, 409, { error: UPDATE_NO_RESTART });
    if (!process.env.RH_UPDATE_TEST_ZIP) {
      const st = await updateCheck(true);
      if (!st.ok) return json(res, 502, { error: st.error || "Couldn't reach GitHub. Try again in a minute." });
      if (st.state === "manual") return json(res, 409, { error: `${st.latest?.name || "The newest release"} has to be downloaded by hand.`, page: st.latest?.page || "" });
      if (st.state !== "newer" && st.state !== "unknown") return json(res, 409, { error: "This is already the newest RetroDuck." });
    }
    json(res, 202, { ok: true });
    return shutdown(`the owner (${s.name}) pressed Update & Restart`, UPDATE_EXIT, "RetroDuck is updating. It'll be back in a minute or two.");
  }
  // Shut the whole server down. Allowed for (a) stop.py on this same computer, which proves itself with the
  // random token in run/retro-hub.json and must connect over loopback, or (b) a signed-in owner (admin)
  // pressing "Shut down server" (custom header = no cross-site form can trigger it).
  if (urlPath === "/api/shutdown" && req.method === "POST") {
    const s = readSession(req);
    const byToken = isLoopback(req) && typeof req.headers["x-shutdown-token"] === "string"
      && same(req.headers["x-shutdown-token"], SHUTDOWN_TOKEN);
    const byAdmin = s?.role === "admin" && req.headers["x-retro-hub"] === "shutdown";
    if (!byToken && !byAdmin) return json(res, 403, { error: "Not allowed." });
    json(res, 202, { ok: true });
    return shutdown(byAdmin ? `the owner (${s.name}) shut the server down` : "stop script");
  }
  // Native emulators: start / stop a game on this computer. Owner only, from a browser on this same computer
  // (it has to capture the emulator's window anyway), and a custom header so no other site can trigger it.
  if ((urlPath === "/api/native/launch" || urlPath === "/api/native/stop" || urlPath === "/api/native/window" || urlPath === "/api/native/setup") && req.method === "POST") {
    const s = readSession(req);
    if (!localOwner(req, s) || req.headers["x-retro-hub"] !== "native") return json(res, 403, { error: "Native emulators can only be started by the owner, from a browser on the hub's own computer." });
    if (urlPath === "/api/native/stop") return json(res, 200, { ok: true, stopped: native.stopGame() });
    // 🧰 Pre-flight wizard buttons: action "provision" (set up now + mark the first run done) or "first-boot"
    // (open the emulator with no game for its own first-run window).
    if (urlPath === "/api/native/setup") {
      if (!sameOrigin(req)) return json(res, 403, { error: "Bad origin" });
      let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
      const system = String(b.system || "");
      if (!isNativeSys(system) || system === "pc") return json(res, 400, { error: "That console doesn't use a native emulator." });
      const le = b.path ? libEntry(String(b.path), s) : null;
      const opts = { system, game: le?.file, players: Number(b.players) || undefined, headless: !!b.headless };
      try {
        if (b.action === "first-boot") return json(res, 200, await native.firstBoot(opts));
        if (b.action === "provision") return json(res, 200, await native.provision(opts));
        if (b.action === "achievements") return json(res, 200, await native.achievements(opts, !!b.on));
        return json(res, 400, { error: "Unknown action" });
      } catch (e) { return json(res, 409, { error: e.message }); }
    }
    if (urlPath === "/api/native/window") {
      let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
      return native.setWindow(!!b.show) ? json(res, 200, { ok: true }) : json(res, 409, { error: "No headless game is running." });
    }
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    // body.system: the console the host picked for this game ("Console" in Host a game). Any native console that
    // takes the file's extension can run it, so a GBA game from the browser folders can be played in VBA-M
    // (gbalink), a DS game in melonDS (ndsnative), and a game listed under a native console in another emulator.
    const want = String(body.system || "");
    const findIn = list => list.find(g => g.path === String(body.path || ""));
    // A game added since the last scan (or a PC game just added with apps.py) is found after a fresh one.
    const found = findIn(await library()) || findIn(await library(true));
    let entry = null;
    if (found?.app) entry = found;
    else if (found && want && want !== found.system) {
      if (!isNativeSys(want)) return json(res, 400, { error: `${SYSTEMS[want]?.label || "That console"} plays in the browser, not in a native emulator.` });
      if (!takesExt(want, found.ext)) return json(res, 400, { error: `${SYSTEMS[want].label} can't run .${found.ext} files.` });
      entry = { ...found, system: want };
    } else if (found?.native) entry = found;
    // 🤝 Co-op ROM hack: launch a patched copy (cache/coop/) with the hack's Project64 cheats switched on.
    let coop = null;
    if (body.coop && found && !found.app) {
      try {
        coop = await RomHack.prepareCoop({ hacks: await RomHack.loadHacks(COOP_FILE), romPath: romFile(found.path),
          hackId: String(body.coop.hack || ""), variantId: String(body.coop.variant || ""), patchesDir: PATCHES_DIR,
          coopDir: path.join(CACHE_DIR, "coop"), emuDirs: [process.env.EMULATORS_DIR, path.join(ROOT, "emulators")] });
      } catch (e) { return json(res, 409, { error: e.message }); }
      entry = { ...found, system: coop.system, name: coop.name };
    }
    // 🧩 A patched copy the owner made in Host a game (Patches & variants).
    let variant = null;
    if (!coop && body.variant && found && !found.app) {
      variant = await Variants.variantFile(VARIANTS_DIR, String(body.variant));
      if (!variant) return json(res, 409, { error: "The patched copy is gone (cache/variants was cleared?). Pick the patches again." });
      entry = { ...(entry || found), name: path.basename(variant, path.extname(variant)) };
    }
    const file = coop ? coop.file : variant || (entry && (entry.app ? null : romFile(entry.path)));
    if (!entry || (!entry.app && !file)) return json(res, 404, { error: "That game isn't in the library (or isn't for a native emulator)." });
    // 🗡️ GBA screens mode (Four Swords Adventures...): Dolphin with every port as an integrated GBA.
    let gba = null;
    if (body.gba) {
      const g = entry.system && ["gc"].includes(entry.system) ? gbaGame(file) : null;
      if (!g) return json(res, 400, { error: "GBA screens mode is for GameCube games that use Game Boy Advance controllers." });
      const bios = findGbaBios(ROOT);
      if (!bios.path) return json(res, 409, { error: bios.error });
      gba = { bios: bios.path, players: Math.max(1, Math.min(g.players, Number(body.gba.players) || g.players)) };
    }
    try { return json(res, 200, { ok: true, ...(await native.launch(entry, file, null, { headless: !!body.headless, gba, fair: !!body.fair,
      players: Number.isInteger(body.players) && body.players >= 1 && body.players <= 4 ? body.players : 0 })),
      ...(gba ? { gba: { players: gba.players } } : {}),
      ...(coop ? { coop: { name: coop.name, cheats: coop.cheats?.count || 0 } } : {}) }); }
    catch (e) { return json(res, 409, { error: e.message }); }
  }
  // 🐣 A duckling shares the main hub's library settings and follows its changes, but never writes them: two
  // processes saving library-folders.json / library-hidden.json / covers / patches would undo each other.
  if (DUCKLING && req.method === "POST" && (urlPath === "/api/library/folders" || urlPath === "/api/library/hide"
      || urlPath.startsWith("/api/covers") || urlPath.startsWith("/api/patcher/")))
    return json(res, 409, { error: "This is a duckling. Change library folders, hidden games, covers and patches on the main hub; ducklings pick the changes up by themselves." });
  // Owner, from a browser on the hub's own computer (it names folders on this PC): set or clear a console's folder.
  if (urlPath === "/api/library/folders" && req.method === "POST") {
    const s = readSession(req);
    if (!localOwner(req, s) || req.headers["x-retro-hub"] !== "library") return json(res, 403, { error: LOCAL_ONLY });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const sys = String(body.system || "");
    if (!SYSTEMS[sys] || sys === "pc") return json(res, 400, { error: "Unknown console." });
    if (body.dir) {
      const dir = path.resolve(String(body.dir));
      let st; try { st = fs.statSync(dir); } catch {}
      if (!st?.isDirectory()) return json(res, 400, { error: "That folder doesn't exist." });
      libFolders[sys] = dir;
    } else delete libFolders[sys];
    try { saveLibFolders(); } catch (e) { return json(res, 500, { error: `Couldn't save ${path.basename(LIB_FOLDERS_FILE)}: ${e.code || e.message}` }); }
    invalidateLibrary(); libFoldersGen = libGen; refreshLibrary();
    return json(res, 200, { ok: true, dir: libFolders[sys] || null });
  }
  // Owner: hide a game from the library or show it again (custom header: no other site can send this).
  if (urlPath === "/api/scores" && req.method === "POST") {
    const s = readSession(req);
    if (!s || req.headers["x-retro-hub"] !== "scores" || !sameOrigin(req)) return json(res, 403, { error: "Sign in first." });
    if (DUCKLING) return json(res, 409, { error: "Add scores on the main hub (ducklings share its boards but can't write them)." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const sg = await scoreGame(s, body.path);
    if (!sg) return json(res, 404, { error: "That game isn't available to you." });
    try {
      const crc = await scores.crcOf(sg.f);
      // Typed in by the player: always unverified ("manual").
      const e = scores.add({ acct: s.id, name: s.name, system: sg.g.system, crc, title: sg.g.name, score: body.score });
      return json(res, 200, { ok: true, score: e.score, verified: e.verified });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (urlPath === "/api/pond" && req.method === "POST") {
    const s = readSession(req);
    if (s?.role !== "admin" || req.headers["x-retro-hub"] !== "pond" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner can change the Pond." });
    if (DUCKLING) return json(res, 409, { error: "This is a duckling. Set up the Pond on the main hub." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    pondNow();
    const lib = await library();                     // the first scan may still be running right after start
    if (typeof body.on === "boolean") pond.on = body.on;
    if (typeof body.title === "string") pond.title = body.title.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60);
    for (const p of (Array.isArray(body.remove) ? body.remove : []).map(String).slice(0, 500)) pond.games.delete(p);
    for (const p of (Array.isArray(body.add) ? body.add : []).map(String).slice(0, 100)) {
      if (pond.games.has(p)) continue;
      if (pond.games.size >= POND_MAX) return json(res, 400, { error: `The Pond holds up to ${POND_MAX} games.` });
      const g = lib.find(x => x.path === p);
      if (!pondPlayable(g)) return json(res, 400, { error: `${g ? g.name : "That game"} can't be in the Pond: only browser games can (they run on each player's own device).` });
      pond.games.add(p);
    }
    try { savePond(); } catch (e) { return json(res, 500, { error: `Couldn't save pond.json: ${e.code || e.message}` }); }
    return json(res, 200, { ok: true, on: pond.on, title: pond.title, count: pond.games.size });
  }
  if (urlPath === "/api/library/hide" && req.method === "POST") {
    const s = readSession(req);
    if (s?.role !== "admin" || req.headers["x-retro-hub"] !== "library" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner can hide games." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const paths = (Array.isArray(body.paths) ? body.paths : [body.path]).map(String).filter(p => p && p.length < 1024).slice(0, 500);
    if (!paths.length) return json(res, 400, { error: "No game given." });
    for (const p of paths) body.hidden ? libHidden.add(p) : libHidden.delete(p);
    try { saveLibHidden(); } catch (e) { return json(res, 500, { error: `Couldn't save ${path.basename(LIB_HIDDEN_FILE)}: ${e.code || e.message}` }); }
    return json(res, 200, { ok: true, hidden: libHidden.size });
  }
  if (urlPath.startsWith("/api/covers") && req.method === "POST") {
    const session = readSession(req);
    if (session?.role !== "admin" || req.headers["x-retro-hub"] !== "covers" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner can change covers." });
    try {
      if (urlPath === "/api/covers") {
        const body = JSON.parse(await readBody(req));
        coverArt.setAuto(body.auto);
        coverArt.want(libCache.list.filter(g => !g.cover && !g.app));      // queue the missing covers (no rescan needed)
        return json(res, 200, coverArt.status());
      }
      const q = new URL(req.url, "http://x").searchParams;
      const le = libEntry(q.get("path"), session);
      if (!le) return json(res, 404, { error: "That game isn't in the library." });
      if (urlPath === "/api/covers/upload") coverArt.saveManual(le.system, le.entry.name, await readRaw(req, 8 * 1024 * 1024));
      else if (urlPath === "/api/covers/remove") coverArt.removeManual(le.system, le.entry.name);
      else return json(res, 404, { error: "Not found" });
      // Update the listed cover now (a cover next to the ROM still wins); the next scan picks it up anyway.
      const g = libCache.list.find(x => x.path === le.entry.path);
      if (g && (!g.cover || g.cover.startsWith("~cache/"))) { const c = coverArt.find(g.system, g.name); g.cover = c ? "~cache/" + c : null; }
      return json(res, 200, { ok: true, cover: g?.cover || null });
    } catch (e) { return json(res, 400, { error: e.message === "too big" ? "That image is too big (8 MB max)." : e.message || "Bad request" }); }
  }
  // 🩹 Patcher (core/library/patcher.mjs): owner only. Patch file / finished ROM in the body (raw bytes), or a catalog id.
  if (urlPath.startsWith("/api/patcher/") && req.method === "POST") {
    const session = readSession(req);
    if (session?.role !== "admin" || req.headers["x-retro-hub"] !== "patcher" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner can patch games." });
    const qs = new URL(req.url, "http://x").searchParams;
    const le = libEntry(qs.get("path"), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    if (le.entry.patched) return json(res, 409, { error: "Pick the original game, not a patched copy." });
    const relOf = name => path.posix.join(path.posix.dirname(le.entry.path), "patched", "%CAT%", name);
    const done = r => {
      invalidateLibrary();
      return json(res, 200, { ok: true, name: r.name, category: r.category, path: relOf(r.name).replace("%CAT%", r.category), hashes: r.hashes,
        header: r.header || null, reused: !!r.reused, archipelago: r.archipelago || null, folder: path.dirname(r.file) });
    };
    try {
      if (urlPath === "/api/patcher/apply") {
        let data; try { data = await readRaw(req, 64 * 1024 * 1024); } catch { return json(res, 413, { error: "That patch file is too big." }); }
        const name = path.basename(decodeURIComponent(String(req.headers["x-file-name"] || "patch"))).slice(0, 150);
        if (!Patcher.PATCH_UPLOAD_EXTS.test(name)) return json(res, 400, { error: "That isn't a patch file (.ips .ebp .bps .ups .ppf .aps .xdelta .vcdiff .bdf .ap*)." });
        const r = await Patcher.applyToLibrary({ romFile: le.file, system: le.system, patch: data, patchName: name, category: qs.get("category"), label: qs.get("label") || "", header: qs.get("header") || "auto" });
        // Keep the patch with the hub's others, so the 🧩 Patches & variants box finds it too.
        try {
          const keep = path.join(PATCHES_DIR, le.system, path.basename(le.file, path.extname(le.file)).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_"));
          fs.mkdirSync(keep, { recursive: true }); fs.writeFileSync(path.join(keep, name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")), data);
        } catch {}
        return done(r);
      }
      if (urlPath === "/api/patcher/online") {
        const id = qs.get("id");
        const entry = (await Patcher.loadCatalog(PATCH_CATALOGS)).find(e => e.id === id);
        if (!entry) return json(res, 404, { error: "That patch isn't in the catalog." });
        const got = await Patcher.fetchCatalogPatch(entry, path.join(PATCHES_DIR, "catalog-downloads", entry.id.replace(/[^\w.-]/g, "_")));
        const r = await Patcher.applyToLibrary({ romFile: le.file, system: le.system, patch: got.data, patchName: path.basename(got.file), category: qs.get("category") || entry.category,
          label: entry.name, header: qs.get("header") || "auto", expect: entry.base });
        return done(r);
      }
      if (urlPath === "/api/patcher/import") {
        let data; try { data = await readRaw(req, 128 * 1024 * 1024); } catch { return json(res, 413, { error: "That file is too big." }); }
        const name = path.basename(decodeURIComponent(String(req.headers["x-file-name"] || ""))).slice(0, 150);
        const r = await Patcher.importRom({ romFile: le.file, data, fileName: name, category: qs.get("category") || "randomizer",
          okExt: ext => takesExt(le.system, ext) || ext === le.ext });
        return done(r);
      }
      return json(res, 404, { error: "Not found" });
    } catch (e) { return json(res, e instanceof Patcher.PatchError ? 409 : 500, { error: e.message }); }
  }
  // 🌍 Internet link (owner on this computer): GET status, POST {on:true|false} starts / stops a Cloudflare quick tunnel.
  // 🎮 Guest Steam session (owner on this computer, Windows): core/runner/steam_guest.py closes the owner's Steam, hides
  // their saved login for a friend to sign into their own, and on "end" puts everything back. One call at a time.
  if (urlPath === "/api/steam-guest" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || session.guest || req.headers["x-retro-hub"] !== "steam-guest" || !sameOrigin(req))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    let b = null; try { b = JSON.parse(await readBody(req, 256)); } catch {}
    const action = ["status", "start", "end"].includes(b?.action) ? b.action : null;
    if (!action) return json(res, 400, { error: "Bad request" });
    if (process.platform !== "win32") return json(res, 200, { ok: false, supported: false, error: "Guest Steam sessions are Windows-only for now." });
    if (steamGuestBusy) return json(res, 409, { error: "Steam is still switching. Give it a moment." });
    steamGuestBusy = true;
    try { return json(res, 200, await runSteamGuest(action)); } finally { steamGuestBusy = false; }
  }
  if (urlPath === "/api/tunnel" && (req.method === "GET" || req.method === "POST")) {
    const session = readSession(req);
    if (!localOwner(req, session) || (req.method === "POST" && (req.headers["x-retro-hub"] !== "tunnel" || !sameOrigin(req))))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    if (PUBLIC_URL) return json(res, 200, { state: "fixed", url: PUBLIC_URL, error: "", found: true });
    if (req.method === "POST") {
      let b = null; try { b = JSON.parse(await readBody(req, 256)); } catch {}
      if (!b || typeof b.on !== "boolean") return json(res, 400, { error: "Bad request" });
      return json(res, 200, b.on ? quickTunnel.start() : quickTunnel.stop());
    }
    return json(res, 200, quickTunnel.status());
  }
  // 🏠 Wi-Fi name (owner on this computer): GET status, POST {name} sets / clears http://<name>.local (core/net/localname.mjs).
  if (urlPath === "/api/localname" && (req.method === "GET" || req.method === "POST")) {
    const session = readSession(req);
    if (!localOwner(req, session) || (req.method === "POST" && (req.headers["x-retro-hub"] !== "localname" || !sameOrigin(req))))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    if (!localName) return json(res, 200, { state: "unavailable", name: "", url: "", error: DUCKLING ? "Ducklings use the main hub's name." : "This hub only listens on this computer (localhost / tunnel mode)." });
    if (req.method === "POST") {
      let b = null; try { b = JSON.parse(await readBody(req, 256)); } catch {}
      if (!b || typeof b.name !== "string") return json(res, 400, { error: "Bad request" });
      const r = localName.set(b.name);
      if ((r.error && r.state !== "taken") || !r.name) return json(res, 200, r);   // refused, or switched off: nothing to check
      await new Promise(r => setTimeout(r, 1300));       // the name check takes ~1 s: answer with its result
    }
    return json(res, 200, localName.status());
  }
  // 💬 Owner on this computer: stream chat settings (Twitch channel, chat commands, rewards) and the speedrun timer.
  if ((urlPath === "/api/streamchat" || urlPath === "/api/overlay/timer" || urlPath === "/api/overlay/theme") && (req.method === "GET" || req.method === "POST")) {
    const session = readSession(req);
    if (!localOwner(req, session) || (req.method === "POST" && (req.headers["x-retro-hub"] !== "overlay" || !sameOrigin(req))))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    if (urlPath === "/api/overlay/theme") {
      if (req.method === "POST") {
        let b = null; try { b = JSON.parse(await readBody(req, 2048)); } catch {}
        const t = cleanOvTheme(b);
        if (!t) return json(res, 400, { error: "Bad request" });
        if (JSON.stringify(t) !== JSON.stringify(ovTheme)) {
          ovTheme = t;
          try { fs.writeFileSync(OV_THEME_FILE, JSON.stringify(t)); } catch {}
          overlayPush();
        }
      }
      return json(res, 200, { theme: ovTheme });
    }
    if (urlPath === "/api/overlay/timer") {
      if (req.method === "POST") { let b = {}; try { b = JSON.parse(await readBody(req, 512)); } catch {} streamTools.timerAct(String(b.act || "")); }
      return json(res, 200, { timer: streamTools.timerState() });
    }
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await readBody(req, 8192)); } catch { return json(res, 400, { error: "Bad request" }); }
      if (!b || typeof b !== "object" || Array.isArray(b)) return json(res, 400, { error: "Bad request" });
      streamTools.update(b);
    }
    return json(res, 200, { ...streamTools.settings(), catalog: FX_CATALOG });
  }
  // 🖼 The bezel for the game in a lobby, for that lobby's HOST only (their play screen frames the game with it).
  // 204 = not on this PC yet (it's being fetched; ask again in a few seconds). Only cached PNGs the bezel module
  // saved are ever sent; the room's game decides which, never a path from the request.
  if (urlPath === "/api/bezel" && (req.method === "GET" || req.method === "HEAD")) {
    const session = readSession(req);
    const r = session && rooms.get(cleanCode(new URL(req.url, "http://x").searchParams.get("room")));
    if (!r || !r.host || r.host.key !== session.id) return json(res, 403, { error: "Only the lobby's host." });
    const b = overlayBezel(r), f = b && bezels.fileById(b.id);
    if (!f) { res.writeHead(204, { "Cache-Control": "no-store" }); return res.end(); }
    res.setHeader("X-Bezel-Kind", b.kind);
    return sendFile(req, res, f, "private, max-age=3600");
  }
  // 📺 Owner on this computer: make a new overlay key (old OBS links stop working).
  if (urlPath === "/api/overlay/link/reset" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "overlay" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    overlayKey.reset(); dockKey.reset(); botKey.reset();
    for (const s of overlayStreams) { try { s.res.end(); } catch {} }
    return json(res, 200, { ok: true, key: overlayKey.get(), dock: dockKey.get(), bot: botKey.get(), port: PORT, publicUrl: streamOrigin() });
  }
  // 🔳 Force QR / 🎨 custom layout / 🖼 PNG layers: owner on this computer, X-Retro-Hub: overlay, same origin.
  if ((urlPath === "/api/overlay/qr" || urlPath === "/api/overlay/custom" || urlPath === "/api/overlay/png" || urlPath === "/api/overlay/saved" || urlPath === "/api/overlay/live"
    || urlPath === "/api/overlay/namecheck" || urlPath === "/api/overlay/testjoin") && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "overlay" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    const qs = new URL(req.url, "http://x").searchParams;
    // 🛡 the setup wizard's "try a name": what the stream would show for it, with the saved blocked words
    if (urlPath === "/api/overlay/namecheck") {
      let b; try { b = JSON.parse(await readBody(req, 512)); } catch { return json(res, 400, { error: "Bad request" }); }
      const name = String(b?.name ?? "").slice(0, 40);
      const blocked = streamTools.nameBlocked(name);
      return json(res, 200, { blocked, shown: blocked ? "Player 2" : name });
    }
    // 🧪 "Test a fake player join": a pop-up on every overlay (OBS, second PCs), nothing else changes
    if (urlPath === "/api/overlay/testjoin") {
      const msg = `event: toast\ndata: ${JSON.stringify({ kind: "join", text: "🦆 TestDuck took a seat (test)" })}\n\n`;
      for (const s of overlayStreams) { try { s.res.write(msg); } catch {} }
      return json(res, 200, { ok: true, overlays: overlayStreams.size });
    }
    // 📡 second PC: {on, nets:{lan,vpn}} changes the setting (open second-PC pages are ended and reconnect if still
    // allowed), {rotate:true} makes a new live key (old links stop), {reload:true} reloads every second-PC page.
    if (urlPath === "/api/overlay/live") {
      let b; try { b = JSON.parse(await readBody(req, 512)); } catch { return json(res, 400, { error: "Bad request" }); }
      if (b?.rotate === true) { liveKey.reset(); liveEndAll(); }
      else if (b?.reload === true) liveReloadAll();
      else {
        if (typeof b?.on === "boolean") ovLive.on = b.on;
        if (b?.nets && typeof b.nets === "object") ovLive.nets = { lan: b.nets.lan === true, vpn: b.nets.vpn === true };
        saveOvLive(); liveEndAll();
      }
      return json(res, 200, liveInfo());
    }
    // 💾 saved customs: {name, layout} adds (or replaces the one with that name), {remove: id} deletes
    if (urlPath === "/api/overlay/saved") {
      let b; try { b = JSON.parse(await readBody(req, 32 * 1024)); } catch { return json(res, 400, { error: "Bad request" }); }
      if (typeof b?.remove === "string") ovSaved = ovSaved.filter(x => x.id !== b.remove);
      else {
        const name = cleanSavedName(b?.name);
        if (!name) return json(res, 400, { error: "Give the layout a name." });
        if (!b?.layout || typeof b.layout !== "object") return json(res, 400, { error: "Bad request" });
        const { widgets, pngs, webs, studio } = cleanOvCustom(b.layout, ovCustom);
        const old = ovSaved.find(x => x.name.toLowerCase() === name.toLowerCase());
        if (!old && ovSaved.length >= OV_SAVED_MAX) return json(res, 409, { error: `You have ${OV_SAVED_MAX} saved layouts: delete one first.` });
        const item = { id: old?.id || crypto.randomBytes(6).toString("base64url"), name, at: Date.now(), layout: { widgets, pngs: pngs.map(({ v, ...p }) => p), webs, studio } };
        ovSaved = old ? ovSaved.map(x => x === old ? item : x) : [...ovSaved, item];
      }
      saveOvSaved();
      return json(res, 200, { ok: true, saved: ovSaved });
    }
    if (urlPath === "/api/overlay/qr") {
      let b; try { b = JSON.parse(await readBody(req, 256)); } catch { return json(res, 400, { error: "Bad request" }); }
      ovForceQr = b?.on === true; ovChanged();
      return json(res, 200, { ok: true, force: ovForceQr });
    }
    if (urlPath === "/api/overlay/custom") {
      let b; try { b = JSON.parse(await readBody(req, 16 * 1024)); } catch { return json(res, 400, { error: "Bad request" }); }
      ovCustom = cleanOvCustom(b, ovCustom); saveOvCustom(); ovChanged();
      return json(res, 200, { ok: true, custom: ovCustom });
    }
    const slot = Number(qs.get("slot"));
    if (![1, 2, 3].includes(slot)) return json(res, 400, { error: "Pick PNG slot 1, 2 or 3." });
    const f = path.join(OV_ASSETS, `slot_${slot}.png`), p = ovCustom.pngs.find(x => x.slot === slot);
    if (qs.get("remove") === "1") {
      try { fs.unlinkSync(f); } catch {}
      p.v = 0; saveOvCustom(); ovChanged();
      return json(res, 200, { ok: true, custom: ovCustom });
    }
    const buf = await readBytes(req, OV_PNG_MAX).catch(() => null);
    if (buf === null) return json(res, 413, { error: "That picture is over 2 MB." });
    if (!pngOk(buf)) return json(res, 400, { error: "That isn't a PNG picture (up to 4096x4096)." });
    try { fs.mkdirSync(OV_ASSETS, { recursive: true }); fs.writeFileSync(f, buf); } catch { return json(res, 500, { error: "Couldn't save the picture." }); }
    p.v = Date.now(); p.on = true; saveOvCustom(); ovChanged();
    return json(res, 200, { ok: true, custom: ovCustom });
  }
  // These POSTs sat below the GET-only line, so they always got 405 (moved here 2026-11-19).
  if (urlPath === "/api/variants/make" && req.method === "POST") {
    const session = readSession(req);
    if (session?.role !== "admin" || req.headers["x-retro-hub"] !== "variants" || !sameOrigin(req)) return json(res, 403, { error: "Only the owner can patch games." });
    let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: "Bad request" }); }
    const le = libEntry(String(body.path || ""), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    try {
      const v = await Variants.makeVariant({ romFile: le.file, system: le.system, hubPatches: PATCHES_DIR, ids: body.patches, variantsDir: VARIANTS_DIR });
      return json(res, 200, { ok: true, id: v.id, name: v.name, file: path.basename(v.file), cached: v.cached });
    } catch (e) { return json(res, e instanceof Variants.PatchError ? 409 : 500, { error: e.message }); }
  }
  if (urlPath === "/api/coop/patch-file" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "coop") return json(res, 403, { error: COOP_LOCAL });
    let data; try { data = await readRaw(req, 16 * 1024 * 1024); } catch { return json(res, 413, { error: "That file is too big for a patch." }); }
    const name = path.basename(String(req.headers["x-file-name"] || "")).replace(/[^\w .()'-]/g, "_").slice(0, 120);
    const hacks = await RomHack.loadHacks(COOP_FILE);
    const sha = crypto.createHash("sha256").update(data).digest("hex");
    const v = hacks.flatMap(h => h.variants).find(x => x.patch.sha256 === sha);
    let dest = v ? v.patch.file : null;
    // A cheat list: kept when it has a section and group a listed hack needs.
    if (!dest && /\.cht$/i.test(name) && data.length < 2 * 1024 * 1024) {
      const text = data.toString("latin1");
      if (hacks.flatMap(h => h.variants).some(x => x.cheats && RomHack.parseCheatSection(text, x.cheats.section, x.cheats.group).length)) dest = name || "cheats.cht";
    }
    if (!dest) return json(res, 400, { error: "That isn't a patch (or cheat list) of a co-op hack in the list: its checksum doesn't match. Nothing was saved." });
    fs.mkdirSync(PATCHES_DIR, { recursive: true });
    fs.writeFileSync(path.join(PATCHES_DIR, path.basename(dest)), data);
    return json(res, 200, { ok: true, saved: path.basename(dest), variant: v ? v.name : null });
  }
  // 📥 Setup wizard: download emulators (official sites only), free games and free BIOS replacements. Owner, on the
  // hub's own computer (loopback Host, not cross-site), POST with the custom header; setup/getstuff.py does the checks.
  if (urlPath === "/api/get/list" || urlPath === "/api/get/status" || urlPath === "/api/get/start" || urlPath === "/api/get/cores") {
    const s = readSession(req);
    if (!localOwner(req, s) || !Guard.overlayAllowed(req, PORT)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    if (urlPath === "/api/get/list" && req.method === "GET") {
      const l = await getJob.list();
      if (l?.ok) l.browserCores = coresInfo();
      return json(res, l?.ok ? 200 : 500, l);
    }
    if (urlPath === "/api/get/status" && req.method === "GET") return json(res, 200, { ...getJob.status(), cores: coresJob });
    if (req.method !== "POST" || req.headers["x-retro-hub"] !== "get" || !sameOrigin(req)) return json(res, 403, { error: "Not allowed." });
    if (urlPath === "/api/get/cores") { startCores(); return json(res, 202, { ok: true }); }
    let b = null; try { b = JSON.parse(await readBody(req, 4096)); } catch {}
    const r = await getJob.start(b?.ids);
    return json(res, r.ok ? 202 : 409, r);
  }
  // 🔎 "Use it" on an installed emulator (above the GET-only line, so the POST reaches it).
  if (urlPath === "/api/emulators/use" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "emulators" || !sameOrigin(req))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    let b = null; try { b = JSON.parse(await readBody(req, 2048)); } catch {}
    if (!b || !/^[a-z0-9_-]{1,40}$/.test(String(b.id || "")) || typeof b.exe !== "string" || b.exe.length > 600 || /[\x00-\x1f]/.test(b.exe))
      return json(res, 400, { error: "Bad request" });
    const r = b.id === "retroarch" ? await native.appsRun(["set-retroarch", b.exe]) : await native.appsRun(["use-install", b.id, b.exe]);
    return json(res, r.ok ? 200 : 400, r);
  }
  // 🏹 Quiver: {action:"open"} opens Quiver itself (the player installs games there); otherwise add the ports and
  // recomps it installed as PC games that start through Quiver (apps.py open-quiver / use-quiver).
  if (urlPath === "/api/emulators/quiver" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "emulators" || !sameOrigin(req))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    let b = null; try { b = JSON.parse(await readBody(req, 256)); } catch {}
    if (b?.action === "open") { const o = await native.appsRun(["open-quiver"]); return json(res, o.ok ? 200 : 400, o); }
    const r = await native.appsRun(["use-quiver"]);
    if (r.ok) { invalidateLibrary(); refreshLibrary(); }
    return json(res, r.ok ? 200 : 400, r);
  }
  // 🎮 Use EmuDeck (Linux): its launchers for emulators not set up yet, and its roms/<console> folders as library
  // folders for consoles the owner hasn't set (only folders with games in them; EmuDeck makes ~150 empty ones).
  if (urlPath === "/api/emulators/emudeck" && req.method === "POST") {
    const session = readSession(req);
    if (!localOwner(req, session) || req.headers["x-retro-hub"] !== "emulators" || !sameOrigin(req))
      return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    const r = await native.appsRun(["use-emudeck"]);
    if (!r.ok) return json(res, 400, r);
    const folders = [];
    let subs = [];
    try { subs = fs.readdirSync(r.roms, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
    for (const d of subs) {
      const sys = DIR_TO_SYS[norm(d.name)];
      if (!sys || !SYSTEMS[sys] || sys === "pc" || libFolders[sys]) continue;
      const dir = path.join(r.roms, d.name);
      let games = false;
      try { games = fs.readdirSync(dir).some(f => !/\.txt$/i.test(f) && !f.startsWith(".")); } catch {}
      if (!games) continue;
      libFolders[sys] = dir; folders.push(SYSTEMS[sys].label);
    }
    if (folders.length) {
      try { saveLibFolders(); } catch (e) { return json(res, 500, { error: `Couldn't save ${path.basename(LIB_FOLDERS_FILE)}: ${e.code || e.message}` }); }
      invalidateLibrary(); libFoldersGen = libGen; refreshLibrary();
    }
    return json(res, 200, { ok: true, used: r.used, folders });
  }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }

  const session = readSession(req);
  if (!session && !PUBLIC_PATHS.has(urlPath)) {
    if (urlPath === "/" || urlPath.endsWith(".html")) {
      res.writeHead(302, { Location: "/login.html?next=" + encodeURIComponent(req.url) }); return res.end();
    }
    return json(res, 401, { error: "Login required" });
  }

  if (urlPath === "/api/me") return json(res, 200, { ...session, library: canLibrary(session), version: APP_VERSION,
    canUnlock: !!ADMIN_PASSWORD && session.role !== "admin", momma: MOMMADOCK && session.role === "admin",
    node: !!nodeAgent && localOwner(req, session) });
  if (urlPath === "/api/momma/nodes") {
    if (!momma) return json(res, 404, { error: "This hub is not a MommaDock." });
    if (session.role !== "admin") return json(res, 403, { error: "Only the hub's owner can see nodes." });
    return json(res, 200, { self: { name: momma.name, id: momma.fp }, nodes: momma.list() });
  }
  if (urlPath === "/api/node/state") {
    if (!nodeAgent) return json(res, 404, { error: "Duckling node is off on this hub (RH_NODE=1 turns it on)." });
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on this computer, can see this." });
    return json(res, 200, nodeAgent.state());
  }
  // 🦆 MommaDock board: the ducks this hub hears on the LAN. Owner only (it lists LAN addresses and who is playing).
  if (urlPath === "/api/momma/ducks") {
    if (!MOMMADOCK) return json(res, 404, { error: "This hub is not a MommaDock. Start it with MOMMADOCK=1." });
    if (session.role !== "admin") return json(res, 403, { error: "Only the hub's owner can see the MommaDock board." });
    return json(res, 200, { self: { name: DUCKLING || null, version: APP_VERSION, presence: LAN_PRESENCE,
      lan: process.env.LAN_DISCOVERY !== "0" && !loopbackOnly }, ducks: discovery.ducks() });
  }
  if (urlPath === "/api/config") return json(res, 200, { iceServers: iceServers(), steamGuest: process.platform === "win32", tether: TETHER ? { url: TETHER.url } : null, maxPlayers: MAX_PLAYERS, publicUrl: publicUrlNow(),
    // the Wi-Fi name only for people on this network (never through a tunnel / proxy): invite links from localhost use it
    localUrl: localName && !Guard.viaProxy(req) && PRIVATE_IP.test(String(req.socket.remoteAddress || "")) ? localName.url() : "",
    systems: Object.fromEntries(Object.entries(SYSTEMS).map(([k, v]) => [k, v.label])),
    nativeSystems: Object.keys(SYSTEMS).filter(isNativeSys),
    // Extensions each console takes (Host a game only offers consoles that can run the picked game), and the
    // EmulatorJS core for consoles whose id isn't one (gbc -> gambatte).
    systemExts: Object.fromEntries(Object.entries(SYSTEMS).map(([k, v]) => [k, v.ext])), ambiguousExts: AMBIGUOUS,
    cores: Object.fromEntries(Object.entries(SYSTEMS).filter(([, v]) => v.core).map(([k, v]) => [k, v.core])),
    raOf: Object.fromEntries(Object.entries(SYSTEMS).filter(([, v]) => v.raOf).map(([k, v]) => [k, v.raOf])),
    detect: { ext: EXT_TO_SYS, dirs: DIR_TO_SYS } });
  // 📖 Setup guide checklist (public/guide.js): the owner on this computer gets what's set up and what's missing.
  // Names and counts only (consoles, roms/bios sub-folders); everyone else gets {owner:false} and the plain guide.
  if (urlPath === "/api/setup-status" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 200, { owner: false });
    const out = { owner: true };
    const ids = Object.keys(libFolders);
    out.library = { folders: ids.length, missing: ids.filter(id => { try { return !fs.statSync(libFolders[id]).isDirectory(); } catch { return true; } }).map(id => SYSTEMS[id]?.label || id) };
    const biosDir = path.join(ROMS_DIR, "bios");
    out.bios = [];
    try {
      for (const d of fs.readdirSync(biosDir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith(".")) continue;
        let n = 0; try { n = fs.readdirSync(path.join(biosDir, d.name)).filter(x => !x.startsWith(".")).length; } catch {}
        out.bios.push({ name: d.name, files: n });
      }
    } catch {}
    const has = (dir, name, depth = 2) => {
      try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile() && e.name.toLowerCase() === name) return true;
        if (e.isDirectory() && depth > 0 && has(path.join(dir, e.name), name, depth - 1)) return true;
      } } catch {}
      return false;
    };
    const emuRoot = emuDirOf(ROOT, process.env.EMULATORS_DIR);
    out.triforce = { dolphin: has(path.join(emuRoot, "dolphin"), "triforcetdb-en.txt", 3), segaboot: has(biosDir, "segaboot.gcm", 2) };
    try {
      const st = await native.status();
      const sys = st.systems || {};
      out.natives = { installed: [], missing: [] };
      for (const [id, s] of Object.entries(sys)) {
        if (s.installed) out.natives.installed.push(s.label);
        else if (libFolders[id]) out.natives.missing.push(s.label);
      }
      out.retroarch = Object.entries(sys).some(([, s]) => s.installed && /^ra_/.test(s.emulator || ""));
      out.bridge = !!st.bridge?.ok;
    } catch { out.natives = null; }
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, out);
  }
  if (urlPath === "/api/native") {
    if (!localOwner(req, session)) return json(res, 200, { available: false,
      reason: "Native emulators (PS2, GameCube, Wii, PS3, Xbox 360, Wii U) can only be hosted by the owner, from a browser on the hub's own computer." });
    return json(res, 200, { available: true, ...(await native.status()) });
  }
  // 🧰 Pre-flight wizard: checks for the emulator the hub would use for this console (program, runtimes, BIOS /
  // keys / firmware, first start) and what automatic setup would change (core/runner/adapters). Owner, this PC.
  if (urlPath === "/api/native/preflight") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const q = new URL(req.url, "http://x").searchParams;
    const system = String(q.get("system") || "");
    if (!isNativeSys(system) || system === "pc") return json(res, 400, { error: "That console doesn't use a native emulator." });
    const le = q.get("path") ? libEntry(q.get("path"), session) : null;
    try { return json(res, 200, { available: true, ...(await native.preflight({ system, game: le?.file, players: Number(q.get("players")) || undefined,
      headless: q.get("headless") === "1" })) }); }
    catch (e) { return json(res, 409, { error: e.message }); }
  }
  // 🏆 RetroAchievements state of the emulator the hub would use for this console (on / signed in / hardcore; no
  // user name, no token). Owner on the hub's own computer only, like the rest of the native setup.
  if (urlPath === "/api/native/achievements") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const system = String(new URL(req.url, "http://x").searchParams.get("system") || "");
    if (!isNativeSys(system) || system === "pc") return json(res, 400, { error: "That console doesn't use a native emulator." });
    try { const r = await native.achievements({ system }); delete r.file; return json(res, 200, { available: true, ...r }); }
    catch (e) { return json(res, 409, { error: e.message }); }
  }
  // 🗡️ Is this library game a GBA-controller game (Four Swords Adventures...)? And is the owner's GBA BIOS there?
  if (urlPath === "/api/native/gba") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const le = libEntry(new URL(req.url, "http://x").searchParams.get("path"), session);
    if (!le || le.system !== "gc") return json(res, 200, { available: true, game: null });
    const g = gbaGame(le.file);
    if (!g) return json(res, 200, { available: true, game: null });
    const bios = findGbaBios(ROOT);
    const st = await native.status().catch(() => null);
    return json(res, 200, { available: true, game: g, bios: { ok: !!bios.path, error: bios.error || null },
      pads: st?.bridge || null });
  }
  if (urlPath === "/api/pretendo") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const st = await native.pretendoStatus(new URL(req.url, "http://x").searchParams.has("fresh"));
    return json(res, 200, { available: !!st, ...(st || {}) });
  }
  if (urlPath === "/api/link") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const st = await native.status();
    return json(res, 200, { available: true, installed: !!st.systems?.gbalink?.installed, ip: lanIp(), ...link.status() });
  }
  // "Check for Emus": every emulator the hub knows, and each folder in the emulators folder, installed or not.
  // 🔎 Emulators installed on this PC (Program Files, AppData...) that aren't set up yet, and "Use it" (owner, this PC).
  if (urlPath === "/api/emulators/discover" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    // ?deep=1: the optional deep scan (apps.py stops itself after 60 s; one at a time).
    if (new URL(req.url, "http://x").searchParams.get("deep") === "1") {
      // A custom header only the hub's own page can send (another site's fetch would need a CORS preflight we never allow).
      if (req.headers["x-retro-hub"] !== "emulators" || (req.headers.origin && !sameOrigin(req)))
        return json(res, 403, { ok: false, error: "Only the owner, on the hub's own computer." });
      if (deepScanBusy) return json(res, 429, { ok: false, error: "A deep scan is already running." });
      deepScanBusy = true;
      try { return json(res, 200, await native.appsRun(["discover", "--deep"], 90000)); } finally { deepScanBusy = false; }
    }
    return json(res, 200, await native.appsRun(["discover"]));
  }
  if (urlPath === "/api/emulators") {
    const st = await native.status();
    const known = new Set();
    const list = Object.entries(st.emulators).map(([id, e]) => {
      for (const f of NATIVE_FOLDERS[id] || [id]) known.add(String(f).toLowerCase());
      const systems = Object.values(st.systems).filter(s => s.emulator === id).map(s => s.label);
      return { id, label: e.label, installed: !!e.installed, custom: !!e.custom, otherOs: !!e.otherOs, os: e.os || [], systems };
    });
    let extra = [];
    try {
      extra = fs.readdirSync(st.folder, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith(".") && !known.has(d.name.toLowerCase()))
        .map(d => ({ id: d.name, label: d.name, installed: false, unknown: true, systems: [] }));
    } catch {}
    // One row per console (PS2 ✔ when any of its emulators is found, whatever system or install type).
    const consoles = Object.entries(st.systems || {}).filter(([id]) => id !== "pc" && id !== "webpage")
      .map(([id, s]) => ({ id, label: s.label, installed: !!s.installed, emulator: s.emulatorLabel || "", otherOs: !!s.otherOs }));
    return json(res, 200, { ok: !!st.runner?.ok, error: st.runner?.ok ? null : st.runner?.error || null,
      emulators: [...list, ...extra], consoles, ...(session.role === "admin" ? { folder: st.folder } : {}) });
  }
  // Library folders menu: every console and the folder it reads from.
  if (urlPath === "/api/library/folders") {
    if (session.role !== "admin") return json(res, 403, { error: "Unlock the library first." });
    return json(res, 200, { canEdit: localOwner(req, session), romsDir: ROMS_DIR,
      systems: Object.entries(SYSTEMS).filter(([id]) => id !== "pc").map(([id, s]) => ({ id, label: s.label, native: !!s.native,
        dir: libFolders[id] || null, defaultDirs: s.dirs.slice(0, 3) })) });
  }
  // Folder picker for that menu: lists sub-folders only (never files), owner on the hub's own computer.
  // 🧭 Program paths and library folders: still there? (owner on this computer: these are this PC's folders)
  if (urlPath === "/api/paths") {
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    const r = await native.appsRun(["paths"]);
    const folders = Object.entries(libFolders || {}).map(([sys, dir]) => {
      let ok = false; try { ok = fs.statSync(String(dir)).isDirectory(); } catch {}
      return { kind: "library", id: sys, label: SYSTEMS[sys]?.label || sys, path: String(dir), ok, suggest: [] };
    });
    return json(res, 200, { available: true, canRestart: updateCanRestart(), root: ROOT, ok: !!r.ok, error: r.ok ? "" : r.error,
      items: [...(r.items || []), ...folders] });
  }
  // 🔄 Updates: this install, the newest release, and the last install's result (owner on this PC / home network).
  if (urlPath === "/api/update") {
    if (!ownerNearby(req, session)) return json(res, 200, { available: false });
    const st = await updateCheck(new URL(req.url, "http://x").searchParams.get("fresh") === "1");
    const lt = st.latest || null;
    return json(res, 200, { available: true, canRestart: updateCanRestart(), version: APP_VERSION, state: st.ok ? st.state : "error",
      error: st.ok ? "" : (st.error || "Couldn't reach GitHub."), checkedAt: updateChecked.at,
      latest: lt && { name: lt.name || lt.tag || "", published: lt.published || "", page: lt.page || "", notes: String(lt.notes || "").slice(0, 1500) },
      last: lastUpdateResult() });
  }
  // 🧭 Setup wizard: free space on the hub's drive + how big emulators/ and roms/ are. Owner on this PC only;
  // numbers only (no paths), the folder walk is capped in time and files, cached 10 minutes.
  if (urlPath === "/api/space") {
    // + loopback Host and not cross-site (DNS rebinding / other sites), like the overlay's local routes.
    if (!localOwner(req, session) || !Guard.overlayAllowed(req, PORT)) return json(res, 403, { error: "Only the owner, on the hub's own computer, can see this." });
    return json(res, 200, await spaceInfo());
  }
  if (urlPath === "/api/fs/dirs") {
    if (!localOwner(req, session)) return json(res, 403, { error: LOCAL_ONLY });
    const want = new URL(req.url, "http://x").searchParams.get("dir") || "";
    if (!want) {   // start: drives (Windows) or /, plus handy places
      const roots = process.platform === "win32"
        ? "CDEFGHIJKLMNOPQRSTUVWXYZAB".split("").map(l => l + ":\\").filter(d => { try { fs.accessSync(d); return true; } catch { return false; } })
        : ["/"];
      const home = process.env.USERPROFILE || process.env.HOME || "";
      return json(res, 200, { dir: "", parent: null, dirs: [...roots, ROMS_DIR, ...(home ? [home] : [])].map(p => ({ name: p, path: p })) });
    }
    const dir = path.resolve(want);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return json(res, 400, { error: `Can't open that folder (${e.code}).` }); }
    const dirs = entries.filter(d => { try { return d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("$"); } catch { return false; } })
      .map(d => ({ name: d.name, path: path.join(dir, d.name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const parent = path.dirname(dir);
    return json(res, 200, { dir, parent: parent === dir ? "" : parent, dirs: dirs.slice(0, 2000) });
  }
  // RetroAchievements (read-only Web API through the hub, each player's own key): core/net/retroachievements.mjs
  if (urlPath.startsWith("/api/ra/") && req.method === "GET") {
    return retroAch.handle(req, res, urlPath, session, { json, sendFile, libFile: (p, s) => libEntry(p, s), raOf: id => SYSTEMS[id]?.raOf || id });
  }
  // Off Site Games tab: links to games on other websites. The owner's offsite-games.json (main folder) replaces the
  // default core/offsite-games.json. Only https links get through; the page opens them in a new tab, no referrer.
  if (urlPath === "/api/offsite-games" && req.method === "GET") {
    const own = path.join(ROOT, "offsite-games.json");
    let data = null, custom = false;
    try { data = JSON.parse(fs.readFileSync(own, "utf8")); custom = true; }
    catch (e) { if (e.code !== "ENOENT") console.warn(`offsite-games.json: ${e.message}; using the default list.`); }
    if (!data) { try { data = JSON.parse(fs.readFileSync(path.join(ROOT, "core", "offsite-games.json"), "utf8")); } catch { data = {}; } }
    const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
    const games = (Array.isArray(data.games) ? data.games : []).map(g => {
      let url = ""; try { const u = new URL(String(g?.url || "")); if (u.protocol === "https:") url = u.href; } catch {}
      return { name: clean(g?.name, 80), url, category: clean(g?.category, 40) || "Other", note: clean(g?.note, 240), touch: g?.touch === true, mp: g?.mp === true };
    }).filter(g => g.name && g.url).slice(0, 500);
    return json(res, 200, { games, custom });
  }
  // Flash page (flash.html): the owner's .swf games in <roms>/swf. One folder per game ("swf/<Game name>/<files>",
  // the folder name is the title, its biggest .swf is the game, a .png/.jpg in it is the cover) or loose .swf files.
  // Same access rule as the ROM library. Files are served from /flash/<path inside swf/>.
  // J2ME page (j2me.html) works the same way with <roms>/j2me (.jar games; a .jad next to it is listed too).
  if (urlPath === "/api/applet-games" && req.method === "GET") {
    if (!canLibrary(session)) return json(res, 200, { games: [], locked: true });
    return json(res, 200, { games: await appletGames() });
  }
  if ((urlPath === "/api/flash-games" || urlPath === "/api/j2me-games") && req.method === "GET") {
    if (!canLibrary(session)) return json(res, 200, { games: [], locked: true });
    const j2me = urlPath === "/api/j2me-games";
    return json(res, 200, { games: await ownerGames(path.join(ROMS_DIR, j2me ? "j2me" : "swf"), j2me ? "jar" : "swf") });
  }
  // PC page (x86.html, v86): every folder in <roms>/x86 is one machine/game. Its disks: .iso = CD, .img/.ima/.vfd/.flp
  // up to 2.88 MB = floppy, bigger = hard disk; .v86state = a saved snapshot to resume from. Served from /x86/<path>.
  if (urlPath === "/api/x86-games" && req.method === "GET") {
    if (!canLibrary(session)) return json(res, 200, { games: [], locked: true });
    const base = path.join(ROMS_DIR, "x86"), games = [];
    let ents = [];
    try { ents = await fs.promises.readdir(base, { withFileTypes: true }); } catch {}
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      let inner = [];
      try { inner = await fs.promises.readdir(path.join(base, e.name), { withFileTypes: true }); } catch { continue; }
      const disks = []; let cover = null;
      for (const f of inner) {
        if (!f.isFile()) continue;
        const ext = path.extname(f.name).slice(1).toLowerCase();
        if (!cover && /^(png|jpe?g|webp)$/.test(ext)) { cover = `${e.name}/${f.name}`; continue; }
        const st = await fs.promises.stat(path.join(base, e.name, f.name)).catch(() => null);
        if (!st) continue;
        const kind = ext === "iso" ? "cdrom" : ext === "v86state" ? "state"
          : /^(img|ima|vfd|flp)$/.test(ext) ? (st.size <= 2949120 ? "fda" : "hda") : null;
        if (kind) disks.push({ file: `${e.name}/${f.name}`, kind, size: st.size });
      }
      if (disks.some(d => d.kind !== "state")) games.push({ name: e.name, disks, ...(cover ? { cover } : {}) });
    }
    games.sort((a, b) => a.name.localeCompare(b.name));
    return json(res, 200, { games: games.slice(0, 2000) });
  }
  if (urlPath.startsWith("/x86/")) {
    if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
    const f = safeJoin(path.join(ROMS_DIR, "x86"), urlPath.slice(5));
    if (!f || !/\.(img|ima|vfd|flp|iso|v86state|png|jpe?g|webp)$/i.test(f)) { res.writeHead(404); return res.end(); }
    return sendFile(req, res, f, "private, no-cache");
  }
  // ScummVM page: every folder in <roms>/scummvm is one game (its data files dumped inside; ScummVM detects it).
  if (urlPath === "/api/scummvm-games" && req.method === "GET") {
    if (!canLibrary(session)) return json(res, 200, { games: [], locked: true });
    const base = path.join(ROMS_DIR, "scummvm"), games = [];
    let ents = [];
    try { ents = await fs.promises.readdir(base, { withFileTypes: true }); } catch {}
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      let inner = [];
      try { inner = await fs.promises.readdir(path.join(base, e.name), { withFileTypes: true }); } catch { continue; }
      const cover = inner.find(f => f.isFile() && /^(cover|folder|box)\.(png|jpe?g|webp)$/i.test(f.name));
      games.push({ name: e.name, files: inner.length, ...(cover ? { cover: `${e.name}/${cover.name}` } : {}) });
    }
    games.sort((a, b) => a.name.localeCompare(b.name));
    return json(res, 200, { games: games.slice(0, 2000), ready: !!SCUMMVM });
  }
  if (urlPath.startsWith("/flash/")) {
    if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
    const f = safeJoin(path.join(ROMS_DIR, "swf"), urlPath.slice(7));
    if (!f || !/\.(swf|png|jpe?g|webp)$/i.test(f)) { res.writeHead(404); return res.end(); }
    return sendFile(req, res, f, "private, max-age=3600");
  }
  if (urlPath === "/api/whatsnew" && req.method === "GET") {
    const since = String(new URL(req.url, "http://x").searchParams.get("since") || "").slice(0, 20);
    return json(res, 200, { version: APP_VERSION, sections: /^\d+\.\d+\.\d+$/.test(since) ? whatsNew(since) : [] });
  }
  // speedrun.com: the game's page for the Race panel's offsite link. Asked only when a player clicks that link,
  // and only the cleaned-up game name is sent (speedrun.com's public API, no account or key).
  if (urlPath === "/api/speedrun" && req.method === "GET") {
    const name = cleanGameName(new URL(req.url, "http://x").searchParams.get("name"));
    if (!name) return json(res, 400, { error: "No game name." });
    return json(res, 200, await speedrunFind(name));
  }
  // Cover art: auto covers on/off, and covers the owner drops onto a game (core/net/covers.mjs).
  if (urlPath === "/api/covers" && req.method === "GET") {
    if (!canLibrary(session)) return json(res, 403, { error: "Library is owner-only" });
    return json(res, 200, coverArt.status());
  }
  if (urlPath === "/api/library/status") {
    if (!canLibrary(session)) return json(res, 403, { error: "Library is owner-only" });
    return json(res, 200, { ready: libCache.gen > 0, scanning: scanProgress.active, found: scanProgress.found,
      seconds: scanProgress.active ? Math.round((Date.now() - scanProgress.since) / 1000) : 0, games: libCache.list.length });
  }
  // 🧩 Cheats: .cht files near a library game (and its N64 checksum, to pick the right section). core/library/cheats.mjs
  // 🤝 Co-op ROM hacks (core/coop-hacks.json, core/library/romhack.mjs). They play in Project64 on the hub's PC, so
  // only the owner, from a browser on that PC. GET: what this library ROM can be patched into, and whether the
  // patch / cheat files were found. POST patch-file: the owner adds a missing patch (kept only if its SHA-256 is listed).
  // 🌐 Online services (core/online): status of each emulator's game-online service, and Cemu setup actions.
  // Owner on the hub's own PC only: it reads and writes emulator settings on this computer.
  if (urlPath === "/api/online" && req.method === "GET") {
    // Everyone else gets a plain "not here" (not a 403): the hub page asks on every load to decide whether to show
    // the 🌐 button, and a 403 put an error in every player's browser console.
    if (!localOwner(req, session)) return json(res, 200, { available: false, reason: ONLINE_LOCAL });
    try { return json(res, 200, await Online.onlineStatus({ root: ROOT, emuRoot: emuDirOf(ROOT, process.env.EMULATORS_DIR),
      cemu: () => native.pretendoStatus(true) })); }
    catch (e) { return json(res, 500, { error: `Couldn't check: ${e.message}` }); }
  }
  // 🧩 Patches & variants: the owner's patch files for a library game, and patched copies in cache/variants/.
  // Owner only (it reads folders and writes the cache); the copy is served like a library ROM under /variants/.
  if (urlPath === "/api/variants" && req.method === "GET") {
    if (session?.role !== "admin") return json(res, 403, { error: "Only the owner can patch games." });
    const le = libEntry(new URL(req.url, "http://x").searchParams.get("path"), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    try {
      const r = await Variants.findPatches({ romFile: le.file, system: le.system, hubPatches: PATCHES_DIR });
      return json(res, 200, { rom: r.rom, reason: r.reason || "", patches: r.patches.map(({ _file, ...p }) => p), labels: Variants.CATEGORY_LABEL });
    } catch (e) { return json(res, 500, { error: `Couldn't look for patches: ${e.message}` }); }
  }
  // 🩹 Patcher: hashes, SNES header, catalog patches for this ROM, and its patched copies already in the library.
  if (urlPath === "/api/patcher" && req.method === "GET") {
    if (session?.role !== "admin") return json(res, 403, { error: "Only the owner can patch games." });
    const le = libEntry(new URL(req.url, "http://x").searchParams.get("path"), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    const dir = path.posix.dirname(le.entry.path) + "/patched/";
    const copies = scanLibrary().filter(g => g.patched && g.system === le.system && g.path.startsWith(dir) && g.patched.of === le.entry.name)
      .map(g => ({ path: g.path, name: g.name, category: g.patched.cat, size: g.size }));
    try {
      const r = await Patcher.inspect({ romFile: le.file, system: le.system, catalog: await Patcher.loadCatalog(PATCH_CATALOGS) });
      return json(res, 200, { ...r, categories: Patcher.CATEGORIES, copies });
    } catch (e) { return json(res, 200, { reason: e.message, categories: Patcher.CATEGORIES, copies, online: [] }); }
  }
  // 📺 Owner on this computer: the overlay key and port, for the OBS dialog's "Copy URL".
  if (urlPath === "/api/overlay/link" && req.method === "GET") {
    // Everyone else gets a plain "not here" (not a 403): every hub page asks once to decide whether to show the button.
    if (!localOwner(req, session)) return json(res, 200, { available: false });
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, { key: overlayKey.get(), dock: dockKey.get(), bot: botKey.get(), port: PORT, publicUrl: streamOrigin(), forceQr: ovForceQr });
  }
  if (urlPath === "/api/overlay/live" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, liveInfo());
  }
  // 🔳 Can a phone reach the join QR? (setup wizard step 2, polled): local only = no public address, so no QR on
  // stream; public = the hub asks its own public address for /api/instance and checks the answer is THIS hub.
  if (urlPath === "/api/overlay/reach" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, await ovReach());
  }
  if (urlPath === "/api/overlay/saved" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, { saved: ovSaved });
  }
  if (urlPath === "/api/overlay/custom" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: "Only the owner, on the hub's own computer." });
    res.setHeader("Cache-Control", "no-store");
    return json(res, 200, { custom: ovCustom });
  }
  if (urlPath === "/api/coop" && req.method === "GET") {
    if (!localOwner(req, session)) return json(res, 403, { error: COOP_LOCAL });
    const le = libEntry(new URL(req.url, "http://x").searchParams.get("path"), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    let id = null; try { id = await RomHack.romIdentity(le.file); } catch {}
    if (!id?.n64) return json(res, 200, { offers: [], notes: [] });
    const { offers, notes } = RomHack.matchHacks(await RomHack.loadHacks(COOP_FILE), id);
    const out = [];
    for (const { hack, exact } of offers) for (const v of hack.variants) {
      const patch = await RomHack.findPatch(v.patch, le.file, PATCHES_DIR);
      const cheats = v.cheats ? await RomHack.findCheats(v.cheats, le.file, PATCHES_DIR) : null;
      out.push({ hack: hack.id, variant: v.id, name: v.name, version: v.version || "", players: v.players, ports: v.ports || null,
        notes: v.notes || "", credit: hack.credit || "", where: hack.where || "", tested: hack.tested || "", base: hack.base.name, exact, system: hack.system || "n64native",
        patch: { file: v.patch.file, format: v.patch.format, found: !!patch },
        cheats: v.cheats ? { file: v.cheats.file, group: v.cheats.group, found: !!cheats } : null });
    }
    return json(res, 200, { offers: out, notes: notes.map(n => ({ hack: n.hack.name, note: n.note })) });
  }
  if (urlPath === "/api/cheats" && req.method === "GET") {
    const le = libEntry(new URL(req.url, "http://x").searchParams.get("path"), session);
    if (!le) return json(res, 404, { error: "That game isn't in the library." });
    const id = le.system === "n64" ? await n64Id(le.file) : null;
    const files = await findCheatFiles(le.file, path.join(ROOT, "cheats"), id);
    return json(res, 200, { system: le.system, n64: id, files });
  }
  if (urlPath === "/api/scores/board" && req.method === "GET") {
    if (!session) return json(res, 401, { error: "Sign in first." });
    const qs = new URL(req.url, "http://x").searchParams;
    const scope = qs.get("scope") === "flock" ? "flock" : "event";
    const verifiedOnly = qs.get("verified") === "1";
    let key;
    const rel = qs.get("path");
    if (rel) {
      const sg = await scoreGame(session, rel);
      if (!sg) return json(res, 404, { error: "That game isn't available to you." });
      try { key = { system: sg.g.system, crc: await scores.crcOf(sg.f), title: sg.g.name, path: sg.g.path }; }
      catch (e) { return json(res, 500, { error: `Couldn't read the game: ${e.code || e.message}` }); }
    } else {
      // A Flock board by its key (from the Flock List's 🏆 Scores): only you and mutual flockmates are in it anyway.
      const system = String(qs.get("system") || ""), crc = String(qs.get("crc") || "").toUpperCase();
      if (!SYSTEMS[system] || !scores.CRC_RE.test(crc) || scope !== "flock") return json(res, 400, { error: "Bad request" });
      key = { system, crc, title: String(qs.get("title") || "").slice(0, 120) };
    }
    return json(res, 200, { key, scope, entries: scores.board({ ...key, viewer: session.id, scope, verifiedOnly }),
      mine: scores.myRuns({ ...key, viewer: session.id }), canAdd: !!rel, systemLabel: SYSTEMS[key.system]?.label || key.system });
  }
  if (urlPath === "/api/scores/flock" && req.method === "GET") {
    if (!session) return json(res, 401, { error: "Sign in first." });
    return json(res, 200, { boards: scores.flockBoards(session.id).map(b => ({ ...b, systemLabel: SYSTEMS[b.system]?.label || b.system })) });
  }
  if (urlPath === "/api/pond" && (req.method === "GET" || req.method === "HEAD")) {
    if (!session) return json(res, 401, { error: "Sign in first." });
    const pd = pondNow(), admin = session.role === "admin";
    if (!pd.on && !admin) return json(res, 200, { on: false, title: "", games: [] });
    await library();
    return json(res, 200, { on: pd.on, title: pd.title, owner: admin, max: POND_MAX,
      games: pondList().map(g => ({ path: g.path, name: g.name, system: g.system, cover: g.cover || null, size: g.size || 0 })),
      network: fromLan(req) ? pondNetwork() : null });
  }
  if (urlPath === "/api/library") {
    if (!canLibrary(session) && pondGuest(session)) { await library(); return json(res, 200, pondList()); }
    if (!canLibrary(session)) return json(res, 403, { error: "Library is owner-only" });
    const list = await library(libCache.gen < libFoldersGen);
    // Hidden games are left out; the owner gets them marked (for "Show hidden"), nobody else sees them at all.
    if (session.role === "admin") return json(res, 200, libHidden.size ? list.map(g => libHidden.has(g.path) ? { ...g, hidden: true } : g) : list);
    return json(res, 200, libHidden.size ? list.filter(g => !libHidden.has(g.path)) : list);
  }
  if (urlPath.startsWith("/roms/")) {
    // The client prefixes the file name with "<account>__" so EmulatorJS keeps a separate in-game save per account
    const romRel = urlPath.slice(6).replace(/(^|\/)[0-9A-F]{8}__(?=[^/]+$)/, "$1");
    if (!canLibrary(session) && !(pondGuest(session) && pondList().some(g => g.path === romRel))) { res.writeHead(403); return res.end(); }
    const f = romFile(romRel);
    const ext = f ? path.extname(f).slice(1).toLowerCase() : "";
    if (!f || !ROM_EXTS.has(ext)) { res.writeHead(404); return res.end(); }
    // A .cue / .ccd / .gdi / .m3u and the files it uses, as one zip: EmulatorJS unpacks it and boots the descriptor.
    if (DESCRIPTOR_EXTS.has(ext)) {
      const parts = await descriptorFiles(f);
      if (!parts.length) { res.writeHead(404); return res.end(); }
      if (parts.length > 1) {
        let zip; try { zip = zipBundle(parts, path.dirname(f)); } catch (e) { res.writeHead(413, { "Content-Type": "text/plain" }); return res.end(e.message); }
        res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": zip.size, "Cache-Control": "private, no-store" });
        if (req.method === "HEAD") return res.end();
        const { Readable } = await import("node:stream");
        Readable.from(zip.body()).on("error", e => { console.warn(`Sending ${path.basename(f)}: ${e.message}`); res.destroy(); }).pipe(res);
        return;
      }
    }
    return sendFile(req, res, f, "private, no-store");
  }
  // 🕹 An arcade BIOS zip (neogeo.zip, pgm.zip...): the browser core finds it beside the game when EmulatorJS is
  // given the bare file name. Same access rule as the ROMs; only BIOS set names from the FBNeo list.
  { const bm = /^\/([a-z0-9_]{2,24})\.zip$/.exec(urlPath);
    if (bm && ARCADE_BIOS.bios.has(bm[1]) && (req.method === "GET" || req.method === "HEAD")) {
      if (!canLibrary(session) && !(pondGuest(session) && pondList().some(g => g.bios === bm[1]))) { res.writeHead(403); return res.end(); }
      const f = biosIndex().get(bm[1]);
      if (!f) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end(`Put ${bm[1]}.zip in roms/bios.`); }
      return sendFile(req, res, f, "private, max-age=3600");
    } }
  // 🧩 Patched copies: /variants/<id>/<file>, same access rule as the ROMs (the "<account>__" save prefix too).
  if (urlPath.startsWith("/variants/")) {
    if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
    const m = /^\/variants\/([0-9a-f]{16})\/(?:[0-9A-F]{8}__)?([^/]+)$/.exec(urlPath);
    const f = m && await Variants.variantFile(VARIANTS_DIR, m[1]);
    if (!f || path.basename(f) !== m[2]) { res.writeHead(404); return res.end(); }
    return sendFile(req, res, f, "private, no-store");
  }
  if (urlPath.startsWith("/covers/")) {      // library cover art: same access rule as the ROMs
    const rel = urlPath.slice(8);
    if (!canLibrary(session) && !(pondGuest(session) && pondList().some(g => g.cover === rel))) { res.writeHead(403); return res.end(); }
    const f = rel.startsWith("~cache/") ? coverArt.file(rel.slice(7)) : romFile(rel);
    if (!f || !COVER_EXTS.has(path.extname(f).slice(1).toLowerCase())) { res.writeHead(404); return res.end(); }
    return sendFile(req, res, f, rel.startsWith("~cache/") ? "private, no-cache" : "private, max-age=3600");
  }
  if (urlPath.startsWith("/data/cores/")) {
    const rel = urlPath.slice("/data/cores/".length);
    if (!CORE_FILE_RE.test(rel)) { res.writeHead(404); return res.end(); }
    return serveCore(req, res, rel);
  }
  // Shuffler: each game runs in its own frame (shuffle-frame.html), so only that page may be framed, and only by
  // this hub's own pages. Everything else stays unframeable.
  // J2ME emulator (public/j2me/ = freej2me-web, GPL-3.0). It runs on CheerpJ, which only loads from Leaning
  // Technologies' servers, so these pages (and only these) may load scripts and data from that one host.
  // /j2me/jar/<path> = the owner's games in <roms>/j2me (run.html?jar=<path>), same access rule as the ROMs.
  if (urlPath === "/j2me") { res.writeHead(302, { Location: "/j2me/" }); return res.end(); }
  // ☕ Java applets (public/applet/): CheerpJ too, so the same one-host exception and no COEP, for /applet/ only.
  // /applet/files/<folder>/<file> = the owner's games in <roms>/applets (library access rule, game file types only).
  if (urlPath === "/applet") { res.writeHead(302, { Location: "/applet/" }); return res.end(); }
  if (urlPath.startsWith("/applet/")) {
    res.setHeader("Content-Security-Policy", CSP_J2ME);
    res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
    if (urlPath.startsWith("/applet/files/")) {
      if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
      const f = safeJoin(path.join(ROMS_DIR, "applets"), urlPath.slice(14));
      if (!f || !/\.(jar|class|zip|gif|png|jpe?g|bmp|au|wav|mid|midi|txt|dat|properties|xml|ser|map|lvl)$/i.test(f)) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, "private, max-age=3600");
    }
  }
  if (urlPath.startsWith("/j2me/")) {
    res.setHeader("Content-Security-Policy", CSP_J2ME);
    // CheerpJ runs part of itself in a frame from its host that sends no COEP header, which require-corp would block.
    // freej2me-web doesn't need cross-origin isolation (no SharedArrayBuffer), so these pages go without it.
    res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
    if (urlPath.startsWith("/j2me/jar/")) {
      if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
      const f = safeJoin(path.join(ROMS_DIR, "j2me"), urlPath.slice(10));
      if (!f || !/\.(jar|jad|png|jpe?g|webp)$/i.test(f)) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, "private, max-age=3600");
    }
    if (urlPath === "/j2me/run") urlPath = "/j2me/run.html";     // the launcher links to "run?app=..."
  }
  // ScummVM: /scummvm/ = the engine (play.html + scummvm.ini are the hub's own files in public/scummvm/; the rest
  // comes from the pinned build, see fetchScummvm). /scummvm/data/games/ = the owner's games in <roms>/scummvm.
  // ScummVM's virtual /data folder is fetched from the site root (/data/...), where EmulatorJS also lives, so a
  // /data/ request counts as ScummVM's only when it comes from the ScummVM page (Referer, sent on same-origin
  // requests), or carries no Referer and asks for a file only ScummVM has.
  if (urlPath === "/scummvm") { res.writeHead(302, { Location: "/scummvm/play.html" }); return res.end(); }
  let svmRel = null;
  if (SCUMMVM && urlPath.startsWith("/scummvm/")) svmRel = urlPath.slice(9).replace(/^\/+/, "");   // plugins come as /scummvm//data/plugins/…
  else if (SCUMMVM && urlPath.startsWith("/data/") && !urlPath.startsWith("/data/cores/")) {
    let fromPage = false;
    try { fromPage = new URL(req.headers.referer || "", "http://x").pathname.startsWith("/scummvm/"); } catch {}
    const r = urlPath.slice(1);
    if (fromPage || (!req.headers.referer && (r === "data/index.json" || r.startsWith("data/games/") || Object.hasOwn(SCUMMVM.files, r)))) svmRel = r;
  }
  if (svmRel !== null) {
    const rel = svmRel;
    if (rel === "data/games" || rel.startsWith("data/games/")) {
      if (!canLibrary(session)) { res.writeHead(403); return res.end(); }
      const base = path.join(ROMS_DIR, "scummvm"), sub = rel.slice(10).replace(/^\//, "");
      if (sub === "index.json" || sub.endsWith("/index.json")) {
        const dir = safeJoin(base, sub.slice(0, -10));
        const idx = dir && await svmIndex(dir);
        return idx ? json(res, 200, idx) : (res.writeHead(404), res.end());
      }
      const f = safeJoin(base, sub);
      if (!f || f === base) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, f, "private, no-cache");
    }
    if (rel === "data/index.json") {      // the build's list, with games pointing here instead of the demo's host
      const f = path.join(SCUMMVM_CACHE, "data", "index.json");
      try { await fs.promises.access(f); } catch { try { await fetchScummvm("data/index.json"); } catch (e) { console.warn(e.message); res.writeHead(502); return res.end(); } }
      const idx = JSON.parse(await fs.promises.readFile(f, "utf8"));
      idx.games = {};
      return json(res, 200, idx);
    }
    if (Object.hasOwn(SCUMMVM.files, rel)) return serveScummvm(req, res, rel);
  }
  if (urlPath === "/shuffle-frame.html") {
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Content-Security-Policy", CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  }
  const f = safeJoin(PUBLIC_DIR, urlPath.endsWith("/") ? urlPath + "index.html" : urlPath);
  if (!f) { res.writeHead(403); return res.end(); }
  sendFile(req, res, f, f.startsWith(path.join(PUBLIC_DIR, "data")) ? "public, max-age=86400" : "no-cache");
}));

// ---------------------------------------------------------------- rooms + signaling (/ws)
// Room phases: lobby -> countdown (3 s, server-timed) -> loading (per-player progress) -> playing.
const rooms = new Map();      // code -> { code, host, owner, pw, reserved:Set, clients:Map, game, system, phase, rules, cd }
const lobbyWatchers = new Set();
let nextId = 1;
const MAX_CLIENTS = 12;       // players + spectators
const COUNTDOWN_MS = 3000;
const MAX_SOCKETS = 1024, MAX_SOCKETS_PER_ACCOUNT = 32;   // open sockets on the hub / for one account (tabs + devices)
const JOIN_BURST = 10, JOIN_WINDOW = 10000;              // lobby join tries per socket: each password check is slow on purpose
const WS_RATE_MAX = 200;      // messages per second per socket before it is closed as a flood
const RESUME_MS = 30000;
const CHAT_KEEP = 60;         // messages kept per room for late joiners
const CHAT_MAX = 300;         // characters per message
const CHAT_BURST = 6, CHAT_WINDOW = 8000;   // at most 6 messages per 8 s per player     // a dropped socket keeps its seat, id, ready flag and ROM this long (resume token)
// 🦆📺 Duck View: the host's page sends JPEG frames (binary, up to VIEW_MAX) for DuckOs viewers, so the socket limit
// is a little above that; text messages keep their old 64 KB limit (checked in onMessage).
const VIEW_MAX = 96 * 1024, VIEW_FPS_MAX = 30, VIEW_BACKLOG = 192 * 1024, WS_TEXT_MAX = 64 * 1024;
const wss = new WebSocketServer({ noServer: true, maxPayload: VIEW_MAX + 1024 });
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => {});              // a connection that breaks during the handshake is not the hub's problem
  const session = readSession(req);
  let wsPath;
  try { wsPath = new URL(req.url, "http://x").pathname; }
  catch { socket.write("HTTP/1.1 400 Bad Request\r\n\r\n"); return socket.destroy(); }
  if (wsPath === "/native-input") {
    // Guest controller state -> virtual gamepads. Same-origin page of the owner on this computer only.
    if (!localOwner(req, session) || !sameOrigin(req)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
    return native.handleUpgrade(req, socket, head);
  }
  if (wsPath === "/android-view") {
    // Android screen + sound for the host's page, taps back. Same rule as /native-input: the owner, on this computer.
    if (!localOwner(req, session) || !sameOrigin(req)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
    return native.mirrorUpgrade(req, socket, head);
  }
  if (wsPath === "/station-input") {
    // The station's own window: this computer, same origin, seat token (checked in core/streaming/station.mjs).
    if (!station.enabled) { socket.write("HTTP/1.1 404 Not Found\r\n\r\n"); return socket.destroy(); }
    return station.handleUpgrade(req, socket, head, session);
  }
  if (wsPath !== "/ws" || !session) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); return socket.destroy();
  }
  // Cross-site WebSocket hijacking: the login cookie is SameSite=Lax, but "same site" ignores the port, so another
  // web page on localhost (or under the same parent domain) would still send it. Browsers always send Origin on a
  // WebSocket: it must be this hub (or the public name a tunnel / reverse proxy forwarded).
  if (!wsOriginOk(req)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
  let mine = 0; for (const o of wss.clients) if (o.account === session.id) mine++;
  if (wss.clients.size >= MAX_SOCKETS || mine >= MAX_SOCKETS_PER_ACCOUNT) { socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n"); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => { ws.account = session.id; wss.emit("connection", ws, session, clientIp(req)); });
});

const send = (c, msg) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg)); };
const roster = room => [...room.clients.values()].map(c => ({ id: c.id, slot: c.slot, name: c.name, key: c.key, host: c === room.host,
  ready: c.ready, progress: c.progress, rtt: c.ws.rtt ?? null, spectator: c.slot < 0, voice: c.voice, rom: c.rom, ghost: c.ghost,
  away: !!c.away, ...(c.pad ? { pad: true, ...(c.view ? { view: true } : {}) } : {}), ...(relayAllowed(room, c) ? { relayOk: true, ...((n => n ? { relayBusy: n } : {})(relayServingElsewhere(room, c.key))), relayBudget: RELAY_BUDGET(c) } : {}), queue: c.slot < 0 ? (room.queue || []).indexOf(c.id) + 1 || null : null, ...(room.rules.race && c.run ? { run: c.run } : {}),
  ...(isStreamer(room) ? { queue: (room.queue || []).indexOf(c.id) + 1 || null, sittingOut: !!c.sittingOut, afk: !!c.afk, keep: !!c.keep,
    muted: !!c.muted, ...(fxOn(room) && c !== room.host ? { points: c.points ?? 0 } : {}), turnLeft: c.turnEnd && c.slot >= 0 ? Math.max(0, c.turnEnd - Date.now()) : null,
    offered: [...(room.offers || [])].find(([, o]) => o.id === c.id)?.[0] ?? null } : {}) }));
// 🦆 Controller-only players (DuckOs): their full controller state (24 RetroPad values, same as the WebRTC input
// frame) goes to the host's page. Only a seated, unmuted pad player's frames pass; anything malformed is dropped.
// The socket's own flood guard (WS_RATE_MAX) caps the rate; clients send on change + every 150 ms.
function padRelay(room, c, m) {
  if (!c.pad || c === room.host || c.slot < 0 || c.muted || c.away || !room.host || room.host.away) return;
  if (!Number.isSafeInteger(m.seq) || m.seq < 0 || m.seq > 0xffffffff || !Array.isArray(m.v) || m.v.length !== 24) return;
  const v = new Array(24);
  for (let i = 0; i < 24; i++) { const x = m.v[i]; if (!Number.isInteger(x) || x < 0 || x > 32767) return; v[i] = x; }
  send(room.host, { t: "pad-in", from: c.id, seq: m.seq, v });
}
// 🦆📺 Duck View (basic): the host's page -> DuckOs players of its lobby that asked for video. Only the host may send,
// only a JPEG (FF D8 ... ), at most VIEW_MAX bytes and VIEW_FPS_MAX a second. A viewer whose socket is still busy
// with earlier frames skips this one (newest wins; a slow handheld never backs the hub up).
function viewRelay(room, c, buf) {
  if (!room || room.host !== c || c.away || !Buffer.isBuffer(buf)) return;
  if (buf.length < 4 || buf.length > VIEW_MAX || buf[0] !== 0xFF || buf[1] !== 0xD8) return;
  const now = Date.now();
  if (now - (c.viewWin || 0) >= 1000) { c.viewWin = now; c.viewN = 0; }
  if (++c.viewN > VIEW_FPS_MAX) return;
  for (const o of room.clients.values()) {
    if (o === c || !o.pad || !o.view || o.away || o.ws.readyState !== 1 || o.ws.bufferedAmount > VIEW_BACKLOG) continue;
    o.ws.send(buf, { binary: true });
  }
}
// 🪿 Relay assist (opt-in, co-op): a guest may pass the host's stream on to one weak teammate. Guest-to-guest links
// show each one's IP address to the other, so BOTH must have opted in themselves, with their own key (no Guest Pass),
// in a browser (not a pad-only handheld), and the host must have switched relay assist on and named the pair.
const relayAllowed = (room, c) => !!(c && c.relayOk && !c.guest && !c.pad && !c.away && c !== room.host && room.clients.get(c.id) === c);
// 🪿 V-Formation relay budget: one person relays in at most 1 lobby while they play (seated), 2 while they watch,
// across every lobby on this hub (MommaDock's lag map adds the other hubs of the Pond on the host page's side).
const RELAY_BUDGET = c => (c.slot >= 0 ? 1 : 2);
const relayServingElsewhere = (room, key) => {
  let n = 0;
  for (const r of rooms.values()) {
    if (r === room || !r.relayPairs) continue;
    for (const pk of r.relayPairs) { const c = r.clients.get(Number(pk.split(">")[0])); if (c && c.key === key) n++; }
  }
  return n;
};
const relayPairOk = (room, a, b) => !!(room.rules.relay && room.rules.mode === "coop" && relayAllowed(room, a) && relayAllowed(room, b)
  && (room.relayPairs?.has(a.id + ">" + b.id) || room.relayPairs?.has(b.id + ">" + a.id)));
const RELAY_NOTICE_MS = 120000;           // one weak-connection notice per player per 2 minutes
// Removes a client for good (left on purpose, or its resume window ran out).
function finalizeLeave(room, c, quiet) {
  clearTimeout(c.awayT); c.awayT = null; c.away = false;
  if (room.clients.get(c.id) !== c) return;
  room.clients.delete(c.id);
  if (room.offers) dropOffers(room, c);
  const wasHost = room.host === c;
  if (wasHost) { room.host = null; room.reserved = new Set(); }
  if (!room.clients.size) { clearTimeout(room.cd); stopPass(room); rooms.delete(room.code); return pushRoomList(); }
  if (!quiet) chatSys(room, `${c.name} left.`);
  if (wasHost && promoteHost(room, `${c.name} left.`)) return;
  cancelCountdown(room, `${c.name} left.`);
  checkLoaded(room);
  sendRoster(room);
}
// Host migration: the old host is gone for good, so the connected player in the lowest seat (else a spectator)
// takes over. The game itself only ever lived in the old host's browser, so a running match ends and the room
// goes back to the lobby; the new host picks the game (co-op) or reference ROM (ghost) and starts again.
function promoteHost(room, why) {
  const live = [...room.clients.values()].filter(c => !c.away && !c.left);
  const next = live.filter(c => c.slot >= 0).sort((a, b) => a.slot - b.slot)[0] || live[0];
  if (!next) return false;          // everyone is away: the room waits (the owner can still come back as host)
  const wasRunning = room.phase !== "lobby";
  clearTimeout(room.cd); room.cd = null; room.staged = false;
  if (room.phase === "countdown") broadcast(room, { t: "countdown", cancelled: true, reason: why });
  if (next.slot < 0) next.slot = freeSlot(room, next);
  next.wasSeated = true;
  room.host = next; room.owner = next.key;
  room.reserved = new Set([next.slot]);
  setPhase(room, "lobby");          // also clears everyone's ready state
  send(next, { t: "promoted", wasRunning });
  chatSys(room, `${next.name} is the host now.`);
  broadcast(room, { t: "notice", msg: `${why} ${next.name} is the host now.${wasRunning ? " The match ended; it can be started again from the lobby." : ""}` });
  sendRoster(room);
  return true;
}
const joinedMsg = (room, c, extra) => ({ t: "joined", id: c.id, slot: c.slot, room: room.code, host: room.host === c, phase: room.phase,
  token: c.token, game: room.game, system: room.system, mode: room.rules.mode, ...extra });
const tokenMatch = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// Single-player ghost mode: every player runs their own ROM; only checksums (never ROM data) reach the server.
const isGhost = room => room.rules.mode === "ghost";
// Shuffle lobbies (Co-op): the host's page runs every game (public/shuffler-core.js) and streams the one whose turn
// it is. The hub only keeps the list (names + consoles) and which game is on, for everyone's screen.
function cleanShuffle(sh) {
  if (!sh || !Array.isArray(sh.games)) return null;
  const games = sh.games.slice(0, 8).map(g => ({ name: cleanText(g?.name, 80), system: SYSTEMS[g?.system] && !isNativeSys(g.system) ? g.system : "" }))
    .filter(g => g.name && g.system);
  return games.length >= 2 ? { games } : null;
}
// ---- Race / speedrun (ghost mode + a shared timer). Splits are stamped by the hub, not the players' clocks:
// time = arrival - GO - half the player's round trip, so nobody's clock (or a slow tab) changes their time.
const MAX_SPLITS = 40;
function cleanSplits(list) {
  if (!Array.isArray(list)) return null;
  return list.map(x => cleanText(x, 40)).filter(Boolean).slice(0, MAX_SPLITS);
}
const raceRunners = room => [...room.clients.values()].filter(c => c.slot >= 0);
const splitCount = room => Math.max(1, room.rules.splits?.length || 0);
const fmtRace = ms => { const t = Math.max(0, Math.round(ms)), h = Math.floor(t / 3600e3), m = Math.floor(t / 60e3) % 60, sec = Math.floor(t / 1e3) % 60;
  return `${h ? h + ":" + String(m).padStart(2, "0") : m}:${String(sec).padStart(2, "0")}.${String(t % 1000).padStart(3, "0")}`; };
function startRace(room) {
  room.goAt = Date.now(); room.raceOver = false;
  for (const c of room.clients.values()) c.run = c.slot >= 0 ? { splits: [], done: null, quit: false } : null;
}
function raceCheckOver(room) {
  const runners = raceRunners(room).filter(c => c.run);
  if (room.raceOver || !runners.length || !runners.every(c => c.run.done != null || c.run.quit)) return;
  room.raceOver = true;
  const order = runners.filter(c => c.run.done != null).sort((a, b) => a.run.done - b.run.done);
  if (runners.length > 1) chatSys(room, `Race over: ${order.map((c, i) => `${i + 1}. ${c.name} ${fmtRace(c.run.done)}`).join(" · ") || "nobody finished"}.`);
}
function raceAct(room, c, act) {
  if (!room.rules.race || room.phase !== "playing" || !room.goAt || !c.run || c.slot < 0) return false;
  const run = c.run, now = Date.now();
  if (act === "split") {
    if (run.done != null || run.quit || now - (c.splitAt || 0) < 300) return false;     // 300 ms: no double-presses
    c.splitAt = now;
    const t = Math.max(0, Math.round(now - room.goAt - Math.min(500, (c.ws.rtt || 0) / 2)));
    run.splits.push(t);
    if (run.splits.length >= splitCount(room)) {
      run.done = t;
      const place = raceRunners(room).filter(x => x.run?.done != null && x.run.done <= t).length;
      chatSys(room, raceRunners(room).length > 1 ? `${c.name} finished ${place}${["th", "st", "nd", "rd"][place % 100 > 10 && place % 100 < 14 ? 0 : place % 10] || "th"} in ${fmtRace(t)}.`
        : `${c.name} finished in ${fmtRace(t)}.`);
      raceCheckOver(room);
    }
    return true;
  }
  if (act === "undo") {
    if (!run.splits.length || run.quit) return false;
    run.splits.pop(); run.done = null; room.raceOver = false;
    return true;
  }
  if (act === "forfeit") {
    if (run.done != null || run.quit) return false;
    run.quit = true;
    if (raceRunners(room).length > 1) chatSys(room, `${c.name} forfeited.`);
    raceCheckOver(room);
    return true;
  }
  if (act === "restart") {          // solo speedrun: reset the clock without leaving (the player resets their game)
    if (raceRunners(room).length !== 1) return false;
    startRace(room);
    return true;
  }
  return false;
}
function cleanRom(r) {
  if (!r || typeof r !== "object") return null;
  const crc = String(r.crc || "").toUpperCase();
  const size = Number(r.size);
  if (!/^[0-9A-F]{8}$/.test(crc) || !Number.isSafeInteger(size) || size <= 0) return null;
  return { crc, size, name: cleanText(r.name, 80) };
}
// Lobby passwords live in memory only, as salted scrypt hashes, for as long as the lobby exists.
function hashLobbyPw(pw) {
  const salt = crypto.randomBytes(16);
  return { salt, hash: crypto.scryptSync(pw, salt, 32) };
}
const checkLobbyPw = (room, pw) => !room.pw || !!pw && crypto.timingSafeEqual(crypto.scryptSync(String(pw || ""), room.pw.salt, 32), room.pw.hash);
const broadcast = (room, msg) => room.clients.forEach(c => send(c, msg));
// Room chat (text only, kept in memory for as long as the room exists). sys = a hub line, not a player's message.
function chat(room, entry) {
  room.chat = room.chat || []; room.chatSeq = (room.chatSeq || 0) + 1;
  const msg = { n: room.chatSeq, at: Date.now(), ...entry };
  room.chat.push(msg); if (room.chat.length > CHAT_KEEP) room.chat.shift();
  broadcast(room, { t: "chat", msg });
}
const chatSys = (room, text) => chat(room, { sys: true, text });
function chatAllowed(c) {
  const now = Date.now();
  c.chatTimes = (c.chatTimes || []).filter(t => now - t < CHAT_WINDOW);
  if (c.chatTimes.length >= CHAT_BURST) return false;
  c.chatTimes.push(now); return true;
}
const cleanCode = s => String(s || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24);
const cleanText = (s, n) => String(s || "").replace(CTRL_RE, "").trim().slice(0, n);

function freeSlot(room, except) {
  const used = new Set([...room.clients.values()].filter(c => c !== except).map(c => c.slot));
  for (let s = 0; s < MAX_PLAYERS; s++) if (!used.has(s) && !room.reserved.has(s)) return s;
  return -1;
}
const slotTaken = (room, s) => room.reserved.has(s) || [...room.clients.values()].some(c => c.slot === s);

// ---------------------------------------------------------------- Streamer Mode (waiting room + seat rotation)
// Co-op lobbies only. Everyone who joins starts in the waiting room (a spectator: they already get the stream), in
// line for a seat unless they choose "Sit out". A free guest seat is OFFERED to the first in line ("You're up!");
// they take it within OFFER_MS or are marked away and skipped. Rotating moves the seated guests (except ones the
// host keeps, e.g. a winner) to the back of the line. Optional turn timer. Moving seats is only a new seat -> player
// mapping in the host's page (no reconnect); the host's page releases every button of the seat that changed hands.
const OFFER_MS = 10000, TURN_WARN_MS = 15000;
const isStreamer = room => !!room.streamer?.on;
function streamerQueue(room) {
  room.queue = (room.queue || []).filter(id => {
    const c = room.clients.get(id);
    return c && c.slot < 0 && c !== room.host && !c.left && !c.sittingOut && !c.afk;
  });
  return room.queue;
}
function enqueue(room, c) {
  room.queue = (room.queue || []).filter(id => id !== c.id);
  if (c === room.host || c.sittingOut || c.afk) return;
  room.queue.push(c.id);
}
function dropOffers(room, c) { for (const [slot, o] of room.offers || []) if (o.id === c.id) room.offers.delete(slot); }
// Offer every free guest seat to the next person in line who hasn't got an offer yet.
function fillSeats(room) {
  if (!isStreamer(room) || room.phase === "countdown") return;
  room.offers = room.offers || new Map();
  const offered = new Set([...room.offers.values()].map(o => o.id));
  const line = streamerQueue(room).filter(id => !offered.has(id) && !room.clients.get(id).away);
  for (let slot = 0; slot < MAX_PLAYERS && line.length; slot++) {
    if (slotTaken(room, slot) || room.offers.has(slot)) continue;
    const c = room.clients.get(line.shift());
    room.offers.set(slot, { id: c.id, until: Date.now() + OFFER_MS });
    send(c, { t: "seat-offer", slot, ms: OFFER_MS });
  }
}
function seatFromLine(room, c, slot) {
  c.slot = slot; c.wasSeated = true; c.afk = false; c.warned = false;
  c.turnEnd = room.streamer.turnMin ? Date.now() + room.streamer.turnMin * 60e3 : 0;
  if (room.phase === "lobby") c.ready = "notready";
  else { c.ready = "ready"; c.progress = Math.max(c.progress || 0, 100); }
  room.queue = (room.queue || []).filter(id => id !== c.id);
  chatSys(room, `${c.name} is up: P${slot + 1}.`);
}
function unseat(room, c) {
  c.slot = -1; c.wasSeated = false; c.keep = false; c.muted = false; c.turnEnd = 0; c.warned = false;
  enqueue(room, c);
}
function rotateSeats(room) {
  const line = streamerQueue(room);
  if (!line.length) return "Nobody is waiting for a seat.";
  const going = [...room.clients.values()].filter(c => c !== room.host && c.slot >= 0 && !room.reserved.has(c.slot) && !c.keep).sort((a, b) => a.slot - b.slot);
  if (!going.length) return "No seats to rotate (kept seats stay).";
  for (const c of going) unseat(room, c);
  chatSys(room, `Seat rotation: ${going.map(c => c.name).join(", ")} back to the waiting room.`);
  return "";
}
function streamerMessage(room, me, isHost, m) {
  if ((m.t === "fx" || m.t === "fx-config") && fxMessage(room, me, isHost, m)) return true;
  const target = id => { const c = room.clients.get(Number(id)); return c && c !== room.host ? c : null; };
  switch (m.t) {
    case "streamer": {               // host: on / off, turn timer (minutes, 0 = off); allowed during a match too
      if (!isHost) return true;
      if (typeof m.on === "boolean") {
        if (m.on && (room.rules.mode !== "coop")) { send(me, { t: "notice", msg: "Streamer Mode works with Co-op Netplay lobbies." }); return true; }
        room.streamer = { on: m.on, turnMin: room.streamer?.turnMin || 0, at: Date.now() };
        if (m.on) {
          room.rules.spectators = true;
          if (room.rules.pass) { delete room.rules.pass; stopPass(room); }     // seats already rotate in Streamer Mode
          room.queue = [];
          for (const c of [...room.clients.values()].filter(c => c.slot < 0).sort((a, b) => a.id - b.id)) enqueue(room, c);
          chatSys(room, "Streamer Mode is on: new players join the waiting room and get a seat in turn.");
        } else { room.offers?.clear(); room.queue = []; if (room.fx) room.fx.on = false; for (const c of room.clients.values()) { c.turnEnd = 0; c.keep = false; } }
      }
      if (m.turnMin !== undefined && room.streamer) {
        const t = [0, 3, 5, 10, 15, 20, 30].includes(Number(m.turnMin)) ? Number(m.turnMin) : 0;
        room.streamer.turnMin = t;
        for (const c of room.clients.values()) if (c.slot >= 0 && c !== room.host) { c.turnEnd = t ? Date.now() + t * 60e3 : 0; c.warned = false; }
      }
      sendRoster(room); return true;
    }
    case "rotate": {
      if (!isHost || !isStreamer(room)) return true;
      const why = rotateSeats(room);
      if (why) send(me, { t: "notice", msg: why });
      sendRoster(room); return true;
    }
    case "seat-back": case "keep": case "mute-input": {
      if (!isHost || !isStreamer(room)) return true;
      const c = target(m.id); if (!c) return true;
      if (m.t === "seat-back" && c.slot >= 0 && !room.reserved.has(c.slot)) { unseat(room, c); chatSys(room, `${c.name} went back to the waiting room.`); }
      if (m.t === "keep") c.keep = !!m.on;
      if (m.t === "mute-input") c.muted = !!m.on;
      sendRoster(room); return true;
    }
    case "queue": {                  // a viewer: wait in line (on) or sit out (off)
      if (!isStreamer(room) || me === room.host) return true;
      me.sittingOut = !m.on; me.afk = false;
      if (me.slot < 0) { if (m.on) enqueue(room, me); else { room.queue = (room.queue || []).filter(id => id !== me.id); dropOffers(room, me); } }
      sendRoster(room); return true;
    }
    case "take": {                   // answer to a seat offer
      if (!isStreamer(room)) return true;
      const slot = Number(m.slot), o = room.offers?.get(slot);
      if (!o || o.id !== me.id) return true;
      room.offers.delete(slot);
      if (m.no) { me.sittingOut = true; room.queue = (room.queue || []).filter(id => id !== me.id); }
      else if (me.slot < 0 && !slotTaken(room, slot)) seatFromLine(room, me, slot);
      sendRoster(room); return true;
    }
  }
  return false;
}
// Once a second: expired offers (skip, mark away), turn warnings and turn ends (only when someone is waiting).
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!isStreamer(room)) continue;
    let changed = false;
    for (const [slot, o] of room.offers || []) {
      if (now < o.until) continue;
      room.offers.delete(slot);
      const c = room.clients.get(o.id);
      if (c) { c.afk = true; send(c, { t: "seat-offer-expired" }); }
      changed = true;
    }
    if (room.streamer.turnMin) {
      const waiting = streamerQueue(room).length > 0;
      for (const c of room.clients.values()) {
        if (!c.turnEnd || c.slot < 0 || c === room.host || c.keep) continue;
        if (!waiting) { if (now > c.turnEnd - TURN_WARN_MS) { c.turnEnd = now + TURN_WARN_MS + 5000; c.warned = false; } continue; }
        if (!c.warned && now >= c.turnEnd - TURN_WARN_MS) { c.warned = true; send(c, { t: "turn-warn", ms: c.turnEnd - now }); }
        if (now >= c.turnEnd) { unseat(room, c); chatSys(room, `${c.name}'s turn is over.`); changed = true; }
      }
    }
    if (changed) sendRoster(room);
  }
}, 1000).unref();
// ---------------------------------------------------------------- Viewer effects (Streamer Mode)
// Viewers earn points while they're in a Streamer Mode lobby and spend them on effects that work on any game:
// controls (applied by the host's page to the seats' input), speed / pause / rewind (EmulatorJS games only) and
// picture effects (CSS on everyone's game view, so they also show on a stream captured from the host's screen).
// One effect per group at a time; each effect has its own cooldown; the host picks which are allowed.
const FX = {
  invert:   { label: "Invert controls", group: "input",  ms: 15000, cost: 3, cd: 45000, native: true },
  swapab:   { label: "Swap A / B",      group: "input",  ms: 20000, cost: 2, cd: 40000, native: true },
  freeze:   { label: "Freeze controls", group: "input",  ms: 4000,  cost: 4, cd: 60000, native: true },
  fast:     { label: "Double speed",    group: "speed",  ms: 15000, cost: 3, cd: 45000, native: false },
  slow:     { label: "Slow motion",     group: "speed",  ms: 15000, cost: 2, cd: 45000, native: false },
  pause:    { label: "Pause",           group: "speed",  ms: 3000,  cost: 3, cd: 60000, native: false },
  rewind:   { label: "Rewind 10 s",     group: "time",   ms: 0,     cost: 5, cd: 90000, native: false },
  flip:     { label: "Upside down",     group: "visual", ms: 15000, cost: 2, cd: 40000, native: true },
  mirror:   { label: "Mirror",          group: "visual", ms: 15000, cost: 2, cd: 40000, native: true },
  gray:     { label: "Black & white",   group: "visual", ms: 20000, cost: 1, cd: 30000, native: true },
  negative: { label: "Invert colors",   group: "visual", ms: 15000, cost: 2, cd: 40000, native: true },
  tiny:     { label: "Tiny screen",     group: "visual", ms: 15000, cost: 2, cd: 40000, native: true },
};
Object.setPrototypeOf(FX, null);
const FX_START_POINTS = 3, FX_MAX_POINTS = 30, FX_EARN_MS = 30000, FX_VIEWER_GAP = 8000;
const fxOn = room => isStreamer(room) && !!room.fx?.on;
const FX_CATALOG = Object.entries(FX).map(([code, e]) => ({ code, label: e.label, group: e.group, cost: e.cost, ms: e.ms, native: e.native }));
function fxState(room) {
  const now = Date.now(), native = isNativeSys(room.system);
  return { on: true, native, effects: Object.entries(FX).filter(([code]) => room.fx.enabled.has(code)).map(([code, e]) => ({ code, label: e.label, group: e.group,
    ms: e.ms, cost: e.cost, ok: native ? e.native : true, cooldown: Math.max(0, (room.fx.cool[code] || 0) - now) })),
    active: Object.values(room.fx.active).filter(a => a.until > now || a.ms === 0).map(a => ({ code: a.code, label: FX[a.code].label, by: a.by, left: Math.max(0, a.until - now) })) };
}
// via (chat only): { free, pay(cost) -> "" or why not }. Chat effects don't need the lobby's own effects switch:
// the streamer ticked which ones chat may use in the OBS dialog (streamTools checks that before calling).
function fxTrigger(room, c, code, isHost, via) {
  const e = FX[code];
  if (via) room.fx = room.fx || { on: false, enabled: new Set(Object.keys(FX)), active: {}, cool: {} };
  if (!e || (!via && (!fxOn(room) || !room.fx.enabled.has(code)))) return "That effect isn't available.";
  if (isNativeSys(room.system) && !e.native) return "That effect only works with browser games.";
  if (room.phase !== "playing") return "Effects work once the match is running.";
  const now = Date.now();
  if ((room.fx.cool[code] || 0) > now) return `${e.label} is cooling down (${Math.ceil((room.fx.cool[code] - now) / 1000)} s).`;
  const busy = room.fx.active[e.group];
  if (busy && busy.until > now) return `Wait for ${FX[busy.code].label} to finish.`;
  if (via) { if (via.pay) { const why = via.pay(e.cost); if (why) return why; } }
  else if (!isHost) {
    if ((c.points ?? 0) < e.cost) return `Not enough points (${e.label} costs ${e.cost}).`;
    if (now - (c.fxAt || 0) < FX_VIEWER_GAP) return "One effect every few seconds, please.";
    c.points -= e.cost; c.fxAt = now;
  }
  room.fx.active[e.group] = { code, by: c.name, until: now + e.ms, ms: e.ms };
  room.fx.cool[code] = now + e.ms + e.cd;
  broadcast(room, { t: "fx", code, ms: e.ms, by: c.name, label: e.label });
  chatSys(room, `🎲 ${c.name}: ${e.label}${e.ms ? ` (${Math.round(e.ms / 1000)} s)` : ""}.`);
  overlayEvent(room, { kind: "fx", name: c.name, text: e.label });
  if (!e.ms) delete room.fx.active[e.group];
  overlayPush();
  return "";
}
function fxMessage(room, me, isHost, m) {
  if (m.t === "fx-config") {
    if (!isHost || !isStreamer(room)) return true;
    room.fx = room.fx || { on: false, enabled: new Set(Object.keys(FX)), active: {}, cool: {} };
    if (typeof m.on === "boolean") {
      room.fx.on = m.on;
      if (m.on) { for (const c of room.clients.values()) if (c.points == null) { c.points = FX_START_POINTS; c.fxEarn = Date.now(); } chatSys(room, "Viewer effects are on: viewers earn points while they watch and spend them on 🎲 effects."); }
    }
    if (Array.isArray(m.enabled)) room.fx.enabled = new Set(m.enabled.filter(code => FX[code]));
    sendRoster(room); return true;
  }
  if (m.t === "fx") {
    const why = fxTrigger(room, me, String(m.code || ""), isHost);
    if (why) send(me, { t: "notice", msg: why });
    sendRoster(room); return true;
  }
  return false;
}
// Points: +1 per 30 s in the lobby (not the host), up to 30. Effects end on time.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room.fx) continue;
    let changed = false;
    if (fxOn(room)) for (const c of room.clients.values()) {
      if (c === room.host || c.away) continue;
      if (c.points == null) { c.points = FX_START_POINTS; c.fxEarn = now; changed = true; continue; }
      if (now - (c.fxEarn || 0) >= FX_EARN_MS) { c.fxEarn = now; if (c.points < FX_MAX_POINTS) { c.points++; changed = true; } }
    }
    for (const [group, a] of Object.entries(room.fx.active)) if (a.until <= now) { delete room.fx.active[group]; broadcast(room, { t: "fx-end", code: a.code }); changed = true; }
    if (changed) { sendRoster(room); overlayPush(); }
  }
}, 1000).unref();

// OBS overlay data (/overlay/queue): only for a browser source on the hub's own computer, no account needed.
function overlayData(code) {
  // Without ?room=: the Streamer Mode lobby hosted from this PC (the streamer), newest first.
  const here = r => /^(127\.|::1$|::ffff:127\.)/.test(r.host?.ws?.ip || "");
  const list = [...rooms.values()].filter(r => r.host && (code ? r.code === code : isStreamer(r)))
    .sort((a, b) => here(b) - here(a) || (b.streamer?.at || 0) - (a.streamer?.at || 0));
  const r = list[0];
  if (!r) return { on: false };
  const seats = [];
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const c = [...r.clients.values()].find(x => x.slot === slot);
    if (c) seats.push({ slot, name: c.name, host: c === r.host, left: c.turnEnd && c !== r.host ? Math.max(0, c.turnEnd - Date.now()) : null });
    else if (r.reserved.has(slot)) seats.push({ slot, name: r.host.name + "'s PC", host: true, left: null });
  }
  const line = isStreamer(r) ? streamerQueue(r).map(id => r.clients.get(id).name) : [];
  return { on: true, streamer: isStreamer(r), game: r.game, system: SYSTEMS[r.system]?.label || r.system, phase: r.phase, seats, next: line.slice(0, 5), waiting: line.length };
}
// 📺 OBS overlay v2 state (/overlay/events). Without ?room=: the lobby hosted from this PC (the streamer's own), else
// a Streamer Mode lobby. Only names, the game, the console and seat states go out: never paths, IPs or account ids.
const OV_LAG_MS = 150, OV_MAX_STREAMS = 16;
const overlayStreams = new Set();
function overlayRoom(code) {
  const here = r => /^(127\.|::1$|::ffff:127\.)/.test(r.host?.ws?.ip || "");
  const list = [...rooms.values()].filter(r => r.host && (code ? r.code === code : here(r) || isStreamer(r)))
    .sort((a, b) => here(b) - here(a) || isStreamer(b) - isStreamer(a) || (b.streamer?.at || 0) - (a.streamer?.at || 0));
  return list[0] || null;
}
// The game's art: a cover next to the ROM in the library, else a downloaded one. Looked up once per game name.
function overlayCover(r) {
  if (r.ovCover && r.ovCover.game === r.game) return r.ovCover.file;
  let file = null;
  try {
    const g = scanLibrary().find(x => x.system === r.system && x.name === r.game && x.cover);
    if (g) file = g.cover.startsWith("~cache/") ? coverArt.file(g.cover.slice(7)) : romFile(g.cover);
    if (!file) { const c = coverArt.find(r.system, r.game); file = c ? coverArt.file(c) : null; }
  } catch {}
  r.ovCover = { game: r.game, file };
  return file;
}
// The bezel for the room's game (The Bezel Project): { id, kind } once it's in the cache, else null (fetched now).
function overlayBezel(r) {
  if (!r?.game || !r.system) return null;
  let ext = r.ovBezelExt?.game === r.game ? r.ovBezelExt.ext : undefined;
  if (ext === undefined) {
    try { ext = scanLibrary().find(x => x.system === r.system && x.name === r.game)?.ext || ""; } catch { ext = ""; }
    r.ovBezelExt = { game: r.game, ext };
  }
  return bezels.lookup(r.system, r.game, ext);
}
function overlayState(code, showCode, wantQr = false) {
  const r = overlayRoom(code);
  if (!r) return { on: false };
  r.ovKey = r.ovKey || crypto.randomBytes(8).toString("hex");     // names the cover without the room code
  const seats = [];
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const c = [...r.clients.values()].find(x => x.slot === slot);
    if (c) seats.push({ slot, name: c.name, host: c === r.host, voice: !!c.voice,
      status: c.away || c.left ? "away" : (c.ws?.rtt ?? 0) > OV_LAG_MS ? "lag" : "ok", ends: c.turnEnd && c !== r.host ? c.turnEnd : null });
    else if (r.reserved.has(slot)) seats.push({ slot, name: r.host.name + "'s PC", host: true, voice: false, status: "ok", ends: null });
  }
  const watching = [...r.clients.values()].filter(c => c.slot < 0 && !c.away && !c.left).length;
  const line = isStreamer(r) ? streamerQueue(r).map(id => r.clients.get(id)?.name).filter(Boolean) : [];
  // Clock widgets: seat rotation (earliest turn end), shuffle progress, race clock + finishers. Effects: what's running
  // now (the overlay applies the picture effects to its game video too, and shows who fired them).
  const now = Date.now();
  const rotateAt = seats.reduce((m, x) => x.ends && (!m || x.ends < m) ? x.ends : m, 0) || null;
  const sh = r.rules?.shuffle && r.shuffle ? { n: r.rules.shuffle.games.length, cur: r.shuffle.cur >= 0 ? r.rules.shuffle.games[r.shuffle.cur]?.name || "" : "",
    beaten: r.shuffle.beaten.filter(Boolean).length, done: !!r.shuffle.done } : null;
  const race = r.rules?.race && r.goAt && r.phase === "playing" ? { goAt: r.goAt, over: !!r.raceOver,
    done: [...r.clients.values()].filter(c => c.run?.done != null).sort((a, b) => a.run.done - b.run.done).slice(0, 4).map(c => ({ name: c.name, ms: c.run.done })) } : null;
  const fx = r.fx ? Object.values(r.fx.active).filter(a => a.until > now).map(a => ({ code: a.code, label: FX[a.code]?.label || "", by: ovName(a.by, "Someone"), until: a.until })) : [];
  for (const s of seats) s.name = ovName(s.name, `Player ${s.slot + 1}`);
  if (race) for (const x of race.done) x.name = ovName(x.name, "A racer");
  return { on: true, room: r.code, game: r.game || "", system: SYSTEMS[r.system]?.label || r.system || "", systemId: r.system || "",
    phase: r.phase, mode: r.rules?.mode || "", race: !!r.rules?.race, seats, watching, streamer: isStreamer(r), next: line.slice(0, 5).map((n, k) => ovName(n, `Viewer ${k + 1}`)),
    waiting: line.length, cover: overlayCover(r) ? r.ovKey : null, ...(showCode ? { code: r.code } : {}),
    rotateAt, shuffle: sh, raceClock: race, fx, feed: overlayHostHere(r),
    upNext: (r.upNext || []).slice(0, 10).map(x => ({ game: x.game, system: SYSTEMS[x.system]?.label || x.system || "", by: x.by ? ovName(x.by, "a viewer") : "" })),
    qr: ovQr(r, wantQr) };
}
const overlayHostHere = r => /^(127\.|::1$|::ffff:127\.)/.test(r?.host?.ws?.ip || "");
// 🛡 A name with a blocked word (Studio › chat › blocked words, the same list as chat) never reaches the stream.
const ovName = (n, instead) => streamTools.nameBlocked(n) ? instead : n;
// Fields that don't depend on a lobby (the timer runs with or without one; chat shows with or without one).
const overlayExtras = () => ({ timer: streamTools.timerState(), chat: streamTools.showChat(), theme: ovTheme, custom: ovCustom, forceQr: ovForceQr });
const FX_LIST = Object.entries(FX).map(([code, e]) => ({ code, label: e.label, native: e.native }));
function overlaySend(s) {
  const d = overlayState(s.code, s.showCode, s.wantQr);
  s.room = d.room || null; delete d.room;
  Object.assign(d, overlayExtras());
  if (s.bezel && d.on) d.bezel = overlayBezel(overlayRoom(s.code));
  feedCheck(s);
  const j = JSON.stringify(d);
  if (j === s.last) return;
  s.last = j;
  s.res.write(`event: state\ndata: ${j.slice(0, -1)},"now":${Date.now()}}\n\n`);
}
// 📡 The owner's buttons in the Studio: reload every second-PC page / end them all (after a new live key).
function liveStreams() { return [...overlayStreams].filter(s => s.live); }
function liveReloadAll() { for (const s of liveStreams()) { try { s.res.write("event: reload\ndata: {}\n\n"); } catch {} } }
function liveEndAll() { for (const s of liveStreams()) { try { s.res.end(); } catch {} } }
// The owner's view (GET/POST /api/overlay/live): the setting, the link(s) to type into the second PC (this PC's own
// LAN / VPN addresses + its .local name), what the hub listens on, and who's connected (address end only).
function liveInfo() {
  const t = liveKey.get(), addrs = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    const net = a.family === "IPv4" && !a.internal ? Guard.netOf(a.address) : "";
    if (net === "lan" || net === "vpn") addrs.push({ net, url: `http://${a.address}:${PORT}/overlay/live?t=${t}` });
  }
  const ln = localName?.status?.();
  if (ln?.name && ln.state === "on") addrs.unshift({ net: "name", url: `http://${ln.name}.local:${PORT}/overlay/live?t=${t}` });
  const h = String(HOST).toLowerCase();
  const listen = h === "::" || h === "0.0.0.0" ? "all" : /^(127\.|::1$|localhost$)/.test(h) ? "local" : "one";
  // 📡 diagnostics: where the video comes from, the bezel for the game now, and each page's own feed stats
  const r = overlayRoom(null), bz = r ? overlayBezel(r) : null, game = ovCustom.studio?.game || "hub";
  return { on: ovLive.on, nets: ovLive.nets, listen, addrs, max: OV_LIVE_MAX, path: `/overlay/live?t=${t}`,
    source: game === "none" ? "none" : game === "window" ? (studioSrc ? "window" : "window-off") : (r && overlayHostHere(r) ? "hub" : "hub-off"),
    game: r?.game || "", bezel: bz ? bz.kind : "", videoMax: OV_LIVE_VIDEO,
    clients: liveStreams().map(s => ({ who: s.live.who, kind: s.live.kind, since: s.live.at, video: !!s.video,
      feed: !!s.feedTo, stats: s.stats && Date.now() - s.stats.at < 15000 ? s.stats : null })) };
}
// Every `state` event is a FULL snapshot (never a delta), sent on connect and on every change, so a stream that drops
// or reconnects can't drift: the next event is the whole truth. `now` is this hub's clock when it was sent, so a second
// PC with a different clock counts timers from the hub's time (it also comes every 20 s in a `tick`).
// live: 📡 a second-PC stream ({at, who, kind}: shown to the owner in the Studio), at most OV_LIVE_MAX of them.
// src: 📡 the owner's Studio (this PC), the broadcast source of its picked emulator window (one at a time: newest wins).
function overlayStream(req, res, code, showCode, video, bezel = false, wantQr = false, live = null, src = false) {
  // (the dock asks with video=0; it also gets the effect list once, for its buttons)
  if (overlayStreams.size >= OV_MAX_STREAMS || (live && [...overlayStreams].filter(x => x.live).length >= OV_LIVE_MAX)) { res.writeHead(503); return res.end(); }
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  const s = { res, code, showCode, wantQr, last: "", room: null, video, bezel, feedId: video ? crypto.randomBytes(9).toString("base64url") : null, feedTo: null, live, src };
  overlayStreams.add(s);
  if (src) {
    if (studioSrc) feedSrcGone(studioSrc);
    studioSrc = s;
    setImmediate(() => { for (const x of overlayStreams) if (x.live && x.video) feedCheck(x); });   // second PCs waiting for it
  }
  res.write("retry: 2000\n\n");
  for (const line of streamTools.history()) res.write(`event: chat\ndata: ${JSON.stringify(line)}\n\n`);
  res.write(`event: fxlist\ndata: ${JSON.stringify(FX_LIST)}\n\n`);
  overlaySend(s);
  const hb = setInterval(() => { try { res.write(`event: tick\ndata: ${JSON.stringify({ now: Date.now() })}\n\n`); } catch {} }, 20000);
  const done = () => { clearInterval(hb); overlayStreams.delete(s); feedBye(s); if (studioSrc === s) feedSrcGone(s); };
  req.on("close", done); res.on("close", done);
}

// ---- 🎬 Game feed: the overlay page shows the game itself, so one Browser Source = game + overlay, for every console
// (browser cores, native emulators shared in the lobby, Android, shuffles). The video comes straight from the host's
// own page over a WebRTC connection on this computer; the hub only relays the connection setup (SDP / ICE) between
// the overlay (this PC, with the overlay key) and the host page (the owner's lobby hosted from this PC). The stream
// itself never passes through the hub, and no other lobby or computer is involved.
const FEED_SIG_MAX = 32 * 1024;            // a real offer is 5-15 KB
// 📡 Who sends a page its video: a second PC's page with the Studio set to an emulator window gets the Studio's picked
// window; everything else gets the lobby page hosted from this PC (as before).
function feedTarget(s) {
  if (s.live && ovCustom.studio?.game === "window") return studioSrc;
  const r = s.room ? rooms.get(s.room) : null;
  return r && overlayHostHere(r) ? r.host : null;
}
// A host page is a ws player; the Studio source is an SSE stream (`event: src`).
function feedSend(t, m) {
  if (t?.src) { try { t.res.write(`event: src\ndata: ${JSON.stringify(m)}\n\n`); } catch {} }
  else if (t) send(t, m);
}
function feedCheck(s) {
  if (!s.video) return;
  const host = feedTarget(s), hw = host?.src ? host.res : host?.ws || null;
  if (host === s.feedTo && hw === s.feedWs) return;               // a reloaded host page is the same player on a new socket
  if (s.feedTo) { feedSend(s.feedTo, { t: "obs-bye", id: s.feedId }); s.feedId = crypto.randomBytes(9).toString("base64url"); }
  s.feedTo = host; s.feedWs = hw; s.stats = null;
  try { s.res.write(`event: feed\ndata: ${JSON.stringify({ id: s.feedId, on: !!host })}\n\n`); } catch {}
  // lan: a second PC's peer (more bitrate; the sender watches the link and drops to 720p30 on a slow one)
  if (host) feedSend(host, { t: "obs-want", id: s.feedId, lan: !!s.live, ...(host.src ? { ice: iceServers() } : {}) });
}
function feedBye(s) { if (s.feedTo) feedSend(s.feedTo, { t: "obs-bye", id: s.feedId }); s.feedTo = null; }
// The Studio closed (or a newer Studio took over): its live pages show standby until a source is back.
function feedSrcGone(src) {
  if (studioSrc === src) studioSrc = null;
  for (const s of overlayStreams) if (s.feedTo === src) {
    s.feedTo = null; s.feedWs = null; s.feedId = crypto.randomBytes(9).toString("base64url");
    try { s.res.write(`event: feed\ndata: ${JSON.stringify({ id: s.feedId, on: false })}\n\n`); } catch {}
  }
  setImmediate(() => { for (const s of overlayStreams) if (s.live && s.video) feedCheck(s); });
}
// Only offers / answers / ICE candidates of a sane size pass.
function feedSignalOk(d) {
  if (!d || typeof d !== "object") return false;
  if (d.sdp) return typeof d.sdp === "object" && (d.sdp.type === "offer" || d.sdp.type === "answer") && typeof d.sdp.sdp === "string" && d.sdp.sdp.length < FEED_SIG_MAX;
  if (d.c) return typeof d.c === "object" && typeof d.c.candidate === "string" && d.c.candidate.length < 1024;
  return false;
}
// From the host page (ws): to the overlay stream with that feed id, only if it is watching this host's lobby.
function feedFromHost(me, m) {
  const s = [...overlayStreams].find(x => x.feedId && x.feedId === m.id && x.feedTo === me);
  if (!s) return;
  if (m.t === "obs-signal" && feedSignalOk(m.data)) s.res.write(`event: signal\ndata: ${JSON.stringify({ id: s.feedId, data: m.data, ice: iceServers() })}\n\n`);
}
// From the overlay (POST /overlay/signal): to the host page it is connected to. A live key reaches live pages only.
function feedFromOverlay(id, data, live = false) {
  const s = [...overlayStreams].find(x => x.feedId && x.feedId === id);
  if (!s?.feedTo || !feedSignalOk(data) || !!s.live !== live) return false;
  feedSend(s.feedTo, { t: "obs-signal", id, data });
  return true;
}
// 📡 What a page's game feed looks like at its end (Studio diagnostics): numbers and fixed words only.
function feedStats(id, st, live = false) {
  const s = [...overlayStreams].find(x => x.feedId && x.feedId === id);
  if (!s || !!s.live !== live || !st || typeof st !== "object") return false;
  const n = (v, hi) => Number.isFinite(Number(v)) ? Math.max(0, Math.min(hi, Math.round(Number(v)))) : 0;
  const w = (v, list) => list.includes(v) ? v : "";
  s.stats = { w: n(st.w, 8192), h: n(st.h, 8192), fps: n(st.fps, 240), kbps: n(st.kbps, 200000), audio: st.audio === true,
    net: w(st.net, ["lan", "nat", "relay"]), dir: w(st.dir, ["lobby", "loading", "game", "inter", "off"]),
    bezel: w(st.bezel, ["game", "console", "cfg", "crt", "none"]), at: Date.now() };
  return true;
}

// 🎛 Dock actions. Only ever on the lobby hosted from this PC (the streamer's own); the same rules as the host's buttons.
function dockAct(b) {
  const act = String(b.act || "");
  if (act.startsWith("timer:")) { streamTools.timerAct(act.slice(6)); return ""; }
  if (act === "qr") { ovForceQr = !ovForceQr; ovChanged(); return ""; }        // 🔳 Force QR on / off
  const r = overlayRoom(null);
  if (!r || !overlayHostHere(r)) return "Host a lobby from this computer first.";
  if (act === "rotate") {
    if (!isStreamer(r)) return "Seat rotation needs Streamer Mode (in the lobby's Match card).";
    const why = rotateSeats(r); sendRoster(r); return why;
  }
  if (act === "fx") {
    const why = fxTrigger(r, { name: r.host.name }, String(b.code || ""), false, { free: true });
    if (!why) sendRoster(r);
    return why;
  }
  return "Unknown action.";
}

// ---- 💬 chat + speedrun timer (core/streaming/streamtools.mjs)
function overlayChat(line) {
  if (!overlayStreams.size) return;
  const msg = `event: chat\ndata: ${JSON.stringify(line)}\n\n`;
  for (const s of overlayStreams) { try { s.res.write(msg); } catch {} }
}
const streamTools = createStreamTools({
  cacheDir: STATE_DIR, fxCodes: Object.keys(FX),
  onChat: overlayChat,
  // A moderator deleted a message / removed a chatter: the overlays and the dock drop those lines (by number only).
  onRemove: ev => { const msg = `event: chatdel\ndata: ${JSON.stringify(ev)}\n\n`; for (const s of overlayStreams) { try { s.res.write(msg); } catch {} } },
  onToast: ev => { const msg = `event: toast\ndata: ${JSON.stringify(ev)}\n\n`; for (const s of overlayStreams) { try { s.res.write(msg); } catch {} } },
  onChange: () => { for (const s of overlayStreams) s.last = ""; overlayPush(); },
  // Chat effects go to the lobby hosted from this PC (the streamer's), never anywhere else.
  trigger: (code, name, via) => {
    const r = overlayRoom(null);
    if (!r || !overlayHostHere(r)) return "no game is hosted from the streamer's PC";
    const why = fxTrigger(r, { name: cleanText(name, 40) }, code, false, via);
    if (!why) sendRoster(r);
    return why;
  },
});
let overlayTimer = null;
function overlayPush() {
  if (!overlayStreams.size || overlayTimer) return;
  overlayTimer = setTimeout(() => { overlayTimer = null; for (const s of overlayStreams) { try { overlaySend(s); } catch {} } }, 100);
}
// A toast on the overlays showing this room (achievement unlocked, save state). Text is shown with textContent only.
function overlayEvent(room, ev) {
  if (!overlayStreams.size) return;
  overlayPush();
  const msg = `event: toast\ndata: ${JSON.stringify({ kind: ev.kind, name: ovName(String(ev.name || "").slice(0, 40), "A player"), text: String(ev.text || "").slice(0, 120), room: true })}\n\n`;
  setTimeout(() => { for (const s of overlayStreams) if (s.room === room.code) { try { s.res.write(msg); } catch {} } }, 150);
}
// Lag and away states change without a roster message: re-check while an overlay is open (sends only changes).
setInterval(overlayPush, 3000).unref();
function roomList() {
  return [...rooms.values()].filter(r => r.host).map(r => {
    const guests = [...r.clients.values()].filter(c => c !== r.host);
    const seated = guests.filter(c => c.slot >= 0).length;
    return { code: r.code, game: r.game, system: r.system, host: r.host.name, hostKey: r.owner, locked: !!r.pw,
      players: r.reserved.size + seated, open: Math.max(0, MAX_PLAYERS - r.reserved.size - seated), max: MAX_PLAYERS,
      spectators: guests.length - seated, watchable: r.rules.spectators && r.clients.size < MAX_CLIENTS,
      phase: r.phase, hostRtt: r.host.ws.rtt ?? null, mode: r.rules.mode, race: !!r.rules.race,
      // Lobby Browser: who's in it (names only, as anyone joining would see them), host first.
      names: [...r.clients.values()].filter(c => !c.away && !c.left).sort((a, b) => (b === r.host) - (a === r.host) || (a.slot < 0) - (b.slot < 0))
        .slice(0, MAX_CLIENTS).map(c => ({ name: c.name, host: c === r.host, watching: c.slot < 0 })) };
  });
}
let listTimer = null;
function pushRoomList() {
  overlayPush();
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    const msg = JSON.stringify({ t: "rooms", rooms: roomList() });
    friendsChanged();                   // friends see who's in which lobby
    for (const ws of lobbyWatchers) if (ws.readyState === 1) ws.send(msg);
    discovery.lobbiesChanged();
  }, 100);
}
// This hub's lobbies in the shared discovery schema (core/net/discovery.mjs), for LAN beacons and the master pool.
function discoveryLobbies() {
  // A link session ends when this PC's VBA-M is closed.
  if ((link.hosting || link.joined) && !native.isRunning()) {
    if (link.joined) releaseSeat(link.joined);
    link.stop("ended (VBA-M closed)");
  }
  let sys360 = null; try { sys360 = syslink.lobby(); } catch { /* not created yet (first beacon at startup) */ }
  const own = link.lobby();
  return [...(own ? [own] : []), ...(sys360 ? [sys360] : []), ...roomList().map(r => ({ lobby_id: r.code, host_name: r.host, emulator_core: isNativeSys(r.system) ? `native:${r.system}` : "emulatorjs",
    game_title: r.game || "", current_players: r.players, max_players: r.max, system: r.system, locked: r.locked, phase: r.phase, mode: r.mode,
    netplay_mode: r.system === "wiiu" && native.pretendoCached()?.ready ? "pretendo" : "netplay" }))];
}
// One master pool per computer is enough: a duckling never becomes one, even when .env says MASTER_SERVER=1.
const masterPool = process.env.MASTER_SERVER === "1" && !DUCKLING ? createMasterPool() : null;
// 🦆 MommaDock (MOMMADOCK=1, usually the Docker hub on a NAS): an owner-only board of every RetroDuck and duckling
// on this network (/momma.html). Presence beacons let it see idle ducks too; they are on by default for ducklings
// and a MommaDock, off for a normal hub (LAN_PRESENCE=1 / 0 overrides), so a normal hub never announces itself on a
// network it merely joins.
const MOMMADOCK = process.env.MOMMADOCK === "1";
// 🐣 Duckling node (RH_NODE=1, the main hub of a PC): a MommaDock on this network can adopt it (both owners confirm
// a 6-digit code) and then start / stop its stations. core/net/node-agent.mjs; the MommaDock side is core/net/momma.mjs.
const NODE = process.env.RH_NODE === "1" && !DUCKLING && !MOMMADOCK;
const LAN_PRESENCE = process.env.LAN_PRESENCE === "1" || (process.env.LAN_PRESENCE !== "0" && (!!DUCKLING || MOMMADOCK || NODE));
const NODE_NAME = String(process.env.RH_NAME || os.hostname() || "RetroDuck").replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 32);
const momma = MOMMADOCK ? createMomma({ cacheDir: STATE_DIR, name: NODE_NAME }) : null;
const loopbackOnly = /^(127\.|::1$|localhost$)/i.test(HOST);
// 🏠 Wi-Fi name (http://<name>.local): main hub only, and only when it listens on the LAN. Started once the hub is up.
let localName = null;
const localNameOk = !DUCKLING && !loopbackOnly && process.env.LOCAL_NAME_SERVICE !== "0";
const discovery = createDiscovery({ lobbies: discoveryLobbies, port: PORT, advertise: !loopbackOnly, publicUrl: PUBLIC_URL,
  masterUrl: process.env.MASTER_SERVER_URL || "", version: APP_VERSION, onChange: pushLanList,
  presence: LAN_PRESENCE, duckling: DUCKLING, momma: momma?.pub || "",
  // 🌊 An open Pond with games is announced on the LAN (Swan's "nearby" finds it); off with the Pond, LAN_DISCOVERY=0 or loopback.
  pond: () => { const p = pondNow(); return p.on && p.games.size ? { title: p.title } : null; } });
// A node runs stations.py with fixed arguments for the few commands core/net/pairing.mjs allows (already checked and
// cleaned by the node agent; names are [a-z0-9-] only).
let steamGuestBusy = false;
function runSteamGuest(action) {
  const py = process.env.NATIVE_PYTHON || process.env.RH_PYTHON || (process.platform === "win32" ? "python" : "python3");
  return new Promise(resolve => execFile(py, [...(py === "py" ? ["-3"] : []), "-I", path.join(ROOT, "core", "runner", "steam_guest.py"), action],
    { cwd: ROOT, timeout: 150000, windowsHide: true, maxBuffer: 1 << 16 }, (err, stdout) => {
      const line = String(stdout || "").trim().split(/\r?\n/).pop();
      try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, error: err ? "Steam switch failed." : "No answer." }); }
    }));
}
if (fs.existsSync(path.join(ROOT, "cache", "steam-guest", "state.json")))
  console.warn("🎮 A guest Steam session is still open (your Steam login is hidden). End it from a PC lobby, or run: python core/runner/steam_guest.py end");
function runNodeCommand(cmd, args) {
  const argv = cmd === "stations.status" ? ["status"]
    : cmd === "stations.start" ? ["start", ...(args.windowed ? ["--windowed"] : []), ...args.names]
    : cmd === "stations.stop" ? ["stop", ...args.names] : null;
  if (!argv) return Promise.resolve({ ok: false, out: "Not allowed." });
  const py = process.env.NATIVE_PYTHON || process.env.RH_PYTHON || (process.platform === "win32" ? "python" : "python3");
  return new Promise(resolve => execFile(py, [...(py === "py" ? ["-3"] : []), "-I", path.join(ROOT, "stations.py"), ...argv],
    { cwd: ROOT, timeout: 120000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: (String(stdout) + String(stderr)).trim().slice(-2000) || (err ? String(err.message) : "") })));
}
const nodeAgent = NODE ? createNodeAgent({ cacheDir: STATE_DIR, name: NODE_NAME, version: APP_VERSION,
  mommas: () => discovery.mommas(), run: runNodeCommand }) : null;
discovery.setWatching(() => lobbyWatchers.size > 0);
// GBA link-cable sessions between hubs on this network (core/net/link.mjs).
let linkHostName = "Host";
const link = createLink({ hubId: discovery.hubId, hostName: () => linkHostName });
setInterval(() => { if (link.hosting || link.joined) discoveryLobbies(); }, 3000).unref();   // notice VBA-M closing
// 🐝 Seat heartbeat: while this hub plays in another hub's link session, re-claim the same seat (claim is idempotent),
// so the host frees it ~70 s after this PC goes away (older hubs without hb keep the 10-minute rule).
setInterval(() => {
  link.prune();
  const j = link.joined;
  if (!j?.sha1) return;
  fetch(`${j.hostBase}/api/link/claim`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lobby_id: j.lobbyId, hub: discovery.hubId, name: j.name, sha1: j.sha1, hb: 1 }), signal: AbortSignal.timeout(6000),
    redirect: "error" }).then(r => r.body?.cancel()).catch(() => {});
}, SEAT_BEAT_MS).unref();
// Xbox 360 System Link rooms between hubs (core/net/syslink.mjs): each PC runs its own Xenia (netplay build).
const syslink = createSyslinkRoutes({ hubId: discovery.hubId, json, readBody, readSession, localOwner, sameOrigin, library, romFile, native,
  discovery, emuRoot: emuDirOf(ROOT, process.env.EMULATORS_DIR) });
const lanIp = () => Object.values(os.networkInterfaces()).flat().find(a => a && (a.family === "IPv4" || a.family === 4) && !a.internal)?.address || "127.0.0.1";
// A request straight from another computer on this network: no proxy / tunnel in between.
function directLan(req) {
  // Another hub's server on the LAN: private address, not relayed, and not a web page (Guard.hubPeerAllowed: no
  // browser markers, Host is an address or LAN-only name, so DNS rebinding from a website can't reach it).
  return PRIVATE_IP.test(String(req.socket.remoteAddress || "")) && Guard.hubPeerAllowed(req);
}
// A browser on this network talking to us directly: private address, not relayed by the tunnel or a proxy, and the
// Host is an address or a LAN-only name. The Pond's "On this network" list (other ducks' LAN links) goes only here,
// never to someone who opened the Pond through the 🌍 Internet link.
const fromLan = req => PRIVATE_IP.test(String(req.socket.remoteAddress || "")) && !Guard.viaProxy(req) && Guard.lanHostName(req);
// 🌊 Pond on the LAN: open rooms on other ducks (MommaDock, ducklings, cabinets, other PCs) heard through LAN beacons,
// and idle ducks with presence (open units: their own Pond can start a game). Read-only: just links to each duck.
function pondNetwork() {
  const ducks = discovery.ducks();
  const nameOf = new Map(ducks.map(d => [d.address, d.name]));
  const rooms = discovery.list().filter(l => l.is_lan && l.mode !== "link" && l.mode !== "syslink").slice(0, 40).map(l => {
    let base = ""; try { base = new URL(l.connection_string).origin; } catch { /* cleaned by discovery */ }
    return { duck: nameOf.get(base) || null, game: l.game_title, system: l.system, host: l.host_name,
      players: l.current_players, max: l.max_players, phase: l.phase, locked: l.locked, url: l.connection_string };
  });
  const units = ducks.filter(d => d.state === "up" && d.presence && !d.lobbies).slice(0, 40)
    .map(d => ({ duck: d.name, url: d.address + "/pond.html" }));
  return { rooms, units };
}
const nodeHits = new Map();    // ip -> { n, at }: duckling nodes calling this MommaDock, 200 a minute per address
function nodeThrottled(ip) {
  const now = Date.now(), e = nodeHits.get(ip);
  if (!e || now - e.at > 60e3) { nodeHits.set(ip, { n: 1, at: now }); if (nodeHits.size > 1000) nodeHits.clear(); return false; }
  return ++e.n > 200;
}
const pingHits = new Map();    // ip -> { n, at }: 🐝 RomSwarm path timing, 120 a minute per address
function pingThrottled(ip) {
  const now = Date.now(), e = pingHits.get(ip);
  if (!e || now - e.at > 60e3) { pingHits.set(ip, { n: 1, at: now }); if (pingHits.size > 500) pingHits.clear(); return false; }
  return ++e.n > 120;
}
const linkHits = new Map();    // ip -> { n, at }: hub-to-hub link requests, 30 a minute per address
function linkThrottled(ip) {
  const now = Date.now(), e = linkHits.get(ip);
  if (!e || now - e.at > 60e3) { linkHits.set(ip, { n: 1, at: now }); if (linkHits.size > 500) linkHits.clear(); return false; }
  return ++e.n > 30;
}
function releaseSeat(j) {
  fetch(`${j.hostBase}/api/link/release`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lobby_id: j.lobbyId, hub: discovery.hubId }), signal: AbortSignal.timeout(4000), redirect: "error" })
    .then(r => r.body?.cancel()).catch(() => {});
}
// Games VBA-M can link: GBA, Game Boy and Game Boy Color, from the browser consoles' folders or VBA-M's own (gbalink).
const LINK_EXTS = new Set(["gba", "gb", "gbc"]);
const isGbaGame = g => ["gba", "gb", "gbc", "gbalink"].includes(g.system) && LINK_EXTS.has(g.ext) && !g.app;
// Other hubs' lobbies. LAN ones (private 192.168.x addresses) only go to browsers on the same private network:
// a friend coming in over the internet / tunnel can't reach them, and shouldn't learn the owner's LAN layout.
const PRIVATE_IP = /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.)|^::1$|^f[cd][0-9a-f]{2}:/i;
function lanMsgFor(ws) {
  const all = discovery.list();
  return JSON.stringify({ t: "lan", lobbies: ws.privateNet ? all : all.filter(l => !l.is_lan) });
}
function pushLanList() {
  for (const ws of lobbyWatchers) if (ws.readyState === 1) ws.send(lanMsgFor(ws));
}
// 🪑 Seat snapshot (contract schema v1): who holds each seat, the line, how many watch. "pad" = this seat gets a
// virtual controller on the host (an occupied REMOTE seat; the host's own seats and empty seats never do).
// Ids are the room's client numbers, never account keys or addresses.
function seatsSnapshot(room) {
  const by = new Map([...room.clients.values()].filter(c => c.slot >= 0).map(c => [c.slot, c]));
  return { v: 1, max: MAX_PLAYERS,
    seats: Array.from({ length: MAX_PLAYERS }, (_, slot) => {
      const c = by.get(slot);
      if (!c) return { slot, who: null, reserved: room.reserved.has(slot) || undefined };
      if (c === room.host) return { slot, who: "host", local: true };
      // Disconnected: the seat is held for a reconnect (RESUME_MS), but its pad is unplugged right away.
      return c.away ? { slot, who: c.id, held: true } : { slot, who: c.id, pad: true };
    }),
    line: [...(room.queue || [])].filter(id => room.clients.get(id)?.slot < 0),
    spectators: [...room.clients.values()].filter(c => c.slot < 0).length };
}
// 🛋 Co-op line without Streamer Mode: a seat that frees up (someone released it, went to watch or left) goes
// straight to the first person in line; their controller is hot-plugged by the host's page (syncPads).
function promoteLine(room) {
  if (isStreamer(room) || room.rules.mode !== "coop" || room.phase === "countdown") return;
  const line = streamerQueue(room).filter(id => !room.clients.get(id).away);
  for (let slot = 0; slot < MAX_PLAYERS && line.length; slot++) {
    if (slotTaken(room, slot)) continue;
    const c = room.clients.get(line.shift());
    c.slot = slot; c.wasSeated = true;
    if (room.phase === "lobby") c.ready = "notready"; else { c.ready = "ready"; c.progress = Math.max(c.progress || 0, 100); }
    room.queue = room.queue.filter(id => id !== c.id);
    chatSys(room, `${c.name} took the free seat: P${slot + 1}.`);
  }
}
function sendRoster(room) {
  if (isStreamer(room)) { streamerQueue(room); fillSeats(room); } else promoteLine(room);
  // The player with the controller left their seat or the room: hand it on now instead of waiting out the timer.
  if (room.pass && room.pass.cur != null && !(room.clients.get(room.pass.cur)?.slot >= 0)) return passNext(room);
  broadcast(room, { t: "roster", players: roster(room), hostId: room.host?.id ?? null, game: room.game, system: room.system,
    phase: room.phase, rules: room.rules, reserved: [...room.reserved], staged: !!room.staged, upNext: room.upNext || [], seats: seatsSnapshot(room),
    ...(room.rules.race && room.goAt ? { race: { elapsed: Date.now() - room.goAt, over: !!room.raceOver } } : {}),
    ...(room.rules.shuffle ? { shuffle: room.shuffle || { cur: -1, beaten: [], done: false } } : {}),
    ...(room.pass ? { pass: { cur: room.pass.cur, name: room.clients.get(room.pass.cur)?.name || "", left: Math.max(0, room.pass.ends - Date.now()), secs: room.rules.pass } } : {}),
    ...(isStreamer(room) ? { streamer: { on: true, turnMin: room.streamer.turnMin, waiting: (room.queue || []).length,
      fx: { ...(fxOn(room) ? fxState(room) : { on: false }), enabled: [...(room.fx?.enabled || Object.keys(FX))], catalog: FX_CATALOG } } } : {}) });
  pushRoomList();
}
// 🎮 Pass the controller (co-op, browser consoles): the hub decides whose turn it is, the host's page routes that
// player's buttons to P1 and drops everyone else's. Seated players take turns in seat order.
const PASS_SECS = [15, 30, 60, 120, 300];
const UPNEXT_MAX = 20;     // 📋 games in a lobby's Up next list
const passAllowed = room => room.rules.mode === "coop" && !room.rules.race && !room.rules.shuffle && !isStreamer(room) && !isNativeSys(room.system);
function stopPass(room) { clearTimeout(room.passT); room.passT = null; room.pass = null; }
function passNext(room, first = false) {
  clearTimeout(room.passT);
  const seated = [...room.clients.values()].filter(c => c.slot >= 0 && !c.left).sort((a, b) => a.slot - b.slot);
  if (!seated.length || !room.rules.pass) { room.pass = null; return sendRoster(room); }
  const at = first || !room.pass ? -1 : seated.findIndex(c => c.id === room.pass.cur);
  // The player who had it may have left: continue from the next seat after theirs.
  const prevSlot = room.pass ? room.clients.get(room.pass.cur)?.slot ?? room.pass.slot : -1;
  const next = at >= 0 ? seated[(at + 1) % seated.length] : (first ? seated[0] : seated.find(c => c.slot > prevSlot) || seated[0]);
  const ms = room.rules.pass * 1000;
  room.pass = { cur: next.id, slot: next.slot, ends: Date.now() + ms };
  room.passT = setTimeout(() => { if (room.phase === "playing" && room.pass) passNext(room); }, ms);
  room.passT.unref?.();
  sendRoster(room);
}
function setPhase(room, phase) {
  room.phase = phase;
  // Race: the hub's clock is the race clock. It starts on GO, the same moment every player's game unpauses.
  if (phase === "playing" && room.rules.race) startRace(room);
  if (phase === "playing" && room.rules.pass && passAllowed(room)) passNext(room, true);
  else if (phase !== "playing") stopPass(room);
  if (phase === "lobby") { room.goAt = null; room.raceOver = false; for (const c of room.clients.values()) c.run = null; }
  if (phase === "loading") for (const c of room.clients.values()) { c.ready = "loading"; c.progress = 0; }
  if (phase === "lobby") for (const c of room.clients.values()) { c.ready = "notready"; c.progress = 0; }
  broadcast(room, { t: "phase", phase });
}
// Co-op: lobby -> countdown -> loading -> playing (the host's stream starts once everyone is connected).
// Ghost: lobby -> loading -> countdown -> playing, so every player's own emulator is booted (paused) before
// the 3-2-1 and all runs start together on GO. A cancelled ghost countdown returns to the loaded state.
function cancelCountdown(room, reason) {
  if (room.phase !== "countdown") return false;
  clearTimeout(room.cd); room.cd = null;
  room.phase = room.staged ? "loading" : "lobby";
  broadcast(room, { t: "countdown", cancelled: true, reason });
  return true;
}
function runCountdown(room, after) {
  room.phase = "countdown";
  broadcast(room, { t: "countdown", ms: COUNTDOWN_MS });
  room.cd = setTimeout(() => { room.cd = null; if (room.phase === "countdown") { after(); sendRoster(room); } }, COUNTDOWN_MS);
}
const needsReady = room => [...room.clients.values()].filter(c => c.slot >= 0 && c !== room.host);   // the host readies by pressing Start
function checkLoaded(room) {
  if (room.phase !== "loading" || !room.host) return;
  if (![...room.clients.values()].every(c => c.progress >= 100)) return;
  if (!isGhost(room)) {
    for (const c of room.clients.values()) c.ready = "ready";
    return setPhase(room, "playing");
  }
  // Ghost: the first time everyone is loaded the countdown starts by itself; after an abort the host restarts it.
  if (room.staged) return;
  room.staged = true;
  runCountdown(room, () => setPhase(room, "playing"));
}

// ---------------------------------------------------------------- friends (presence + invites, this hub only)
// Each player keeps their friends list in their own browser (account IDs). The page opens a small presence socket
// and sends that list ({t:"friends"}). The hub only ever tells you about someone when you have BOTH added each
// other: then you see them online, in which lobby, and can invite them. Someone who added you (but you haven't
// added back) shows as a friend request while they're online. "Appear offline" hides you from everyone.
// Nothing is stored: lists live in memory for as long as the socket is open.
const friendConns = new Set();            // ws with ws.fr = { key, name, ids:Set, hidden, invites:[], ims:[], away, idle, profile, icon, since }
const FRIEND_MSGS = new Set(["friends", "invite", "im", "typing", "info", "warn", "find", "pondlink"]);
const FRIEND_ID = /^[0-9A-F]{16}$/;
let friendsTimer = null;
function friendsChanged() {
  if (friendsTimer || !friendConns.size) return;
  friendsTimer = setTimeout(() => { friendsTimer = null; for (const ws of friendConns) sendPresence(ws); }, 400);
}
// The lobby an account is in right now (seated or watching, not a held seat of someone who dropped).
function roomOfKey(key) {
  for (const r of rooms.values()) for (const c of r.clients.values()) if (c.key === key && !c.away && !c.left) return r;
  return null;
}
function sendPresence(ws) {
  const me = ws.fr; if (!me || ws.readyState !== 1) return;
  const online = new Map(), requests = new Map(), seen = new Set(), mine = frOf(me.key) || me;
  for (const o of friendConns) {
    const k = o.fr?.key;
    if (!k || k === me.key || seen.has(k)) continue;
    seen.add(k);
    const fr = frOf(k);                   // all of that account's devices as one flockmate (no duplicates, no ghosts)
    if (!fr || fr.hidden || !fr.ids.has(me.key)) continue;
    (mine.ids.has(k) ? online : requests).set(k, fr.name);
  }
  const friends = [...online].map(([id, name]) => {
    const fr = frOf(id), extra = { ...(fr?.away ? { away: fr.away } : {}), ...(fr?.idle ? { idle: true } : {}), warn: warnLevel(id),
      since: fr?.since || 0, ...(fr?.icon ? { icon: fr.icon } : {}) };
    const r = roomOfKey(id);
    if (!r || !r.host) return { id, name, state: "hub", ...extra };
    const seated = [...r.clients.values()].filter(c => c !== r.host && c.slot >= 0).length;
    return { id, name, state: r.phase === "lobby" ? "lobby" : "playing", room: r.code, game: r.game, system: r.system, locked: !!r.pw,
      mode: r.rules.race ? "race" : r.rules.mode, open: Math.max(0, MAX_PLAYERS - r.reserved.size - seated), host: r.host.key === id, ...extra };
  });
  const msg = JSON.stringify({ t: "presence", friends, requests: [...requests].map(([id, name]) => ({ id, name })) });
  if (msg !== ws.lastPresence) { ws.lastPresence = msg; ws.send(msg); }
}
// RetroDuck Messenger (public/aim.js, AIM-style): instant messages, away messages, profiles, warnings and
// "Find a Flockmate", all on the same presence socket and with the same rule: only between people who added each other
// (Find a Flockmate: 2+ letters of a name, only people who are visible and findable). Messages are relayed, never stored.
// imRecv remembers only WHEN a flockmate last messaged you ("you>them" -> time, never the text), for the warn rule.
const imRecv = new Map();
function noteIm(to, from, now) {
  imRecv.set(to + ">" + from, now);
  if (imRecv.size > 5000) for (const [k, t] of imRecv) if (now - t > 15 * 60e3) imRecv.delete(k);
}
// 📱💻 One account on several devices (the same backup key on a phone, a PC and a laptop): each device opens its own
// presence socket, and the hub treats them as ONE flockmate. Online while any device is; Flock = every device's list
// together; "Appear offline" on any device hides the account everywhere (privacy wins); away / idle only when every
// device is. Messages and invites go to all of that account's devices. Rate limits stay per socket (ws.fr).
const frOf = key => {
  let v = null;
  for (const o of friendConns) {
    const fr = o.fr; if (!fr || fr.key !== key || o.readyState !== 1) continue;
    if (!v) { v = { key, name: fr.name, ids: new Set(fr.ids), hidden: fr.hidden, findable: fr.findable, away: fr.away, idle: fr.idle,
      profile: fr.profile, icon: fr.icon, since: fr.since, devices: 1 }; continue; }
    for (const id of fr.ids) v.ids.add(id);
    v.hidden = v.hidden || fr.hidden; v.findable = v.findable && fr.findable;
    if (!fr.away) v.away = ""; v.idle = v.idle && fr.idle;
    v.profile = v.profile || fr.profile; v.icon = v.icon || fr.icon; v.since = Math.min(v.since, fr.since); v.devices++;
  }
  return v;
};
// A link to a hub, a lobby or a Pond that a flockmate passes on ({t:"pondlink"}), for when the other side can't see that
// Pond on its own (another subnet, no LAN beacon). Only http(s), no login part, only the page itself, ?join=<room> or
// ?invite=<token>: anything else is refused, so the link can't carry a script or someone else's page path.
function pondLinkUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 300) return null;
  let u; try { u = new URL(s); } catch { return null; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.hostname || u.hash) return null;
  if (!["/", "/index.html", "/pond.html"].includes(u.pathname)) return null;
  const keys = [...u.searchParams.keys()];
  if (keys.length > 1 || keys.some(k => k !== "join" && k !== "invite")) return null;
  const join = u.searchParams.get("join"), invite = u.searchParams.get("invite");
  if (join !== null && !/^[A-Za-z0-9-]{1,24}$/.test(join)) return null;
  if (invite !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(invite)) return null;
  return u.origin + (u.pathname === "/index.html" ? "/" : u.pathname) + (join !== null ? "?join=" + join.toUpperCase() : invite !== null ? "?invite=" + invite : "");
}
function inviteTaken(key, room) {         // one of this account's devices joined the lobby: the others drop that invite
  const out = JSON.stringify({ t: "invite-done", room });
  for (const o of frSocks(key)) o.send(out);
}
const frSocks = key => [...friendConns].filter(o => o.fr?.key === key && o.readyState === 1);
const mutual = (a, b) => !!(a && b && a.ids.has(b.key) && b.ids.has(a.key));
const IM_MAX = 1000, AWAY_MAX = 300, PROFILE_MAX = 1000;
const cleanMsg = (s, n) => String(s ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);
// Warnings, like AIM: a flockmate can warn you (+10%, once per 5 minutes each); the level drops 1% a minute, lives in memory
// only, and is shown next to your name. At 50% and above you can send IMs only every 5 seconds.
const warns = new Map();                  // key -> { level, at, by: Map(fromKey -> time) }
function warnLevel(key) {
  const w = warns.get(key); if (!w) return 0;
  const lvl = Math.max(0, w.level - Math.floor((Date.now() - w.at) / 60e3));
  if (!lvl) warns.delete(key);
  return lvl;
}
function friendsMessage(ws, session, m) {
  if (m.t === "friends") {
    const ids = new Set((Array.isArray(m.ids) ? m.ids : []).map(x => String(x).toUpperCase()).filter(x => FRIEND_ID.test(x) && x !== session.id).slice(0, 200));
    const icon = /^[\p{Extended_Pictographic}‍️]{1,8}$/u.test(String(m.icon || "")) ? String(m.icon) : "";
    ws.fr = { key: session.id, name: session.name, ids, hidden: !!m.hidden, findable: m.findable !== false, finds: ws.fr?.finds || [],
      typed: ws.fr?.typed || 0, invites: ws.fr?.invites || [], ims: ws.fr?.ims || [], autos: ws.fr?.autos,
      away: cleanMsg(m.away, AWAY_MAX), idle: !!m.idle, profile: cleanMsg(m.profile, PROFILE_MAX), icon, since: ws.fr?.since || Date.now() };
    friendConns.add(ws); ws.lastPresence = "";
    scores.rememberFlock(session.id, ids);          // 🏆 Flock boards check "both added each other" with these
    sendPresence(ws); friendsChanged();
    return true;
  }
  const me = ws.fr;
  const meAll = (me && frOf(me.key)) || me;       // this account on all its devices (see frOf)
  const reply = obj => ws.readyState === 1 && ws.send(JSON.stringify(obj));
  if (m.t === "im") {                     // { t:"im", to, text } -> { t:"im", from:{id,name}, text, at, auto }
    const to = String(m.to || "").toUpperCase(), text = cleanMsg(m.text, IM_MAX), nonce = String(m.nonce || "").slice(0, 20);
    const fail = msg => reply({ t: "im-result", to, nonce, ok: false, msg });
    if (!me || !FRIEND_ID.test(to) || !text) return true;
    const them = frOf(to);
    if (!them || !mutual(meAll, them) || them.hidden) return fail("is not online right now.");
    const now = Date.now();
    me.ims = me.ims.filter(t => now - t < 10e3);
    if (me.ims.length >= 10 || (warnLevel(me.key) >= 50 && me.ims.some(t => now - t < 5e3))) return fail("didn't get that: you're sending too fast.");
    me.ims.push(now);
    const out = JSON.stringify({ t: "im", from: { id: me.key, name: me.name }, text, at: now });
    for (const o of frSocks(to)) o.send(out);
    noteIm(to, me.key, now);
    reply({ t: "im-result", to, nonce, ok: true, at: now });
    // The same account on its other devices sees what was said from this one (the conversation follows you).
    const echo = JSON.stringify({ t: "im-echo", to, text, at: now });
    for (const o of frSocks(me.key)) if (o !== ws) o.send(echo);
    // Their away message answers like AIM's auto-response: at most once every 2 minutes per conversation.
    me.autos = me.autos || new Map();
    if (them.away && now - (me.autos.get(to) || 0) > 120e3) {
      me.autos.set(to, now);
      reply({ t: "im", from: { id: them.key, name: them.name }, text: them.away, at: now, auto: true });
    }
    return true;
  }
  if (m.t === "typing") {                 // typing indicator, forwarded to the flockmate's open sockets
    const to = String(m.to || "").toUpperCase(), them = FRIEND_ID.test(to) && frOf(to), now = Date.now();
    if (!me || !them || !mutual(meAll, them) || them.hidden) return true;
    if (m.on && now - me.typed < 1500) return true;          // "typing…" at most every 1.5 s; "stopped" always goes through
    me.typed = m.on ? now : 0;
    const out = JSON.stringify({ t: "typing", from: me.key, on: !!m.on });
    for (const o of frSocks(to)) o.send(out);
    return true;
  }
  if (m.t === "info") {                   // a flockmate's profile + away message + warning level
    const id = String(m.id || "").toUpperCase(), them = FRIEND_ID.test(id) && frOf(id);
    if (!me || !them || !mutual(meAll, them) || them.hidden) return reply({ t: "info", id, online: false }), true;
    return reply({ t: "info", id, online: true, name: them.name, profile: them.profile, away: them.away, warn: warnLevel(id), since: them.since, icon: them.icon }), true;
  }
  if (m.t === "warn") {
    const id = String(m.id || "").toUpperCase(), them = FRIEND_ID.test(id) && frOf(id);
    if (!me || !them || !mutual(meAll, them)) return reply({ t: "warn-result", id, ok: false, msg: "They're not online." }), true;
    // Only for a message they actually sent you (in the last 15 minutes), so warnings can't be used to bully someone.
    if (Date.now() - (imRecv.get(me.key + ">" + id) || 0) > 15 * 60e3)
      return reply({ t: "warn-result", id, ok: false, msg: "You can only warn someone for a message they sent you in the last 15 minutes." }), true;
    const w = warns.get(id) || { level: 0, at: Date.now(), by: new Map() }, now = Date.now();
    if (now - (w.by.get(me.key) || 0) < 5 * 60e3) return reply({ t: "warn-result", id, ok: false, msg: "You can warn them again in a few minutes." }), true;
    w.level = Math.min(100, warnLevel(id) + 10); w.at = now; w.by.set(me.key, now); warns.set(id, w);
    const note = JSON.stringify({ t: "warned", by: me.name, level: w.level });
    for (const o of frSocks(id)) o.send(note);
    reply({ t: "warn-result", id, ok: true, level: w.level }); friendsChanged();
    return true;
  }
  if (m.t === "find") {                   // Find a Flockmate: online people on this hub whose name matches (not hidden)
    // Locked down (2026-11-26): no "show everyone" (2+ letters needed), people who turned off "Let others find me"
    // never show, 10 results at most, and 8 searches a minute, so nobody can page through the whole hub.
    const q = String(m.q || "").toLowerCase().replace(/[\x00-\x1f]/g, "").trim().slice(0, 30);
    if (!me) return true;
    if (q.length < 2) return reply({ t: "found", q, list: [], msg: "Type at least 2 letters of their name." }), true;
    const now = Date.now();
    me.finds = me.finds.filter(t => now - t < 60e3);
    if (me.finds.length >= 8) return reply({ t: "found", q, list: [], msg: "Too many searches. Try again in a minute." }), true;
    me.finds.push(now);
    const seen = new Set(), found = [];
    for (const o of friendConns) {
      const k = o.fr?.key;
      if (!k || k === me.key || seen.has(k) || o.readyState !== 1) continue;
      seen.add(k);
      const fr = frOf(k);                 // one result per account, however many devices it is on
      if (!fr || fr.hidden || !fr.findable || !fr.name.toLowerCase().includes(q)) continue;
      found.push({ id: fr.key, name: fr.name, ...(fr.icon ? { icon: fr.icon } : {}) });
      if (found.length >= 10) break;
    }
    return reply({ t: "found", q, list: found.sort((a, b) => a.name.localeCompare(b.name)) }), true;
  }
  if (m.t === "invite") {
    const me = ws.fr, to = String(m.to || "").toUpperCase();
    const say = text => ws.send(JSON.stringify({ t: "invite-result", to, ok: false, msg: text }));
    if (!me || !FRIEND_ID.test(to)) return true;
    const room = roomOfKey(me.key);
    if (!room) return say("Open or join a lobby first, then invite.");
    // Every device of theirs gets it (phone, PC, laptop); the first one that joins clears it on the others (invite-done).
    const them = frOf(to), targets = them && !them.hidden && them.ids.has(me.key) ? frSocks(to) : [];
    if (!meAll.ids.has(to) || !targets.length) return say("They're not online here (or haven't added you back).");
    if (roomOfKey(to) === room) return say("They're already in your lobby.");
    const now = Date.now();
    me.invites = me.invites.filter(x => now - x.at < 60e3);
    if (me.invites.length >= 6) return say("Slow down a little: too many invites.");
    if (me.invites.some(x => x.to === to && now - x.at < 20e3)) return say("You just invited them. Give them a moment.");
    me.invites.push({ to, at: now });
    const inv = JSON.stringify({ t: "invite", from: { id: me.key, name: me.name }, room: room.code, game: room.game, system: room.system, locked: !!room.pw });
    for (const o of targets) if (o.readyState === 1) o.send(inv);
    ws.send(JSON.stringify({ t: "invite-result", to, ok: true }));
    return true;
  }
  if (m.t === "pondlink") {               // { t:"pondlink", to, url } -> { t:"pondlink", from:{id,name}, url, at } to a mutual flockmate
    const to = String(m.to || "").toUpperCase(), them = FRIEND_ID.test(to) && frOf(to), url = pondLinkUrl(m.url);
    const say = (ok, msg) => reply({ t: "pondlink-result", to, ok, msg });
    if (!me) return true;
    if (!them || !mutual(meAll, them) || them.hidden) return say(false, "They're not online here (or haven't added you back)."), true;
    if (!url) return say(false, "That isn't a RetroDuck hub, lobby or Pond link."), true;
    const now = Date.now();
    me.links = (me.links || []).filter(t => now - t < 60e3);
    if (me.links.length >= 4) return say(false, "Slow down a little: too many links."), true;
    me.links.push(now);
    const out = JSON.stringify({ t: "pondlink", from: { id: me.key, name: me.name }, url, at: now });
    for (const o of frSocks(to)) o.send(out);
    return say(true, "Link sent."), true;
  }
  return false;
}

wss.on("connection", (ws, session, ip) => {
  // A socket error (e.g. a message over maxPayload) must not crash the hub: without a listener Node throws it.
  ws.on("error", () => {});
  ws.privateNet = PRIVATE_IP.test(String(ip || ""));
  ws.ip = String(ip || "");
  let me = { id: nextId++, ws, room: null, slot: -1, name: session.name, key: session.id, ready: "notready", progress: 0, voice: false,
    rom: null, ghost: false, token: crypto.randomBytes(18).toString("base64url"), away: false, awayT: null, guest: !!session.guest, relayOk: false };
  ws.isAlive = true; ws.missed = 0;
  ws.on("pong", () => { ws.isAlive = true; ws.missed = 0; if (ws.pingAt) ws.rtt = Date.now() - ws.pingAt; });
  // One bad message must never take the hub down for everyone (an exception here used to crash the server):
  // it is logged and the message is dropped.
  ws.on("message", (raw, isBinary) => {
    try { onMessage(raw, isBinary); } catch (e) { console.warn(`Dropped a bad message from ${me.name}: ${String(e?.message || e).slice(0, 160)}`); }
  });
  function onMessage(raw, isBinary) {
    // Flood guard: a normal client sends a few messages a second (bursts of ICE candidates are well under this).
    const now = Date.now();
    if (now - (ws.win || 0) >= 1000) { ws.win = now; ws.n = 0; }
    if (++ws.n > WS_RATE_MAX) { me.left = true; return ws.close(1008, "Too many messages"); }
    if (isBinary) return viewRelay(me.room, me, raw);      // the only binary message: a Duck View frame from a host
    if (raw.length > WS_TEXT_MAX) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== "object" || typeof m.t !== "string") return;
    if (m.t === "ping") return send(me, { t: "pong", ts: m.ts });
    if (FRIEND_MSGS.has(m.t) && !me.room) { friendsMessage(ws, session, m); return; }
    if (m.t === "lobby") {
      lobbyWatchers.add(ws);
      send(me, { t: "rooms", rooms: roomList() });
      discovery.nowWatching();
      return ws.send(lanMsgFor(ws));
    }
    if (m.t === "join" && !me.room) {
      ws.joins = (ws.joins || []).filter(t => now - t < JOIN_WINDOW);
      if (ws.joins.length >= JOIN_BURST) return send(me, { t: "error", code: "limited", msg: "Too many tries. Wait a few seconds." });
      ws.joins.push(now);
      const code = cleanCode(m.room);
      if (!code) return send(me, { t: "error", msg: "Missing room code." });
      let room = rooms.get(code);
      if (room) {
        // Resume: same account + the secret token from "joined" gets back the exact same player (id, seat, ready, ROM).
        const mineAway = [...room.clients.values()].filter(c => c.away && c.key === me.key);
        let held = mineAway.find(c => tokenMatch(m.resume, c.token))
          // Planned reload (host migration): the seat was marked just before the page reloaded; same account only.
          || (m.handoff ? mineAway.find(c => c.handoff && Date.now() - c.handoff < RESUME_MS) : null);
        if (held) {
          clearTimeout(held.awayT); held.awayT = null; held.away = false; held.handoff = 0;
          held.ws = ws; lobbyWatchers.delete(ws);
          me = held;
          send(me, joinedMsg(room, me, { resumed: true }));
          send(me, { t: "chat-history", list: room.chat || [] });
          if (!room.host && promoteHost(room, "The host didn't come back.")) return;
          return sendRoster(room);
        }
        // Same account came back without the token (page reload): the old seat is released so the new join can take it.
        held = mineAway.find(c => (c === room.host) === (m.role === "host"));
        if (held) { finalizeLeave(room, held, true); room = rooms.get(code); me.reloaded = true; }
      }
      if (m.role === "host") {
        if (room && room.owner !== me.key) {
          return send(me, room.host
            ? { t: "error", code: "host-moved", msg: `${room.host.name} is hosting this lobby now. You can join it from the hosts list.` }
            : { t: "error", code: "host-taken", msg: "This lobby belongs to someone else." });
        }
        if (room?.host) return send(me, { t: "error", code: "host-taken", msg: "You are already hosting this lobby in another tab." });
        if (!room) {
          const pw = String(m.password || "").slice(0, 64);
          rooms.set(code, room = { code, host: null, owner: me.key, pw: pw ? hashLobbyPw(pw) : null,
            reserved: new Set(), clients: new Map(), game: "", system: "", phase: "lobby", cd: null, staged: false,
            rules: { spectators: true, mode: m.mode === "ghost" && !isNativeSys(m.system) ? "ghost" : "coop", race: false, splits: [] } });
          room.rules.race = room.rules.mode === "ghost" && !!m.race;
          const sh = room.rules.mode === "coop" ? cleanShuffle(m.shuffle) : null;
          if (sh) room.rules.shuffle = sh;
          room.rules.splits = cleanSplits(m.splits) || [];
          room.game = cleanText(m.game, 80);
          room.system = SYSTEMS[m.system] ? m.system : "";
        }
        const local = Array.isArray(m.local) ? m.local.filter(n => Number.isInteger(n) && n >= 0 && n < MAX_PLAYERS) : [];
        room.reserved = new Set(local.length && !isGhost(room) ? local : [0]);
        me.rom = cleanRom(m.rom);
        for (const c of room.clients.values()) if (room.reserved.has(c.slot)) c.slot = -1;
        for (const c of room.clients.values()) if (c.slot < 0 && c.wasSeated) c.slot = freeSlot(room);
        me.slot = Math.min(...room.reserved);
        if (room.phase === "loading" || room.phase === "playing") { me.ready = "ready"; me.progress = Number(m.progress) || 0; }
        room.host = me;
      } else {
        if (!room) return send(me, { t: "error", code: "no-room", msg: "No lobby with this code is open right now." });
        const rlKey = "lobby:" + ip;
        if (rateLimited(rlKey)) return send(me, { t: "error", code: "limited", msg: "Too many wrong passwords. Try again in 15 minutes." });
        if (!checkLobbyPw(room, m.password)) {
          if (m.password) noteFailure(rlKey);
          return send(me, { t: "error", code: "password", msg: m.password ? "Wrong lobby password." : "This lobby needs a password." });
        }
        if (room.clients.size >= MAX_CLIENTS) return send(me, { t: "error", code: "full", msg: "Lobby is full." });
        // 🛋 Spectate-first (Virtual Couch): in a co-op lobby everyone lands watching (video + audio, no controller)
        // and claims a seat themself. Not for a reconnect that names its old seat (m.slot), ghost lobbies, or a
        // lobby whose host switched spectators off. Streamer Mode: everyone starts in the waiting room.
        const couch = room.rules.mode === "coop" && room.rules.spectators && !Number.isInteger(m.slot);
        const watch = !!m.spectate || isStreamer(room) || couch;
        if (isStreamer(room) && !m.spectate) me.sittingOut = false; else if (isStreamer(room)) me.sittingOut = true;
        me.slot = watch ? -1 : (Number.isInteger(m.slot) && m.slot >= 0 && m.slot < MAX_PLAYERS && !slotTaken(room, m.slot) ? m.slot : freeSlot(room));
        if (!watch && me.slot < 0) {
          return send(me, { t: "error", code: "full", msg: room.rules.spectators ? "All player slots are taken. You can still watch." : "Lobby is full.",
            watchable: room.rules.spectators });
        }
        if (watch && !room.rules.spectators) return send(me, { t: "error", code: "no-spectators", msg: "This lobby doesn't allow spectators." });
        // 🦆 Controller-only player (DuckOs handheld): no video link, its frames are relayed by the hub ("pad").
        // Ghost lobbies need each player's own emulator, so a controller can't race there.
        if (m.pad && isGhost(room)) return send(me, { t: "error", code: "no-pads", msg: "This lobby races with everyone's own copy of the game, so a controller can't join it." });
        me.pad = !!m.pad;
        me.view = me.pad && m.view === true;          // 🦆📺 Duck View: this handheld wants the game's picture too
        me.wasSeated = me.slot >= 0;
        me.rom = cleanRom(m.rom);
        if (room.phase === "loading" || room.phase === "playing") me.ready = "loading";
      }
      me.room = room; room.clients.set(me.id, me);
      if (room.host !== me) inviteTaken(me.key, room.code);
      if (isStreamer(room) && me.slot < 0) enqueue(room, me);
      send(me, joinedMsg(room, me));
      send(me, { t: "chat-history", list: room.chat || [] });
      if (!me.reloaded && (room.host !== me || room.clients.size > 1)) chatSys(room, `${me.name} joined${me.slot < 0 ? (isStreamer(room) ? " the waiting room" : " to watch") : ""}.`);
      if (!room.host && promoteHost(room, "The host didn't come back.")) return;
      return sendRoster(room);
    }
    const room = me.room; if (!room) return;
    const isHost = room.host === me;
    if (m.t === "obs-signal") { if (isHost) feedFromHost(me, m); return; }
    if (m.t === "pad") return padRelay(room, me, m);
    // 🪑 Seat rotation (contract names): claim = take seat n (slot null: the next free one, or join the line in
    // Streamer Mode); release = back to watching. Same rules as the older slot / spectate / queue messages.
    if (m.t === "claim") m = Number.isInteger(m.slot) ? { t: "slot", slot: m.slot } : isStreamer(room) ? { t: "queue", on: true } : { t: "spectate", on: false };
    else if (m.t === "release") m = { t: "spectate", on: true };
    if (streamerMessage(room, me, isHost, m)) return;
    if (isStreamer(room) && !isHost && me.slot < 0 && (m.t === "slot" || (m.t === "spectate" && !m.on)))
      return send(me, { t: "notice", msg: "Streamer Mode: seats go in waiting-room order. Join the line and you'll be offered one." });
    switch (m.t) {
      case "signal": {
        const target = room.clients.get(m.to);
        if (!target) return;
        // Guests signal only the host, except a 🪿 relay pair the host named (and only relay-link data, {rl}).
        if (!isHost && target !== room.host) {
          const d = m.data;
          if (!relayPairOk(room, me, target) || !d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).join() !== "rl") return;
        }
        return send(target, { t: "signal", from: me.id, data: m.data });
      }
      // ---- 🪿 relay assist
      case "relay-opt": {          // host: lobby option on/off (doesn't touch anyone's ready state)
        if (!isHost || room.rules.mode !== "coop") return;
        const on = m.on === true;
        if (!!room.rules.relay === on) return;
        if (on) room.rules.relay = true; else { delete room.rules.relay; room.relayPairs = null; }
        chatSys(room, on ? "🪿 Relay assist is on: a teammate with a good connection can pass the stream on to someone with a weak one (both must opt in)." : "🪿 Relay assist is off.");
        return sendRoster(room);
      }
      case "relay-consent": {      // anyone: "a teammate may relay to me / I may relay for a teammate"
        if (me.guest) return send(me, { t: "notice", msg: "Relay assist needs your own duck key (it isn't available on a Guest Pass)." });
        if (me.pad) return;
        if (me.relayOk === (m.on === true)) return;
        me.relayOk = m.on === true;
        return sendRoster(room);
      }
      case "relay-set": {          // host: the pairs (relayer, weak player) it decided on; [] = none
        if (!isHost) return;
        const pairs = Array.isArray(m.pairs) ? m.pairs.slice(0, 2) : [];
        const keep = new Set();
        for (const pr of pairs) {
          if (!Array.isArray(pr) || pr.length !== 2) continue;
          const [r, g] = pr.map(x => room.clients.get(x));
          if (!(r && g && r !== g && relayAllowed(room, r) && relayAllowed(room, g))) continue;
          if ([...keep].some(k => k.startsWith(r.id + ">"))) continue;                        // one weak player per relayer here
          if (relayServingElsewhere(room, r.key) + 1 > RELAY_BUDGET(r)) continue;            // 🪿 budget across lobbies
          keep.add(r.id + ">" + g.id);
        }
        room.relayPairs = room.rules.relay && keep.size ? keep : null;
        return;
      }
      case "relay-weak": {         // host: this guest's link is clearly worse than the others -> a small notice to everyone
        if (!isHost || room.rules.mode !== "coop") return;
        const w = room.clients.get(m.id);
        if (!w || w === room.host || w.pad) return;
        room.relayNoticed = room.relayNoticed || new Map();
        if (Date.now() - (room.relayNoticed.get(w.id) || 0) < RELAY_NOTICE_MS) return;
        room.relayNoticed.set(w.id, Date.now());
        return broadcast(room, { t: "relay-notice", id: w.id, name: w.name, on: !!room.rules.relay });
      }
      case "ready": {
        const staged = room.staged && (room.phase === "loading" || room.phase === "countdown");
        if (room.phase !== "lobby" && room.phase !== "countdown" && !staged) return;
        const want = m.state === "ready" ? "ready" : "notready";
        if (want === "ready" && isGhost(room) && me.slot >= 0 && !me.rom) {
          return send(me, { t: "notice", msg: "Load your own copy of the game (ROM) before you ready up." });
        }
        if (want === "ready" && staged && me.progress < 100) return;
        me.ready = want;
        if (me.ready === "notready") cancelCountdown(room, `${me.name} is no longer ready.`);
        return sendRoster(room);
      }
      case "rom": {     // ghost mode: checksum of the player's own ROM file (the file itself never leaves their browser)
        if (room.phase !== "lobby" && room.phase !== "countdown" && room.phase !== "loading") return;
        const rom = cleanRom(m.rom);
        if (JSON.stringify(rom) === JSON.stringify(me.rom)) return;
        me.rom = rom;
        if (room.phase !== "loading") {
          if (isHost) {     // the reference ROM changed: everyone re-checks and readies again
            cancelCountdown(room, "The host loaded a different ROM.");
            for (const c of room.clients.values()) c.ready = "notready";
          } else if (me.ready === "ready") { me.ready = "notready"; cancelCountdown(room, `${me.name} changed their ROM.`); }
        }
        return sendRoster(room);
      }
      case "ghost": { me.ghost = !!m.on; return sendRoster(room); }
      case "rules": {
        if (!isHost || room.staged || (room.phase !== "lobby" && room.phase !== "countdown")) return;
        const before = JSON.stringify([room.game, room.system, room.rules]);
        if (typeof m.game === "string") { room.game = cleanText(m.game, 80); if (!m.shuffle) { delete room.rules.shuffle; room.shuffle = null; } }
        if (typeof m.system === "string" && SYSTEMS[m.system]) room.system = m.system;
        if (typeof m.spectators === "boolean") room.rules.spectators = m.spectators || isStreamer(room);   // the waiting room is spectators
        if (m.mode === "ghost" || m.mode === "coop") {
          room.rules.mode = m.mode;
          if (m.mode === "ghost") room.reserved = new Set([room.host.slot]);   // one player per computer in ghost mode
        }
        if (typeof m.race === "boolean") room.rules.race = m.race;
        // 🎮 Pass the controller: one player at a time drives P1, moving to the next seat every N seconds.
        if (m.pass !== undefined) { const secs = Number(m.pass); if (PASS_SECS.includes(secs)) room.rules.pass = secs; else delete room.rules.pass; }
        const splits = cleanSplits(m.splits); if (splits) room.rules.splits = splits;
        if (isNativeSys(room.system)) room.rules.mode = "coop";    // native games run once, on the host's computer
        if (room.rules.mode !== "ghost") room.rules.race = false;  // a race is everyone on their own copy
        if (room.rules.mode !== "coop") { delete room.rules.shuffle; room.shuffle = null; }
        if (room.rules.mode !== "coop" && room.streamer?.on) { room.streamer.on = false; room.offers?.clear(); room.queue = []; }
        if (!passAllowed(room)) delete room.rules.pass;
        if (JSON.stringify([room.game, room.system, room.rules]) === before) return;
        // 📋 The game that's on now leaves the Up next list.
        if (room.upNext?.length) { const k = room.upNext.findIndex(x => x.game === room.game && x.system === room.system); if (k >= 0) room.upNext.splice(k, 1); }
        cancelCountdown(room, "The host changed the rules.");
        for (const c of room.clients.values()) c.ready = "notready";
        broadcast(room, { t: "notice", msg: "The host changed the game or rules. Everyone needs to ready up again." });
        return sendRoster(room);
      }
      case "start": {
        if (!isHost) return;
        const waiting = needsReady(room).filter(c => c.ready !== "ready");
        if (room.phase === "loading" && room.staged) {     // ghost: restart the countdown after an abort
          if (![...room.clients.values()].every(c => c.progress >= 100)) return send(me, { t: "notice", msg: "Someone is still loading." });
          if (waiting.length) return send(me, { t: "notice", msg: `Waiting for ${waiting.map(c => c.name).join(", ")} to ready up.` });
          runCountdown(room, () => setPhase(room, "playing"));
          return sendRoster(room);
        }
        if (room.phase !== "lobby") return;
        if (waiting.length) return send(me, { t: "notice", msg: `Waiting for ${waiting.map(c => c.name).join(", ")} to ready up.` });
        if (isGhost(room)) {
          if (!me.rom) return send(me, { t: "notice", msg: "Load your ROM first." });
          room.staged = false;
          setPhase(room, "loading");
          return sendRoster(room);
        }
        runCountdown(room, () => setPhase(room, "loading"));
        return sendRoster(room);
      }
      case "abort": {
        if (isHost && cancelCountdown(room, "The host stopped the countdown.")) sendRoster(room);
        return;
      }
      case "progress": {
        if (room.phase !== "loading" && room.phase !== "playing") return;
        const pct = Math.max(0, Math.min(100, Math.round(Number(m.pct) || 0)));
        if (pct === me.progress) return;
        me.progress = pct;
        if (pct >= 100 && (room.phase === "playing" || (isGhost(room) && me.ready === "loading"))) me.ready = "ready";
        checkLoaded(room);
        return sendRoster(room);
      }
      case "slot": {     // move yourself to an empty seat (also leaves spectating)
        const s = Number(m.slot);
        if (!Number.isInteger(s) || s < 0 || s >= MAX_PLAYERS || isHost || room.phase === "countdown" || slotTaken(room, s)) return;
        if (isGhost(room) && room.phase !== "lobby" && me.slot < 0) return;   // a ghost run can't be joined from the stands
        me.slot = s; me.wasSeated = true; me.ready = room.phase === "lobby" ? "notready" : me.ready;
        return sendRoster(room);
      }
      case "swap": {     // host swaps two guest seats (either may be empty)
        if (!isHost || room.phase === "countdown" || (isGhost(room) && room.phase !== "lobby")) return;
        const a = Number(m.a), b = Number(m.b);
        if (![a, b].every(s => Number.isInteger(s) && s >= 0 && s < MAX_PLAYERS && !room.reserved.has(s)) || a === b) return;
        const ca = [...room.clients.values()].find(c => c.slot === a), cb = [...room.clients.values()].find(c => c.slot === b);
        if (ca) ca.slot = b; if (cb) cb.slot = a;
        return sendRoster(room);
      }
      case "spectate": {
        if (isHost || room.phase === "countdown") return;
        if (isGhost(room) && room.phase !== "lobby") return send(me, { t: "notice", msg: "Seats are locked while a ghost run is in progress." });
        if (m.on) {
          if (!room.rules.spectators) return send(me, { t: "notice", msg: "This lobby doesn't allow spectators." });
          me.slot = -1; me.wasSeated = false;
          if (isStreamer(room)) { me.turnEnd = 0; me.keep = false; me.muted = false; enqueue(room, me); }
          else room.queue = (room.queue || []).filter(id => id !== me.id);     // watching = out of the line too
        } else if (me.slot < 0) {
          const s = freeSlot(room, me);
          // 🛋 Co-op: every seat is taken -> wait in line; the next seat that frees up is yours (promoteLine).
          if (s < 0 && room.rules.mode === "coop") {
            enqueue(room, me);
            send(me, { t: "notice", msg: `Every seat is taken: you're #${room.queue.indexOf(me.id) + 1} in line for the next one.` });
            return sendRoster(room);
          }
          if (s < 0) return send(me, { t: "notice", msg: "No free player slot." });
          me.slot = s; me.wasSeated = true; if (room.phase === "lobby") me.ready = "notready";
        }
        return sendRoster(room);
      }
      case "voice": { me.voice = !!m.on; return sendRoster(room); }
      case "shuffle-state": {             // host: which game is on, which are beaten
        if (!isHost || !room.rules.shuffle) return;
        const n = room.rules.shuffle.games.length, cur = Number(m.cur);
        const was = room.shuffle;
        room.shuffle = { cur: Number.isInteger(cur) && cur >= 0 && cur < n ? cur : -1,
          beaten: Array.from({ length: n }, (_, i) => !!m.beaten?.[i]), done: !!m.done };
        if (room.shuffle.done && !was?.done) chatSys(room, `🔀 All ${n} games beaten${m.time ? " in " + cleanText(m.time, 12) : ""}${Number.isInteger(m.swaps) ? ` with ${m.swaps} swaps` : ""}!`);
        return sendRoster(room);
      }
      case "race": { if (raceAct(room, me, String(m.act || ""))) sendRoster(room); return; }
      case "pass-next": { if (isHost && room.pass) passNext(room); return; }
      case "upnext": {   // 📋 host: the game queue ("Up next" in the lobby and the OBS overlay); names + consoles only
        if (!isHost) return;
        const q = room.upNext || (room.upNext = []), i = Number(m.i);
        const at = Number.isInteger(i) && i >= 0 && i < q.length;
        if (m.act === "add") {
          const game = cleanText(String(m.game || ""), 80), system = SYSTEMS[m.system] ? m.system : room.system;
          if (!game || q.length >= UPNEXT_MAX) return;
          q.push({ game, system, by: cleanText(String(m.by || ""), 20) || "" });
        } else if (m.act === "remove" && at) q.splice(i, 1);
        else if (m.act === "up" && at && i > 0) q.splice(i - 1, 0, q.splice(i, 1)[0]);
        else if (m.act === "clear") q.length = 0;
        else return;
        return sendRoster(room);
      }
      case "chat": {
        // Clients render chat as plain text, so only control characters are removed ("<3" survives).
        const text = String(m.text ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, CHAT_MAX);
        if (!text) return;
        if (!chatAllowed(me)) return send(me, { t: "notice", msg: "Slow down a little: too many chat messages." });
        // RetroAchievements posts "🏆 unlocked ..." (public/ra.js): shown on the OBS overlay too.
        if (text.startsWith("🏆 unlocked")) overlayEvent(room, { kind: "ach", name: me.name, text: text.replace(/^🏆\s*/u, "") });
        return chat(room, { from: me.id, name: me.name, key: me.key, slot: me.slot, text });
      }
      case "savestate": {     // co-op host saved or loaded a save state (the state itself travels peer to peer)
        if (!isHost || isGhost(room) || room.phase !== "playing" || !chatAllowed(me)) return;
        const label = cleanText(m.label, 60);
        if (m.act === "save") { overlayEvent(room, { kind: "save", name: me.name, text: "Game saved" }); return chatSys(room, `${me.name} saved the game${label ? ` (${label})` : ""}.`); }
        if (m.act === "load") { overlayEvent(room, { kind: "save", name: me.name, text: "Save loaded" }); return chatSys(room, `${me.name} loaded a save${label ? `: ${label}` : ""}.`); }
        return;
      }
      case "rematch": {          // host: back to the lobby with the same game, mode and splits; everyone readies up again
        if (!isHost || (room.phase !== "playing" && room.phase !== "loading")) return;
        clearTimeout(room.cd); room.cd = null; room.staged = false;
        broadcast(room, { t: "rematch" });          // first: pages reload with the rematch flag before the phase change
        setPhase(room, "lobby");
        chatSys(room, `${me.name} started a rematch. Ready up!`);
        return sendRoster(room);
      }
      case "leave": { me.left = true; return; }               // sent right before an intentional close: no resume window
      case "handoff": { me.handoff = Date.now(); return; }   // about to reload into a new role: keep the seat
    }
  }
  ws.on("close", () => {
    lobbyWatchers.delete(ws);
    if (friendConns.delete(ws)) friendsChanged();
    const room = me.room; if (!room || me.ws !== ws) return;     // a resumed client's old socket closing changes nothing
    if (me.left) return finalizeLeave(room, me);
    // Wi-Fi blip etc.: keep the seat for RESUME_MS. WebRTC links usually survive a hub drop, and the same id keeps them.
    me.away = true;
    const c = me;
    c.awayT = setTimeout(() => finalizeLeave(room, c), RESUME_MS);
    cancelCountdown(room, `${me.name} lost connection.`);
    sendRoster(room);
  });
});
// Heartbeat every 5 s: measures each socket's round-trip time; drops sockets that miss 3 in a row.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive && ++ws.missed >= 3) { ws.terminate(); continue; }
    ws.isAlive = false; ws.pingAt = Date.now(); ws.ping();
  }
}, 5000).unref();
// Latency changes: refresh the hosts list and rosters every 5 s.
setInterval(() => { if (rooms.size) { pushRoomList(); for (const r of rooms.values()) if (r.clients.size > 1) sendRoster(r); } }, 5000).unref();

// ---------------------------------------------------------------- shutdown
// Every way of stopping ends here: Ctrl+C, closing the window, `docker stop` (SIGTERM; without a handler Node
// running as PID 1 in a container ignores it and Docker has to kill it after 10 s), stop.py / stop.sh / the RetroDuck window,
// or the owner's "Shut down server" button. Players are told, sockets close, the run file is removed, and the
// process exits; if anything hangs, it is forced out after 3 s.
let stopping = false;
// ---------------------------------------------------------------- 🔄 updates (setup/update.py)
const UPDATE_EXIT = 75;            // launch.py: "install the update, then start me again"
const UPDATE_NEAR = "Only the hub's owner can update it, from this PC or a device on the same home network.";
const UPDATE_NO_RESTART = "This hub can't restart itself (it wasn't started by RetroDuck's launcher, or it's a duckling). Update from the RetroDuck window or launch.py.";
// Owner on this PC or on the home network: a direct connection (no tunnel / proxy headers) from a private address,
// addressed by a LAN name or IP (a public domain name means a tunnel or DNS rebinding).
function ownerNearby(req, s) {
  return s?.role === "admin" && !Guard.viaProxy(req) && PRIVATE_IP.test(String(req.socket.remoteAddress || "")) && Guard.lanHostName(req);
}
const MOVE_EXIT = 76;              // launch.py: "hand the move to setup/relocate.py, then exit"
function relocatePlan(to) {
  const py = updatePython();
  return new Promise(resolve => execFile(py, [...(py === "py" ? ["-3"] : []), "-I", path.join(ROOT, "setup", "relocate.py"), "plan", "--to", to],
    { cwd: ROOT, timeout: 120000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout).trim().split(/\r?\n/).pop())); }
      catch { resolve({ ok: false, error: err ? "The move check couldn't run." : "The move check gave no answer." }); }
    }));
}
const updateCanRestart = () => process.env.RH_SUPERVISOR === "launch" && !DUCKLING;
const updatePython = () => process.env.RH_PYTHON || (process.platform === "win32" ? "python" : "python3");
let updateChecked = { at: 0, out: null, running: null };
// update.py check, at most once an hour unless asked (fresh = the owner pressed Check, or right before installing).
function updateCheck(fresh = false) {
  if (!fresh && updateChecked.out && Date.now() - updateChecked.at < 3600e3) return Promise.resolve(updateChecked.out);
  if (updateChecked.running) return updateChecked.running;
  const py = updatePython();
  updateChecked.running = new Promise(resolve => execFile(py, [...(py === "py" ? ["-3"] : []), "-I", path.join(ROOT, "setup", "update.py"), "check"],
    { cwd: ROOT, timeout: 30000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
      let out;
      try { out = JSON.parse(String(stdout).trim().split(/\r?\n/).pop()); } catch { out = { ok: false, error: err ? "The updater couldn't run." : "The updater gave no answer." }; }
      if (out.ok) updateChecked = { at: Date.now(), out, running: null };
      else updateChecked.running = null;
      resolve(out);
    }));
  return updateChecked.running;
}
// cache/update/last-result.json (update.py writes it): only the parts that are safe to show (no folder paths).
function lastUpdateResult() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, "cache", "update", "last-result.json"), "utf8"));
    const pick = { ok: !!j.ok, action: String(j.action || ""), at: String(j.at || ""), release: String(j.release || ""),
      version: String(j.version || ""), changed: Number(j.changed) || 0, added: Number(j.added) || 0, rolledBack: !!j.rolledBack,
      error: String(j.error || "").replace(/[A-Za-z]:[\\/][^\s,;)]*|\/(home|Users)\/[^\s,;)]*/g, "…").slice(0, 300) };
    return pick;
  } catch { return null; }
}

function shutdown(reason, code = 0, msg = "The RetroDuck server was shut down.") {
  if (stopping) return;
  stopping = true;
  console.log(`Shutting down (${reason})…`);
  const bye = JSON.stringify({ t: "shutdown", msg, restart: code === UPDATE_EXIT || undefined });
  for (const ws of wss.clients) { try { ws.send(bye); ws.close(1001, "Server shutting down"); } catch {} }
  for (const room of rooms.values()) clearTimeout(room.cd);
  try { native.shutdown(); } catch {}
  try { discovery.stop(); masterPool?.stop(); } catch {}
  removeRunFile();
  companion?.close();
  server.close(() => process.exit(code));
  setTimeout(() => { for (const ws of wss.clients) ws.terminate(); process.exit(code); }, 3000).unref();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) { try { process.on(sig, () => shutdown(sig)); } catch {} }
process.on("exit", removeRunFile);

// run/retro-hub.json tells stop.py which process and port this is, plus a random token that only someone who
// can read this folder knows. Readable by this user only; deleted on exit. Never sent to browsers.
// A duckling writes run/retro-hub.<name>.json instead, so the main hub's file (read by the RetroDuck window and
// stop.py) always means the main hub.
const RUN_FILE = path.join(ROOT, "run", DUCKLING ? `retro-hub.${DUCKLING}.json` : "retro-hub.json");
const SHUTDOWN_TOKEN = crypto.randomBytes(24).toString("base64url");
function writeRunFile() {
  try {
    fs.mkdirSync(path.dirname(RUN_FILE), { recursive: true });
    fs.writeFileSync(RUN_FILE, JSON.stringify({ pid: process.pid, port: PORT, token: SHUTDOWN_TOKEN, instance: INSTANCE_ID, duckling: DUCKLING || null,
      launch: process.env.RH_LAUNCH_ID || null,
      started: new Date().toISOString() }), { mode: 0o600 });
  } catch (e) { console.warn(`Could not write ${RUN_FILE} (${e.code}); stop.py will fall back to finding the process by port.`); }
}
function removeRunFile() {
  try { if (JSON.parse(fs.readFileSync(RUN_FILE, "utf8")).pid === process.pid) fs.unlinkSync(RUN_FILE); } catch {}
}
function isLoopback(req) {
  const a = req.socket.remoteAddress || "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}
// A browser on this very computer: loopback AND not relayed by a local proxy (a Cloudflare tunnel or reverse
// proxy also connects from loopback, but adds forwarding headers for the real visitor).
// 🧭 /api/space: bytes only. The answer comes within ~2.5 s with what is counted so far (partial: true); the full
// count keeps going in the background (hard cap 90 s / 1M files, never follows links) and the next call gets it.
let spaceCache = { at: 0, out: null, running: null, live: null };
async function dirBytes(top, prog, key) {
  const stack = [top];
  while (stack.length) {
    if (Date.now() > prog.until || prog.files > 1000000) { prog.capped = true; return; }
    const dir = stack.pop();
    let ents;
    try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    const sizes = await Promise.all(ents.map(async e => {
      if (e.isSymbolicLink()) return 0;                       // never follow links / junctions out of the folder
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(p); return 0; }
      if (!e.isFile()) return 0;
      prog.files++;
      try { return (await fs.promises.stat(p)).size; } catch { return 0; }
    }));
    for (const n of sizes) prog[key] += n;
  }
}
function spaceInfo() {
  if (spaceCache.out && Date.now() - spaceCache.at < 600e3) return Promise.resolve(spaceCache.out);
  const snap = p => ({ free: p.free, total: p.total, emulators: p.emulators, roms: p.roms, partial: !p.done || p.capped });
  if (spaceCache.live) return Promise.resolve(snap(spaceCache.live));
  const prog = { free: null, total: null, emulators: 0, roms: 0, files: 0, until: Date.now() + 90000, done: false, capped: false };
  spaceCache.live = prog;
  (async () => {
    try { const s = await fs.promises.statfs(ROOT); prog.free = s.bavail * s.bsize; prog.total = s.blocks * s.bsize; } catch {}
    await dirBytes(emuDirOf(ROOT, process.env.EMULATORS_DIR), prog, "emulators");
    await dirBytes(ROMS_DIR, prog, "roms");
  })().catch(() => { prog.capped = true; }).finally(() => {
    prog.done = true;
    spaceCache = { at: Date.now(), out: snap(prog), running: null, live: null };
  });
  const t0 = Date.now();
  return new Promise(r => { const tick = () => prog.done || Date.now() - t0 > 2500 ? r(snap(prog)) : setTimeout(tick, 100); tick(); });
}
function localOwner(req, s) {
  if (s?.role !== "admin" || !isLoopback(req) || !Guard.lanHostName(req)) return false;
  const h = req.headers;
  return !h["cf-connecting-ip"] && !h["x-forwarded-for"] && !h["x-real-ip"] && !h["forwarded"];
}
function wsOriginOk(req) {
  const o = String(req.headers.origin || "");
  if (!o) return false;
  try {
    const u = new URL(o);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const fwd = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim();
    return u.host === req.headers.host || (!!fwd && u.host === fwd);
  } catch { return false; }
}
function sameOrigin(req) {
  const o = String(req.headers.origin || "");
  try { const u = new URL(o); return u.host === req.headers.host && (u.protocol === "http:" || u.protocol === "https:"); } catch { return false; }
}

// ---------------------------------------------------------------- listen + "is localhost really us?" check
// The browser is opened on http://localhost:PORT, and "localhost" is two addresses: 127.0.0.1 and ::1 (tried
// first by Firefox, and by Chrome/Edge on Windows). Before 1.26.1 the hub listened on IPv4 only and only checked
// 127.0.0.1, so another program holding [::1]:PORT got the browser instead of the hub (0.3.3: a freej2me-web
// page stuck on "Loading..."). Now the hub listens on both, and before it says it's running it asks both
// addresses for /api/instance: anything that answers and isn't this process stops the start with a clear message.
const NO_IPV6 = new Set(["EAFNOSUPPORT", "EADDRNOTAVAIL", "EINVAL"]);
// IPv6 switched off on this computer (Armbian TV boxes, some routers' Linux): ::1 doesn't exist, so asking it in
// verifyLocalhost only times out, and browsers can't reach it either. Set when listening showed that.
let ipv6Off = false;
function portTaken(addr) {
  console.error(`\n[retro-hub] Port ${PORT} is already used by another program on ${addr}.\n` +
    `  Browsers would open that program instead of RetroDuck at http://localhost:${PORT}.\n` +
    `  Close it, or pick another port (RetroDuck window: Settings > Port, or PORT=... in .env, or launch.py --port ${PORT + 1}).\n` +
    (process.platform === "win32" ? `  To see which program it is:  netstat -ano | findstr :${PORT}   then look up the last number (PID) in Task Manager.\n`
      : `  To see which program it is:  lsof -i :${PORT}\n`));
  process.exit(1);
}
function listenOn(srv, host) {
  return new Promise((resolve, reject) => {
    const fail = e => { srv.off("listening", ok); reject(e); };
    const ok = () => { srv.off("error", fail); resolve(); };
    srv.once("error", fail); srv.once("listening", ok);
    srv.listen(PORT, host);
  });
}
// Loopback-only hosting (--localhost-only, tunnel): a second listener on the other loopback address, same handlers.
let companion = null;
async function listenAll() {
  let host = HOST;
  try { await listenOn(server, host); }
  catch (e) {
    if (e.code === "EADDRINUSE") portTaken(host === "::" || host === "0.0.0.0" ? "this computer" : host);
    if (!process.env.HOST && NO_IPV6.has(e.code)) {          // IPv6 turned off on this computer: IPv4 is all there is
      host = "0.0.0.0"; ipv6Off = true;
      try { await listenOn(server, host); } catch (e2) { if (e2.code === "EADDRINUSE") portTaken("127.0.0.1"); throw e2; }
    } else throw e;
  }
  const other = /^127\./.test(host) ? "::1" : host === "::1" ? "127.0.0.1" : null;
  if (other) {
    companion = http.createServer();
    for (const ev of ["request", "upgrade"]) for (const fn of server.listeners(ev)) companion.on(ev, fn);
    try { await listenOn(companion, other); }
    catch (e) {
      companion = null;
      if (e.code === "EADDRINUSE") portTaken(other);
      if (!NO_IPV6.has(e.code)) throw e;                     // that address doesn't exist here: nothing can take it
      if (other === "::1") ipv6Off = true;
    }
  }
}
function askInstance(addr, urlPath = "/api/instance") {
  return new Promise(resolve => {
    const req = http.get({ host: addr, family: addr.includes(":") ? 6 : 4, port: PORT, path: urlPath, timeout: 3000,
      headers: { Host: `localhost:${PORT}` } }, res => {
      let body = ""; res.setEncoding("utf8");
      res.on("data", c => { if (body.length < 4096) body += c; });
      res.on("end", () => { let j = null; try { j = JSON.parse(body); } catch {}
        resolve({ ok: j?.instance === INSTANCE_ID, other: true, status: res.statusCode, title: (/<title>([^<]{0,80})/i.exec(body) || [])[1] }); });
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", e => resolve({ ok: false, other: e.code === "ETIMEDOUT", error: e.code }));   // refused / no such address: browsers skip it
  });
}
async function verifyLocalhost() {
  // A dual-stack "::" listener still works with IPv6 off, so also look for ::1 itself on this computer.
  let hasV6Loopback = true;
  if (process.platform !== "win32") try { hasV6Loopback = Object.values(os.networkInterfaces()).flat().some(i => i && i.address === "::1"); } catch {}
  for (const addr of ipv6Off || !hasV6Loopback ? ["127.0.0.1"] : ["127.0.0.1", "::1"]) {
    const r = await askInstance(addr);
    if (r.ok || !r.other) continue;
    if (r.status) { const home = await askInstance(addr, "/"); if (home.title) r.title = home.title; }   // its home page names it best
    portTaken(addr + (r.title ? ` (it answers with a page titled "${r.title.trim()}")` : r.status ? ` (it answers with HTTP ${r.status})` : " (it doesn't answer)"));
  }
}
// 🐣 A duckling picks up the owner's library changes made on the main hub (checked every 3 s; the files are small).
function followMainHub() {
  const follow = (file, load, what) => fs.watchFile(file, { interval: 3000, persistent: false }, (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return;
    try { load(); invalidateLibrary(); libFoldersGen = libGen; refreshLibrary(); console.log(`duckling: the main hub changed ${what}; reloaded.`); }
    catch (e) { console.warn(`duckling: could not reload ${what}: ${e.message}`); }
  });
  follow(LIB_FOLDERS_FILE, loadLibFolders, "the library folders");
  follow(LIB_HIDDEN_FILE, loadLibHidden, "the hidden games");
}
listenAll().then(verifyLocalhost).then(() => {
  writeRunFile();
  if (DUCKLING) followMainHub();
  if (localNameOk) localName = createLocalName({ stateDir: STATE_DIR, port: PORT, host: HOST, envName: process.env.LOCAL_NAME || "" });
  console.log(`RetroDuck v${APP_VERSION}${DUCKLING ? ` (duckling "${DUCKLING}")` : ""} on http://localhost:${PORT}  (roms: ${ROMS_DIR}, core cache: ${CORES_CACHE}, library: ${LIBRARY_ACCESS})`);
  refreshLibrary();          // first library scan in the background, so the library is ready when someone opens it
  if (PUBLIC_URL) console.log(`Public address (used in invite links): ${PUBLIC_URL}`);
  console.log(DUCKLING ? `Stop it with Ctrl+C or: python stop.py --instance ${DUCKLING}   (python stop.py --all stops every duckling and the main hub)`
    : "Stop it with the RetroDuck window's Stop button, Ctrl+C, python stop.py / stop.sh, or 'docker compose down' for Docker.");
}).catch(e => { console.error(`[retro-hub] Could not start the server: ${e.message}`); process.exit(1); });
