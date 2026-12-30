#!/usr/bin/env python3
"""RetroDuck apps: native emulators and PC games for remote play.

  python apps.py                         menu: list, add a PC game, add an emulator, remove
  python apps.py list                    what is installed and registered
  python apps.py add-game NAME EXE [-- ARGS...]
  python apps.py add-emulator ID EXE --systems switch[,other] [--label L] [--args "{game}"] [--new-system ...]
  python apps.py remove ID
  python apps.py status                  JSON for the hub server
  python apps.py pretendo-status         JSON: is Cemu ready for Pretendo Network (dumps, account, service)?
  python apps.py pretendo-enable [--service pretendo|custom|offline] [--proxy URL]
                                         set the network service of Cemu's active account (backs up settings.xml);
                                         --proxy http://server:8080 = your own Pretendo server (pretendo-docker), "" clears it
  python apps.py pretendo-import FOLDER   copy your own otp.bin, seeprom.bin, network_services.xml and Wii U accounts
                                         (a Dumpling dump, or Cemu's own folder) to the folder Cemu reads (backs up first)
  python apps.py run --app ID [--game PATH] [--job NAME] [--link KEY=VALUE ...] [--headless]    used by the hub server
                                         (--link: host, port, players, role, iface for emulators with a "link" block)
                                         (--headless: keep the program's windows off-screen; the host plays it in
                                          the browser, which captures the window. stdin "show" / "hide" toggles.)
                                         (--players N: seats in use; controller profiles are set up for them)
  python apps.py preflight --app ID | --system SYS [--game PATH] [--players N] [--headless]
                                         JSON: the pre-flight checks (program, runtimes, BIOS/keys/firmware, first
                                         start) and what automatic setup would change (core/runner/adapters)
  python apps.py provision ... [--dry-run]  apply that setup now and mark the emulator's first run as done
  python apps.py first-boot --app ID     open the emulator with no game for its own first-run setup

Built-in emulators (core/runner/catalog.json) are found by dropping a portable build into emulators/<id>/.
Anything else (Ryujinx forks, other emulators anywhere on disk, PC games) is registered in emulators/apps.json.

Container: `run` starts the program inside a Windows Job Object (Linux: its own process group). Everything it
spawns (launchers, helper processes) stays in that container, the hub's keyboard mode only types into windows
inside it, and stopping closes the windows politely, then ends whatever is left.

Automatic setup (core/runner/adapters): before a launch, the emulator's adapter passes quality-of-life settings
on the command line where it can (nothing saved), and writes controller profiles (player n = Xbox pad n) only
where no profile of yours exists, or where the one there is still the one RetroDuck wrote. A single setting is
changed only while it still has the emulator's default or RetroDuck's value. Replaced files go to backup/ first.
"""
import argparse
import json
import os
import plistlib
import re
import shutil
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it.
# Older installs and the dev copy are flat (everything in one folder): then this does nothing.
LAYOUT_HOME = ROOT.parent if ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir() else None
if LAYOUT_HOME:
    for _k, _d in (("ROMS_DIR", "roms"), ("EMULATORS_DIR", "emulators")):
        if not os.environ.get(_k, "").strip():
            os.environ[_k] = str(LAYOUT_HOME / _d)
CATALOG = ROOT / "core" / "runner" / "catalog.json"
WIN = sys.platform == "win32"
OS_NAME = "windows" if WIN else "mac" if sys.platform == "darwin" else "linux"     # catalog "os" names


def _has_emulators(d):
    """True when folder d holds an emulator folder or an apps.json."""
    try:
        return any((x.is_dir() and not x.name.startswith(".")) or x.name.lower() == "apps.json" for x in os.scandir(d))
    except OSError:
        return False


def emu_dir():
    """EMULATORS_DIR from .env, else ./emulators. A configured folder that is missing or empty (a .env copied from
    an older RetroDuck folder, an unplugged drive) falls back to ./emulators when that one has emulators in it."""
    own = (ROOT / "emulators").resolve()
    cfg = os.environ.get("EMULATORS_DIR")
    if not cfg:
        return own
    p = Path(os.path.expandvars(os.path.expanduser(cfg))).resolve()
    if p != own and not _has_emulators(p) and _has_emulators(own):
        return own
    return p


def apps_file():
    return emu_dir() / "apps.json"


# ------------------------------------------------------------------ registry
def read_json(p, default):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default
    except (OSError, ValueError) as e:
        raise SystemExit(f"Can't read {p}: {e}")


def load_user():
    u = read_json(apps_file(), {})
    for k in ("emulators", "systems", "games", "prefer", "paths"):
        if not isinstance(u.get(k), dict):
            u[k] = {}
    return u


def save_user(u):
    apps_file().parent.mkdir(parents=True, exist_ok=True)
    tmp = apps_file().with_suffix(".tmp")
    tmp.write_text(json.dumps(u, indent=2) + "\n", encoding="utf-8")
    tmp.replace(apps_file())


def load_catalog():
    """Built-in catalog + emulators/apps.json. User emulators go first in their systems' lists."""
    cat = read_json(CATALOG, None)
    if not cat:
        raise SystemExit(f"Missing {CATALOG}")
    u = load_user()
    systems = {k: dict(v, emulators=list(v.get("emulators", []))) for k, v in cat["systems"].items()}
    emulators = {k: dict(v) for k, v in cat["emulators"].items()}
    for sid, s in u["systems"].items():
        systems[sid] = {"label": s.get("label", sid), "ext": s.get("ext", []), "dirs": s.get("dirs", []),
                        "emulators": list(s.get("emulators", [])), "custom": True}
    for eid, e in u["emulators"].items():
        emulators[eid] = {**e, "custom": True}
        for sid in reversed(e.get("systems", [])):
            if sid in systems and eid not in systems[sid]["emulators"]:
                systems[sid]["emulators"].insert(0, eid)
    # 🔎 Installed copies the owner picked (apps.py use-install, or "Use it" in the hub's Check for Emus): the built-in
    # entry keeps its launch options and adapter; only where the program is changes. The adapters follow each emulator's
    # own portable / installed rules from the exe's folder, so an installed copy keeps its settings in AppData / Documents.
    for eid, path in u["paths"].items():
        if eid in emulators and not emulators[eid].get("custom") and not emulators[eid].get("core") and isinstance(path, str):
            emulators[eid]["exe"] = path
            emulators[eid]["installed_copy"] = True
    # The owner's pick per console (RetroDuck window > Settings > Consoles): it goes first, so it is used when installed.
    for sid, eid in u["prefer"].items():
        if sid in systems and eid in systems[sid]["emulators"]:
            systems[sid]["emulators"].remove(eid)
            systems[sid]["emulators"].insert(0, eid)
    return systems, emulators, u["games"]


def set_preferred(sid, eid):
    """Use emulator eid for console sid (None or "" = back to the automatic choice)."""
    systems, emulators, _ = load_catalog()
    if sid not in systems:
        raise SystemExit(f"Unknown console {sid!r}.")
    u = load_user()
    if eid:
        if eid not in systems[sid]["emulators"]:
            raise SystemExit(f"{emulators.get(eid, {}).get('label', eid)} can't run {systems[sid]['label']} games.")
        u["prefer"][sid] = eid
    else:
        u["prefer"].pop(sid, None)
    save_user(u)


def resolve_path(p):
    p = Path(os.path.expandvars(os.path.expanduser(str(p))))
    return (p if p.is_absolute() else emu_dir() / p).resolve()


_PRODUCT_CACHE = {}


