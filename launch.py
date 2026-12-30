#!/usr/bin/env python3
"""RetroDuck local launcher.

Runs the hub on this computer and opens it in your browser:
  1. checks that Node.js 18+ is installed,
  2. installs the server dependency on first run,
  3. loads settings from .env (creating one with random passwords the first time),
  4. starts the server and opens http://localhost:<port>.

With --tunnel it also starts a Cloudflare Tunnel (cloudflared must be installed) so friends anywhere can
join over HTTPS: a free random *.trycloudflare.com address by default, or your own hostname when
TUNNEL_TOKEN and PUBLIC_URL are set in .env.

Press Ctrl+C to stop. Uses only the Python standard library (Python 3.8+).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it.
# Older installs and the dev copy are flat (everything in one folder): then this does nothing.
LAYOUT_HOME = ROOT.parent if ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir() else None
if LAYOUT_HOME:
    for _k, _d in (("ROMS_DIR", "roms"), ("EMULATORS_DIR", "emulators")):
        if not os.environ.get(_k, "").strip():
            os.environ[_k] = str(LAYOUT_HOME / _d)
ENV_FILE = ROOT / ".env"
MIN_NODE = 18


def fail(msg: str) -> "None":
    print(f"\n[retro-hub] {msg}\n", file=sys.stderr)
    sys.exit(1)


NODE_MAJOR = 22                    # the Node.js LTS line RetroDuck's Docker image uses too
RUNTIME = ROOT / "runtime"         # Linux / macOS: Node.js RetroDuck downloaded for itself (never shipped, kept on update)


def _node_version(node: str) -> tuple[str, int]:
    try:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=15).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "", 0
    m = re.match(r"v(\d+)", out)
    return out, int(m.group(1)) if m else 0


def portable_node() -> str:
    """Linux / macOS without a usable Node.js: download the official Node.js LTS from nodejs.org into runtime/node
    (no admin rights or package manager, works on read-only systems like Bazzite), checked against the SHA-256 list
    nodejs.org publishes next to it. Returns the node program, or "" when that isn't possible."""
    import hashlib as _h, platform, tarfile, urllib.request
    have = RUNTIME / "node" / "bin" / "node"
    if have.is_file():
        return str(have)
    osn = {"linux": "linux", "darwin": "darwin"}.get(sys.platform)
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
    if not osn or not arch:
        return ""
    base = f"https://nodejs.org/dist/latest-v{NODE_MAJOR}.x/"
    print(f"[retro-hub] Node.js isn't installed: downloading the official Node.js {NODE_MAJOR} LTS from nodejs.org "
          f"into {RUNTIME.name}/ (about 30 MB, only this once)...")
    dl = RUNTIME / "download"
    curl = shutil.which("curl")

    def fetch(url: str, dest: Path) -> None:
        # curl uses the system's certificates (python.org's Python on macOS often has none); Python as a fallback.
        if curl:
            subprocess.run([curl, "-fsSL", "--proto", "=https", "--retry", "2", "-o", str(dest), url], check=True)
        else:
            with urllib.request.urlopen(url, timeout=600) as r, open(dest, "wb") as f:
                shutil.copyfileobj(r, f)
    try:
        dl.mkdir(parents=True, exist_ok=True)
        fetch(base + "SHASUMS256.txt", dl / "SHASUMS256.txt")
        sums = (dl / "SHASUMS256.txt").read_text(encoding="utf-8")
        want, name = next(ln.split() for ln in sums.splitlines() if ln.endswith(f"-{osn}-{arch}.tar.gz"))
        tgz = dl / name
        fetch(base + name, tgz)
        if _h.sha256(tgz.read_bytes()).hexdigest() != want:
            tgz.unlink()
            print("[retro-hub] The Node.js download doesn't match nodejs.org's checksum; it was deleted.", file=sys.stderr)
            return ""
        top = name[: -len(".tar.gz")]
        with tarfile.open(tgz) as t:
            members = [m for m in t.getmembers() if m.name.startswith(top + "/") and ".." not in m.name.split("/")]
            try:
                t.extractall(RUNTIME, members=members, filter="data")   # refuses links or paths leaving RUNTIME
            except TypeError:                                          # Python without extraction filters
                t.extractall(RUNTIME, members=members)
        shutil.rmtree(RUNTIME / "node", ignore_errors=True)
        (RUNTIME / top).rename(RUNTIME / "node")
        print(f"[retro-hub] Node.js ready in {RUNTIME.name}/node (checksum OK).")
        return str(have) if have.is_file() else ""
    except Exception as e:  # noqa: BLE001 - no internet, odd platform...: fall back to the install help below
        print(f"[retro-hub] Couldn't download Node.js ({e}).", file=sys.stderr)
        return ""
    finally:
        shutil.rmtree(dl, ignore_errors=True)


