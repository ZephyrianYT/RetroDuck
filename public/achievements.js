// RetroAchievements support, per console and per emulator: can this game earn achievements here, and if not, why
// and where it could. Shared by the page (Host a game, the library, the 🏆 panel). Sources (checked 2026-11-20):
//   docs.retroachievements.org/general/emulator-support-and-issues.html   (supported emulators per console)
//   docs.retroachievements.org/developer-docs/unsupported-emulators-and-cores.html
//   docs.retroachievements.org/general/hardcore-compliance-requirements.html (approved clients, unique user agent)
//   docs.retroachievements.org/developer-docs/game-identification.html     (how each console's ROM is hashed)
//   github.com/EmulatorJS/EmulatorJS/issues/589 + /1016 (EmulatorJS: RetroAchievements "not planned")
// Rules RetroDuck keeps: only an emulator RetroAchievements approves may award unlocks, and the player signs in
// INSIDE that emulator (it trades the password for a token itself). The hub never asks for, stores or forwards an
// RA password, never fakes or relays an unlock, and only reads progress with each player's own Web API key.
(function (g) {
  "use strict";
  const RA_DOCS = "https://docs.retroachievements.org/general/emulator-support-and-issues.html";
  const RA_DL = "https://retroachievements.org/download.php";
  const RETROARCH = "https://www.retroarch.com/?page=platforms";

  // Emulators with RetroAchievements built in (checked in the installed builds: their exe contains the RA client).
  // login: where the player signs in. min: oldest version RA accepts. level ok | warn.
  const EMU = {
    pcsx2: { level: "ok", label: "PCSX2", login: "PCSX2 > Settings > Achievements > Login", hardcore: "Hardcore Mode in the same page" },
    ppsspp: { level: "ok", label: "PPSSPP", login: "PPSSPP > Settings > Tools > RetroAchievements > Log in", hardcore: "Hardcore mode (on by default)" },
    dolphin: { level: "ok", label: "Dolphin", login: "Dolphin > Tools > Achievements > Settings > Log in",
      hardcore: "Hardcore Mode in the same page", min: "GameCube: 2407-68 or newer; Wii: 2603a (2603-81 nightly) or newer",
      note: "RetroAchievements asks Dolphin players to turn off Config > General > Enable Dual Core." },
    flycast: { level: "ok", label: "Flycast", login: "Flycast > Settings > Achievements > Login", hardcore: "Hardcore Mode in the same page" },
  };
  // Emulators RetroDuck runs that have NO RetroAchievements client, and the approved alternative.
  const NO_EMU = {
    melonds: "Desktop melonDS has no RetroAchievements (only melonDS Android and the melonDS libretro core do).",
    vbam: "VBA-M on its own has no RetroAchievements (RAVBA, and VBA-M / mGBA / Gambatte inside RetroArch, do).",
    project64: "Mainline Project64 has no RetroAchievements (RAProject64 and Luna's Project64 do).",
    azahar: "RetroAchievements moved the 3DS to its unsupported consoles: no 3DS emulator can earn achievements.",
    cemu: "RetroAchievements has no Wii U achievements.", ryujinx: "RetroAchievements has no Switch achievements.",
    eden: "RetroAchievements has no Switch achievements.", rpcs3: "RetroAchievements has no PS3 achievements.",
    xenia: "RetroAchievements has no Xbox 360 achievements.", xemu: "RetroAchievements has no original Xbox achievements.",
    teknoparrot: "RetroAchievements has no achievements for these PC-based arcade games.",
    android: "RetroAchievements has no Android achievements.",
  };
  // User-added emulators (emulators/apps.json) recognised by their program name as RetroAchievements clients.
  const RA_EXE = [
    [/^retroarch/i, "RetroArch"], [/^ralibretro/i, "RALibretro"], [/^ra(p64|project64)/i, "RAProject64"], [/^ravba/i, "RAVBA"],
    [/^rasnes9x/i, "RASnes9x"], [/^ranes/i, "RANes"], [/^rameka/i, "RAMeka"], [/^duckstation/i, "DuckStation"],
    [/^emuhawk/i, "BizHawk"], [/^pcsx2/i, "PCSX2"], [/^ppsspp/i, "PPSSPP"], [/^dolphin/i, "Dolphin"], [/^flycast/i, "Flycast"],
  ];

  // RetroDuck console -> RetroAchievements coverage. covered: RA has sets. alt: approved emulators for it.
  // hash: what RA identifies the game by (game-identification.html). hubHash: RetroDuck can check that hash itself.
  const W = "MD5 of the whole ROM file", AR = "RetroArch (cores RA approves) or RALibretro";
  const C = {
    nes: { alt: `RANes, ${AR} (Mesen, FCEUmm)`, hash: "MD5 of the ROM without its 16-byte iNES header", hubHash: true },
    snes: { alt: `RASnes9x, ${AR} (Snes9x current, not 2002/2005/2010)`, hash: "MD5 of the ROM without a 512-byte copier header", hubHash: true },
    n64: { alt: `RAProject64, Luna's Project64, ${AR} (Mupen64Plus-Next, ParaLLEl N64)`, hash: "MD5 of the big-endian (.z64) byte order", hubHash: true },
    n64native: { alt: `RAProject64, Luna's Project64, ${AR} (Mupen64Plus-Next)`, hash: "MD5 of the big-endian (.z64) byte order", hubHash: true },
    gb: { alt: `RAVBA, ${AR} (Gambatte, mGBA)`, hash: W, hubHash: true },
    gbc: { alt: `RAVBA, ${AR} (Gambatte, mGBA)`, hash: W, hubHash: true },
    gba: { alt: `RAVBA, ${AR} (mGBA, VBA-M)`, hash: W, hubHash: true },
    gbalink: { alt: `RAVBA, ${AR} (mGBA, VBA-M)`, hash: W, hubHash: true },
    nds: { alt: `${AR} (melonDS DS), melonDS Android`, hash: "header + boot code + icon/title block (rcheevos DS method)" },
    ndsnative: { alt: `${AR} (melonDS DS), melonDS Android`, hash: "header + boot code + icon/title block (rcheevos DS method)" },
    psx: { alt: `DuckStation, ${AR} (Beetle PSX HW)`, hash: "the disc's boot executable named in SYSTEM.CNF" },
    ps2: { hash: "the disc's boot executable named in SYSTEM.CNF (BOOT2)" },
    psp: { alt: "PPSSPP (the PSP (PPSSPP) console in RetroDuck)", hash: "PARAMS.SFO + EBOOT.BIN" },
    pspnative: { hash: "PARAMS.SFO + EBOOT.BIN" },
    gc: { hash: "the disc's apploader + main executable (DOL)" },
    wii: { hash: "Dolphin identifies the disc itself" },
    dreamcast: { hash: "the disc's first 512 bytes + boot executable" },
    naomi: { hash: "MD5 of the romset's file name (like arcade)" },
    arcade: { alt: `${AR} (FBNeo)`, hash: "MD5 of the romset's file name, e.g. galaga.zip -> \"galaga\"", hubHash: true },
    segaMD: { alt: `${AR} (Genesis Plus GX, PicoDrive)`, hash: W, hubHash: true },
    segaMS: { alt: `RAMeka, ${AR} (Genesis Plus GX)`, hash: W, hubHash: true },
    segaGG: { alt: `RAMeka, ${AR} (Genesis Plus GX)`, hash: W, hubHash: true },
    sega32x: { alt: `${AR} (PicoDrive)`, hash: W, hubHash: true },
    segaCD: { alt: `${AR} (Genesis Plus GX)`, hash: "the disc's first 512 bytes (track 1)" },
    segaSaturn: { alt: `${AR} (Beetle Saturn), Yaba Sanshiro (Android)`, hash: "the disc's first 512 bytes (track 1)" },
    atari2600: { alt: `${AR} (Stella)`, hash: W, hubHash: true },
    atari7800: { alt: `${AR} (ProSystem)`, hash: "MD5 of the ROM without its 128-byte header", hubHash: true },
    lynx: { alt: `${AR} (Handy, Beetle Lynx)`, hash: "MD5 of the ROM without its 64-byte header", hubHash: true },
    jaguar: { alt: `${AR} (Virtual Jaguar)`, hash: W, hubHash: true },
    pce: { alt: `${AR} (Beetle PCE)`, hash: "MD5 of the HuCard ROM without a 512-byte header (CD games: boot sectors)", hubHash: true },
    ngp: { alt: `${AR} (Beetle NeoPop)`, hash: W, hubHash: true },
    ws: { alt: `${AR} (Beetle Cygne)`, hash: W, hubHash: true },
    vb: { alt: `${AR} (Beetle VB)`, hash: W, hubHash: true },
    coleco: { alt: `RAMeka, ${AR} (blueMSX, Gearcoleco)`, hash: W, hubHash: true },
    n3ds: { covered: false }, wiiu: { covered: false }, switch: { covered: false }, ps3: { covered: false },
    xbox360: { covered: false }, xbox: { covered: false }, teknoparrot: { covered: false }, pc: { covered: false }, android: { covered: false },
  };

  const BROWSER_WHY = "EmulatorJS (the browser emulator) has no RetroAchievements client: its maintainers marked it \"not planned\" "
    + "(EmulatorJS issue #589), and RetroAchievements only credits approved emulators that identify themselves with their own user agent. "
    + "RetroDuck won't fake that.";
  const STREAM_NOTE = "Unlocks go to the RetroAchievements account signed in to the emulator on the host's PC. Guests in a streamed lobby play on the host's copy, so they don't earn them.";

  // support(system, { native, emulator, exe }) -> { level: ok|warn|no, icon, short, why, how, hash, hubHash, login, links }
  //   native: the game runs in a native emulator (else EmulatorJS in the browser).
  //   emulator: the emulator id the hub would start; exe: its program file name (for user-added RA builds).
  function support(system, o = {}) {
    if (o.native && !o.emulator) o = { ...o, emulator: DEFAULT_EMU[system] };
    const c = C[system] || {};
    const links = [{ href: RA_DOCS, label: "Supported emulators (RetroAchievements docs)" }];
    const base = { hash: c.hash || "", hubHash: !!c.hubHash, links };
    if (c.covered === false) return { ...base, level: "no", icon: "✖", short: "Achievements: ✖ not possible",
      why: (o.emulator && NO_EMU[o.emulator]) || "RetroAchievements has no achievements for this console.", how: "" };
    if (!o.native) {
      const how = c.alt ? `Play it on this PC in ${c.alt}${system === "psp" ? "" : ", added as an emulator for this console"}. Sign in inside that emulator.` : "";
      return { ...base, level: "no", icon: "✖", short: "Achievements: ✖ not in the browser", why: BROWSER_WHY, how,
        links: [...links, { href: RA_DL, label: "Official RetroAchievements emulators" }, { href: RETROARCH, label: "RetroArch downloads" }] };
    }
    const exe = String(o.exe || "").replace(/^.*[\\/]/, "");
    const known = EMU[o.emulator];
    // raBuild: the hub found RetroAchievements' integration next to the program (apps.py ra_build), e.g. Luna's
    // Project64, which is still called Project64.exe like mainline Project64 (that one has no achievements).
    const byExe = !known && (RA_EXE.find(([re]) => re.test(exe)) || (o.raBuild ? [null, o.raBuild] : null) || (o.raClient ? [null, "its RetroAchievements emulator"] : null));
    if (known || byExe) {
      const e = known || { level: "ok", label: byExe[1], login: /project64/i.test(byExe[1])
        ? `${byExe[1]} > RetroAchievements menu > Login` : `${byExe[1]}'s own achievements / RetroAchievements menu` };
      const warn = e.min && (system === "wii" || system === "gc");
      return { ...base, level: warn ? "warn" : "ok", icon: warn ? "⚠" : "✔",
        short: warn ? `Achievements: ⚠ works in ${e.label} ${system === "wii" ? "2603a" : "2407-68"} or newer` : `Achievements: ✔ works in ${e.label}`,
        why: [e.min ? `Needs ${e.min}.` : "", e.note || "", STREAM_NOTE].filter(Boolean).join(" "),
        how: `Sign in inside the emulator: ${e.login}. ${e.hardcore ? e.hardcore + " keeps them on the hardcore leaderboard (no save-state loading, rewind, slow motion or cheats)." : ""}`.trim(),
        login: e.login, emulatorLabel: e.label };
    }
    return { ...base, level: "no", icon: "✖", short: "Achievements: ✖ not in this emulator",
      why: NO_EMU[o.emulator] || "This emulator has no RetroAchievements client.",
      how: c.alt ? `RetroAchievements-approved for this console: ${c.alt}. Add one as an emulator (RetroDuck window > Consoles > Add) and pick it for this console.` : "",
      links: [...links, { href: RA_DL, label: "Official RetroAchievements emulators" }] };
  }

  // The emulator core/runner/catalog.json starts for each native console (used when the page can't ask the hub
  // which one is installed: guests, or before the owner's native status has loaded).
  const DEFAULT_EMU = { ps2: "pcsx2", gc: "dolphin", wii: "dolphin", ps3: "rpcs3", xbox360: "xenia", wiiu: "cemu", switch: "ryujinx",
    xbox: "xemu", n3ds: "azahar", gbalink: "vbam", ndsnative: "melonds", pspnative: "ppsspp", dreamcast: "flycast",
    n64native: "project64", android: "android", naomi: "flycast", teknoparrot: "teknoparrot" };

  g.RHAchievements = { support, DEFAULT_EMU, EMU, NO_EMU, CONSOLES: C, BROWSER_WHY, STREAM_NOTE, RA_DOCS, RA_DL };
  if (typeof window !== "undefined") window.RH = Object.assign(window.RH || {}, { Achievements: g.RHAchievements });
})(typeof window !== "undefined" ? window : globalThis);
