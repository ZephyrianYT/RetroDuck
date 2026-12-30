"""shadPS4 (PlayStation 4), through its official Qt launcher.

Facts used here (shadps4-emu/shadPS4 and shadps4-emu/shadps4-qtlauncher, main):
  * The emulator itself (shadPS4.exe) is a command-line program: `-g <path to the game's eboot.bin or its ID>`,
    `-f true|false` fullscreen. Started with no arguments it only shows "use the Qt launcher" and quits.
  * The Qt launcher (shadPS4QtLauncher.exe) downloads emulator builds and lists them in
    <launcher folder>\\launcher\\versions.json ({name, path, date, codename, type}); builds go in launcher\\versions\\.
    On Windows it keeps everything portable next to itself: user\\ (settings, saves, sys_modules, game folders).
  * The launcher starts the emulator with ITS OWN folder as the working folder (ipc_client.cpp startEmulator,
    workDir = QDir::currentPath()), so the emulator finds that user\\ folder. RetroDuck does the same (catalog
    "workdir_near"), or shadPS4 would start with empty settings.
  * src/input/controller.cpp: up to 4 SDL gamepads, given to player slots in the order SDL lists them, and a
    slot only counts when a user is set up for "Player N".
Games are installed folders (CUSAxxxxx\\eboot.bin + sce_sys\\param.sfo); the library lists them by eboot.bin.
"""
from __future__ import annotations

import os
from pathlib import Path

from .base import WIN, Check, Detection, LaunchContext, Plan, vcredist_check
from .generic import GenericAdapter

LAUNCHER = ("shadps4qtlauncher.exe", "shadps4qtlauncher")


class ShadPS4Adapter(GenericAdapter):
    VERSION = 1
    id = "shadps4"
    systems = ("ps4",)

    def launcher(self) -> Path | None:
        """shadPS4QtLauncher.exe in the emulator's folders (up to two folders down)."""
        for folder in self.entry.get("folders") or [self.eid]:
            base = self.emu_dir / folder
            for d in (base, *[p for p in base.glob("*") if p.is_dir()], *[p for p in base.glob("*/*") if p.is_dir()]):
                try:
                    hit = next((d / n for n in os.listdir(d) if n.lower() in LAUNCHER), None)
                except OSError:
                    continue
                if hit and hit.is_file():
                    return hit
        return None

    def user_dir(self) -> Path | None:
        la = self.launcher()
        if la:
            return la.parent / "user"
        exe = self.exe()
        return Path(exe).parent / "user" if exe else None

    def detect(self, game=None) -> Detection:
        exe, la = self.exe(game), self.launcher()
        u = self.user_dir()
        return Detection(bool(exe), str(exe or ""), str(u or ""), first_boot_done=bool(u and u.is_dir()))

    def preflight(self, game=None) -> list:
        exe, la, u = self.exe(game), self.launcher(), self.user_dir()
        checks = [Check("launcher", "shadPS4 Qt launcher", "ok" if la else "manual",
                        str(la) if la else "Not found (optional if you put a shadPS4 build in the folder yourself).",
                        "" if la else "Get shadPS4QtLauncher from github.com/shadps4-emu/shadps4-qtlauncher/releases (official) "
                                      "and put it in emulators/ps4/shadps4/.")]
        if exe:
            checks.append(Check("exe", "shadPS4 emulator build", "ok", str(exe)))
        else:
            checks.append(Check("exe", "shadPS4 emulator build", "missing",
                                "The launcher is there, but it hasn't downloaded an emulator build yet." if la else "Not found.",
                                "Press 'Open shadPS4 once', choose a version in the launcher's version manager and download it, "
                                "then close the launcher. RetroDuck uses the newest build it lists.", blocking=True))
        if exe and WIN:
            checks.append(vcredist_check())
        if la and not (u and u.is_dir()):
            checks.append(Check("firstboot", "First start", "warn", "The shadPS4 launcher hasn't been opened yet.",
                                "Press 'Open shadPS4 once', set it up (and download a build), then close it."))
        if u and u.is_dir():
            mods = u / "sys_modules"
            have = mods.is_dir() and any(mods.iterdir())
            checks.append(Check("sysmodules", "PS4 system modules", "ok" if have else "manual",
                                f"{sum(1 for _ in mods.iterdir())} files in user/sys_modules" if have else "None (optional).",
                                "" if have else "Some games need modules from your own PS4's firmware in user/sys_modules "
                                                "(see shadPS4's quickstart guide). Many games start without them."))
        if game:
            g = Path(game)
            if g.name.lower() == "eboot.bin" and not (g.parent / "sce_sys" / "param.sfo").is_file():
                checks.append(Check("game", "Game folder", "warn", "No sce_sys/param.sfo next to eboot.bin.",
                                    "The game may be extracted incompletely. Extract it again from your own PKG or disc."))
        return checks

    def first_boot_command(self) -> list:
        la = self.launcher()
        if la:
            return [str(la)]
        raise SystemExit("shadPS4: put shadPS4QtLauncher in emulators/ps4/shadps4/ first.")

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        p.add_arg("-f", "false" if ctx.headless else "true", why="Fullscreen" + (" off (headless)" if ctx.headless else ""))
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.players > 1:
            p.manual.append("shadPS4: a controller only counts when a user is set up for its player. In the shadPS4 launcher's "
                            f"user settings, add users for Player 2 to Player {ctx.players}, then close it.")
            p.manual.append("shadPS4 gives pads to players in the order Windows lists them, and guests' virtual Xbox pads can come "
                            "before a real Xbox One / Series pad. RetroDuck only plugs pads in for guests who are seated (never "
                            "for empty seats). If a guest still becomes player 1, plug your own pad in after the guests have "
                            "taken their seats, or let a guest pick the controller-select screen in the game.")
        return p
