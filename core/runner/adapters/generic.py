"""Every other native emulator: detection + pre-flight checks for the files it can't start without.
Controller and network provisioning are listed as manual steps until a dedicated adapter exists
(docs/EMULATOR-ADAPTERS.md has the checklist for writing one)."""
from __future__ import annotations

import os
from pathlib import Path

from .base import Check, Detection, EmulatorAdapter, LaunchContext, Plan, WIN, documents_dir


def _any_file(folder: Path, min_size=1, exts=None) -> Path | None:
    try:
        for x in sorted(folder.iterdir()):
            if x.is_file() and x.stat().st_size >= min_size and (not exts or x.suffix.lower() in exts):
                return x
    except OSError:
        pass
    return None


class GenericAdapter(EmulatorAdapter):
    VERSION = 1

    def needs_vcredist(self):
        return self.eid not in ("project64", "android")

    def detect(self, game=None) -> Detection:
        exe = self.exe(game)
        return Detection(bool(exe), str(exe or ""))

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        exe = self.exe(game)
        if not exe:
            return checks
        exe = Path(exe)
        fn = getattr(self, f"_check_{self.eid}", None)
        if fn:
            checks += fn(exe)
        return checks

    # PCSX2: a PS2 BIOS (about 4 MB) in its bios folder: <exe>/bios when portable, else Documents\PCSX2\bios.
    def _check_pcsx2(self, exe: Path):
        portable = (exe.parent / "portable.ini").is_file() or (exe.parent / "portable.txt").is_file()
        folders = [exe.parent / "bios"] + ([] if portable else [documents_dir() / "PCSX2" / "bios"])
        hit = next((f for f in (_any_file(d, 4 * 1024 * 1024 - 1) for d in folders) if f), None)
        return [Check("bios", "PS2 BIOS", "ok" if hit else "missing", str(hit) if hit else "No BIOS in " + " or ".join(map(str, folders)),
                      "" if hit else "Dump the BIOS from your own PS2 and put it in that folder (or pick it in PCSX2's setup).",
                      blocking=not hit)]

    # RPCS3: PS3 firmware installed = dev_flash/vsh/etc/version.txt (core/online/check.mjs reads the same file).
    def _check_rpcs3(self, exe: Path):
        v = exe.parent / "dev_flash" / "vsh" / "etc" / "version.txt"
        ok = v.is_file()
        ver = ""
        if ok:
            try:
                ver = next((ln.split(":", 1)[1].strip() for ln in v.read_text(errors="replace").splitlines() if ln.startswith("release:")), "")
            except OSError:
                pass
        return [Check("firmware", "PS3 firmware", "ok" if ok else "missing", f"Installed {ver}".strip() if ok else "Not installed: no PS3 game boots without it.",
                      "" if ok else "Download PS3UPDAT.PUP from playstation.com and install it in RPCS3 (File > Install Firmware).",
                      blocking=not ok)]

    # Ryujinx / Eden: prod.keys (the player's own Switch keys).
    def _check_ryujinx(self, exe: Path):
        cands = [exe.parent / "portable" / "system" / "prod.keys", Path(os.environ.get("APPDATA", "")) / "Ryujinx" / "system" / "prod.keys"]
        return self._keys(cands)

    def _check_eden(self, exe: Path):
        cands = [exe.parent / "user" / "keys" / "prod.keys"] + [Path(os.environ.get("APPDATA", "")) / n / "keys" / "prod.keys"
                                                               for n in ("eden", "citron", "sudachi")]
        return self._keys(cands)

    def _keys(self, cands):
        hit = next((c for c in cands if c.is_file()), None)
        return [Check("keys", "Switch keys (prod.keys)", "ok" if hit else "missing", str(hit) if hit else "Not found.",
                      "" if hit else "Dump prod.keys from your own Switch and put it where the emulator asks on its first start.",
                      blocking=not hit)]

    # xemu: needs the MCPX boot ROM, a BIOS (flash) and a hard disk image, chosen in its first-run setup.
    def _check_xemu(self, exe: Path):
        toml = [exe.parent / "xemu.toml", Path(os.environ.get("APPDATA", "")) / "xemu" / "xemu" / "xemu.toml"]
        hit = next((t for t in toml if t.is_file()), None)
        if not hit:
            return [Check("setup", "xemu setup (MCPX, BIOS, HDD)", "missing", "xemu hasn't been set up yet.",
                          "Open xemu once and pick your own MCPX boot ROM, BIOS and HDD image.", blocking=True)]
        text = hit.read_text(errors="replace")
        miss = [k for k in ("bootrom_path", "flashrom_path", "hdd_path") if f"{k} = ''" in text or k not in text]
        return [Check("setup", "xemu setup (MCPX, BIOS, HDD)", "ok" if not miss else "missing", str(hit) if not miss else "Not set: " + ", ".join(miss),
                      "" if not miss else "Open xemu > Machine > System and pick your own files.", blocking=bool(miss))]

    # 🎮 Exact steps for emulators RetroDuck can't map by itself yet. Player n should be Xbox pad n: the host's own
    # pad first (plugged in before the lobby starts), then the guests' virtual Xbox 360 pads in seat order.
    MANUAL_PADS = {
        "eden": "Eden / Citron / Sudachi: Emulation > Configure > Controls. For Player 1-4 tick 'Connected', set Input Device "
                "to the matching controller (your own pad for Player 1, then 'Xbox 360 Controller' 0, 1, 2 for the guests) "
                "and Controller Type 'Pro Controller'. Save it as an input profile so it stays.",
        "xemu": "xemu: Machine > Input. Bind Port 1 to your own pad, Ports 2-4 to the three 'Xbox 360 Controller' entries, "
                "in that order (they appear once guests take their seats).",
        "flycast": "Flycast: Settings > Controls. Set Port A-D to 'Sega Controller' and give each port one gamepad: "
                   "your own pad on Port A, then the guests' 'Xbox 360 Controller' entries on B, C, D.",
        "project64": "Project64: Options > Configure Controller Plugin. Choose the 'Project64 Input' (or N-Rage) plugin, "
                     "enable Controllers 1-4 and set each to XInput controller 1-4 (yours first).",
    }

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        steps = self.MANUAL_PADS.get(self.eid)
        if steps:
            if ctx.players > 1:
                p.manual.append(steps + " RetroDuck can't write this one for you yet; it's a one-time setup.")
            return p
        return super().provision_controllers(ctx, game)

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if self.eid == "pcsx2" and not ctx.headless:
            p.add_arg("-fullscreen", why="Fullscreen")
        return p
