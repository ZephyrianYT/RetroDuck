// Lobby discovery outside the emulators: LAN multicast beacons and an optional master server pool.
//
// Emulators never see any of this. A hub only advertises its own lobbies (the rooms in server.mjs); joining one
// opens that hub's page with ?join=<code>, and the normal WebRTC netplay + input bridge take it from there.
//
//   LAN       While this hub has lobbies, it sends a small UDP beacon to 239.255.43.21:37115 every 5 s (TTL 1, so
//             it never leaves the local network). Every hub listens on that group and keeps other hubs' lobbies
//             for 15 s after their last beacon. The address to join is taken from the packet's source IP, never
//             from its contents, so a beacon can only ever point at the machine that sent it.
//             LAN_DISCOVERY=0 turns both off. Hubs bound to loopback only (tunnel mode) listen but don't send.
//   Presence  🦆 MommaDock board (MOMMADOCK=1): a hub with presence on beacons every 5 s even with no lobbies, plus
//             a "duck" field (its duckling name, players), so the board can tell an idle duck from a stopped one.
//             On by default for ducklings only (LAN_PRESENCE=0 turns it off); a main hub sends it with
//             LAN_PRESENCE=1, so a normal hub never announces itself on networks it joins (a friend's Wi-Fi).
//             Older hubs ignore the field. A beacon is unauthenticated: the board only shows what ducks say,
//             always at the address the packet came from, and never acts on it.
//   Master    Optional. MASTER_SERVER_URL=https://master.example: POST a heartbeat with this hub's PUBLIC_URL and
//             lobbies every 30 s while it has lobbies (and one empty one when they close), and read the pool's
//             lobby list while someone is looking at the lobby page. Off unless set; needs PUBLIC_URL.
//             MASTER_SERVER=1 makes this hub a master pool itself (createMasterPool below).
//
// Lobby schema (both paths):
//   { lobby_id, host_name, emulator_core, game_title, current_players, max_players, connection_string, is_lan,
//     system, locked, phase, mode }
import dgram from "node:dgram";
import os from "node:os";
import crypto from "node:crypto";

export const LAN_GROUP = "239.255.43.21";
export const LAN_PORT = 37115;
const BEACON_MS = 5000, LAN_TTL_MS = 15000, MAX_PEERS = 64, MAX_LOBBIES = 20, MAX_PACKET = 16384;
// 🐝 RomSwarm paths: a hub on two networks (LAN + Radmin / ZeroTier / Tailscale) beacons on each, so we hear it at
// several addresses. Every PROBE_MS we time GET <address>/api/swarm/ping on each one (best of 2) and list the room
// once, on its fastest answering path. A path that stops answering drops behind the others (the fallback).
const PROBE_MS = 10000, PROBE_TIMEOUT_MS = 1500;
// Anti-flap: the room stays on its active route until another route is SWITCH_MS faster on SWITCH_STREAK probes of
// the active route in a row, or the active route misses DOWN_FAILS probes in a row (then the best answering one wins).
const SWITCH_MS = 15, SWITCH_STREAK = 3, DOWN_FAILS = 2;
// How the players' copies stay together, by mode: "tight" = their emulators link up live (link cable, System Link),
// so the route's ping matters; "relaxed" = each plays their own copy (Ghost, Race); "stream" = the host streams.
export const syncOf = mode => mode === "link" || mode === "syslink" ? "tight" : mode === "ghost" ? "relaxed" : "stream";
const MAX_DUCKS = 128, DUCK_KEEP_MS = 10 * 60e3;   // the board remembers a duck that went quiet for 10 minutes
const DUCK_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const HEARTBEAT_MS = 30000, POOL_POLL_MS = 20000;

const CTRL = /[\x00-\x1f\x7f<>]/g;
const str = (v, n) => String(v ?? "").replace(CTRL, "").trim().slice(0, n);
const int = (v, lo, hi) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo; };
const code = v => String(v || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24);

