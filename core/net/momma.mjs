// 🦆 MommaDock: adopts duckling nodes and sends them signed commands (see core/net/pairing.mjs for the crypto).
//
// A node (RH_NODE=1, core/net/node-agent.mjs) always calls US, never the other way round:
//   hello  "I am <pub>, named <name>"             -> it is listed as waiting, with a 6-digit code
//   poll   every 2 s, signed, with a one-time nonce -> its state, and (once adopted) the commands queued for it
// Adoption needs BOTH: the owner presses Approve here, and the node's own owner presses Accept on the node after
// checking that the two screens show the same code. Until then a node gets no commands.
// Every poll must sign the nonce from our previous answer, so a recorded request can't be replayed. Commands are signed
// with our key and numbered; the node refuses an old number, a bad signature, or anything off the allowlist.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadIdentity, isPub, fingerprint, pairCode, verify, sha256hex, helloText, pollText, cmdText, cleanArgs, COMMANDS } from "./pairing.mjs";

const MAX_PENDING = 64, MAX_NODES = 128, MAX_QUEUE = 20, KEEP_RESULTS = 8, PENDING_TTL = 10 * 60e3, ONLINE_MS = 10e3;
const CTRL = /[\x00-\x1f\x7f<>]/g;
const clean = (v, n) => String(v ?? "").replace(CTRL, "").trim().slice(0, n);

