"""EKA2L1 (Symbian / N-Gage).

Facts used here (EKA2L1/EKA2L1 master, src/emu/qt/src/cmdhandler.cpp, config, system/src/devices.cpp):
  * `--mount <folder or .zip>` loads an N-Gage game card dump on drive E: (a zip must have the card's System
    folder at its root), `--runng` then runs the N-Gage game on that card and the emulator quits when it closes,
    `--device <firmware code>` picks an installed device (e.g. RH-29 = N-Gage QD, NEM-4 = N-Gage), `--fullscreen`.
  * config.yml and the "data" storage folder are relative to the working folder (the exe's folder here); installed
    devices are listed in data/devices.yml as "<firmware code>:" with manufacturer / model / platver.
  * N-Gage games need an N-Gage device installed from the player's own N-Gage firmware dump.
"""
from __future__ import annotations

import re
from pathlib import Path

from .base import WIN, Check, Detection, LaunchContext, Plan, vcredist_check
from .generic import GenericAdapter

NGAGE_CODES = ("RH-29", "NEM-4")      # N-Gage QD, N-Gage (classic)


def devices(storage: Path) -> dict:
    """{firmware code: model} from data/devices.yml (a light read: top-level keys and their model line)."""
    out, cur = {}, None
    try:
        text = (storage / "devices.yml").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        m = re.match(r'^"?([^\s"#:][^":]*)"?\s*:\s*$', line)
        if m:
            cur = m.group(1).strip()
            out[cur] = ""
            continue
        m = re.match(r'^\s+model\s*:\s*"?([^"]*)"?\s*$', line)
        if m and cur:
            out[cur] = m.group(1).strip()
    return out


class EKA2L1Adapter(GenericAdapter):
    VERSION = 1
    id = "eka2l1"
    systems = ("ngage",)

    def storage(self) -> Path | None:
        exe = self.exe()
        return Path(exe).parent / "data" if exe else None

    def ngage_device(self) -> str:
        st = self.storage()
        if not st:
            return ""
        devs = devices(st)
        for code in NGAGE_CODES:
            if code in devs:
                return code
        return next((c for c, model in devs.items() if "n-gage" in model.lower()), "")

    def detect(self, game=None) -> Detection:
        exe = self.exe(game)
        st = self.storage()
        return Detection(bool(exe), str(exe or ""), str(st or ""), first_boot_done=bool(st and st.is_dir()))

    def preflight(self, game=None) -> list:
        exe = self.exe(game)
        checks = [Check("exe", "EKA2L1 program", "ok" if exe else "missing", str(exe or "Not found."),
                        "" if exe else "Put EKA2L1 (github.com/EKA2L1/EKA2L1/releases, official) in emulators/ngage/.", blocking=not exe)]
        if not exe:
            return checks
        if WIN:
            checks.append(vcredist_check())
        st = self.storage()
        code = self.ngage_device()
        if not (st and st.is_dir()):
            checks.append(Check("firstboot", "First start", "warn", "EKA2L1 hasn't been opened yet.",
                                "Press 'Open EKA2L1 once' and install your N-Gage device there, then close it."))
        checks.append(Check("device", "N-Gage device (firmware)", "ok" if code else "missing",
                            f"{code} installed." if code else "No N-Gage device installed: N-Gage games can't start without one.",
                            "" if code else "In EKA2L1, open the device installer (File > Install device) and install the firmware "
                                            "you dumped from your own N-Gage or N-Gage QD (RH-29). Then close EKA2L1 and press Check again.",
                            blocking=not code))
        if game and Path(game).suffix.lower() == ".zip":
            checks.append(Check("game", "Game card dump", "ok", "A .zip card dump: it must have the card's System folder at its root."))
        return checks

    def first_boot_command(self) -> list:
        exe = self.exe()
        if not exe:
            raise SystemExit("EKA2L1 isn't installed (emulators/ngage/).")
        return [str(exe)]

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        code = self.ngage_device()
        if code:
            p.add_arg("--device", code, why=f"Run on the N-Gage device ({code})")
        if not ctx.headless:
            p.add_arg("--fullscreen", why="Fullscreen")
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.players > 1:
            p.manual.append("EKA2L1: N-Gage games are played on one controller (the phone's keypad), so guests take turns "
                            "with 'Pass the controller'. Map your pad once in EKA2L1's input settings.")
        return p
