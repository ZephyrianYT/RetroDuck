// 🐣 Duckling node (RH_NODE=1): this PC can be adopted by a MommaDock and then run its stations on command.
//
// Only ever calls OUT to a MommaDock it heard on the LAN (no new port opens here). Before adoption it says hello to each
// MommaDock it hears and shows its 6-digit code; this PC's owner presses Accept (on /node.html) for the one whose board
// shows the same code. After adoption it only talks to that MommaDock (its key is pinned in cache/node-adoption.json) and
// only runs commands that are signed by that key, numbered higher than the last one, and on the allowlist in
// core/net/pairing.mjs. Commands run `python stations.py ...` with fixed arguments; nothing from the network is ever run.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadIdentity, isPub, fingerprint, pairCode, verify, sha256hex, helloText, pollText, cmdText, cleanArgs } from "./pairing.mjs";

const TICK_MS = 2000, MAX_CANDIDATES = 4, KEEP_DONE = 20;
const CTRL = /[\x00-\x1f\x7f<>]/g;
const clean = (v, n) => String(v ?? "").replace(CTRL, "").trim().slice(0, n);

/**
 * @param {object} o
 * @param {() => {base: string, pub: string}[]} o.mommas   MommaDocks heard on the LAN (discovery): address + public key
 * @param {(cmd: string, args: object) => Promise<{ok: boolean, out: string}>} o.run   runs one allowlisted command
 */