def product_name(p):
    """The Windows ProductName (or FileDescription) of an .exe, lowercased; "" when it has none or off Windows."""
    if not WIN:
        return ""
    p = str(p)
    try:
        key = (p, os.stat(p).st_mtime_ns)
    except OSError:
        return ""
    if key in _PRODUCT_CACHE:
        return _PRODUCT_CACHE[key]
    out = ""
    try:
        import ctypes
        from ctypes import wintypes as W
        v = ctypes.WinDLL("version")
        v.GetFileVersionInfoSizeW.argtypes = [W.LPCWSTR, ctypes.c_void_p]
        v.GetFileVersionInfoW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, ctypes.c_void_p]
        v.VerQueryValueW.argtypes = [ctypes.c_void_p, W.LPCWSTR, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(W.UINT)]
        n = v.GetFileVersionInfoSizeW(p, None)
        if n:
            buf = ctypes.create_string_buffer(n)
            if v.GetFileVersionInfoW(p, 0, n, buf):
                ptr, ln = ctypes.c_void_p(), W.UINT()
                langs = []
                if v.VerQueryValueW(buf, "\\VarFileInfo\\Translation", ctypes.byref(ptr), ctypes.byref(ln)) and ln.value >= 4:
                    arr = ctypes.cast(ptr, ctypes.POINTER(W.WORD * (ln.value // 2))).contents
                    langs = [f"{arr[i]:04x}{arr[i + 1]:04x}" for i in range(0, len(arr) - 1, 2)]
                for lang in langs + ["040904b0", "040904e4"]:
                    for field in ("ProductName", "FileDescription"):
                        if v.VerQueryValueW(buf, f"\\StringFileInfo\\{lang}\\{field}", ctypes.byref(ptr), ctypes.byref(ln)) and ln.value:
                            out = ctypes.wstring_at(ptr, ln.value).rstrip("\0").strip().lower()
                            if out:
                                break
                    if out:
                        break
    except Exception:
        out = ""
    _PRODUCT_CACHE[key] = out
    return out


def _product_ok(p, e):
    """False when the exe says it is a different program (e.g. melonDS renamed to Azahar.exe)."""
    want = [w.lower() for w in e.get("product") or []]
    if not want:
        return True
    name = product_name(p).replace(" ", "")
    return not name or any(w.replace(" ", "") in name for w in want)


def find_exe(eid, e):
    """A registered exe path, a known executable name in emulators/<folder>/ (or up to two folders below, e.g.
    ryujinx/ryujinx-canary-x-win_x64/publish/ from Windows "Extract All"), or (Windows)
    any .exe in an emulators/ subfolder whose ProductName says it is this emulator, whatever it is called."""
    if e.get("core"):
        # 🕹 A RetroArch core ("core": "fuse"): installed when RetroArch is found AND it has that core.
        ra = find_retroarch()
        return ra["exe"] if ra and retroarch_core(ra, e["core"]) else None
    if e.get("exe"):
        p = resolve_path(e["exe"])
        return p if p.is_file() else None
    names = {n.lower() for n in (e.get("win") if WIN else e.get("nix")) or []}
    for folder in e.get("folders") or [eid]:
        base = emu_dir() / folder
        hit = _look(base, names, eid, 2, e) or _from_versions(base, e, names)
        if hit:
            return hit
    if WIN and e.get("product"):
        want = [w.lower().replace(" ", "") for w in e["product"]]
        try:
            subs = sorted((x for x in os.scandir(emu_dir()) if x.is_dir() and not x.name.startswith(".")), key=lambda x: x.name.lower())
        except OSError:
            subs = []
        for d in subs:
            hit = _look_product(d.path, want, 1)
            if hit:
                return hit
    return None


# 🕹 RetroArch: one install, many consoles. Each catalog emulator with "core" (e.g. "ra_fuse") is RetroArch + that core.
# Where RetroArch is looked for, first hit wins (read only; RetroDuck never changes RetroArch's own retroarch.cfg):
#   1. emulators/apps.json "retroarch" (python apps.py set-retroarch <folder or exe>)   2. RETROARCH_DIR in .env
#   3. emulators/retroarch/   4. every Steam library (steamapps/common/RetroArch)   5. the usual install folders.
RA_EXE = "retroarch.exe" if WIN else "retroarch"
_RA_CACHE = {}


def _ra_at(p):
    """retroarch(.exe) in folder p (or p itself when it is the program), one level down at most (zip folders)."""
    if not p:
        return None
    p = Path(os.path.expandvars(os.path.expanduser(str(p))))
    if p.is_file():
        return p if p.name.lower() == RA_EXE else None
    hit = _look(p, {RA_EXE}, "", 1)
    return hit


def steam_libraries():
    """Steam library folders: the Steam install (registry SteamPath, or the default folder) + steamapps/libraryfolders.vdf."""
    roots = []
    if WIN:
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as k:
                roots.append(Path(winreg.QueryValueEx(k, "SteamPath")[0]))
        except OSError:
            pass
        roots += [Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Steam"]
    else:
        roots += [Path.home() / ".steam" / "steam", Path.home() / ".local" / "share" / "Steam"]
    libs = []
    for r in roots:
        libs.append(r)
        try:
            vdf = (r / "steamapps" / "libraryfolders.vdf").read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        libs += [Path(m.replace("\\\\", "\\")) for m in re.findall(r'"path"\s+"([^"]+)"', vdf)]
    out, seen = [], set()
    for lib in libs:
        key = str(lib).lower().rstrip("\\/")
        if key not in seen:
            seen.add(key)
            out.append(lib)
    return out


def find_retroarch():
    """{"exe": Path, "dir": Path, "from": "..."} or None. Cached for 30 s (status() asks once per core)."""
    now = time.time()
    if _RA_CACHE.get("t", 0) > now - 30:
        return _RA_CACHE["v"]
    tries = [("apps.json", load_user().get("retroarch")), ("RETROARCH_DIR", os.environ.get("RETROARCH_DIR")),
             ("emulators/retroarch", emu_dir() / "retroarch")]
    tries += [(f"Steam library {lib}", lib / "steamapps" / "common" / "RetroArch") for lib in steam_libraries()]
    if WIN:
        tries += [("standard install", Path(r"C:\RetroArch-Win64")), ("standard install", Path(r"C:\RetroArch")),
                  ("standard install", Path(os.environ.get("APPDATA", "")) / "RetroArch")]
    else:
        tries += [("standard install", Path("/usr/bin")), ("standard install", Path("/usr/local/bin"))]
    v = None
    for src, p in tries:
        exe = _ra_at(p) if isinstance(p, (str, Path)) and str(p) else None
        if exe:
            v = {"exe": exe, "dir": exe.parent, "from": src}
            break
    if not v and not WIN:
        # 🐧 Flatpak RetroArch (Bazzite, SteamOS, EmuDeck install it this way): the exported launcher; its cores live
        # in the app's own config folder. 🍎 macOS: RetroArch.app; cores in ~/Library/Application Support/RetroArch.
        for b in FLATPAK_BINS:
            fp = b / "org.libretro.RetroArch"
            if fp.exists():
                v = {"exe": fp, "dir": Path.home() / ".var" / "app" / "org.libretro.RetroArch" / "config" / "retroarch",
                     "from": "Flatpak"}
                break
        mac = Path("/Applications/RetroArch.app/Contents/MacOS/RetroArch")
        if not v and mac.is_file():
            v = {"exe": mac, "dir": Path.home() / "Library" / "Application Support" / "RetroArch", "from": "macOS app"}
    _RA_CACHE.update(t=now, v=v)
    return v


def retroarch_core(ra, core):
    """The core file (cores/<core>_libretro.dll|.so|.dylib) of RetroArch install ra, or None."""
    if not re.fullmatch(r"[a-z0-9_]+", str(core or "")):
        return None
    ext = "dll" if WIN else ("dylib" if sys.platform == "darwin" else "so")
    dirs = [ra["dir"] / "cores"]
    if not WIN:
        dirs += [Path.home() / ".config" / "retroarch" / "cores", Path("/usr/lib/libretro"), Path("/usr/lib/x86_64-linux-gnu/libretro"),
                 Path.home() / ".var" / "app" / "org.libretro.RetroArch" / "config" / "retroarch" / "cores",
                 Path.home() / "Library" / "Application Support" / "RetroArch" / "cores"]
    for d in dirs:
        f = d / f"{core}_libretro.{ext}"
        if f.is_file():
            return f
    return None


def retroarch_firmware(ra, core):
    """🧩 The BIOS files a core lists in RetroArch's info/<core>_libretro.info (firmwareN_path) that are missing from
    RetroArch's system folder: copied there from the hub's roms/bios folder (any sub-folder, matched by file name).
    Never overwrites. Returns the files copied (for the launch log)."""
    import shutil
    info = ra["dir"] / "info" / f"{core}_libretro.info"
    try:
        text = info.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    want = re.findall(r'^firmware\d+_path\s*=\s*"([^"]+)"', text, re.M)
    if not want:
        return []
    system = ra["dir"] / "system"
    cfg = ra["dir"] / "retroarch.cfg"
    try:
        m = re.search(r'^system_directory\s*=\s*"([^"]*)"', cfg.read_text(encoding="utf-8", errors="replace"), re.M)
        if m and m.group(1) and m.group(1) != "default":
            v = m.group(1)
            system = ra["dir"] / v[2:].lstrip("\\/") if v.startswith(":") else Path(v)
    except OSError:
        pass
    bios = Path(os.environ.get("ROMS_DIR") or ROOT / "roms") / "bios"
    copied = []
    for rel in want:
        dst = system / rel
        if dst.exists() or ".." in Path(rel).parts:
            continue
        name = Path(rel).name.lower()
        src = next((p for pat in ("*", "*/*", "*/*/*") for p in bios.glob(pat) if p.is_file() and p.name.lower() == name), None)
        if src:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied.append(str(dst))
    return copied


RA_HUB_CFG = {
    # Appended on top of the player's own retroarch.cfg for this run only (--appendconfig); with
    # config_save_on_exit off, RetroArch doesn't write these into retroarch.cfg when it closes.
    "config_save_on_exit": "false",
    "video_fullscreen": "false",          # a window the hub can capture and stream
    "pause_nonactive": "false",           # keep running while the browser has focus
    "input_autodetect_enable": "true",    # guests' virtual Xbox pads get mapped automatically
    "menu_show_load_content_animation": "false",
}


def retroarch_hub_cfg():
    f = ROOT / "cache" / "retroarch-hub.cfg"
    text = "# Written by RetroDuck for each RetroArch launch (--appendconfig). Safe to delete.\n" + \
           "".join(f'{k} = "{v}"\n' for k, v in RA_HUB_CFG.items())
    try:
        if not f.is_file() or f.read_text(encoding="utf-8") != text:
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(text, encoding="utf-8")
    except OSError:
        return None
    return f


def set_retroarch(p):
    """Remember where RetroArch is (a folder or retroarch.exe); "" = find it automatically again."""
    u = load_user()
    if not p:
        u.pop("retroarch", None)
        save_user(u)
        _RA_CACHE.clear()
        return {"ok": True, "retroarch": find_retroarch() and str(find_retroarch()["exe"])}
    exe = _ra_at(p)
    if not exe:
        raise SystemExit(f"{RA_EXE} wasn't found in {p}.")
    u["retroarch"] = str(exe.parent)
    save_user(u)
    _RA_CACHE.clear()
    return {"ok": True, "retroarch": str(exe)}


def retroarch_status():
    """For `apps.py retroarch`: where RetroArch was found and which catalog cores it has (file names, no paths)."""
    _, emulators, _ = load_catalog()
    ra = find_retroarch()
    cores = {eid: {"core": e["core"], "label": e.get("label", eid), "installed": bool(ra and retroarch_core(ra, e["core"]))}
             for eid, e in emulators.items() if e.get("core")}
    return {"ok": True, "found": bool(ra), "from": ra["from"] if ra else None, "exe": str(ra["exe"]) if ra else None, "cores": cores}


def _from_versions(base, e, names):
    """An emulator build managed by its own launcher (shadPS4 Qt launcher: launcher/versions.json, a list of
    {"name", "path", "date", ...} where path is the build's exe or its folder). The last listed build that exists
    wins (the launcher adds new downloads at the end)."""
    for rel in e.get("versions_json") or []:
        f = base / rel
        try:
            items = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for v in reversed(items if isinstance(items, list) else []):
            p = Path(str(v.get("path", ""))) if isinstance(v, dict) else None
            if not p or not str(p):
                continue
            if not p.is_absolute():
                p = f.parent / p
            if p.is_dir():
                p = next((p / n for n in os.listdir(p) if n.lower() in names), p)
            if p.is_file() and p.name.lower() in names:
                return p
    return None


def workdir_for(e, exe):
    """The working folder for an emulator. Default: the exe's folder. "workdir_near": the nearest folder above the
    exe holding one of these files (shadPS4: its Qt launcher's folder, whose "user" folder holds the settings,
    saves and system modules the launcher set up; the launcher starts the emulator from there too)."""
    want = {n.lower() for n in e.get("workdir_near") or []}
    if want:
        for d in [exe.parent, *exe.parents]:
            try:
                if any(n.lower() in want for n in os.listdir(d)):
                    return d
            except OSError:
                continue
            if d == emu_dir() or d.parent == d:
                break
    return exe.parent


def find_near(e, game_dir):
    """An emulator kept next to its games instead of in emulators/: its catalog "near_game" lists folders,
    relative to the game file's folder, that may hold the exe (TeknoParrot: UserProfiles/.. is its own folder)."""
    names = {n.lower() for n in (e.get("win") if WIN else e.get("nix")) or []}
    for rel in e.get("near_game") or []:
        hit = _look(Path(game_dir) / rel, names, "", 0)
        if hit:
            return hit
    return None


def near_game_exe(sid, e):
    """status(): for a "near_game" emulator, look beside the console's library folder (library-folders.json)."""
    if not e.get("near_game"):
        return None
    folders = read_json(Path(__file__).resolve().parent / "library-folders.json", {})
    d = folders.get(sid) if isinstance(folders, dict) else None
    return find_near(e, resolve_path(d)) if isinstance(d, str) and d else None


def _look(d, names, eid, depth, e=None):
    try:
        entries = sorted(os.scandir(d), key=lambda x: x.name.lower())
    except OSError:
        return None
    for x in entries:
        n = x.name.lower()
        if x.is_file() and (n in names or (not WIN and n.endswith(".appimage") and eid in n)):
            if e is None or _product_ok(x.path, e):
                return Path(x.path)
    if not WIN:
        # 🍎 A macOS app bundle dropped in the emulator's folder (emulators/dolphin/Dolphin.app).
        for x in entries:
            if x.is_dir() and x.name.lower().endswith(".app"):
                hit = mac_bundle_exe(x.path)
                if hit:
                    return hit
    if depth > 0:
        for x in entries:
            if x.is_dir() and not x.name.startswith(".") and not x.name.lower().endswith(".app"):
                hit = _look(x.path, names, eid, depth - 1, e)
                if hit:
                    return hit
    return None


def _look_product(d, want, depth):
    try:
        entries = sorted(os.scandir(d), key=lambda x: x.name.lower())
    except OSError:
        return None
    for x in entries:
        if x.is_file() and x.name.lower().endswith(".exe"):
            name = product_name(x.path).replace(" ", "")
            if name and any(w in name for w in want):
                return Path(x.path)
    if depth > 0:
        for x in entries:
            if x.is_dir() and not x.name.startswith("."):
                hit = _look_product(x.path, want, depth - 1)
                if hit:
                    return hit
    return None


def is_android(e):
    """Android games go through adb (core/runner/android.py): the built-in "android" entry, or an Android emulator
    the owner registered for the android console with add-emulator."""
    return e.get("kind") == "android" or "android" in (e.get("systems") or [])


def android_mod():
    sys.path.insert(0, str(ROOT / "core" / "runner"))      # the runner is started with python -I (no script dir on sys.path)
    import android
    return android


def ra_build(exe) -> str:
    """The RetroAchievements build an emulator folder holds, from the files RetroAchievements' integration puts next
    to the program (RA_Integration.dll / RA_Integration-x64.dll), or "" for a build without it. Names only, no paths."""
    try:
        d = Path(str(exe)).parent
        if not any((d / n).is_file() for n in ("RA_Integration.dll", "RA_Integration-x64.dll")):
            return ""
        if (d / "RAPrefs_LunaProject64.cfg").is_file() or (d / "LunaU.exe").is_file():
            return "Luna's Project64"
        if Path(str(exe)).stem.lower().startswith("project64"):
            return "RAProject64"
        return "its RetroAchievements build"
    except OSError:
        return ""


def status():
    systems, emulators, games = load_catalog()
    # Android counts as installed when adb is there: the device (emulator or phone) only has to exist at launch.
    found = {eid: (android_mod().tools(e, emu_dir())["adb"] if is_android(e) else find_exe(eid, e)) for eid, e in emulators.items()}
    for sid, s in systems.items():          # TeknoParrot kept beside its UserProfiles library folder
        for x in s["emulators"]:
            if not found.get(x) and x in emulators:
                found[x] = near_game_exe(sid, emulators[x])
    def other_os(eid):
        """True when built-in emulator eid has no build for this computer's system (catalog "os"), so it can't be found."""
        e = emulators.get(eid) or {}
        if found.get(eid) or e.get("core") or e.get("custom") or e.get("exe") or eid in ("android", "ouya"):
            return False
        return bool(e.get("os") and OS_NAME not in e["os"]) or not (e.get("win") if WIN else e.get("nix"))
    out_sys = {}
    for sid, s in systems.items():
        # One row per console: filled when ANY of its emulators is found, however it is installed. When none is,
        # name the first one that exists for this system (PS2 -> PCSX2), not a Windows-only one.
        usable = [x for x in s["emulators"] if not other_os(x)]
        pick = next((x for x in s["emulators"] if found.get(x)), None) or (usable or s["emulators"] or [None])[0]
        out_sys[sid] = {"label": s["label"], "emulator": pick,
                        "otherOs": bool(s["emulators"]) and not usable,
                        "emulatorLabel": emulators.get(pick, {}).get("label", pick) if pick else None,
                        # 🏆 the program's file name only (RetroAchievements builds are recognised by it), never its path
                        "exeName": Path(str(found.get(pick))).name if pick and found.get(pick) and not isinstance(found.get(pick), bool) else "",
                        # 🏆 RetroAchievements builds that keep the mainline program name (Luna's Project64 = Project64.exe)
                        "raBuild": ra_build(found.get(pick)) if pick and found.get(pick) and not isinstance(found.get(pick), bool) else "",
                        "installed": sid in ("pc", "webpage") or bool(pick and found.get(pick))}
    return {
        "ok": True,
        # otherOs: a built-in emulator with no build for this system (catalog "os"), so Check for Emus says
        # "Windows only" instead of "not found". os: where it exists (no "os" in the catalog = all three).
        "emulators": {eid: {"label": e.get("label", eid), "installed": bool(found[eid]), "custom": bool(e.get("custom")),
                            "otherOs": other_os(eid), "os": e.get("os") or ["windows", "linux", "mac"]}
                      for eid, e in emulators.items()},
        "systems": out_sys,
        "games": [{"id": gid, "name": g.get("name", gid), "installed": bool(g.get("exe") and resolve_path(g["exe"]).is_file())}
                  for gid, g in games.items()],
    }


# ------------------------------------------------------------------ container (Windows Job Object)
class WinJob:
    """Kill-on-close job containing this runner and everything it starts."""

    def __init__(self, name):
        import ctypes
        from ctypes import wintypes as W
        self.c, self.W = ctypes, W
        k = self.k = ctypes.WinDLL("kernel32", use_last_error=True)
        u = self.u = ctypes.WinDLL("user32", use_last_error=True)
        k.CreateJobObjectW.restype = W.HANDLE
        k.CreateJobObjectW.argtypes = [ctypes.c_void_p, W.LPCWSTR]
        k.SetInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD]
        k.QueryInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD, ctypes.c_void_p]
        k.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
        k.TerminateJobObject.argtypes = [W.HANDLE, W.UINT]
        k.GetCurrentProcess.restype = W.HANDLE
        k.CloseHandle.argtypes = [W.HANDLE]
        u.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
        u.GetWindowThreadProcessId.argtypes = [W.HWND, ctypes.POINTER(W.DWORD)]
        u.IsWindowVisible.argtypes = [W.HWND]

        # A job left over from an earlier run with the same name: end it first (one app at a time).
        for _ in range(20):
            h = k.CreateJobObjectW(None, name)
            if not h:
                raise OSError(ctypes.get_last_error(), "CreateJobObject failed")
            if ctypes.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
                break
            k.TerminateJobObject(h, 1)
            k.CloseHandle(h)
            time.sleep(0.15)
        else:
            raise OSError("an earlier app container is still closing")
        self.h = h

        class BASIC(ctypes.Structure):
            _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                        ("LimitFlags", W.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                        ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", W.DWORD),
                        ("Affinity", ctypes.c_size_t), ("PriorityClass", W.DWORD), ("SchedulingClass", W.DWORD)]

        class EXTENDED(ctypes.Structure):
            _fields_ = [("Basic", BASIC), ("IoInfo", ctypes.c_uint64 * 6), ("ProcessMemoryLimit", ctypes.c_size_t),
                        ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                        ("PeakJobMemoryUsed", ctypes.c_size_t)]

        info = EXTENDED()
        info.Basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not k.SetInformationJobObject(h, 9, ctypes.byref(info), ctypes.sizeof(info)):
            raise OSError(ctypes.get_last_error(), "SetInformationJobObject failed")
        # The runner joins first, so every process it starts is born inside the container (no race).
        if not k.AssignProcessToJobObject(h, k.GetCurrentProcess()):
            raise OSError(ctypes.get_last_error(), "AssignProcessToJobObject failed")

    def pids(self):
        c, W = self.c, self.W

        class LIST(c.Structure):
            _fields_ = [("Assigned", W.DWORD), ("InList", W.DWORD), ("Ids", c.c_size_t * 512)]

        lst = LIST()
        if not self.k.QueryInformationJobObject(self.h, 3, c.byref(lst), c.sizeof(lst), None):
            return set()
        return {int(lst.Ids[i]) for i in range(min(lst.InList, 512))} - {os.getpid()}

    def close_windows(self, extra=()):
        c, W = self.c, self.W
        mine = self.pids() | set(extra)
        proto = c.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

        def cb(hwnd, _):
            pid = W.DWORD()
            self.u.GetWindowThreadProcessId(hwnd, c.byref(pid))
            if pid.value in mine and self.u.IsWindowVisible(hwnd):
                self.u.PostMessageW(hwnd, 0x0010, 0, 0)  # WM_CLOSE: lets the emulator save settings / memory cards
            return True

        self.u.EnumWindows(proto(cb), 0)


# ------------------------------------------------------------------ headless windows (Windows)
class Offscreen:
    """Keeps the container's main windows just past the right edge of the desktop, so the emulator doesn't sit
    on screen as a second window: the host's browser captures it (Windows Graphics Capture keeps working for
    windows that are off-screen but not minimised) and shows it in the page. "show" puts them back where they
    were; they are also put back before the program is closed, so it doesn't save an off-screen position."""

    def __init__(self, job):
        import ctypes
        from ctypes import wintypes as W
        self.c, self.W, self.job = ctypes, W, job
        u = self.u = ctypes.WinDLL("user32", use_last_error=True)
        try:
            u.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
            u.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        except AttributeError:
            pass

        class RECT(ctypes.Structure):
            _fields_ = [("left", W.LONG), ("top", W.LONG), ("right", W.LONG), ("bottom", W.LONG)]

        self.RECT = RECT
        u.GetWindowRect.argtypes = [W.HWND, ctypes.POINTER(RECT)]
        u.SetWindowPos.argtypes = [W.HWND, W.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.UINT]
        u.GetWindowThreadProcessId.argtypes = [W.HWND, ctypes.POINTER(W.DWORD)]
        u.IsWindowVisible.argtypes = [W.HWND]
        u.IsIconic.argtypes = [W.HWND]
        u.GetWindow.argtypes = [W.HWND, W.UINT]
        u.GetWindow.restype = W.HWND
        u.GetWindowTextLengthW.argtypes = [W.HWND]
        u.GetWindowLongW.argtypes = [W.HWND, ctypes.c_int]
        u.ShowWindow.argtypes = [W.HWND, ctypes.c_int]
        u.SetForegroundWindow.argtypes = [W.HWND]
        self.home = {}        # hwnd -> (x, y) where it was before we moved it
        self.hidden = True
        self.lock = threading.Lock()

    def _dpi(self):
        try:
            self.u.SetThreadDpiAwarenessContext(self.c.c_void_p(-4))  # per-monitor v2: real pixel coordinates
        except (AttributeError, OSError):
            pass

    def windows(self):
        c, W, mine = self.c, self.W, self.job.pids()
        found = []
        proto = c.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

        def cb(hwnd, _):
            pid = W.DWORD()
            self.u.GetWindowThreadProcessId(hwnd, c.byref(pid))
            if pid.value not in mine or not self.u.IsWindowVisible(hwnd) or self.u.GetWindow(hwnd, 4):  # GW_OWNER: dialogs stay
                return True
            if self.u.GetWindowLongW(hwnd, -20) & 0x80:  # WS_EX_TOOLWINDOW
                return True
            r = self.RECT()
            self.u.GetWindowRect(hwnd, c.byref(r))
            if r.right - r.left >= 160 and r.bottom - r.top >= 120 and self.u.GetWindowTextLengthW(hwnd) > 0:
                found.append((hwnd, r))
            return True

        self.u.EnumWindows(proto(cb), 0)
        return found

    def apply(self):
        """Move windows that are on screen off it (when hidden), or back home (when shown)."""
        with self.lock:
            self._dpi()
            vx, vw = self.u.GetSystemMetrics(76), self.u.GetSystemMetrics(78)  # virtual screen left, width
            edge = vx + vw + 64
            flags = 0x0001 | 0x0004 | 0x0010  # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
            for hwnd, r in self.windows():
                if self.u.IsIconic(hwnd):
                    if not self.hidden:
                        continue
                    self.u.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE: a minimised window can't be captured
                    continue
                if self.hidden and r.left < edge:
                    self.home.setdefault(hwnd, (r.left, r.top))
                    self.u.SetWindowPos(hwnd, None, edge, max(0, r.top), 0, 0, flags)
                elif not self.hidden and hwnd in self.home:
                    x, y = self.home.pop(hwnd)
                    self.u.SetWindowPos(hwnd, None, x, y, 0, 0, flags & ~0x0010)
                    self.u.SetForegroundWindow(hwnd)

    def set_hidden(self, hidden):
        self.hidden = hidden
        self.apply()
        emit(t="window", hidden=hidden)

    def loop(self, stop):
        started = time.time()
        while not stop.is_set():
            if self.hidden:
                try:
                    self.apply()
                except OSError:
                    pass
            stop.wait(0.3 if time.time() - started < 30 else 1.5)  # catch the first window fast


# ------------------------------------------------------------------ run
def emit(**m):
    sys.stdout.write(json.dumps(m) + "\n")
    sys.stdout.flush()


def unquote(a):
    """Launch options are passed to the program as a list (Windows adds the quoting itself), so quotes the user
    typed around a token, like "{game}" or '--fullscreen', must go: left in, they reach the emulator as part of
    the path and it can't open the game."""
    a = str(a).strip()
    while len(a) >= 2 and a[0] == a[-1] and a[0] in "\"'":
        a = a[1:-1].strip()
    return a


def split_args(s):
    """Split typed launch options like `--fullscreen "{game}"`, keeping quoted parts (with spaces) together and
    backslashes as they are (Windows paths)."""
    return [unquote(t) for t in re.findall(r'"[^"]*"|\'[^\']*\'|\S+', s or "") if unquote(t)]


LINK_KEYS = {
    "host": re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$"),     # never starts with "-": it can't become an emulator option
    "port": re.compile(r"^\d{1,5}$"),
    "players": re.compile(r"^[2-4]$"),
    "role": re.compile(r"^(server|client)$"),
    "iface": re.compile(r"^\d{1,3}(\.\d{1,3}){3}$"),     # this PC's own address on the shared network (Xenia System Link)
}


def parse_link(items):
    """["host=1.2.3.4", "port=5738", ...] -> dict, every value checked (they end up on a command line)."""
    out = {}
    for it in items or []:
        k, _, v = str(it).partition("=")
        k = k.strip().lower()
        if k not in LINK_KEYS or not LINK_KEYS[k].match(v):
            raise SystemExit(f"bad link setting {it!r}")
        if k == "port" and not 1 <= int(v) <= 65535:
            raise SystemExit(f"bad link port {v!r}")
        out[k] = v
    return out


# ------------------------------------------------------------------ Dolphin: GBA (Integrated) mode
# Four Swords Adventures and other GameCube games played with Game Boy Advance controllers. Dolphin (with mGBA built in)
# turns a controller port into an emulated GBA when [Core] SIDevice<n> = 13 (SIDEVICE_GC_GBA_EMULATED) and needs the
# player's own GBA BIOS in [GBA] BIOS (Source/Core/Core/Config/MainSettings.cpp). RetroDuck sets both with Dolphin's
# own -C options and runs it with its own user folder (-u), so the owner's normal Dolphin settings are never changed.
# The GBA controls (GBA.ini, InputConfig "GBA", sections GBA1..GBA4) map GBA n to XInput pad n-1 (the host's pad and
# the guests' virtual pads); a GBA.ini the owner edited in Dolphin is kept.
GBA_SIDEVICE = 13
GBA_MARK = "retrohub-gba.txt"


def dolphin_gba_user(exe):
    return exe.parent / "retrohub-gba-user"


def write_gba_controls(user, players):
    cfg = user / "Config" / "GBA.ini"
    mark = user / GBA_MARK
    if cfg.is_file() and not mark.is_file():
        return  # the owner set it up themselves in Dolphin
    if cfg.is_file() and mark.is_file() and cfg.stat().st_mtime > mark.stat().st_mtime + 2:
        return  # changed in Dolphin after RetroDuck wrote it
    lines = []
    for i in range(4):
        q = lambda n: f"`{n}`"
        lines += [f"[GBA{i + 1}]", f"Device = XInput/{i}/Gamepad",
                  f"Buttons/B = {q('Button A')}", f"Buttons/A = {q('Button B')}",
                  f"Buttons/L = {q('Shoulder L')} | {q('Trigger L')}", f"Buttons/R = {q('Shoulder R')} | {q('Trigger R')}",
                  f"Buttons/SELECT = {q('Back')}", f"Buttons/START = {q('Start')}",
                  f"D-Pad/Up = {q('Pad N')} | {q('Left Y+')}", f"D-Pad/Down = {q('Pad S')} | {q('Left Y-')}",
                  f"D-Pad/Left = {q('Pad W')} | {q('Left X-')}", f"D-Pad/Right = {q('Pad E')} | {q('Left X+')}", ""]
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cfg.write_text("\n".join(lines), encoding="utf-8")
    mark.write_text("RetroDuck wrote Config/GBA.ini (GBA n = XInput pad n-1). Change it in Dolphin: Controllers > GBA (Integrated) > Configure;\n"
                    "RetroDuck then keeps your version. Delete this file and GBA.ini to get RetroDuck's mapping back.\n", encoding="utf-8")


def dolphin_gba_args(exe, bios, players):
    bios = Path(bios)
    if not bios.is_file() or bios.stat().st_size != 16384:
        raise SystemExit("GBA mode needs your own GBA BIOS (gba_bios.bin, 16 KB) dumped from a Game Boy Advance or DS.")
    players = max(1, min(4, int(players or 4)))
    user = dolphin_gba_user(exe)
    write_gba_controls(user, players)
    args = ["-u", str(user)]
    for i in range(4):
        args += ["-C", f"Dolphin.Core.SIDevice{i}={GBA_SIDEVICE if i < players else 0}"]
    args += ["-C", f"Dolphin.GBA.BIOS={bios}"]
    return args


def dolphin_netplay(bios, players=4, nickname="", host_code="", buffer=0):
    """Open Dolphin's normal window set up for GBA netplay (Four Swords Adventures with every player on their own PC):
    the GBA ports and BIOS as in dolphin_gba_args, plus [NetPlay] HideRemoteGBAs (nobody sees another player's GBA),
    traversal (no port forwarding), the player's nickname, the pad buffer and, to join, the host's code pre-filled
    (Source/Core/Core/Config/NetplaySettings.cpp). Dolphin has no command line for hosting or joining, so the player
    still presses Host or Join in Tools > Start NetPlay. Started on its own (not tied to the hub)."""
    import subprocess
    _, emulators, _ = load_catalog()
    exe = find_exe("dolphin", emulators["dolphin"]) if "dolphin" in emulators else None
    if not exe:
        raise SystemExit("Dolphin isn't installed (emulators/dolphin/).")
    args = dolphin_gba_args(exe, bios, players)
    nick = re.sub(r"[^\w .-]", "", str(nickname or ""))[:30]
    code = str(host_code or "").strip()
    if code and not re.fullmatch(r"[0-9a-fA-F]{8}", code):
        raise SystemExit("A Dolphin host code is 8 letters/digits (0-9, a-f), shown in the host's NetPlay window.")
    sets = {"HideRemoteGBAs": "True", "TraversalChoice": "traversal"}
    if nick:
        sets["Nickname"] = nick
    if code:
        sets["HostCode"] = code.lower()
    if buffer:
        sets["BufferSize"] = str(max(1, min(40, int(buffer))))
    for k, v in sets.items():
        args += ["-C", f"Dolphin.NetPlay.{k}={v}"]
    flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) if WIN else 0
    proc = subprocess.Popen([str(exe), *args], cwd=str(exe.parent), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, creationflags=flags, start_new_session=not WIN)
    return {"ok": True, "pid": proc.pid, "settings": sets, "user": str(dolphin_gba_user(exe))}


# ------------------------------------------------------------------ emulator adapters (core/runner/adapters)
# Pre-flight checks and automatic setup (controller profiles per seat, quality-of-life settings) before a launch.
# Rules for touching an emulator's files are in core/runner/adapters/base.py; the record is emulators/provision.json.
def adapters_mod():
    sys.path.insert(0, str(ROOT / "core" / "runner"))      # the runner is started with python -I
    import adapters
    return adapters


def provision_state():
    return adapters_mod().State(emu_dir() / "provision.json")


def adapter_for(app, state=None):
    _, emulators, _ = load_catalog()
    if app not in emulators:
        raise SystemExit(f"Unknown emulator {app!r}.")
    e = emulators[app]
    mod = adapters_mod()

    def finder(game=None):
        return find_exe(app, e) or (find_near(e, Path(game).parent) if game else None)
    return mod.get_adapter(app, e, finder, emu_dir(), state or provision_state(),
                           cemu_paths=cemu_paths, pretendo_status=pretendo_status)


def emulator_for_system(sid):
    st = status()
    s = st["systems"].get(sid)
    if not s or not s.get("emulator"):
        raise SystemExit(f"No emulator for console {sid!r}.")
    return s["emulator"]


def launch_context(players=1, headless=False, link=None, gba=None, fair=False):
    mod = adapters_mod()
    link = link or {}
    return mod.LaunchContext(players=int(link.get("players") or players or 1), headless=headless,
                             mode="link" if link else "stream", host=link.get("host", ""),
                             port=int(link.get("port") or 0), role=link.get("role", ""), lan_ip=link.get("iface", ""),
                             gba=bool(gba), fair=bool(fair))


def preflight(app, game=None, players=1, headless=False):
    if app in load_catalog()[2]:
        return {"ok": True, "emulator": app, "label": app, "pc": True, "checks": [], "blocking": False,
                "first_run_completed": True, "needs_provisioning": False}
    return adapter_for(app).report(game, launch_context(players, headless))


def provision(app, game=None, players=1, headless=False, dry_run=False, mark=True):
    a = adapter_for(app)
    ctx = launch_context(players, headless)
    out = a.apply(a.plan(ctx, game), dry_run=dry_run)
    checks = a.preflight(game)
    blocking = any(c.blocking and c.status != "ok" for c in checks)
    if mark and not dry_run and not blocking:
        a.mark_first_run()
    return {"ok": True, "emulator": app, "blocking": blocking, **out}


def achievements(app, on=None):
    """🏆 RetroAchievements in a native emulator: its state (on / signed in / hardcore; never the token), or switch
    it on/off (on=True/False). Signing in is done in the emulator itself (core/runner/adapters/achievements.py)."""
    adapters_mod()
    from adapters import achievements as ach   # the hub refuses this while a game runs (core/streaming/native.mjs)
    a = adapter_for(app)
    if on is None:
        return {"ok": True, "emulator": app, "label": a.label, **ach.status(a)}
    return {**ach.set_enabled(a, on), "label": a.label}


# 🏆 RetroAchievements emulators for the browser consoles. EmulatorJS can't earn achievements, so a player who wants
# them can add an emulator RetroAchievements approves (downloaded by the owner from its official site) as a new
# native console that plays the same files, e.g. "NES (RANes)". The program must be one of these clients.
RA_CLIENTS = [
    (r"^retroarch", "RetroArch"), (r"^ralibretro", "RALibretro"), (r"^ra(p64|project64)", "RAProject64"), (r"^ravba", "RAVBA"),
    (r"^rasnes9x", "RASnes9x"), (r"^ranes", "RANes"), (r"^rameka", "RAMeka"), (r"^duckstation", "DuckStation"),
]


def add_ra_emulator(console, exe, core="", label=""):
    import re as _re
    bs = read_json(ROOT / "core" / "browser-systems.json", {}).get("systems", {})
    console = str(console or "").strip()
    if console not in bs:
        raise SystemExit(f"Pick a browser console: {', '.join(bs)}")
    exe = check_exe(exe)
    name = next((n for pat, n in RA_CLIENTS if _re.match(pat, exe.name, _re.I)), None)
    if not name:
        raise SystemExit(f"{exe.name} isn't a RetroAchievements emulator RetroDuck knows ({', '.join(n for _, n in RA_CLIENTS)}). "
                         "Download one from retroachievements.org/download.php or retroarch.com.")
    args = ["{game}"]
    if name == "RetroArch":
        if not core:
            raise SystemExit("RetroArch needs --core: the core file for this console (RetroArch's cores folder, e.g. mesen_libretro.dll).")
        c = Path(core)
        if not c.is_absolute():
            c = exe.parent / "cores" / c.name
        if not c.is_file():
            raise SystemExit(f"Core not found: {c}")
        args = ["-L", str(c), "{game}"]
    sid = slug(f"{console}ra").replace("-", "")[:20]
    eid = slug(f"{name}-{console}")
    u = load_user()
    u["systems"][sid] = {"label": label or f"{bs[console].get('label', console)} ({name})", "ext": list(bs[console].get("ext", [])) + ["zip", "7z"],
                         "dirs": [sid], "emulators": [eid], "raOf": console}
    u["emulators"][eid] = {"label": name, "exe": store_path(exe), "args": args, "systems": [sid]}
    save_user(u)
    return {"ok": True, "system": sid, "emulator": eid, "label": u["systems"][sid]["label"],
            "note": "Restart the hub, then pick this console under Console when hosting. Sign in to RetroAchievements inside "
                    f"{name} itself; RetroDuck never asks for that password."}


def first_boot(app):
    """Open the emulator with no game, on its own (not tied to the hub), for its first-run setup."""
    import subprocess
    cmd = adapter_for(app).first_boot_command()
    flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) if WIN else 0
    proc = subprocess.Popen(cmd, cwd=str(Path(cmd[0]).parent), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, creationflags=flags, start_new_session=not WIN)
    return {"ok": True, "pid": proc.pid, "exe": cmd[0]}


