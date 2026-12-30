"""🏆 RetroAchievements inside the native emulators that have it built in: PCSX2, PPSSPP, Dolphin, Flycast.

What RetroDuck does here, and what it never does:
  * It READS whether achievements are switched on and whether someone is signed in (a user name is there).
    The sign-in token is never read out, copied or sent anywhere; only "is there one" is reported.
  * It can SWITCH achievements on or off (one setting, the owner presses the button), with the same rules as
    every adapter: a backup in backup/provision-<date>/ first, and the value RetroDuck wrote is remembered.
  * Signing in happens in the emulator's own window: the emulator trades the RetroAchievements password for a
    token itself. RetroDuck never asks for, stores or forwards a RetroAchievements password.
  * Hardcore mode is left to the player (it's their choice, set in the same emulator page).

Setting names (checked against each emulator's source and the installed builds, 2026-11-20):
  PCSX2   <inis>/PCSX2.ini           [Achievements] Enabled = true|false, Username, ChallengeMode (hardcore)
  PPSSPP  memstick/PSP/SYSTEM/ppsspp.ini [Achievements] AchievementsEnable = True|False, AchievementsUserName,
          AchievementsChallengeMode (hardcore, default on); token kept in its own file
  Dolphin <User>/Config/RetroAchievements.ini [Achievements] Enabled = True|False, Username, HardcoreEnabled
  Flycast emu.cfg                     [achievements] Enabled = yes|no, UserName, HardcoreMode
"""
from __future__ import annotations

import os
import re
import shutil
import time
from pathlib import Path

from .base import Check, ROOT, WIN, documents_dir, norm

# eid -> (section, enabled key, true text, false text, user-name keys, hardcore key)
SPEC = {
    "pcsx2": ("Achievements", "Enabled", "true", "false", ("Username",), "ChallengeMode"),
    "ppsspp": ("Achievements", "AchievementsEnable", "True", "False", ("AchievementsUserName",), "AchievementsChallengeMode"),
    "dolphin": ("Achievements", "Enabled", "True", "False", ("Username",), "HardcoreEnabled"),
    "flycast": ("achievements", "Enabled", "yes", "no", ("UserName",), "HardcoreMode"),
}
LOGIN = {
    "pcsx2": "PCSX2 > Settings > Achievements > Login",
    "ppsspp": "PPSSPP > Settings > Tools > RetroAchievements > Log in",
    "dolphin": "Dolphin > Tools > Achievements > Settings > Log in",
    "flycast": "Flycast > Settings > Achievements > Login",
}
TRUE = {"true", "yes", "1", "on"}


def config_file(adapter) -> Path | None:
    """Where this emulator keeps the setting (the file may not exist yet)."""
    eid = adapter.entry.get("adapter") or adapter.eid
    exe = adapter.exe()
    if not exe:
        return None
    exe = Path(exe)
    if eid == "pcsx2":
        portable = (exe.parent / "portable.ini").is_file() or (exe.parent / "portable.txt").is_file()
        return (exe.parent if portable else documents_dir() / "PCSX2") / "inis" / "PCSX2.ini"
    if eid == "ppsspp":
        # PPSSPP on Windows: <exe>/memstick unless installed.txt says it was installed (then Documents/PPSSPP).
        if WIN and not (exe.parent / "installed.txt").is_file():
            return exe.parent / "memstick" / "PSP" / "SYSTEM" / "ppsspp.ini"
        return documents_dir() / "PPSSPP" / "PSP" / "SYSTEM" / "ppsspp.ini"
    if eid == "dolphin":
        cfg = adapter.config_dir() if hasattr(adapter, "config_dir") else None
        return cfg / "RetroAchievements.ini" if cfg else None
    if eid == "flycast":
        if (exe.parent / "emu.cfg").is_file() or not WIN:
            return exe.parent / "emu.cfg"
        return Path(os.environ.get("APPDATA", "")) / "flycast" / "emu.cfg"
    return None


def _read(path: Path) -> dict:
    """{section_lower: {key_lower: value}} of an INI-style file (comments and odd lines ignored)."""
    out, sec = {}, ""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        s = line.strip()
        m = re.match(r"^\[(.+)\]$", s)
        if m:
            sec = m.group(1).strip().lower()
            continue
        if "=" in s and not s.startswith((";", "#")):
            k, v = s.split("=", 1)
            out.setdefault(sec, {})[k.strip().lower()] = v.strip()
    return out


