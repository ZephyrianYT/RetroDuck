#!/usr/bin/env python3
"""RetroDuck stations: several play stations on one computer (Duckling Mode, phase 2).

A station is a duckling (an extra RetroDuck server from this folder, see README-ADVANCED "Ducklings") plus its own
browser window, full screen on its own monitor. Four stations on one PC = four lobbies, four screens.

    python stations.py monitors              list this computer's monitors
    python stations.py init --count 2        write stations.json (station1 on monitor 1, station2 on monitor 2, ...)
    python stations.py plan                  show what start would do, change nothing
    python stations.py start [NAME ...]      start the stations (all, or the ones named)
    python stations.py start --windowed      the same, in normal windows instead of kiosk (for setting up)
    python stations.py status                what is running
    python stations.py stop [NAME ...]       close the station windows and stop their ducklings
    python stations.py pads                  the pad router (start runs it for you; Windows, Xbox-style controllers)

stations.json (next to this file, never shipped):
    {"browser": "",                          "" = find Chrome, else Edge; or a full path to chrome.exe / msedge.exe
     "stations": [{"name": "station1", "port": 8081, "monitor": 1, "mode": "player", "pad": 1, "audio": "",
                   "page": "big.html"}]}
  name     duckling name (1-24 letters, digits or -)     port     its own port (never the main hub's)
  monitor  number from `stations.py monitors`            page     big.html (Big screen) or / (the hub)
  mode     "player": sign in, then claim player 1 with your controller (released when you sign out)
           "seat":   controller `pad` is always player 1 of this station, no claiming
  pad      1-4, the controller for seat mode            audio    speakers (saved, NOT used yet: sound plays on the PC's default speakers)
  position optional [x, y] for the window when the monitor guess is wrong on a scaled screen

Controllers: Chrome only gives controllers to the focused window, so station windows never read the PC's pads.
The pad router reads Xbox-style (XInput) controllers, which works in the background, and sends each station only
its own controller as player 1. Each start makes new random secrets: the router proves itself to the duckling with
one (RH_STATION_SECRET), the station window with another, kept after the # of its address (RH_SEAT_TOKEN).

Every station window has its own browser profile (cache/ducklings/<name>/browser), so sign-ins and settings stay
per station and Chrome honours the window position. Only programs this script started are ever closed.
Uses only the Python standard library (Python 3.8+).
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it.
# Older installs and the dev copy are flat (everything in one folder): then this does nothing.
LAYOUT_HOME = ROOT.parent if ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir() else None
if LAYOUT_HOME:
    for _k, _d in (("ROMS_DIR", "roms"), ("EMULATORS_DIR", "emulators")):
        if not os.environ.get(_k, "").strip():
            os.environ[_k] = str(LAYOUT_HOME / _d)
CONFIG = ROOT / "stations.json"
RUN_DIR = ROOT / "run"
STATE = RUN_DIR / "stations-state.json"          # PIDs this script started (not a retro-hub.*.json run file)
LOG_DIR = RUN_DIR / "stations"
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")  # same rule as RH_INSTANCE in server.mjs
WIN = os.name == "nt"
BROWSER_NAMES = {"chrome.exe", "msedge.exe", "chromium.exe", "brave.exe"}
HINTS = ["up", "right", "down", "left"]          # claim gestures: hold this direction and press A
ARROW = {"up": "↑", "right": "→", "down": "↓", "left": "←"}
ROUTER = "_router"                                # state key of the pad router (station names never start with _)


def say(msg: str) -> None:
    print(f"[stations] {msg}")


def fail(msg: str, code: int = 1) -> "None":
    print(f"[stations] {msg}", file=sys.stderr)
    sys.exit(code)


# ------------------------------------------------------------------ monitors
def monitors() -> list[dict]:
    """Monitors in Windows' order, primary first. Coordinates are physical pixels on the virtual desktop."""
    if not WIN:
        return []
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    try:  # per-monitor DPI aware: real pixel coordinates on scaled screens
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except (AttributeError, OSError):
        pass

    class MONITORINFOEXW(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT),
                    ("dwFlags", wintypes.DWORD), ("szDevice", wintypes.WCHAR * 32)]

    found: list[dict] = []
    PROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT),
                              wintypes.LPARAM)

    def cb(hmon, _hdc, _rect, _data):
        mi = MONITORINFOEXW()
        mi.cbSize = ctypes.sizeof(MONITORINFOEXW)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            r = mi.rcMonitor
            scale = 100
            try:
                dpi_x, dpi_y = wintypes.UINT(), wintypes.UINT()
                if ctypes.windll.shcore.GetDpiForMonitor(hmon, 0, ctypes.byref(dpi_x), ctypes.byref(dpi_y)) == 0:
                    scale = round(dpi_x.value * 100 / 96)
            except (AttributeError, OSError):
                pass
            found.append({"x": r.left, "y": r.top, "w": r.right - r.left, "h": r.bottom - r.top,
                          "primary": bool(mi.dwFlags & 1), "device": mi.szDevice, "scale": scale})
        return True

    user32.EnumDisplayMonitors(None, None, PROC(cb), 0)
    found.sort(key=lambda m: (not m["primary"], m["x"], m["y"]))
    for i, m in enumerate(found, 1):
        m["number"] = i
    return found