def build_command(app, game, link=None, gba=None, players=1, headless=False, fair=False):
    systems, emulators, games = load_catalog()
    if app in games:
        g = games[app]
        exe = resolve_path(g.get("exe", ""))
        args = [unquote(a) for a in g.get("args", []) if unquote(a)]
        cwd = resolve_path(g["workdir"]) if g.get("workdir") else exe.parent
        label = g.get("name", app)
    elif app in emulators:
        e = emulators[app]
        lk = e.get("link") or {}
        if link and lk.get("win"):
            # The link mode needs its own build of the emulator (Xenia: the Canary netplay fork for System Link).
            exe = find_exe(app, {"win": lk["win"], "nix": lk.get("nix") or [], "folders": lk.get("folders") or [app]})
            if not exe:
                raise SystemExit(f"{e.get('label', app)}: this needs {' or '.join(lk['win'])} in emulators/"
                                 f"{(lk.get('folders') or [app])[0]}/ or emulators/{app}/ (see emulators/README.md).")
        else:
            exe = find_exe(app, e) or (find_near(e, Path(game).parent) if game else None)
        if not exe and e.get("core"):
            ra = find_retroarch()
            if not ra:
                raise SystemExit("RetroArch wasn't found: install it (retroarch.com or Steam), put it in emulators/retroarch/, "
                                 "or run: python apps.py set-retroarch <its folder>.")
            raise SystemExit(f"RetroArch has no '{e['core']}' core yet. Get it in RetroArch > Online Updater > Core Downloader. "
                             f"The Steam copy only offers the cores listed as free DLC on its store page; for others use "
                             f"RetroArch from retroarch.com (python apps.py set-retroarch <its folder>).")
        if not exe:
            raise SystemExit(f"{e.get('label', app)} isn't installed (emulators/{(e.get('folders') or [app])[0]}/).")
        tpl = [unquote(a) for a in e.get("args", ["{game}"]) if unquote(a)]
        if e.get("core"):
            core = retroarch_core(find_retroarch(), e["core"])
            try:
                got = retroarch_firmware(find_retroarch(), e["core"])
                if got:
                    emit(t="provision", written=got, kept=[], args=[])
            except Exception as err:  # noqa: BLE001 - BIOS copying never stops a launch
                emit(t="provision", error=f"BIOS copy skipped: {err}")
            tpl = [a.replace("{core}", str(core)) for a in tpl]
            cfg = retroarch_hub_cfg()
            if cfg:
                tpl = tpl[:-1] + ["--appendconfig", str(cfg)] + tpl[-1:] if tpl and "{game" in tpl[-1] else tpl + ["--appendconfig", str(cfg)]
        # An adapter may pick the game arguments itself (Vita3K: install the game folder the first time, then
        # start it by its title ID).
        try:
            own = getattr(adapter_for(app), "game_args", None)
        except Exception:  # noqa: BLE001
            own = None
        own_args = own(game) if own and game is not None else None
        if own_args is not None:
            args = list(own_args)
        elif game is None:
            args = [a for a in tpl if "{game" not in a and a != "--"]
        else:
            # {game} = the full path, {game_file} = just its file name (TeknoParrot: --profile=<Game>.xml)
            args = [a.replace("{game_file}", Path(game).name).replace("{game}", game) for a in tpl]
            if not any("{game" in a for a in tpl):
                args.append(game)
        if e.get("link") and game and "=" in game:
            # VBA-M reads every NAME=VALUE argument as a setting, so a game path with "=" would not load.
            raise SystemExit(f"{e.get('label', app)} can't open a game whose path contains '=': rename {Path(game).name!r} or its folder.")
        if link:
            # Network link cable (e.g. VBA-M): the emulator's "link" block lists extra arguments with
            # {link_host} {link_port} {link_players} {link_role} filled in from the hub's link session.
            if not e.get("link"):
                raise SystemExit(f"{e.get('label', app)} has no network link support in the catalog.")
            lt = e["link"].get("args") or []     # may be empty when the adapter adds the arguments (Xenia)
            vals = {"link_host": link.get("host", ""), "link_port": link.get("port", ""),
                    "link_players": link.get("players", "2"), "link_role": link.get("role", "client")}
            for a in lt:
                for k, v in vals.items():
                    a = a.replace("{" + k + "}", v)
                args.append(a)
        if gba:
            if app != "dolphin":
                raise SystemExit("GBA mode is only for Dolphin (GameCube).")
            args = dolphin_gba_args(exe, gba["bios"], gba.get("players", 4)) + args
        # Adapter: only this run's arguments (and BIOS copies / fair-play files, which never replace a file).
        # 🔒 A launch NEVER writes the emulator's own config or controller profiles: that happens only when the
        # owner presses "Set up and start" in the pre-flight wizard (apps.py provision). What setup would still
        # change is reported as "setup-needed". Never stops a launch: a failure is reported, the emulator starts.
        try:
            a = adapter_for(app)
            plan = a.plan(launch_context(players, headless, link, gba, fair), game)
            res = a.apply(plan, launch_only=True)
            args = plan.args + args
            ctx = launch_context(players, headless, link, gba, fair)
            emit(t="provision", written=[c["target"] for c in res["changes"] if c["applied"] == "written"],
                 kept=[c["target"] for c in res["changes"] if c["applied"] == "kept-yours"], args=plan.args,
                 **({"fair": a.online_lock(ctx, game).manual} if ctx.fair else {}))   # 🤝 what the lock can't do itself
        except Exception as err:  # noqa: BLE001
            emit(t="provision", error=f"automatic setup skipped: {err}")
        cwd = workdir_for(e, exe)
        label = e.get("label", app)
    else:
        raise SystemExit(f"Unknown app {app!r}. See: python apps.py list")
    if not exe or not exe.is_file():
        raise SystemExit(f"{label}: program not found ({exe}).")
    if WIN and exe.suffix.lower() != ".exe":
        # .bat/.cmd go through cmd.exe, which re-parses arguments; only real programs are started.
        raise SystemExit(f"{label}: only .exe programs can be started ({exe.name}).")
    return label, [str(exe), *args], str(cwd)


