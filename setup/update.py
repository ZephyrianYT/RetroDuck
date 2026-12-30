#!/usr/bin/env python3
"""RetroDuck updater: installs the newest GitHub release into this folder, keeping everything that is yours.

  python setup/update.py check     JSON: this install, the newest release, and whether it is newer
  python setup/update.py apply     download, safety-check and install the newest release (stop the hub first)
  python setup/update.py apply --force    the same, even when that release is an older version than this one
  python setup/update.py recover   an install that stopped half-way (power cut, crash): put every file back
  python setup/update.py rollback  undo the last install (also when it finished): the hub didn't start with it

The RetroDuck window runs this (Server tab: "Check for updates"). Standard library only.

Where updates come from: the GitHub releases of UPDATE_REPO (.env), by default ZephyrianYT/Universal-Multiplayer-JS-Emu.
The newest release's .zip is used.

Safety (every download, nothing is skipped):
  1. only from github.com / GitHub's download servers, over HTTPS
  2. SHA-256 must match the checksum GitHub publishes for the file (a release file without one is refused)
  3. Windows: a Microsoft Defender scan must come back clean
  4. the zip is checked before anything is copied: no paths outside its folder, and it must be a RetroDuck
     (server.mjs, package.json, apps.py)
A failed check deletes the download and changes nothing.

Kept as they are (never overwritten): .env, library-folders.json, library-hidden.json, pond.json, offsite-games.json, stations.json, emulators/ (your emulator
builds and apps.json; only its README / KEYBOARD / INSTRUMENTS docs are updated), roms/, cache/, run/, node_modules/, backup/.
Every file the update replaces is copied to backup/<date-time>/ first.

Journal + rollback: before the first file changes, cache/update/journal.json lists every file the install will
replace ("changed", copies in "backup") and add ("added"), with state "applying". A failure while installing puts
every file back at once (state "rolled-back"); an install cut off half-way (power, crash) is put back by
`recover`, which launch.py runs before it starts the hub. A finished install is "done"; `rollback` still undoes it
(launch.py does that when the new version doesn't start).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import socket
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
# 0.6.2 tidy layout (code in app\, roms\ and emulators\ beside it): app\ has no emulators\ of its own, so an
# update leaves the emulator folder (and its docs) alone instead of making an empty app\emulators.
APP_LAYOUT = ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir()
MARKER = ROOT / "cache" / "installed-release.json"     # which release this folder was last updated to
WORK = ROOT / "cache" / "update"
BACKUP = ROOT / "backup"
DEFAULT_REPO = "ZephyrianYT/Universal-Multiplayer-JS-Emu"
UA = "RetroHub-updater"
ALLOWED_HOSTS = ("github.com", "api.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")
# Top-level names an update never touches (your settings, games, emulators, caches).
KEEP = {".env", "bios", "library-folders.json", "library-hidden.json", "pond.json", "offsite-games.json", ".retrohub-config.json", "stations.json", "roms", "cache", "patches",
        "run", "node_modules", "backup", ".git", "__pycache__", "bezels"}
EMU_DOCS = {"readme.md", "keyboard.md", "instruments.md", "online.md"}              # the only files updated inside emulators/
MAX_ZIP = 200 * 1024 * 1024
JOURNAL = WORK / "journal.json"
# Tests only (a scratch copy): install this local zip instead of downloading. Same zip, size and Defender checks.
TEST_ZIP = os.environ.get("RH_UPDATE_TEST_ZIP", "")


def env_value(key: str) -> str:
    """A value from .env (same rules as the window's read_env, simplified), else the environment."""
    try:
        for raw in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$", raw)
            if m and m.group(1) == key:
                v = m.group(2).strip()
                return "" if v.startswith("#") else v.strip("\"'")
    except OSError:
        pass
    return os.environ.get(key, "")


def repo() -> str:
    r = env_value("UPDATE_REPO").strip() or DEFAULT_REPO
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", r):
        raise SystemExit(f"UPDATE_REPO {r!r} isn't owner/name.")
    return r


def check_host(url: str) -> None:
    host = urllib.parse.urlparse(url).hostname or ""
    if not url.startswith("https://") or host not in ALLOWED_HOSTS:
        raise SystemExit(f"Refusing to download from {host or url}: updates only come from GitHub.")


class GitHubOnlyRedirects(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only when it stays on GitHub over HTTPS (checked before connecting, not after)."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_host(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _https_handler():
    """macOS: python.org's Python ships without certificates (until its "Install Certificates" step), so use the
    system's own list (/etc/ssl/cert.pem) there. Everywhere else: Python's normal certificate checks."""
    import ssl
    if sys.platform == "darwin" and Path("/etc/ssl/cert.pem").is_file():
        return urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile="/etc/ssl/cert.pem"))
    return urllib.request.HTTPSHandler(context=ssl.create_default_context())


