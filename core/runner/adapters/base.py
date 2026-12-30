"""Emulator adapters: the checklist every native emulator in RetroDuck implements.

RetroDuck's native play works by STREAMING: the host's PC runs the emulator, the host's browser captures its
window and sends it to the guests over WebRTC, and the guests' controllers come back as virtual Xbox 360 pads
(core/streaming/input_bridge.py, ViGEmBus). So for a lobby the emulator only has to:
  * start straight into the game (buildLaunchCommand),
  * read player n from XInput pad n-1 (provisionControllers: P1 = the host's own pad, P2-P4 = guests' virtual pads),
  * not stop on pop-ups nobody can see (applyBaselineQoL: update checks, confirm-on-exit, analytics questions).
Network settings (provisionNetwork) only matter for the few modes where every player runs their OWN copy
(VBA-M link cable, Dolphin GBA netplay, a game's own online service such as Pretendo). Guests in a streamed lobby
need no emulator, ROM, BIOS, port forwarding or controller setup at all.

Every adapter implements, in this order (see EmulatorAdapter):
  detect()                      -> Detection: exe, data folder, version, has it been opened once
  preflight()                   -> [Check]: binary, runtimes, BIOS/keys/firmware, first boot done
  first_boot_command()          -> command that opens the emulator with no game, for its own first-run setup
  apply_baseline_qol(ctx)       -> Plan: RetroDuck's quality-of-life settings
  provision_controllers(ctx)    -> Plan: seat n -> XInput pad n-1 profiles
  provision_network(ctx)        -> Plan: only for own-copy link modes
  build_launch_command(game, ctx) -> [str]: exe + arguments

Rules for touching an emulator's own files (Owner):
  * Settings that can be passed on the command line are passed there (nothing saved, nothing to undo).
  * A whole file (a controller profile) is written only when it doesn't exist yet, or RetroDuck wrote it and it
    hasn't been changed since (sha-256 kept in emulators/provision.json). Your own profiles are never replaced.
  * A single setting is changed only when it still has the emulator's default or the value RetroDuck wrote:
    once you change it in the emulator, RetroDuck leaves it alone.
  * Anything replaced is copied to backup/provision-<date>/ first.
Standard library only (apps.py runs with python -I).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sys
import time
from dataclasses import dataclass, field, asdict
from pathlib import Path

WIN = sys.platform == "win32"
ROOT = Path(__file__).resolve().parents[3]
MAX_PADS = 4          # XInput has 4 user slots; the input bridge makes at most 3 guest pads (P2-P4)


# ------------------------------------------------------------------ data types
@dataclass
class Check:
    """One pre-flight line. status: ok | warn | missing | manual. blocking: the game can't start without it."""
    id: str
    label: str
    status: str
    detail: str = ""
    fix: str = ""
    blocking: bool = False


@dataclass
class Detection:
    installed: bool
    exe: str = ""
    data_dir: str = ""
    version: str = ""
    first_boot_done: bool = True     # the emulator made its own config folder (it was opened once)


@dataclass
class LaunchContext:
    """Everything an adapter needs to know about this launch.
    mode: "stream" (default: the host runs the game, guests get the stream) or "link" (each PC runs its own copy).
    players: seats in use (1 = the host alone). headless: the window is kept off-screen and captured by the page,
    so fullscreen would cover the host's own screen and is left off."""
    players: int = 1
    headless: bool = False
    mode: str = "stream"
    host: str = ""            # link mode: the host's address (LAN / tunnel IP)
    port: int = 0
    role: str = ""            # link mode: "server" | "client"
    lan_ip: str = ""          # link mode: this PC's own address on the shared network (TeknoParrot cabinets)
    gba: bool = False         # Dolphin GBA screens mode (own user folder, own controls)
    fair: bool = False        # 🤝 fair play lock (fairplay.py): always on in link mode, or apps.py run --fair

    def __post_init__(self):
        self.players = max(1, min(MAX_PADS, int(self.players or 1)))
        if self.mode == "link":
            self.fair = True


