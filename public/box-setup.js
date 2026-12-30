// 🦆 RetroDuckOS first-run wizard (/box-setup.html): the TV box opens this page first. Setup done -> straight to Big
// Screen. Otherwise: Welcome -> Internet (Wi-Fi, skipped when a cable already works) -> Controllers -> Your name ->
// Done (makes the account in this browser, signs in, marks setup done on the hub, opens Big Screen).
// Input: gamepad (standard mapping), TV remote (arrows/Enter/Escape from the IR keymap) or a keyboard. The Wi-Fi and
// controller steps are the Box settings panel (big-box.js) limited to one tab. Server text goes in with textContent.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const Box = window.RDBox, Accounts = window.RH?.Accounts;

  const STEPS = ["Welcome", "Internet", "Controllers", "Your name", "Done"];
  let step = 0, acts = [], ai = 0, inPanel = false, st = null, name = "";

  function steps() {
    $("bs-steps").replaceChildren(...STEPS.map((s, i) => el("li", i < step ? "done" : i === step ? "on" : "", s)));
  }
  function screen(title, text, buttons) {
    inPanel = false; $("big-box").hidden = true;
    $("bs-title").textContent = title; $("bs-text").textContent = text;
    acts = buttons; ai = 0; drawActs(); steps(); help();
  }
  function drawActs() {
    $("bs-acts").replaceChildren(...acts.map((a, i) => {
      const b = el("button", "big-act" + (a.primary ? " primary" : "") + (i === ai ? " on" : ""), a.label);
      b.type = "button"; b.tabIndex = -1; b.addEventListener("click", () => { ai = i; a.run(); }); return b;
    }));
  }
  function help() {
    const parts = inPanel ? Box.help() : [["◀ ▶", "Choose"], ["A", "OK"], ...(step > 0 ? [["B", "Back"]] : [])];
    $("big-help").replaceChildren(...parts.map(([k, t]) => { const s = el("span"); s.append(el("b", "", k), document.createTextNode(t)); return s; }));
  }
  const online = () => (st?.net || []).some(n => n.state === "connected");

  // ---------------------------------------------------------------- steps
  async function go(n) {
    step = Math.max(0, Math.min(STEPS.length - 1, n));
    try { st = await Box.status(); } catch {}
    if (step === 0) return screen("Welcome to RetroDuck", "Let's get your box ready: internet, controllers and your player name. It takes about a minute.",
      [{ label: "Start", primary: true, run: () => go(1) }]);
    if (step === 1) {
      if (online() && (st.net || []).some(n => n.type === "ethernet" && n.state === "connected"))
        return screen("You're online", "The network cable works. You can still set up Wi-Fi if you'll move the box later.",
          [{ label: "Next", primary: true, run: () => go(2) }, { label: "Set up Wi-Fi", run: () => panel("wifi") }]);
      return panel("wifi");
    }
    if (step === 2) return panel("pads");
    if (step === 3) return askName();
    if (step === 4) return finish();
  }
  function panel(tab) {
    inPanel = true; steps();
    Box.open(() => { inPanel = false; go(step); }, {
      only: tab,
      title: tab === "wifi" ? "📶 Connect to the internet" : "🎮 Pair your controllers",
      nextLabel: tab === "wifi" ? "➡ Next" : "➡ Next (you can pair more later in Start > Box settings)",
      onNext: () => { Box.close(); go(step + 1); },
      onBack: () => { Box.close(); go(step - 1); },
    });
    help();
  }
  async function askName() {
    // An account already in this browser (setup run again): keep it.
    let have = null; try { const id = Accounts?.current(); if (id) have = await Accounts.get(id); } catch {}
    if (have) return screen("Welcome back", `You're signed in as ${have.name}.`,
      [{ label: "Keep this name", primary: true, run: () => { name = ""; go(4); } }, { label: "New player", run: () => typeName() }]);
    typeName();
  }
  function typeName() {
    inPanel = true; steps();
    Box.typeText({ heading: "🦆 What should friends call you?", title: "Your player name (friends see it in lobbies)", value: name, min: 1, max: 20,
      tooShort: "Type a name first.",
      done: v => { name = v; Box.close(); go(4); },
      cancel: () => { Box.close(); go(3 - 1); } });
    help();
  }
  async function finish() {
    screen("Almost done…", "Making your player account on this box.", []);
    try {
      if (name) { const acct = await Accounts.create(name); await Accounts.signIn(acct); }
      await Box.api("setup", { done: true });
      screen("All set!", `${name ? "Hi " + name + "! " : ""}Put games on the box from a computer (Start > Box settings > Storage shows how), or join friends' lobbies.`,
        [{ label: "Let's play", primary: true, run: () => location.replace("/big.html") }]);
    } catch (e) {
      screen("That didn't work", (e && e.message) || "Something went wrong.", [{ label: "Try again", primary: true, run: () => go(4) }, { label: "Back", run: () => go(3) }]);
    }
  }

  // ---------------------------------------------------------------- input (same verbs as Big Screen)
  function act(v) {
    if (inPanel) { Box.act(v); help(); return; }
    if (v === "left" || v === "up") ai = (ai - 1 + acts.length) % Math.max(1, acts.length);
    else if (v === "right" || v === "down") ai = (ai + 1) % Math.max(1, acts.length);
    else if (v === "a" || v === "start") return acts[ai]?.run();
    else if (v === "b" && step > 0) return go(step === 2 && online() ? 1 : step - 1);
    drawActs();
  }
  document.addEventListener("keydown", e => {
    const map = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "a", " ": "a", Escape: "b", Backspace: "b",
      q: "lb", e: "rb", "/": "y", m: "start", x: "x" };
    const v = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!v) return;
    e.preventDefault(); act(v);
  });
  const BTN = { 0: "a", 1: "b", 2: "x", 3: "y", 4: "lb", 5: "rb", 9: "start", 12: "up", 13: "down", 14: "left", 15: "right" };
  const held = {};
  (function poll(t) {
    const now = {};
    for (const p of navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : []) {
      p.buttons.forEach((b, i) => { if (BTN[i] && (b.pressed || b.value > .5)) now[BTN[i]] = true; });
      const x = p.axes[0] || 0, y = p.axes[1] || 0;
      if (y < -.6) now.up = true; if (y > .6) now.down = true; if (x < -.6) now.left = true; if (x > .6) now.right = true;
    }
    for (const v of Object.keys(now)) {
      const h = held[v];
      if (!h) { held[v] = { next: t + 350 }; if (!document.hidden) act(v); }
      else if (["up", "down", "left", "right"].includes(v) && t >= h.next) { h.next = t + 90; act(v); }
    }
    for (const v of Object.keys(held)) if (!now[v]) delete held[v];
    requestAnimationFrame(poll);
  })(0);

  // ---------------------------------------------------------------- start
  (async () => {
    try { st = await Box.status(); } catch { st = null; }
    if (!st?.enabled) return location.replace("/big.html");       // not a RetroDuck box: nothing to set up
    if (st.setupDone && !/[?&]again=1/.test(location.search)) return location.replace("/big.html");
    go(0);
  })();
})();
