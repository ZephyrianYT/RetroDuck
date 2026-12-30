"""Builds the RetroDuck install zips from this folder: the all-systems zip, or with a 4th argument (windows | linux | mac | docker) a per-system package with START-HERE.txt (+ docs/INSTALL.txt). Program files only, never anyone's data.

    python scripts/build_packages.py <folder> <out.zip> <top folder name> [windows|linux|mac|docker]
"""
import hashlib, json, os, sys, zipfile
from pathlib import Path

src, out, top = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
# Optional 4th argument (2026-12-01): windows | linux | mac builds a per-system package with only that system's
# launchers (the code is the same for all three). Without it: the all-systems zip, as before.
OS = (sys.argv[4] if len(sys.argv) > 4 else "all").lower()
assert OS in ("all", "windows", "linux", "mac", "docker"), f"unknown system {OS}"
# Docker: only what the image and its compose file use (server, core, public) + docs; no desktop launchers or emulators.
DOCKER_KEEP_TOP = {"docker-start.sh", "Dockerfile", "docker-compose.yml", ".dockerignore", ".env.example", ".gitignore", "package.json", "package-lock.json",
                   "server.mjs", "CHANGELOG.md", "README.md", "README-ADVANCED.md", "NEWBIE.md", "FIXLOG.md", "LICENSE", "ART-LICENSES.md",
                   "emulators/README.md", "emulators/KEYBOARD.md", "emulators/INSTRUMENTS.md", "emulators/ONLINE.md"}   # docs the guides link to