def cmd_monitors(_args) -> int:
    mons = monitors()
    if not mons:
        say("Monitor listing works on Windows only. Set \"position\": [x, y] per station in stations.json instead.")
        return 0
    for m in mons:
        print(f"  monitor {m['number']}: {m['w']}x{m['h']} at {m['x']},{m['y']}  scale {m['scale']}%"
              + ("  (primary)" if m["primary"] else ""))
    return 0


# ------------------------------------------------------------------ config
def main_port() -> int:
    """The main hub's port (PORT in .env, else 8080). Stations never use it."""
    try:
        for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*PORT\s*=\s*(\d+)\s*$", line)
            if m:
                return int(m.group(1))
    except OSError:
        pass
    return 8080


def load_config() -> dict:
    try:
        cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    except FileNotFoundError:
        fail(f"No {CONFIG.name} yet. Make one with: python stations.py init --count 2")
    except (ValueError, OSError) as e:
        fail(f"stations.json could not be read: {e}")
    if not isinstance(cfg, dict) or not isinstance(cfg.get("stations"), list) or not cfg["stations"]:
        fail("stations.json needs a \"stations\" list with at least one station.")
    taken_names, taken_ports, hub = set(), set(), main_port()
    for i, s in enumerate(cfg["stations"], 1):
        where = f"station {i} in {CONFIG.name}"
        if not isinstance(s, dict):
            fail(f"{where} is not an object.")
        name = str(s.get("name", "")).strip().lower()
        if not NAME_RE.match(name) or name == "main":
            fail(f"{where}: name {s.get('name')!r} must be 1-24 letters, digits or - (not 'main').")
        port = s.get("port")
        if not isinstance(port, int) or not 1024 <= port <= 65535:
            fail(f"{where} ({name}): port must be a number from 1024 to 65535.")
        if port == hub:
            fail(f"{where} ({name}): port {port} is the main hub's port. Give the station its own port.")
        if name in taken_names or port in taken_ports:
            fail(f"{where} ({name}): every station needs its own name and port.")
        taken_names.add(name)
        taken_ports.add(port)
        s["name"] = name
        pos = s.get("position")
        if pos is not None and not (isinstance(pos, list) and len(pos) == 2 and all(isinstance(v, int) for v in pos)):
            fail(f"{where} ({name}): position must look like [1920, 0].")
        page = str(s.get("page") or "big.html").lstrip("/")
        if not re.fullmatch(r"[a-z0-9-]*(\.html)?", page):
            fail(f"{where} ({name}): page must be a RetroDuck page like big.html, or empty for the hub.")
        s["page"] = page
        mode = str(s.get("mode") or "player").strip().lower()
        if mode not in ("player", "seat"):
            fail(f"{where} ({name}): mode must be \"player\" or \"seat\".")
        s["mode"] = mode
        pad = s.get("pad")
        if pad is not None and not (isinstance(pad, int) and 1 <= pad <= 4):
            fail(f"{where} ({name}): pad must be 1, 2, 3 or 4 (Windows has 4 Xbox controller slots).")
        if mode == "seat" and pad is None:
            fail(f"{where} ({name}): seat mode needs \"pad\": 1-4, the controller that is always player 1 here.")
    seats = [s["pad"] for s in cfg["stations"] if s["mode"] == "seat"]
    if len(seats) != len(set(seats)):
        fail(f"Two seat-mode stations in {CONFIG.name} use the same pad. Give each its own.")
    players = [s for s in cfg["stations"] if s["mode"] == "player"]
    if len(players) + len(seats) > 4:
        say("Note: Windows has 4 Xbox controller slots, so at most 4 stations can have a controller at a time.")
    # The claim gesture each player-mode station shows: one station = just A; several = a direction each + A.
    for i, s in enumerate(players):
        s["hint"] = "a" if len(players) == 1 else HINTS[i % len(HINTS)]
    return cfg


