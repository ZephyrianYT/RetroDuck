"""Dolphin (GameCube / Wii).

Facts used here (dolphin-emu/dolphin master, Source/Core/Core/Config/MainSettings.cpp and UICommon.cpp):
  * -C System.Section.Key=Value sets a setting for this run only (command-line layer, never saved):
      Dolphin.Interface.ConfirmStop (default True)       -> False: no "stop emulation?" question
      Dolphin.Analytics.PermissionAsked (default False)  -> True: no analytics question on first start
      Dolphin.Analytics.Enabled                           -> False
      Dolphin.AutoUpdate.UpdateTrack                      -> "" (no update pop-up)
      Dolphin.Display.Fullscreen                          -> True (not for headless games)
      Dolphin.Core.SIDevice<n> (6 = standard GameCube controller, 0 = none) -> one port per seat in the lobby
  * User folder: portable.txt next to Dolphin.exe -> <exe>\\User; else HKCU\\Software\\Dolphin Emulator
    LocalUserConfig=1 -> <exe>\\User, UserConfigPath; else Documents\\Dolphin Emulator when it exists; else
    %APPDATA%\\Dolphin Emulator (Dolphin 2407+ default). -u <folder> overrides (GBA screens mode uses its own).
  * Config/GCPadNew.ini sections [GCPad1]..[GCPad4]; XInput device "XInput/<n>/Gamepad", control names
    `Button A`, `Shoulder R`, `Trigger L`, `Pad N`, `Left Y+` (+Y = up) as in apps.write_gba_controls.
Wii Remotes are not mapped automatically (pointer, extensions and sideways play differ per game).
"""
from __future__ import annotations

import os
from pathlib import Path

from .base import hub_bios, Check, Change, Detection, EmulatorAdapter, LaunchContext, Plan, WIN, documents_dir, ini_render, winreg_value

GC_STANDARD = 6


def gcpad_ini(players: int = 4) -> str:
    q = lambda n: f"`{n}`"
    sec = {}
    for i in range(4):
        sec[f"GCPad{i + 1}"] = {
            "Device": f"XInput/{i}/Gamepad",
            "Buttons/A": q("Button A"), "Buttons/B": q("Button B"), "Buttons/X": q("Button X"), "Buttons/Y": q("Button Y"),
            "Buttons/Z": q("Shoulder R"), "Buttons/Start": q("Start"),
            "Main Stick/Up": q("Left Y+"), "Main Stick/Down": q("Left Y-"), "Main Stick/Left": q("Left X-"), "Main Stick/Right": q("Left X+"),
            "Main Stick/Dead Zone": "10.0",
            "C-Stick/Up": q("Right Y+"), "C-Stick/Down": q("Right Y-"), "C-Stick/Left": q("Right X-"), "C-Stick/Right": q("Right X+"),
            "C-Stick/Dead Zone": "10.0",
            "Triggers/L": q("Trigger L"), "Triggers/R": q("Trigger R"),
            "Triggers/L-Analog": q("Trigger L"), "Triggers/R-Analog": q("Trigger R"),
            "D-Pad/Up": q("Pad N"), "D-Pad/Down": q("Pad S"), "D-Pad/Left": q("Pad W"), "D-Pad/Right": q("Pad E"),
            "Rumble/Motor": f"{q('Motor L')} | {q('Motor R')}",
        }
    return ini_render(sec)


