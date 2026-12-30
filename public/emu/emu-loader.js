// 🦆 RetroDuck emu-loader: fetches game files for the browser emulator. No DOM, no emulator calls.
// - Streams the body (response.body.getReader()) so the page gets real byte progress.
// - Checks the HTTP status, the Content-Type and the first bytes before anything reaches the emulator, so a
//   404 / login / error page is never booted as a "ROM".
// - Every download belongs to a launch (AbortController): leaving the lobby or the page cancels it at once.
// - A download that gets no bytes for STALL_MS is cancelled as "stalled".
// Cores are cached by EmulatorJS itself (IndexedDB), so they aren't stored a second time here.
(() => {
  "use strict";
  const STALL_MS = 30000;

  class LoadError extends Error {
    constructor(code, message) { super(message); this.name = "LoadError"; this.code = code; }
  }

  const has = (b, sig, at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
  const ascii = s => [...s].map(c => c.charCodeAt(0));
  const ARCHIVES = [ascii("PK\x03\x04"), ascii("PK\x05\x06"), [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], ascii("Rar!"), [0x1f, 0x8b]];
  const N64 = [[0x80, 0x37, 0x12, 0x40], [0x37, 0x80, 0x40, 0x12], [0x40, 0x12, 0x37, 0x80]];
  // Only formats whose header is always there. Everything else is accepted unless it is clearly a web page.
  const MAGIC = {
    zip: [ascii("PK\x03\x04"), ascii("PK\x05\x06")],
    "7z": [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
    rar: [ascii("Rar!")],
    gz: [[0x1f, 0x8b]],
    chd: [ascii("MComprHD")],
    nes: [ascii("NES\x1a")],
    fds: [ascii("FDS\x1a"), ascii("\x01*NINTENDO-HVC*")],
    z64: N64, n64: N64, v64: N64,
  };

  function extOf(name) {
    const m = /\.([a-z0-9]{1,5})$/i.exec(String(name || "").split(/[?#]/)[0]);
    return m ? m[1].toLowerCase() : "";
  }

  // null = looks fine, else a LoadError saying why not.
  function sniff(bytes, { name = "", contentType = "" } = {}) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    if (!b.length) return new LoadError("empty", "The game file is empty.");
    const ct = String(contentType).toLowerCase();
    if (/^text\/html|^application\/(json|xhtml)/.test(ct)) return new LoadError("html", "The hub sent a web page instead of the game file.");
    let i = 0;
    if (has(b, [0xef, 0xbb, 0xbf])) i = 3;
    while (i < b.length && i < 64 && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
    const head = String.fromCharCode(...b.subarray(i, i + 15)).toLowerCase();
    if (head.startsWith("<!doctype html") || head.startsWith("<html")) return new LoadError("html", "The hub sent a web page instead of the game file.");
    const want = MAGIC[extOf(name)];
    // An archive is fine under any name: the server zips .cue/.gdi sets, and EmulatorJS unpacks by content.
    if (want && !want.some(sig => has(b, sig)) && !ARCHIVES.some(sig => has(b, sig)))
      return new LoadError("bad-rom", `This doesn't look like a .${extOf(name)} file (its first bytes are wrong).`);
    return null;
  }

  // The first 64 bytes across however many chunks they arrived in.
  function headOf(chunks) {
    const out = new Uint8Array(64);
    let n = 0;
    for (const c of chunks) { const take = Math.min(c.length, 64 - n); out.set(c.subarray(0, take), n); n += take; if (n >= 64) break; }
    return out.subarray(0, n);
  }

  function httpError(status, text) {
    if (status === 403) return new LoadError("http", "You don't have access to this game.");
    if (status === 404) return new LoadError("http", text && text.length < 120 ? text : "The hub couldn't find that game file.");
    if (status === 413) return new LoadError("http", text && text.length < 160 ? text : "That game is too large to send.");
    return new LoadError("http", `The hub answered ${status} for the game file.`);
  }

  // One launch = one AbortController + the blob URLs it made. abort() cancels downloads and frees them.
  const launches = new Set();
  function newLaunch() {
    const ac = new AbortController();
    const urls = new Set();
    const launch = {
      signal: ac.signal,
      get aborted() { return ac.signal.aborted; },
      objectUrl(blob) { const u = URL.createObjectURL(blob); urls.add(u); return u; },
      release() { for (const u of urls) { try { URL.revokeObjectURL(u); } catch {} } urls.clear(); },
      abort(reason = "aborted") {
        if (!ac.signal.aborted) ac.abort(new LoadError("aborted", reason));
        launch.release();
        launches.delete(launch);
      },
    };
    launches.add(launch);
    return launch;
  }
  function abortAll(reason) { for (const l of [...launches]) l.abort(reason); }
  if (typeof addEventListener === "function") addEventListener("pagehide", () => abortAll("page closed"));

  // Stream url into a Blob. onProgress({loaded, total, pct}) per chunk. Rejects with a LoadError.
  async function fetchRom(url, { name = "", launch, onProgress, fetchImpl = globalThis.fetch, stallMs = STALL_MS } = {}) {
    const signal = launch?.signal;
    const ac = new AbortController();
    const stop = () => ac.abort(signal?.reason || new LoadError("aborted", "Cancelled."));
    if (signal?.aborted) throw signal.reason || new LoadError("aborted", "Cancelled.");
    signal?.addEventListener("abort", stop, { once: true });
    let stall = 0, stalled = false;
    const arm = () => { clearTimeout(stall); stall = setTimeout(() => { stalled = true; ac.abort(new LoadError("stalled", "The download stopped (no data for 30 seconds).")); }, stallMs); };
    const fail = e => {
      if (stalled) return new LoadError("stalled", "The download stopped (no data for 30 seconds).");
      if (signal?.aborted) return signal.reason instanceof LoadError ? signal.reason : new LoadError("aborted", "Cancelled.");
      return e instanceof LoadError ? e : new LoadError("http", `Couldn't download the game (${e?.message || e}).`);
    };
    try {
      arm();
      let res;
      try { res = await fetchImpl(url, { signal: ac.signal, cache: "no-store", credentials: "same-origin" }); }
      catch (e) { throw fail(e); }
      if (!res.ok) {
        let text = "";
        try { if (/^text\/plain/i.test(res.headers.get("content-type") || "")) text = (await res.text()).trim(); } catch {}
        throw httpError(res.status, text);
      }
      const contentType = res.headers.get("content-type") || "";
      const total = Number(res.headers.get("content-length")) || 0;
      const chunks = [];
      let loaded = 0, checked = false;
      const report = () => onProgress?.({ loaded, total, pct: total ? Math.min(100, loaded / total * 100) : 0 });
      report();
      const reader = res.body?.getReader?.();
      if (!reader) {                       // very old browsers: no streaming, one progress step
        const buf = new Uint8Array(await res.arrayBuffer());
        chunks.push(buf); loaded = buf.length;
      } else {
        // Cancel the reader ourselves on abort/stall: a read that is already waiting would otherwise wait forever on
        // some servers. A cancelled read ends as "done", so check the signal after each one.
        const cancel = () => { reader.cancel().catch(() => {}); };
        ac.signal.addEventListener("abort", cancel, { once: true });
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (ac.signal.aborted) throw ac.signal.reason;
            if (done) break;
            arm();
            chunks.push(value); loaded += value.length;
            if (!checked && loaded >= 64) {
              // Check the first bytes as soon as they arrive: a wrong file is refused before the rest downloads.
              const bad = sniff(headOf(chunks), { name, contentType });
              if (bad) { try { await reader.cancel(); } catch {} throw bad; }
              checked = true;
            }
            report();
          }
        } catch (e) { try { await reader.cancel(); } catch {} throw fail(e); }
        finally { ac.signal.removeEventListener("abort", cancel); }
      }
      const bad = sniff(headOf(chunks), { name, contentType });
      if (bad) throw bad;
      if (total && loaded !== total) throw new LoadError("http", `The download was cut short (${loaded} of ${total} bytes).`);
      const blob = new Blob(chunks, { type: "application/octet-stream" });
      onProgress?.({ loaded, total: loaded, pct: 100 });
      return { blob, size: loaded, name };
    } finally {
      clearTimeout(stall);
      signal?.removeEventListener("abort", stop);
    }
  }

  // A ROM the player dropped in (File): same checks on its first bytes, no download.
  async function checkFile(file) {
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const bad = sniff(head, { name: file.name });
    if (bad) throw bad;
    return { blob: file, size: file.size, name: file.name };
  }

  globalThis.EmuLoader = { fetchRom, checkFile, sniff, newLaunch, abortAll, LoadError, extOf };
})();
