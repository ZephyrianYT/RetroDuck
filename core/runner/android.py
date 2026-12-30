"""Android games (.apk / .apks / .xapk) for apps.py, played through adb.

Nothing runs in the browser: the APK is installed with adb on an Android device the hub's computer can reach (an
Android emulator such as MuMu, BlueStacks, LDPlayer or Android Studio's, or a phone over USB / Wi-Fi), the game is
started, and the host's page captures the window that shows it (the emulator's own window, or scrcpy's mirror of
the device), like every other native game.

The tools are found this way (first hit wins):
  adb      ANDROID_ADB in .env, emulators/android/ or emulators/scrcpy/ (scrcpy's zip ships adb), the Android
           emulator's own folder (MuMu and LDPlayer ship adb.exe, BlueStacks HD-Adb.exe), ANDROID_HOME /
           ANDROID_SDK_ROOT / the Android Studio SDK's platform-tools, then PATH.
  emulator the catalog's "players" names in emulators/android/ (2 folders deep), then its "paths" (usual install
           folders), then ANDROID_PLAYER in .env. Optional: an emulator that is already running, or a phone, is used
           as it is.
  scrcpy   emulators/scrcpy/ or emulators/android/, then PATH. Optional; with it, the captured window is scrcpy's
           mirror (it also works for phones), without it, the emulator's own window.
Which device: ANDROID_SERIAL in .env, else the only one, else an emulator before a phone.
"""
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import zipfile
from pathlib import Path

WIN = os.name == "nt"
NO_WINDOW = 0x08000000 if WIN else 0          # CREATE_NO_WINDOW: adb is a console program
PKG_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$")
SERIAL_RE = re.compile(r"^[A-Za-z0-9._:\-]{1,80}$")
# Ports Android emulators listen on for adb (MuMu 12, MuMu 6, BlueStacks / LDPlayer, Nox, MEmu).
DEFAULT_PORTS = [16384, 7555, 5555, 5557, 62001, 21503]
MAX_SPLITS = 40
MAX_UNPACKED = 8 << 30


class AndroidError(SystemExit):
    pass


# ------------------------------------------------------------------ APK manifest (binary XML)
def _axml_manifest(data):
    """package name and versionCode from a compiled AndroidManifest.xml."""
    if len(data) < 8 or struct.unpack_from("<H", data, 0)[0] != 0x0003:
        raise ValueError("not a compiled AndroidManifest.xml")
    strings, resids = [], []
    pos, end = 8, min(len(data), struct.unpack_from("<I", data, 4)[0] or len(data))
    while pos + 8 <= end:
        ctype, hsize, csize = struct.unpack_from("<HHI", data, pos)
        if csize < 8 or pos + csize > len(data):
            break
        if ctype == 0x0001:                                     # string pool
            count, _styles, flags, sstart = struct.unpack_from("<IIII", data, pos + 8)
            utf8 = bool(flags & 0x100)
            offs = struct.unpack_from(f"<{count}I", data, pos + hsize) if count < 200000 else ()
            base = pos + sstart
            for o in offs:
                p = base + o
                try:
                    if utf8:
                        n = data[p]; p += 2 if n & 0x80 else 1          # length in characters
                        b = data[p]
                        if b & 0x80:
                            b = ((b & 0x7F) << 8) | data[p + 1]; p += 2
                        else:
                            p += 1
                        strings.append(data[p:p + b].decode("utf-8", "replace"))
                    else:
                        n = struct.unpack_from("<H", data, p)[0]; p += 2
                        if n & 0x8000:
                            n = ((n & 0x7FFF) << 16) | struct.unpack_from("<H", data, p)[0]; p += 2
                        strings.append(data[p:p + n * 2].decode("utf-16-le", "replace"))
                except (IndexError, struct.error):
                    strings.append("")
        elif ctype == 0x0180:                                   # resource ids of attribute names
            resids = list(struct.unpack_from(f"<{(csize - hsize) // 4}I", data, pos + hsize))
        elif ctype == 0x0102:                                   # start element
            name_i = struct.unpack_from("<I", data, pos + 20)[0]
            astart, asize, acount = struct.unpack_from("<HHH", data, pos + 24)
            if name_i < len(strings) and strings[name_i] == "manifest":
                pkg, vcode = None, 0
                for i in range(acount):
                    a = pos + 16 + astart + i * (asize or 20)
                    _ns, an, raw, _sz, _r, dtype, val = struct.unpack_from("<IIIHBBI", data, a)
                    aname = strings[an] if an < len(strings) else ""
                    rid = resids[an] if an < len(resids) else 0
                    if aname == "package":
                        pkg = strings[raw] if raw < len(strings) else (strings[val] if dtype == 3 and val < len(strings) else None)
                    elif aname == "versionCode" or rid == 0x0101021B:
                        if dtype in (0x10, 0x11):
                            vcode = val
                        elif raw < len(strings) and strings[raw].isdigit():
                            vcode = int(strings[raw])
                return pkg, vcode
            break                                               # the first element is always <manifest>
        pos += csize
    raise ValueError("no <manifest> element")