@dataclass
class Change:
    """A planned change. kind: arg (command line only) | file (whole file) | key (one setting in a file) |
    copy (value = a source file, path = where it goes; only when nothing is there yet: never overwrites) |
    online (content = a fair-play lock file in emulators/.retroduck_online/, rewritten every locked launch)."""
    kind: str
    target: str
    detail: str
    path: str = ""
    key: str = ""
    value: object = None
    content: str = ""
    default: object = None    # key: the emulator's own default (it may be changed when the value still equals it)
    applied: str = ""         # after apply: written | unchanged | kept-yours | skipped | arg


@dataclass
class Plan:
    """What a provisioning step wants: extra launch arguments + file changes + notes for the owner."""
    args: list = field(default_factory=list)
    changes: list = field(default_factory=list)
    notes: list = field(default_factory=list)
    manual: list = field(default_factory=list)   # steps RetroDuck can't do for you (shown in the wizard)

    def add_arg(self, *a, why=""):
        self.args += [str(x) for x in a]
        self.changes.append(Change("arg", " ".join(str(x) for x in a), why))

    def merge(self, other: "Plan"):
        self.args += other.args
        self.changes += other.changes
        self.notes += other.notes
        self.manual += other.manual
        return self


# ------------------------------------------------------------------ state (emulators/provision.json)
class State:
    """Per-emulator provisioning record: first_run_completed, provisioned_version, and what RetroDuck wrote
    (file hashes, setting values) so it can tell your later edits apart from its own."""

    def __init__(self, path: Path):
        self.path = Path(path)
        try:
            self.data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}
        if not isinstance(self.data.get("emulators"), dict):
            self.data = {"_about": "RetroDuck's record of emulator setup (apps.py preflight/provision). Safe to delete: "
                                   "RetroDuck then treats every existing emulator file as yours.", "emulators": {}}

    def emu(self, eid: str) -> dict:
        e = self.data["emulators"].setdefault(eid, {})
        e.setdefault("first_run_completed", False)
        e.setdefault("provisioned_version", 0)
        e.setdefault("files", {})
        e.setdefault("keys", {})
        return e

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)


def sha(text_or_bytes) -> str:
    b = text_or_bytes.encode("utf-8") if isinstance(text_or_bytes, str) else text_or_bytes
    return hashlib.sha256(b).hexdigest()


def norm(p) -> str:
    return os.path.normcase(str(Path(p).resolve()))