def find_node() -> str:
    node = shutil.which("node")
    if not node and os.name != "nt":
        node = _nix_which("node")          # Homebrew's node (macOS, Bazzite) when Homebrew isn't on PATH
    if os.name != "nt" and (not node or _node_version(node)[1] < MIN_NODE):
        node = portable_node() or node     # none, or too old: RetroDuck's own copy from nodejs.org
    if node and os.name != "nt":
        # Put node's folder first on PATH so npm (a script that runs "env node") uses this same node.
        os.environ["PATH"] = str(Path(node).parent) + os.pathsep + os.environ.get("PATH", "")
    if not node:
        fail("Node.js was not found. Install Node.js 18 or newer, then run this launcher again:\n"
             "    Windows / any:      https://nodejs.org (LTS)\n"
             "    macOS:              brew install node\n"
             "    Bazzite / SteamOS:  brew install node\n"
             "    Ubuntu / Debian:    sudo apt install nodejs npm      Fedora: sudo dnf install nodejs\n"
             "    Arch:               sudo pacman -S nodejs npm\n"
             "  Or use Docker instead (see README.md).")
    try:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=15).stdout.strip()
    except (OSError, subprocess.SubprocessError) as e:
        fail(f"Could not run Node.js: {e}")
    m = re.match(r"v(\d+)", out)
    if not m or int(m.group(1)) < MIN_NODE:
        fail(f"Node.js {out or '(unknown version)'} is too old. RetroDuck needs Node.js {MIN_NODE} or newer.")
    print(f"[retro-hub] Node.js {out}")
    return node


def install_deps() -> None:
    """npm ci on the first run, and again only when package-lock.json changed (an update with a new dependency).
    node_modules/.install-hash remembers the lock file it was installed from, so later launches skip npm."""
    lock = ROOT / "package-lock.json"
    mark = ROOT / "node_modules" / ".install-hash"
    want = hashlib.sha256(lock.read_bytes()).hexdigest() if lock.is_file() else ""
    have_ws = (ROOT / "node_modules" / "ws" / "package.json").is_file()
    if have_ws:
        try:
            got = mark.read_text(encoding="utf-8").strip()
        except OSError:
            got = None
        if got is None:                 # installed before 0.4.4.4: trust it and remember this lock file
            try:
                mark.write_text(want, encoding="utf-8")
            except OSError:
                pass
            return
        if got == want:
            return
    npm = shutil.which("npm")
    if not npm:
        if have_ws:
            return print("[retro-hub] package-lock.json changed but npm wasn't found; keeping the installed dependency.")
        fail("npm was not found. It normally comes with Node.js; reinstall Node.js from https://nodejs.org.")
    print("[retro-hub] " + ("Dependencies changed: updating them (npm ci)..." if have_ws else "First run: installing the server dependency (npm ci)..."))
    if subprocess.run([npm, "ci", "--omit=dev", "--ignore-scripts"], cwd=ROOT).returncode != 0:
        if have_ws and (ROOT / "node_modules" / "ws" / "package.json").is_file():
            return print("[retro-hub] npm ci failed (offline?); starting with the installed dependency.")
        fail("npm ci failed. Check your internet connection and try again.")
    try:
        mark.write_text(want, encoding="utf-8")
    except OSError:
        pass


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        val = val.strip()
        if val.startswith("#"):
            val = ""
        elif val[:1] in "\"'" and val[-1:] == val[:1] and len(val) >= 2:
            val = val[1:-1]
        else:
            val = re.split(r"\s+#", val, maxsplit=1)[0].strip()
        if val:
            values[key.strip()] = val
    return values


def first_run_env() -> None:
    if ENV_FILE.exists():
        return
    admin = secrets.token_urlsafe(12)
    ENV_FILE.write_text(
        "# Created by launch.py. Edit freely; see .env.example for every option.\n"
        "# Players make local accounts in the browser; each host sets their own lobby password.\n"
        f"ADMIN_PASSWORD={admin}\n"
        "PORT=8080\n"
        "MAX_PLAYERS=4\n",
        encoding="utf-8",
    )
    print(f"[retro-hub] Created {ENV_FILE.name} with a new owner password (change it there any time).")


