"""Vita3K (PlayStation Vita).

Facts used here (Vita3K/Vita3K master):
  * Storage ("vita fs": ux0, vs0, sa0, pd0): <exe>\\portable\\fs when a "portable" folder sits next to the exe
    (then config, logs and caches go in portable\\ too), else SDL's pref path %APPDATA%\\Vita3K\\Vita3K\\
    (app/src/app_init.cpp init_paths). The config key "pref-path" can move it.
  * main.cpp / config.cpp: a positional content path (a .vpk/.zip, or a game FOLDER) is installed and then booted;
    `-r/--installed-path <TITLE ID>` runs a game installed in <fs>\\ux0\\app; `--frontend sdl` is a plain window
    that runs that app and quits with it (no Qt game list), `-F` fullscreen.
  * interface.cpp install: a folder with sce_sys\\package\\work.bin (a NoNpDrm dump, still encrypted) is decrypted
    while it's installed (decrypt_install_nonpdrm). Vita3K reads plain files at run time, so encrypted dumps must
    go through that install; they can't be run in place.
  * app.cpp get_firmware_state: main firmware = <fs>\\vs0 has content, font package = <fs>\\sa0 has content.
So the first start of a game hands Vita3K the library folder (it decrypts + copies it into its storage, then boots
it), and every start after that uses its title ID.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from .base import ROOT, WIN, Change, Check, Detection, LaunchContext, Plan, vcredist_check
from .generic import GenericAdapter

TID = re.compile(r"^[A-Z]{4}\d{5}$")
README = ("RetroDuck made this folder so Vita3K keeps its storage (installed games, saves,\n"
          "firmware) here, in portable mode. Deleting this folder deletes that storage.\n")


def sfo_title_id(folder: Path) -> str:
    """TITLE_ID from <folder>\\sce_sys\\param.sfo (PSF format, as in core/library/rules.mjs ps4Info)."""
    import struct
    try:
        b = (folder / "sce_sys" / "param.sfo").read_bytes()
        if b[:4] != b"\x00PSF":
            return ""
        _, _, kt, dt, n = struct.unpack_from("<4sIIII", b, 0)
        for i in range(n):
            ko, fmt, ln, _, do = struct.unpack_from("<HHIII", b, 20 + i * 16)
            k = b[kt + ko:b.index(b"\0", kt + ko)].decode("latin-1")
            if k == "TITLE_ID":
                return b[dt + do:dt + do + ln].rstrip(b"\0").decode("ascii", "replace")
    except (OSError, ValueError, struct.error):
        pass
    return ""


def has_content(p: Path) -> bool:
    try:
        return p.is_dir() and any(p.iterdir())
    except OSError:
        return False


class Vita3KAdapter(GenericAdapter):
    VERSION = 1
    id = "vita3k"
    systems = ("psvita",)

    def appdata_fs(self) -> Path:
        return Path(os.environ.get("APPDATA", "")) / "Vita3K" / "Vita3K"

    def portable_dir(self) -> Path | None:
        exe = self.exe()
        return Path(exe).parent / "portable" if exe else None

    def fs(self) -> Path | None:
        """Where Vita3K keeps ux0 / vs0 / sa0 (see the module docstring)."""
        port = self.portable_dir()
        if port is None:
            return None
        if port.is_dir() or not self.appdata_fs().is_dir():
            return port / "fs"        # portable (RetroDuck makes it when Vita3K has no data anywhere yet)
        return self.appdata_fs()

    def detect(self, game=None) -> Detection:
        exe = self.exe(game)
        fs = self.fs()
        return Detection(bool(exe), str(exe or ""), str(fs or ""), first_boot_done=True)

    def _pups(self) -> list:
        """PSVUPDAT.PUP / PSP2UPDAT.PUP in the hub's roms/bios/psv folder (🧩) or near the PS Vita library folder."""
        from .bios import _files
        hub = _files(("psv", "psvita", "vita", "vita3k"), lambda n: n in ("psvupdat.pup", "psp2updat.pup"))
        try:
            lib = json.loads((ROOT / "library-folders.json").read_text(encoding="utf-8")).get("psvita") or ""
        except (OSError, ValueError, AttributeError):
            lib = ""
        if not lib:
            return hub
        base = Path(lib).parent
        out = list(hub)
        for d in (base, *[p for p in base.glob("*") if p.is_dir()]):
            for n in ("PSVUPDAT.PUP", "PSP2UPDAT.PUP"):
                if (d / n).is_file() and (d / n) not in out:
                    out.append(d / n)
        return out

    def preflight(self, game=None) -> list:
        exe = self.exe(game)
        checks = [Check("exe", "Vita3K program", "ok" if exe else "missing", str(exe or "Not found."),
                        "" if exe else "Put Vita3K (vita3k.org, official) in emulators/vita3k/.", blocking=not exe)]
        if not exe:
            return checks
        if WIN:
            checks.append(vcredist_check())
        fs = self.fs()
        pups = self._pups()
        where = (" Your firmware files: " + ", ".join(str(p) for p in pups) + ".") if pups else ""
        main_fw, font = has_content(fs / "vs0"), has_content(fs / "sa0")
        checks.append(Check("firmware", "PS Vita firmware", "ok" if main_fw else "missing",
                            "Installed." if main_fw else "Not installed: games don't start without it.",
                            "" if main_fw else "Press 'Open Vita3K once', then File > Install Firmware and pick PSVUPDAT.PUP "
                                               "(the official firmware from playstation.com)." + where, blocking=not main_fw))
        if not (main_fw and font):
            checks.append(Check("firstboot", "Open Vita3K once", "warn", "For the firmware install (Vita3K's own window).",
                                "Press 'Open Vita3K once', install the firmware (and the font package), then close Vita3K and press Check again."))
        checks.append(Check("fonts", "PS Vita font package", "ok" if font else "warn",
                            "Installed." if font else "Not installed: text may be missing in some games.",
                            "" if font else "In Vita3K, File > Install Firmware again with PSP2UPDAT.PUP (the font package)." + where))
        if game:
            folder = Path(game).parent
            tid = sfo_title_id(folder) or folder.name
            installed = (fs / "ux0" / "app" / tid / "eboot.bin").is_file()
            if installed:
                checks.append(Check("installed", "Game installed in Vita3K", "ok", f"{tid} is installed."))
            else:
                enc = (folder / "sce_sys" / "package" / "work.bin").is_file()
                checks.append(Check("installed", "Game installed in Vita3K", "manual",
                                    f"{tid} isn't installed yet: the first start installs it" + (" (Vita3K decrypts it with its licence file)" if enc else "")
                                    + f" into {fs}, then boots it. That takes a few minutes and the disk space of the game.",
                                    ""))
        return checks

    def _make_portable(self):
        """Portable mode before Vita3K's first start, so its storage lands next to it (S:) and not in AppData.
        Only when Vita3K has no storage anywhere yet."""
        port = self.portable_dir()
        if port and not port.is_dir() and not self.appdata_fs().is_dir():
            port.mkdir(parents=True, exist_ok=True)
            (port / "README-retrohub.txt").write_text(
                README, encoding="utf-8")

    def first_boot_command(self) -> list:
        self._make_portable()
        return super().first_boot_command()

    def game_args(self, game) -> list | None:
        """First start: the game's folder (Vita3K installs + boots it). Later: its title ID."""
        if not game:
            return None
        g = Path(game)
        folder = g.parent if g.name.lower() == "eboot.bin" else g
        tid = sfo_title_id(folder) or folder.name
        fs = self.fs()
        if fs and TID.match(tid) and (fs / "ux0" / "app" / tid / "eboot.bin").is_file():
            return ["--frontend", "sdl", "-r", tid]
        return ["--frontend", "sdl", str(folder)]

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        port = self.portable_dir()
        if port and not port.is_dir() and not self.appdata_fs().is_dir():
            p.changes.append(Change("file", "portable/README-retrohub.txt",
                                    "Keep Vita3K's storage next to it (portable mode), not in AppData",
                                    path=str(port / "README-retrohub.txt"),
                                    content=README))
        if not ctx.headless:
            p.add_arg("-F", why="Fullscreen")
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.players > 1:
            p.manual.append("Vita3K: PS Vita games are played on one controller (the Vita had one), so guests take turns "
                            "with 'Pass the controller' rather than playing at the same time.")
        return p