// One lobby in the shared schema, from untrusted input (a beacon or a heartbeat). base: the hub's own origin.
export function cleanLobby(l, base, isLan) {
  if (!l || typeof l !== "object") return null;
  const id = code(l.lobby_id);
  if (!id) return null;
  return {
    lobby_id: id,
    host_name: str(l.host_name, 20) || "Player",
    emulator_core: str(l.emulator_core, 40) || "emulatorjs",
    game_title: str(l.game_title, 80),
    current_players: int(l.current_players, 0, 16),
    max_players: int(l.max_players, 1, 16),
    connection_string: `${base}/?join=${encodeURIComponent(id)}`,
    is_lan: !!isLan,
    system: str(l.system, 20).replace(/[^a-z0-9]/gi, ""),
    locked: !!l.locked,
    phase: ["lobby", "countdown", "loading", "playing"].includes(l.phase) ? l.phase : "lobby",
    mode: ["ghost", "link", "syslink"].includes(l.mode) ? l.mode : "coop",
    // "pretendo": the host's emulator is online through Pretendo Network (Wii U / Cemu); the game's own online
    // matchmaking then runs on Pretendo's servers, not through this hub.
    netplay_mode: l.netplay_mode === "pretendo" ? "pretendo" : "netplay",
    // GBA link-cable session (core/net/link.mjs): LAN only, so a pool entry never carries one.
    ...(isLan && l.mode === "link" && l.link && typeof l.link === "object" && /^[a-f0-9]{40}$/.test(String(l.link.sha1)) ? { link: {
      port: int(l.link.port, 1, 65535), players: int(l.link.players, 2, 4), sha1: String(l.link.sha1), size: int(l.link.size, 0, 1 << 30) } } : {}),
    // Xbox 360 System Link room (core/net/syslink.mjs): LAN only too. The game's identity, for the joiner's own copy.
    ...(isLan && l.mode === "syslink" && l.syslink && typeof l.syslink === "object" && /^[0-9A-F]{8}$/.test(String(l.syslink.title_id)) ? { syslink: {
      title_id: String(l.syslink.title_id), media_id: /^[0-9A-F]{8}$/.test(String(l.syslink.media_id)) ? String(l.syslink.media_id) : "",
      version: /^\d{1,2}\.\d{1,2}\.\d{1,5}\.\d{1,3}$/.test(String(l.syslink.version)) ? String(l.syslink.version) : "",
      ready: int(l.syslink.ready, 0, 4) } } : {}),
  };
}

const lanAddrs = () => Object.values(os.networkInterfaces()).flat()
  .filter(a => a && (a.family === "IPv4" || a.family === 4) && !a.internal).map(a => a.address);

// A plain http(s)://host[:port] origin, or null.
export function cleanOrigin(u) {
  try {
    const x = new URL(String(u));
    if ((x.protocol !== "http:" && x.protocol !== "https:") || x.username || x.password) return null;
    return x.origin;
  } catch { return null; }
}

/**
 * @param {object} o
 * @param {() => object[]} o.lobbies   this hub's lobbies, already in the shared schema (connection_string ignored)
 * @param {number} o.port              the hub's HTTP port (others join http(s)://<source ip>:<port>)
 * @param {boolean} o.https            the hub serves HTTPS itself
 * @param {boolean} o.advertise        send LAN beacons (false when only bound to loopback)
 * @param {() => ?{title: string}} o.pond  the open Pond (null when it's off): beaconed as {pond:{title}} for Swan
 * @param {() => void} o.onChange      the remote lobby list changed
 */
