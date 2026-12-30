"""🧩 BIOS / firmware / keys from the hub's roms/bios folder, for every native emulator.

Owners (often first-timers) drop their own files once into roms/bios/<console>/ (ps2, switch, wiiu, ps3, psv, Xemu,
dolphin, triforce...). Before each launch this step:
  * copies what the emulator reads from a plain folder (PS2 BIOS, Switch prod/title keys, Wii U keys.txt) to the
    place that emulator looks, only when nothing is there yet (never overwrites, see base.Owner.copy);
  * for files the emulator must install itself (PS3 / Switch firmware), says exactly which file to pick and where;
  * for xemu, checks that the files its settings point at still exist.
Nothing here is ever shipped: roms/bios only holds the owner's own dumps.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from .base import Change, Check, Plan, bios_root

PS2_EXT = (".bin", ".rom0", ".rom1", ".rom2", ".erom", ".nvm", ".mec")


def _files(dirs, match, depth=3):
    """Files in roms/bios/<dir>/ (any of dirs, any case, up to `depth` folders down) whose lower-case name matches."""
    root = bios_root()
    out, seen = [], set()
    try:
        subs = {p.name.lower(): p for p in root.iterdir() if p.is_dir()}
    except OSError:
        return out
    for d in dirs:
        base = subs.get(d.lower())
        if not base:
            continue
        pattern = "*"
        for _ in range(depth):
            for p in sorted(base.glob(pattern), key=lambda x: str(x).lower()):
                k = str(p).lower()
                if k not in seen and p.is_file() and match(p.name.lower()):
                    seen.add(k)
                    out.append(p)
            pattern += "/*"
    return out


def _ver(p: Path):
    """Version numbers in a firmware file name (Firmware 22.5.0.zip -> (22, 5, 0)) for picking the newest."""
    return tuple(int(x) for x in re.findall(r"\d+", p.name)[:3]) or (0,)


def _rel(p: Path) -> str:
    try:
        return "roms/bios/" + p.relative_to(bios_root()).as_posix()
    except ValueError:
        return str(p)


# ------------------------------------------------------------------ per emulator
def pcsx2(a):
    ini = a.ini() if hasattr(a, "ini") else None
    if not ini:
        return [], []
    bdir = ini.parent.parent / "bios"
    exe = a.exe()
    dirs = [bdir] + ([Path(exe).parent / "bios"] if exe else [])
    have = [p for d in dirs if d.is_dir() for p in d.iterdir() if p.suffix.lower() == ".bin"]
    src = _files(("ps2", "pcsx2", "playstation2"), lambda n: n.endswith(PS2_EXT))
    if have:
        return [Check("bios", "PS2 BIOS", "ok", f"{len(have)} BIOS file(s) in PCSX2's bios folder.")], []
    bins = [p for p in src if p.suffix.lower() == ".bin"]
    if not bins:
        return [Check("bios", "PS2 BIOS", "manual", "No PS2 BIOS found.",
                      "Put your own PS2 BIOS dump (.bin, with its .mec / .nvm if you have them) in roms/bios/ps2/. "
                      "RetroDuck copies it to PCSX2's bios folder.")], []
    changes = [Change("copy", p.name, f"PS2 BIOS from {_rel(p)} into PCSX2's bios folder", path=str(bdir / p.name), value=str(p)) for p in src]
    changes.append(Change("key", "Filenames/BIOS", "Use that BIOS (only when PCSX2 has none picked)", path=str(ini),
                          key="Filenames/BIOS", value=bins[0].name, default=""))
    return [Check("bios", "PS2 BIOS", "warn", f"Found {bins[0].name} in {_rel(bins[0])}: copied to PCSX2 when the game starts.")], changes


def cemu(a):
    exe, data = a.paths() if hasattr(a, "paths") else (a.exe(), None)
    if not exe:
        return [], []
    places = [p for p in ((data / "keys.txt") if data else None, Path(exe).parent / "keys.txt") if p]
    if any(p.is_file() for p in places):
        return [], []
    src = _files(("wiiu", "wii u", "cemu"), lambda n: n == "keys.txt")
    if not src:
        return [], []
    return [Check("keys-copy", "Wii U keys.txt", "warn", f"Found in {_rel(src[0])}: copied next to Cemu when the game starts.")], \
           [Change("copy", "keys.txt", f"Wii U disc keys from {_rel(src[0])}", path=str(places[0]), value=str(src[0]))]


def _switch(a, keys_dir: Path | None, fw_dir: Path | None, how: str):
    checks, changes = [], []
    if keys_dir:
        for name in ("prod.keys", "title.keys"):
            dst = keys_dir / name
            if dst.is_file():
                continue
            src = _files(("switch", "ryujinx", "yuzu", "eden", "nintendo switch"), lambda n, name=name: n == name)
            if src:
                changes.append(Change("copy", name, f"Switch {name} from {_rel(src[0])}", path=str(dst), value=str(src[0])))
            elif name == "prod.keys":
                checks.append(Check("keys", "Switch keys (prod.keys)", "manual", "Not found.",
                                    "Put prod.keys (and title.keys) dumped from your own Switch in roms/bios/switch/.", ))
        if changes:
            checks.append(Check("keys", "Switch keys (prod.keys)", "warn", "Found in roms/bios/switch: copied when the game starts."))
        elif (keys_dir / "prod.keys").is_file():
            checks.append(Check("keys", "Switch keys (prod.keys)", "ok", str(keys_dir / "prod.keys")))
    if fw_dir is not None:
        installed = fw_dir.is_dir() and any(fw_dir.iterdir())
        fws = sorted(_files(("switch", "ryujinx", "yuzu", "eden", "nintendo switch"), lambda n: "firmware" in n and n.endswith(".zip")), key=_ver)
        if installed:
            checks.append(Check("firmware", "Switch firmware", "ok", "Installed."))
        elif fws:
            checks.append(Check("firmware", "Switch firmware", "manual", f"Not installed yet. Newest one in the hub's BIOS folder: {_rel(fws[-1])}",
                                f"{how} and pick {fws[-1]}. Then press Check again."))
        else:
            checks.append(Check("firmware", "Switch firmware", "manual", "Not installed.",
                                f"Put your own Switch firmware .zip in roms/bios/switch/, then {how[0].lower() + how[1:]}."))
    return checks, changes


def ryujinx(a):
    cfg = a.config() if hasattr(a, "config") else None
    if not cfg:
        return [], []
    data = cfg.parent
    return _switch(a, data / "system", data / "bis" / "system" / "Contents" / "registered",
                   "In Ryujinx: Actions > Install Firmware > Install a firmware from XCI or ZIP")


def eden(a):
    exe = a.exe()
    if not exe:
        return [], []
    user = Path(exe).parent / "user"
    base = user if user.is_dir() else Path(os.environ.get("APPDATA", "")) / "eden"
    return _switch(a, base / "keys", base / "nand" / "system" / "Contents" / "registered",
                   "In Eden: Tools > Install Firmware > From ZIP")


def rpcs3(a):
    exe = a.exe()
    if not exe:
        return [], []
    if (Path(exe).parent / "dev_flash" / "vsh" / "module" / "vsh.self").is_file():
        return [Check("firmware", "PS3 firmware", "ok", "Installed.")], []
    src = _files(("ps3", "rpcs3", "playstation3"), lambda n: n == "ps3updat.pup")
    if src:
        return [Check("firmware", "PS3 firmware", "manual", f"Not installed yet. Found {_rel(src[0])}.",
                      f"In RPCS3: File > Install Firmware and pick {src[0]}. Then press Check again.")], []
    return [Check("firmware", "PS3 firmware", "manual", "Not installed.",
                  "Download PS3UPDAT.PUP from playstation.com (official, free), put it in roms/bios/ps3/, then RPCS3: File > Install Firmware.")], []


def vita3k(a):
    src = _files(("psv", "psvita", "vita", "vita3k"), lambda n: n in ("psvupdat.pup", "psp2updat.pup"))
    if not src:
        return [], []
    return [Check("firmware-file", "PS Vita firmware files", "ok",
                  "In the hub's BIOS folder: " + ", ".join(_rel(p) for p in src),
                  "If Vita3K asks for firmware: File > Install Firmware and pick these (PSVUPDAT.PUP first, then PSP2UPDAT.PUP for the fonts).")], []


def xemu(a):
    cfg = Path(os.environ.get("APPDATA", "")) / "xemu" / "xemu" / "xemu.toml"
    exe = a.exe()
    if exe and (Path(exe).parent / "xemu.toml").is_file():
        cfg = Path(exe).parent / "xemu.toml"
    try:
        text = cfg.read_text(encoding="utf-8")
    except OSError:
        text = ""
    want = {"bootrom_path": ("MCPX boot ROM", lambda n: n.startswith("mcpx") and n.endswith(".bin")),
            "flashrom_path": ("Xbox BIOS (flash)", lambda n: n.startswith("complex") or ("bios" in n and n.endswith(".bin"))),
            "hdd_path": ("Xbox hard disk image", lambda n: n.endswith(".qcow2"))}
    checks = []
    for key, (label, m) in want.items():
        mm = re.search(rf"^{key}\s*=\s*['\"](.*)['\"]\s*$", text, re.M)
        set_to = Path(mm.group(1)) if mm and mm.group(1) else None
        if set_to and set_to.is_file():
            checks.append(Check(key, label, "ok", "Set in xemu."))
            continue
        src = _files(("xemu", "xbox", "original xbox"), m)
        fix = f"In xemu: Machine > Settings > System, set {label} to {src[0]}." if src else \
              f"Put your own {label} in roms/bios/xemu/, then set it in xemu: Machine > Settings > System."
        checks.append(Check(key, label, "manual", "Not set or the file moved." if set_to or mm else "Not set.", fix))
    return checks, []


NAOMI_BIOS = ("naomi.zip", "naomi2.zip", "awbios.zip", "hod2bios.zip", "f355bios.zip", "f355dlx.zip", "airlbios.zip", "naomigd.zip")


def flycast(a):
    """NAOMI / NAOMI 2 / Atomiswave BIOS sets (MAME-style zips) into Flycast's data folder: next to the exe when it
    is portable (emu.cfg there), else %APPDATA%/flycast/data. Found in roms/bios or any sub-folder (all_mame_bios)."""
    exe = a.exe()
    if not exe:
        return [], []
    exe = Path(exe)
    data = exe.parent / "data" if (exe.parent / "emu.cfg").is_file() or (exe.parent / "data").is_dir() \
        else Path(os.environ.get("APPDATA", "")) / "flycast" / "data"
    root = bios_root()
    found = {}
    for pat in ("*", "*/*", "*/*/*"):
        try:
            for p in root.glob(pat):
                n = p.name.lower()
                if n in NAOMI_BIOS and n not in found and p.is_file():
                    found[n] = p
        except OSError:
            pass
    changes = [Change("copy", n, f"Arcade BIOS {n} from {_rel(p)} into Flycast's data folder", path=str(data / n), value=str(p))
               for n, p in sorted(found.items()) if not (data / n).is_file()]
    checks = []
    if not (data / "naomi.zip").is_file() and "naomi.zip" not in found:
        checks.append(Check("naomi-bios", "NAOMI BIOS (naomi.zip)", "manual", "Not found: NAOMI games won't start without it.",
                            "Put your own naomi.zip (and naomi2.zip / awbios.zip for NAOMI 2 / Atomiswave) in roms/bios/. "
                            "RetroDuck copies them into Flycast's data folder."))
    elif changes:
        checks.append(Check("naomi-bios", "Arcade BIOS for Flycast", "warn",
                            "Found " + ", ".join(c.target for c in changes) + " in roms/bios: copied into Flycast's data folder when the game starts."))
    return checks, changes


RULES = {"flycast": flycast, "pcsx2": pcsx2, "cemu": cemu, "ryujinx": ryujinx, "eden": eden, "rpcs3": rpcs3, "xemu": xemu}   # Vita3K: its own check reads roms/bios (vita3k._pups)


def bios_step(adapter):
    """(checks, Plan) for this emulator; nothing when it has no rule or anything goes wrong."""
    rule = RULES.get(adapter.entry.get("adapter") or adapter.eid) or RULES.get(adapter.eid)
    if not rule:
        return [], Plan()
    try:
        checks, changes = rule(adapter)
    except Exception as err:  # noqa: BLE001 - a BIOS hint must never stop a launch
        return [Check("bios-step", "BIOS folder check", "warn", f"Skipped: {err}")], Plan()
    p = Plan()
    p.changes += changes
    # Only what needs attention: the emulators' own checks already show what's fine.
    return [c for c in checks if c.status != "ok"], p
