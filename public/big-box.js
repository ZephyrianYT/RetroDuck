// 📦 Box settings panel for Big Screen (RetroDuck appliances: a Linux TV box that boots into Big Screen; the hub runs
// with RD_BOX=1). Wi-Fi, Bluetooth controllers, storage and power, all with a controller: ▲▼ move, A choose, B back,
// LB/RB (or ◀ ▶ on the tab row) switch tabs, X refresh. Passwords use the on-screen keyboard below, or a real keyboard.
// big.js owns input and hands every verb here while the panel is open (window.RDBox.act). Server text goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const api = async (path, body) => {
    const r = await fetch("/api/box/" + path, body === undefined ? { headers: { "x-retro-hub": "box" }, cache: "no-store" }
      : { method: "POST", headers: { "x-retro-hub": "box", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) throw new Error(j.error || "Something went wrong (" + r.status + ").");
    return j;
  };
  const size = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + " GB" : Math.round(n / (1 << 20)) + " MB";
  const bars = s => s >= 75 ? "▂▄▆█" : s >= 50 ? "▂▄▆" : s >= 25 ? "▂▄" : "▂";

  const TABS = [["wifi", "📶 Wi-Fi"], ["pads", "🎮 Controllers"], ["storage", "💾 Storage"], ["power", "⏻ Power"]];
  let ti = 0, ri = 0, rows = [], onClose = null, opt = {}, st = null, wifi = null, pads = null, busy = "", msg = "", poll = 0, confirm = null, kb = null;

  async function available() {
    try { const j = await api("status"); st = j; return !!j.enabled; } catch { return false; }
  }

  // ---------------------------------------------------------------- panel
  // opts (first-run wizard): { only: "wifi" | "pads", title, onNext, onBack } = one tab, a "Next" row at the end, B = back.
  function open(done, opts = {}) {
    onClose = done; opt = opts; ti = opts.only ? Math.max(0, TABS.findIndex(t => t[0] === opts.only)) : 0; ri = 0; msg = ""; confirm = null; kb = null;
    $("big-box").hidden = false; setTab(ti);
  }
  function close() {
    clearInterval(poll); poll = 0; kb = null; $("big-box").hidden = true;
    const f = onClose; onClose = null; f?.();
  }
  async function refresh() {
    const tab = TABS[ti][0];
    try {
      st = await api("status");
      if (tab === "wifi") { busy = wifi ? "" : "Looking for Wi-Fi networks…"; draw(); wifi = (await api("wifi")).networks; }
      if (tab === "pads") pads = await api("bt");
      busy = "";
    } catch (e) { busy = ""; msg = "⚠ " + e.message; }
    draw();
  }
  function setTab(i) {
    if (opt.only && TABS[i % TABS.length]?.[0] !== opt.only && i !== ti) return;
    ti = (i + TABS.length) % TABS.length; ri = 0; msg = ""; confirm = null;
    clearInterval(poll); poll = 0;
    if (TABS[ti][0] === "pads") poll = setInterval(() => { if (!kb) api("bt").then(j => { pads = j; draw(); }).catch(() => {}); }, 2500);
    refresh(); draw();
  }

  function buildRows() {
    const r = baseRows();
    if (opt.onNext) r.push({ label: opt.nextLabel || "➡ Next", run: () => opt.onNext() });
    return r;
  }
  function baseRows() {
    if (opt.only === "__text") return [];
    const tab = TABS[ti][0], r = [];
    if (tab === "wifi") {
      const w = st?.net?.find(n => n.type === "wifi"), e = st?.net?.find(n => n.type === "ethernet");
      if (e) r.push({ info: true, label: "🔌 Cable: " + (e.state === "connected" ? "connected" : "not connected") });
      if (!st?.tools?.nmcli) { r.push({ info: true, label: "This box has no NetworkManager, so Wi-Fi can't be set here." }); return r; }
      r.push({ label: st.wifiOn ? "📶 Wi-Fi: on" : "📴 Wi-Fi: off", run: () => doit(st.wifiOn ? "Turning Wi-Fi off…" : "Turning Wi-Fi on…", () => api("wifi/radio", { on: !st.wifiOn }).then(() => { wifi = null; })) });
      if (st.wifiOn) {
        r.push({ label: "🔄 Look again", run: () => { wifi = null; refresh(); } });
        for (const n of wifi || []) r.push({
          label: (n.connected ? "✅ " : "") + n.ssid, side: (n.secure ? "🔒 " : "") + bars(n.signal) + (n.saved && !n.connected ? " · saved" : ""),
          run: () => n.connected ? ask(`Forget “${n.ssid}”? The box will disconnect from it.`, () => doit("Forgetting…", () => api("wifi/forget", { ssid: n.ssid }).then(() => { wifi = null; })))
            : n.secure && !n.saved ? typePassword(n.ssid)
            : doit(`Connecting to ${n.ssid}…`, () => api("wifi/connect", { ssid: n.ssid }).then(() => { wifi = null; })),
        });
        if (w?.state === "connected") r.push({ info: true, label: "Connected to " + w.conn });
      }
    } else if (tab === "pads") {
      if (!st?.tools?.bt) { r.push({ info: true, label: "This box has no Bluetooth tools (bluez)." }); return r; }
      r.push({ label: pads?.scanning ? "🔍 Searching… (put your controller in pairing mode)" : "🔍 Search for controllers",
        run: () => doit("", () => api("bt/scan", { seconds: 60 }).then(() => api("bt")).then(j => { pads = j; })) });
      const list = pads?.devices || [];
      if (!list.length) r.push({ info: true, label: "No controllers yet. Choose Search, then hold the controller's pairing button." });
      for (const d of list) r.push({
        label: (d.connected ? "🟢 " : d.paired ? "⚪ " : "🆕 ") + (d.name || d.mac), side: d.connected ? "connected" : d.paired ? "paired" : "pair",
        run: () => d.connected ? choose(d.name, [["Disconnect", () => doit("Disconnecting…", () => api("bt/disconnect", { mac: d.mac }))], ["Forget", () => doit("Forgetting…", () => api("bt/remove", { mac: d.mac }))]])
          : d.paired ? choose(d.name, [["Connect", () => doit("Connecting…", () => api("bt/pair", { mac: d.mac }))], ["Forget", () => doit("Forgetting…", () => api("bt/remove", { mac: d.mac }))]])
          : doit(`Pairing ${d.name}…`, () => api("bt/pair", { mac: d.mac }).then(j => { msg = j.connected ? "✅ Paired and connected." : "Paired. Press a button on it to connect."; })),
      });
      r.push({ info: true, label: "Pairing mode: Xbox = hold the small pair button on top · PlayStation = hold Share/Create + PS · Switch Pro = sync button · 8BitDo = see its manual." });
    } else if (tab === "storage") {
      const ip = st?.addrs?.[0]?.ip;
      if (st?.storage) r.push({ info: true, label: `💾 ${size(st.storage.free)} free of ${size(st.storage.total)} (the bar shows what's used)`, meter: 1 - st.storage.free / st.storage.total });
      if (ip) {
        r.push({ info: true, label: `🖥 Windows: open File Explorer and type  \\\\${ip}\\${st.share}` });
        r.push({ info: true, label: `🍎 Mac / Linux: smb://${ip}/${st.share}` });
        r.push({ info: true, label: "Put games in a folder named after the console (e.g. snes, n64, gba), then Start > Reload the library." });
        r.push({ info: true, label: `👥 Friends on this network play at  http://${ip}:${st.port}` });
      } else r.push({ info: true, label: "Not on a network yet: set up Wi-Fi or plug in a cable." });
      r.push({ label: "🔄 Refresh", run: () => refresh() });
    } else {
      r.push({ label: "🔁 Restart the box", run: () => ask("Restart the box now?", () => doit("Restarting…", () => api("power", { action: "reboot" }))) });
      r.push({ label: "⏻ Turn the box off", run: () => ask("Turn the box off now? Unplug it only after the screen goes dark.", () => doit("Turning off…", () => api("power", { action: "poweroff" }))) });
    }
    return r;
  }
  async function doit(note, fn) {
    busy = note; msg = ""; confirm = null; draw();
    try { await fn(); if (!msg) msg = note ? "✅ Done." : ""; } catch (e) { msg = "⚠ " + e.message; }
    busy = ""; await refresh();
  }
  function ask(text, yes) { confirm = { text, opts: [["Yes", yes], ["No", () => { confirm = null; draw(); }]], ci: 1 }; draw(); }
  function choose(text, opts) { confirm = { text, opts: [...opts, ["Cancel", () => { confirm = null; draw(); }]], ci: 0 }; draw(); }

  function draw() {
    const box = $("big-box-in"); if (!box) return;
    rows = buildRows(); const pick = rows.map((r, i) => i).filter(i => !rows[i].info);
    if (!pick.includes(ri)) ri = pick[0] ?? 0;
    const tabs = el("div", "bb-tabs");
    TABS.forEach(([, t], i) => { const b = el("button", "bb-tab" + (i === ti ? " on" : ""), t); b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => setTab(i)); tabs.append(b); });
    const list = el("div", "bb-rows");
    rows.forEach((r, i) => {
      const b = el(r.info ? "div" : "button", "bb-row" + (r.info ? " info" : "") + (i === ri && !confirm && !kb ? " on" : ""));
      if (!r.info) { b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => { ri = i; r.run(); }); }
      b.append(el("span", "bb-l", r.label)); if (r.side) b.append(el("span", "bb-s", r.side));
      if (r.meter != null) { const m = el("span", "bb-meter"); const f = el("i"); f.style.width = Math.round(r.meter * 100) + "%"; m.append(f); b.append(m); }
      list.append(b);
    });
    const parts = opt.only ? [el("h2", "", opt.title || TABS[ti][1])] : [el("h2", "", "⚙ Box settings"), tabs];
    if (busy) parts.push(el("div", "bb-busy", busy));
    if (msg) parts.push(el("div", "bb-msg", msg));
    parts.push(list);
    if (confirm) {
      const c = el("div", "bb-confirm"); c.append(el("p", "", confirm.text));
      const row = el("div", "bb-opts");
      confirm.opts.forEach(([t, f], i) => { const b = el("button", "big-act" + (i === confirm.ci ? " on" : ""), t); b.type = "button"; b.tabIndex = -1; b.addEventListener("click", f); row.append(b); });
      c.append(row); parts.push(c);
    }
    if (kb) parts.push(drawKb());
    box.replaceChildren(...parts);
    box.querySelector(".bb-row.on")?.scrollIntoView({ block: "nearest" });
  }
  function help() {
    if (kb) return [["A", "Type"], ["X", "Delete"], ["Y", "Shift"], ["Start", "Connect"], ["B", "Cancel"]];
    if (confirm) return [["◀ ▶", "Choose"], ["A", "OK"], ["B", "Cancel"]];
    return [["▲ ▼", "Move"], ["A", "Choose"], ["LB RB", "Tab"], ["X", "Refresh"], ["B", "Close"]];
  }

  // ---------------------------------------------------------------- on-screen keyboard (Wi-Fi passwords)
  const KB = {
    abc: [..."1234567890", ..."qwertyuiop", ..."asdfghjkl-", ..."zxcvbnm_.@"],
    ABC: [..."1234567890", ..."QWERTYUIOP", ..."ASDFGHJKL-", ..."ZXCVBNM_.@"],
    sym: [..."!#$%&*+=?^", ..."()[]{}<>/\\", ..."~`'\";:,|€£", ..."¥§°¿¡«»¬±·"],
  };
  const KB_END = ["⇧", "#+=", "Space", "⌫", "Show", "Done"];
  // Text entry with the on-screen keys (or a real keyboard): { title, value, min, max, secret, done(value), cancel() }.
  function typeText(o) {
    kb = { o, val: o.value || "", layer: "abc", ki: 0, show: !o.secret }; draw();
    setTimeout(() => $("bb-pw")?.focus(), 0);
  }
  function typePassword(ssid) {
    typeText({ title: `Password for “${ssid}”`, min: 8, max: 63, secret: true, tooShort: "Wi-Fi passwords are at least 8 characters.",
      done: val => doit(`Connecting to ${ssid}…`, () => api("wifi/connect", { ssid, password: val }).then(() => { wifi = null; })) });
  }
  function kbKeys() { return [...KB[kb.layer], ...KB_END]; }
  function drawKb() {
    const w = el("div", "bb-kb");
    w.append(el("p", "", kb.o.title));
    const inp = el("input", "bb-pw"); inp.id = "bb-pw"; inp.type = kb.show ? "text" : "password"; inp.value = kb.val;
    inp.autocomplete = "off"; inp.spellcheck = false; inp.setAttribute("aria-label", kb.o.title);
    inp.addEventListener("input", () => { kb.val = inp.value.slice(0, kb.o.max || 63); });
    inp.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); kbDone(); } if (e.key === "Escape") { e.preventDefault(); kbCancel(); } });
    w.append(inp);
    const g = el("div", "bb-keys");
    kbKeys().forEach((k, i) => {
      const label = k === "⇧" ? (kb.layer === "ABC" ? "⇩" : "⇧") : k === "#+=" ? (kb.layer === "sym" ? "abc" : "#+=") : k === "Show" ? (kb.show ? "Hide" : "Show") : k;
      const b = el("button", "big-key" + (k.length > 1 && k !== "⇧" && k !== "⌫" ? " wide" : "") + (i === kb.ki ? " on" : ""), label);
      b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => { kb.ki = i; kbPress(); }); g.append(b);
    });
    w.append(g);
    return w;
  }
  function kbPress() {
    const k = kbKeys()[kb.ki];
    if (k === "Done") return kbDone();
    if (k === "⇧") kb.layer = kb.layer === "ABC" ? "abc" : "ABC";
    else if (k === "#+=") kb.layer = kb.layer === "sym" ? "abc" : "sym";
    else if (k === "Show") kb.show = !kb.show;
    else if (k === "⌫") kb.val = kb.val.slice(0, -1);
    else if (kb.val.length < (kb.o.max || 63)) kb.val += k === "Space" ? " " : k;
    kb.ki = Math.min(kb.ki, kbKeys().length - 1); draw();
  }
  function kbDone() {
    const { o } = kb, val = o.secret ? kb.val : kb.val.trim();
    if (val.length < (o.min || 1)) { msg = "⚠ " + (o.tooShort || "Type a little more."); draw(); return; }
    kb = null; msg = ""; o.done(val);
  }
  function kbCancel() { const c = kb?.o.cancel; kb = null; if (c) c(); else draw(); }

  // ---------------------------------------------------------------- input from big.js
  function act(v) {
    if (kb) {
      const n = kbKeys().length, cols = 10;
      if (v === "left") kb.ki = (kb.ki - 1 + n) % n; else if (v === "right") kb.ki = (kb.ki + 1) % n;
      else if (v === "up") kb.ki = Math.max(0, kb.ki - cols); else if (v === "down") kb.ki = Math.min(n - 1, kb.ki + cols);
      else if (v === "a") return kbPress(); else if (v === "x") kb.val = kb.val.slice(0, -1);
      else if (v === "y") kb.layer = kb.layer === "ABC" ? "abc" : "ABC";
      else if (v === "start") return kbDone(); else if (v === "b") return kbCancel();
      return draw();
    }
    if (confirm) {
      const n = confirm.opts.length;
      if (v === "left" || v === "up") confirm.ci = (confirm.ci - 1 + n) % n; else if (v === "right" || v === "down") confirm.ci = (confirm.ci + 1) % n;
      else if (v === "a") return confirm.opts[confirm.ci][1](); else if (v === "b") confirm = null;
      return draw();
    }
    const pick = rows.map((r, i) => i).filter(i => !rows[i].info), at = pick.indexOf(ri);
    if (v === "up" && at > 0) ri = pick[at - 1];
    else if (v === "down" && at < pick.length - 1) ri = pick[at + 1];
    else if (!opt.only && (v === "lb" || v === "left")) return setTab(ti - 1);
    else if (!opt.only && (v === "rb" || v === "right")) return setTab(ti + 1);
    else if (v === "a") { if (!busy) rows[ri]?.run?.(); return; }
    else if (v === "x") { wifi = null; return refresh(); }
    else if (v === "b" && opt.onBack) return opt.onBack();
    else if (v === "start" && opt.onNext) return opt.onNext();
    else if (v === "b" || v === "start") return close();
    draw();
  }

  // Text entry on its own (no panel tab behind it): the wizard's name step.
  function ask4Text(o) { $("big-box").hidden = false; opt = { only: "__text", title: o.heading || "" }; rows = []; typeText(o); }
  window.RDBox = { available, open, close, act, help, typeText: ask4Text, status: () => api("status"), api, isTyping: () => !!kb };
})();