CLOUDFLARED_HELP = (
    "cloudflared (Cloudflare Tunnel) was not found. Install it, then run this again:\n"
    "    Windows:                      winget install --id Cloudflare.cloudflared\n"
    "    macOS:                        brew install cloudflared\n"
    "    Bazzite / SteamOS (Homebrew): brew install cloudflared\n"
    "    Arch:                         sudo pacman -S cloudflared\n"
    "    Ubuntu / Debian / Fedora:     Cloudflare's package repo (pkg.cloudflare.com), or brew install cloudflared\n"
    "    Downloads: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/\n"
    "  (Open a new terminal after installing so it is on PATH.)"
)
QUICK_URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
# Homebrew (macOS Apple silicon / Intel, Linux incl. Bazzite) and per-user bins: often missing from PATH when the
# launcher is started from a desktop shortcut instead of a terminal.
NIX_BIN_DIRS = ("/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "~/.linuxbrew/bin", "~/.local/bin")


def _nix_which(name: str) -> str:
    for d in NIX_BIN_DIRS:
        p = Path(os.path.expanduser(d)) / name
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return ""


def find_cloudflared() -> str:
    exe = shutil.which("cloudflared")
    if not exe and os.name == "nt":
        # winget installs here but a terminal opened before the install has the old PATH
        for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
            cand = Path(base or "") / "cloudflared" / "cloudflared.exe"
            if base and cand.is_file():
                exe = str(cand)
                break
    if not exe and os.name != "nt":
        exe = _nix_which("cloudflared")
        brew = shutil.which("brew") or _nix_which("brew")
        # macOS and Bazzite/SteamOS have Homebrew: offer to install Cloudflare's official formula right here.
        if not exe and brew and sys.stdin.isatty():
            ans = input("[retro-hub] cloudflared isn't installed. Install it now with Homebrew (brew install cloudflared)? [Y/n] ")
            if ans.strip().lower() in ("", "y", "yes"):
                subprocess.run([brew, "install", "cloudflared"])
                exe = shutil.which("cloudflared") or _nix_which("cloudflared")
    if not exe:
        fail(CLOUDFLARED_HELP)
    return exe


def start_tunnel(exe: str, port: int, env: dict[str, str]) -> tuple[subprocess.Popen, str]:
    """Start cloudflared. Returns the process and the public https address."""
    token = env.get("TUNNEL_TOKEN", "")
    if token:
        public = env.get("PUBLIC_URL", "").rstrip("/")
        if not public.startswith("https://"):
            fail("TUNNEL_TOKEN is set, so this is a named tunnel: also set PUBLIC_URL in .env to its address "
                 "(for example https://play.example.com).")
        # The token goes through the environment (TUNNEL_TOKEN), never the command line, so other
        # programs listing processes can't read it.
        cmd = [exe, "tunnel", "--no-autoupdate", "run"]
        tun_env = {**os.environ, "TUNNEL_TOKEN": token}
    else:
        public = ""
        cmd = [exe, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}"]
        tun_env = {k: v for k, v in os.environ.items() if k != "TUNNEL_TOKEN"}
    print("[retro-hub] Starting Cloudflare Tunnel...")
    proc = subprocess.Popen(cmd, cwd=ROOT, env=tun_env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            text=True, errors="replace")
    found = threading.Event()
    seen: list[str] = []
    box = {"url": public, "up": False}

    def pump() -> None:  # keep reading so cloudflared never blocks on a full pipe
        assert proc.stderr is not None
        for line in proc.stderr:
            seen.append(line.rstrip())
            del seen[:-15]
            if not box["url"]:
                m = QUICK_URL_RE.search(line)
                if m:
                    box["url"] = m.group(0)
            if "Registered tunnel connection" in line:
                box["up"] = True
            if box["url"] and box["up"]:
                found.set()

    threading.Thread(target=pump, daemon=True).start()
    end = time.time() + 45
    while time.time() < end and not found.is_set():
        if proc.poll() is not None:
            break
        found.wait(0.25)
    if not found.is_set():
        if proc.poll() is None:
            proc.terminate()
        tail = "\n    ".join(seen[-8:]) or "(no output)"
        fail(f"Cloudflare Tunnel did not come up. Last messages from cloudflared:\n    {tail}")
    return proc, box["url"]


def lan_ip() -> str | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # UDP connect sends no packets; it only picks the outgoing interface
        ip = s.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None
    finally:
        s.close()


# "localhost" is two addresses. Browsers try ::1 (IPv6) first: Firefox always, Chrome/Edge on Windows. Up to 1.26.0
# only 127.0.0.1 was checked, so a program holding [::1]:PORT went unnoticed and got the browser instead of the hub.
LOOPBACKS = ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1"))
RUN_FILE = ROOT / "run" / "retro-hub.json"
DUCKLING_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")     # same rule as RH_INSTANCE in server.mjs


def port_user(port: int) -> str | None:
    """The loopback address on which something already accepts connections on this port, or None."""
    for family, addr in LOOPBACKS:
        try:
            with socket.socket(family, socket.SOCK_STREAM) as s:
                s.settimeout(0.5)
                if s.connect_ex((addr, port)) == 0:
                    return addr
        except OSError:  # no IPv6 on this computer: nothing can listen there
            continue
    return None


def port_free(port: int) -> bool:
    return port_user(port) is None


def wait_for_ready(proc: subprocess.Popen, launch_id: str, timeout: float = 30.0, run_file: Path = RUN_FILE) -> bool:
    """True once this server wrote its run file: it does that only after checking that both loopback addresses
    reach it (see verifyLocalhost in server.mjs)."""
    end = time.time() + timeout
    while time.time() < end:
        if proc.poll() is not None:
            return False
        try:
            # Matched by a token from this launch, not the PID: a Node.js shim (volta, nvm) runs node as a child.
            if json.loads(run_file.read_text(encoding="utf-8")).get("launch") == launch_id:
                return True
        except (OSError, ValueError, AttributeError):
            pass
        time.sleep(0.25)
    return False


SCRIPTS = ("launch.sh", "stop.sh", "launch-tunnel.sh", "RetroDuck.command")


def fix_script_modes() -> None:
    """macOS / Linux: make the launchers runnable again. Updaters before 1.41 wrote replaced files without the
    executable bit, so a double-click on RetroDuck.command would fail after updating."""
    if os.name == "nt":
        return
    for name in SCRIPTS:
        p = ROOT / name
        try:
            if p.is_file() and not os.access(p, os.X_OK):
                p.chmod(p.stat().st_mode | 0o755)
        except OSError:
            pass


# 🔄 Update & Restart from the hub (owner, this PC or the home network): the server exits with this code, and this
# launcher installs the update while the hub is stopped, then starts it again. The tunnel stays up meanwhile.
UPDATE_EXIT = 75
UPDATER = ROOT / "setup" / "update.py"
# 📦 Move RetroDuck (owner on this PC): the server exits with this code after writing run/move-request.json; this
# launcher hands the move to setup/relocate.py (run from a temp copy, because a folder in use can't be moved) and
# exits. relocate.py waits for this launcher (and the RetroDuck window) to close, moves, and starts RetroDuck again.
MOVE_EXIT = 76


def hand_off_move(argv: list[str]) -> bool:
    req_file = ROOT / "run" / "move-request.json"
    try:
        req = json.loads(req_file.read_text(encoding="utf-8"))
        req_file.unlink()
        dest = str(req["to"])
        if time.time() - float(req.get("at", 0)) > 120:
            raise ValueError("old request")
    except (OSError, ValueError, KeyError, TypeError):
        print("[retro-hub] The move request was missing or too old; nothing was moved.")
        return False
    import tempfile
    tmp = Path(tempfile.mkdtemp(prefix="retroduck-move-"))
    shutil.copy2(ROOT / "setup" / "relocate.py", tmp / "relocate.py")
    window = os.environ.get("RH_WINDOW") == "1"
    pids = [os.getpid()] + ([os.getppid()] if window else [])
    cmd = [sys.executable, "-I", str(tmp / "relocate.py"), "run", "--from", str(ROOT), "--to", dest,
           "--wait", ",".join(map(str, pids)), "--relaunch", "window" if window else "launch", "--args", json.dumps(argv)]
    kw: dict = {"cwd": tmp, "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200 | 0x08000000      # detached, own group, no window
    else:
        kw["start_new_session"] = True
    subprocess.Popen(cmd, **kw)
    print(f"[retro-hub] Moving RetroDuck to {dest}. It starts again from there by itself "
          f"(log: {Path(tempfile.gettempdir()) / 'retroduck-move.log'}).")
    return True


def run_updater(*args: str, timeout: int = 900) -> dict:
    """setup/update.py <args> -> its JSON answer (never raises)."""
    try:
        r = subprocess.run([sys.executable, str(UPDATER), *args], capture_output=True, text=True, timeout=timeout, cwd=ROOT)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError) as e:
        return {"ok": False, "error": f"the updater gave no answer ({type(e).__name__})"}


def recover_update() -> None:
    """An install cut off half-way (power cut, crash): put every file back before the hub starts."""
    if not (ROOT / "cache" / "update" / "journal.json").is_file():
        return
    out = run_updater("recover", timeout=300)
    if out.get("rolledBack"):
        print("[retro-hub] An update stopped half-way last time; every file was put back." if out.get("ok")
              else f"[retro-hub] An update stopped half-way and couldn't be fully undone: {out.get('error')}")


def offer_update() -> None:
    """Someone at the terminal: say when a newer RetroDuck release is out and offer to install it (the same checked
    updater the RetroDuck window uses: GitHub only, SHA-256, backup of replaced files). Never blocks a start."""
    if not sys.stdin.isatty():
        return
    upd = ROOT / "setup" / "update.py"
    try:
        r = subprocess.run([sys.executable, str(upd), "check"], capture_output=True, text=True, timeout=25)
        st = json.loads(r.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return                                         # offline or GitHub busy: just start
    if st.get("ok") and st.get("state") == "manual":   # can't install over this one: point to the download page
        lt = st.get("latest") or {}
        print(f"[retro-hub] {lt.get('name') or 'A newer RetroDuck'} is out. It needs a fresh download (it can't update "
              f"this folder by itself): {lt.get('page') or 'the GitHub releases page'}")
        return
    if not st.get("ok") or st.get("state") != "newer":
        return
    name = (st.get("latest") or {}).get("name") or "A newer RetroDuck"
    ans = input(f"[retro-hub] {name} is out (this is {st.get('version')}). Update now? [Y/n] ").strip().lower()
    if ans not in ("", "y", "yes"):
        return
    print("[retro-hub] Updating (download, checksum, backup of changed files)...")
    r = subprocess.run([sys.executable, str(upd), "apply"], capture_output=True, text=True)
    try:
        out = json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        out = {"ok": False, "error": (r.stderr or "the updater gave no answer").strip()[-300:]}
    if not out.get("ok"):
        print(f"[retro-hub] Update not installed: {out.get('error')}. Starting this version.")
        return
    print(f"[retro-hub] Updated to {out.get('release')} ({out.get('changed', 0)} changed, {out.get('added', 0)} new files). Restarting...")
    fix_script_modes()
    os.execv(sys.executable, [sys.executable, str(ROOT / "launch.py"), *sys.argv[1:]])


def main() -> None:
    ap = argparse.ArgumentParser(description="Run RetroDuck locally and open it in the browser.")
    ap.add_argument("--port", type=int, help="HTTP port (default: PORT from .env, else 8080)")
    ap.add_argument("--roms", help="ROM library folder (default: ./roms)")
    ap.add_argument("--access-password", help="optional server-wide access code (overrides .env)")
    ap.add_argument("--admin-password", help="owner password for 'Unlock library' (overrides .env)")
    ap.add_argument("--localhost-only", action="store_true", help="only accept connections from this computer")
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--instance", metavar="NAME",
                    help="run a duckling: an extra server from this folder with its own --port (stop it with "
                         "python stop.py --instance NAME)")
    ap.add_argument("--setup", action="store_true", help="ask the first-run questions again (desktop shortcut)")
    ap.add_argument("--create-shortcut", action="store_true", help="create the RetroHub desktop shortcut, then start")
    ap.add_argument("--tunnel", action="store_true",
                    help="share the hub over the internet with a Cloudflare Tunnel (needs cloudflared installed)")
    ap.add_argument("--lan", action="store_true",
                    help="with --tunnel: also keep accepting Wi-Fi/LAN connections (default: tunnel only)")
    ap.add_argument("--no-update-check", action="store_true", help="don't ask about a newer RetroDuck release")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass

    if sys.version_info < (3, 8):
        fail("Python 3.8 or newer is required.")
    fix_script_modes()
    if args.instance is None:
        recover_update()
    if args.instance is None and not args.no_update_check and os.environ.get("RH_NO_UPDATE_CHECK") != "1":
        offer_update()
    node = find_node()
    install_deps()
    # First run (or --setup / --create-shortcut): offer a desktop shortcut with the RetroDuck icon. Asked once;
    # the answer is kept in .retrohub-config.json. Only when someone is at the terminal to answer.
    sys.path.insert(0, str(ROOT / "setup"))
    import shortcut  # noqa: E402 - setup/shortcut.py
    if args.create_shortcut:
        shortcut.report(shortcut.create())
    elif args.instance is None:          # a duckling never asks the first-run questions: the main hub did
        shortcut.prompt(force=args.setup)
    first_run_env()

    env = os.environ.copy()
    for k, v in read_env(ENV_FILE).items():
        env.setdefault(k, v)
    # 📥 --setup (the "Install RetroDuck" double-click): a one-time link that makes whoever opens it on THIS computer
    # the owner, so the setup wizard can download emulators without first digging the owner password out of .env.
    # The hub accepts it once, within 30 minutes, only from this computer, and only while no owner key is set.
    claim = ""
    if args.setup and args.instance is None and not env.get("ADMIN_KEYS"):
        claim = secrets.token_urlsafe(24)
        env["RD_OWNER_CLAIM"] = claim
    duckling = ""
    if args.instance is not None:
        duckling = args.instance.strip().lower()
        if not DUCKLING_RE.match(duckling) or duckling == "main":
            fail(f"--instance {args.instance!r}: use 1-24 letters, digits or - (not 'main').")
        if not args.port:
            fail(f"A duckling needs its own port: python launch.py --instance {duckling} --port 8081")
        if args.tunnel:
            fail("--tunnel is for the main hub. A duckling is reached on this network (or later through MommaDock).")
        env["RH_INSTANCE"] = duckling
        # .env describes the main hub: its public address and tunnel token are not this duckling's.
        for k in ("PUBLIC_URL", "TUNNEL_TOKEN"):
            env.pop(k, None)
    if args.port:
        env["PORT"] = str(args.port)
    if args.roms:
        roms = Path(args.roms).expanduser().resolve()
        if not roms.is_dir():
            fail(f"ROM folder not found: {roms}")
        env["ROMS_DIR"] = str(roms)
    if args.access_password:
        env["ACCESS_PASSWORD"] = args.access_password
    if args.admin_password:
        env["ADMIN_PASSWORD"] = args.admin_password
    if args.localhost_only:
        env["HOST"] = "127.0.0.1"
    # Native emulators: the guest-controller bridge (core/streaming/input_bridge.py) runs on this Python.
    env.setdefault("RH_PYTHON", sys.executable)

    try:
        port = int(env.get("PORT", "8080"))
    except ValueError:
        fail(f"PORT must be a number, got {env.get('PORT')!r}")
    env["PORT"] = str(port)
    taken = port_user(port)
    if taken:
        fail(f"Port {port} is already in use by another program (on {taken}). Browsers would open that program instead "
             f"of RetroDuck.\n  Close it, or run: python launch.py --port {port + 1}   (or change the port in the RetroDuck window: "
             f"Settings).\n  Which program: " + (f"netstat -ano | findstr :{port}  (last number = PID, see Task Manager)"
                                                    if os.name == "nt" else f"lsof -i :{port}"))

    tunnel: subprocess.Popen | None = None
    public = ""
    if args.tunnel:
        cloudflared = find_cloudflared()
        # Tunnel only by default: the hub listens on this computer alone and cloudflared is its one door,
        # so forwarded client IPs can't be faked from the LAN.
        if not args.lan:
            env["HOST"] = "127.0.0.1"
        tunnel, public = start_tunnel(cloudflared, port, env)
        env["PUBLIC_URL"] = public

    if not duckling:
        env["RH_SUPERVISOR"] = "launch"      # this launcher can restart the hub: the hub may offer Update & Restart
    run_file = ROOT / "run" / (f"retro-hub.{duckling}.json" if duckling else "retro-hub.json")

    def start_hub() -> tuple[subprocess.Popen, bool]:
        env["RH_LAUNCH_ID"] = secrets.token_hex(8)
        p = subprocess.Popen([node, "server.mjs"], cwd=ROOT, env=env)
        return p, wait_for_ready(p, env["RH_LAUNCH_ID"], run_file=run_file)

    def end(p: subprocess.Popen | None) -> None:
        if p is not None and p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()

    proc, ready = start_hub()

    def stop(*_: object) -> None:
        for p in (proc, tunnel):
            if p is not None and p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
        sys.exit(0)

    signal.signal(signal.SIGINT, stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, stop)

    if not ready:
        if tunnel is not None and tunnel.poll() is None:
            tunnel.terminate()
        code = proc.poll()
        if code is not None:
            fail(f"The server exited early (code {code}). See the messages above.")
        fail(f"The server did not start on port {port} within 30 seconds.")

    # The host always opens the hub on localhost, tunnel or not: native emulators and Library folders only work from
    # this computer's own address, and invite links still use the public address (the server gets PUBLIC_URL).
    url = f"http://localhost:{port}"
    print("\n" + "=" * 60)
    print(f"  RetroDuck is running:   {url}")
    if public:
        print(f"  Public address:         {public}")
        print("  Send friends invite links from the hub (Copy invite link); they use the public address and work from anywhere.")
        if not env.get("TUNNEL_TOKEN"):
            print("  This free address changes every time you start with --tunnel.")
        if not env.get("ACCESS_PASSWORD"):
            print("  Tip: anyone with the address can make an account. Set ACCESS_PASSWORD in .env to require a code.")
    ip = None if (args.localhost_only or (args.tunnel and not args.lan)) else lan_ip()
    if ip:
        print(f"  Friends on your Wi-Fi:  http://{ip}:{port}")
    print("  Friends: open the link, make an account, join your lobby with its password.")
    # Passwords are never printed (terminal scrollback and logs keep them); say where they are instead.
    if env.get("ACCESS_PASSWORD"):
        print("  Server access code:     the one you passed with --access-password" if args.access_password
              else f"  Server access code:     ACCESS_PASSWORD in {ENV_FILE}")
    if env.get("ADMIN_PASSWORD"):
        print(f"  Owner unlock password:  ADMIN_PASSWORD in {ENV_FILE}")
    if duckling:
        print(f"  This is duckling \"{duckling}\". Stop it with Ctrl+C or: python stop.py --instance {duckling}")
    print("  Press Ctrl+C to stop.")
    print("=" * 60 + "\n")
    if not args.no_browser:
        webbrowser.open(url + (f"/#claim={claim}" if claim else ""))

    while True:
        try:
            code = proc.wait()
        except KeyboardInterrupt:
            stop()
            return
        if code == MOVE_EXIT and not duckling:
            if hand_off_move(sys.argv[1:]):
                end(tunnel)
                sys.exit(MOVE_EXIT)
            proc, ready = start_hub()
            if not ready:
                end(tunnel)
                fail("The server didn't start again.")
            continue
        if code != UPDATE_EXIT or duckling:
            break
        # 🔄 Update & Restart: the hub is stopped now, so its files can be replaced.
        print("\n[retro-hub] Installing the update (download, checksum, Defender, backup of changed files)...")
        out = run_updater("apply")
        print(f"[retro-hub] Updated to {out.get('release')} ({out.get('changed', 0)} changed, {out.get('added', 0)} new files)."
              if out.get("ok") else f"[retro-hub] Update not installed: {out.get('error')}. Starting this version again.")
        fix_script_modes()
        proc, ready = start_hub()
        if not ready and out.get("ok"):
            print("[retro-hub] The new version didn't start. Putting the old files back...")
            end(proc)
            back = run_updater("rollback", "the new version didn't start")
            print("[retro-hub] The old version is back." if back.get("ok") else f"[retro-hub] {back.get('error')}")
            proc, ready = start_hub()
        if not ready:
            end(tunnel)
            fail("The server didn't start again after the update. See the messages above.")
        print(f"[retro-hub] RetroDuck is running again: {url}  (launcher changes take effect on the next start)")
    if tunnel is not None and tunnel.poll() is None:  # server stopped (stop.py / owner button): close the tunnel too
        tunnel.terminate()
        try:
            tunnel.wait(timeout=5)
        except subprocess.TimeoutExpired:
            tunnel.kill()
    sys.exit(code)


if __name__ == "__main__":
    main()
