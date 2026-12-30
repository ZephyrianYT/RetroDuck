"""Flycast (Dreamcast / NAOMI / Atomiswave): the generic checks + the 🤝 fair play lock.

Facts used here (flyinghead/flycast master, checked 2026-11-26):
  * core/cfg/cl.cpp: `-config section:key=value` sets a TRANSIENT value: used for this run, never saved to emu.cfg.
  * core/cfg/option.cpp names: [config] Dreamcast.AutoLoadState, Dreamcast.AutoSaveState, rend.WidescreenGameHacks.
  * core/cfg/option.h Option::load(): when emu.cfg has a per-game section ([<game id>] with keys like
    "config.rend.WidescreenGameHacks"), the per-game value is used and the transient -config value is NOT.
    So the lock also reports per-game sections, which the player has to clear in Flycast for online play.
  * Settings file: emu.cfg next to flycast.exe (portable), else %APPDATA%\\flycast\\emu.cfg.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from .base import LaunchContext, Plan
from .generic import GenericAdapter

# section:key=value pairs forced for an online run (all are in [config])
LOCKED = (("config", "Dreamcast.AutoLoadState", "no"), ("config", "Dreamcast.AutoSaveState", "no"),
          ("config", "rend.WidescreenGameHacks", "no"))
GLOBAL_SECTIONS = {"config", "input", "network", "audio", "log", "validate", "window", "achievements", "omx", "oss", "alsa"}


def per_game_sections(cfg: Path) -> list:
    """Names of per-game sections in emu.cfg (sections that hold "config.*" keys)."""
    try:
        text = cfg.read_text(encoding="utf-8", errors="replace") if cfg.is_file() else ""
    except OSError:
        return []
    out, cur = [], None
    for ln in text.splitlines():
        m = re.match(r"^\s*\[([^\]]+)\]\s*$", ln)
        if m:
            cur = m.group(1).strip()
        elif cur and cur.lower() not in GLOBAL_SECTIONS and re.match(r"^\s*config\.", ln) and cur not in out:
            out.append(cur)
    return out


class FlycastAdapter(GenericAdapter):
    VERSION = 1
    id = "flycast"
    systems = ("dreamcast", "naomi")

    def cfg(self) -> Path | None:
        exe = self.exe()
        if not exe:
            return None
        local = Path(exe).parent / "emu.cfg"
        if local.is_file() or not os.environ.get("APPDATA"):
            return local
        return Path(os.environ["APPDATA"]) / "flycast" / "emu.cfg"

    def online_lock(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        for section, key, value in LOCKED:
            p.add_arg("-config", f"{section}:{key}={value}", why=f"Fair play: {key} = {value} for this run (not saved)")
        f = self.cfg()
        games = per_game_sections(f) if f else []
        if games:
            p.manual.append(f"Flycast has its own settings for {len(games)} game{'s' if len(games) != 1 else ''}, and those win over "
                            "RetroDuck's online lock. For online play, open the game in Flycast > Settings and turn off "
                            "'Per-game settings' (or reset them), so everyone plays with the same settings.")
        p.manual.append("Flycast: cheats you switched on in its Cheats menu aren't locked by RetroDuck. Leave them off online.")
        return p