DOCKER_KEEP_TREES = ("core/", "public/", "docs/", "assets/", "seaduck/", "roms/.gitkeep")
INSTALL = {
    "windows": """RetroDuck for Windows
=====================
1. Install Python 3 (python.org, tick "Add python.exe to PATH") and Node.js 18 or newer (nodejs.org, LTS).
2. Double-click Start RetroDuck.bat (the very first time: Install RetroDuck.bat). The RetroDuck window
   opens; press Start.
   First run: it installs its one server dependency by itself (needs internet once).
3. Your browser opens the hub. Emulators: put them in the emulators folder, or press
   "Check for Emus" (Play tab) to find ones you already installed (Deep scan / Add manually if needed).
Guests on native emulators (Dolphin, PCSX2...) need virtual gamepads: the RetroDuck window offers to install
ViGEmBus + vgamepad. More: README.md and NEWBIE.md.
""",
    "linux": """RetroDuck for Linux (Bazzite, SteamOS, Fedora, Ubuntu, Arch...)
================================================================
1. Open a terminal in this folder and run:   ./start.sh      (or: sh start.sh)
   That's it. The first time it:
     - downloads Node.js from nodejs.org into this folder if your system doesn't have it (checked against
       nodejs.org's SHA-256 list; no admin password, works on Bazzite's read-only system),
     - installs RetroDuck's server piece, asks to add a RetroDuck icon to your desktop and app menu,
     - opens the hub in your browser.
   After that, start it from the RetroDuck icon.
2. Optional: the RetroDuck window (start/stop, settings) needs tkinter:
     Ubuntu / Debian: sudo apt install python3-tk   Fedora: sudo dnf install python3-tkinter   Arch: sudo pacman -S tk
   Without it the hub runs in a terminal window instead; everything else is the same.
3. Emulators: easiest is EmuDeck (Bazzite: in the Bazzite Portal / store) + RetroArch. "Check for Emus"
   (Play tab) finds EmuDeck and offers "Use EmuDeck": its emulators and its ROM folders in one press.
   It also finds Flatpaks, AppImages and installed programs; Deep scan looks on SD cards and second drives.
4. Something missing?  python3 app/setup/system-check.py  shows what RetroDuck finds (changes nothing).
Guests on native emulators need virtual gamepads: pip install --user evdev, and write access to /dev/uinput.
Stop: ./stop.sh   Share over the internet: ./app/launch-tunnel.sh (offers to install cloudflared with Homebrew).
More: README.md.
""",
    "mac": """RetroDuck for macOS
===================
1. Double-click Start RetroDuck.command. The first time macOS blocks it: right-click it > Open > Open.
   If macOS offers to install the "command line developer tools", press Install (that gives it Python 3),
   then open Start RetroDuck.command again. Node.js is downloaded from nodejs.org into this folder by itself
   (checked against nodejs.org's SHA-256 list). It then asks to add a RetroDuck app icon.
2. Optional, for the RetroDuck window (start/stop, settings): Homebrew (brew.sh), then  brew install python-tk
   Still blocked ("damaged" / "can't be opened")? In Terminal, in this folder:  xattr -dr com.apple.quarantine .
3. Emulators: "Check for Emus" (Play tab) finds apps in /Applications and Homebrew; Deep scan / Add manually
   for anything else. Something missing?  python3 app/setup/system-check.py  shows what RetroDuck finds.
   Internet tunnel: sh app/launch-tunnel.sh (offers to install cloudflared with Homebrew).
Note: macOS has no virtual gamepad driver, so guests can play browser-core games but not games hosted in
native emulators (Dolphin, PCSX2...) on a Mac. Stop: sh stop.sh. More: README.md.
""",
    "docker": """RetroDuck for Docker (NAS, Unraid, VPS, Linux server)
=====================================================
Browser-core games only (no desktop emulators inside a container).
1. sh docker-start.sh        (the first time it makes .env and shows your owner password)
2. Put your games in ./roms, or set ROMS_PATH in .env and run it again.
3. Open http://<this machine>:8080
All settings are in .env. More: README-Docker.md.
""",
}
# 2026-12-13 simple pass (community: "overcomplicated"): a per-system package opens with START-HERE.txt (what to
# double-click, how much space it needs, the setup wizard) and keeps only the system's guide, LICENSE and CHANGELOG at
# the top. The long docs move into docs/ with their links fixed. The all-systems zip (= the repo) is unchanged.
START = {
    "windows": "Double-click  Install RetroDuck.bat   (only the first time; later Start RetroDuck.bat or the RetroDuck shortcut)",
    "linux": "In a terminal in this folder:  ./install.sh   (only the first time; later ./start.sh or the desktop icon)",
    "mac": "Double-click  Install RetroDuck.command   (first time: right-click it > Open > Open; later Start RetroDuck.command)",
    "docker": "In a terminal in this folder:  sh docker-start.sh   (it shows your owner password the first time)",
}
START_TXT = """RetroDuck: START HERE
=====================
1. {start}
2. Your browser opens RetroDuck and a short setup wizard walks you through it:
   what it needs, where your games are, which emulators you have, how friends join.
3. In the wizard, pick emulators, free games and free BIOS files to download. They come only from each
   project's own official site and are checked first (publisher's checksum, virus scan). No console BIOS or
   commercial games: those you dump from your own consoles and games.
   (Skipped it? Menu > Setup wizard, or Menu > Get emulators & free games.)

Space it needs
  RetroDuck itself ............ about 50 MB
  Browser consoles ............ almost nothing extra (NES to PS1, GBA, N64...)
  PC emulators ................ 0.1 to 0.4 GB each, plus what they install
                                (PS3 and Xbox 360 can grow to 5 to 15 GB each)
  Your games .................. 1 MB (NES) up to 50 GB+ (PS3, Switch) per game
Only the PC that runs the games needs this. Friends who join need nothing.

Step by step: {guide}
Your games go in {roms}, emulators in {emus}. The program itself is in {app} (no need to open it).
"""
MOVE_TO_DOCS = ("README.md", "README-ADVANCED.md", "NEWBIE.md", "FIXLOG.md", "ART-LICENSES.md")
import re
_LINK = re.compile(rb"(\]\()([^)\s#]+)")
def relink(data, moved):
    """Fix markdown link targets after a move: moved=True for a file now in docs/, False for one left at the top."""
    def fix(m):
        t = m.group(2).decode("utf-8", "replace")
        if re.match(r"^[a-z][a-z0-9+.-]*:", t, re.I) or t.startswith("/"):
            return m.group(0)                                   # http:, mailto:, absolute
        if moved == "docs":                                     # a doc that was already in docs/
            if t.startswith("../") and t[3:] in MOVE_TO_DOCS: t = t[3:]
        elif moved:
            if t.startswith("docs/"): t = t[5:]
            elif t not in MOVE_TO_DOCS: t = "../" + t
        elif t in MOVE_TO_DOCS:
            t = "docs/" + t
        return m.group(1) + t.encode()
    return _LINK.sub(fix, data)