class DolphinAdapter(EmulatorAdapter):
    VERSION = 1
    id = "dolphin"
    systems = ("gc", "wii")

    def user_dir(self) -> Path | None:
        exe = self.exe()
        if not exe:
            return None
        exe = Path(exe)
        if (exe.parent / "portable.txt").is_file():
            return exe.parent / "User"
        if WIN:
            if winreg_value("HKCU", r"Software\Dolphin Emulator", "LocalUserConfig") in (1, "1"):
                return exe.parent / "User"
            custom = winreg_value("HKCU", r"Software\Dolphin Emulator", "UserConfigPath")
            if custom:
                return Path(os.path.expandvars(str(custom)))
            docs = documents_dir() / "Dolphin Emulator"
            if docs.is_dir():
                return docs
            return Path(os.environ.get("APPDATA", "")) / "Dolphin Emulator"
        xdg = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
        return Path(xdg) / "dolphin-emu"

    def config_dir(self) -> Path | None:
        u = self.user_dir()
        if u is None:
            return None
        # Linux keeps Config in XDG_CONFIG_HOME/dolphin-emu directly; Windows in <User>/Config.
        return u if not WIN and u.name == "dolphin-emu" else u / "Config"

    def detect(self, game=None) -> Detection:
        exe = self.exe()
        if not exe:
            return Detection(False)
        cfg = self.config_dir()
        return Detection(True, str(exe), str(self.user_dir() or ""), "",
                         first_boot_done=bool(cfg and (cfg / "Dolphin.ini").is_file()))

    # 🕹 Triforce (Sega / Namco / Nintendo arcade board): the catalog's "dolphintri" entry is this same Dolphin with
    # "triforce": true. Needs Dolphin 2512-395 or newer (its Sys folder then has triforcetdb-en.txt). Dolphin attaches
    # the Triforce baseboard to port 1 by itself unless a setting overrides it, so no SIDevice arguments here.
    # segaboot.gcm (the board's firmware, for the test menu) goes in <User>/Triforce/.
    @property
    def triforce(self) -> bool:
        return bool(self.entry.get("triforce"))

    def triforce_ready(self) -> bool:
        exe = self.exe()
        return bool(exe and (Path(exe).parent / "Sys" / "triforcetdb-en.txt").is_file())

    def segaboot(self):
        """(where Dolphin reads it, a copy in roms/bios to use or None)"""
        u = self.user_dir()
        dst = u / "Triforce" / "segaboot.gcm" if u else None
        return dst, hub_bios(("segaboot.gcm",), ("triforce", "dolphin", "gamecube", "gc"))

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        # Dolphin runs fine without its first start: the settings it needs come from the command line.
        checks = [c for c in checks if c.id != "firstboot"]
        if self.triforce and self.exe():
            ok = self.triforce_ready()
            checks.append(Check("triforce", "Dolphin with Triforce support", "ok" if ok else "missing",
                                "Your Dolphin can run Triforce games." if ok else
                                "This Dolphin is too old for Triforce: it needs Dolphin 2512-395 or newer.",
                                "" if ok else "Update it: open Dolphin by itself, then Help > Check for Updates (pick the Dev track), "
                                "or put a new Dolphin from dolphin-emu.org/download in the emulators/dolphin folder. Then press Check again.",
                                blocking=not ok))
            dst, src = self.segaboot()
            if dst and dst.is_file():
                checks.append(Check("segaboot", "Triforce firmware (segaboot.gcm)", "ok", str(dst)))
            elif src:
                checks.append(Check("segaboot", "Triforce firmware (segaboot.gcm)", "warn",
                                    f"Found in the hub's BIOS folder: it is copied to Dolphin's Triforce folder when the game starts.",
                                    ""))
            else:
                checks.append(Check("segaboot", "Triforce firmware (segaboot.gcm)", "manual",
                                    "Not found: games still start, but the cabinet's test menu (Test button) needs it.",
                                    "Put your own segaboot.gcm in roms/bios/triforce/ (or roms/bios/dolphin/). RetroDuck copies it "
                                    "into Dolphin's User/Triforce folder."))
        u = self.user_dir()
        if u:
            ipl = [u / "GC" / r / "IPL.bin" for r in ("USA", "EUR", "JAP")]
            have = [p for p in ipl if p.is_file()]
            checks.append(Check("ipl", "GameCube BIOS (IPL.bin)", "ok" if have else "manual",
                                str(have[0]) if have else "Not found: optional, Dolphin boots games without it (HLE).",
                                "" if have else "Only for the GameCube start-up animation: put your own IPL.bin in User/GC/<region>/."))
            nand = u / "Wii" / "title"
            checks.append(Check("nand", "Wii system storage (NAND)", "ok" if nand.is_dir() else "manual",
                                str(nand) if nand.is_dir() else "Not set up: optional, Wii games run without a system menu.",
                                "" if nand.is_dir() else "Only for Wii channels/system menu: Tools > Perform Online System Update in Dolphin."))
        return checks

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if self.triforce:
            dst, src = self.segaboot()
            if dst and src:
                p.changes.append(Change("copy", "segaboot.gcm", "Triforce firmware from the hub's BIOS folder into Dolphin's Triforce folder (only if none is there)",
                                        path=str(dst), value=str(src)))
        for k, v, why in (("Interface.ConfirmStop", "False", "No 'stop emulation?' question (the stream closes cleanly)"),
                          ("Interface.UsePanicHandlers", "False", "No blocking error pop-ups nobody can see (headless)"),
                          ("Analytics.PermissionAsked", "True", "No analytics question on first start"),
                          ("Analytics.Enabled", "False", "Analytics off"),
                          ("AutoUpdate.UpdateTrack", "", "No update pop-up")):
            if k == "Interface.UsePanicHandlers" and not ctx.headless:
                continue
            p.add_arg("-C", f"Dolphin.{k}={v}", why=why + " (this run only)")
        if not ctx.headless and not ctx.gba:
            p.add_arg("-C", "Dolphin.Display.Fullscreen=True", why="Fullscreen (this run only)")
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.gba:
            p.notes.append("GBA screens mode uses its own controls (RetroDuck's GBA.ini).")
            return p
        if self.triforce:
            # No SIDevice / serial port arguments: they would stop Dolphin from attaching the Triforce baseboard.
            p.notes.append("Triforce: Dolphin attaches the arcade board by itself. The game's controls come from GameCube "
                           "pad 1 (wheel = left stick, accelerate = R, brake = L; Mario Kart item = A, F-Zero boost = Y).")
            p.manual.append("Triforce coin / test / service buttons: in Dolphin, Options > Configuration > Triforce > "
                            "Controllers > Configure, once. Stuck on a check or error screen at boot? Some games wait for cabinet "
                            "hardware (seat motor, camera, cabinet link): see docs/TRIFORCE.md.")
        else:
            for i in range(4):
                p.add_arg("-C", f"Dolphin.Core.SIDevice{i}={GC_STANDARD if i < ctx.players else 0}",
                          why=f"GameCube port {i + 1}: {'controller' if i < ctx.players else 'empty'} (this run only)")
        cfg = self.config_dir()
        if cfg:
            p.changes.append(Change("file", "GCPadNew.ini", "GameCube port n = Xbox pad n (XInput n-1), with deadzones and rumble",
                                    path=str(cfg / "GCPadNew.ini"), content=gcpad_ini()))
        if not self.triforce:
            p.manual.append("Wii games: Wii Remotes aren't mapped automatically. For Wii lobbies, set Controllers > Wii Remote n "
                            "to 'Emulated' with XInput/n-1 once (or use a game that supports the Classic Controller).")
        return p

    def provision_network(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.mode == "stream":
            p.notes.append("Streamed lobby: no Dolphin netplay needed. GBA netplay (every player on their own PC) uses "
                           "the 🗡️ Dolphin netplay button, which sets traversal (no port forwarding) and the host code.")
        else:
            p.add_arg("-C", "Dolphin.NetPlay.TraversalChoice=traversal", why="NetPlay through Dolphin's traversal server (no port forwarding)")
            p.manual.append("Dolphin has no command line to host or join NetPlay: press Host or Join in Tools > Start NetPlay.")
        return p