def apk_info(apk):
    """(package, versionCode) of an .apk file or zip member bytes."""
    with zipfile.ZipFile(apk) as z:
        data = z.read("AndroidManifest.xml")
    pkg, vcode = _axml_manifest(data)
    if not pkg or not PKG_RE.match(pkg):
        raise ValueError("no package name in the manifest")
    return pkg, vcode


def plan(game):
    """What installing this game takes: {pkg, version, apks: [paths], obb: [(zip member, device path)], tmp}.
    .apk is installed as it is; .apks (split APKs, SAI / bundletool) and .xapk (APKPure: split APKs and OBB data)
    are unpacked into a temporary folder first (only .apk / .obb members, by their file name, never their path)."""
    p = Path(game)
    ext = p.suffix.lower()
    if ext == ".apk":
        try:
            pkg, ver = apk_info(p)
        except (ValueError, KeyError, OSError, zipfile.BadZipFile) as err:
            raise AndroidError(f"{p.name} isn't an APK Android can install ({err}).")
        return {"pkg": pkg, "version": ver, "apks": [str(p)], "obb": [], "tmp": None}
    if ext not in (".apks", ".xapk"):
        raise AndroidError(f"{p.name}: Android games are .apk, .apks or .xapk files.")
    try:
        z = zipfile.ZipFile(p)
    except (OSError, zipfile.BadZipFile) as err:
        raise AndroidError(f"{p.name} isn't a valid {ext} file ({err}).")
    with z:
        names = [i for i in z.infolist() if not i.is_dir()]
        apks = [i for i in names if i.filename.lower().endswith(".apk")]
        if not apks:
            raise AndroidError(f"{p.name} has no .apk inside.")
        if len(apks) > MAX_SPLITS or sum(i.file_size for i in names) > MAX_UNPACKED:
            raise AndroidError(f"{p.name} is too big or has too many parts to unpack.")
        meta = {}
        if "manifest.json" in z.namelist():
            try:
                meta = json.loads(z.read("manifest.json").decode("utf-8", "replace"))
            except ValueError:
                meta = {}
        tmp = Path(tempfile.mkdtemp(prefix="retrohub-apk-"))
        out, pkg, ver = [], None, 0
        try:
            for i, info in enumerate(apks):
                dest = tmp / f"{i:02d}-{re.sub(r'[^A-Za-z0-9._-]', '_', Path(info.filename).name)[-80:]}"
                with z.open(info) as src, open(dest, "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                out.append(str(dest))
                if not pkg:
                    try:
                        pkg, ver = apk_info(dest)
                    except (ValueError, KeyError, zipfile.BadZipFile):
                        pass
        except Exception:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        pkg = pkg or meta.get("package_name")
        if not pkg or not PKG_RE.match(str(pkg)):
            shutil.rmtree(tmp, ignore_errors=True)
            raise AndroidError(f"Couldn't read the package name from {p.name}.")
        obb = []
        for info in names:
            n = info.filename.replace("\\", "/")
            m = re.match(r"^(?:.*/)?Android/obb/([^/]+)/([^/]+\.obb)$", n, re.I)
            if m and m.group(1) == pkg:
                obb.append((info.filename, f"/sdcard/Android/obb/{pkg}/{m.group(2)}", info.file_size))
        return {"pkg": pkg, "version": ver or int(meta.get("version_code") or 0), "apks": out, "obb": obb, "tmp": str(tmp)}


# ------------------------------------------------------------------ tools
def _first(paths):
    for p in paths:
        if p and Path(p).is_file():
            return Path(p).resolve()
    return None


def _look(base, names, depth=2):
    base = Path(base)
    try:
        entries = sorted(os.scandir(base), key=lambda x: x.name.lower())
    except OSError:
        return None
    for x in entries:
        if x.is_file() and x.name.lower() in names:
            return Path(x.path)
    if depth > 0:
        for x in entries:
            if x.is_dir() and not x.name.startswith("."):
                hit = _look(x.path, names, depth - 1)
                if hit:
                    return hit
    return None


def _env_path(key):
    v = os.environ.get(key, "").strip().strip('"')
    return Path(os.path.expandvars(os.path.expanduser(v))) if v else None


def find_player(e, emu_dir):
    """The Android emulator program to start when no device is connected (optional)."""
    if e.get("exe"):                                   # registered with apps.py add-emulator
        p = Path(os.path.expandvars(os.path.expanduser(e["exe"])))
        p = p if p.is_absolute() else emu_dir / p
        return p if p.is_file() else None
    names = {n.lower() for n in (e.get("players") if WIN else e.get("players_nix")) or []}
    for folder in e.get("folders") or ["android"]:
        hit = _look(emu_dir / folder, names, 2)
        if hit:
            return hit
    if WIN:
        roots = [os.environ.get(k) for k in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432")] + ["C:\\"]
        for rel in e.get("paths") or []:
            hit = _first(Path(r) / rel for r in roots if r)
            if hit:
                return hit
    p = _env_path("ANDROID_PLAYER")
    return p if p and p.is_file() else None


def find_scrcpy(e, emu_dir):
    p = _env_path("ANDROID_SCRCPY")
    if p and p.is_file():
        return p
    name = {"scrcpy.exe"} if WIN else {"scrcpy"}
    for folder in ("scrcpy", *(e.get("folders") or ["android"])):
        hit = _look(emu_dir / folder, name, 2)
        if hit:
            return hit
    w = shutil.which("scrcpy")
    return Path(w) if w else None


def in_page_view(t):
    """{server, version} when Android can be shown in the host's page: scrcpy's zip has a scrcpy-server file next to
    scrcpy.exe, and the hub must tell that server the exact scrcpy version (scrcpy --version). ANDROID_VIEW=window keeps
    the old way (scrcpy's own window, shared like any emulator window)."""
    if os.environ.get("ANDROID_VIEW", "").strip().lower() == "window" or not t.get("scrcpy"):
        return None
    server = t["scrcpy"].parent / "scrcpy-server"
    if not server.is_file():
        return None
    try:
        r = subprocess.run([str(t["scrcpy"]), "--version"], stdin=subprocess.DEVNULL, capture_output=True, timeout=15, creationflags=NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"scrcpy (\d+)\.(\d+)(?:\.(\d+))?", (r.stdout or b"").decode("utf-8", "replace"))
    if not m or int(m.group(1)) < 2:                       # audio and this protocol need scrcpy 2.0 or newer
        return None
    return {"server": str(server), "version": ".".join(g for g in m.groups() if g is not None)}


def find_adb(e, emu_dir, player=None):
    p = _env_path("ANDROID_ADB")
    if p and p.is_file():
        return p
    names = {"adb.exe", "hd-adb.exe"} if WIN else {"adb"}
    for folder in ("scrcpy", *(e.get("folders") or ["android"])):
        hit = _look(emu_dir / folder, names, 2)
        if hit:
            return hit
    if player:
        for d in (player.parent, player.parent.parent):
            hit = _look(d, names, 1)
            if hit:
                return hit
    sdks = [os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT")]
    if WIN and os.environ.get("LOCALAPPDATA"):
        sdks.append(str(Path(os.environ["LOCALAPPDATA"]) / "Android" / "Sdk"))
    elif not WIN:
        sdks += [str(Path.home() / "Android" / "Sdk"), str(Path.home() / "Library" / "Android" / "sdk")]
    hit = _first(Path(s) / "platform-tools" / ("adb.exe" if WIN else "adb") for s in sdks if s)
    if hit:
        return hit
    w = shutil.which("adb")
    return Path(w) if w else None


def tools(e, emu_dir):
    player = find_player(e, emu_dir)
    return {"adb": find_adb(e, emu_dir, player), "player": player, "scrcpy": find_scrcpy(e, emu_dir)}


# ------------------------------------------------------------------ adb
class Adb:
    def __init__(self, exe, serial=None):
        self.exe, self.serial = str(exe), serial

    def __call__(self, *args, timeout=30, check=False):
        cmd = [self.exe, *(["-s", self.serial] if self.serial else []), *args]
        try:
            r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, creationflags=NO_WINDOW)
        except subprocess.TimeoutExpired:
            if check:
                raise AndroidError(f"adb {args[0]} took too long.")
            return 1, ""
        except OSError as err:
            raise AndroidError(f"couldn't run adb ({err}).")
        out = (r.stdout or b"").decode("utf-8", "replace") + (r.stderr or b"").decode("utf-8", "replace")
        if check and r.returncode != 0:
            raise AndroidError(f"adb {args[0]} failed: {out.strip()[:300]}")
        return r.returncode, out

    def shell(self, *args, timeout=30):
        return self("shell", *args, timeout=timeout)[1]

    def devices(self):
        _, out = Adb(self.exe)("devices", timeout=20)
        found = []
        for line in out.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == "device" and SERIAL_RE.match(parts[0]):
                found.append(parts[0])
        return found


def pick_device(serials):
    want = os.environ.get("ANDROID_SERIAL", "").strip()
    if want:
        return want if want in serials else None
    if len(serials) <= 1:
        return serials[0] if serials else None
    emus = [s for s in serials if s.startswith("emulator-") or s.startswith("127.0.0.1:") or s.startswith("localhost:")]
    return (emus or serials)[0]


def installed_version(adb, pkg):
    out = adb.shell("dumpsys", "package", pkg, timeout=30)
    if f"Package [{pkg}]" not in out:
        return None
    m = re.search(r"versionCode=(\d+)", out)
    return int(m.group(1)) if m else 0


def app_running(adb, pkg):
    out = adb.shell("pidof", pkg, timeout=10).strip()
    if re.fullmatch(r"\d+(\s+\d+)*", out):
        return True
    if "not found" in out.lower() and "device" not in out.lower():     # Android 6 and older have no pidof
        return re.search(r"\s" + re.escape(pkg) + r"\s*$", adb.shell("ps", timeout=10), re.M) is not None
    return False


# ------------------------------------------------------------------ run
def run(e, game, emu_dir, job, emit, popen, wait_stop, close_started, label="Android"):
    """Install and start the game; returns when it closes or the hub stops it.
    popen(cmd, cwd) starts a program inside the hub's container; wait_stop(seconds) -> True when the hub said stop;
    close_started() closes what popen started (politely, then by force)."""
    t = tools(e, emu_dir)
    if not t["adb"]:
        raise AndroidError("adb wasn't found. Put scrcpy (it has adb) in emulators/scrcpy/, install Android's "
                           "platform-tools, or set ANDROID_ADB in .env.")
    progress = lambda msg: emit(t="progress", message=msg)
    info = plan(game)
    try:
        adb = Adb(t["adb"])
        Adb(t["adb"])("start-server", timeout=30)
        serial = pick_device(adb.devices())
        player = None
        if not serial:
            if t["player"]:
                progress(f"Starting {t['player'].stem}...")
                player = popen([str(t["player"]), *[a for a in e.get("player_args", []) if isinstance(a, str)]], str(t["player"].parent))
            ports = [p for p in (e.get("ports") or DEFAULT_PORTS) if isinstance(p, int) and 0 < p < 65536]
            extra = os.environ.get("ANDROID_CONNECT", "").strip()
            targets = ([extra] if extra and SERIAL_RE.match(extra) else []) + [f"127.0.0.1:{p}" for p in ports]
            deadline = time.time() + (240 if player else 8)
            while not serial and time.time() < deadline:
                for tgt in targets:
                    Adb(t["adb"])("connect", tgt, timeout=5)
                serial = pick_device(adb.devices())
                if serial:
                    break
                if wait_stop(3):
                    return "stopped"
                progress("Waiting for the Android emulator...")
            if not serial:
                if player:
                    raise AndroidError("The Android emulator started, but adb can't reach it. Turn on ADB in the "
                                       "emulator's settings, or set ANDROID_CONNECT=127.0.0.1:<port> in .env.")
                raise AndroidError("No Android device found. Start an Android emulator (MuMu, BlueStacks, LDPlayer, "
                                   "Android Studio) or plug in a phone with USB debugging on, or put the emulator in emulators/android/.")
        adb = Adb(t["adb"], serial)
        deadline = time.time() + 240
        while adb.shell("getprop", "sys.boot_completed", timeout=10).strip() != "1":
            if time.time() > deadline:
                raise AndroidError(f"{serial} didn't finish starting Android.")
            progress("Android is starting...")
            if wait_stop(3):
                return "stopped"

        # OUYA games (catalog emulator "ouya"): most need the OUYA Framework (tv.ouya.* packages) on the device.
        # Only a warning: some OUYA titles run without it, and RetroDuck never downloads or installs it.
        if e.get("ouya") and "package:tv.ouya" not in adb.shell("pm", "list", "packages", "tv.ouya"):
            progress("Heads-up: the OUYA Framework isn't installed on this Android device. Most OUYA games need it: "
                     "install your copy of the OUYA Framework APK on the emulator once (see emulators/README.md).")
            if wait_stop(4):
                return "stopped"
        have = installed_version(adb, info["pkg"])
        if have is None or (info["version"] and have < info["version"]):
            progress(f"Installing {Path(game).name}...")
            ticker = threading.Event()
            threading.Thread(target=_tick, args=(ticker, progress, f"Installing {Path(game).name}..."), daemon=True).start()
            try:
                if len(info["apks"]) == 1:
                    code, out = adb("install", "-r", info["apks"][0], timeout=1800)
                else:
                    code, out = adb("install-multiple", "-r", *info["apks"], timeout=1800)
            finally:
                ticker.set()
            if code != 0 or "Success" not in out:
                why = re.search(r"(INSTALL_[A-Z_]+|Failure \[[^\]]*\])", out)
                raise AndroidError(f"Android refused to install {Path(game).name}: {why.group(1) if why else out.strip()[-200:]}"
                                   + (" (this game needs an ARM device: try an emulator with ARM support)" if why and "ABI" in why.group(1) else ""))
        if info["obb"]:
            with zipfile.ZipFile(game) as z:
                for member, dest, size in info["obb"]:
                    if adb.shell("stat", "-c", "%s", dest, timeout=10).strip() == str(size):
                        continue
                    progress(f"Copying game data ({size >> 20} MB)...")
                    tmp = Path(info["tmp"]) / ("obb-" + hashlib.sha1(dest.encode()).hexdigest()[:10])
                    with z.open(member) as src, open(tmp, "wb") as dst:
                        shutil.copyfileobj(src, dst, 1 << 20)
                    adb.shell("mkdir", "-p", dest.rsplit("/", 1)[0])
                    adb("push", str(tmp), dest, timeout=1800, check=True)
                    tmp.unlink(missing_ok=True)
    finally:
        if info.get("tmp"):
            shutil.rmtree(info["tmp"], ignore_errors=True)

    pkg = info["pkg"]
    code, out = adb("shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1", timeout=30)
    if "No activities found" in out or "monkey aborted" in out:
        raise AndroidError(f"{pkg} is installed but has no app icon to start.")
    view = None
    page = in_page_view(t)
    if page:
        # Shown in the host's page: the hub (core/streaming/android-mirror.mjs) runs scrcpy's server on the device.
        emit(t="started", app="android", label=label, pid=player.pid if player else 0, container=bool(job), device=serial, package=pkg,
             mirror={"adb": str(t["adb"]), "serial": serial, "server": page["server"], "version": page["version"],
                     "maxSize": int(os.environ.get("ANDROID_VIEW_SIZE", "1280") or 1280)})
    else:
        if t["scrcpy"]:
            title = f"RetroDuck - {Path(game).stem}"[:80]
            view = popen([str(t["scrcpy"]), "-s", serial, "--window-title", title], str(t["scrcpy"].parent))
        shown = view or player
        emit(t="started", app="android", label=label, pid=shown.pid if shown else 0, container=bool(job), device=serial, package=pkg)

    misses, start = 0, time.time()
    while True:
        if wait_stop(2):
            adb.shell("am", "force-stop", pkg, timeout=15)
            close_started()
            return "stopped"
        if view and view.poll() is not None:            # the mirror window was closed
            adb.shell("am", "force-stop", pkg, timeout=15)
            close_started()
            return "exited"
        if time.time() - start > 15:
            misses = 0 if app_running(adb, pkg) else misses + 1
            if misses >= 2:                              # the game was closed on the device
                close_started()
                return "exited"


def _tick(done, progress, msg):
    while not done.wait(5):
        progress(msg)