export function createNodeAgent({ cacheDir, name, version = "", mommas, run, log = console }) {
  const me = loadIdentity(path.join(cacheDir, "node.key"), log);
  const FILE = path.join(cacheDir, "node-adoption.json");
  const myName = clean(name, 32) || "node";
  let adoption = null;              // { md: { pub, fp, name }, at, lastId }
  try {
    const a = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (isPub(a?.md?.pub) && fingerprint(a.md.pub) === a.md.fp) adoption = { md: { pub: a.md.pub, fp: a.md.fp, name: clean(a.md.name, 32) },
      at: a.at || 0, lastId: Number.isSafeInteger(a.lastId) ? a.lastId : 0 };
  } catch { /* not adopted */ }
  // Highest command number ever run per MommaDock, kept after Forget/Leave: commands it signed for an earlier adoption
  // carry valid signatures, so without this a re-adopted node would run them again if someone replayed them.
  const SEEN = path.join(cacheDir, "node-seen.json");
  let seen = {};
  try { const s = JSON.parse(fs.readFileSync(SEEN, "utf8")); if (s && typeof s === "object") seen = s; } catch { /* none yet */ }
  const floorOf = fp => Number.isSafeInteger(seen[fp]) && seen[fp] > 0 ? seen[fp] : 0;
  const rememberFloor = () => {
    if (!adoption || adoption.lastId <= floorOf(adoption.md.fp)) return;
    seen[adoption.md.fp] = adoption.lastId;
    const keys = Object.keys(seen); if (keys.length > 16) delete seen[keys[0]];
    const tmp = `${SEEN}.${process.pid}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(seen), { mode: 0o600 }); fs.renameSync(tmp, SEEN); }
    catch (e) { log.warn(`node: could not save ${SEEN} (${e.code})`); }
  };
  if (adoption) { rememberFloor(); adoption.lastId = Math.max(adoption.lastId, floorOf(adoption.md.fp)); }
  const saveAdoption = () => {
    const tmp = `${FILE}.${process.pid}.tmp`;
    try {
      rememberFloor();
      if (!adoption) { fs.rmSync(FILE, { force: true }); return; }
      fs.writeFileSync(tmp, JSON.stringify(adoption, null, 1), { mode: 0o600 }); fs.renameSync(tmp, FILE);
    } catch (e) { log.warn(`node: could not save ${FILE} (${e.code})`); }
  };

  const talks = new Map();          // MommaDock fp -> { base, md, nonce, state, accepted, code, last, error }
  const done = new Map();           // command id -> { ok, out }: results to report (again, if an answer got lost)
  let busy = false, lastTick = 0;

  async function post(base, route, body) {
    const r = await fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000), redirect: "error" });
    let j = {}; try { j = await r.json(); } catch { /* empty */ }
    return { status: r.status, j };
  }

  async function sayHello(t, key) {
    // The MommaDock's public key comes from its LAN beacon. A beacon isn't proof of anything: that's what the 6-digit
    // code is for (it is made from this key, so a swapped key shows a different code than the real MommaDock's board).
    if (!isPub(key)) throw new Error("hello: no key");
    if (adoption && key !== adoption.md.pub) throw new Error("hello: not our MommaDock");
    const nonce = crypto.randomBytes(16).toString("hex");
    const r = await post(t.base, "/api/momma/node/hello", { v: 1, pub: me.pub, name: myName, version, nonce,
      sig: me.sign(helloText(key, me.pub, myName, nonce)) });
    if (r.status !== 200 || r.j?.md?.pub !== key) throw new Error(`hello: ${r.status}`);
    t.md = { pub: key, name: clean(r.j.md.name, 32) || "MommaDock" };
    t.code = pairCode(key, me.pub);
    t.nonce = r.j.nonce; t.state = r.j.state;
  }

  async function pollOnce(t) {
    const results = [...done.entries()].map(([id, r]) => ({ id, ok: r.ok, out: r.out }));
    const payload = { accepted: !!(t.accepted || adoption), results };
    const body = { pub: me.pub, nonce: t.nonce, ...payload, sig: me.sign(pollText(t.md.pub, me.pub, t.nonce, sha256hex(JSON.stringify(payload)))) };
    const r = await post(t.base, "/api/momma/node/poll", body);
    if (r.status === 404) {                         // the MommaDock forgot us
      // Our owner's Accept was for that adoption only: being adopted again needs a new Accept here (and a new code check).
      t.nonce = null; t.state = "unknown"; t.accepted = false;
      if (adoption && adoption.md.pub === t.md.pub) {
        log.log(`node: MommaDock "${adoption.md.name}" no longer knows this node; it can be adopted again.`);
        adoption = null; saveAdoption(); done.clear();
      }
      return;
    }
    if (r.status !== 200) { t.nonce = null; return; }   // 409: say hello again next time
    t.nonce = r.j.nonce; t.state = r.j.state;
    for (const res of results) done.delete(res.id);    // delivered
    if (r.j.state === "adopted" && !adoption && t.accepted) {
      const fp = fingerprint(t.md.pub);
      adoption = { md: { pub: t.md.pub, fp, name: t.md.name }, at: Date.now(), lastId: floorOf(fp) };
      saveAdoption();
      for (const k of [...talks.keys()]) if (k !== adoption.md.fp) talks.delete(k);
      log.log(`node: adopted by MommaDock "${t.md.name}"`);
    }
    if (adoption && adoption.md.pub === t.md.pub && Array.isArray(r.j.commands)) await runCommands(r.j.commands.slice(0, 20));
  }

  async function runCommands(list) {
    for (const c of list) {
      const id = Number(c?.id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (id <= adoption.lastId) {                     // already ran it; report the result again if we still have it
        if (!done.has(id)) done.set(id, { ok: false, out: "Already handled." });
        continue;
      }
      const args = cleanArgs(String(c.cmd), c.args);
      const argsJson = JSON.stringify(c.args);
      // Signed by our MommaDock, for this node, with these exact arguments; and the arguments are what we'd allow anyway.
      if (!args || JSON.stringify(args) !== argsJson || !verify(adoption.md.pub, cmdText(adoption.md.pub, me.pub, id, c.cmd, argsJson), c.sig)) {
        log.warn(`node: refused command ${id} (${clean(c.cmd, 30)}): not signed by our MommaDock or not allowed`);
        continue;                                       // not acked: a forged command just sits there
      }
      adoption.lastId = id; saveAdoption();            // before running: a crash mid-command never runs it twice
      log.log(`node: running ${c.cmd} (${id}) from MommaDock "${adoption.md.name}"`);
      let res;
      try { res = await run(c.cmd, args); } catch (e) { res = { ok: false, out: String(e?.message || e) }; }
      done.set(id, { ok: !!res?.ok, out: clean(String(res?.out ?? ""), 2000) });
      while (done.size > KEEP_DONE) done.delete(done.keys().next().value);
    }
  }

  async function tick() {
    if (busy) return;
    busy = true; lastTick = Date.now();
    try {
      const heard = (mommas() || []).filter(m => isPub(m.pub) && /^https?:\/\/[0-9.]+(:\d+)?$/.test(m.base))
        .map(m => ({ ...m, fp: fingerprint(m.pub) }));
      const wanted = adoption ? heard.filter(m => m.fp === adoption.md.fp).slice(0, 1) : heard.slice(0, MAX_CANDIDATES);
      for (const m of wanted) {
        let t = talks.get(m.fp);
        if (!t) talks.set(m.fp, t = { base: m.base, md: null, nonce: null, state: "new", accepted: false, code: null, last: 0, error: "" });
        t.base = m.base;
        try {
          if (!t.nonce) await sayHello(t, m.pub);
          await pollOnce(t);
          t.last = Date.now(); t.error = "";
        } catch (e) { t.error = String(e?.message || e).slice(0, 120); t.nonce = null; }
      }
      for (const [fp, t] of talks) if (!heard.some(m => m.fp === fp) && Date.now() - t.last > 60e3) talks.delete(fp);
    } finally { busy = false; }
  }
  setInterval(tick, TICK_MS).unref();
  setTimeout(tick, 500).unref();

  // ---------------------------------------------------------------- this PC's owner (/node.html)
  function state() {
    const now = Date.now();
    const cand = [...talks.entries()].filter(([fp]) => !adoption || fp === adoption.md.fp).map(([fp, t]) => ({
      fp, name: t.md?.name || "MommaDock", address: t.base, code: t.code, state: t.state, accepted: t.accepted,
      online: now - t.last < 10e3, error: t.error }));
    return { name: myName, id: me.fp, adopted: adoption ? { name: adoption.md.name, fp: adoption.md.fp, at: adoption.at,
      online: cand.some(c => c.fp === adoption.md.fp && c.online) } : null, mommas: cand, running: now - lastTick < 10e3 };
  }
  function accept(fp) {
    const t = talks.get(String(fp));
    if (!t || !t.code) return { status: 404, body: { error: "That MommaDock isn't answering. Wait a few seconds and try again." } };
    if (adoption) return { status: 409, body: { error: "This node is already adopted. Leave that MommaDock first." } };
    t.accepted = true;
    return { status: 200, body: { ok: true } };
  }
  function leave() {
    if (adoption) log.log(`node: left MommaDock "${adoption.md.name}"`);
    adoption = null; saveAdoption(); talks.clear(); done.clear();
    return { status: 200, body: { ok: true } };
  }
  log.log(`node: duckling node "${myName}" (${me.fp}), looking for a MommaDock on this network`);
  return { id: me.fp, state, accept, leave };
}