WIN_ONLY = {"launch.bat", "setup/deps.ps1", "Install RetroDuck.bat"}   # RetroHub.pyw (the window) ships everywhere: the Linux/Mac icon starts it when tkinter is there
UNIX_ONLY = {"launch.sh", "stop.sh", "launch-tunnel.sh", "install.sh"}
DOCKER = {"docker-start.sh", "Dockerfile", "docker-compose.yml", ".dockerignore"}   # NAS / Linux server installs
DROP = {"all": set(),
        "windows": UNIX_ONLY | {"RetroDuck.command", "Install RetroDuck.command"} | DOCKER,
        "linux": WIN_ONLY | {"RetroDuck.command", "Install RetroDuck.command"},
        "mac": WIN_ONLY | DOCKER | {"install.sh"}, "docker": set()}[OS]      # docker uses its own keep-list below

TOP_FILES = [".dockerignore", ".env.example", ".gitignore", "ART-LICENSES.md", "CHANGELOG.md", "Dockerfile", "FIXLOG.md", "LICENSE",
             "NEWBIE.md", "README.md", "README-ADVANCED.md", "RetroDuck.command", "Install RetroDuck.bat", "Install RetroDuck.command", "install.sh", "RetroHub.pyw", "apps.py", "docker-compose.yml", "docker-start.sh", "launch-tunnel.sh",
             "launch.bat", "launch.py", "launch.sh", "package-lock.json", "package.json", "requirements-native.txt",
             "server.mjs", "stations.py", "stop.py", "stop.sh"]
TREES = [".github", "core", "public", "setup", "assets", "docs", "scripts", "seaduck"]   # MommaDock is its own project (its own folder and download), not in the hub zip
SKIP_DIRS = {"__pycache__", "node_modules", ".git"}
SKIP_EXT = {".pyc", ".tmp", ".log", ".rh-new"}

files = []   # (path in zip, source path or None for an empty file)
for f in TOP_FILES:
    assert (src / f).is_file(), f"missing {f}"
    files.append((f, src / f))
for t in TREES:
    for dp, dns, fns in os.walk(src / t):
        dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
        if Path(dp) == src / "mommadock":
            dns[:] = [d for d in dns if d != "data"]      # a Pond's own key, claim code and pond.json: never shipped
        for fn in sorted(fns):
            p = Path(dp) / fn
            if p.suffix.lower() in SKIP_EXT:
                continue
            files.append((p.relative_to(src).as_posix(), p))
# emulators/: the docs and one empty placeholder folder per built-in emulator (never anyone's builds or apps.json)
cat = json.loads((src / "core" / "runner" / "catalog.json").read_text(encoding="utf-8"))
for doc in ("README.md", "KEYBOARD.md", "INSTRUMENTS.md", "ONLINE.md"):
    doc_path = src / "emulators" / doc
    if doc == "README.md" and not doc_path.is_file():
        doc_path = src / "emulators" / "EmulatorControllersREADME.md"
    files.append((f"emulators/{doc}", doc_path))
for eid, e in sorted(cat["emulators"].items()):
    files.append((f"emulators/{(e.get('folders') or [eid])[0]}/.gitkeep", None))
files.append(("roms/.gitkeep", None))
files.append(("roms/swf/.gitkeep", None))     # Flash page: one folder per game, roms/swf/<Game name>/<game>.swf
files.append(("roms/j2me/.gitkeep", None))    # J2ME page: roms/j2me/<Game name>/<game>.jar
files.append(("roms/scummvm/.gitkeep", None)) # ScummVM page: roms/scummvm/<Game name>/<its data files>
files.append(("roms/x86/.gitkeep", None))     # PC page (v86): roms/x86/<Machine or game>/<disk images>.img/.iso/.v86state
files.append(("roms/applets/.gitkeep", None)) # Java applets page: roms/applets/<Game>/<game>.jar + its .html or applet.json
# 0.4.4: the empty BIOS folder tree (one folder per console), so first-time owners see where each file goes.
for d in ("all_mame_bios", "ps2", "triforce", "dolphin", "switch", "wiiu", "ps3", "psv", "xemu", "retroarch"):
    files.append((f"roms/bios/{d}/.gitkeep", None))
files.append(("bios/README.txt", src / "bios" / "README.txt"))
files.append(("roms/bios/README.txt", src / "roms" / "bios" / "README.txt"))  # default BIOS place; never anyone's BIOS files  # your own BIOS files (GBA BIOS for Dolphin GBA mode); never shipped

