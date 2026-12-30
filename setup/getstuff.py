#!/usr/bin/env python3
"""📥 RetroDuck's downloader for emulators, free games and free BIOS replacements (the setup wizard's "Get" step).

  python setup/getstuff.py list                 JSON: what can be downloaded on this system and what's there already
  python setup/getstuff.py get ID [ID ...]      download, check and install; one JSON line per step, the last is {"t":"end"}

What it offers is core/runner/get-catalog.json. Standard library only.

Safety (every download, nothing is skipped):
  1. Only from the item's own official download, over HTTPS; every redirect must also stay on an allowed host
     (checked before connecting).
  2. Checked before use: the publisher's SHA-256 (GitHub shows one for each release file; games and BIOS are pinned
     in the catalog). A file without a published checksum must pass a Microsoft Defender scan instead (Windows),
     and is refused where there is no scanner. Windows also scans every download, checksum or not.
  3. Archives are checked before anything is copied: no absolute paths, no "..", no links. 7z archives are unpacked
     by Windows' own tar (libarchive) into an empty staging folder and checked the same way.
  4. Emulators go into emulators/<folder>/ only when that folder is empty (the release ships a .gitkeep), or when
     RetroDuck put them there itself (.retroduck-get.json); then the new version is unpacked over the old one and
     nothing else is deleted (portable settings and saves stay). A folder with your own files is never touched.
  5. Games go into <library>/free-games/<console>/ and never replace a different file of the same name.
Messages never contain folder paths (they can reach the hub page).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
# 0.6.2 tidy layout: the code sits in app\ and the owner's roms\ and emulators\ sit beside it.
# Older installs and the dev copy are flat (everything in one folder): then this does nothing.
LAYOUT_HOME = ROOT.parent if ROOT.name.lower() == "app" and (ROOT.parent / "roms").is_dir() else None
if LAYOUT_HOME:
    for _k, _d in (("ROMS_DIR", "roms"), ("EMULATORS_DIR", "emulators")):
        if not os.environ.get(_k, "").strip():
            os.environ[_k] = str(LAYOUT_HOME / _d)
CATALOG = ROOT / "core" / "runner" / "get-catalog.json"
RUNNER = ROOT / "core" / "runner" / "catalog.json"
EMU = Path(os.environ.get("EMULATORS_DIR") or ROOT / "emulators").resolve()
ROMS = Path(os.environ.get("RD_ROMS_DIR") or os.environ.get("ROMS_DIR") or ROOT / "roms").resolve()
CACHE = Path(os.environ.get("RD_CACHE_DIR") or ROOT / "cache").resolve()
UA = "RetroDuck-setup (+https://github.com/ZephyrianYT/Universal-Multiplayer-JS-Emu)"
WIN, MAC = sys.platform == "win32", sys.platform == "darwin"
OS = "win" if WIN else "mac" if MAC else "linux"
MARK = ".retroduck-get.json"
MAX_BYTES = 400 * 1024 * 1024
HOSTS = {"github.com", "api.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
         "dolphin-emu.org", "dl.dolphin-emu.org", "buildbot.libretro.com", "downloads.sourceforge.net"}
HOST_SUFFIXES = (".dl.sourceforge.net",)     # SourceForge's mirrors
# Tests only: serve URLs from a local folder instead of the internet (file name = last part of the URL).
TEST_DIR = os.environ.get("RD_GET_TEST_DIR") or ""


class Refused(Exception):
    pass


def say(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


def host_ok(url: str) -> bool:
    u = urllib.parse.urlparse(url)
    h = (u.hostname or "").lower()
    return u.scheme == "https" and not u.username and not u.password and (h in HOSTS or h.endswith(HOST_SUFFIXES))


class SafeRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not host_ok(newurl):
            raise Refused("The download tried to move to a site that isn't the project's own, so it was stopped.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _https():
    import ssl
    if MAC and Path("/etc/ssl/cert.pem").is_file():
        return urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile="/etc/ssl/cert.pem"))
    return urllib.request.HTTPSHandler(context=ssl.create_default_context())


OPENER = urllib.request.build_opener(SafeRedirects, _https())


def fetch(url: str, timeout: int = 30, accept: str = "*/*"):
    if not host_ok(url):
        raise Refused("That download isn't on the project's own site, so it was refused.")
    return OPENER.open(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept}), timeout=timeout)


def get_json(url: str):
    if TEST_DIR:
        p = Path(TEST_DIR) / ("api-" + re.sub(r"[^A-Za-z0-9.-]+", "_", urllib.parse.urlparse(url).path.strip("/")) + ".json")
        return json.loads(p.read_text(encoding="utf-8"))
    try:
        with fetch(url, accept="application/vnd.github+json") as r:
            return json.loads(r.read(4 << 20).decode("utf-8"))
    except Refused:
        raise
    except urllib.error.HTTPError as ex:
        if ex.code in (403, 429) and "api.github.com" in url:
            reset = ex.headers.get("X-RateLimit-Reset") if ex.headers else None
            mins = max(1, int((int(reset) - time.time()) / 60) + 1) if reset and reset.isdigit() else 60
            raise Refused(f"GitHub allows only 60 version lookups an hour from one internet connection, and they're used up. "
                          f"Try again in about {mins} minutes.")
        raise Refused(f"Couldn't read the newest version ({ex.code}).")
    except Exception as ex:
        raise Refused(f"Couldn't reach the project's site ({type(ex).__name__}).")


# ---------------------------------------------------------------- catalog + what's there
def catalog() -> dict:
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def ra_core_names() -> list[str]:
    try:
        em = json.loads(RUNNER.read_text(encoding="utf-8")).get("emulators", {})
    except (OSError, ValueError):
        return []
    return sorted({e["core"] for e in em.values() if isinstance(e, dict) and re.fullmatch(r"[a-z0-9_]{1,40}", str(e.get("core", "")))})


def folder_of(e: dict) -> Path:
    rel = PurePosixPath(e["folder"])
    if rel.is_absolute() or ".." in rel.parts:
        raise Refused("Bad folder in the catalog.")
    return EMU.joinpath(*rel.parts)


def mine(folder: Path) -> dict | None:
    try:
        return json.loads((folder / MARK).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def empty(folder: Path) -> bool:
    try:
        return all(x.name in (".gitkeep", MARK) for x in folder.iterdir())
    except FileNotFoundError:
        return True
    except OSError:
        return False


def state_of(folder: Path) -> str:
    """installed = RetroDuck put it there; yours = your own files (never touched); missing = empty."""
    if mine(folder):
        return "installed"
    return "missing" if empty(folder) else "yours"


def free_dir() -> Path:
    return ROMS / "free-games"


def listing() -> dict:
    c = catalog()
    items = []
    for e in c["emulators"]:
        src = e.get(OS)
        items.append({"id": e["id"], "kind": "emulator", "name": e["name"], "for": e["for"], "license": e["license"],
                      "home": e["home"], "mb": e.get("mb"), "needs": e.get("needs"), "notes": e.get("notes"),
                      "how": "download" if src else "page", "state": state_of(folder_of(e)),
                      "version": (mine(folder_of(e)) or {}).get("version")})
    rc = c.get("ra_cores")
    if rc and rc.get(OS):
        ra = EMU / "retroarch"
        have = [n for n in ra_core_names() if (ra / "cores" / f"{n}_libretro{'.dll' if WIN else '.so'}").is_file()]
        items.append({"id": rc["id"], "kind": "emulator", "name": rc["name"], "for": rc["for"], "license": rc["license"],
                      "home": rc["home"], "mb": rc.get("mb_each", 3) * len(ra_core_names()), "how": "download",
                      "state": "installed" if have and len(have) == len(ra_core_names()) else "missing",
                      "needs": "RetroArch from this list first."})
    for g in c["games"]:
        f = free_dir() / g["console"] / PurePosixPath(urllib.parse.urlparse(g["url"]).path).name
        items.append({"id": g["id"], "kind": "game", "name": g["name"], "console": g["console"], "by": g["by"],
                      "license": g["license"], "home": g["home"], "kb": g.get("kb"), "about": g.get("about"),
                      "how": "download", "state": "installed" if f.is_file() else "missing"})
    for b in c["bios"]:
        items.append({"id": b["id"], "kind": "bios", "name": b["name"], "by": b["by"], "license": b["license"],
                      "home": b["home"], "kb": b.get("kb"), "about": b.get("about"), "how": "download",
                      "state": "installed" if (cbios_target() / "MSX - C-BIOS" / "config.ini").is_file() else "missing"})
    return {"ok": True, "os": OS, "items": items, "builtin": c.get("builtin", []), "links": c.get("links", []),
            "not_offered": c.get("not_offered", []), "scanner": scanner_name()}


# ---------------------------------------------------------------- where each download comes from
def gh_release(repo: str) -> dict:
    """The latest release of an official GitHub repo (remembered for an hour: GitHub allows 60 lookups an hour)."""
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,60}/[A-Za-z0-9_.-]{1,80}", repo):
        raise Refused("Bad project name in the catalog.")
    memo = CACHE / "get" / "github.json"
    try:
        m = json.loads(memo.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        m = {}
    hit = m.get(repo)
    if hit and time.time() - hit.get("at", 0) < 3600:
        return hit["rel"]
    d = get_json(f"https://api.github.com/repos/{repo}/releases/latest")
    rel = {"tag": str(d.get("tag_name", ""))[:80],
           "assets": [{"name": a["name"], "url": a["browser_download_url"], "size": a.get("size", 0),
                       "digest": a.get("digest") or ""} for a in d.get("assets", [])]}
    m[repo] = {"at": time.time(), "rel": rel}
    try:
        memo.parent.mkdir(parents=True, exist_ok=True)
        memo.write_text(json.dumps(m), encoding="utf-8")
    except OSError:
        pass
    return rel


def resolve(e: dict) -> dict:
    """{url, name, sha256 ('' = none published), version, size}"""
    src = e.get(OS)
    if not src:
        raise Refused(f"There's no {e['name']} download for this system here. Get it from its own site.")
    if "github" in src:
        rel = gh_release(src["github"])
        rx = re.compile(src["asset"])
        a = next((a for a in rel["assets"] if rx.search(a["name"]) and not re.search(r"(?i)arm64|aarch64|symbols|pdb|debug|dbg", a["name"])), None)
        if not a:
            raise Refused(f"{e['name']}'s newest release has no file for this system right now.")
        sha = a["digest"][7:] if a["digest"].startswith("sha256:") else ""
        return {"url": a["url"], "name": a["name"], "sha256": sha.lower(), "version": rel["tag"], "size": a["size"]}
    if "dolphin" in src:
        d = get_json("https://dolphin-emu.org/update/latest/beta")
        art = next((x for x in d.get("artifacts", []) if x.get("system") == src["dolphin"]), None)
        if not art:
            raise Refused("Dolphin's download list has no file for this system right now.")
        return {"url": art["url"], "name": PurePosixPath(urllib.parse.urlparse(art["url"]).path).name, "sha256": "",
                "version": str(d.get("shortrev", ""))[:40], "size": 0}
    if "retroarch" in src:
        tag = gh_release("libretro/RetroArch")["tag"].lstrip("v")
        if not re.fullmatch(r"[0-9.]{3,20}", tag):
            raise Refused("Couldn't tell RetroArch's newest version.")
        return {"url": f"https://buildbot.libretro.com/stable/{tag}/{src['retroarch']}", "name": PurePosixPath(src["retroarch"]).name,
                "sha256": "", "version": tag, "size": 0}
    raise Refused("Unknown download source in the catalog.")


# ---------------------------------------------------------------- download + checks
def download(url: str, dest: Path, item: str, max_bytes: int = MAX_BYTES) -> str:
    """Saves url to dest; returns its SHA-256. Progress as {"t":"progress"} lines."""
    h = hashlib.sha256()
    got, last = 0, -1
    if TEST_DIR:
        if not host_ok(url):
            raise Refused("That download isn't on the project's own site, so it was refused.")
        src = Path(TEST_DIR) / PurePosixPath(urllib.parse.urlparse(url).path).name
        if not src.is_file():
            raise Refused("Download failed (not found).")
        data = src.read_bytes()
        if len(data) > max_bytes:
            raise Refused("The download is much bigger than expected, so it was stopped.")
        dest.write_bytes(data)
        h.update(data)
        say(t="progress", id=item, pct=100)
        return h.hexdigest()
    try:
        r = fetch(url, timeout=60)
    except Refused:
        raise
    except Exception as ex:   # HTTP errors, DNS, TLS
        raise Refused(f"Download failed ({getattr(ex, 'code', '') or type(ex).__name__}).")
    with r, open(dest, "wb") as out:
        total = int(r.headers.get("Content-Length") or 0)
        if total > max_bytes:
            raise Refused("The download is much bigger than expected, so it was stopped.")
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            got += len(chunk)
            if got > max_bytes:
                raise Refused("The download is much bigger than expected, so it was stopped.")
            h.update(chunk)
            out.write(chunk)
            pct = int(got * 100 / total) if total else -1
            if pct != last and (pct % 5 == 0 or pct < 0 and got // (4 << 20) != (got - len(chunk)) // (4 << 20)):
                last = pct
                say(t="progress", id=item, pct=pct, mb=round(got / 1e6, 1))
    return h.hexdigest()


def find_mpcmdrun() -> Path | None:
    if not WIN:
        return None
    cands = [Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Windows Defender" / "MpCmdRun.exe"]
    plat = Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "Microsoft" / "Windows Defender" / "Platform"
    try:
        cands += [d / "MpCmdRun.exe" for d in sorted(plat.iterdir(), reverse=True) if d.is_dir()]
    except OSError:
        pass
    return next((p for p in cands if p.is_file()), None)


def scanner_name() -> str:
    return "Microsoft Defender" if find_mpcmdrun() else ""


def scan(f: Path) -> bool | None:
    """True = clean, False = a threat was found, None = no scanner here."""
    if os.environ.get("RD_GET_TEST_SCAN") in ("clean", "threat", "none"):
        return {"clean": True, "threat": False, "none": None}[os.environ["RD_GET_TEST_SCAN"]]
    mp = find_mpcmdrun()
    if not mp:
        return None
    r = subprocess.run([str(mp), "-Scan", "-ScanType", "3", "-File", str(f), "-DisableRemediation"],
                       capture_output=True, text=True, timeout=900, creationflags=0x08000000)
    return r.returncode == 0


def verify(f: Path, got: str, want: str, item: str) -> str:
    """Raises Refused unless the file is good. Returns how it was checked."""
    how = []
    if want:
        if got.lower() != want.lower():
            raise Refused("The download doesn't match the checksum its publisher gave, so it was deleted.")
        how.append("publisher's SHA-256 matches")
    say(t="step", id=item, msg="Scanning with Microsoft Defender…" if find_mpcmdrun() else "Checking…")
    s = scan(f)
    if s is False:
        raise Refused("Microsoft Defender flagged the download, so it was deleted.")
    if s is True:
        how.append("Defender scan clean")
    if not want and s is not True:
        raise Refused("This project doesn't publish a checksum and there's no virus scanner here to check the file, "
                      "so it wasn't used. Get it from the project's own site instead.")
    return ", ".join(how)


# ---------------------------------------------------------------- unpacking
def _bad(rel: str) -> bool:
    p = PurePosixPath(rel.replace("\\", "/"))
    return p.is_absolute() or ".." in p.parts or ":" in rel or rel.startswith("/") or not rel.strip("/")


def unzip(f: Path, into: Path) -> None:
    with zipfile.ZipFile(f) as z:
        infos = z.infolist()
        for i in infos:
            if _bad(i.filename):
                raise Refused("The archive has an unsafe file path, so nothing was installed.")
            if stat.S_ISLNK(i.external_attr >> 16):
                raise Refused("The archive contains links, so nothing was installed.")
        if sum(i.file_size for i in infos) > 4 * MAX_BYTES:
            raise Refused("The archive unpacks to far more than expected, so nothing was installed.")
        for i in infos:
            z.extract(i, into)


def un7z(f: Path, into: Path) -> None:
    tar = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "tar.exe" if WIN else shutil.which("bsdtar")
    if tar and Path(tar).is_file():
        r = subprocess.run([str(tar), "-tf", str(f)], capture_output=True, text=True, timeout=300,
                           creationflags=0x08000000 if WIN else 0)
        if r.returncode != 0:
            raise Refused("This Windows can't unpack .7z files yet (Windows 11 can). Get it from the project's own site.")
        if any(_bad(n) for n in r.stdout.splitlines() if n.strip()):
            raise Refused("The archive has an unsafe file path, so nothing was installed.")
        r = subprocess.run([str(tar), "-xf", str(f), "-C", str(into)], capture_output=True, text=True, timeout=900,
                           creationflags=0x08000000 if WIN else 0)
        if r.returncode != 0:
            raise Refused("Unpacking the .7z failed.")
        return
    z7 = shutil.which("7z") or shutil.which("7za")
    if not z7:
        raise Refused("No .7z unpacker found (install bsdtar or 7-Zip).")
    r = subprocess.run([z7, "x", "-y", f"-o{into}", str(f)], capture_output=True, text=True, timeout=900)
    if r.returncode != 0:
        raise Refused("Unpacking the .7z failed.")


def check_tree(root: Path) -> None:
    """After unpacking: no links/junctions, nothing outside root."""
    real = root.resolve()
    for dp, dns, fns in os.walk(root):
        for n in dns + fns:
            p = Path(dp) / n
            if p.is_symlink() or (WIN and _is_junction(p)):
                raise Refused("The archive contains links, so nothing was installed.")
            if real not in p.resolve().parents:
                raise Refused("The archive has an unsafe file path, so nothing was installed.")


def _is_junction(p: Path) -> bool:
    try:
        return bool(os.lstat(p).st_file_attributes & 0x400)   # FILE_ATTRIBUTE_REPARSE_POINT
    except (OSError, AttributeError):
        return False


def single_top(stage: Path) -> Path:
    """An archive that holds one folder (melonDS-1.1/...): use what's inside it."""
    kids = [k for k in stage.iterdir()]
    return kids[0] if len(kids) == 1 and kids[0].is_dir() else stage