def run_android(app, e, game, job, headless=False):
    """An Android game: install it with adb, start it, show it (scrcpy or the emulator's window), wait for it to close."""
    import subprocess
    if not game:
        raise SystemExit("Pick an Android game (.apk, .apks or .xapk).")
    and_ = android_mod()
    container = WinJob(job) if WIN and job else None
    offscreen = Offscreen(container) if headless and container else None
    stop = threading.Event()
    started = []

    def watch_stdin():
        for line in sys.stdin:
            cmd = line.strip()
            if cmd == "stop":
                break
            if offscreen and cmd in ("show", "hide"):
                try:
                    offscreen.set_hidden(cmd == "hide")
                except OSError:
                    pass
        stop.set()

    threading.Thread(target=watch_stdin, daemon=True).start()
    if offscreen:
        threading.Thread(target=offscreen.loop, args=(stop,), daemon=True).start()

    def popen(cmd, cwd):
        p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=not WIN)
        started.append(p)
        return p

    def close_started():
        if offscreen:
            try:
                offscreen.hidden = False
                offscreen.apply()
            except OSError:
                pass
        live = [p for p in started if p.poll() is None]
        if container:
            container.close_windows(extra=tuple(p.pid for p in live))
        else:
            import signal
            for p in live:
                try:
                    os.killpg(p.pid, signal.SIGTERM)
                except OSError:
                    pass
        deadline = time.time() + 5
        while any(p.poll() is None for p in live) and time.time() < deadline:
            time.sleep(0.2)
        for p in live:
            if p.poll() is None:
                try:
                    p.kill()
                except OSError:
                    pass

    result = and_.run(e, game, emu_dir(), job, emit, popen, stop.wait, close_started, label=e.get("label", app))
    emit(**({"t": "stopped", "forced": False} if result == "stopped" else {"t": "exited", "code": 0}))
    sys.stdout.flush()
    os._exit(0)


def run(app, game, job, link=None, headless=False, gba=None, players=1, fair=False):
    import subprocess
    _, emulators, _ = load_catalog()
    if app in emulators and is_android(emulators[app]):
        if link or gba:
            raise SystemExit("Android games have no link cable or GBA mode.")
        return run_android(app, emulators[app], game, job, headless)
    label, cmd, cwd = build_command(app, game, link, gba, players=players, headless=headless, fair=fair)
    container = WinJob(job) if WIN and job else None
    offscreen = Offscreen(container) if headless and container else None
    proc = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            start_new_session=not WIN)
    emit(t="started", app=app, label=label, pid=proc.pid, container=bool(container))

    stop = threading.Event()

    def watch_stdin():  # "stop" from the hub, or the hub going away (EOF); "show" / "hide" for headless windows
        for line in sys.stdin:
            cmd = line.strip()
            if cmd == "stop":
                break
            if offscreen and cmd in ("show", "hide"):
                try:
                    offscreen.set_hidden(cmd == "hide")
                except OSError:
                    pass
        stop.set()

    threading.Thread(target=watch_stdin, daemon=True).start()
    if offscreen:
        threading.Thread(target=offscreen.loop, args=(stop,), daemon=True).start()

    def alive():
        if proc.poll() is None:
            return True
        # Launchers often start the real game and exit: keep going while anything is left in the container.
        return bool(container and container.pids())

    while alive() and not stop.is_set():
        stop.wait(0.5)

    if stop.is_set() and alive():
        if offscreen:  # back on screen first, so the emulator doesn't save an off-screen window position
            try:
                offscreen.hidden = False
                offscreen.apply()
            except OSError:
                pass
        if container:
            container.close_windows(extra=(proc.pid,))     # the program we started, even if it isn't in the container
        elif proc.poll() is None:
            import signal
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except OSError:
                pass
        deadline = time.time() + 5
        while alive() and time.time() < deadline:
            time.sleep(0.2)
        # Still open (an error dialog, a hung emulator): end it. Not only by closing the container's last handle,
        # which another process holding it (or a program that left the container) would quietly defeat.
        if WIN and alive():
            # The program we started first: the runner is inside the container too, so terminating the container
            # ends the runner as well, and a program that isn't inside it would be left running. That happens with
            # the Microsoft Store Python, whose child processes break away from job objects.
            if proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass
            if container:
                try:
                    container.k.TerminateJobObject(container.h, 1)
                except OSError:
                    pass
            time.sleep(0.3)
        if not WIN and proc.poll() is None:
            import signal
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
        emit(t="stopped", forced=alive())
    else:
        emit(t="exited", code=proc.poll())
    # Exiting closes the container's last handle: Windows ends anything still inside it.
    sys.stdout.flush()
    os._exit(0)


