"""🤝 Fair play lock: the same clean emulator settings on every PC of an online room.

When it is on (always in link mode, where every player runs their OWN copy, e.g. Xenia System Link; or
`apps.py run --fair`), each adapter's online_lock() boots the emulator against RetroDuck's locked baseline:
cheats off, game patches/plugins off, stock clock and frame timing, no auto-loaded save states. The player's
own settings files are never edited: the lock is command-line flags or a throw-away file in
emulators/.retroduck_online/ that RetroDuck rewrites before every locked launch (kind "online" changes).
Controller bindings keep working because each lock only replaces the fairness keys, not input settings.

What each emulator gives us (checked 2026-11-26 against their sources, not guides):
  * PCSX2 (pcsx2-qt/QtHost.cpp, pcsx2/VMManager.cpp GetGameSettingsPath): `-gamecfg <file.ini>` REPLACES the
    per-game file gamesettings/<SERIAL>_<CRC>.ini, so per-game cheats/patches can't load. PCSX2 has NO -cfg or
    -cfgdir. Layered lists fall through when empty (LayeredSettingsInterface::GetStringList), so the online file
    lists a placeholder under [Patches]/[Cheats] Enable to shut out lists in the main PCSX2.ini too.
    GameDB compatibility fixes (EnablePatches) stay on: they are the same for everyone.
  * Flycast (core/cfg/cl.cpp): `-config section:key=value` sets a transient value that is never saved.
    GOTCHA (core/cfg/option.h Option::load): when emu.cfg has a per-game section for the game, the per-game value
    wins over -config. So online_lock() also warns about per-game sections it finds.
  * RPCS3 (rpcs3/rpcs3.cpp, Emu/System.cpp): `--config <file.yml>` with --no-gui boots in "config override" mode:
    neither config.yml nor custom_configs/config_<TITLEID>.yml is read. Game patches (patch_config.yml) have no
    config switch, so enabled patches are reported as a manual step.
  * Xenia Canary + the netplay fork (src/xenia/patcher/patch_db.cc, plugin_loader.cc): every cvar is a command-line
    flag that wins over the config file without being saved: --apply_patches=false --allow_plugins=false.

This is fairness between honest players (nobody brings a 60 fps patch or a cheat by accident), not anti-cheat:
whoever controls a PC can always change their own emulator.
Bump VERSION when a lock changes what it forces; core/library/x360id.mjs FAIR_PLAY must match it (System Link
refuses a peer whose lock differs).
"""
from __future__ import annotations

import os
from pathlib import Path

from .base import ROOT, Change

VERSION = 1
ONLINE_DIR = Path(os.environ.get("EMULATORS_DIR") or ROOT / "emulators") / ".retroduck_online"


def online_file(name: str, text: str, why: str) -> Change:
    """A RetroDuck-owned file in emulators/.retroduck_online/, rewritten before every locked launch."""
    return Change("online", name, why, path=str(ONLINE_DIR / name), content=text)


def write_online(c: Change, dry: bool):
    """Apply an "online" change: only ever inside ONLINE_DIR, always overwritten (a player can't keep an edited copy)."""
    p = Path(c.path).resolve()
    if ONLINE_DIR.resolve() not in p.parents:
        raise ValueError(f"online lock file outside {ONLINE_DIR}: {p}")
    c.applied = "written"
    if dry:
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(c.content, encoding="utf-8", newline="\n")
    tmp.replace(p)


def yaml_set(text: str, section: str, key: str, value: str) -> str:
    """Set `key: value` under a top-level `section:` of an RPCS3-style YAML file (two levels, 2-space indent).
    Adds the key (or the section) when it's missing. Line-based on purpose: standard library only."""
    lines = text.splitlines()
    start = next((i for i, ln in enumerate(lines) if ln.rstrip() == f"{section}:"), None)
    if start is None:
        return text.rstrip("\n") + ("\n" if text.strip() else "") + f"{section}:\n  {key}: {value}\n"
    end = next((i for i in range(start + 1, len(lines)) if lines[i] and not lines[i].startswith(" ")), len(lines))
    for i in range(start + 1, end):
        if lines[i].startswith(f"  {key}:"):
            lines[i] = f"  {key}: {value}"
            break
    else:
        lines.insert(start + 1, f"  {key}: {value}")
    return "\n".join(lines) + "\n"
