#!/usr/bin/env python3
"""Stop a RetroDuck server running on this computer.

Reads run/retro-hub.json (written by the server at start-up, readable by this user only) and asks the
server to shut down over loopback with the random token in that file. Players are told the server is
closing. Uses only the Python standard library (Python 3.8+).

Ducklings (extra servers started from this folder with RH_INSTANCE=<name>) write run/retro-hub.<name>.json:
    python stop.py                    stop the main hub (as before)
    python stop.py --instance NAME    stop one duckling
    python stop.py --all              stop every duckling, then the main hub
    python stop.py --list             show what is running
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

RUN_DIR = Path(__file__).resolve().parent / "run"
MAIN_FILE = RUN_DIR / "retro-hub.json"
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")       # same rule as RH_INSTANCE in server.mjs


def run_file(name: str | None) -> Path:
    return MAIN_FILE if not name else RUN_DIR / f"retro-hub.{name}.json"


def duckling_files() -> list[Path]:
    """Run files of ducklings, by name (never the main hub's file)."""
    out = []
    for p in sorted(RUN_DIR.glob("retro-hub.*.json")):
        name = p.name[len("retro-hub."):-len(".json")]
        if NAME_RE.match(name):
            out.append(p)
    return out


def label(f: Path) -> str:
    return "main hub" if f == MAIN_FILE else f'duckling "{f.name[len("retro-hub."):-len(".json")]}"'


def stop_one(f: Path) -> int:
    who = label(f)
    try:
        info = json.loads(f.read_text(encoding="utf-8"))
        port, token = int(info["port"]), str(info["token"])
    except FileNotFoundError:
        print(f"[retro-hub] No running {who} found ({f.relative_to(RUN_DIR.parent)} is missing). Nothing to stop.")
        return 0
    except (ValueError, KeyError, TypeError, OSError) as e:
        print(f"[retro-hub] Could not read {f}: {e}", file=sys.stderr)
        return 1
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/shutdown", data=b"{}", method="POST",
                                 headers={"X-Shutdown-Token": token, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            ok = r.status in (200, 202)
    except urllib.error.HTTPError as e:
        print(f"[retro-hub] The {who} refused to stop (HTTP {e.code}).", file=sys.stderr)
        return 1
    except (urllib.error.URLError, OSError):
        # Nothing answered on that port: the server already exited without cleaning up its run file.
        try:
            f.unlink()
        except OSError:
            pass
        print(f"[retro-hub] The {who} was not running. Cleaned up its old run file.")
        return 0
    print(f"[retro-hub] The {who} (port {port}) is shutting down." if ok else f"[retro-hub] Unexpected answer from the {who}.")
    return 0 if ok else 1


def list_running() -> int:
    files = ([MAIN_FILE] if MAIN_FILE.exists() else []) + duckling_files()
    if not files:
        print("[retro-hub] Nothing is running from this folder.")
        return 0
    for f in files:
        try:
            port = int(json.loads(f.read_text(encoding="utf-8"))["port"])
            print(f"  {label(f):28} port {port}")
        except (ValueError, KeyError, TypeError, OSError):
            print(f"  {label(f):28} (run file unreadable)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Stop RetroDuck servers running from this folder.")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--instance", metavar="NAME", help="stop the duckling with this name (RH_INSTANCE)")
    g.add_argument("--all", action="store_true", help="stop every duckling, then the main hub")
    g.add_argument("--list", action="store_true", help="list the main hub and ducklings that are running")
    args = ap.parse_args()
    if args.list:
        return list_running()
    if args.all:
        return max([stop_one(f) for f in duckling_files()] + [stop_one(MAIN_FILE)])
    if args.instance is not None:
        name = args.instance.strip().lower()
        if not NAME_RE.match(name) or name == "main":
            print(f"[retro-hub] {args.instance!r} is not a duckling name (1-24 letters, digits or -).", file=sys.stderr)
            return 2
        return stop_one(run_file(name))
    return stop_one(MAIN_FILE)


if __name__ == "__main__":
    sys.exit(main())