export function createMomma({ cacheDir, name = "MommaDock", log = console }) {
  const me = loadIdentity(path.join(cacheDir, "mommadock.key"), log);
  const FILE = path.join(cacheDir, "momma-nodes.json");
  const nodes = new Map();          // pub -> node
  const myName = clean(name, 32) || "MommaDock";

  // Adopted nodes (and what we still owe them) survive a restart; waiting ones don't.
  try {
    const saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
    for (const n of Array.isArray(saved?.nodes) ? saved.nodes : []) {
      if (!isPub(n.pub) || !n.adopted) continue;
      nodes.set(n.pub, { pub: n.pub, name: clean(n.name, 32) || "node", version: "", ip: "", first: n.adoptedAt || Date.now(),
        last: 0, approved: true, accepted: true, adopted: true, adoptedAt: n.adoptedAt || 0, nonce: null,
        nextId: Number.isSafeInteger(n.nextId) && n.nextId > 0 ? n.nextId : 1, queue: [], results: [] });
    }
  } catch { /* none yet */ }
  function save() {
    const out = [...nodes.values()].filter(n => n.adopted).map(n => ({ pub: n.pub, name: n.name, adopted: true, adoptedAt: n.adoptedAt, nextId: n.nextId }));
    const tmp = `${FILE}.${process.pid}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify({ v: 1, nodes: out }, null, 1), { mode: 0o600 }); fs.renameSync(tmp, FILE); }
    catch (e) { log.warn(`mommadock: could not save ${FILE} (${e.code})`); }
  }
  const stateOf = n => n.adopted ? "adopted" : n.approved ? "approved" : n.accepted ? "accepted" : "pending";
  const newNonce = () => crypto.randomBytes(16).toString("hex");
  function sweep() {
    for (const [k, n] of nodes) if (!n.adopted && Date.now() - n.last > PENDING_TTL) nodes.delete(k);
  }

  // ---------------------------------------------------------------- calls from nodes (LAN, no login)
  function hello(body, ip) {
    sweep();
    const pub = body?.pub, nm = clean(body?.name, 32), nonce = String(body?.nonce || "");
    if (!isPub(pub) || !nm || !/^[0-9a-f]{32}$/.test(nonce)) return { status: 400, body: { error: "Bad hello" } };
    if (pub === me.pub) return { status: 400, body: { error: "That is this MommaDock's own key" } };
    // The node proves it holds the key, for THIS MommaDock (a captured hello can't be sent to another one).
    if (!verify(pub, helloText(me.pub, pub, nm, nonce), body.sig)) return { status: 403, body: { error: "Bad signature" } };
    let n = nodes.get(pub);
    if (!n) {
      const pending = [...nodes.values()].filter(x => !x.adopted).length;
      if (pending >= MAX_PENDING || nodes.size >= MAX_NODES) return { status: 503, body: { error: "Too many nodes waiting" } };
      // Command numbers start at the clock, not at 1: after Forget + re-adoption every new number is higher than any
      // command signed for this node before, so the node (which remembers its highest number) refuses old ones.
      n = { pub, name: nm, version: "", ip, first: Date.now(), last: 0, approved: false, accepted: false, adopted: false, adoptedAt: 0,
        nonce: null, nextId: Date.now(), queue: [], results: [] };
      nodes.set(pub, n);
      log.log(`mommadock: node "${nm}" (${ip}) asks to be adopted, code ${pairCode(me.pub, pub)}`);
    }
    if (!n.adopted) n.name = nm;
    n.version = clean(body.version, 20).replace(/[^0-9a-z.+-]/gi, "");
    n.ip = ip; n.last = Date.now(); n.nonce = newNonce();
    return { status: 200, body: { md: { pub: me.pub, name: myName }, state: stateOf(n), nonce: n.nonce } };
  }

  function poll(body, ip) {
    const n = isPub(body?.pub) ? nodes.get(body.pub) : null;
    if (!n) return { status: 404, body: { state: "unknown" } };          // never heard of it (or forgotten): hello again
    const payload = { accepted: body.accepted === true, results: Array.isArray(body.results) ? body.results.slice(0, MAX_QUEUE) : [] };
    const ok = !!n.nonce && body.nonce === n.nonce
      && verify(n.pub, pollText(me.pub, n.pub, n.nonce, sha256hex(JSON.stringify(payload))), body.sig);
    if (!ok) return { status: 409, body: { state: "hello" } };          // stale nonce or bad signature: start over with hello
    n.nonce = newNonce(); n.last = Date.now(); n.ip = ip;
    if (payload.accepted && !n.adopted && !n.accepted) { n.accepted = true; log.log(`mommadock: node "${n.name}" accepted on its side`); }
    if (n.approved && n.accepted && !n.adopted) {
      n.adopted = true; n.adoptedAt = Date.now(); save();
      log.log(`mommadock: node "${n.name}" (${ip}) adopted`);
    }
    if (n.adopted) {
      for (const r of payload.results) {
        const id = Number(r?.id), i = n.queue.findIndex(q => q.id === id);
        if (i < 0) continue;
        const q = n.queue.splice(i, 1)[0];
        n.results.unshift({ id, cmd: q.cmd, ok: r.ok === true, out: clean(String(r.out ?? "").replace(/\r?\n/g, " ¶ "), 2000), at: Date.now() });
        n.results.length = Math.min(n.results.length, KEEP_RESULTS);
      }
    }
    const commands = n.adopted ? n.queue.map(({ id, cmd, args, sig }) => ({ id, cmd, args, sig })) : [];
    return { status: 200, body: { state: stateOf(n), nonce: n.nonce, commands } };
  }

  // ---------------------------------------------------------------- the owner's board
  function list() {
    sweep();
    const now = Date.now();
    return [...nodes.values()].sort((a, b) => a.name.localeCompare(b.name)).map(n => ({
      id: fingerprint(n.pub), name: n.name, ip: n.ip, version: n.version, state: stateOf(n),
      online: now - n.last < ONLINE_MS, seen_s: n.last ? Math.round((now - n.last) / 1000) : null,
      code: n.adopted ? null : pairCode(me.pub, n.pub),
      queued: n.queue.map(q => q.cmd), results: n.results.slice(0, 5),
    }));
  }
  const byId = id => [...nodes.values()].find(n => fingerprint(n.pub) === id);
  function approve(id) {
    const n = byId(id);
    if (!n) return { status: 404, body: { error: "No such node (it may have stopped asking)." } };
    if (!n.adopted) {
      n.approved = true;
      if (n.accepted) { n.adopted = true; n.adoptedAt = Date.now(); save(); log.log(`mommadock: node "${n.name}" adopted`); }
    }
    return { status: 200, body: { state: stateOf(n) } };
  }
  function forget(id) {
    const n = byId(id);
    if (!n) return { status: 404, body: { error: "No such node." } };
    nodes.delete(n.pub); save();
    log.log(`mommadock: node "${n.name}" forgotten`);
    return { status: 200, body: { ok: true } };
  }
  function command(id, cmd, args) {
    const n = byId(id);
    if (!n || !n.adopted) return { status: 404, body: { error: "That node isn't adopted." } };
    const a = cleanArgs(cmd, args);
    if (!a) return { status: 400, body: { error: "That command isn't allowed." } };
    if (n.queue.length >= MAX_QUEUE) return { status: 429, body: { error: "That node has too many commands waiting. Is it online?" } };
    const num = n.nextId++;
    const argsJson = JSON.stringify(a);
    n.queue.push({ id: num, cmd, args: a, sig: me.sign(cmdText(me.pub, n.pub, num, cmd, argsJson)), at: Date.now() });
    save();
    return { status: 200, body: { id: num, label: COMMANDS[cmd].label } };
  }

  log.log(`mommadock: identity ${me.fp}`);
  return { fp: me.fp, pub: me.pub, name: myName, hello, poll, list, approve, forget, command };
}
