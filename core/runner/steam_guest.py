"""🎮 Guest Steam session (Concept #5): a friend signs into THEIR Steam on this PC for a co-op session, then everything
goes back exactly as it was.

start: close the host's Steam (steam -shutdown, never killed), snapshot what remembers logins, hide the host's
       remembered login (so the guest can't just click it), open Steam's sign-in in Big Picture.
end:   close Steam again (it syncs the guest's cloud saves on the way out), delete the guest's new userdata folder,
       put every snapshotted file and registry value back, start the host's Steam.

Snapshot (state folder = <hub>/cache/steam-guest, never shipped):
  copied:      <Steam>/config/loginusers.vdf, <Steam>/config/config.vdf
  moved aside: %LOCALAPPDATA%/Steam/local.vdf (remembered login tokens), %LOCALAPPDATA%/Steam/htmlcache (web cookies)
  registry:    HKCU/Software/Valve/Steam AutoLoginUser, RememberPassword
RetroDuck never types, reads or stores the guest's password: they sign in on Steam's own screen (QR code with the
Steam phone app, or the on-screen keyboard with their pad). Windows only for now.

CLI: python -I steam_guest.py status|start|end [--no-launch] -> one JSON line.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / "cache" / "steam-guest"
REG_PATH = r"Software\Valve\Steam"
REG_VALUES = ("AutoLoginUser", "RememberPassword")
COPY = ("config/loginusers.vdf", "config/config.vdf")
MOVE = ("local.vdf", "htmlcache")
EMPTY_USERS = '"users"\n{\n}\n'


# ---- host access (tests replace these)
def reg_get(name):
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_PATH) as k:
            v, t = winreg.QueryValueEx(k, name)
            return {"v": v, "t": t}
    except OSError:
        return None


def reg_set(name, val):
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_PATH) as k:
        if val is None:
            try:
                winreg.DeleteValue(k, name)
            except OSError:
                pass
        else:
            winreg.SetValueEx(k, name, 0, val["t"], val["v"])


def steam_dir():
    v = reg_get("SteamPath")
    p = Path(v["v"]) if v and isinstance(v.get("v"), str) else Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Steam"
    return p


def local_dir():
    return Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))) / "Steam"


def steam_running():
    out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq steam.exe", "/NH"], capture_output=True, text=True).stdout
    return "steam.exe" in out.lower()


def run_steam(args):
    exe = steam_dir() / "steam.exe"
    if not exe.is_file():
        raise RuntimeError("Steam isn't installed where Windows says it is.")
    subprocess.Popen([str(exe), *args], close_fds=True, creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))


def close_steam(wait_s=45):
    """Asks Steam to exit (it finishes cloud saves first). Never kills it: if it won't close, we stop."""
    if not steam_running():
        return
    run_steam(["-shutdown"])
    t0 = time.time()
    while time.time() - t0 < wait_s:
        time.sleep(1)
        if not steam_running():
            time.sleep(2)            # let it finish writing its files
            return
    raise RuntimeError("Steam didn't close. Close it yourself (Steam menu > Exit), then try again.")


# ---- the session
def userdata_ids(sd):
    u = sd / "userdata"
    return sorted(p.name for p in u.iterdir() if p.is_dir() and p.name.isdigit()) if u.is_dir() else []


def status():
    s = _read_state()
    return {"ok": True, "active": bool(s), "since": s.get("since") if s else None, "phase": s.get("phase") if s else None,
            "supported": sys.platform == "win32"}


def _read_state():
    try:
        return json.loads((STATE / "state.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_state(s):
    STATE.mkdir(parents=True, exist_ok=True)
    tmp = STATE / "state.json.tmp"
    tmp.write_text(json.dumps(s, indent=1), encoding="utf-8")
    tmp.replace(STATE / "state.json")


def start(launch=True):
    if sys.platform != "win32":
        raise RuntimeError("Guest Steam sessions are Windows-only for now.")
    if _read_state():
        raise RuntimeError("A guest Steam session is already open. End it first.")
    sd, ld = steam_dir(), local_dir()
    if not (sd / "config").is_dir():
        raise RuntimeError("Steam's config folder wasn't found.")
    close_steam()
    snap = STATE / "snap"
    if snap.exists():
        shutil.rmtree(snap)
    snap.mkdir(parents=True)
    s = {"phase": "snapshot", "since": int(time.time()), "steam": str(sd), "local": str(ld),
         "reg": {n: reg_get(n) for n in REG_VALUES}, "userdata": userdata_ids(sd), "copied": [], "moved": []}
    _write_state(s)                 # from here on, "end" can always put things back
    for rel in COPY:
        src = sd / rel
        if src.is_file():
            dst = snap / "steam" / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            s["copied"].append(rel)
    for name in MOVE:
        src = ld / name
        if src.exists():
            dst = snap / "local" / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
            s["moved"].append(name)
    _write_state(s)
    # Hide the host's remembered login: no saved accounts, no auto login.
    (sd / "config" / "loginusers.vdf").write_text(EMPTY_USERS, encoding="utf-8")
    reg_set("AutoLoginUser", {"v": "", "t": 1})
    reg_set("RememberPassword", {"v": 0, "t": 4})
    s["phase"] = "guest"
    _write_state(s)
    if launch:
        run_steam(["-gamepadui"])
    return {"ok": True, "active": True, "since": s["since"]}


def end(launch=True):
    s = _read_state()
    if not s:
        return {"ok": True, "active": False, "note": "no guest session was open"}
    sd, ld, snap = Path(s["steam"]), Path(s["local"]), STATE / "snap"
    close_steam()
    # The guest's own folders (screenshots, settings, cloud cache) go; the host's are never touched.
    before = set(s.get("userdata") or [])
    removed = []
    for uid in userdata_ids(sd):
        if uid not in before:
            shutil.rmtree(sd / "userdata" / uid, ignore_errors=True)
            removed.append(uid)
    for rel in COPY:
        dst = sd / rel
        if rel in s["copied"]:
            shutil.copy2(snap / "steam" / rel, dst)
        elif dst.is_file():
            dst.unlink()            # didn't exist before the session
    for name in MOVE:
        cur = ld / name
        if cur.is_dir():
            shutil.rmtree(cur, ignore_errors=True)
        elif cur.exists():
            cur.unlink()
        if name in s["moved"]:
            shutil.move(str(snap / "local" / name), str(cur))
    for n, v in (s.get("reg") or {}).items():
        reg_set(n, v)
    shutil.rmtree(snap, ignore_errors=True)
    (STATE / "state.json").unlink(missing_ok=True)
    if launch:
        run_steam([])
    return {"ok": True, "active": False, "removed_userdata": len(removed)}


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "status"
    launch = "--no-launch" not in argv
    try:
        out = {"status": status, "start": lambda: start(launch), "end": lambda: end(launch)}[cmd]()
    except KeyError:
        out = {"ok": False, "error": "use status, start or end"}
    except Exception as e:  # noqa: BLE001 - one plain message for the hub
        out = {"ok": False, "error": str(e)[:200]}
    sys.stdout.write(json.dumps(out) + "\n")
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