def status(adapter) -> dict:
    """{supported, file, exists, enabled, signed_in, hardcore, login}. Never includes the user name or token."""
    eid = adapter.entry.get("adapter") or adapter.eid
    if eid not in SPEC:
        return {"supported": False}
    sec, key, _, _, users, hc = SPEC[eid]
    f = config_file(adapter)
    if f is None:
        return {"supported": True, "file": "", "exists": False, "enabled": False, "signed_in": False, "hardcore": None, "login": LOGIN[eid]}
    vals = _read(f).get(sec.lower(), {})
    hard = vals.get(hc.lower())
    return {"supported": True, "file": str(f), "exists": f.is_file(),
            "enabled": str(vals.get(key.lower(), "")).lower() in TRUE,
            "signed_in": any(vals.get(u.lower()) for u in users),
            "hardcore": None if hard is None else str(hard).lower() in TRUE,
            "login": LOGIN[eid]}


def check(adapter) -> Check | None:
    """The pre-flight line (never blocking: a game runs fine without achievements)."""
    st = status(adapter)
    if not st.get("supported"):
        return None
    if st["enabled"] and st["signed_in"]:
        return Check("achievements", "RetroAchievements", "ok",
                     "On, signed in" + (" · hardcore" if st["hardcore"] else " · casual (hardcore off)" if st["hardcore"] is False else ""))
    if st["signed_in"]:
        return Check("achievements", "RetroAchievements", "manual", "Signed in, but switched off in the emulator.",
                     "Optional: turn it on with the 🏆 panel's button, or in " + st["login"].split(" > Log")[0] + ".")
    return Check("achievements", "RetroAchievements", "manual", "Not signed in (optional).",
                 f"To earn achievements, sign in once in the emulator: {st['login']}. RetroDuck never asks for that password.")


def set_enabled(adapter, on: bool) -> dict:
    """Switch the emulator's own RetroAchievements setting on/off (owner's button). Backup first; keeps the rest
    of the file byte for byte. The emulator must be closed (it rewrites its settings when it exits)."""
    eid = adapter.entry.get("adapter") or adapter.eid
    if eid not in SPEC:
        raise SystemExit(f"{adapter.label} has no RetroAchievements setting RetroDuck knows.")
    sec, key, t, fl, _, _ = SPEC[eid]
    f = config_file(adapter)
    if f is None:
        raise SystemExit(f"{adapter.label} isn't installed.")
    want = t if on else fl
    text = f.read_text(encoding="utf-8", errors="replace") if f.is_file() else ""
    nl = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines()
    sec_at = next((i for i, ln in enumerate(lines) if ln.strip().lower() == f"[{sec.lower()}]"), -1)
    changed = False
    if sec_at < 0:
        if lines and lines[-1].strip():
            lines.append("")
        lines += [f"[{sec}]", f"{key} = {want}"]
        changed = True
    else:
        end = next((i for i in range(sec_at + 1, len(lines)) if re.match(r"^\s*\[.+\]\s*$", lines[i])), len(lines))
        hit = next((i for i in range(sec_at + 1, end) if "=" in lines[i] and lines[i].split("=", 1)[0].strip().lower() == key.lower()), -1)
        if hit < 0:
            lines.insert(sec_at + 1, f"{key} = {want}")
            changed = True
        elif lines[hit].split("=", 1)[1].strip().lower() != want.lower():
            lines[hit] = f"{lines[hit].split('=', 1)[0].rstrip()} = {want}"
            changed = True
    if changed:
        if f.is_file():
            dst = ROOT / "backup" / f"provision-{time.strftime('%Y%m%d-%H%M%S')}" / adapter.eid / f.name
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, dst)
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f.name + ".tmp-retrohub")
        tmp.write_text(nl.join(lines) + nl, encoding="utf-8", newline="")
        tmp.replace(f)
        rec = adapter.state.emu(adapter.eid)
        rec["keys"].setdefault(norm(f), {})[f"{sec}.{key}"] = want
        adapter.state.save()
    return {"ok": True, "emulator": adapter.eid, "changed": changed, **status(adapter)}
