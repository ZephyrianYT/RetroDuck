#!/usr/bin/env python3
"""RetroDuck system check (Linux / macOS / Windows): prints what RetroDuck finds on this computer. Read only:
it changes nothing, installs nothing and sends nothing anywhere.

    python3 setup/system-check.py

Paste the output when asking for help (it shows folder paths on this computer, nothing else)."""
import importlib.util
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it.
# Older installs and the dev copy are flat (everything in one folder): then this does nothing.
LAYOUT_HOME = ROOT.parent if ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir() else None
if LAYOUT_HOME:
    for _k, _d in (("ROMS_DIR", "roms"), ("EMULATORS_DIR", "emulators")):
        if not os.environ.get(_k, "").strip():
            os.environ[_k] = str(LAYOUT_HOME / _d)
spec = importlib.util.spec_from_file_location("apps", ROOT / "apps.py")
apps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(apps)
spec = importlib.util.spec_from_file_location("launch", ROOT / "launch.py")
launch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launch)


def which(name):
    return shutil.which(name) or (launch._nix_which(name) if os.name != "nt" else "") or "-- not found"


def line(label, value):
    print(f"  {label:<22} {value}")


print(f"RetroDuck system check  ({sys.platform}, Python {sys.version.split()[0]})")
line("Node.js", which("node"))
line("npm", which("npm"))
line("cloudflared (tunnel)", which("cloudflared"))
line("Homebrew", which("brew") if os.name != "nt" else "n/a")
try:
    import tkinter  # noqa: F401
    line("RetroDuck window", "OK (tkinter found)")
except ImportError:
    line("RetroDuck window", "-- no tkinter: use ./launch.sh (browser) or install python3-tk")
if sys.platform.startswith("linux"):
    try:
        import evdev  # noqa: F401
        ev = "evdev OK"
    except ImportError:
        ev = "-- evdev missing (pip install --user evdev)"
    up = "/dev/uinput writable" if os.access("/dev/uinput", os.W_OK) else "-- /dev/uinput not writable"
    line("Guest gamepads", f"{ev}, {up}")
elif sys.platform == "darwin":
    line("Guest gamepads", "not on macOS (browser-core games only for guests)")

ed = apps.emudeck()
print("EmuDeck:", "found" if ed else "not found")
if ed:
    for k in ("root", "launchers", "roms", "bios"):
        line(k, ed[k])
    have = [eid for eid in apps.EMUDECK_LAUNCHERS if apps.emudeck_launcher(eid, ed)]
    line("launchers RetroDuck uses", ", ".join(have) or "-- none")
ra = apps.find_retroarch()
print("RetroArch:", f"{ra['exe']}  ({ra['from']})" if ra else "not found")
if ra:
    _, emulators, _ = apps.load_catalog()
    cores = sorted({e["core"] for e in emulators.values() if e.get("core")})
    ok = [c for c in cores if apps.retroarch_core(ra, c)]
    line("cores RetroDuck uses", f"{len(ok)} of {len(cores)} installed" + (f": {', '.join(ok)}" if ok else ""))
found = apps.discover_installs()
print(f"Emulators found outside RetroDuck's emulators folder: {len(found)}")
for f in found:
    line(f["label"], f["exe"])