def merge(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for dp, dns, fns in os.walk(src):
        rel = Path(dp).relative_to(src)
        (dst / rel).mkdir(parents=True, exist_ok=True)
        for n in fns:
            shutil.copy2(Path(dp) / n, dst / rel / n)


# ---------------------------------------------------------------- installing each kind
def get_emulator(e: dict, tmp: Path) -> str:
    folder = folder_of(e)
    st = state_of(folder)
    if st == "yours":
        raise Refused(f"You already have files in RetroDuck's {e['name']} folder, so RetroDuck leaves them alone.")
    src = resolve(e)
    old = (mine(folder) or {}).get("version")
    if old and old == src["version"]:
        return f"{e['name']} {old} is already the newest."
    say(t="step", id=e["id"], msg=f"Downloading {e['name']} {src['version']}…")
    f = tmp / re.sub(r"[^A-Za-z0-9._+-]", "_", src["name"])[:120]
    got = download(src["url"], f, e["id"])
    how = verify(f, got, src["sha256"], e["id"])
    say(t="step", id=e["id"], msg="Unpacking…")
    stage = tmp / "stage"
    stage.mkdir()
    low = f.name.lower()
    if low.endswith(".zip"):
        unzip(f, stage)
    elif low.endswith(".7z"):
        un7z(f, stage)
    elif low.endswith(".appimage"):
        name = (e.get(OS) or {}).get("as") or f.name
        if _bad(name) or "/" in name:
            raise Refused("Bad name in the catalog.")
        shutil.copy2(f, stage / name)
    else:
        raise Refused("Unknown kind of download.")
    check_tree(stage)
    top = single_top(stage)
    # melonDS ships its Linux AppImage inside a zip: give it the name RetroDuck looks for.
    want = (e.get(OS) or {}).get("as")
    if not WIN and want and not (top / want).exists():
        imgs = [p for p in top.iterdir() if p.suffix.lower() == ".appimage"]
        if len(imgs) == 1:
            imgs[0].rename(top / want)
    if not WIN:
        for p in top.rglob("*"):
            if p.is_file() and (p.suffix.lower() == ".appimage" or p.name == want):
                p.chmod(p.stat().st_mode | 0o755)
    if mine(folder) is None:
        if empty(folder):
            (folder / ".gitkeep").unlink(missing_ok=True) if folder.exists() else None
        else:
            raise Refused(f"You already have files in RetroDuck's {e['name']} folder, so RetroDuck leaves them alone.")
    merge(top, folder)
    (folder / MARK).write_text(json.dumps({"id": e["id"], "version": src["version"], "file": src["name"],
                                           "sha256": got, "checked": how, "from": src["url"],
                                           "at": time.strftime("%Y-%m-%dT%H:%M:%S")}, indent=1), encoding="utf-8")
    return f"{e['name']} {src['version']} installed ({how})."


def get_ra_cores(rc: dict, tmp: Path) -> str:
    ra = EMU / "retroarch"
    if empty(ra):
        raise Refused("Get RetroArch first (it's in the same list).")
    cores = ra / "cores"
    cores.mkdir(exist_ok=True)
    done, skipped = [], []
    names = ra_core_names()
    for i, n in enumerate(names):
        target = cores / f"{n}_libretro.dll"
        if target.is_file():
            continue
        say(t="step", id=rc["id"], msg=f"Core {i + 1} of {len(names)}: {n}…")
        f = tmp / f"{n}.zip"
        try:
            got = download(rc[OS].replace("{core}", n), f, rc["id"], 80 << 20)
            verify(f, got, "", rc["id"])
            stage = tmp / f"c-{n}"
            stage.mkdir()
            unzip(f, stage)
            check_tree(stage)
            dll = next((p for p in stage.rglob(f"{n}_libretro.dll")), None)
            if not dll:
                raise Refused("no core inside")
            shutil.copy2(dll, target)
            done.append(n)
        except Refused as ex:
            skipped.append(n)
            say(t="step", id=rc["id"], msg=f"{n}: {ex}")
    return f"{len(done)} cores added" + (f"; skipped: {', '.join(skipped)}" if skipped else "") + "."


def get_game(g: dict, tmp: Path) -> str:
    if not re.fullmatch(r"[a-z0-9]{1,12}", g["console"]):
        raise Refused("Bad console in the catalog.")
    name = PurePosixPath(urllib.parse.urlparse(g["url"]).path).name
    if _bad(name) or not re.fullmatch(r"[A-Za-z0-9._+-]{1,80}", name):
        raise Refused("Bad file name in the catalog.")
    dst = free_dir() / g["console"] / name
    say(t="step", id=g["id"], msg=f"Downloading {g['name']}…")
    f = tmp / name
    got = download(g["url"], f, g["id"], 64 << 20)
    how = verify(f, got, g["sha256"], g["id"])
    if dst.is_file():
        if hashlib.sha256(dst.read_bytes()).hexdigest() == got:
            return f"{g['name']} is already there."
        raise Refused(f"A different file with the same name is already in the free games folder, so it was left alone.")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(f, dst)
    about = free_dir() / "ABOUT-FREE-GAMES.txt"
    line = f"{g['console']}/{name}: {g['name']} by {g['by']}. License {g['license']}. Source and license: {g['home']}\n"
    head = ("Free games RetroDuck's setup downloaded for you from their authors' own pages.\n"
            "Each author allows sharing under the license named here; the source code is at each link.\n\n")
    try:
        cur = about.read_text(encoding="utf-8")
    except OSError:
        cur = head
    if line not in cur:
        about.write_text(cur + line, encoding="utf-8")
    return f"{g['name']} added to your library ({how})."


def cbios_target() -> Path:
    """RetroArch's system/Machines when RetroArch is RetroDuck's own copy; otherwise bios/C-BIOS for you to copy."""
    ra = EMU / "retroarch"
    return ra / "system" / "Machines" if (ra / "retroarch.exe").is_file() or (ra / "retroarch").is_file() else ROOT / "bios" / "C-BIOS" / "Machines"


def get_cbios(b: dict, tmp: Path) -> str:
    say(t="step", id=b["id"], msg="Downloading C-BIOS…")
    f = tmp / "cbios.zip"
    got = download(b["url"], f, b["id"], 16 << 20)
    how = verify(f, got, b["sha256"], b["id"])
    stage = tmp / "cb"
    stage.mkdir()
    unzip(f, stage)
    check_tree(stage)
    top = single_top(stage)
    cfgs = top / "configs" / "blueMSX"
    roms = top / "roms"
    if not cfgs.is_dir() or not roms.is_dir():
        raise Refused("C-BIOS's zip doesn't look as expected; nothing was installed.")
    dst = cbios_target()
    n = 0
    for mdir in sorted(p for p in cfgs.iterdir() if p.is_dir()):
        ini = mdir / "config.ini"
        if not ini.is_file() or not re.fullmatch(r"MSX[0-9+]* - C-BIOS", mdir.name):
            continue
        out = dst / mdir.name
        out.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ini, out / "config.ini")
        for rom in re.findall(r'"Machines/[^"/]+/([A-Za-z0-9_+.-]+\.rom)"', ini.read_text(encoding="utf-8", errors="replace")):
            if (roms / rom).is_file():
                shutil.copy2(roms / rom, out / rom)
        n += 1
    for lic in ("doc/cbios.txt",):
        if (top / lic).is_file():
            shutil.copy2(top / lic, dst / "C-BIOS-license.txt")
    where = "RetroArch's system folder" if "retroarch" in str(dst).lower() else "the bios folder (copy its Machines folder into RetroArch's system folder)"
    return f"C-BIOS: {n} MSX machines added to {where} ({how})."