# ------------------------------------------------------------------ registry commands
def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:40] or "app"


def store_path(p):
    """Inside the emulators folder: stored relative (the folder can move). Elsewhere: absolute."""
    p = Path(p).expanduser().resolve()
    try:
        return p.relative_to(emu_dir()).as_posix()
    except ValueError:
        return str(p)


def check_exe(p):
    p = Path(str(p).strip().strip('"')).expanduser()
    if not p.is_file():
        raise SystemExit(f"Not a file: {p}")
    if WIN and p.suffix.lower() != ".exe":
        raise SystemExit("Pick the program's .exe (shortcuts and .bat files can't be contained).")
    return p


def add_game(name, exe, args):
    u = load_user()
    exe = check_exe(exe)
    gid = slug(name)
    systems, emulators, _ = load_catalog()
    if gid in emulators:
        gid = "game-" + gid
    u["games"][gid] = {"name": name.strip()[:80], "exe": store_path(exe), "args": list(args or [])}
    save_user(u)
    print(f"Added PC game '{name}' ({gid}). It shows in the hub's library under 'PC games' (restart not needed).")


def add_emulator(eid, exe, systems_csv, label, args, new_system):
    u = load_user()
    systems, emulators, _ = load_catalog()
    eid = slug(eid)
    exe = check_exe(exe)
    tpl = split_args(args) or ["{game}"]
    sys_ids = [s.strip() for s in (systems_csv or "").split(",") if s.strip()]
    if new_system:
        sid, slabel, ext, dirs = (new_system + ":::").split(":")[:4]
        sid = slug(sid).replace("-", "")
        u["systems"][sid] = {"label": slabel or sid, "ext": [x.strip().lower() for x in ext.split(",") if x.strip()],
                             "dirs": [x.strip() for x in dirs.split(",") if x.strip()] or [sid], "emulators": [eid]}
        sys_ids.append(sid)
        systems[sid] = u["systems"][sid]
    unknown = [s for s in sys_ids if s not in systems]
    if unknown or not sys_ids:
        raise SystemExit(f"Give --systems from: {', '.join(k for k in systems if k != 'pc')} (or --new-system id:Label:ext1,ext2:folder)")
    u["emulators"][eid] = {"label": label or eid, "exe": store_path(exe), "args": tpl, "systems": sys_ids}
    save_user(u)
    print(f"Added emulator {label or eid} ({eid}) for {', '.join(sys_ids)}. Restart the hub to pick up new consoles.")


# ------------------------------------------------------------------ 🔎 emulators installed on this PC (0.4.4.4)
# Many people install Dolphin, PCSX2, PPSSPP... with their installers instead of unzipping them into emulators/.
# discover_installs() looks (read only) in the usual install folders for a built-in emulator that isn't set up yet,
# by its known program names; use_install() remembers the one the owner picks (emulators/apps.json "paths").
_SUBDIRS = {}


def install_roots():
    if not WIN:
        return [Path("/Applications"), Path.home() / "Applications", Path("/opt"), Path.home() / ".local" / "share"]
    env = os.environ
    roots = [env.get("ProgramFiles"), env.get("ProgramW6432"), env.get("ProgramFiles(x86)"),
             str(Path(env["LOCALAPPDATA"]) / "Programs") if env.get("LOCALAPPDATA") else None, env.get("LOCALAPPDATA"),
             env.get("APPDATA"), str(Path.home() / "Emulators"), r"C:\Emulators"]
    out, seen = [], set()
    for r in roots:
        if r and r.lower() not in seen and Path(r).is_dir():
            seen.add(r.lower())
            out.append(Path(r))
    return out


def _subdirs(root):
    if root not in _SUBDIRS:
        try:
            _SUBDIRS[root] = [(x.name.lower().replace(" ", ""), Path(x.path)) for x in os.scandir(root) if x.is_dir() and not x.name.startswith(".")]
        except OSError:
            _SUBDIRS[root] = []
    return _SUBDIRS[root]


# 🐧🍎 Linux / macOS installs that don't live in a plain program folder:
#   Flatpak: each app exports a launcher named after its app id (org.DolphinEmu.dolphin-emu) in exports/bin.
#   apt / pacman / Homebrew: the program is on PATH (/usr/bin/pcsx2-qt, /opt/homebrew/bin/mgba).
#   macOS: X.app/Contents/MacOS/<CFBundleExecutable> (often "Dolphin", not the Linux name "dolphin-emu").
FLATPAK_BINS = [Path.home() / ".local/share/flatpak/exports/bin", Path("/var/lib/flatpak/exports/bin")]


def flatpak_launcher(p):
    """True when p is a Flatpak app launcher (exports/bin/<app id>)."""
    try:
        parent = Path(p).parent.resolve()
    except OSError:
        return False
    return any(parent == b.resolve() for b in FLATPAK_BINS if b.is_dir())


def mac_bundle_exe(app):
    """The program inside a macOS X.app bundle (Info.plist CFBundleExecutable), or None."""
    macos = Path(app) / "Contents" / "MacOS"
    try:
        with open(Path(app) / "Contents" / "Info.plist", "rb") as f:
            name = plistlib.load(f).get("CFBundleExecutable")
    except (OSError, ValueError, plistlib.InvalidFileException):
        name = None
    if name and (macos / name).is_file():
        return macos / name
    return None


def in_mac_bundle(p):
    """True when p is the program of a macOS .app bundle."""
    p = Path(p)
    return p.parent.name == "MacOS" and p.parent.parent.name == "Contents" and p.parent.parent.parent.suffix.lower() == ".app"


def _nix_find(eid, e, names, keys):
    """A Flatpak launcher, PATH program or macOS .app for built-in emulator eid (Linux / macOS only), or None."""
    for b in FLATPAK_BINS:
        try:
            ids = sorted(x.name for x in os.scandir(b))
        except OSError:
            continue
        # The exact program name wins (org.DolphinEmu.dolphin-emu); then a name match, skipping desktop apps that
        # share an emulator's name (org.kde.dolphin is KDE's file manager, not the GameCube emulator).
        for app_id in ids:
            if app_id.lower().rsplit(".", 1)[-1] in names:
                return b / app_id
        for app_id in ids:
            low = app_id.lower()
            if low.startswith(("org.kde.", "org.gnome.", "org.freedesktop.", "org.gtk.")):
                continue
            last = low.rsplit(".", 1)[-1].replace(" ", "")
            if any(last.startswith(k) for k in keys):
                return b / app_id
    for n in sorted(names):
        hit = shutil.which(n)
        # Programs inside RetroDuck's own emulators/ folder are found by find_exe(), not here.
        if hit and emu_dir().resolve() not in Path(hit).resolve().parents:
            return Path(hit)
    for root in (Path.home() / "Applications", Path.home() / ".local" / "bin", Path.home() / "Downloads"):
        # AppImages saved loose (~/Applications/Dolphin_Emulator-x86_64.AppImage).
        try:
            imgs = sorted(x.path for x in os.scandir(root) if x.is_file() and x.name.lower().endswith(".appimage"))
        except OSError:
            imgs = []
        for p in imgs:
            nm = Path(p).name.lower().replace(" ", "")
            if any(nm.startswith(k) for k in keys):
                return Path(p)
    for root in (Path("/Applications"), Path.home() / "Applications"):
        for nm, d in _subdirs(root):
            if nm.endswith(".app") and any(nm.startswith(k) for k in keys):
                hit = mac_bundle_exe(d)
                if hit:
                    return hit
    return None


# 🎮 EmuDeck (Linux; Bazzite's store installs it). One launcher script per emulator in <toolsPath>/launchers runs the
# Flatpak or AppImage EmuDeck set up and passes the game through (ES-DE uses them the same way), so RetroDuck keeps
# EmuDeck's own settings, saves and cloud sync. Paths come from EmuDeck's settings.sh (SD card installs included).
# Each launcher also does a quick EmuDeck self-update (git pull) when it starts: that is EmuDeck's behavior.
EMUDECK_LAUNCHERS = {"dolphin": "dolphin-emu.sh", "pcsx2": "pcsx2-qt.sh", "rpcs3": "rpcs3.sh", "shadps4": "shadps4.sh",
                     "vita3k": "vita3k.sh", "xenia": "xenia.sh", "cemu": "cemu.sh", "ryujinx": "ryujinx.sh", "eden": "eden.sh",
                     "xemu": "xemu-emu.sh", "azahar": "azahar.sh", "melonds": "melonds.sh", "ppsspp": "ppsspp.sh",
                     "flycast": "flycast.sh", "supermodel": "supermodel.sh"}


def emudeck():
    """{root, launchers, roms, bios} of an EmuDeck install on this PC (Linux only), or None. Read only."""
    if WIN or sys.platform == "darwin":
        return None
    home = Path.home()
    vals = {}
    for f in (home / ".config" / "EmuDeck" / "settings.sh", home / "emudeck" / "settings.sh"):
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            m = re.match(r"\s*(?:export\s+)?(emulationPath|romsPath|toolsPath|biosPath)=(.*)$", line)
            if m:
                v = m.group(2).strip().strip("\"'").replace("${HOME}", str(home)).replace("$HOME", str(home))
                vals[m.group(1)] = Path(os.path.expanduser(v))
        break
    roots = [vals["emulationPath"]] if vals.get("emulationPath") else []
    roots.append(home / "Emulation")
    try:                                       # SD card / second drive installs: /run/media/<user>/<card>/Emulation
        base = Path("/run/media") / (os.environ.get("USER") or home.name)
        roots += [Path(x.path) / "Emulation" for x in os.scandir(base) if x.is_dir()]
    except OSError:
        pass
    for root in roots:
        tools = vals.get("toolsPath") or root / "tools"
        if (tools / "launchers").is_dir():
            return {"root": root, "launchers": tools / "launchers", "roms": vals.get("romsPath") or root / "roms",
                    "bios": vals.get("biosPath") or root / "bios"}
    return None


def emudeck_launcher(eid, ed=None):
    """EmuDeck's launcher script for built-in emulator eid, or None."""
    ed = ed or emudeck()
    name = EMUDECK_LAUNCHERS.get(eid)
    if not ed or not name:
        return None
    p = ed["launchers"] / name
    return p if p.is_file() else None


def use_emudeck():
    """Point every built-in emulator that isn't set up yet at its EmuDeck launcher (Use EmuDeck button)."""
    ed = emudeck()
    if not ed:
        raise SystemExit("EmuDeck wasn't found on this computer (no Emulation/tools/launchers folder).")
    _, emulators, _ = load_catalog()
    u = load_user()
    used = []
    for eid in EMUDECK_LAUNCHERS:
        e = emulators.get(eid)
        p = emudeck_launcher(eid, ed)
        if e and p and not u["paths"].get(eid) and not find_exe(eid, e):
            u["paths"][eid] = store_path(p)
            used.append(e.get("label", eid))
    save_user(u)
    return {"ok": True, "used": used, "roms": str(ed["roms"]), "bios": str(ed["bios"])}


# ------------------------------------------------------------------ 🏹 Quiver Launcher (ports and recompilations)
# Quiver (github.com/tgeorgiadis/quiver-launcher, quiverlauncher.com) installs and updates PC ports, recomps and fan
# projects. RetroDuck treats it as a launcher it asks for, like an emulator: it never installs, updates or changes
# Quiver or its files. It only READS Quiver's installs.json for what is installed, and adds each port as an ordinary
# PC game that runs `quiver --launch <app id>`: Quiver's own shortcut helper, which brings the cloud saves in line,
# starts the game itself, waits for it and sends the saves after (shortcut_play.rs), so the game stays inside
# RetroDuck's container like any PC game.
QUIVER_ID = "com.quiverlauncher.app"                      # tauri.conf.json identifier = its data folder's name
QUIVER_FLATPAK = "com.quiverlauncher.QuiverLauncher"
QUIVER_GET = "https://quiverlauncher.com"
QUIVER_APP_RE = re.compile(r"^[a-z][a-z0-9]{1,15}:[A-Za-z0-9._~/@+-]{1,200}$")   # github:owner/repo, local:..., gitlab:...


def quiver_find():
    """(how, program, data folder) for the Quiver on this computer, or None. how: "exe" or "flatpak"."""
    u = load_user()
    names = ["QuiverLauncher.exe", "quiver-launcher.exe", "Quiver Launcher.exe"] if WIN else ["quiver-launcher", "QuiverLauncher"]
    tries = []
    own = u["paths"].get("quiver")
    if isinstance(own, str) and own:
        tries.append(resolve_path(own))
    try:                                                   # a portable copy the owner put in the emulators folder
        for d in sorted(emu_dir().iterdir()):
            if d.is_dir() and "quiver" in d.name.lower():
                tries += [d / n for n in names]
                if not WIN:
                    tries += sorted(d.glob("*[Qq]uiver*.AppImage"))
    except OSError:
        pass
    home = Path.home()
    if WIN:
        for env in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"):
            base = os.environ.get(env)
            if base:
                for sub in ("Quiver Launcher", r"Programs\Quiver Launcher", "QuiverLauncher"):
                    tries += [Path(base) / sub / n for n in names]
    elif sys.platform == "darwin":
        for apps in (Path("/Applications"), home / "Applications"):
            tries += [apps / "Quiver Launcher.app" / "Contents" / "MacOS" / n for n in names]
    else:
        for d in (home / "Applications", home / ".local" / "bin", home / "AppImages"):
            try:
                tries += sorted(d.glob("*[Qq]uiver*.AppImage"))
            except OSError:
                pass
        tries += [Path(p) for p in (shutil.which("quiver-launcher"),) if p]
    exe = next((p for p in tries if p and p.is_file()), None)
    how = "exe"
    if not exe and not WIN and sys.platform != "darwin":
        for b in (Path("/var/lib/flatpak/exports/bin"), home / ".local/share/flatpak/exports/bin"):
            if (b / QUIVER_FLATPAK).exists() and shutil.which("flatpak"):
                exe, how = Path(shutil.which("flatpak")), "flatpak"
                break
    if not exe:
        return None
    # Its data folder, in Quiver's own order (lib.rs): QUIVER_DATA, a portable copy's data/ (portable.txt beside it),
    # then the system's app data folder (a Flatpak uses the host's ~/.local/share too, sandbox.rs).
    data = None
    if os.environ.get("QUIVER_DATA"):
        data = Path(os.environ["QUIVER_DATA"])
    elif how == "exe" and (exe.parent / "portable.txt").is_file():
        data = exe.parent / "data"
    elif WIN:
        data = Path(os.environ.get("APPDATA") or home / "AppData" / "Roaming") / QUIVER_ID
    elif sys.platform == "darwin":
        data = home / "Library" / "Application Support" / QUIVER_ID
    else:
        data = Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share") / QUIVER_ID
    return how, exe, data