# ------------------------------------------------------------------ ownership-aware writer
class Owner:
    """Applies a Plan's file/key changes with the ownership rules in this module's docstring."""

    def __init__(self, state: State, eid: str, dry_run=False):
        self.state, self.eid, self.dry = state, eid, dry_run
        self.rec = state.emu(eid)
        self.backup_dir = ROOT / "backup" / f"provision-{time.strftime('%Y%m%d-%H%M%S')}" / eid

    def _backup(self, p: Path):
        if self.dry or not p.exists():
            return
        done = self.__dict__.setdefault("_backed_up", set())
        if norm(p) in done:                      # one copy per file per run, before the first change
            return
        done.add(norm(p))
        dst = self.backup_dir / p.name
        n = 1
        while dst.exists():
            dst = self.backup_dir / f"{p.stem}.{n}{p.suffix}"
            n += 1
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, dst)

    def file(self, c: Change):
        p = Path(c.path)
        key = norm(p)
        want = sha(c.content)
        if p.is_file():
            have = sha(p.read_bytes())
            if have == want:
                c.applied = "unchanged"
                if not self.dry:
                    self.rec["files"][key] = want
                return
            if self.rec["files"].get(key) != have:
                c.applied = "kept-yours"          # not ours, or edited since we wrote it
                return
        c.applied = "written"
        if self.dry:
            return
        self._backup(p)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp-retrohub")
        tmp.write_text(c.content, encoding="utf-8", newline="\n")
        tmp.replace(p)
        self.rec["files"][key] = want

    def copy(self, c: Change):
        """🧩 A BIOS / firmware file from the hub's roms/bios folder into the emulator's own folder. Only when the
        destination doesn't exist: a file the owner already put there is always kept."""
        src, dst = Path(str(c.value)), Path(c.path)
        if dst.exists():
            c.applied = "unchanged" if dst.is_file() and src.is_file() and dst.stat().st_size == src.stat().st_size else "kept-yours"
            return
        if not src.is_file():
            c.applied = "skipped"
            return
        c.applied = "written"
        if self.dry:
            return
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_name(dst.name + ".tmp-retrohub")
        shutil.copy2(src, tmp)
        tmp.replace(dst)
        self.rec["files"][norm(dst)] = "copy"

    def key_allowed(self, path: Path, key: str, current, default) -> bool:
        """May RetroDuck set this setting? Yes when missing, still the default, or still what RetroDuck wrote."""
        mine = self.rec["keys"].get(norm(path), {})
        if current is None:
            return True
        cur = str(current).strip().lower()
        if key in mine:
            return cur == str(mine[key]).strip().lower()
        return default is not None and cur == str(default).strip().lower()

    def remember_key(self, path: Path, key: str, value):
        if not self.dry:
            self.rec["keys"].setdefault(norm(path), {})[key] = value

    def forget_key(self, path: Path, key: str):
        """The setting isn't RetroDuck's any more (it was switched off again): never touch it after this."""
        if not self.dry:
            self.rec["keys"].get(norm(path), {}).pop(key, None)

    def backup(self, p: Path):
        self._backup(Path(p))


# ------------------------------------------------------------------ 🧩 the hub's BIOS folder
# roms/bios/<console>/ (one folder per console: ps2, dolphin, triforce, switch, wiiu, xbox...) plus roms/bios itself.
# Owners drop their own BIOS / firmware / key files there once; adapters copy what their emulator needs.
def bios_root() -> Path:
    cfg = os.environ.get("ROMS_DIR")
    return (Path(cfg) if cfg else ROOT / "roms") / "bios"


def hub_bios(names=(), dirs=(), match=None) -> Path | None:
    """The first file in roms/bios/<dir>/ (up to 2 folders down) or roms/bios/ whose name is one of `names`
    (any case) or matches `match(name_lower)`. dirs are tried in order, then the whole bios folder."""
    root = bios_root()
    want = {n.lower() for n in names}
    ok = (lambda n: n in want or (match is not None and match(n)))
    places = [root / d for d in dirs] + [root]
    seen = set()
    for base in places:
        for depth_glob in ("*", "*/*", "*/*/*"):
            try:
                hits = sorted(base.glob(depth_glob), key=lambda p: str(p).lower())
            except OSError:
                hits = []
            for p in hits:
                k = str(p).lower()
                if k in seen:
                    continue
                seen.add(k)
                if p.is_file() and ok(p.name.lower()):
                    return p
            if base == root and depth_glob == "*":
                break         # roms/bios itself: only its top level (the per-console folders were searched above)
    return None


# ------------------------------------------------------------------ shared checks
def system_dir(name: str) -> Path:
    return Path(os.environ.get("SystemRoot", r"C:\Windows")) / name


def vcredist_check() -> Check:
    """Most Windows emulators (Qt / MSVC builds) need the Microsoft Visual C++ 2015-2022 x64 runtime."""
    if not WIN:
        return Check("vcredist", "Visual C++ runtime", "ok", "Not needed on this system.")
    need = ("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll")
    missing = [d for d in need if not (system_dir("System32") / d).is_file()]
    if not missing:
        return Check("vcredist", "Visual C++ 2015-2022 runtime (x64)", "ok", "Installed.")
    return Check("vcredist", "Visual C++ 2015-2022 runtime (x64)", "missing", "Missing: " + ", ".join(missing),
                 "Install the x64 Visual C++ Redistributable from Microsoft (aka.ms/vs/17/release/vc_redist.x64.exe).",
                 blocking=True)