# One entry per name (several emulators share a folder, e.g. every RetroArch console -> emulators/retroarch/).
_seen = set()
files = [f for f in files if not (f[0] in _seen or _seen.add(f[0]))]
# Per-system package: drop the other systems' launchers and the GitHub CI files (only the repo needs those).
if OS == "docker":
    files = [f for f in files if f[0] in DOCKER_KEEP_TOP or f[0].startswith(DOCKER_KEEP_TREES)]
elif OS != "all":
    files = [f for f in files if f[0] not in DROP and not f[0].startswith(".github/")]
INSTALL_TXT = INSTALL.get(OS)       # written as INSTALL.txt at the top of a per-system package
if OS != "all":
    files = [(f"docs/{n}" if n in MOVE_TO_DOCS else n, p) for n, p in files]

# 0.6.2 tidy layout (community: "organized and easier"): a Windows / Linux / Mac package opens with only what people
# use: Install / Start / Stop, START-HERE.txt, README.md (this system's guide), roms/ (games + BIOS) and emulators/.
# Every program file goes into app/. The code finds roms/ and emulators/ beside app/ by itself (LAYOUT_HOME in
# server.mjs, apps.py, launch.py, ...); the updater installs into app/. Docker and the all-systems zip stay flat.
import posixpath
APP_LAYOUT = OS in ("windows", "linux", "mac")
GUIDE_NAME = "README.md" if APP_LAYOUT else f"README-{ {'windows': 'Windows', 'linux': 'Linux', 'mac': 'Mac', 'docker': 'Docker'}.get(OS, '') }.md"
def place(n):
    if not APP_LAYOUT or n.startswith(("roms/", "emulators/")):
        return n
    return "app/" + n
def applink(data, old_name, new_name):
    """Recompute relative markdown links for a file that moved from old_name to new_name (targets move by place())."""
    def fix(m):
        t = m.group(2).decode("utf-8", "replace")
        if re.match(r"^[a-z][a-z0-9+.-]*:", t, re.I) or t.startswith("/"):
            return m.group(0)
        target = posixpath.normpath(posixpath.join(posixpath.dirname(old_name), t))
        if target.startswith(".."):
            return m.group(0)
        new_t = posixpath.relpath(place(target), posixpath.dirname(new_name) or ".")
        return m.group(1) + new_t.encode()
    return _LINK.sub(fix, data)
WRAPPERS = {
    "windows": {
        "Install RetroDuck.bat": '@echo off\nrem RetroDuck one-click setup (the first time). The program files are in the app folder.\ncall "%~dp0app\\Install RetroDuck.bat" %*\n',
        "Start RetroDuck.bat": '@echo off\nrem Starts RetroDuck (the RetroDuck window). The program files are in the app folder.\ncall "%~dp0app\\launch.bat" %*\n',
        "Stop RetroDuck.bat": ('@echo off\nsetlocal\nrem Stops RetroDuck on this PC (the same as Stop in the RetroDuck window).\ncd /d "%~dp0app"\nset "PY="\n'
                               'py -3 -c "import sys" >nul 2>nul && set "PY=py -3"\n'
                               'if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"\n'
                               'if not defined PY python3 -c "import sys" >nul 2>nul && set "PY=python3"\n'
                               'if not defined PY (\n  echo Python was not found. Close the RetroDuck window to stop RetroDuck instead.\n  pause\n  exit /b 1\n)\n'
                               '%PY% stop.py %*\npause\n'),
    },
    "linux": {
        "install.sh": '#!/bin/sh\n# RetroDuck one-click setup (the first time). The program files are in app/.\nexec sh "$(dirname "$0")/app/install.sh" "$@"\n',
        "start.sh": '#!/bin/sh\n# Start RetroDuck. The program files are in app/.\nexec sh "$(dirname "$0")/app/launch.sh" "$@"\n',
        "stop.sh": '#!/bin/sh\n# Stop RetroDuck on this computer. The program files are in app/.\nexec sh "$(dirname "$0")/app/stop.sh" "$@"\n',
    },
    "mac": {
        "Install RetroDuck.command": '#!/bin/sh\n# RetroDuck one-click setup (the first time: right-click > Open > Open). The program files are in app/.\nexec sh "$(dirname "$0")/app/Install RetroDuck.command" "$@"\n',
        "Start RetroDuck.command": '#!/bin/sh\n# Start RetroDuck. The program files are in app/.\nexec sh "$(dirname "$0")/app/RetroDuck.command" "$@"\n',
        "Stop RetroDuck.command": '#!/bin/sh\n# Stop RetroDuck on this Mac. The program files are in app/.\nexec sh "$(dirname "$0")/app/stop.sh" "$@"\n',
    },
}
_wr = set(WRAPPERS.get(OS, {})) | {GUIDE_NAME, "START-HERE.txt"}
assert not any(place(n) in _wr for n, _ in files), "a program file would land on a launcher's name"