export function createDiscovery({ hubId: givenId = "", lobbies, port, https = false, advertise = true, publicUrl = "", masterUrl = "",
  version = "", presence = false, duckling = "", momma = "", pond = () => null, onChange = () => {}, log = console }) {
  const hubId = /^[a-f0-9]{16,32}$/.test(givenId) ? givenId : crypto.randomBytes(8).toString("hex");
  const lanOn = process.env.LAN_DISCOVERY !== "0";
  const peers = new Map();         // "<ip>|<hub>" -> { at, lobbies }
  const ducks = new Map();         // "<ip>|<hub>" -> what the MommaDock board shows (any hub we heard from)
  const myDuck = DUCK_NAME.test(String(duckling)) ? String(duckling) : null;
  // A MommaDock puts its public key in its beacon: nodes (core/net/node-agent.mjs) find it that way. Not proof of
  // anything by itself: adoption still needs the matching 6-digit code on both screens (core/net/pairing.mjs).
  const myMomma = /^[A-Za-z0-9_-]{43}$/.test(String(momma)) ? String(momma) : null;
  let sock = null, beaconTimer = null, sweepTimer = null, hbTimer = null, pollTimer = null, probeTimer = null;
  let hadLobbies = false, poolList = [], poolAt = 0, watching = () => false, lastKey = "";

  const changed = () => {
    const key = JSON.stringify(list());
    if (key !== lastKey) { lastKey = key; onChange(); }
  };

  // ---------------------------------------------------------------- LAN
  function beacon() {
    if (!sock) return;
    const mine = lobbies().slice(0, MAX_LOBBIES);
    // 🌊 An open Pond is announced too (the owner switched it on to invite people), even with no lobbies, so phones
    // on this Wi-Fi (Swan) can find it. Only the Pond's title: no games, names or paths.
    let pd = null; try { pd = pond(); } catch {}
    if (!mine.length && !pd && !hadLobbies && !presence) return;
    const empty = !mine.length && !pd;
    hadLobbies = !empty;
    // An empty beacon tells peers our lobbies closed now, instead of after the 15 s timeout.
    const duck = presence ? { name: myDuck, players: mine.reduce((n, l) => n + (Number(l.current_players) || 0), 0),
      ...(myMomma ? { momma: myMomma } : {}) } : undefined;
    const buf = Buffer.from(JSON.stringify({ app: "retro-hub", v: 1, hub: hubId, port, https, version, lobbies: mine, ...(duck ? { duck } : {}),
      ...(pd ? { pond: { title: str(pd.title, 60) } } : {}) }));
    if (buf.length > MAX_PACKET) return log.warn(`discovery: LAN beacon too large (${buf.length} bytes), skipped`);
    // One copy per network card, so every subnet this PC is on hears it.
    const addrs = lanAddrs();
    for (const ifc of addrs.length ? addrs : [undefined]) {
      try { if (ifc) sock.setMulticastInterface(ifc); } catch {}
      sock.send(buf, LAN_PORT, LAN_GROUP, () => {});
    }
  }

  function onPacket(msg, rinfo) {
    if (msg.length > MAX_PACKET) return;
    let m; try { m = JSON.parse(msg); } catch { return; }
    if (!m || m.app !== "retro-hub" || m.v !== 1 || typeof m.hub !== "string" || m.hub === hubId) return;
    const ip = rinfo.address;
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return;
    const p = int(m.port, 1, 65535);
    const base = `${m.https ? "https" : "http"}://${ip}${p === (m.https ? 443 : 80) ? "" : ":" + p}`;
    const key = `${ip}|${String(m.hub).slice(0, 32)}`;
    const ls = (Array.isArray(m.lobbies) ? m.lobbies : []).slice(0, MAX_LOBBIES).map(l => cleanLobby(l, base, true)).filter(Boolean);
    noteDuck(key, ip, p, base, m, ls);
    if (!ls.length) { if (peers.delete(key)) changed(); return; }
    if (!peers.has(key) && peers.size >= MAX_PEERS) return;
    const old = peers.get(key);
    peers.set(key, { at: Date.now(), lobbies: ls, hub: String(m.hub).slice(0, 32), base, rtt: old?.rtt ?? null, probed: old?.probed || 0,
      fails: old?.fails || 0 });
    if (!old) probe(key);
    changed();
  }

  // ---------------------------------------------------------------- MommaDock board
  // Every hub we hear from, also idle ones that send presence. Untrusted: only cleaned, capped fields are kept.
  function noteDuck(key, ip, port, base, m, ls) {
    const d = m.duck && typeof m.duck === "object" ? m.duck : null;
    // A duck that restarted has a new hub id at the same address: the old entry is that same duck, forget it.
    if (!(d?.gone)) for (const [k, v] of ducks) if (k !== key && v.base === base) ducks.delete(k);
    const old = ducks.get(key);
    if (!old && ducks.size >= MAX_DUCKS) {                     // full: forget the quietest stopped/down duck first
      const oldest = [...ducks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!oldest || Date.now() - oldest[1].at < LAN_TTL_MS) return;
      ducks.delete(oldest[0]);
    }
    ducks.set(key, {
      at: Date.now(), ip, port, base, hub: String(m.hub).replace(/[^a-f0-9]/g, "").slice(0, 32),
      version: str(m.version, 20).replace(/[^0-9a-z.+-]/gi, ""),
      // A main hub sends name: null (JSON). String(null) would pass the name rule as "null", so check the type first.
      name: d && typeof d.name === "string" && DUCK_NAME.test(d.name) ? d.name : (d ? null : (old?.name ?? null)),
      presence: !!d || !!old?.presence,
      lobbies: ls.length,
      players: d ? int(d.players, 0, 64) : ls.reduce((n, l) => n + l.current_players, 0),
      games: ls.map(l => l.game_title).filter(Boolean).slice(0, 4),
      stopped: d?.gone === true,                               // its goodbye beacon: shut down on purpose
      momma: d && /^[A-Za-z0-9_-]{43}$/.test(String(d.momma)) ? String(d.momma) : null,
    });
  }
  /** The board's list: state "up" (heard in the last 15 s), "down" (went quiet), "stopped" (said goodbye). */
  function duckList() {
    const now = Date.now(), out = [];
    for (const [k, v] of ducks) {
      const age = now - v.at;
      if (age > DUCK_KEEP_MS) { ducks.delete(k); continue; }
      // A hub without presence is only visible while it has lobbies: quiet then just means "no lobbies", not "down".
      if (!v.presence && (age > LAN_TTL_MS || !v.lobbies)) continue;
      const state = !v.presence ? "up" : v.stopped ? "stopped" : age <= LAN_TTL_MS ? "up" : "down";
      out.push({ hub: v.hub.slice(0, 8), name: v.name, address: v.base, version: v.version, state,
        lobbies: state === "up" ? v.lobbies : 0, players: state === "up" ? v.players : 0, games: state === "up" ? v.games : [],
        seen_s: Math.round(age / 1000), presence: v.presence });
    }
    return out.sort((a, b) => (a.name || "~").localeCompare(b.name || "~") || a.address.localeCompare(b.address));
  }

  function startLan() {
    if (!lanOn) return;
    sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", e => { log.warn(`discovery: LAN discovery off (${e.code || e.message})`); try { sock.close(); } catch {} sock = null; });
    sock.on("message", onPacket);
    sock.bind(LAN_PORT, () => {
      try { sock.setMulticastTTL(1); sock.setMulticastLoopback(true); } catch {}
      let joined = 0;
      for (const a of lanAddrs()) { try { sock.addMembership(LAN_GROUP, a); joined++; } catch {} }
      if (!joined) { try { sock.addMembership(LAN_GROUP); joined++; } catch {} }
      log.log(`discovery: LAN lobbies on ${LAN_GROUP}:${LAN_PORT} (${joined} network${joined === 1 ? "" : "s"}${advertise ? "" : ", listening only"})`);
    });
    if (advertise) beaconTimer = setInterval(beacon, BEACON_MS);
    probeTimer = setInterval(probeAll, PROBE_MS); probeTimer.unref();
    sweepTimer = setInterval(() => {
      let gone = false;
      for (const [k, v] of peers) if (Date.now() - v.at > LAN_TTL_MS) { peers.delete(k); gone = true; }
      for (const [h, r] of routes) if (!peers.has(r.key)) { routes.delete(h); const p = [...peers.values()].find(x => x.hub === h); if (p) pickRoute(h); }
      if (gone) changed();
    }, 2000);
    beaconTimer?.unref(); sweepTimer.unref();
  }

  // ---------------------------------------------------------------- 🐝 RomSwarm path timing
  async function timeOnce(base) {
    const t = performance.now();
    // 🔒 The address comes from a beacon anyone on the LAN can send: no redirects, and the (empty) body is never read.
    const r = await fetch(`${base}/api/swarm/ping`, { cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: "error" });
    r.body?.cancel().catch(() => {});
    if (!r.ok) throw new Error(String(r.status));
    return performance.now() - t;
  }
  async function probe(key) {
    const p = peers.get(key);
    if (!p || Date.now() - p.probed < PROBE_MS / 2) return;
    p.probed = Date.now();
    let ms = null;
    try { ms = Math.min(await timeOnce(p.base), await timeOnce(p.base)); } catch {}   // 2nd try reuses the connection
    const now = peers.get(key);
    if (!now) return;
    if (ms == null) { if (++now.fails >= DOWN_FAILS) now.rtt = null; }        // one lost probe (Wi-Fi blip) isn't "down"
    else { now.fails = 0; now.rtt = Math.max(1, Math.round(ms)); }
    pickRoute(now.hub, key);
    changed();
  }
  // hub -> { key: the peer entry (route) its rooms are listed on, streak: active-route probes a faster route won }
  const routes = new Map();
  const up = p => p && p.rtt != null;
  function pickRoute(hub, probedKey) {
    const cands = [...peers.entries()].filter(([, p]) => p.hub === hub);
    const best = cands.filter(([, p]) => up(p)).sort((a, b) => a[1].rtt - b[1].rtt)[0];
    const r = routes.get(hub), cur = r && peers.get(r.key);
    if (!cur || cur.hub !== hub || !up(cur)) {                    // no route yet, or it stopped answering: fail over now
      if (best) routes.set(hub, { key: best[0], streak: 0 });
      else if (!cur && cands[0]) routes.set(hub, { key: cands[0][0], streak: 0 });
      return;
    }
    if (probedKey !== r.key) return;                              // count once per probe of the active route
    if (best && best[0] !== r.key && best[1].rtt + SWITCH_MS <= cur.rtt) {
      if (++r.streak >= SWITCH_STREAK) routes.set(hub, { key: best[0], streak: 0 });
    } else r.streak = 0;
  }
  function probeAll() { for (const k of peers.keys()) probe(k); }

  // ---------------------------------------------------------------- master pool (client)
  const master = cleanOrigin(masterUrl);
  const pub = cleanOrigin(publicUrl);
  let masterHad = false;
  async function heartbeat(final = false) {
    if (!master || !pub) return;
    const mine = final ? [] : lobbies().filter(l => l.mode !== "link" && l.mode !== "syslink").slice(0, MAX_LOBBIES);
    if (!mine.length && !masterHad) return;
    masterHad = !!mine.length;
    try {
      const r = await fetch(`${master}/api/master/heartbeat`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hub: hubId, url: pub, version, lobbies: mine }), signal: AbortSignal.timeout(8000) });
      if (!r.ok) log.warn(`discovery: master server said ${r.status}`);
    } catch (e) { log.warn(`discovery: master server unreachable (${e.cause?.code || e.name})`); }
  }
  async function pollPool() {
    if (!master || !watching()) return;
    try {
      const r = await fetch(`${master}/api/master/lobbies`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      const own = pub;
      poolList = (Array.isArray(j?.lobbies) ? j.lobbies : []).slice(0, 500).map(l => {
        const base = cleanOrigin(String(l?.connection_string || "").split("/?")[0]);
        return base && base !== own ? cleanLobby(l, base, false) : null;
      }).filter(Boolean);
      poolAt = Date.now();
      changed();
    } catch {}
  }
  function startMaster() {
    if (!master) return;
    if (!pub) { log.warn("discovery: MASTER_SERVER_URL is set but PUBLIC_URL isn't, so this hub can't be listed (guests need an address to reach)."); }
    else log.log(`discovery: master server pool ${master}`);
    hbTimer = setInterval(() => heartbeat(), HEARTBEAT_MS); hbTimer.unref();
    pollTimer = setInterval(pollPool, POOL_POLL_MS); pollTimer.unref();
  }

  // ---------------------------------------------------------------- public
  function list() {
    // One row per room: the same hub + lobby heard on several paths is listed on the hub's active route
    // (pickRoute: fastest answering one, with anti-flap), or the fastest one when that route doesn't carry it.
    const best = new Map();
    for (const [pk, p] of peers) for (const l of p.lobbies) {
      const k = `${p.hub}|${l.lobby_id}`, cur = best.get(k);
      const active = routes.get(p.hub)?.key === pk;
      const row = { ...l, sync: syncOf(l.mode), rtt_ms: p.rtt, paths: (cur?.paths || 0) + 1, _active: active };
      if (!cur || (!cur._active && (active || (p.rtt ?? Infinity) < (cur.rtt_ms ?? Infinity)))) best.set(k, row); else cur.paths = row.paths;
    }
    for (const r of best.values()) delete r._active;
    const lan = [...best.values()];
    const seen = new Set(lan.map(l => l.lobby_id));      // the same lobby on the LAN and in the pool: keep the LAN link
    const pool = Date.now() - poolAt < POOL_POLL_MS * 3 ? poolList.filter(l => !seen.has(l.lobby_id)) : [];
    return [...lan, ...pool.map(l => ({ ...l, sync: syncOf(l.mode) }))];
  }
  // A lobby opened or closed here: tell the LAN (and master) now instead of on the next tick.
  let kick = null;
  function lobbiesChanged() {
    if (kick) return;
    kick = setTimeout(() => { kick = null; if (advertise) beacon(); heartbeat(); }, 300);
  }
  function setWatching(fn) { watching = fn; }
  function nowWatching() { if (master && Date.now() - poolAt > POOL_POLL_MS) pollPool(); }
  function stop() {
    clearInterval(beaconTimer); clearInterval(sweepTimer); clearInterval(probeTimer); clearInterval(hbTimer); clearInterval(pollTimer); clearTimeout(kick);
    if (sock && advertise && (hadLobbies || presence)) {
      const bye = { app: "retro-hub", v: 1, hub: hubId, port, https, lobbies: [], ...(presence ? { duck: { name: myDuck, gone: true } } : {}) };
      try { sock.send(Buffer.from(JSON.stringify(bye)), LAN_PORT, LAN_GROUP); } catch {}
    }
    heartbeat(true);
    setTimeout(() => { try { sock?.close(); } catch {} }, 100).unref();
  }

  startLan();
  startMaster();
  /** MommaDocks heard in the last 15 s: { base, pub } (for a duckling node looking for one to join). */
  const mommas = () => [...ducks.values()].filter(v => v.momma && !v.stopped && Date.now() - v.at <= LAN_TTL_MS)
    .map(v => ({ base: v.base, pub: v.momma }));
  return { list, lobbiesChanged, setWatching, nowWatching, stop, hubId, ducks: duckList, mommas };
}