OPENER = urllib.request.build_opener(GitHubOnlyRedirects, _https_handler())
# Per-system release zips (RetroDuck<release>_Windows.zip, _Linux, _Mac): this computer's one wins, then the
# all-systems zip. _Docker is for servers and never installed by the updater.
SYSTEM_ZIP = "windows" if sys.platform == "win32" else "mac" if sys.platform == "darwin" else "linux"


def get(url: str, timeout: int = 20, accept: str = "application/vnd.github+json"):
    check_host(url)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    return OPENER.open(req, timeout=timeout)


def package() -> dict:
    try:
        p = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
        return p if isinstance(p, dict) else {}
    except (OSError, ValueError):
        return {}


def local_version() -> str:
    return str(package().get("version", ""))


def release_of(text: str) -> tuple:
    """The release number in a release/tag name: 'RetroHub0.3.0' -> (0, 3, 0), 'v0.3' -> (0, 3). () when there is none."""
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?", str(text or ""))   # 0.4.3.2 has four parts
    return tuple(int(x) for x in m.groups() if x is not None) if m else ()


def installed() -> dict:
    try:
        m = json.loads(MARKER.read_text(encoding="utf-8"))
        return m if isinstance(m, dict) else {}
    except (OSError, ValueError):
        return {}


def latest() -> dict:
    with get(f"https://api.github.com/repos/{repo()}/releases/latest") as r:
        rel = json.load(r)
    zips = [a for a in rel.get("assets", []) if str(a.get("name", "")).lower().endswith(".zip")]
    if not zips:
        raise SystemExit(f"The newest release ({rel.get('name') or rel.get('tag_name')}) has no .zip to install.")
    # Several zips: the one named like RetroDuck wins; among those this computer's system zip, then the all-systems
    # zip; other systems' and Docker zips last (Docker never). Updaters before 1.41 pick by name only, and the
    # all-systems zip sorts first for them ("." before "_"), so each release keeps one.
    def rank(a):
        m = re.search(r"_(windows|linux|mac|docker)\.zip$", a["name"], re.I)
        return 0 if m and m.group(1).lower() == SYSTEM_ZIP else 2 if m else 1
    zips = [a for a in zips if not re.search(r"_docker\.zip$", a["name"], re.I)] or zips
    # A "...-ReadMe.zip" is a notice for older updaters (0.5.2: it sorts first for them and holds no RetroDuck, so their
    # Update button stops safely and the release name tells them to download by hand). Never installed.
    zips = [a for a in zips if not re.search(r"read-?me|notice", a["name"], re.I)] or zips
    zips.sort(key=lambda a: (not re.search(r"retro.?(hub|duck)", a["name"], re.I), rank(a), a["name"]))
    a = zips[0]
    digest = str(a.get("digest") or "")
    body = rel.get("body") or ""
    return {"tag": rel.get("tag_name", ""), "name": rel.get("name") or rel.get("tag_name", ""),
            # A release whose notes say "retroduck:manual-update" can't be installed over an older one: this updater
            # only points to its download page (the window shows a pop-up, ./launch.sh prints it).
            "manual": "retroduck:manual-update" in body,
            "published": rel.get("published_at", ""), "page": rel.get("html_url", ""),
            "notes": (rel.get("body") or "")[:4000], "asset": a["name"], "size": int(a.get("size") or 0),
            "url": a.get("browser_download_url", ""),
            "sha256": digest.split(":", 1)[1].lower() if digest.lower().startswith("sha256:") else ""}