def cmd_init(args) -> int:
    if CONFIG.exists() and not args.force:
        fail(f"{CONFIG.name} already exists. Edit it, or replace it with: python stations.py init --force")
    if not 1 <= args.count <= 8:
        fail("--count must be 1 to 8.")
    hub = main_port()
    ports, p = [], args.first_port
    while len(ports) < args.count:
        if p != hub:
            ports.append(p)
        p += 1
    mons = monitors()
    cfg = {"browser": "", "stations": [
        {"name": f"station{i}", "port": ports[i - 1], "monitor": i if i <= max(1, len(mons)) else 1,
         "mode": "player", "pad": i if i <= 4 else 1, "audio": "", "page": "big.html"}
        for i in range(1, args.count + 1)]}
    CONFIG.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
    say(f"Wrote {CONFIG} with {args.count} station(s) on ports {', '.join(map(str, ports))}.")
    if mons and args.count > len(mons):
        say(f"This computer has {len(mons)} monitor(s): the extra stations share monitor 1. Edit \"monitor\".")
    say("Check it with: python stations.py plan")
    return 0


# ------------------------------------------------------------------ browser
def find_browser(cfg: dict) -> str | None:
    want = str(cfg.get("browser") or "").strip()
    if want:
        p = Path(want).expanduser()
        if not p.is_file() or p.name.lower() not in BROWSER_NAMES | {"chrome", "chromium", "msedge"}:
            fail(f"\"browser\" in stations.json must be chrome.exe, msedge.exe, chromium.exe or brave.exe: {want}")
        return str(p)
    if WIN:
        bases = [os.environ.get(k, "") for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
        for rel in (r"Google\Chrome\Application\chrome.exe", r"Microsoft\Edge\Application\msedge.exe"):
            for b in bases:
                if b and Path(b, rel).is_file():
                    return str(Path(b, rel))
    for exe in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge", "chrome", "msedge"):
        hit = shutil.which(exe)
        if hit:
            return hit
    return None


def window_rect(s: dict, mons: list[dict]) -> tuple[int, int, int, int] | None:
    if s.get("position"):
        x, y = s["position"]
        return x, y, 1280, 720
    m = next((m for m in mons if m["number"] == s.get("monitor")), None)
    if not m:
        return None
    # Chrome places windows in its own (scaled) units; the top-left corner plus a margin lands on the right monitor
    # either way, and kiosk mode then fills that monitor.
    k = 100 / (m["scale"] or 100)
    return m["x"] + 40, m["y"] + 40, max(640, int(m["w"] * k) - 80), max(480, int(m["h"] * k) - 80)


def browser_args(exe: str, s: dict, rect, windowed: bool, seat: str) -> list[str]:
    profile = ROOT / "cache" / "ducklings" / s["name"] / "browser"
    # The seat token goes after #: browsers never send that part to a server (public/station.js reads and hides it).
    url = f"http://127.0.0.1:{s['port']}/{s['page']}?station={s['name']}#seat={seat}"
    cmd = [exe, f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
           # A station's game must keep running when another station's window has focus.
           "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
           "--disable-background-timer-throttling",
           # Kiosk screens have no one to click "allow sound" first.
           "--autoplay-policy=no-user-gesture-required"]
    if rect:
        x, y, w, h = rect
        cmd += [f"--window-position={x},{y}", f"--window-size={w},{h}"]
    cmd += [f"--app={url}"] if windowed else ["--kiosk", url]
    return cmd


# ------------------------------------------------------------------ state + processes
def read_state() -> dict:
    try:
        st = json.loads(STATE.read_text(encoding="utf-8"))
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def write_state(st: dict) -> None:
    if not st:
        try:
            STATE.unlink()
        except OSError:
            pass
        return
    RUN_DIR.mkdir(exist_ok=True)
    tmp = STATE.with_name(f"{STATE.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    os.replace(tmp, STATE)


def proc_name(pid: int) -> str | None:
    """Image name of a running PID, or None."""
    if not isinstance(pid, int) or pid <= 0:
        return None
    if WIN:
        try:
            out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True,
                                 text=True, timeout=10).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return None
        m = re.match(r'"([^"]+)","(\d+)"', out)
        return m.group(1).lower() if m and int(m.group(2)) == pid else None
    try:
        return Path(f"/proc/{pid}/comm").read_text().strip().lower()
    except OSError:
        return None


def close_browser(pid: int) -> bool:
    """Close a browser window this script opened. Checks the PID still belongs to a browser first (PIDs get reused)."""
    name = proc_name(pid)
    if not name or name not in BROWSER_NAMES | {"chrome", "chromium", "msedge", "brave"}:
        return False
    if WIN:
        subprocess.run(["taskkill", "/PID", str(pid), "/T"], capture_output=True, timeout=15)
        for _ in range(20):
            if proc_name(pid) is None:
                return True
            time.sleep(0.25)
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=15)
    else:
        os.kill(pid, 15)
    return True