def _quiver_names(data):
    """{app id: name} from Quiver's library (the player's own names first) and its catalog cache."""
    names = {}

    def walk(x, depth=0):
        if depth > 6:
            return
        if isinstance(x, dict):
            i, n = x.get("id"), x.get("name")
            if isinstance(i, str) and isinstance(n, str) and n.strip() and i not in names:
                names[i] = n.strip()
            for v in x.values():
                walk(v, depth + 1)
        elif isinstance(x, list):
            for v in x[:20000]:
                walk(v, depth + 1)

    lib = read_json(data / "library.json", None)
    items = lib if isinstance(lib, list) else (lib.get("items") or list(lib.values())) if isinstance(lib, dict) else []
    for it in items if isinstance(items, list) else []:
        if isinstance(it, dict) and isinstance(it.get("id"), str):
            for n in ((it.get("overrides") or {}).get("name"), (it.get("custom") or {}).get("name"), (it.get("local") or {}).get("name")):
                if isinstance(n, str) and n.strip():
                    names[it["id"]] = n.strip()
                    break
    walk(read_json(data / "catalog.json", None))
    return names


def quiver_status():
    """What Check for Emus shows: Quiver found or not, and its installed apps (added to RetroDuck yet or not)."""
    q = quiver_find()
    if not q:
        return {"found": False, "get": QUIVER_GET}
    how, exe, data = q
    installs = read_json(data / "installs.json", None)
    if not isinstance(installs, dict):
        return {"found": True, "get": QUIVER_GET, "ports": [], "note": "Quiver is here, but it hasn't installed anything yet."}
    names = _quiver_names(data)
    added = {g.get("quiver") for g in load_user()["games"].values() if isinstance(g, dict)}
    ports = []
    for aid in sorted(installs):
        if isinstance(aid, str) and QUIVER_APP_RE.match(aid) and isinstance(installs[aid], dict):
            ports.append({"id": aid, "name": names.get(aid) or aid.split(":", 1)[1].rstrip("/").split("/")[-1][:80],
                          "added": aid in added})
    return {"found": True, "get": QUIVER_GET, "flatpak": how == "flatpak", "ports": ports}


def open_quiver():
    """Open Quiver itself, when the player asks (Open Quiver in Check for Emus): they install, update and remove
    games there. Started on its own, not inside RetroDuck, and RetroDuck doesn't wait for it or close it."""
    import subprocess
    q = quiver_find()
    if not q:
        raise SystemExit(f"Quiver Launcher wasn't found on this computer. Get it from {QUIVER_GET}.")
    how, exe, _ = q
    cmd = [str(exe), "run", QUIVER_FLATPAK] if how == "flatpak" else [str(exe)]
    flags = (subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP | 0x01000000) if WIN else 0  # BREAKAWAY_FROM_JOB
    try:
        subprocess.Popen(cmd, cwd=str(exe.parent), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, creationflags=flags, start_new_session=not WIN, close_fds=True)
    except OSError:
        if not WIN:
            raise
        subprocess.Popen(cmd, cwd=str(exe.parent), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,   # no breakaway allowed
                         stderr=subprocess.DEVNULL, creationflags=flags & ~0x01000000, close_fds=True)
    return {"ok": True}


def use_quiver():
    """Add every app Quiver installed that RetroDuck doesn't have yet as a PC game that starts through Quiver."""
    q = quiver_find()
    if not q:
        raise SystemExit(f"Quiver Launcher wasn't found on this computer. Get it from {QUIVER_GET}, or put the portable copy in the emulators folder (emulators/quiver).")
    how, exe, _ = q
    st = quiver_status()
    if not st.get("ports"):
        raise SystemExit(st.get("note") or "Quiver hasn't installed any apps yet: install some in Quiver, then Check again.")
    _, emulators, _ = load_catalog()
    u = load_user()
    have = {g.get("quiver") for g in u["games"].values() if isinstance(g, dict)}
    added = []
    for p in st["ports"]:
        if p["id"] in have:
            continue
        gid = "quiver-" + slug(p["id"].split(":", 1)[1])
        while gid in u["games"] or gid in emulators:
            gid += "-2"
        launch = ["--launch", p["id"]]
        u["games"][gid] = {"name": p["name"][:80], "exe": store_path(exe),
                           "args": (["run", QUIVER_FLATPAK] + launch) if how == "flatpak" else launch,
                           "quiver": p["id"]}
        added.append(p["name"])
    save_user(u)
    return {"ok": True, "added": added}


def discover_installs():
    """[{id, label, exe, systems}] for built-in emulators found outside emulators/ that aren't set up yet."""
    systems, emulators, _ = load_catalog()
    found, seen = [], set()
    ed = emudeck()
    for eid, e in emulators.items():
        if e.get("core") or e.get("custom") or e.get("exe") or eid in ("android", "ouya"):
            continue
        names = {n.lower() for n in (e.get("win") if WIN else e.get("nix")) or []}
        if not names or find_exe(eid, e):
            continue
        keys = {k.lower().replace(" ", "") for k in [eid, *(e.get("folders") or []), (e.get("label") or "").split(" ")[0]] if k and len(k) >= 3}
        hit = emudeck_launcher(eid, ed) if ed else None       # 🎮 EmuDeck's launcher first (keeps its settings and saves)
        for root in ([] if hit else install_roots()):
            for nm, d in _subdirs(root):
                if any(nm.startswith(k) for k in keys):
                    hit = _look(d, names, eid, 2, e)
                    if hit:
                        break
            if hit:
                break
        if not hit and not WIN:
            hit = _nix_find(eid, e, names, keys)
        if hit and str(hit).lower() not in seen:
            seen.add(str(hit).lower())
            found.append({"id": eid, "label": e.get("label", eid), "exe": str(hit),
                          "systems": [systems[s]["label"] for s in systems if eid in systems[s].get("emulators", [])][:4]})
    return found


# 🔍 Deep scan (2026-12-01, optional, the owner presses "Deep scan" after Check for Emus): walks this PC's own disks
# (never network drives) a few folders deep, read only, for any built-in emulator that isn't set up yet, plus
# RetroArch. Bounded by time and entry count so it always answers; system folders and caches are skipped.
DEEP_SECONDS, DEEP_ENTRIES = 60, 400_000
DEEP_SKIP = {"windows", "$recycle.bin", "system volume information", "recovery", "perflogs", "$windows.~bt", "$windows.~ws",
             "winsxs", "node_modules", "__pycache__", ".git", ".svn", "proc", "sys", "dev", "run", "tmp", "lost+found",
             "cache", ".cache", "caches", "shadercache", "compatdata", "temp", "logs",
             "private", "cores", "saves", "states", "shaders", "thumbnails", "roms", "bios"}
if sys.platform == "darwin":
    DEEP_SKIP |= {"library", "system"}     # ~/Library and /System: settings and caches, never emulator programs


def deep_roots():
    """[(folder, depth)] the deep scan walks: local disks on Windows, home + apps + mounted drives on Linux / macOS."""
    home = Path.home()
    if WIN:
        import ctypes, string
        out = []
        for letter in string.ascii_uppercase:
            root = f"{letter}:\\"
            try:
                if ctypes.windll.kernel32.GetDriveTypeW(root) == 3:      # DRIVE_FIXED only: no network, USB sticks, CD
                    out.append((Path(root), 5))
            except OSError:
                pass
        return out
    mac = sys.platform == "darwin"
    roots = [(home, 6), (Path("/opt"), 4), (Path("/usr/local"), 4), (Path("/usr/games"), 1), *[(b, 1) for b in FLATPAK_BINS]]
    if mac:
        roots += [(Path("/Applications"), 3), (Path("/opt/homebrew"), 4), (Path("/Volumes"), 4)]
    else:
        user = os.environ.get("USER") or home.name
        roots += [(Path("/run/media") / user, 5), (Path("/media") / user, 5), (Path("/mnt"), 5)]   # Bazzite / SteamOS SD cards, 2nd drives
    return [(r, d) for r, d in roots if r.is_dir()]


def deep_scan():
    """{found: [{id, label, exe, systems, where}], retroarch: [...], scanned, seconds, stopped} (read only)."""
    systems, emulators, _ = load_catalog()
    want = {}                     # program file name -> [eid]; AppImage / .app prefix -> [eid]
    prefix = {}
    for eid, e in emulators.items():
        if e.get("core") or e.get("custom") or e.get("exe") or eid in ("android", "ouya") or find_exe(eid, e):
            continue
        for n in (e.get("win") if WIN else e.get("nix")) or []:
            want.setdefault(n.lower(), []).append(eid)
        for k in [eid, *(e.get("folders") or []), (e.get("label") or "").split(" ")[0]]:
            k = (k or "").lower().replace(" ", "")
            if len(k) >= 4:
                prefix.setdefault(k, []).append(eid)
    t0, n, stopped = time.time(), 0, False
    own = emu_dir().resolve()
    hits, ras, seen = {}, [], set()

    def add(eid, p):
        key = str(p).lower()
        if key in seen or len(hits.get(eid, [])) >= 3:
            return
        if WIN and not _product_ok(p, emulators[eid]):
            return
        seen.add(key)
        hits.setdefault(eid, []).append(p)

    for root, depth in deep_roots():
        stack = [(root, 0)]
        while stack:
            if time.time() - t0 > DEEP_SECONDS or n > DEEP_ENTRIES:
                stopped = True
                break
            d, lvl = stack.pop()
            try:
                it = list(os.scandir(d))
            except OSError:
                continue
            for x in it:
                n += 1
                low = x.name.lower()
                try:
                    is_dir = x.is_dir(follow_symlinks=False)
                except OSError:
                    continue
                if is_dir:
                    if low.endswith(".app"):                         # macOS bundle: Dolphin.app
                        for k, ids in prefix.items():
                            if low.startswith(k):
                                exe = mac_bundle_exe(x.path)
                                for eid in ids:
                                    if exe:
                                        add(eid, exe)
                        continue
                    if lvl < depth and low not in DEEP_SKIP and not (low.startswith(".") and low not in (".local",)) \
                            and not low.startswith("$") and Path(x.path).resolve() != own:
                        stack.append((x.path, lvl + 1))
                    continue
                if low == RA_EXE and str(x.path).lower() not in seen:
                    seen.add(str(x.path).lower())
                    ras.append(x.path)
                for eid in want.get(low, ()):
                    add(eid, Path(x.path))
                if low.endswith(".appimage"):
                    nm = low.replace(" ", "")
                    for k, ids in prefix.items():
                        if nm.startswith(k):
                            for eid in ids:
                                add(eid, Path(x.path))
        if stopped:
            break
    # Flatpak launchers are named by app id, not program name: reuse the quick finder for those.
    if not WIN:
        for eid, e in emulators.items():
            if eid in hits or e.get("core") or e.get("custom") or e.get("exe") or eid in ("android", "ouya"):
                continue
            names = {nm.lower() for nm in e.get("nix") or []}
            keys = {k.lower().replace(" ", "") for k in [eid, *(e.get("folders") or []), (e.get("label") or "").split(" ")[0]] if k and len(k) >= 3}
            if names and not find_exe(eid, e):
                p = _nix_find(eid, e, names, keys)
                if p:
                    add(eid, p)
    found = []
    for eid, paths in sorted(hits.items()):
        e = emulators[eid]
        for p in paths:
            found.append({"id": eid, "label": e.get("label", eid), "exe": str(p),
                          "systems": [systems[s]["label"] for s in systems if eid in systems[s].get("emulators", [])][:4]})
    return {"ok": True, "deep": True, "found": found, "retroarch": [str(p) for p in ras[:5]],
            "scanned": n, "seconds": round(time.time() - t0, 1), "stopped": stopped}


def use_install(eid, exe):
    """Use the installed copy at exe for built-in emulator eid ("" = forget it, back to emulators/)."""
    _, emulators, _ = load_catalog()
    e = emulators.get(eid)
    if not e or e.get("custom") or e.get("core"):
        raise SystemExit(f"{eid!r} isn't a built-in emulator.")
    u = load_user()
    if not exe:
        u["paths"].pop(eid, None)
        save_user(u)
        return {"ok": True, "id": eid, "exe": ""}
    p = check_exe(exe)
    names = {n.lower() for n in (e.get("win") if WIN else e.get("nix")) or []}
    # Flatpak launchers are named after the app id and macOS bundles name their program freely, so only plain
    # programs have to match the catalog's names.
    ed = None if WIN else emudeck()
    is_emudeck = bool(ed) and p.suffix == ".sh" and p.parent.resolve() == ed["launchers"].resolve()
    if names and p.name.lower() not in names and not (not WIN and (flatpak_launcher(p) or in_mac_bundle(p) or is_emudeck)):
        raise SystemExit(f"{p.name} isn't {e.get('label', eid)} (expected {', '.join(sorted(names))}).")
    if not _product_ok(p, e):
        raise SystemExit(f"{p.name} says it is a different program, not {e.get('label', eid)}.")
    u["paths"][eid] = store_path(p)
    save_user(u)
    return {"ok": True, "id": eid, "exe": str(p)}


# ------------------------------------------------------------------ 🧭 path check / repair (Guide > System > Paths)
def _stored_paths(u):
    """(kind, id, label, stored path) for every program path RetroDuck keeps."""
    _, emulators, _ = load_catalog()
    out = []
    for eid, p in u["paths"].items():
        if isinstance(p, str) and p:
            out.append(("install", eid, emulators.get(eid, {}).get("label", eid), p))
    for eid, e in u["emulators"].items():
        if isinstance(e, dict) and e.get("exe"):
            out.append(("custom", eid, e.get("label", eid), e["exe"]))
    for gid, g in u["games"].items():
        if isinstance(g, dict) and g.get("exe"):
            out.append(("game", gid, g.get("name", gid), g["exe"]))
    if isinstance(u.get("retroarch"), str) and u["retroarch"]:
        out.append(("retroarch", "retroarch", "RetroArch", u["retroarch"]))
    return out


def _drive_swaps(p):
    """The same path on the other drive letters (a USB drive or second disk that came back as another letter)."""
    if not WIN or len(str(p)) < 3 or str(p)[1] != ":":
        return []
    rest = str(p)[1:]
    hits = []
    for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
        if letter == str(p)[0].upper():
            continue
        q = Path(letter + rest)
        try:
            if q.exists():
                hits.append(str(q))
        except OSError:
            pass
    return hits