// A master pool other hubs can register with (MASTER_SERVER=1). In memory only; a hub drops out 90 s after its
// last heartbeat. Lobbies are listed with connection_string = <the hub's public URL>/?join=<code>.
export function createMasterPool({ log = console } = {}) {
  const TTL = 90e3, MAX_HUBS = 1000, PER_IP = 5;
  const hubs = new Map();          // hub id -> { ip, url, at, lobbies }
  const sweep = setInterval(() => { for (const [k, h] of hubs) if (Date.now() - h.at > TTL) hubs.delete(k); }, 10e3);
  sweep.unref();
  function heartbeat(body, ip) {
    if (!body || typeof body !== "object") return { status: 400, error: "Bad request" };
    const id = String(body.hub || "").replace(/[^a-f0-9]/g, "").slice(0, 32);
    const url = cleanOrigin(body.url);
    if (!id || !url) return { status: 400, error: "hub and url (http(s) origin) are required" };
    const known = hubs.get(id);
    if (known && known.ip !== ip) return { status: 409, error: "That hub id belongs to another address." };
    if (!known) {
      if (hubs.size >= MAX_HUBS) return { status: 503, error: "Pool full" };
      if ([...hubs.values()].filter(h => h.ip === ip).length >= PER_IP) return { status: 429, error: "Too many hubs from this address" };
    }
    const lobbies = (Array.isArray(body.lobbies) ? body.lobbies : []).slice(0, MAX_LOBBIES).map(l => cleanLobby(l, url, false)).filter(Boolean);
    if (!lobbies.length) { hubs.delete(id); return { status: 200 }; }
    if (!known) log.log(`master: hub ${url} joined the pool`);
    hubs.set(id, { ip, url, at: Date.now(), lobbies });
    return { status: 200 };
  }
  const lobbies = () => [...hubs.values()].flatMap(h => h.lobbies);
  return { heartbeat, lobbies, stop: () => clearInterval(sweep) };
}