def check() -> dict:
    cur = installed()
    new = latest()
    # 1. Both sides have a release number (package.json "release" since 0.3.0, or the tag the updater installed, and
    #    the newest release's tag/name like RetroHub0.3.0): compare those.
    # 2. Else by release date against the release this folder was last updated to.
    # 3. A folder that was never updated and has no release number can't tell: "unknown" (the window asks).
    mine = release_of(package().get("release", "")) or release_of(cur.get("tag", "")) or release_of(cur.get("name", ""))
    theirs = release_of(new["tag"]) or release_of(new["name"])
    if cur.get("tag") and cur.get("tag") == new["tag"] and cur.get("sha256") == new["sha256"]:
        state = "current"
    elif mine and theirs:
        state = "newer" if theirs > mine else "current"
    elif cur.get("published"):
        state = "newer" if new["published"] > cur["published"] else "current"
    else:
        state = "unknown"
    if state in ("newer", "unknown") and new.get("manual"):
        state = "manual"                      # newer, but download it by hand from new["page"]
    return {"ok": True, "repo": repo(), "version": local_version(), "installed": cur, "latest": new, "state": state}


# ------------------------------------------------------------------ safety checks
def find_mpcmdrun() -> Path | None:
    cands = [Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Windows Defender" / "MpCmdRun.exe"]
    plat = Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "Microsoft" / "Windows Defender" / "Platform"
    try:
        cands += [d / "MpCmdRun.exe" for d in sorted(plat.iterdir(), reverse=True) if d.is_dir()]
    except OSError:
        pass
    return next((p for p in cands if p.is_file()), None)


def defender_scan(f: Path) -> None:
    if sys.platform != "win32":
        return
    mp = find_mpcmdrun()
    if not mp:
        raise SystemExit("Microsoft Defender isn't available to scan the download, so it wasn't used.")
    r = subprocess.run([str(mp), "-Scan", "-ScanType", "3", "-File", str(f), "-DisableRemediation"],
                       capture_output=True, text=True, timeout=600, creationflags=0x08000000)
    if r.returncode != 0:
        raise SystemExit(f"The Defender scan didn't come back clean (code {r.returncode}). The download was deleted.")


def safe_members(z: zipfile.ZipFile) -> tuple[str, list[zipfile.ZipInfo]]:
    """The folder inside the zip that holds RetroDuck ("" = the zip's root) and the entries under it.

    Release zips have been packed as retro-hub-x/..., as RetroHub0.2.5/retro-hub-0.2.5/... (a zipped folder of the
    folder) and flat, so the RetroDuck folder is the shallowest one holding server.mjs, package.json and apps.py.
    Refuses any path that would land outside this folder."""
    infos = z.infolist()
    for i in infos:
        p = PurePosixPath(i.filename)
        if p.is_absolute() or ".." in p.parts or ":" in i.filename or "\\" in i.filename:
            raise SystemExit(f"The update zip has an unsafe path ({i.filename}); not installed.")
    names = {i.filename for i in infos}
    roots = sorted((n[: -len("server.mjs")] for n in names if n == "server.mjs" or n.endswith("/server.mjs")),
                   key=lambda r: (r.count("/"), r))
    root = next((r for r in roots if r + "package.json" in names and r + "apps.py" in names), None)
    if root is None:
        raise SystemExit("The update zip doesn't look like RetroDuck (no server.mjs, package.json and apps.py "
                         "together); not installed.")
    top = root.rstrip("/")
    return top, [i for i in infos if i.filename.startswith(root) and len(i.filename) > len(root)]


MOVED_DOCS = ("README.md", "README-ADVANCED.md", "NEWBIE.md", "FIXLOG.md", "ART-LICENSES.md", "INSTALL.txt")


def kept(rel: PurePosixPath) -> bool:
    first = rel.parts[0].lower().rstrip(". ")       # Windows ignores case and trailing dots/spaces: ".ENV." is ".env"
    if first in KEEP:
        return True
    if first == "emulators":                       # your emulators stay; only emulators/README.md etc. update
        return APP_LAYOUT or not (len(rel.parts) == 2 and rel.parts[1].lower() in EMU_DOCS)
    return False


# ------------------------------------------------------------------ install
def vtuple(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", str(v))[:4]) or (0,)


def download(new: dict, zpath: Path):
    """The release zip into zpath (GitHub only, size-capped); returns its SHA-256 hasher."""
    if TEST_ZIP:                                  # tests: a local zip, checked the same way from here on
        shutil.copyfile(TEST_ZIP, zpath)
        return hashlib.sha256(zpath.read_bytes())
    h = hashlib.sha256()
    with get(new["url"], timeout=60, accept="application/octet-stream") as r, open(zpath, "wb") as out:
        final = urllib.parse.urlparse(r.geturl()).hostname or ""
        if final not in ALLOWED_HOSTS:
            raise SystemExit(f"The download was redirected to {final}, which isn't GitHub. Not installed.")
        total = 0
        while chunk := r.read(1 << 16):
            total += len(chunk)
            if total > MAX_ZIP:
                raise SystemExit("The download is unexpectedly large. Not installed.")
            h.update(chunk)
            out.write(chunk)
    return h


# ------------------------------------------------------------------ journal + rollback
def _rel_ok(rel: str) -> PurePosixPath | None:
    """A journal path, only if it stays inside this folder (the journal is a file on disk: never trust it blindly)."""
    p = PurePosixPath(str(rel))
    if not p.parts or p.is_absolute() or ".." in p.parts or ":" in str(rel) or "\\" in str(rel) or kept(p):
        return None
    return p


def read_journal() -> dict:
    try:
        j = json.loads(JOURNAL.read_text(encoding="utf-8"))
        return j if isinstance(j, dict) else {}
    except (OSError, ValueError):
        return {}


def write_journal(j: dict) -> None:
    JOURNAL.parent.mkdir(parents=True, exist_ok=True)
    tmp = JOURNAL.with_name("journal.json.tmp")
    tmp.write_text(json.dumps(j, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, JOURNAL)                      # never a half-written journal


def rollback(reason: str = "", only_unfinished: bool = False) -> dict:
    """Put the files of the last install back: replaced ones from its backup, new ones deleted."""
    j = read_journal()
    states = ("applying",) if only_unfinished else ("applying", "done")
    if j.get("state") not in states:
        return {"ok": True, "rolledBack": False}
    backup = ROOT / str(j.get("backup") or "")
    errors, restored, removed = [], 0, 0
    for rel in j.get("changed", []):
        p = _rel_ok(rel)
        if p is None:
            continue
        src, dest = backup.joinpath(*p.parts), ROOT.joinpath(*p.parts)
        try:
            if src.is_file():
                tmp = dest.with_name(dest.name + ".rh-old")
                shutil.copy2(src, tmp)
                os.replace(tmp, dest)
                restored += 1
            else:
                errors.append(rel)
        except OSError:
            errors.append(rel)
        dest.with_name(dest.name + ".rh-new").unlink(missing_ok=True)
    for rel in j.get("added", []):
        p = _rel_ok(rel)
        if p is None:
            continue
        dest = ROOT.joinpath(*p.parts)
        try:
            dest.with_name(dest.name + ".rh-new").unlink(missing_ok=True)
            if dest.is_file():
                dest.unlink()
                removed += 1
        except OSError:
            errors.append(rel)
    before = j.get("marker_before")
    try:
        if isinstance(before, dict) and before:
            MARKER.write_text(json.dumps(before, indent=2) + "\n", encoding="utf-8")
        elif before == {}:
            MARKER.unlink(missing_ok=True)
    except OSError:
        pass
    j.update(state="rolled-back", reason=reason[:300], rolled_back_at=time.strftime("%Y-%m-%dT%H:%M:%S"), errors=errors)
    write_journal(j)
    return {"ok": not errors, "rolledBack": True, "restored": restored, "removed": removed, "errors": errors,
            "release": j.get("name", ""), **({"error": f"{len(errors)} file(s) couldn't be put back: see {j.get('backup')}"} if errors else {})}


def apply(force: bool = False) -> dict:
    recover = rollback("an earlier install stopped half-way", only_unfinished=True)
    if recover.get("rolledBack") and recover.get("errors"):
        raise SystemExit(f"An earlier install stopped half-way and couldn't be fully undone ({recover['error']}). Nothing new was installed.")
    if TEST_ZIP:
        tz = Path(TEST_ZIP)
        new = {"tag": "test-" + re.sub(r"[^A-Za-z0-9_.-]", "_", tz.stem), "name": tz.stem, "manual": False, "published": "",
               "asset": tz.name, "size": tz.stat().st_size, "url": "", "sha256": hashlib.sha256(tz.read_bytes()).hexdigest()}
    else:
        new = latest()
    if new.get("manual"):
        raise SystemExit(f"{new['name']} has to be downloaded by hand: {new['page']} (nothing was changed).")
    if not new["sha256"]:
        raise SystemExit("GitHub publishes no checksum for this release's zip, so it can't be checked. Not installed.")
    if new["size"] > MAX_ZIP:
        raise SystemExit("The release zip is unexpectedly large. Not installed.")
    dl = WORK / re.sub(r"[^A-Za-z0-9_.-]", "_", new["tag"] or "latest")
    shutil.rmtree(dl, ignore_errors=True)
    dl.mkdir(parents=True)                         # each download in its own new folder
    zpath = dl / re.sub(r"[^A-Za-z0-9_.-]", "_", new["asset"])
    try:
        h = download(new, zpath)
        if h.hexdigest() != new["sha256"]:
            raise SystemExit("The download's SHA-256 doesn't match the checksum GitHub publishes. It was deleted; nothing changed.")
        defender_scan(zpath)
        with zipfile.ZipFile(zpath) as z:
            top, infos = safe_members(z)
            # Never go backwards by accident: the zip's own package.json version against this folder's.
            try:
                zver = json.loads(z.read((top + "/" if top else "") + "package.json")).get("version", "")
            except (KeyError, ValueError):
                zver = ""
            if not force and zver and vtuple(zver) < vtuple(local_version()):
                raise SystemExit(f"OLDER:The newest release ({new['name']}) is version {zver}, older than this install "
                                 f"({local_version()}). Nothing was changed.")
            stamp = time.strftime("%Y%m%d-%H%M%S")
            backup = BACKUP / f"{stamp}-before-{re.sub(r'[^A-Za-z0-9_.-]', '_', new['tag'])}"
            # Read (and CRC-check) every file first, so a damaged zip stops before anything in this folder changes.
            todo = []
            for i in infos:
                if i.is_dir():
                    continue
                rel = PurePosixPath(i.filename[len(top) + 1:] if top else i.filename)
                if not rel.parts or kept(rel):
                    continue
                todo.append((rel, z.read(i), (i.external_attr >> 16) & 0o777))
            # Plan first: which files are new, which replace a different file (those are backed up now).
            plan, changed_l, added_l = [], [], []
            for rel, data, zmode in todo:
                dest = ROOT.joinpath(*rel.parts)
                if dest.is_file():
                    if dest.read_bytes() == data:
                        continue
                    b = backup.joinpath(*rel.parts)
                    b.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(dest, b)
                    changed_l.append(rel.as_posix())
                else:
                    added_l.append(rel.as_posix())
                plan.append((rel, data, zmode))
            # 2026-12-13: per-system packages moved their long docs into docs/. The old top-level copies are
            # backed up and listed as changed (so a rollback puts them back), then removed after the install.
            # Only these names, only when the new zip has docs/<name> and no top-level <name>.
            znames = {(i.filename[len(top) + 1:] if top else i.filename) for i in infos}
            retire = [n for n in MOVED_DOCS if f"docs/{n}" in znames and n not in znames and (ROOT / n).is_file()]
            for n in retire:
                b = backup / n
                b.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / n, b)
                changed_l.append(n)
            write_journal({"tag": new["tag"], "name": new["name"], "started": time.strftime("%Y-%m-%dT%H:%M:%S"),
                           "from_version": local_version(), "backup": backup.relative_to(ROOT).as_posix(),
                           "changed": changed_l, "added": added_l, "marker_before": installed(), "state": "applying"})
            try:
                for rel, data, zmode in plan:
                    dest = ROOT.joinpath(*rel.parts)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    old_mode = dest.stat().st_mode & 0o777 if dest.is_file() else 0
                    tmp = dest.with_name(dest.name + ".rh-new")
                    tmp.write_bytes(data)
                    if os.name != "nt":
                        # Keep launchers runnable (a new file would be 0644, and a Mac double-click on
                        # RetroDuck.command would then fail): the zip's mode, else the old file's, + x for scripts.
                        mode = zmode or old_mode or 0o644
                        if rel.suffix in (".sh", ".command", ".py", ".pyw"):
                            mode |= 0o755
                        os.chmod(tmp, mode)
                    os.replace(tmp, dest)
                    if os.environ.get("RH_UPDATE_TEST_FAIL") == rel.as_posix():     # tests: fail mid-install
                        raise OSError(f"test failure after {rel}")
                for n in retire:
                    (ROOT / n).unlink(missing_ok=True)
            except BaseException as e:
                rb = rollback(f"install failed: {e}")
                raise SystemExit(f"The install failed part-way ({e}). " + ("Every file was put back; nothing changed."
                                 if rb.get("ok") else rb.get("error", "Some files couldn't be put back.")))
            changed, added = len(changed_l), len(added_l)
    finally:
        shutil.rmtree(dl, ignore_errors=True)       # the zip isn't kept
    MARKER.parent.mkdir(parents=True, exist_ok=True)
    MARKER.write_text(json.dumps({**{k: new[k] for k in ("tag", "name", "published", "asset", "sha256")},
                                  "installed_at": time.strftime("%Y-%m-%dT%H:%M:%S")}, indent=2) + "\n", encoding="utf-8")
    j = read_journal()
    if j.get("state") == "applying" and j.get("tag") == new["tag"]:
        j.update(state="done", finished=time.strftime("%Y-%m-%dT%H:%M:%S"), to_version=local_version())
        write_journal(j)
    deps = sync_dependencies()
    return {"ok": True, "release": new["name"], "version": local_version(), "changed": changed, "added": added,
            "backup": str(backup) if changed else "", "dependencies": deps}


def sync_dependencies() -> str:
    """Re-install the server's dependency (ws) when package-lock.json says a different version than installed."""
    try:
        lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
        want = lock.get("packages", {}).get("node_modules/ws", {}).get("version", "")
        have = json.loads((ROOT / "node_modules" / "ws" / "package.json").read_text(encoding="utf-8")).get("version", "")
        if want and want == have:
            return "unchanged"
    except (OSError, ValueError):
        pass
    npm = shutil.which("npm")
    if not npm:
        return "npm not found: the launcher installs it on the next start"
    r = subprocess.run([npm, "ci", "--omit=dev", "--ignore-scripts"], cwd=ROOT, capture_output=True, text=True, timeout=300,
                       creationflags=0x08000000 if sys.platform == "win32" else 0)
    return "installed" if r.returncode == 0 else "npm ci failed: the launcher retries on the next start"


def hub_running() -> bool:
    """run/retro-hub.json exists while the hub runs; a crashed hub leaves it behind, so also check its port answers."""
    try:
        port = int(json.loads((ROOT / "run" / "retro-hub.json").read_text(encoding="utf-8")).get("port") or 0)
    except (OSError, ValueError):
        return False
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    try:
        if cmd == "check":
            out = check()
        elif cmd == "apply":
            if hub_running():
                raise SystemExit("Stop the hub first (the RetroDuck window does this for you).")
            out = apply(force="--force" in sys.argv)
        elif cmd == "recover":
            out = rollback("an install stopped half-way (found at start)", only_unfinished=True)
        elif cmd == "rollback":
            if hub_running():
                raise SystemExit("Stop the hub first.")
            out = rollback(" ".join(sys.argv[2:]) or "undone by hand")
        elif cmd == "journal":
            out = {"ok": True, "journal": {k: v for k, v in read_journal().items() if k not in ("changed", "added", "marker_before")}}
        else:
            raise SystemExit("Use: update.py check | apply | recover | rollback | journal")
    except SystemExit as e:
        out = {"ok": False, "error": str(e)}
    except Exception as e:  # noqa: BLE001 - always answer in JSON for the window
        out = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    # What the last install / undo did, for the hub's Update panel after it restarts (the hub shows no paths).
    if cmd in ("apply", "rollback") or (cmd == "recover" and out.get("rolledBack")):
        try:
            WORK.mkdir(parents=True, exist_ok=True)
            (WORK / "last-result.json").write_text(json.dumps({**out, "action": cmd, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}) + "\n", encoding="utf-8")
        except OSError:
            pass
    print(json.dumps(out))


if __name__ == "__main__":
    main()
