// 🦆🐣 MommaDock <-> duckling node pairing: identities, signatures and the 6-digit pairing code.
//
// Each side has its own Ed25519 key (cache/mommadock.key on the MommaDock, cache/node.key on a node), made once and
// never sent anywhere; only the 32-byte public key ("pub", base64url) is shared. The pairing code is derived from BOTH
// public keys, so someone in the middle of the network (ARP spoofing at a LAN party) who swaps a key makes the codes on
// the two screens differ. The owner confirms on both screens (Approve on the MommaDock, Accept on the node), the same
// idea as Bluetooth "numeric comparison".
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const B64U = /^[A-Za-z0-9_-]{43}$/;
export const isPub = p => typeof p === "string" && B64U.test(p);
export const fingerprint = pub => crypto.createHash("sha256").update(String(pub)).digest("hex").slice(0, 16);
export const sha256hex = s => crypto.createHash("sha256").update(s).digest("hex");

/** 6-digit code from both public keys, order fixed (MommaDock first): "123 456". */
export function pairCode(mdPub, nodePub) {
  const h = crypto.createHash("sha256").update(`retroduck-pair\n${mdPub}\n${nodePub}`).digest();
  const n = h.readUInt32BE(0) % 1000000;
  const s = String(n).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

export function verify(pub, text, sig) {
  if (!isPub(pub) || typeof sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  try {
    const key = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pub }, format: "jwk" });
    return crypto.verify(null, Buffer.from(String(text)), key, Buffer.from(sig, "base64url"));
  } catch { return false; }
}

/** This side's key: made on first use with "wx" (two processes starting together end up with one key). */
export function loadIdentity(file, log = console) {
  let jwk = null;
  try { jwk = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* make one */ }
  if (!jwk || !isPub(jwk.x) || typeof jwk.d !== "string") {
    const made = crypto.generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ kty: "OKP", crv: "Ed25519", x: made.x, d: made.d }), { mode: 0o600, flag: "wx" });
      jwk = made;
    } catch (e) {
      if (e.code === "EEXIST") { try { jwk = JSON.parse(fs.readFileSync(file, "utf8")); } catch { jwk = null; } }
      if (!jwk) { log.warn(`pairing: could not save ${file} (${e.code}); a new key is made every start.`); jwk = made; }
    }
  }
  const priv = crypto.createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d }, format: "jwk" });
  return {
    pub: jwk.x,
    fp: fingerprint(jwk.x),
    sign: text => crypto.sign(null, Buffer.from(String(text)), priv).toString("base64url"),
  };
}

// The exact texts that get signed. Each names what it is and who it is for, so a signature can't be reused for
// anything else (another message type, another node, another MommaDock).
export const helloText = (mdPub, nodePub, name, nonce) => `retroduck-node-hello\n${mdPub}\n${nodePub}\n${name}\n${nonce}`;
export const pollText = (mdPub, nodePub, nonce, bodyHash) => `retroduck-node-poll\n${mdPub}\n${nodePub}\n${nonce}\n${bodyHash}`;
export const cmdText = (mdPub, nodePub, id, cmd, argsJson) => `retroduck-cmd\n${mdPub}\n${nodePub}\n${id}\n${cmd}\n${argsJson}`;

/** Commands a node will ever run. Anything else is refused on the node, whatever the MommaDock says. */
export const COMMANDS = {
  "stations.status": { label: "Station status" },
  "stations.start": { label: "Start stations" },
  "stations.stop": { label: "Stop stations" },
};
const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** Cleaned arguments for a command, or null when they aren't allowed. */
export function cleanArgs(cmd, args) {
  if (!COMMANDS[cmd]) return null;
  const a = args && typeof args === "object" ? args : {};
  const names = Array.isArray(a.names) ? a.names.map(String) : [];
  if (names.length > 16 || names.some(n => !NAME.test(n) || n === "main")) return null;
  if (cmd === "stations.status") return {};
  if (cmd === "stations.stop") return { names };
  return { names, windowed: a.windowed === true };
}
