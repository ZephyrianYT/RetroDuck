// 🩹 More patch formats for the Patcher (romhack.mjs has IPS, BPS, UPS, PPF):
//   xdelta / VCDIFF (RFC 3284 + xdelta3's Adler-32 window checksum; no secondary compression),
//   APS (N64 "APS10" and GBA "APS1"), BSDiff ("BSDIFF40", bzip2 blocks; a small bzip2 decoder is below),
//   Archipelago patch files (.ap*: a zip with archipelago.json + a bsdiff4 delta).
// Everything is plain JavaScript on Buffers: no dependencies, nothing downloaded.
import zlib from "node:zlib";
import { crc32, PatchError } from "./romhack.mjs";

const E = msg => new PatchError(msg);

// ---------------------------------------------------------------- hashes / format sniffing
export function adler32(buf, start = 0, end = buf.length) {
  let a = 1, b = 0;
  for (let i = start; i < end;) {
    const n = Math.min(end, i + 3800);
    for (; i < n; i++) { a += buf[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** The format of a patch file from its first bytes (null = unknown). */
export function sniffFormat(p) {
  const s = p.toString("latin1", 0, 8);
  if (s.startsWith("PATCH")) return "ips";
  if (s.startsWith("BPS1")) return "bps";
  if (s.startsWith("UPS1")) return "ups";
  if (/^PPF[123]0/.test(s)) return "ppf";
  if (s.startsWith("APS10")) return "aps";
  if (s.startsWith("APS1")) return "apsgba";
  if (s === "BSDIFF40") return "bsdiff";
  if (p[0] === 0xd6 && p[1] === 0xc3 && p[2] === 0xc4) return "xdelta";
  if (p[0] === 0x50 && p[1] === 0x4b && p[2] === 3 && p[3] === 4) return "zip";
  return null;
}

// ---------------------------------------------------------------- xdelta / VCDIFF
// Default code table (RFC 3284 section 5.6): [type1, size1, mode1, type2, size2, mode2]; 0 NOOP 1 ADD 2 RUN 3 COPY.
const CODE_TABLE = (() => {
  const t = [[2, 0, 0, 0, 0, 0]];
  for (let s = 0; s <= 17; s++) t.push([1, s, 0, 0, 0, 0]);
  for (let m = 0; m <= 8; m++) { t.push([3, 0, m, 0, 0, 0]); for (let s = 4; s <= 18; s++) t.push([3, s, m, 0, 0, 0]); }
  for (let m = 0; m <= 5; m++) for (let a = 1; a <= 4; a++) for (let c = 4; c <= 6; c++) t.push([1, a, 0, 3, c, m]);
  for (let m = 6; m <= 8; m++) for (let a = 1; a <= 4; a++) t.push([1, a, 0, 3, 4, m]);
  for (let m = 0; m <= 8; m++) t.push([3, 4, m, 1, 1, 0]);
  return t;
})();

function vInt(p, st, end = p.length) {
  let v = 0;
  for (let n = 0; n < 9; n++) {
    if (st.i >= end) throw E("The xdelta patch is cut short.");
    const b = p[st.i++];
    v = v * 128 + (b & 0x7f);
    if (!(b & 0x80)) return v;
  }
  throw E("The xdelta patch is damaged (number too long).");
}

export function applyXDelta(src, p) {
  if (!(p[0] === 0xd6 && p[1] === 0xc3 && p[2] === 0xc4)) throw E("Not an xdelta / VCDIFF patch.");
  const st = { i: 5 }, hdr = p[4];
  if (hdr & 0x01) throw E("This xdelta patch uses secondary compression (made with xdelta3 -S). Re-make it with -S none, or use RomPatcher/xdelta3.");
  if (hdr & 0x02) throw E("This xdelta patch uses a custom code table, which isn't supported.");
  if (hdr & 0x04) { const n = vInt(p, st); st.i += n; }                      // xdelta3 app header (file names)
  const parts = [];
  let total = 0;
  while (st.i < p.length) {
    const win = p[st.i++];
    let segLen = 0, segPos = 0, seg = null;
    if (win & 0x03) {
      segLen = vInt(p, st); segPos = vInt(p, st);
      if (win & 0x01) {
        if (segPos + segLen > src.length) throw E("This ROM is too small for the patch (wrong ROM or version?).");
        seg = src.subarray(segPos, segPos + segLen);
      } else {
        const done = Buffer.concat(parts, total);
        if (segPos + segLen > done.length) throw E("The xdelta patch is damaged (target window).");
        seg = done.subarray(segPos, segPos + segLen);
      }
    }
    vInt(p, st);                                                            // delta encoding length
    const tLen = vInt(p, st), dInd = p[st.i++];
    if (dInd) throw E("This xdelta patch uses secondary compression (made with xdelta3 -S). Re-make it with -S none.");
    const dataLen = vInt(p, st), instLen = vInt(p, st), addrLen = vInt(p, st);
    let sum = null;
    if (win & 0x04) { sum = p.readUInt32BE(st.i); st.i += 4; }
    const dataEnd = st.i + dataLen, instEnd = dataEnd + instLen, addrEnd = instEnd + addrLen;
    if (addrEnd > p.length) throw E("The xdelta patch is cut short.");
    const d = { i: st.i }, ins = { i: dataEnd }, ad = { i: instEnd };
    const out = Buffer.alloc(tLen);
    const near = [0, 0, 0, 0], same = new Array(768).fill(0);
    let nextSlot = 0, o = 0;
    const addr = (mode) => {
      const here = segLen + o;
      let a;
      if (mode === 0) a = vInt(p, ad, addrEnd);
      else if (mode === 1) a = here - vInt(p, ad, addrEnd);
      else if (mode < 6) a = near[mode - 2] + vInt(p, ad, addrEnd);
      else { if (ad.i >= addrEnd) throw E("The xdelta patch is cut short."); a = same[(mode - 6) * 256 + p[ad.i++]]; }
      near[nextSlot] = a; nextSlot = (nextSlot + 1) % 4; same[a % 768] = a;
      return a;
    };
    const run = (type, size, mode) => {
      if (type === 0) return;
      if (size === 0) size = vInt(p, ins, instEnd);
      if (o + size > tLen) throw E("The xdelta patch writes past the end of a window.");
      if (type === 1) { if (d.i + size > dataEnd) throw E("The xdelta patch is cut short."); p.copy(out, o, d.i, d.i + size); d.i += size; o += size; }
      else if (type === 2) { if (d.i >= dataEnd) throw E("The xdelta patch is cut short."); out.fill(p[d.i++], o, o + size); o += size; }
      else {
        const a = addr(mode);
        if (a < segLen) {
          if (!seg) throw E("The xdelta patch is damaged (copy without a source).");
          const n = Math.min(size, segLen - a);
          seg.copy(out, o, a, a + n); o += n;
          for (let k = n, t = 0; k < size; k++, t++) out[o++] = out[t];   // runs on into the target window
        } else {
          let t = a - segLen;
          if (t >= o) throw E("The xdelta patch is damaged (copy address).");
          for (let k = 0; k < size; k++) out[o++] = out[t++];
        }
      }
    };
    while (ins.i < instEnd) {
      const c = CODE_TABLE[p[ins.i++]];
      run(c[0], c[1], c[2]); run(c[3], c[4], c[5]);
    }
    if (o !== tLen) throw E("The xdelta patch is damaged (window size).");
    if (sum != null && adler32(out) !== sum) throw E("The patched ROM didn't come out right (xdelta checksum): this is probably not the ROM the patch was made for.");
    parts.push(out); total += tLen;
    st.i = addrEnd;
  }
  return Buffer.concat(parts, total);
}

// ---------------------------------------------------------------- APS (N64 and GBA)
export function applyAPSN64(rom, p) {
  if (p.toString("latin1", 0, 5) !== "APS10") throw E("Not an N64 APS patch.");
  const type = p[5];
  let i = 7 + 50;
  if (type === 1) {
    // N64 header check: cart id (ROM 0x3C, 3 bytes) and CRCs (0x10, 8 bytes), in .z64 order.
    const cart = p.subarray(i + 1, i + 4), crc = p.subarray(i + 4, i + 12);
    if (rom.length >= 0x40 && (!cart.equals(rom.subarray(0x3c, 0x3f)) || !crc.equals(rom.subarray(0x10, 0x18))))
      throw E("This ROM isn't the one the patch was made for (N64 header doesn't match).");
    i += 1 + 3 + 8 + 5;
  }
  const size = p.readUInt32LE(i); i += 4;
  const out = Buffer.alloc(size); rom.copy(out, 0, 0, Math.min(rom.length, size));
  while (i < p.length) {
    if (i + 5 > p.length) throw E("The APS patch is cut short.");
    const off = p.readUInt32LE(i), n = p[i + 4]; i += 5;
    if (n) { if (i + n > p.length || off + n > size) throw E("The APS patch is damaged."); p.copy(out, off, i, i + n); i += n; }
    else { const v = p[i], len = p[i + 1]; i += 2; if (off + len > size) throw E("The APS patch is damaged."); out.fill(v, off, off + len); }
  }
  return out;
}
const crc16 = (buf, start, end) => {        // CRC-16/CCITT-FALSE (what the GBA APS tool stores)
  let c = 0xffff;
  for (let i = start; i < end; i++) { c ^= (buf[i] || 0) << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
  return c;
};
export function applyAPSGBA(rom, p) {
  if (p.toString("latin1", 0, 4) !== "APS1") throw E("Not a GBA APS patch.");
  const srcSize = p.readUInt32LE(4), tgtSize = p.readUInt32LE(8);
  if (srcSize !== rom.length) throw E("This ROM isn't the one the patch was made for (size).");
  const out = Buffer.alloc(tgtSize); rom.copy(out, 0, 0, Math.min(rom.length, tgtSize));
  let i = 12, checked = 0, bad = 0;
  while (i < p.length) {
    if (i + 8 + 0x10000 > p.length) throw E("The APS patch is cut short.");
    const off = p.readUInt32LE(i), srcCrc = p.readUInt16LE(i + 4); i += 8;
    if (checked < 4) { checked++; if (crc16(rom, off, Math.min(off + 0x10000, rom.length)) !== srcCrc) bad++; }
    for (let k = 0; k < 0x10000 && off + k < tgtSize; k++) out[off + k] = (rom[off + k] || 0) ^ p[i + k];
    i += 0x10000;
  }
  if (checked && bad === checked) throw E("This ROM isn't the one the patch was made for (APS block checksums).");
  return out;
}

// ---------------------------------------------------------------- bzip2 (decoder only, for BSDiff)
const BZ_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; t[i] = c >>> 0; }
  return t;
})();

export function bunzip2(buf) {
  let pos = 0, bit = 0;                     // bit reader, most significant bit first
  const bits = n => {
    let v = 0;
    while (n--) {
      if (pos >= buf.length) throw E("The patch's compressed data is cut short.");
      v = (v << 1) | ((buf[pos] >> (7 - bit)) & 1);
      if (++bit === 8) { bit = 0; pos++; }
    }
    return v >>> 0;
  };
  const chunks = [];
  let total = 0;
  for (;;) {                                // one or more streams (pbzip2 writes several)
    if (bit) { bit = 0; pos++; }
    if (pos + 4 > buf.length || buf.toString("latin1", pos, pos + 3) !== "BZh") break;
    const level = buf[pos + 3] - 48; pos += 4;
    if (level < 1 || level > 9) throw E("The patch's compressed data is damaged (bzip2 header).");
    const max = level * 100000;
    const tt = new Uint32Array(max);
    for (;;) {
      const m1 = bits(24), m2 = bits(24);
      if (m1 === 0x177245 && m2 === 0x385090) { bits(32); break; }           // end of stream (+ combined CRC)
      if (m1 !== 0x314159 || m2 !== 0x265359) throw E("The patch's compressed data is damaged (bzip2 block).");
      const blockCrc = bits(32);
      if (bits(1)) throw E("This patch uses an old randomised bzip2 block, which isn't supported.");
      const origPtr = bits(24);
      // symbols in use
      const used = [];
      const groupsUsed = bits(16);
      for (let g = 0; g < 16; g++) if (groupsUsed & (0x8000 >> g)) { const w = bits(16); for (let k = 0; k < 16; k++) if (w & (0x8000 >> k)) used.push(g * 16 + k); }
      if (!used.length) throw E("The patch's compressed data is damaged (bzip2 symbols).");
      const alpha = used.length + 2;
      const nGroups = bits(3), nSel = bits(15);
      if (nGroups < 2 || nGroups > 6 || !nSel) throw E("The patch's compressed data is damaged (bzip2 tables).");
      const mtfG = [...Array(nGroups).keys()], sel = new Uint8Array(nSel);
      for (let s = 0; s < nSel; s++) {
        let j = 0; while (bits(1)) { if (++j >= nGroups) throw E("The patch's compressed data is damaged (bzip2 selectors)."); }
        const v = mtfG[j]; mtfG.splice(j, 1); mtfG.unshift(v); sel[s] = v;
      }
      // Huffman tables (canonical: by length, then symbol)
      const tables = [];
      for (let g = 0; g < nGroups; g++) {
        const len = new Uint8Array(alpha);
        let cur = bits(5);
        for (let s = 0; s < alpha; s++) {
          for (;;) {
            if (cur < 1 || cur > 20) throw E("The patch's compressed data is damaged (bzip2 code lengths).");
            if (!bits(1)) break;
            cur += bits(1) ? -1 : 1;
          }
          len[s] = cur;
        }
        const count = new Uint32Array(22), first = new Int32Array(22), firstIdx = new Int32Array(22);
        for (const l of len) count[l]++;
        const perm = [];
        for (let l = 1; l <= 20; l++) for (let s = 0; s < alpha; s++) if (len[s] === l) perm.push(s);
        let code = 0, idx = 0;
        for (let l = 1; l <= 20; l++) { first[l] = code; firstIdx[l] = idx; code = (code + count[l]) << 1; idx += count[l]; }
        tables.push({ count, first, firstIdx, perm });
      }
      // symbols -> MTF/RLE2 -> block
      const mtf = used.slice(), counts = new Uint32Array(256);
      let n = 0, runLen = 0, runBit = 1, selIdx = 0, left = 0, tab = null;
      const flushRun = () => {
        if (!runLen) return;
        const b = mtf[0];
        if (n + runLen > max) throw E("The patch's compressed data is damaged (bzip2 block too big).");
        counts[b] += runLen; tt.fill(b, n, n + runLen); n += runLen;
        runLen = 0; runBit = 1;
      };
      for (;;) {
        if (!left) { if (selIdx >= nSel) throw E("The patch's compressed data is damaged (bzip2 selectors)."); tab = tables[sel[selIdx++]]; left = 50; }
        left--;
        let c = 0, sym = -1;
        for (let l = 1; l <= 20; l++) {
          c = (c << 1) | bits(1);
          const k = c - tab.first[l];
          if (k >= 0 && k < tab.count[l]) { sym = tab.perm[tab.firstIdx[l] + k]; break; }
        }
        if (sym < 0) throw E("The patch's compressed data is damaged (bzip2 code).");
        if (sym <= 1) { runLen += runBit << sym; runBit <<= 1; continue; }     // RUNA / RUNB
        flushRun();
        if (sym === alpha - 1) break;                                           // end of block
        const j = sym - 1, b = mtf[j];
        mtf.splice(j, 1); mtf.unshift(b);
        if (n >= max) throw E("The patch's compressed data is damaged (bzip2 block too big).");
        counts[b]++; tt[n++] = b;
      }
      if (origPtr >= n) throw E("The patch's compressed data is damaged (bzip2 origin).");
      // inverse BWT
      const cf = new Uint32Array(256);
      for (let k = 0, s = 0; k < 256; k++) { cf[k] = s; s += counts[k]; }
      for (let k = 0; k < n; k++) { const b = tt[k] & 0xff; tt[cf[b]++] |= k << 8; }
      // undo the first run-length step (4 equal bytes + a count) while reading the BWT chain
      let o = 0, tPos = tt[origPtr] >>> 8, last = -1, same = 0, crc = 0xffffffff;
      let chunk = Buffer.allocUnsafe(n + 1024), grown = [];
      for (let k = 0; k < n; k++) {
        const e = tt[tPos], b = e & 0xff; tPos = e >>> 8;
        if (same === 4) {
          for (let r = 0; r < b; r++) { if (o >= chunk.length) { grown.push(chunk.subarray(0, o)); chunk = Buffer.allocUnsafe(1 << 20); o = 0; } chunk[o++] = last; crc = ((crc << 8) ^ BZ_CRC[((crc >>> 24) ^ last) & 0xff]) >>> 0; }
          same = 0; last = -1; continue;
        }
        if (b === last) same++; else { last = b; same = 1; }
        if (o >= chunk.length) { grown.push(chunk.subarray(0, o)); chunk = Buffer.allocUnsafe(1 << 20); o = 0; }
        chunk[o++] = b; crc = ((crc << 8) ^ BZ_CRC[((crc >>> 24) ^ b) & 0xff]) >>> 0;
      }
      if (((~crc) >>> 0) !== blockCrc) throw E("The patch's compressed data is damaged (bzip2 checksum).");
      grown.push(chunk.subarray(0, o));
      for (const g of grown) { chunks.push(Buffer.from(g)); total += g.length; }
      tt.fill(0, 0, n);
    }
  }
  if (!chunks.length) throw E("The patch's compressed data is damaged (not bzip2).");
  return Buffer.concat(chunks, total);
}

// ---------------------------------------------------------------- BSDiff
const offtin = (b, i) => { const lo = b.readUInt32LE(i), hi = b.readUInt32LE(i + 4); const v = (hi & 0x7fffffff) * 4294967296 + lo; return hi & 0x80000000 ? -v : v; };
export function applyBSDiff(old, p) {
  if (p.toString("latin1", 0, 8) !== "BSDIFF40") throw E("Not a BSDiff patch.");
  const ctrlLen = offtin(p, 8), diffLen = offtin(p, 16), newSize = offtin(p, 24);
  if (ctrlLen < 0 || diffLen < 0 || newSize < 0 || 32 + ctrlLen + diffLen > p.length || newSize > 512 * 1024 * 1024) throw E("The BSDiff patch is damaged.");
  const ctrl = bunzip2(p.subarray(32, 32 + ctrlLen)), diff = bunzip2(p.subarray(32 + ctrlLen, 32 + ctrlLen + diffLen));
  const extra = 32 + ctrlLen + diffLen < p.length ? bunzip2(p.subarray(32 + ctrlLen + diffLen)) : Buffer.alloc(0);
  const out = Buffer.alloc(newSize);
  let np = 0, op = 0, ci = 0, di = 0, ei = 0;
  while (np < newSize) {
    if (ci + 24 > ctrl.length) throw E("The BSDiff patch is damaged (control data).");
    const x = offtin(ctrl, ci), y = offtin(ctrl, ci + 8), z = offtin(ctrl, ci + 16); ci += 24;
    if (x < 0 || y < 0 || np + x > newSize || di + x > diff.length) throw E("The BSDiff patch is damaged.");
    for (let k = 0; k < x; k++) { const s = op + k; out[np + k] = (diff[di + k] + (s >= 0 && s < old.length ? old[s] : 0)) & 0xff; }
    np += x; op += x; di += x;
    if (np + y > newSize || ei + y > extra.length) throw E("The BSDiff patch is damaged.");
    extra.copy(out, np, ei, ei + y); np += y; ei += y; op += z;
  }
  return out;
}

// ---------------------------------------------------------------- zip (Archipelago .ap* files)
export function readZip(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw E("That isn't a zip file.");
  const n = buf.readUInt16LE(e + 10);
  let i = buf.readUInt32LE(e + 16);
  const files = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(i) !== 0x02014b50) throw E("The zip file is damaged.");
    const method = buf.readUInt16LE(i + 10), csize = buf.readUInt32LE(i + 20), nlen = buf.readUInt16LE(i + 28), xlen = buf.readUInt16LE(i + 30), clen = buf.readUInt16LE(i + 32), lho = buf.readUInt32LE(i + 42);
    const name = buf.toString("utf8", i + 46, i + 46 + nlen);
    i += 46 + nlen + xlen + clen;
    files.set(name, () => {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28), raw = buf.subarray(start, start + csize);
      if (method === 0) return raw;
      if (method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: 512 * 1024 * 1024 });
      throw E(`The zip uses a compression method (${method}) that isn't supported.`);
    });
  }
  return files;
}

/** An Archipelago patch (.apsm, .aplttp, .apsmz3 ...): {game, delta, info}. Only the bsdiff4 step is supported. */
export function readArchipelago(buf) {
  const z = readZip(buf);
  let info = {};
  try { info = JSON.parse(z.get("archipelago.json")?.().toString("utf8") || "{}"); } catch {}
  let deltaName = z.has("delta.bsdiff4") ? "delta.bsdiff4" : null;
  if (Array.isArray(info.procedure)) {
    const other = info.procedure.filter(s => !(Array.isArray(s) && s[0] === "apply_bsdiff4"));
    if (other.length) throw E(`This Archipelago patch needs steps the hub can't do yet (${other.map(s => s?.[0]).join(", ")}). Use the Archipelago launcher for it.`);
    deltaName = info.procedure.map(s => s[1]?.[0]).find(f => z.has(f)) || deltaName;
  }
  if (!deltaName) throw E("That zip isn't an Archipelago patch (no bsdiff4 delta inside).");
  return { game: info.game || "", player: info.player_name || "", delta: z.get(deltaName)(), info };
}
