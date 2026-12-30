// HTTP side of Xbox 360 System Link rooms (core/net/syslink.mjs): owner routes for the hub's own browser, hub-to-hub
// routes for the other hubs in the room, and the member hub's 2-second poll of the host hub.
//
// Owner (browser on this PC, X-Retro-Hub: syslink):
//   GET  /api/syslink                 status: this PC's networks, netplay build, Xbox 360 games, the room
//   POST /api/syslink/host            { path, lan_ip }                open a room for this game on that network
//   POST /api/syslink/join            { lobby_id } | { address }      take a seat (beacon, or the host hub's address)
//   POST /api/syslink/ready           { ready }
//   POST /api/syslink/start           { force }                        host only
//   POST /api/syslink/launch                                           start this PC's Xenia again (after Start)
//   POST /api/syslink/leave
// Hub to hub (same network only: a private address or one inside a subnet of this PC's own adapters, no proxy):
//   GET  /api/syslink/peer/info       the open room, for "join by address"
//   POST /api/syslink/peer/claim      { room_id, hub, name, identity, lan_ip }
//   POST /api/syslink/peer/room       { room_id, hub, playing }        poll; also keeps the seat
//   POST /api/syslink/peer/ready      { room_id, hub, ready }
//   POST /api/syslink/peer/leave      { room_id, hub }
import os from "node:os";
import path from "node:path";
import { createSyslink } from "./syslink.mjs";
import { hubPeerAllowed, peerJson } from "./localguard.mjs";
import { readX360Identity, installedTitleUpdates, cleanIdentity, FAIR_PLAY } from "../library/x360id.mjs";

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
const IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const ip2n = ip => ip.split(".").reduce((a, n) => a * 256 + (Number(n) & 255), 0);

/** This PC's IPv4 networks: [{ ip, name, cidr }] (LAN adapters, Radmin VPN, ZeroTier, Hamachi...). */
export function localNets() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (!a || a.internal || !(a.family === "IPv4" || a.family === 4) || a.address.startsWith("169.254.")) continue;
      // 100.64.0.0/10 = Tailscale (and carrier NAT): routed, no broadcasts, so System Link games can't find each other.
      const routed = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address);
      out.push({ ip: a.address, name: name.slice(0, 60), cidr: a.cidr || `${a.address}/24`, mask: a.netmask || "255.255.255.0", routed });
    }
  }
  // Home LAN first, then virtual LANs (Radmin 26.x, Hamachi 25.x, ZeroTier...), routed tunnels last.
  const rank = n => n.routed ? 2 : PRIVATE.test(n.ip) ? 0 : 1;
  return out.sort((x, y) => rank(x) - rank(y));
}
const sameSubnet = (a, b, mask) => (ip2n(a) & ip2n(mask)) >>> 0 === (ip2n(b) & ip2n(mask)) >>> 0;
/** The local network that can reach `ip` (same subnet), or null. */
export function netFor(ip) {
  return localNets().find(n => IP4.test(ip) && sameSubnet(n.ip, ip, n.mask)) || null;
}