# Nothing personal may be in it.
BAD = (".env", "library-folders.json", "library-hidden.json", "pond.json", ".retrohub-config.json", "emulators/apps.json", "offsite-games.json", "stations.json")
for name, _ in files:
    assert name not in BAD and not name.startswith(("cache/", "run/", "backup/", "node_modules/", "runtime/", "bezels/")), name
    assert not name.startswith(("mommadock/data/", "mommadock/node_modules/")) and not name.endswith(("pond-key.json", "claim-code.txt", "/pond.json")), name
    assert not (name.startswith("bios/") and name != "bios/README.txt"), name
    # roms/ only ever ships empty placeholders and the BIOS README: never a game, BIOS, key or firmware file.
    assert not name.startswith("roms/") or name.endswith("/.gitkeep") or name == "roms/bios/README.txt", name

out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name, p in files:
        arc = f"{top}/{place(name)}"
        if p is None:
            z.writestr(arc, b"")
        else:
            info = zipfile.ZipInfo.from_file(p, arc)
            info.compress_type = zipfile.ZIP_DEFLATED
            if name.endswith((".sh", ".command", ".py", ".pyw")):
                info.external_attr = (0o100755 << 16)       # executable on macOS / Linux
            data = p.read_bytes()
            if OS != "all" and name.endswith(".md") and "/" not in name.removeprefix("docs/"):
                data = relink(data, (name[5:] in MOVE_TO_DOCS) or "docs" if name.startswith("docs/") else False)
            if APP_LAYOUT and name.endswith(".md"):
                data = applink(data, name, place(name))
            if name.endswith((".sh", ".command")):
                data = data.replace(b"\r\n", b"\n")   # CRLF breaks /bin/sh on macOS / Linux
            z.writestr(info, data)
    if INSTALL_TXT:
        nl = "\r\n" if OS == "windows" else "\n"
        tut = {"windows": "Windows", "linux": "Linux", "mac": "Mac", "docker": "Docker"}[OS]
        guide = src / "docs" / "systems" / f"{tut}.md"     # this system's own step-by-step guide (0.5.2)
        if guide.is_file():
            INSTALL_TXT += f"\nStep by step (install, games, emulators, friends, OBS, updating, trouble): {GUIDE_NAME}\n"
            g = relink(guide.read_bytes(), False)
            if APP_LAYOUT:
                g = applink(g, f"README-{tut}.md", GUIDE_NAME)
            z.writestr(f"{top}/{GUIDE_NAME}", g.replace(b"\r\n", b"\n").replace(b"\n", nl.encode()))
        sl = "\\" if OS == "windows" else "/"
        start = START_TXT.format(start=START[OS], guide=GUIDE_NAME if guide.is_file() else "app/docs/README.md",
                                 roms=f"roms{sl}", emus=f"emulators{sl}", app=f"app{sl}")
        z.writestr(f"{top}/START-HERE.txt", start.replace("\n", nl).encode("utf-8"))
        z.writestr(f"{top}/{place('docs/INSTALL.txt')}", INSTALL_TXT.replace("\n", nl).encode("utf-8"))
        for wname, wtext in (WRAPPERS.get(OS) or {}).items():      # 0.6.2: the launchers people double-click
            wi = zipfile.ZipInfo(f"{top}/{wname}", date_time=(2026, 12, 26, 0, 0, 0))
            wi.compress_type = zipfile.ZIP_DEFLATED
            wi.external_attr = (0o100755 << 16)
            z.writestr(wi, wtext.replace("\n", nl).encode("utf-8"))
h = hashlib.sha256(out.read_bytes()).hexdigest()
print(f"{out}  {out.stat().st_size:,} bytes  {len(files)} files\nSHA-256 {h}")