def _scan_for(names, root, depth=3, limit=4000):
    """Files called one of `names` under root, at most `depth` folders down (read only, stops after `limit` folders)."""
    want = {n.lower() for n in names}
    found, seen = {}, 0
    root = Path(root)
    stack = [(root, 0)]
    while stack and seen < limit:
        d, lvl = stack.pop()
        seen += 1
        try:
            entries = list(os.scandir(d))
        except OSError:
            continue
        for ent in entries:
            try:
                if ent.is_file(follow_symlinks=False) and ent.name.lower() in want:
                    found.setdefault(ent.name.lower(), []).append(ent.path)
                elif ent.is_dir(follow_symlinks=False) and lvl < depth and not ent.name.startswith((".", "$")):
                    stack.append((Path(ent.path), lvl + 1))
            except OSError:
                pass
    return found


def path_report(scan_dir=""):
    """Every stored program path: still there? Missing ones get suggestions: the same path on another drive letter,
    and (with scan_dir) a file with the same name up to 3 folders down. Read only."""
    u = load_user()
    items = []
    for kind, iid, label, stored in _stored_paths(u):
        full = resolve_path(stored)
        ok = full.exists()
        items.append({"kind": kind, "id": iid, "label": label, "path": str(full), "ok": ok,
                      "suggest": [] if ok else _drive_swaps(full)})
    if scan_dir:
        root = Path(os.path.expanduser(str(scan_dir).strip().strip('"')))
        if not root.is_dir():
            raise SystemExit(f"Not a folder: {root}")
        missing = [i for i in items if not i["ok"]]
        hits = _scan_for({Path(i["path"]).name for i in missing}, root)
        for i in missing:
            for h in hits.get(Path(i["path"]).name.lower(), [])[:5]:
                if h not in i["suggest"]:
                    i["suggest"].append(h)
    return {"ok": True, "items": items, "missing": sum(1 for i in items if not i["ok"])}


def relink(kind, iid, exe):
    """Point a stored program path somewhere new (Guide > System > Paths > Use this)."""
    if kind == "install":
        return use_install(iid, exe)
    if kind == "retroarch":
        return set_retroarch(exe)
    u = load_user()
    box = {"custom": u["emulators"], "game": u["games"]}.get(kind)
    if box is None or iid not in box or not isinstance(box[iid], dict):
        raise SystemExit(f"Nothing called {iid!r} to fix.")
    p = check_exe(exe)
    old = Path(str(box[iid].get("exe", ""))).name.lower()
    if old and p.name.lower() != old:
        raise SystemExit(f"{p.name} isn't the same program ({old} was expected).")
    box[iid]["exe"] = store_path(p)
    save_user(u)
    return {"ok": True, "id": iid, "exe": str(p)}


def remove(item):
    u = load_user()
    for k in ("games", "emulators", "systems"):
        if item in u[k]:
            del u[k][item]
            save_user(u)
            return print(f"Removed {item}.")
    raise SystemExit(f"{item!r} isn't in {apps_file()} (built-in emulators are removed by deleting their folder).")


# ------------------------------------------------------------------ Pretendo Network (Cemu)
# Cemu 2.0+ has Pretendo built in: Options > General settings > Account > Network service = Pretendo, stored in
# settings.xml as <AccountService><SelectedService PersistentId=".." Service="2"/></AccountService>
# (NetworkService: 0 Offline, 1 Nintendo, 2 Pretendo, 3 Custom). It needs the console's own otp.bin and
# seeprom.bin and an account.dat for a Pretendo Network ID (PNID). No hosts-file or DNS change is involved.
CEMU_SERVICES = {0: "Offline", 1: "Nintendo", 2: "Pretendo", 3: "Custom"}


def cemu_paths():
    """(exe, data dir) for the installed Cemu, by Cemu's own rule (src/gui/wxgui/CemuApp.cpp DeterminePaths):
    a "portable" folder next to Cemu.exe wins; on Windows a settings.xml next to Cemu.exe means the old portable
    layout (Cemu before 2.0-89), so everything is read from the exe folder; otherwise the user folder."""
    _, emulators, _ = load_catalog()
    exe = find_exe("cemu", emulators["cemu"]) if "cemu" in emulators else None
    if not exe:
        return None, None
    if (exe.parent / "portable").is_dir():
        return exe, exe.parent / "portable"
    if WIN and (exe.parent / "settings.xml").is_file():
        return exe, exe.parent
    if WIN:
        return exe, Path(os.environ.get("APPDATA", "")) / "Cemu"
    return exe, Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "Cemu"


def _cemu_settings(data):
    for cand in (data / "settings.xml", (Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "Cemu" / "settings.xml") if not WIN else None):
        if cand and cand.is_file():
            return cand
    return data / "settings.xml"


def pretendo_status():
    import xml.etree.ElementTree as ET
    exe, data = cemu_paths()
    out = {"ok": True, "installed": bool(exe), "ready": False, "problems": [], "service": None, "account": None, "accounts": []}
    if not exe:
        out["problems"].append("Cemu isn't installed (emulators/cemu/).")
        return out
    out["dataDir"] = str(data)
    if (exe.parent / "cemuhook.dll").is_file() and not (exe.parent / "portable").is_dir() and not data.is_dir():
        out["problems"].append("This looks like Cemu 1.x (cemuhook.dll). Pretendo needs Cemu 2.0 or newer.")
    # Cemu 2.x reads these from its data folder only (the portable folder, else the user folder): copies next to
    # Cemu.exe are ignored ("IOSU_CRYPTO: No otp.bin found" in its log). Report them so the owner can move them.
    portable = data.resolve() != Path(os.environ.get("APPDATA", "")).resolve() / "Cemu" if WIN else (exe.parent / "portable").is_dir()
    out["portable"] = portable
    out["stray"] = []
    if not portable:
        for f in ("otp.bin", "seeprom.bin", "network_services.xml"):
            if (exe.parent / f).is_file() and not (data / f).is_file():
                out["stray"].append(f)
    for f, size in (("otp.bin", 1024), ("seeprom.bin", 512)):
        p = data / f
        if not p.is_file():
            out["problems"].append(f"{f} is missing in {data}: dump it from your own Wii U (Dumpling), or make it with your own Pretendo server.")
        elif p.stat().st_size != size:
            out["problems"].append(f"{f} in {data} is {p.stat().st_size} bytes; a real one is {size}.")
    settings = _cemu_settings(data)
    persistent, service, mlc, online = None, None, data / "mlc01", None
    if settings.is_file():
        try:
            root = ET.parse(settings).getroot()
            pid = root.findtext("Account/PersistentId")
            persistent = int(pid) if pid and pid.strip().isdigit() else None
            m = (root.findtext("mlc_path") or "").strip()
            if m:
                mlc = Path(m)
            legacy = root.findtext("Account/ActiveService")
            online = (root.findtext("Account/OnlineEnabled") or "").strip().lower() == "true"
            out["proxy"] = (root.findtext("proxy_server") or "").strip()
            for el in root.findall("AccountService/SelectedService"):
                if persistent is not None and el.get("PersistentId", "").isdigit() and int(el.get("PersistentId")) == persistent:
                    service = int(el.get("Service", "0") or 0)
            if service is None and legacy and legacy.strip().lstrip("-").isdigit():
                online = (root.findtext("Account/OnlineEnabled") or "").strip().lower() == "true"
                service = int(legacy) if online else 0
        except (ET.ParseError, OSError, ValueError) as err:
            out["problems"].append(f"Couldn't read {settings.name}: {err}")
    else:
        out["problems"].append("Cemu hasn't been set up yet (no settings.xml): open Cemu once and finish its first-run setup.")
    act = mlc / "usr" / "save" / "system" / "act"
    # Accounts next to Cemu.exe that Cemu's own mlc01 doesn't have yet.
    if not portable:
        here = exe.parent / "mlc01" / "usr" / "save" / "system" / "act"
        try:
            missing = [d.name for d in here.iterdir() if d.is_dir() and (d / "account.dat").is_file() and not (act / d.name / "account.dat").is_file()]
        except OSError:
            missing = []
        if missing:
            out["stray"].append("mlc01 account " + ", ".join(sorted(missing)))
    if out["stray"]:
        out["problems"].insert(0, f"Online files are next to Cemu.exe ({', '.join(out['stray'])}), but Cemu only reads {data}: press Copy them to where Cemu reads.")
    try:
        dirs = sorted(d for d in act.iterdir() if d.is_dir())
    except OSError:
        dirs = []
    for d in dirs:
        info = {}
        try:
            for line in (d / "account.dat").read_text(encoding="utf-8", errors="replace").splitlines():
                k, _, v = line.partition("=")
                if k in ("PersistentId", "AccountId", "MiiName"):
                    info[k] = v.strip()[:64]
        except OSError:
            continue
        pid = int(info["PersistentId"], 16) if re.fullmatch(r"[0-9a-fA-F]{8}", info.get("PersistentId", "")) else int(d.name, 16) if re.fullmatch(r"[0-9a-fA-F]{8}", d.name) else None
        out["accounts"].append({"persistentId": pid, "networkId": info.get("AccountId", ""), "folder": d.name})
    if persistent is not None:
        out["account"] = next((a for a in out["accounts"] if a["persistentId"] == persistent), {"persistentId": persistent, "networkId": "", "folder": f"{persistent:08x}"})
    out["service"] = CEMU_SERVICES.get(service) if service is not None else None
    if settings.is_file():
        if not out["account"] or not (act / out["account"]["folder"] / "account.dat").is_file():
            out["problems"].append("The active Cemu account has no account.dat: download it for your PNID (Pretendo account page) or dump it from your Wii U, then pick it in Options > General settings > Account.")
        elif not out["account"]["networkId"]:
            out["problems"].append("The active Cemu account isn't linked to a network ID: use an account.dat made for your Pretendo Network ID (PNID).")
        if out["service"] not in ("Pretendo", "Custom"):
            extra = " (Nintendo Network shut down in April 2024)" if out["service"] == "Nintendo" else ""
            out["problems"].append(f"Cemu's network service is {out['service'] or 'not set'}{extra}: choose Pretendo in Options > General settings > Account (or press Use Pretendo).")
        elif out["service"] == "Custom" and not (data / "network_services.xml").is_file():
            out["problems"].append(f"The network service is Custom, but there's no network_services.xml in {data}.")
        if online is False:
            out["problems"].append("Online mode is off: tick it in Options > General settings > Account (Use Pretendo does it too).")
    out["online"] = online
    act_url = ""
    if (data / "network_services.xml").is_file():
        try:
            ns = ET.parse(data / "network_services.xml").getroot()
            out["customName"] = (ns.findtext("networkname") or "").strip()[:40]
            act_url = (ns.findtext("urls/act") or "").strip()
        except (ET.ParseError, OSError):
            out["customName"] = ""
    # SmmServer's FakeOnlineFiles (account "dummy") only work with SmmServer itself: Custom service, server running.
    fake = bool(out["account"]) and out["account"].get("networkId", "").lower() == "dummy"
    out["fakeFiles"] = fake
    if fake and out["service"] == "Pretendo":
        out["problems"].append("These are SmmServer's FakeOnlineFiles (account “dummy”): they only work with SmmServer, not Pretendo. Pick Custom (network_services.xml) and start SmmServer, or use your own Wii U files for Pretendo.")
    if out["service"] == "Custom" and act_url:
        m = re.match(r"https?://([^/:]+)(?::(\d+))?", act_url)
        if m:
            import socket
            host, port = m.group(1), int(m.group(2) or (443 if act_url.startswith("https") else 80))
            try:
                socket.create_connection((host, port), timeout=0.8).close()
                out["customUp"] = True
            except OSError:
                out["customUp"] = False
                out["problems"].append(f"The Custom server ({out.get('customName') or 'network_services.xml'}) isn't answering at {host}:{port}: start it (for SmmServer, run SmmServer and press Start) before playing.")
    out["ready"] = not out["problems"]
    return out


SERVICE_IDS = {"offline": 0, "nintendo": 1, "pretendo": 2, "custom": 3}


def pretendo_enable(service="pretendo", proxy=None):
    """Set the network service (default Pretendo) and online mode for Cemu's active account; proxy = own server.
    Keeps settings.xml.bak-retrohub first (the first time) plus a timestamped copy in backup/."""
    import shutil
    import xml.etree.ElementTree as ET
    exe, data = cemu_paths()
    if not exe:
        raise SystemExit("Cemu isn't installed.")
    settings = _cemu_settings(data)
    if not settings.is_file():
        raise SystemExit("Cemu hasn't been set up yet (no settings.xml). Open Cemu once first.")
    tree = ET.parse(settings)
    root = tree.getroot()
    pid = (root.findtext("Account/PersistentId") or "").strip()
    if not pid.isdigit():
        raise SystemExit("Cemu has no active account. Pick one in Options > General settings > Account.")
    svc = root.find("AccountService")
    if svc is None:
        svc = ET.SubElement(root, "AccountService")
    el = next((e for e in svc.findall("SelectedService") if e.get("PersistentId") == pid), None)
    if el is None:
        el = ET.SubElement(svc, "SelectedService", {"PersistentId": pid})
    if service not in SERVICE_IDS:
        raise SystemExit(f"Unknown network service {service!r}.")
    el.set("Service", str(SERVICE_IDS[service]))
    # Older Cemu builds read <Account><ActiveService>; the online-mode tick is <Account><OnlineEnabled>.
    acct = root.find("Account")
    for tag, val in (("ActiveService", str(SERVICE_IDS[service])), ("OnlineEnabled", "false" if service == "offline" else "true")):
        e = acct.find(tag)
        if e is None:
            e = ET.SubElement(acct, tag)
        e.text = val
    if proxy is not None:
        proxy = proxy.strip()
        if proxy and not re.fullmatch(r"https?://[\w.-]+(:\d{1,5})?/?", proxy):
            raise SystemExit("The server address should look like http://192.168.1.20:8080")
        e = root.find("proxy_server")
        if e is None:
            e = ET.SubElement(root, "proxy_server")
        e.text = proxy
    backup = settings.with_name(settings.name + ".bak-retrohub")
    if not backup.exists():
        shutil.copy2(settings, backup)
    stamped = Path(__file__).resolve().parent / "backup" / f"cemu-online-{time.strftime('%Y%m%d-%H%M%S')}" / "settings.xml"
    stamped.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(settings, stamped)
    tmp = settings.with_suffix(".tmp-retrohub")
    tree.write(tmp, encoding="utf-8", xml_declaration=True)
    tmp.replace(settings)
    return {"ok": True, "backup": str(stamped), "service": service}


