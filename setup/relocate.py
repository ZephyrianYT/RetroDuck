#!/usr/bin/env python3
"""Move RetroDuck to another folder ("Move RetroDuck" in the hub's Guide > System, owner on this PC only).

  python setup/relocate.py plan --to DEST       JSON: can RetroDuck go there? (size, free space, same drive)
  python setup/relocate.py run --from SRC --to DEST --wait PID[,PID] --relaunch window|launch [--args JSON]

`run` is started by launch.py from a copy of this file in the temp folder, after the hub (and the RetroDuck window)
closed, because Windows can't move or delete a folder a running program still has open.

  Same drive:     one rename (instant).
  Another drive:  copy everything, check file count, every size and the SHA-256 of every file up to 16 MB plus the
                  settings files, start the copy once as a test (a duckling on a free port, this PC only), and only
                  then delete the old folder.
  Anything fails: the old folder stays as it was, a partial copy is deleted, RetroDuck starts again where it was.

Paths that pointed into the old folder (library-folders.json, emulators/apps.json, .env, .retrohub-config.json)
are rewritten to the new folder. The desktop shortcut is made again if there was one. Standard library only.
Log: <temp>/retroduck-move.log; afterwards <new folder>/run/moved.json says what happened.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent       # the RetroDuck folder (plan); `run` gets --from instead
WIN = os.name == "nt"
LOG = Path(tempfile.gettempdir()) / "retroduck-move.log"
HASH_MAX = 16 * 1024 * 1024
# Settings files: always hashed, and rewritten when they hold the old folder's path.
SETTINGS = (".env", "library-folders.json", "library-hidden.json", ".retrohub-config.json", "pond.json",
            "stations.json", "offsite-games.json", "emulators/apps.json")
REWRITE = (".env", "library-folders.json", ".retrohub-config.json", "emulators/apps.json", "stations.json")


def log(msg: str) -> None:
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def is_retroduck(p: Path) -> bool:
    return all((p / n).is_file() for n in ("server.mjs", "package.json", "apps.py", "launch.py"))


def linked_dirs(p: Path, limit: int = 3) -> list[str]:
    """Folders inside RetroDuck that are links (symlinks, Windows junctions). Copying would follow them (a junction
    to a big ROM library = copying the whole library), so a copy-move with one inside is refused: move those by hand."""
    found: list[str] = []
    for dirpath, dirnames, _ in os.walk(p, followlinks=False):
        keep = []
        for n in dirnames:
            full = os.path.join(dirpath, n)
            try:
                st = os.lstat(full)
                link = os.path.islink(full) or bool(getattr(st, "st_file_attributes", 0) & 0x400)   # REPARSE_POINT
            except OSError:
                link = False
            if link:
                found.append(os.path.relpath(full, p))
                if len(found) >= limit:
                    return found
            else:
                keep.append(n)
        dirnames[:] = keep
    return found


def folder_size(p: Path) -> tuple[int, int]:
    files = total = 0
    for dirpath, dirnames, filenames in os.walk(p, followlinks=False):
        for n in filenames:
            try:
                total += os.lstat(os.path.join(dirpath, n)).st_size
                files += 1
            except OSError:
                pass
    return files, total


def check_dest(src: Path, dest_raw: str) -> tuple[Path, bool]:
    """The new folder, or SystemExit with a reason. Returns (dest, same_drive)."""
    if not dest_raw or len(dest_raw) > 400 or re.search(r"[\x00-\x1f<>\"|?*]", dest_raw.replace(":", "", 1) if WIN else dest_raw):
        raise SystemExit("That isn't a usable folder path.")
    dest = Path(os.path.expanduser(dest_raw.strip()))
    if not dest.is_absolute():
        raise SystemExit("Give the full path of the new folder (for example D:\\Games\\RetroDuck).")
    dest = Path(os.path.abspath(dest))
    if dest.parent == dest:
        raise SystemExit("Pick a folder, not the top of a drive (for example D:\\RetroDuck).")
    s, d = os.path.normcase(str(src)), os.path.normcase(str(dest))
    if d == s or d.startswith(s.rstrip("\\/") + os.sep) or s.startswith(d.rstrip("\\/") + os.sep):
        raise SystemExit("The new folder can't be inside RetroDuck's folder (or the other way round).")
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise SystemExit("Something is already there. Pick a new folder name or an empty folder.")
    parent = dest.parent
    if not parent.is_dir():
        raise SystemExit(f"The folder it would go in ({parent.name or parent}) doesn't exist.")
    if not os.access(parent, os.W_OK):
        raise SystemExit("RetroDuck can't write there.")
    try:
        same = os.stat(src).st_dev == os.stat(parent).st_dev
    except OSError:
        same = False
    return dest, same


def plan(dest_raw: str) -> dict:
    src = HERE
    dest, same = check_dest(src, dest_raw)
    links = [] if same else linked_dirs(src)
    if links:
        raise SystemExit("RetroDuck's folder has a linked folder inside (" + ", ".join(links) + "). Move or remove that link first, then try again.")
    files, total = folder_size(src)
    free = shutil.disk_usage(dest.parent).free
    need = 0 if same else int(total * 1.1) + 50 * 1024 * 1024
    if need and free < need:
        raise SystemExit(f"Not enough free space there: needs {need // 2**20} MB, has {free // 2**20} MB.")
    return {"ok": True, "to": str(dest), "sameDrive": same, "files": files, "bytes": total, "free": free,
            "how": "rename (instant)" if same else "copy, check, test-start, then delete the old folder"}


# ------------------------------------------------------------------ run (from the temp folder)
def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if WIN:
        r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True, creationflags=0x08000000)
        return str(pid) in r.stdout
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def wait_pids(pids: list[int], timeout: float = 120) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        if not any(pid_alive(p) for p in pids):
            time.sleep(1.5)          # let Windows release the folder's handles
            return True
        time.sleep(0.5)
    return False


def sha(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def listing(root: Path) -> dict[str, int]:
    out = {}
    for dirpath, _, filenames in os.walk(root, followlinks=False):
        for n in filenames:
            full = Path(dirpath) / n
            try:
                out[full.relative_to(root).as_posix()] = os.lstat(full).st_size
            except OSError:
                pass
    return out


def verify(src: Path, dest: Path) -> str:
    """'' when the copy matches; else what differs."""
    a, b = listing(src), listing(dest)
    if len(a) != len(b):
        return f"file count differs ({len(a)} vs {len(b)})"
    for rel, size in a.items():
        if b.get(rel) != size:
            return f"{rel} differs in size"
    for rel, size in a.items():
        if size <= HASH_MAX or rel in SETTINGS:
            if sha(src / rel) != sha(dest / rel):
                return f"{rel} differs (SHA-256)"
    return ""


def rewrite_paths(old: Path, new: Path) -> list[str]:
    """Settings that still say the old folder's path get the new one (plain, forward-slash and JSON-escaped forms)."""
    o, n = str(old).rstrip("\\/"), str(new).rstrip("\\/")
    forms = [(o, n), (o.replace("\\", "/"), n.replace("\\", "/")), (o.replace("\\", "\\\\"), n.replace("\\", "\\\\"))]
    done = []
    for rel in REWRITE:
        f = new / rel
        if not f.is_file():
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        out = text
        for a, b in dict(forms).items():
            if not a:
                continue
            # only whole folder names: the old path followed by a separator, a quote or the end of the value
            out = re.sub(re.escape(a) + r"(?=[\\/\"'\s]|$)", lambda _m, b=b: b, out, flags=re.I if WIN else 0)
        if out != text:
            tmp = f.with_name(f.name + ".rh-move")
            tmp.write_text(out, encoding="utf-8")
            os.replace(tmp, f)
            done.append(rel)
    return done


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_start(dest: Path) -> str:
    """Start the new copy once as a duckling on a free port, this PC only. '' = it started."""
    port = free_port()
    env = {**os.environ, "RH_NO_UPDATE_CHECK": "1", "LAN_DISCOVERY": "0", "HOST": "127.0.0.1"}
    for k in ("RH_SUPERVISOR", "RH_LAUNCH_ID", "RH_INSTANCE", "PORT"):
        env.pop(k, None)
    flags = 0x08000000 if WIN else 0
    run_file = dest / "run" / "retro-hub.movetest.json"
    p = subprocess.Popen([sys.executable, "-I", str(dest / "launch.py"), "--instance", "movetest", "--port", str(port),
                          "--no-browser", "--no-update-check"], cwd=dest, env=env, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
    ok, end = False, time.time() + 90
    while time.time() < end and p.poll() is None:
        try:
            if json.loads(run_file.read_text(encoding="utf-8")).get("port") == port:
                with socket.create_connection(("127.0.0.1", port), timeout=2):
                    ok = True
                    break
        except (OSError, ValueError, AttributeError):
            pass
        time.sleep(0.5)
    subprocess.run([sys.executable, "-I", str(dest / "stop.py"), "--instance", "movetest"], cwd=dest, env=env,
                   capture_output=True, timeout=30, creationflags=flags)
    try:
        p.wait(timeout=15)
    except subprocess.TimeoutExpired:
        p.kill()
    run_file.unlink(missing_ok=True)
    return "" if ok else "the new copy didn't start"


def remake_shortcut(dest: Path) -> str:
    try:
        cfg = json.loads((dest / ".retrohub-config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    if not cfg.get("desktopShortcut"):
        return ""
    code = ("import sys,json;sys.path.insert(0,sys.argv[1]);import shortcut;print(json.dumps(shortcut.create()))")
    r = subprocess.run([sys.executable, "-I", "-c", code, str(dest / "setup")], cwd=dest, capture_output=True, text=True,
                       timeout=60, creationflags=0x08000000 if WIN else 0)
    return "desktop shortcut updated" if '"ok": true' in r.stdout else "desktop shortcut: make it again from the RetroDuck window"


def relaunch(root: Path, mode: str, args: list[str]) -> None:
    if mode == "window":
        exe = Path(sys.executable)
        pyw = exe.with_name("pythonw.exe") if WIN and exe.with_name("pythonw.exe").is_file() else exe
        cmd = [str(pyw), str(root / "RetroHub.pyw")]
    else:
        cmd = [sys.executable, str(root / "launch.py"), *args]
    kw = {"cwd": root, "stdin": subprocess.DEVNULL}
    if WIN:
        kw["creationflags"] = 0x00000010 if mode != "window" else 0x00000008     # new console / detached
    else:
        kw["start_new_session"] = True
    try:
        subprocess.Popen(cmd, **kw)
        log(f"started again from {root}")
    except OSError as e:
        log(f"couldn't start again from {root}: {e}")


def remove_tree(p: Path) -> list[str]:
    left = []
    def onerr(func, path, _exc):
        try:
            os.chmod(path, 0o700)
            func(path)
        except OSError:
            left.append(path)
    for _ in range(3):
        if sys.version_info >= (3, 12):
            shutil.rmtree(p, onexc=onerr)
        else:
            shutil.rmtree(p, onerror=onerr)
        if not p.exists():
            return []
        left.clear()
        time.sleep(2)
    return left or [str(p)]


def run(src: Path, dest_raw: str, pids: list[int], mode: str, args: list[str]) -> dict:
    log(f"move {src} -> {dest_raw}")
    if not is_retroduck(src):
        raise SystemExit("The old folder isn't RetroDuck.")
    if not wait_pids(pids):
        relaunch(src, mode, args)
        raise SystemExit("RetroDuck didn't close in time; nothing was moved.")
    dest, same = check_dest(src, dest_raw)
    result = {"from": str(src), "to": str(dest), "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    if same:
        for i in range(6):
            try:
                if dest.exists():
                    dest.rmdir()                          # an empty folder the owner made beforehand
                os.rename(src, dest)
                result["how"] = "renamed"
                break
            except OSError as e:
                log(f"rename try {i + 1}: {e}")
                time.sleep(1.5)
    if result.get("how") != "renamed":
        links = linked_dirs(src)
        if links:
            relaunch(src, mode, args)
            raise SystemExit("RetroDuck's folder has a linked folder inside (" + ", ".join(links) + "); nothing was moved.")
        if not same:
            need = int(folder_size(src)[1] * 1.1)
            if shutil.disk_usage(dest.parent).free < need:
                relaunch(src, mode, args)
                raise SystemExit("Not enough free space at the new place; nothing was moved.")
        try:
            shutil.copytree(src, dest, symlinks=True, dirs_exist_ok=dest.exists())
            bad = verify(src, dest)
            if bad:
                raise OSError(f"the copy doesn't match: {bad}")
            rewritten = rewrite_paths(src, dest)
            bad = test_start(dest)
            if bad:
                raise OSError(bad)
        except (OSError, shutil.Error) as e:
            log(f"copy failed: {e}")
            remove_tree(dest)
            relaunch(src, mode, args)
            raise SystemExit(f"Moving didn't work ({e}). RetroDuck stays where it was; the partial copy was deleted.")
        left = remove_tree(src)
        result.update(how="copied, checked, test-started, old folder deleted" if not left else "copied, checked, test-started", rewritten=rewritten,
                      leftover=len(left))
        if left:
            try:
                (src / "MOVED-TO.txt").write_text(f"RetroDuck moved to {dest}. Delete this folder when nothing uses it.\n", encoding="utf-8")
            except OSError:
                pass
    else:
        result["rewritten"] = rewrite_paths(src, dest)
    result["shortcut"] = remake_shortcut(dest)
    try:
        (dest / "run").mkdir(exist_ok=True)
        (dest / "run" / "moved.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    except OSError:
        pass
    log(f"done: {result}")
    relaunch(dest, mode, args)
    return {"ok": True, **result}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=("plan", "run"))
    ap.add_argument("--to", required=True)
    ap.add_argument("--from", dest="src")
    ap.add_argument("--wait", default="")
    ap.add_argument("--relaunch", choices=("window", "launch"), default="launch")
    ap.add_argument("--args", default="[]")
    a = ap.parse_args()
    try:
        if a.cmd == "plan":
            out = plan(a.to)
        else:
            pids = [int(x) for x in a.wait.split(",") if x.strip().isdigit()]
            args = [str(x) for x in json.loads(a.args)] if a.args else []
            out = run(Path(os.path.abspath(a.src or HERE)), a.to, pids, a.relaunch, args)
    except SystemExit as e:
        out = {"ok": False, "error": str(e)}
        log(f"stopped: {e}")
    except Exception as e:  # noqa: BLE001 - always answer in JSON
        out = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        log(f"error: {out['error']}")
    print(json.dumps(out))


if __name__ == "__main__":
    main()
