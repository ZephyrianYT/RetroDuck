// Xbox 360 System Link rooms across hubs (2-4 PCs, each running its own Xenia with its own copy of the game).
//
// RetroDuck normally STREAMS one emulator to everyone. System Link games are different: each player needs their own
// console, so every PC runs its own Xenia Canary (netplay build) and the game finds the others by broadcast on the
// shared network. The hubs only arrange it:
//
//   1. Host hub: the owner picks an Xbox 360 game and the network to use (LAN or a virtual LAN such as Radmin VPN /
//      ZeroTier). The room is advertised in the LAN beacon (core/net/discovery.mjs) with the game's identity, and can
//      also be joined by typing the host hub's address (virtual LANs often don't carry the beacon's multicast).
//   2. Member hub: finds its own copy of the game (same title ID; core/library/x360id.mjs), sends its identity and its
//      address on the shared network to the host hub (POST /api/syslink/peer/claim), gets a seat P2-P4 and polls the
//      room (GET /api/syslink/peer/room) every 2 s.
//   3. Everyone presses Ready. The host's Start needs 2-4 ready hubs; a different game (title ID) can't take a seat,
//      a different release / build / title update is shown as a warning and needs "Start anyway".
//   4. Start: the host hub launches its Xenia; each ready member hub sees "started" on its next poll and launches its
//      own (Xenia --network_mode=1 --network_interface={adapter of that address}, core/runner/adapters/xenia.py).
//      In the game, P1 (the room host) creates the System Link session and the others join it from the game's own
//      System Link menu. Xenia has no command to create or join a session: that part is in the game.
//
// Nothing here relays game traffic: Xenia talks to Xenia directly. The room is plain bookkeeping on the host hub.
import crypto from "node:crypto";
import { compareIdentity, cleanIdentity } from "../library/x360id.mjs";

export const MIN_PLAYERS = 2, MAX_PLAYERS = 4;
const SEAT_TTL = 30e3;          // a member hub that stopped polling for 30 s loses its seat (before Start)
const IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const cleanName = v => String(v || "").replace(/[\x00-\x1f<>]/g, "").trim().slice(0, 20) || "Player";
const cleanHub = v => String(v || "").replace(/[^a-f0-9]/g, "").slice(0, 32);