def pretendo_import(folder):
    """Copy the player's OWN online files into the folder Cemu reads: otp.bin, seeprom.bin, network_services.xml
    and mlc01/usr/save/system/act/<id> accounts. Source: a Dumpling dump, a pretendo-docker online-files folder,
    or "" = Cemu's own exe folder (files put there by mistake). Everything replaced is copied to backup/ first."""
    import shutil
    exe, data = cemu_paths()
    if not exe:
        raise SystemExit("Cemu isn't installed.")
    src = Path(folder).expanduser().resolve() if folder else exe.parent
    if not src.is_dir():
        raise SystemExit(f"Folder not found: {src}")
    if src == data.resolve():
        raise SystemExit("Those files are already in the folder Cemu reads.")
    otp, see = src / "otp.bin", src / "seeprom.bin"
    if not (otp.is_file() and otp.stat().st_size == 1024 and see.is_file() and see.stat().st_size == 512):
        raise SystemExit("That folder needs otp.bin (1024 bytes) and seeprom.bin (512 bytes) from your Wii U.")
    mlc = data / "mlc01"
    settings = _cemu_settings(data)
    if settings.is_file():
        try:
            import xml.etree.ElementTree as ET
            m = (ET.parse(settings).getroot().findtext("mlc_path") or "").strip()
            if m:
                mlc = Path(m)
        except (OSError, Exception):  # noqa: BLE001
            pass
    bk = Path(__file__).resolve().parent / "backup" / f"cemu-online-{time.strftime('%Y%m%d-%H%M%S')}"

    def put(s, d, rel):
        if d.exists():
            b = bk / rel
            b.parent.mkdir(parents=True, exist_ok=True)
            (shutil.copytree if d.is_dir() else shutil.copy2)(d, b)
        d.parent.mkdir(parents=True, exist_ok=True)
        if s.is_dir():
            shutil.copytree(s, d, dirs_exist_ok=True)
        else:
            shutil.copy2(s, d)

    copied = []
    for name in ("otp.bin", "seeprom.bin", "network_services.xml"):
        if (src / name).is_file():
            put(src / name, data / name, name)
            copied.append(name)
    accounts = []
    act = src / "mlc01" / "usr" / "save" / "system" / "act"
    if act.is_dir():
        for d in sorted(act.iterdir()):
            if d.is_dir() and re.fullmatch(r"8[0-9a-fA-F]{7}", d.name) and (d / "account.dat").is_file():
                put(d, mlc / "usr" / "save" / "system" / "act" / d.name, f"act/{d.name}")
                accounts.append(d.name)
    return {"ok": True, "copied": copied, "accounts": accounts, "to": str(data), "backup": str(bk) if bk.exists() else None}


def list_all():
    st = status()
    print(f"Emulators folder: {emu_dir()}\n\nEmulators:")
    for eid, e in st["emulators"].items():
        print(f"  {'[x]' if e['installed'] else '[ ]'} {e['label']:<26} {eid}{'  (yours)' if e['custom'] else ''}")
    print("\nConsoles:")
    for sid, s in st["systems"].items():
        if sid != "pc":
            print(f"  {'[x]' if s['installed'] else '[ ]'} {s['label']:<18} -> {s['emulatorLabel'] or '-'}")
    print("\nPC games:")
    for g in st["games"] or []:
        print(f"  {'[x]' if g['installed'] else '[missing]'} {g['name']}  ({g['id']})")
    if not st["games"]:
        print("  (none yet: python apps.py add-game \"Name\" \"C:\\path\\game.exe\")")


def browse():
    try:
        import tkinter as tk
        from tkinter import filedialog
        r = tk.Tk()
        r.withdraw()
        r.attributes("-topmost", True)
        p = filedialog.askopenfilename(title="Pick the program", filetypes=[("Programs", "*.exe")] if WIN else [])
        r.destroy()
        return p
    except Exception:
        return ""


def menu():
    while True:
        print()
        list_all()
        print("\n[1] Add a PC game   [2] Add an emulator   [3] Remove   [q] Quit")
        c = input("> ").strip().lower()
        try:
            if c == "1":
                name = input("Game name: ").strip()
                exe = input("Path to the game's .exe (Enter = browse): ").strip() or browse()
                extra = input("Extra launch options (optional): ").strip()
                if name and exe:
                    add_game(name, exe, split_args(extra))
            elif c == "2":
                label = input("Emulator name (e.g. Ryujinx): ").strip()
                exe = input("Path to its .exe (Enter = browse): ").strip() or browse()
                systems, _, _ = load_catalog()
                print("Consoles: " + ", ".join(k for k in systems if k != "pc"))
                syscsv = input("Which consoles (comma separated; or 'new' for a console not listed): ").strip()
                new = None
                if syscsv.lower() == "new":
                    sid = input("  console id (e.g. vita): ").strip()
                    sl = input("  console name (e.g. PS Vita): ").strip()
                    ext = input("  file extensions (e.g. vpk,zip): ").strip()
                    dirs = input("  library folder name(s) (e.g. vita): ").strip()
                    new, syscsv = f"{sid}:{sl}:{ext}:{dirs}", ""
                args = input('Launch options, {game} = game path (Enter = "{game}"): ').strip()
                if label and exe:
                    add_emulator(label, exe, syscsv, label, args, new)
            elif c == "3":
                remove(input("Id to remove: ").strip())
            elif c in ("q", "quit", "exit", ""):
                return
        except SystemExit as e:
            print(f"! {e}")


def main():
    ap = argparse.ArgumentParser(description="RetroDuck apps: native emulators and PC games")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list")
    sub.add_parser("status")
    sub.add_parser("pretendo-status")
    pe = sub.add_parser("pretendo-enable")
    pe.add_argument("--service", default="pretendo", choices=sorted(SERVICE_IDS))
    pe.add_argument("--proxy", default=None, help="own Pretendo server, e.g. http://192.168.1.20:8080 (\"\" clears)")
    dn = sub.add_parser("dolphin-netplay")
    dn.add_argument("--gba-bios", required=True)
    dn.add_argument("--players", type=int, default=4)
    dn.add_argument("--nickname", default="")
    dn.add_argument("--host-code", default="")
    dn.add_argument("--buffer", type=int, default=0)
    pi = sub.add_parser("pretendo-import")
    pi.add_argument("folder", nargs="?", default="")
    g = sub.add_parser("add-game")
    g.add_argument("name")
    g.add_argument("exe")
    g.add_argument("args", nargs=argparse.REMAINDER)
    e = sub.add_parser("add-emulator")
    e.add_argument("id")
    e.add_argument("exe")
    e.add_argument("--systems", default="")
    e.add_argument("--label")
    e.add_argument("--args", help='launch options, e.g. "-f {game}"')
    e.add_argument("--new-system", help="id:Label:ext1,ext2:folder1,folder2")
    r = sub.add_parser("remove")
    r.add_argument("id")
    dc = sub.add_parser("discover", help="list emulators installed on this PC (Program Files, AppData...) that aren't set up yet")
    dc.add_argument("--deep", action="store_true", help="also walk this PC's own disks a few folders deep (up to a minute)")
    sub.add_parser("open-quiver", help="open Quiver Launcher itself (to install or update games there)")
    sub.add_parser("use-quiver", help="add the apps Quiver Launcher installed as PC games (they start through Quiver)")
    ui = sub.add_parser("use-install", help="use an installed copy of a built-in emulator (no EXE = forget it)")
    ui.add_argument("id")
    ui.add_argument("exe", nargs="?", default="")
    rn = sub.add_parser("run")
    rn.add_argument("--app", required=True)
    rn.add_argument("--game")
    rn.add_argument("--job", default="")
    rn.add_argument("--link", action="append", default=[], help="network link setting KEY=VALUE (host, port, players, role, iface)")
    rn.add_argument("--headless", action="store_true", help="keep the program's windows off-screen (the browser shows it)")
    rn.add_argument("--gba-bios", default="", help="Dolphin GBA (Integrated) mode: your GBA BIOS (16 KB)")
    rn.add_argument("--gba-players", type=int, default=4, help="GBA mode: how many ports get a GBA (1-4)")
    rn.add_argument("--players", type=int, default=1, help="seats in use (1-4): controller profiles are set up for them")
    rn.add_argument("--fair", action="store_true", help="fair play lock: cheats/patches off, stock timing (always on with --link)")
    ac = sub.add_parser("achievements", help="RetroAchievements in the emulator: show, or switch it --on / --off")
    ac.add_argument("--app", default="")
    ac.add_argument("--system", default="")
    ac.add_argument("--on", action="store_true")
    ac.add_argument("--off", action="store_true")
    ra = sub.add_parser("add-ra-emulator", help="add a RetroAchievements emulator (RetroArch, RALibretro, RANes...) for a browser console")
    ra.add_argument("console", help="the browser console it plays, e.g. nes, snes, gba, psx")
    ra.add_argument("exe", help="the emulator program you downloaded from its official site")
    ra.add_argument("--core", default="", help="RetroArch only: the core file (cores/xxx_libretro.dll)")
    ra.add_argument("--label", default="")
    sub.add_parser("retroarch", help="where RetroArch was found and which of its cores RetroDuck can use")
    pr = sub.add_parser("paths", help="every stored program path: still there? (--scan DIR: look for the missing ones there)")
    pr.add_argument("--scan", default="")
    rl = sub.add_parser("relink", help="point a stored program path at a new place: relink KIND ID EXE")
    rl.add_argument("kind", choices=("install", "custom", "game", "retroarch"))
    rl.add_argument("id")
    rl.add_argument("exe")
    sr = sub.add_parser("set-retroarch", help="use this RetroArch (its folder or retroarch.exe); no path = find it automatically")
    sr.add_argument("path", nargs="?", default="")
    sub.add_parser("use-emudeck", help="Linux: use EmuDeck's launchers for every emulator that isn't set up yet")
    for name in ("preflight", "provision", "first-boot"):
        sp = sub.add_parser(name)
        sp.add_argument("--app", default="")
        sp.add_argument("--system", default="", help="console id: use the emulator the hub would pick for it")
        sp.add_argument("--game", default=None)
        sp.add_argument("--players", type=int, default=1)
        sp.add_argument("--headless", action="store_true")
        if name == "provision":
            sp.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    if a.cmd in ("achievements", "add-ra-emulator", "retroarch", "set-retroarch", "use-emudeck", "paths", "relink"):
        try:
            if a.cmd == "paths":
                out = path_report(a.scan)
            elif a.cmd == "relink":
                out = relink(a.kind, a.id, a.exe)
            elif a.cmd == "use-emudeck":
                out = use_emudeck()
            elif a.cmd == "retroarch":
                out = retroarch_status()
            elif a.cmd == "set-retroarch":
                out = set_retroarch(a.path)
            elif a.cmd == "achievements":
                out = achievements(a.app or emulator_for_system(a.system), True if a.on else False if a.off else None)
            else:
                out = add_ra_emulator(a.console, a.exe, a.core, a.label)
        except SystemExit as err:
            out = {"ok": False, "error": str(err)}
        except Exception as err:  # noqa: BLE001
            out = {"ok": False, "error": f"{type(err).__name__}: {err}"}
        print(json.dumps(out))
        return
    if a.cmd in ("preflight", "provision", "first-boot"):
        try:
            app = a.app or emulator_for_system(a.system)
            if a.cmd == "preflight":
                out = preflight(app, a.game, a.players, a.headless)
            elif a.cmd == "provision":
                out = provision(app, a.game, a.players, a.headless, a.dry_run)
            else:
                out = first_boot(app)
        except SystemExit as err:
            out = {"ok": False, "error": str(err)}
        except Exception as err:  # noqa: BLE001
            out = {"ok": False, "error": f"{type(err).__name__}: {err}"}
        print(json.dumps(out))
        return
    if a.cmd == "list":
        list_all()
    elif a.cmd == "status":
        print(json.dumps(status()))
    elif a.cmd == "pretendo-status":
        print(json.dumps(pretendo_status()))
    elif a.cmd == "pretendo-enable":
        try:
            print(json.dumps(pretendo_enable(a.service, a.proxy)))
        except SystemExit as err:
            print(json.dumps({"ok": False, "error": str(err)}))
        except (OSError, Exception) as err:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"couldn't change settings.xml: {err}"}))
    elif a.cmd == "dolphin-netplay":
        try:
            print(json.dumps(dolphin_netplay(a.gba_bios, a.players, a.nickname, a.host_code, a.buffer)))
        except SystemExit as err:
            print(json.dumps({"ok": False, "error": str(err)}))
        except (OSError, Exception) as err:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"couldn't start Dolphin: {err}"}))
    elif a.cmd == "pretendo-import":
        try:
            print(json.dumps(pretendo_import(a.folder)))
        except SystemExit as err:
            print(json.dumps({"ok": False, "error": str(err)}))
        except (OSError, Exception) as err:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"couldn't copy the files: {err}"}))
    elif a.cmd == "add-game":
        add_game(a.name, a.exe, [x for x in a.args if x != "--"])
    elif a.cmd == "add-emulator":
        add_emulator(a.id, a.exe, a.systems, a.label, a.args, a.new_system)
    elif a.cmd == "remove":
        remove(a.id)
    elif a.cmd == "discover":
        if a.deep:
            print(json.dumps(deep_scan()))
        else:
            ed = emudeck()
            print(json.dumps({"ok": True, "found": discover_installs(), "quiver": quiver_status(),
                              "emudeck": {"root": str(ed["root"]), "roms": str(ed["roms"]),
                                          "launchers": sum(1 for eid in EMUDECK_LAUNCHERS if emudeck_launcher(eid, ed))} if ed else None}))
    elif a.cmd in ("use-quiver", "open-quiver"):
        try:
            print(json.dumps(use_quiver() if a.cmd == "use-quiver" else open_quiver()))
        except (SystemExit, OSError) as err:
            print(json.dumps({"ok": False, "error": str(err)}))
    elif a.cmd == "use-install":
        print(json.dumps(use_install(a.id, a.exe)))
    elif a.cmd == "run":
        try:
            run(a.app, a.game, a.job, parse_link(a.link), headless=a.headless,
                gba={"bios": a.gba_bios, "players": a.gba_players} if a.gba_bios else None,
                players=max(1, min(4, a.players)), fair=a.fair)
        except SystemExit as err:
            emit(t="error", error=str(err))
            sys.exit(1)
        except OSError as err:
            emit(t="error", error=f"couldn't start: {err}")
            sys.exit(1)
    else:
        menu()


if __name__ == "__main__":
    main()