def winreg_value(root: str, key: str, name: str):
    """Read one registry value (read-only); None when it isn't there or off Windows."""
    if not WIN:
        return None
    try:
        import winreg
        hive = {"HKCU": winreg.HKEY_CURRENT_USER, "HKLM": winreg.HKEY_LOCAL_MACHINE}[root]
        with winreg.OpenKey(hive, key) as k:
            return winreg.QueryValueEx(k, name)[0]
    except (OSError, KeyError, ImportError):
        return None


def documents_dir() -> Path:
    """The user's Documents folder (also when OneDrive moved it), read from the shell folders key."""
    v = winreg_value("HKCU", r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders", "Personal")
    if v:
        return Path(os.path.expandvars(v))
    return Path.home() / "Documents"


# ------------------------------------------------------------------ INI helpers (Dolphin-style "Key = Value")
def ini_render(sections: dict) -> str:
    out = []
    for sec, kv in sections.items():
        out.append(f"[{sec}]")
        out += [f"{k} = {v}" for k, v in kv.items()]
    return "\n".join(out) + "\n"


def ini_get(path: Path, section: str, key: str):
    """One value from an INI-style file ("Key = Value"), or None. Section and key match without case."""
    sec, want_s, want_k = "", section.strip().lower(), key.strip().lower()
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("[") and s.endswith("]"):
            sec = s[1:-1].strip().lower()
        elif sec == want_s and "=" in s and not s.startswith((";", "#")):
            k, v = s.split("=", 1)
            if k.strip().lower() == want_k:
                return v.strip()
    return None


def ini_set_text(text: str, section: str, key: str, value: str, sep: str = " = ") -> str:
    """The file's text with one key set (added to its section, or a new section at the end). Every other line,
    the line endings and the order stay as they were."""
    nl = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines()
    want_s, want_k = section.strip().lower(), key.strip().lower()
    sec, sec_end, found_sec = "", None, False
    for i, line in enumerate(lines):
        s = line.strip()
        if s.startswith("[") and s.endswith("]"):
            if sec == want_s:
                break
            sec = s[1:-1].strip().lower()
            if sec == want_s:
                found_sec, sec_end = True, i + 1
            continue
        if sec == want_s:
            if "=" in s and not s.startswith((";", "#")) and s.split("=", 1)[0].strip().lower() == want_k:
                lines[i] = f"{line.split('=', 1)[0].rstrip()}{sep}{value}"
                return nl.join(lines) + nl
            if s:
                sec_end = i + 1
    if found_sec:
        lines.insert(sec_end, f"{key}{sep}{value}")
    else:
        if lines and lines[-1].strip():
            lines.append("")
        lines += [f"[{section}]", f"{key}{sep}{value}"]
    return nl.join(lines) + nl


def apply_ini_key(owner, c, sep: str = " = "):
    """apply_key for INI files: c.key = "Section/Key". Ownership rules as in Owner.key_allowed."""
    path = Path(c.path)
    section, key = c.key.split("/", 1)
    cur = ini_get(path, section, key)
    if cur is not None and cur.strip().lower() == str(c.value).strip().lower():
        c.applied = "unchanged"
        owner.remember_key(path, c.key, c.value)
        return
    if cur is not None and cur.strip() == "" and c.default is None:
        cur = None                                   # an empty binding counts as unset
    if not owner.key_allowed(path, c.key, cur, c.default):
        c.applied = "kept-yours"
        return
    c.applied = "written"
    if owner.dry:
        return
    if not path.is_file():
        c.applied = "skipped"                        # the emulator makes its own settings file on its first start
        return
    owner.backup(path)
    with path.open(encoding="utf-8", errors="replace", newline="") as fh:     # keeps CRLF line endings
        text = fh.read()
    tmp = path.with_name(path.name + ".tmp-retrohub")
    tmp.write_text(ini_set_text(text, section, key, str(c.value), sep), encoding="utf-8", newline="")
    tmp.replace(path)
    owner.remember_key(path, c.key, c.value)


SAFE_IP = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")


# ------------------------------------------------------------------ the interface
class EmulatorAdapter:
    """Base class. A new emulator gets a subclass that fills in the methods below (see generic.py for the
    smallest one). VERSION goes up whenever the adapter's provisioning changes, so existing installs are
    provisioned again (only settings and files that are still RetroDuck's are touched)."""

    VERSION = 1
    id = ""
    systems: tuple = ()

    def __init__(self, eid: str, entry: dict, find_exe, emu_dir: Path, state: State):
        self.eid, self.entry, self.find_exe, self.emu_dir, self.state = eid, entry, find_exe, Path(emu_dir), state
        self.label = entry.get("label", eid)

    # -- 1. detection & pre-flight
    def exe(self, game: str | None = None) -> Path | None:
        return self.find_exe(game)

    def detect(self, game: str | None = None) -> Detection:
        exe = self.exe(game)
        return Detection(installed=bool(exe), exe=str(exe or ""))

    def preflight(self, game: str | None = None) -> list:
        d = self.detect(game)
        checks = [Check("exe", f"{self.label} program", "ok" if d.installed else "missing",
                        d.exe or "Not found.",
                        "" if d.installed else f"Put a portable build in emulators/{(self.entry.get('folders') or [self.eid])[0]}/.",
                        blocking=not d.installed)]
        if d.installed and WIN and Path(d.exe).suffix.lower() == ".exe" and self.needs_vcredist():
            checks.append(vcredist_check())
        if d.installed:
            from . import achievements      # 🏆 RetroAchievements switch + sign-in state (never the token)
            ach = achievements.check(self)
            if ach:
                checks.append(ach)
        if d.installed and not d.first_boot_done:
            checks.append(Check("firstboot", "First start", "warn", f"{self.label} hasn't been opened yet, so it has no settings folder.",
                                f"Press 'Open {self.label} once' and finish its own first-run window, then close it."))
        if d.installed:
            from . import bios         # 🧩 BIOS / keys / firmware from the hub's roms/bios folder
            checks += bios.bios_step(self)[0]
        return checks

    def needs_vcredist(self) -> bool:
        return True

    def first_boot_command(self) -> list:
        """The emulator with no game, for its own first-run setup (keys, folders, shader cache)."""
        exe = self.exe()
        if not exe:
            raise SystemExit(f"{self.label} isn't installed.")
        return [str(exe)]

    # -- 2. provisioning (each returns a Plan; nothing is written until apply())
    def apply_baseline_qol(self, ctx: LaunchContext, game: str | None = None) -> Plan:
        return Plan()

    def provision_controllers(self, ctx: LaunchContext, game: str | None = None) -> Plan:
        p = Plan()
        p.manual.append(f"{self.label}: RetroDuck doesn't write controller settings for it yet. Map player n to "
                        f"'XInput controller n' (Xbox 360 pad n) once in its controller settings.")
        return p

    def provision_network(self, ctx: LaunchContext, game: str | None = None) -> Plan:
        p = Plan()
        if ctx.mode == "stream":
            p.notes.append("Streamed lobby: guests play through the host's stream, so no network setup is needed.")
        else:
            p.manual.append(f"{self.label} has no automatic link-up in RetroDuck yet.")
        return p

    def online_lock(self, ctx: LaunchContext, game: str | None = None) -> Plan:
        """🤝 Fair play lock (only when ctx.fair): flags / a throw-away file that force cheats and patches off and
        stock timing for this run. See fairplay.py. Adapters without one say so."""
        p = Plan()
        p.manual.append(f"{self.label}: RetroDuck can't lock its settings for fair online play yet. Turn cheats and "
                        "game patches off yourself, and use the same emulator version as the other players.")
        return p

    # -- 3. launch
    def build_launch_command(self, game: str | None, ctx: LaunchContext) -> list:
        """The exe + the catalog's arguments ({game} filled in). Adapters add their own (fullscreen etc.)
        through the Plan's args, which apps.py puts before the game arguments."""
        raise NotImplementedError   # apps.build_command keeps doing this; adapters only add arguments

    # -- helpers
    def plan(self, ctx: LaunchContext, game: str | None = None) -> Plan:
        p = Plan()
        for step in (self.apply_baseline_qol, self.provision_controllers, self.provision_network):
            p.merge(step(ctx, game))
        if ctx.fair:
            p.merge(self.online_lock(ctx, game))
        from . import bios
        p.merge(bios.bios_step(self)[1])
        return p

    def apply(self, plan: Plan, dry_run=False, launch_only=False) -> dict:
        """Write the plan's file/key changes (ownership rules), record the result in emulators/provision.json.
        launch_only (every emulator start): the emulator's config files and settings are never touched; only
        per-run arguments, BIOS copies (never over an existing file) and the separate fair-play files apply."""
        if launch_only:
            for c in plan.changes:
                if c.kind in ("file", "key"):
                    c.applied = "setup-needed"
                elif c.kind == "copy":
                    Owner(self.state, self.eid, False).copy(c)
                elif c.kind == "online":
                    from .fairplay import write_online
                    write_online(c, False)
                elif c.kind == "arg":
                    c.applied = "arg"
            return {"changes": [{**asdict(c), "content": ""} for c in plan.changes], "args": plan.args,
                    "notes": plan.notes, "manual": plan.manual}
        owner = Owner(self.state, self.eid, dry_run)
        for c in plan.changes:
            if c.kind == "file":
                owner.file(c)
            elif c.kind == "key":
                self.apply_key(owner, c)
            elif c.kind == "copy":
                owner.copy(c)
            elif c.kind == "online":
                from .fairplay import write_online
                write_online(c, dry_run)
            elif c.kind == "arg":
                c.applied = "arg"
        rec = owner.rec
        if not dry_run:
            rec["provisioned_version"] = self.VERSION
            rec["provisioned_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
            self.state.save()
        return {"changes": [{**asdict(c), "content": ""} for c in plan.changes], "args": plan.args,
                "notes": plan.notes, "manual": plan.manual}

    def apply_key(self, owner: Owner, c: Change):
        raise NotImplementedError(f"{self.eid} has key changes but no apply_key")

    def report(self, game: str | None = None, ctx: LaunchContext | None = None) -> dict:
        """Everything the pre-flight wizard shows."""
        ctx = ctx or LaunchContext()
        d = self.detect(game)
        checks = self.preflight(game)
        rec = self.state.emu(self.eid)
        plan = self.plan(ctx, game) if d.installed else Plan()
        dry = self.apply(plan, dry_run=True) if d.installed else {"changes": [], "args": [], "notes": [], "manual": []}
        return {
            "ok": True, "emulator": self.eid, "label": self.label, "adapter": type(self).__name__,
            "detection": asdict(d), "checks": [asdict(c) for c in checks],
            "blocking": any(c.blocking and c.status != "ok" for c in checks),
            "first_run_completed": bool(rec.get("first_run_completed")),
            "provisioned_version": rec.get("provisioned_version", 0), "adapter_version": self.VERSION,
            "needs_provisioning": rec.get("provisioned_version", 0) < self.VERSION or not rec.get("first_run_completed"),
            "plan": dry,
        }

    def mark_first_run(self):
        self.state.emu(self.eid)["first_run_completed"] = True
        self.state.save()