def get(ids: list[str]) -> int:
    c = catalog()
    by = {e["id"]: ("emu", e) for e in c["emulators"]}
    if c.get("ra_cores"):
        by[c["ra_cores"]["id"]] = ("cores", c["ra_cores"])
    by.update({g["id"]: ("game", g) for g in c["games"]})
    by.update({b["id"]: ("bios", b) for b in c["bios"]})
    ok, failed = [], []
    # RetroArch before its cores, cores before C-BIOS (it goes into RetroArch's folder when RetroArch is there).
    order = {"retroarch": 0, "ra-cores": 1, "cbios": 2}
    for i in sorted(dict.fromkeys(ids), key=lambda x: order.get(x, -1)):
        if i not in by:
            failed.append(i)
            say(t="done", id=i[:40], ok=False, msg="Not in RetroDuck's list.")
            continue
        kind, item = by[i]
        tmp = Path(tempfile.mkdtemp(prefix="rd-get-", dir=str(CACHE / "get") if (CACHE / "get").is_dir() or _mk(CACHE / "get") else None))
        try:
            msg = {"emu": get_emulator, "cores": get_ra_cores, "game": get_game, "bios": get_cbios}[kind](item, tmp)
            ok.append(i)
            say(t="done", id=i, ok=True, msg=msg)
        except Refused as ex:
            failed.append(i)
            say(t="done", id=i, ok=False, msg=str(ex))
        except Exception as ex:   # never print paths
            failed.append(i)
            say(t="done", id=i, ok=False, msg=f"Something went wrong ({type(ex).__name__}).")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    say(t="end", ok=ok, failed=failed)
    return 0 if not failed else 1


def _mk(p: Path) -> bool:
    try:
        p.mkdir(parents=True, exist_ok=True)
        return True
    except OSError:
        return False


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    a = sys.argv[1:]
    if not a or a[0] not in ("list", "get"):
        print(__doc__)
        sys.exit(2)
    if a[0] == "list":
        say(**listing())
        return
    ids = [x for x in a[1:] if re.fullmatch(r"[a-z0-9-]{1,40}", x)]
    if not ids:
        say(t="end", ok=[], failed=[])
        sys.exit(2)
    sys.exit(get(ids))


if __name__ == "__main__":
    main()