def duckling_port(name: str) -> int | None:
    """Port of a running duckling (its run file exists and it answers), else None."""
    try:
        port = int(json.loads((RUN_DIR / f"retro-hub.{name}.json").read_text(encoding="utf-8"))["port"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/instance", timeout=3) as r:
            info = json.loads(r.read().decode("utf-8"))
        return port if info.get("duckling") == name else None
    except (OSError, ValueError):
        return None


def start_duckling(s: dict, info: dict) -> bool:
    """Start the station's duckling with new station secrets (kept in info), or reuse the one this script started."""
    name, port = s["name"], s["port"]
    running = duckling_port(name)
    if running == port:
        if not info.get("secret"):
            say(f"{name}: a duckling with this name is already running, but not started as a station. Stop it first: "
                f"python stop.py --instance {name}")
            return False
        if info.get("mode") != s["mode"]:
            say(f"{name}: still running in {info.get('mode')} mode. To switch to {s['mode']} mode: "
                f"python stations.py stop {name}, then start it again.")
        say(f"{name}: duckling already running on port {port}.")
        return True
    if running:
        say(f"{name}: a duckling with this name runs on port {running}, not {port}. Stop it first "
            f"(python stop.py --instance {name}).")
        return False
    # Every start gets new secrets, so a window or router from an older start can never drive this one.
    info.clear()
    info.update(secret=secrets.token_hex(32), seat=secrets.token_hex(16), mode=s["mode"], port=port)
    env = os.environ.copy()
    env.update(RH_STATION_SECRET=info["secret"], RH_SEAT_TOKEN=info["seat"], RH_STATION_MODE=s["mode"])
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    log = open(LOG_DIR / f"{name}.log", "w", encoding="utf-8")
    flags = (subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW) if WIN else 0
    proc = subprocess.Popen([sys.executable, str(ROOT / "launch.py"), "--instance", name, "--port", str(port),
                             "--no-browser"], cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=log,
                            stderr=subprocess.STDOUT, creationflags=flags, start_new_session=not WIN)
    log.close()
    end = time.time() + 45
    while time.time() < end:
        if proc.poll() is not None:
            say(f"{name}: the duckling stopped while starting (see run/stations/{name}.log).")
            return False
        if duckling_port(name) == port:
            say(f"{name}: duckling running on port {port}.")
            return True
        time.sleep(0.5)
    say(f"{name}: the duckling did not answer within 45 seconds (see run/stations/{name}.log).")
    return False


def pick(cfg: dict, names: list[str]) -> list[dict]:
    if not names:
        return cfg["stations"]
    want = [n.strip().lower() for n in names]
    known = {s["name"] for s in cfg["stations"]}
    bad = [n for n in want if n not in known]
    if bad:
        fail(f"Not in stations.json: {', '.join(bad)}. Stations: {', '.join(sorted(known))}.", 2)
    return [s for s in cfg["stations"] if s["name"] in want]


# ------------------------------------------------------------------ pad router
class XInput:
    """Xbox-style controllers through XInput (Windows). Works while another window has focus, unlike the browser.
    A frame is the W3C "standard gamepad" layout, so the station page reads it like any real controller:
    b[17] = A B X Y LB RB LT RT Back Start LS RS Up Down Left Right Guide (0..1), a[4] = LX LY RX RY (-1..1, up = -1)."""
    DLLS = ("xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll")
    BITS = [(0, 0x1000), (1, 0x2000), (2, 0x4000), (3, 0x8000), (4, 0x0100), (5, 0x0200), (8, 0x0020), (9, 0x0010),
            (10, 0x0040), (11, 0x0080), (12, 0x0001), (13, 0x0002), (14, 0x0004), (15, 0x0008)]
    _dll = None

    @classmethod
    def load(cls):
        if cls._dll is None and WIN:
            import ctypes
            for name in cls.DLLS:
                try:
                    cls._dll = ctypes.WinDLL(name)
                    break
                except OSError:
                    continue
        return cls._dll

    def __init__(self):
        import ctypes
        from ctypes import wintypes
        self.c = ctypes
        dll = self.load()
        if dll is None:
            raise OSError("XInput is not available")

        class GAMEPAD(ctypes.Structure):
            _fields_ = [("wButtons", wintypes.WORD), ("bLeftTrigger", ctypes.c_ubyte), ("bRightTrigger", ctypes.c_ubyte),
                        ("sThumbLX", ctypes.c_short), ("sThumbLY", ctypes.c_short),
                        ("sThumbRX", ctypes.c_short), ("sThumbRY", ctypes.c_short)]

        class STATE(ctypes.Structure):
            _fields_ = [("dwPacketNumber", wintypes.DWORD), ("Gamepad", GAMEPAD)]

        self.get = dll.XInputGetState
        self.get.argtypes = [wintypes.DWORD, ctypes.POINTER(STATE)]
        self.get.restype = wintypes.DWORD
        self.state = STATE()
        self.next_try = [0.0] * 4          # asking an empty slot is slow: try those once a second

    def read(self) -> list:
        out, now = [], time.monotonic()
        for slot in range(4):
            if self.next_try[slot] > now:
                out.append(None)
                continue
            if self.get(slot, self.c.byref(self.state)) != 0:
                self.next_try[slot] = now + 1.0
                out.append(None)
                continue
            g = self.state.Gamepad
            b = [0.0] * 17
            for i, bit in self.BITS:
                if g.wButtons & bit:
                    b[i] = 1.0
            b[6], b[7] = g.bLeftTrigger / 255, g.bRightTrigger / 255
            ax = lambda v: max(-1.0, v / 32767)                                  # noqa: E731
            out.append({"b": b, "a": [ax(g.sThumbLX), -ax(g.sThumbLY), ax(g.sThumbRX), -ax(g.sThumbRY)]})
        return out


class StdinPads:
    """Test feed instead of XInput: one JSON line per change, {"slot": 0, "b": [...17], "a": [...4]} or
    {"slot": 0, "off": true}. Lets the router be tested without controllers (stations.py pads --stdin)."""
    def __init__(self):
        self.pads = [None] * 4
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        for line in sys.stdin:
            try:
                m = json.loads(line)
                slot = int(m["slot"])
                if not 0 <= slot <= 3:
                    continue
                self.pads[slot] = None if m.get("off") else {
                    "b": [float(v) for v in (m.get("b") or [])][:17] + [0.0] * (17 - len(m.get("b") or [])),
                    "a": [float(v) for v in (m.get("a") or [])][:4] + [0.0] * (4 - len(m.get("a") or []))}
            except (ValueError, KeyError, TypeError):
                continue

    def read(self) -> list:
        return list(self.pads)


def held(pad: dict, hint: str) -> bool:
    """The claim gesture: A pressed while holding the direction (D-pad or left stick)."""
    b, a = pad["b"], pad["a"]
    return {"a": True, "up": b[12] > 0.5 or a[1] < -0.6, "down": b[13] > 0.5 or a[1] > 0.6,
            "left": b[14] > 0.5 or a[0] < -0.6, "right": b[15] > 0.5 or a[0] > 0.6}[hint]


class Link:
    """Keep-alive HTTP connection from the router to one station's duckling (loopback only)."""
    def __init__(self, port: int, secret: str):
        self.port, self.secret, self.conn, self.down_until = port, secret, None, 0.0

    def post(self, body: dict) -> dict | None:
        if time.monotonic() < self.down_until:
            return None
        data = json.dumps(body, separators=(",", ":")).encode()
        for attempt in (1, 2):                       # a keep-alive socket the server closed: reconnect once
            try:
                if self.conn is None:
                    self.conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
                self.conn.request("POST", "/api/station/pad", body=data,
                                  headers={"Content-Type": "application/json", "X-Station-Secret": self.secret})
                r = self.conn.getresponse()
                raw = r.read()
                if r.status != 200:
                    self.down_until = time.monotonic() + 2.0
                    return None
                return json.loads(raw.decode("utf-8"))
            except (OSError, http.client.HTTPException, ValueError):
                if self.conn is not None:
                    self.conn.close()
                self.conn = None
                if attempt == 2:
                    self.down_until = time.monotonic() + 1.0
        return None


def cmd_pads(args) -> int:
    """The pad router: reads the controllers and sends each running station its own. Started by `start`."""
    try:
        source = StdinPads() if args.stdin else XInput()
    except OSError as e:
        fail(f"Pad router: {e}.")
    if WIN:
        try:
            import ctypes
            ctypes.windll.winmm.timeBeginPeriod(1)      # 1 ms sleeps: read the controllers every ~4 ms
        except (AttributeError, OSError):
            pass
    say("Pad router started.")
    cfg, cfg_mtime = None, None
    links: dict[str, Link] = {}
    bound: dict[str, int] = {}          # station -> pad slot (0-3)
    claimed_for: dict[str, str] = {}    # player-mode station -> the account (hash) the pad was claimed for
    mask_a: set[int] = set()            # slots whose A press claimed a station: ignored until released
    remote: dict[str, dict] = {}        # last answer of each duckling
    last_sent: dict[str, tuple] = {}    # station -> (body json, time)
    prev_a = [False] * 4
    next_reload, empty_since = 0.0, None
    while True:
        now = time.monotonic()
        if now >= next_reload:                           # stations come and go: re-read the state file
            next_reload = now + 1.0
            try:
                m = CONFIG.stat().st_mtime
                if m != cfg_mtime:
                    cfg, cfg_mtime = load_config(), m
            except (OSError, SystemExit):
                pass
            st = read_state()
            live = {k: v for k, v in st.items() if k != ROUTER and isinstance(v, dict) and v.get("secret")}
            for name in list(links):
                if name not in live or links[name].secret != live[name]["secret"]:
                    links.pop(name)
                    bound.pop(name, None)
                    claimed_for.pop(name, None)
                    remote.pop(name, None)
                    last_sent.pop(name, None)
            for name, info in live.items():
                if name not in links and isinstance(info.get("port"), int):
                    links[name] = Link(info["port"], info["secret"])
            if not live:
                empty_since = empty_since or now
                if now - empty_since > 10:
                    say("No stations left: pad router stopped.")
                    return 0
            else:
                empty_since = None
        if cfg is None:
            time.sleep(0.25)
            continue
        by_name = {s["name"]: s for s in cfg["stations"]}
        pads = source.read()
        for slot in range(4):                            # a claim press stays out of the game until A is let go
            if slot in mask_a and not (pads[slot] and pads[slot]["b"][0] > 0.5):
                mask_a.discard(slot)
        # Seat mode: the configured pad, always. Player mode: release when the holder left or changed, then claim.
        for name in links:
            s = by_name.get(name)
            if not s:
                continue
            if s["mode"] == "seat":
                bound[name] = s["pad"] - 1
                continue
            r = remote.get(name) or {}
            if name in bound and (r.get("state") == "off" or r.get("holder") != claimed_for.get(name)):
                bound.pop(name)
                claimed_for.pop(name, None)
        taken = set(bound.values())
        for name in links:
            s, r = by_name.get(name), remote.get(name) or {}
            if not s or s["mode"] != "player" or name in bound or r.get("state") != "waiting" or not r.get("holder"):
                continue
            for slot, pad in enumerate(pads):
                if pad is None or slot in taken:
                    continue
                pressed = pad["b"][0] > 0.5
                if pressed and not prev_a[slot] and held(pad, s["hint"]):
                    bound[name], claimed_for[name] = slot, r["holder"]
                    taken.add(slot)
                    mask_a.add(slot)
                    say(f"{name}: controller {slot + 1} is player 1.")
                    break
        prev_a = [bool(p and p["b"][0] > 0.5) for p in pads]
        # Send each station its frame: on change (at most every 8 ms) and every 250 ms so it keeps telling us its state.
        for name, link in links.items():
            s = by_name.get(name)
            if not s:
                continue
            slot = bound.get(name)
            pad = pads[slot] if slot is not None else None
            if pad is not None and slot in mask_a:
                pad = {"b": [0.0] + pad["b"][1:], "a": pad["a"]}
            body = {"slot": slot, "pad": pad, "hint": s.get("hint", "a"), "for": claimed_for.get(name)}
            key = json.dumps(body, separators=(",", ":"))
            old = last_sent.get(name)
            if old and ((old[0] == key and now - old[1] < 0.25) or now - old[1] < 0.008):
                continue
            last_sent[name] = (key, now)
            ans = link.post(body)
            remote[name] = ans if isinstance(ans, dict) else {"state": "off"}
        time.sleep(0.004)


# ------------------------------------------------------------------ commands
def cmd_plan(args) -> int:
    cfg = load_config()
    mons, exe = monitors(), find_browser(cfg)
    say(f"Browser: {exe or 'NOT FOUND (install Chrome or Edge, or set \"browser\" in stations.json)'}")
    say(f"Main hub port {main_port()} is left alone.")
    for s in cfg["stations"]:
        rect = window_rect(s, mons)
        where = (f"monitor {s.get('monitor')}" if not s.get("position") else f"position {s['position']}")
        print(f"  {s['name']:12} port {s['port']}  {where:12} window "
              + (f"{rect[2]}x{rect[3]} at {rect[0]},{rect[1]}" if rect else "where the browser puts it (monitor not found)")
              + f"  page /{s['page']}")
        ctl = (f"seat mode: controller {s['pad']} is player 1" if s["mode"] == "seat"
               else f"player mode: sign in, then {'press A' if s['hint'] == 'a' else 'hold ' + ARROW[s['hint']] + ' and press A'}")
        # The "audio" field is saved but not used yet: say so plainly instead of showing a speaker that isn't applied.
        aud = "default speakers" if not s.get("audio") else f"default speakers (\"{s['audio']}\" is saved; per-station speakers aren't built yet)"
        print(f"  {'':12} {ctl}; sound: {aud}")
    if not WIN:
        say("Controllers per station need Windows (XInput); on this system the windows open without them.")
    return 0


def cmd_start(args) -> int:
    cfg = load_config()
    todo = pick(cfg, args.names)
    exe = find_browser(cfg)
    if not exe:
        fail("No Chrome or Edge found. Install one, or set \"browser\" in stations.json to its full path.")
    mons, st, bad = monitors(), read_state(), 0
    for s in todo:
        info = st.get(s["name"]) if isinstance(st.get(s["name"]), dict) else {}
        restarted_from, old = info.get("seat"), info.get("browser")
        if not start_duckling(s, info):
            bad += 1
            continue
        st[s["name"]] = info
        write_state(st)
        if old and info.get("seat") == restarted_from and is_browser(old):
            info["browser"] = old
            say(f"{s['name']}: its window is already open.")
            continue
        if old and is_browser(old):                    # the duckling restarted: the old window has an old seat token
            close_browser(old)
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if WIN else 0
        b = subprocess.Popen(browser_args(exe, s, window_rect(s, mons), args.windowed, info["seat"]), cwd=ROOT,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             creationflags=flags, start_new_session=not WIN)
        info.update(browser=b.pid, started=int(time.time()))
        write_state(st)
        say(f"{s['name']}: window opened" + (" (windowed)." if args.windowed else " (kiosk; Alt+F4 closes it)."))
    if any(isinstance(v, dict) and v.get("secret") for k, v in st.items() if k != ROUTER):
        ensure_router(st)
    return 1 if bad else 0


def is_browser(pid) -> bool:
    return proc_name(pid) in BROWSER_NAMES | {"chrome", "chromium", "msedge", "brave"}


def is_python(pid) -> bool:
    return bool(re.fullmatch(r"pythonw?[0-9.]*(\.exe)?", proc_name(pid) or ""))


def ensure_router(st: dict) -> None:
    """Start the pad router once (it serves every station in the state file)."""
    r = st.get(ROUTER) if isinstance(st.get(ROUTER), dict) else {}
    if r.get("pid") and is_python(r["pid"]):
        return
    if not WIN:
        say("Controllers per station need Windows (XInput). The station windows run without them.")
        return
    if XInput.load() is None:
        say("No XInput on this computer (xinput1_4.dll): the station windows run without their own controllers.")
        return
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    log = open(LOG_DIR / "pads.log", "w", encoding="utf-8")
    p = subprocess.Popen([sys.executable, str(ROOT / "stations.py"), "--config", str(CONFIG), "pads"], cwd=ROOT,
                         stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                         creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW)
    log.close()
    st[ROUTER] = {"pid": p.pid}
    write_state(st)
    say("Pad router running: each station gets its own controller as player 1.")


def stop_router(st: dict) -> None:
    r = st.pop(ROUTER, None)
    if isinstance(r, dict) and r.get("pid") and is_python(r["pid"]):
        subprocess.run(["taskkill", "/PID", str(r["pid"]), "/F"], capture_output=True, timeout=15)
        say("Pad router stopped.")


def cmd_stop(args) -> int:
    cfg = load_config()
    todo = pick(cfg, args.names)
    sys.path.insert(0, str(ROOT))
    import stop as stopper  # stop.py: asks the duckling to shut down with its own token
    st, code = read_state(), 0
    for s in todo:
        info = st.pop(s["name"], None)
        write_state(st)                                 # the router drops this station right away
        if isinstance(info, dict) and close_browser(info.get("browser")):
            say(f"{s['name']}: window closed.")
        code = max(code, stopper.stop_one(stopper.run_file(s["name"])))
    if not any(k != ROUTER for k in st):
        stop_router(st)
    write_state(st)
    return code


def cmd_status(_args) -> int:
    cfg, st = load_config(), read_state()
    for s in cfg["stations"]:
        port = duckling_port(s["name"])
        info = st.get(s["name"]) if isinstance(st.get(s["name"]), dict) else {}
        win = bool(info.get("browser")) and is_browser(info["browser"])
        print(f"  {s['name']:12} duckling {'running on ' + str(port) if port else 'stopped':16} "
              f"window {'open' if win else 'closed':7} {info.get('mode', s['mode'])} mode")
    r = st.get(ROUTER) if isinstance(st.get(ROUTER), dict) else {}
    print(f"  pad router   {'running' if r.get('pid') and is_python(r['pid']) else 'stopped'}")
    return 0


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description="Several RetroDuck play stations on one computer.")
    ap.add_argument("--config", metavar="FILE", help="use this stations file instead of stations.json")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("monitors", help="list this computer's monitors").set_defaults(fn=cmd_monitors)
    p = sub.add_parser("init", help="write stations.json")
    p.add_argument("--count", type=int, default=2)
    p.add_argument("--first-port", type=int, default=8081)
    p.add_argument("--force", action="store_true", help="replace an existing stations.json")
    p.set_defaults(fn=cmd_init)
    sub.add_parser("plan", help="show what start would do").set_defaults(fn=cmd_plan)
    p = sub.add_parser("start", help="start stations")
    p.add_argument("names", nargs="*")
    p.add_argument("--windowed", action="store_true", help="normal windows instead of kiosk")
    p.set_defaults(fn=cmd_start)
    p = sub.add_parser("stop", help="close station windows and stop their ducklings")
    p.add_argument("names", nargs="*")
    p.set_defaults(fn=cmd_stop)
    sub.add_parser("status", help="what is running").set_defaults(fn=cmd_status)
    p = sub.add_parser("pads", help="run the pad router (start does this for you)")
    p.add_argument("--stdin", action="store_true", help="test feed: read controller states as JSON lines from stdin")
    p.set_defaults(fn=cmd_pads)
    args = ap.parse_args()
    if args.config:
        global CONFIG
        CONFIG = Path(args.config).expanduser().resolve()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