export function createSyslinkRoutes({ hubId, json, readBody, readSession, localOwner, sameOrigin, library, romFile, native, discovery,
  emuRoot, log = console }) {
  const sl = createSyslink({ hubId, log });
  let hostName = "Host";
  let launchedHere = false;           // this hub started Xenia for the room (so Leave stops it)
  const hits = new Map();
  const X360 = g => g.system === "xbox360" && !g.app;
  const xeniaDirs = () => ["xenia", "xenia-netplay", "xenia_netplay"].map(d => path.join(emuRoot, d));

  async function identityOf(file) {
    const id = await readX360Identity(file);
    if (id.error) return id;
    const tu = await installedTitleUpdates(xeniaDirs(), id.titleId).catch(() => []);
    return { ...id, tu: tu[0]?.version || "", fair: FAIR_PLAY };   // 🤝 this hub boots Xenia with fair play lock v<n>
  }
  // Another hub's server, not a web page: hubPeerAllowed refuses proxies, browser requests and public host names,
  // so a website can't reach these routes through your browser (DNS rebinding). See core/net/localguard.mjs.
  function peerOk(req) {
    if (!hubPeerAllowed(req)) return false;
    const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/i, "");
    return IP4.test(ip) && (PRIVATE.test(ip) || !!netFor(ip));
  }
  function throttled(ip) {
    const now = Date.now(), e = hits.get(ip);
    if (!e || now - e.at > 60e3) { hits.set(ip, { n: 1, at: now }); if (hits.size > 500) hits.clear(); return false; }
    return ++e.n > 150;               // a member polls 30 times a minute
  }
  const peerIp = req => String(req.socket.remoteAddress || "").replace(/^::ffff:/i, "");
  async function body(req) { try { return JSON.parse(await readBody(req, 8192)); } catch { return null; } }
  async function peerPost(base, route, payload) {
    const r = await fetch(`${base}/api/syslink/peer/${route}`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(6000), redirect: "error" });
    const j = await peerJson(r);
    if (!r.ok) { const e = new Error(j.error || `The host's hub said ${r.status}.`); e.status = r.status; throw e; }
    return j;
  }

  async function launch(entryPath, lanIp, players) {
    const lib = await library();
    const entry = lib.find(g => g.path === entryPath && X360(g));
    const file = entry && romFile(entry.path);
    if (!file) throw new Error("The game isn't in this hub's library any more.");
    await native.launch({ ...entry, system: "xbox360" }, file, { iface: lanIp, players: String(Math.max(2, Math.min(4, players))) });
    launchedHere = true;
  }
  function stopLocal() {
    if (launchedHere && native.isRunning()) native.stopGame("System Link room closed");
    launchedHere = false;
  }

  // ---------------------------------------------------------------- member hub: poll the host's room
  async function poll() {
    const j = sl.joined;
    if (!j) return;
    try {
      const r = await peerPost(j.hostBase, "room", { room_id: j.roomId, hub: hubId, playing: launchedHere && native.isRunning() });
      if (sl.joined !== j) return;
      j.view = r.room; j.fails = 0;
      if (r.room.phase === "started" && r.room.you != null && !j.launched) {
        j.launched = true;
        log.log(`syslink: room ${j.roomId} started; launching Xenia as P${r.room.you + 1}`);
        launch(j.path, j.lanIp, r.room.members.length).catch(e => { j.error = e.message; log.warn(`syslink: ${e.message}`); });
      }
    } catch (e) {
      if (sl.joined !== j) return;
      j.fails++;
      if (e.status === 404 || j.fails >= 8) { j.error = e.status === 404 ? e.message : "The host's hub stopped answering."; j.closed = true; }
    }
  }
  setInterval(() => { poll().catch(() => {}); }, 2000).unref();

  // The host's own row: is its Xenia running (members report theirs in every poll).
  function markHost() {
    const me = sl.room?.members.get(hubId);
    if (me) me.playing = launchedHere && native.isRunning();
  }
  function status() {
    markHost();
    const j = sl.joined;
    return {
      available: true, nets: localNets().map(({ ip, name, routed }) => ({ ip, name, routed })), running: native.isRunning(), launchedHere,
      hosting: sl.room ? sl.view() : null,
      joined: j ? { roomId: j.roomId, host: j.hostName, hostIp: j.hostIp, game: j.game, lanIp: j.lanIp, identity: j.identity,
        view: j.view || null, error: j.error || "", closed: !!j.closed, launched: j.launched } : null,
    };
  }

  // Our own copy of the room's game: same title ID, best match first (same release, then same build).
  async function findOwnCopy(titleId, want) {
    const lib = (await library()).filter(X360);
    let best = null;
    for (const g of lib) {
      const f = romFile(g.path);
      if (!f) continue;
      const id = await readX360Identity(f);
      if (id.error || id.titleId !== titleId) continue;
      const score = (id.mediaId === want?.media_id ? 2 : 0) + (id.version === want?.version ? 1 : 0);
      if (!best || score > best.score) best = { g, f, score };
      if (score === 3) break;
    }
    return best;
  }

  async function handle(req, res, urlPath) {
    if (!urlPath.startsWith("/api/syslink")) return false;
    markHost();
    // ---------------------------------------------------------------- hub to hub
    if (urlPath.startsWith("/api/syslink/peer/")) {
      if (!peerOk(req)) { json(res, 403, { error: "System Link rooms only work between computers on the same (virtual) network." }); return true; }
      const ip = peerIp(req);
      if (throttled(ip)) { json(res, 429, { error: "Too many requests" }); return true; }
      if (urlPath === "/api/syslink/peer/info" && req.method === "GET") { const i = sl.info(); json(res, i ? 200 : 404, i || { error: "No System Link room is open here." }); return true; }
      if (req.method !== "POST") { json(res, 405, { error: "Method not allowed" }); return true; }
      const b = await body(req);
      if (!b) { json(res, 400, { error: "Bad request" }); return true; }
      const fn = { "/api/syslink/peer/claim": () => sl.claim(b, ip), "/api/syslink/peer/room": () => sl.peerRoom(b),
        "/api/syslink/peer/ready": () => sl.peerReady(b), "/api/syslink/peer/leave": () => sl.peerLeave(b) }[urlPath];
      if (!fn) { json(res, 404, { error: "Not found" }); return true; }
      const { status: code, ...rest } = fn();
      if (code === 200 && urlPath !== "/api/syslink/peer/room") discovery.lobbiesChanged();
      json(res, code, rest);
      return true;
    }
    // ---------------------------------------------------------------- owner on this PC
    const s = readSession(req);
    if (urlPath === "/api/syslink" && req.method === "GET") {
      if (!localOwner(req, s)) { json(res, 200, { available: false }); return true; }
      const st = await native.status();
      const pre = await native.preflight({ app: "xenia" }).catch(() => null);
      const np = pre?.checks?.find(c => c.id === "netplay");
      json(res, 200, { ...status(), installed: !!st.systems?.xbox360?.installed, netplay: { ok: np?.status === "ok", detail: np?.detail || "", fix: np?.fix || "" } });
      return true;
    }
    if (req.method !== "POST") return false;
    if (!localOwner(req, s) || !sameOrigin(req) || req.headers["x-retro-hub"] !== "syslink") {
      json(res, 403, { error: "System Link rooms are run by the owner, from a browser on the hub's own computer." }); return true;
    }
    const b = await body(req);
    if (!b) { json(res, 400, { error: "Bad request" }); return true; }
    try {
      if (urlPath === "/api/syslink/host") {
        const lib = await library();
        const entry = lib.find(g => g.path === String(b.path || "") && X360(g));
        const file = entry && romFile(entry.path);
        if (!file) { json(res, 404, { error: "Pick an Xbox 360 game from the server library." }); return true; }
        const net = localNets().find(n => n.ip === String(b.lan_ip || ""));
        if (!net) { json(res, 400, { error: "Pick one of this PC's networks." }); return true; }
        const id = await identityOf(file);
        if (id.error) { json(res, 409, { error: id.error }); return true; }
        await leaveCurrent();
        hostName = String(s.name || "Host").slice(0, 20);
        sl.host({ game: entry.name, path: entry.path, identity: cleanIdentity(id), lanIp: net.ip, name: hostName });
        discovery.lobbiesChanged();
        json(res, 200, { ok: true, ...status() }); return true;
      }
      if (urlPath === "/api/syslink/join") {
        let hostBase, roomId, titleId, want = {}, hostLabel = "";
        if (b.address) {
          let u; try { u = new URL(/^https?:\/\//i.test(b.address) ? String(b.address) : `http://${b.address}`); } catch { u = null; }
          if (!u || !IP4.test(u.hostname) || !netFor(u.hostname) && !PRIVATE.test(u.hostname)) {
            json(res, 400, { error: "Type the host hub's address on your shared network, like 192.168.1.20:8080 or 26.10.0.5:8080." }); return true;
          }
          hostBase = u.origin;
          const r = await fetch(`${hostBase}/api/syslink/peer/info`, { signal: AbortSignal.timeout(6000), redirect: "error" });
          const i = await peerJson(r);
          if (!r.ok) { json(res, 404, { error: i.error || "No System Link room at that address." }); return true; }
          roomId = String(i.room_id || ""); titleId = String(i.title_id || ""); hostLabel = u.hostname;
        } else {
          const l = discovery.list().find(x => x.is_lan && x.syslink && x.lobby_id === String(b.lobby_id || ""));
          if (!l) { json(res, 404, { error: "That System Link room isn't on the network any more." }); return true; }
          hostBase = new URL(l.connection_string).origin; roomId = l.lobby_id; titleId = l.syslink.title_id;
          want = l.syslink; hostLabel = l.host_name;
        }
        const hostIp = new URL(hostBase).hostname;
        const net = netFor(hostIp);
        if (!net) { json(res, 409, { error: `This PC has no network adapter on the host's network (${hostIp}). Join the same LAN or virtual LAN first.` }); return true; }
        const own = await findOwnCopy(titleId, want);
        if (!own) { json(res, 404, { error: `You don't have this game (title ID ${titleId}) in your Xbox 360 library. Everyone needs their own copy.` }); return true; }
        const id = cleanIdentity(await identityOf(own.f));
        await leaveCurrent();
        const r = await peerPost(hostBase, "claim", { room_id: roomId, hub: hubId, name: String(s.name || "Player").slice(0, 20), identity: id, lan_ip: net.ip });
        sl.setJoined({ roomId, hostBase, hostIp, hostName: hostLabel, game: own.g.name, path: own.g.path, identity: id, lanIp: net.ip, view: r.room });
        json(res, 200, { ok: true, ...status() }); return true;
      }
      if (urlPath === "/api/syslink/ready") {
        if (sl.room) { if (!sl.setHostReady(!!b.ready)) { json(res, 409, { error: "The room has already started." }); return true; } discovery.lobbiesChanged(); }
        else if (sl.joined) { const j = sl.joined; const r = await peerPost(j.hostBase, "ready", { room_id: j.roomId, hub: hubId, ready: !!b.ready }); j.view = r.room; }
        else { json(res, 409, { error: "You're not in a System Link room." }); return true; }
        json(res, 200, { ok: true, ...status() }); return true;
      }
      if (urlPath === "/api/syslink/start") {
        if (!sl.room) { json(res, 409, { error: "Only the room's host can start it." }); return true; }
        const r = sl.start(!!b.force);
        if (!r.ok) { json(res, 409, { error: r.error, warn: r.warn || [] }); return true; }
        discovery.lobbiesChanged();
        try { await launch(sl.room.path, sl.room.lanIp, sl.room.members.size); }
        catch (e) { json(res, 200, { ok: true, launchError: e.message, ...status() }); return true; }
        json(res, 200, { ok: true, ...status() }); return true;
      }
      if (urlPath === "/api/syslink/launch") {
        const rm = sl.room, j = sl.joined;
        if (rm && rm.phase === "started") await launch(rm.path, rm.lanIp, rm.members.size);
        else if (j && j.view?.phase === "started" && j.view.you != null) { j.launched = true; j.error = ""; await launch(j.path, j.lanIp, j.view.members.length); }
        else { json(res, 409, { error: "The room hasn't started yet." }); return true; }
        json(res, 200, { ok: true, ...status() }); return true;
      }
      if (urlPath === "/api/syslink/leave") {
        await leaveCurrent();
        json(res, 200, { ok: true, ...status() }); return true;
      }
    } catch (e) { json(res, 409, { error: e.message || "Couldn't do that." }); return true; }
    return false;
  }

  async function leaveCurrent() {
    const j = sl.joined;
    if (j && !j.closed) await peerPost(j.hostBase, "leave", { room_id: j.roomId, hub: hubId }).catch(() => {});
    if (sl.room || j) { sl.stop("left by the owner"); stopLocal(); discovery.lobbiesChanged(); }
  }

  return { handle, lobby: () => sl.lobby(hostName), sl };
}