export function createSyslink({ hubId, log = console }) {
  let room = null;     // hosting: { roomId, game, identity, lanIp, phase, startedAt, members: Map(hub -> member) }
  let joined = null;   // member: { roomId, hostBase, hostIp, game, path, identity, lanIp, slot, view, launched, fails }

  // ---------------------------------------------------------------- host side
  function host({ game, path, identity, lanIp, name }) {
    room = { roomId: "X" + crypto.randomBytes(4).toString("hex").toUpperCase(), game, path, identity, lanIp, phase: "lobby",
      startedAt: 0, members: new Map([[hubId, { slot: 0, name: cleanName(name), lanIp, ip: lanIp, ready: false, identity,
        match: { level: "ok", diffs: [] }, at: Date.now(), host: true }]]) };
    joined = null;
    log.log(`syslink: hosting "${game}" (${identity.titleId}) on ${lanIp} as room ${room.roomId}`);
    return room;
  }
  function stop(why = "closed") {
    if (room) log.log(`syslink: room ${room.roomId} ${why}`);
    if (joined) log.log(`syslink: left room ${joined.roomId} (${why})`);
    room = null; joined = null;
  }
  function prune() {
    if (!room || room.phase !== "lobby") return;
    for (const [k, m] of room.members) if (!m.host && Date.now() - m.at > SEAT_TTL) { room.members.delete(k); log.log(`syslink: ${m.name} timed out`); }
  }
  // Start rule: 2-4 ready hubs, the host one of them, nobody ready with a different game.
  function startCheck() {
    if (!room) return { ok: false, why: "No room." };
    prune();
    const ready = [...room.members.values()].filter(m => m.ready);
    if (!room.members.get(hubId)?.ready) return { ok: false, why: "Press Ready on this hub first." };
    if (ready.length < MIN_PLAYERS) return { ok: false, why: `Needs at least ${MIN_PLAYERS} ready hubs (${ready.length} now).` };
    if (ready.length > MAX_PLAYERS) return { ok: false, why: `At most ${MAX_PLAYERS} hubs.` };
    if (ready.some(m => m.match.level === "block")) return { ok: false, why: "A ready hub has a different game." };
    const warn = ready.filter(m => m.match.level === "warn");
    return { ok: true, warn: warn.map(m => `P${m.slot + 1} ${m.name}: ${m.match.diffs.join(" ")}`) };
  }
  function view(forHub = hubId) {
    if (!room) return null;
    prune();
    const sc = startCheck();
    return {
      roomId: room.roomId, game: room.game, identity: room.identity, phase: room.phase, startedAt: room.startedAt,
      hostIp: room.lanIp, you: room.members.get(forHub)?.slot ?? null,
      members: [...room.members.values()].sort((a, b) => a.slot - b.slot).map(m => ({ slot: m.slot, name: m.name, lanIp: m.lanIp,
        ready: m.ready, host: !!m.host, match: m.match, identity: m.identity, playing: !!m.playing })),
      canStart: sc.ok, startWhy: sc.ok ? "" : sc.why, warnings: sc.warn || [],
    };
  }
  // Another hub asks for a seat. ip = where its request came from (the address we saw), lan_ip = what it says it uses.
  function claim(body, ip) {
    if (!room) return { status: 404, error: "No System Link room is open here." };
    if (String(body?.room_id || "") !== room.roomId) return { status: 404, error: "That System Link room has closed." };
    const hub = cleanHub(body.hub);
    if (!hub || hub === hubId) return { status: 400, error: "Bad request" };
    const identity = cleanIdentity(body.identity);
    const match = compareIdentity(room.identity, identity);
    if (match.level === "block") return { status: 409, error: match.diffs.join(" ") };
    prune();
    let m = room.members.get(hub);
    if (!m) {
      if (room.phase !== "lobby") return { status: 409, error: "This room has already started." };
      const used = new Set([...room.members.values()].map(x => x.slot));
      let slot = -1;
      for (let s = 1; s < MAX_PLAYERS; s++) if (!used.has(s)) { slot = s; break; }
      if (slot < 0) return { status: 409, error: `The room is full (${MAX_PLAYERS} hubs).` };
      m = { slot, ready: false, at: 0 };
      room.members.set(hub, m);
      log.log(`syslink: ${cleanName(body.name)} (${ip}) took P${slot + 1}${match.level === "warn" ? " (warning: " + match.diffs.join(" ") + ")" : ""}`);
    }
    Object.assign(m, { name: cleanName(body.name), ip, lanIp: IP4.test(String(body.lan_ip || "")) ? String(body.lan_ip) : ip,
      identity, match, at: Date.now() });
    return { status: 200, room: view(hub) };
  }
  function peerRoom(q) {
    if (!room || String(q.room_id || "") !== room.roomId) return { status: 404, error: "That System Link room has closed." };
    const m = room.members.get(cleanHub(q.hub));
    if (!m) return { status: 404, error: "You don't have a seat in this room any more." };
    m.at = Date.now();
    if (typeof q.playing === "boolean") m.playing = q.playing;
    return { status: 200, room: view(cleanHub(q.hub)) };
  }
  function peerReady(body) {
    const r = peerRoom(body);
    if (r.status !== 200) return r;
    const m = room.members.get(cleanHub(body.hub));
    if (room.phase !== "lobby") return { status: 409, error: "The room has already started." };
    m.ready = !!body.ready;
    return { status: 200, room: view(cleanHub(body.hub)) };
  }
  function peerLeave(body) {
    if (!room || String(body?.room_id || "") !== room.roomId) return { status: 200 };
    const hub = cleanHub(body.hub);
    const m = hub && hub !== hubId && room.members.get(hub);
    if (m) { room.members.delete(hub); log.log(`syslink: ${m.name} left`); }
    return { status: 200 };
  }
  function setHostReady(ready) {
    if (!room || room.phase !== "lobby") return false;
    room.members.get(hubId).ready = !!ready;
    return true;
  }
  function start(force) {
    const sc = startCheck();
    if (!sc.ok) return { ok: false, error: sc.why };
    if (sc.warn.length && !force) return { ok: false, warn: sc.warn, error: "Some hubs have a different release, build or title update." };
    room.phase = "started"; room.startedAt = Date.now();
    for (const [k, m] of room.members) if (!m.ready) room.members.delete(k);     // not ready = not in this match
    log.log(`syslink: room ${room.roomId} started with ${room.members.size} hubs`);
    return { ok: true };
  }
  // Our room in the discovery schema (LAN beacon only).
  function lobby(hostName) {
    if (!room) return null;
    const ms = [...room.members.values()];
    return { lobby_id: room.roomId, host_name: hostName, emulator_core: "native:xenia", game_title: room.game, current_players: ms.length,
      max_players: MAX_PLAYERS, system: "xbox360", locked: false, phase: room.phase === "lobby" ? "lobby" : "playing", mode: "syslink",
      syslink: { title_id: room.identity.titleId, media_id: room.identity.mediaId || "", version: room.identity.version || "",
        ready: ms.filter(m => m.ready).length } };
  }
  // Short public summary for "join by address" (virtual LANs without the multicast beacon).
  function info() {
    if (!room) return null;
    return { room_id: room.roomId, game: room.game, title_id: room.identity.titleId, phase: room.phase, players: room.members.size, max: MAX_PLAYERS };
  }

  // ---------------------------------------------------------------- member side
  function setJoined(j) { joined = { ...j, launched: false, fails: 0 }; room = null; }

  return { host, stop, claim, peerRoom, peerReady, peerLeave, setHostReady, start, view, lobby, info, setJoined, startCheck,
    get room() { return room; }, get joined() { return joined; } };
}
