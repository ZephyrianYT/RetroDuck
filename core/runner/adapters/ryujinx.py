"""Ryujinx (Switch): players 2-4 on the guests' virtual Xbox 360 pads, as Pro Controllers.

Facts used here:
  * Settings: <exe>\\portable\\Config.json when that folder exists, else %APPDATA%\\Ryujinx\\Config.json. Controllers
    are the "input_config" list, one entry per player ("player_index": "Player1".."Player8"), with "backend":
    "GamepadSDL2" and "id": "<n>-<SDL GUID as a .NET Guid string>", n = how many connected pads with the same GUID
    come before it (Ryujinx's SDL2 gamepad driver). Ryujinx rewrites the file when it exits, so it must be closed.
  * Measured on Windows with Ryujinx's own SDL2.dll and RetroDuck's virtual pads (vgamepad / ViGEmBus): every
    virtual pad is "Xbox 360 Controller", SDL GUID 0300b9695e0400008e02000000007200 = Ryujinx id
    "<n>-69b90003-045e-0000-8e02-000000007200". A real Xbox One / Series pad has another GUID (…ff02…), so it keeps
    its own id and the host's Player 1 never moves. Guests' pads are numbered in seat order (P2 = n 0).
  * Button names and the entry layout are copied from a Ryujinx-made Xbox entry (Nintendo layout: Switch A = Xbox B).
Entries are made only for the guests actually in the game (never for empty seats). An entry is added only for a
player that has none and that RetroDuck never set up, or replaced when it is still exactly what RetroDuck wrote. Once
you change or delete an entry in Ryujinx, it's yours for good. An entry RetroDuck wrote for a player who isn't in this
game is removed again, unless you've changed it.
"""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path

from .base import Change, Check, LaunchContext, Plan, norm, sha
from .generic import GenericAdapter

VGUID = "69b90003-045e-0000-8e02-000000007200"      # RetroDuck's virtual Xbox 360 pads (see above)

TEMPLATE = {
    "left_joycon_stick": {"joystick": "Left", "invert_stick_x": False, "invert_stick_y": False, "rotate90_cw": False, "stick_button": "LeftStick"},
    "right_joycon_stick": {"joystick": "Right", "invert_stick_x": False, "invert_stick_y": False, "rotate90_cw": False, "stick_button": "RightStick"},
    "deadzone_left": 0.1, "deadzone_right": 0.1, "range_left": 1, "range_right": 1, "trigger_threshold": 0.5,
    "motion": {"motion_backend": "GamepadDriver", "sensitivity": 100, "gyro_deadzone": 1, "enable_motion": False},
    "rumble": {"strong_rumble": 1, "weak_rumble": 1, "enable_rumble": True},
    "led": {"enable_led": False, "turn_off_led": False, "use_rainbow": False, "led_color": 0},
    "left_joycon": {"button_minus": "Back", "button_l": "LeftShoulder", "button_zl": "LeftTrigger", "button_sl": "Unbound",
                    "button_sr": "Unbound", "dpad_up": "DpadUp", "dpad_down": "DpadDown", "dpad_left": "DpadLeft", "dpad_right": "DpadRight"},
    "right_joycon": {"button_plus": "Start", "button_r": "RightShoulder", "button_zr": "RightTrigger", "button_sl": "Unbound",
                     "button_sr": "Unbound", "button_x": "Y", "button_b": "A", "button_y": "X", "button_a": "B"},
    "version": 1, "backend": "GamepadSDL2", "id": "", "controller_type": "ProController", "player_index": "Player1",
}


def canon(entry: dict) -> str:
    return json.dumps(entry, sort_keys=True, separators=(",", ":"))


class RyujinxAdapter(GenericAdapter):
    VERSION = 3
    id = "ryujinx"
    systems = ("switch",)

    def config(self) -> Path | None:
        exe = self.exe()
        if not exe:
            return None
        port = Path(exe).parent / "portable"
        return (port if port.is_dir() else Path(os.environ.get("APPDATA", "")) / "Ryujinx") / "Config.json"

    def _read(self, f: Path):
        try:
            return json.loads(f.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return None

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        f = self.config()
        d = self._read(f) if f and f.is_file() else None
        if f and d is None:
            checks.append(Check("firstboot", "First start", "warn", "Ryujinx has no settings file yet.",
                                "Press 'Open Ryujinx once', add your keys and firmware, then close it."))
        elif d is not None:
            p1 = next((e for e in d.get("input_config") or [] if e.get("player_index") == "Player1"), None)
            if not p1:
                checks.append(Check("p1pad", "Player 1 controller", "manual", "Player 1 has no controller in Ryujinx.",
                                    "In Ryujinx > Options > Settings > Input, set Player 1 to your own pad once."))
        return checks

    def _entries(self, d: dict, players: int) -> dict:
        """{"Player2": entry, ...} for the guests' seats."""
        ic = d.get("input_config") or []
        p1 = next((e for e in ic if e.get("player_index") == "Player1"), None)
        base = 1 if p1 and VGUID in str(p1.get("id", "")) else 0      # the host's own pad is also an Xbox 360
        src = p1 if p1 and p1.get("backend") == "GamepadSDL2" and isinstance(p1.get("right_joycon"), dict) else TEMPLATE
        out = {}
        for seat in range(1, players):
            e = copy.deepcopy(src)
            e.update({"backend": "GamepadSDL2", "controller_type": "ProController", "player_index": f"Player{seat + 1}",
                      "id": f"{base + seat - 1}-{VGUID}"})
            e.pop("name", None)
            out[f"Player{seat + 1}"] = e
        return out

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        f = self.config()
        if not f:
            return p
        d = self._read(f) if f.is_file() else None
        if d is None:
            if ctx.players > 1:
                p.manual.append("Ryujinx: open it once so it makes its settings file; RetroDuck maps the guests' pads after that.")
            return p
        for key, e in self._entries(d, ctx.players).items():
            p.changes.append(Change("key", f"input_config/{key}", f"{key[:-1]} {key[-1]} -> guest's Xbox pad (Pro Controller)",
                                    path=str(f), key=f"input_config/{key}", value=e))
        # Seats nobody is in: an entry RetroDuck wrote in an earlier game is removed again (yours stay).
        for n in range(max(2, ctx.players + 1), 5):
            p.changes.append(Change("key", f"input_config/Player{n}", f"Player {n} -> removed (nobody in that seat)",
                                    path=str(f), key=f"input_config/Player{n}", value=None))
        if ctx.players > 1:
            who = "player 2 is the guest's virtual Xbox pad" if ctx.players == 2 else f"players 2-{ctx.players} are the guests' virtual Xbox pads"
            p.notes.append(f"Ryujinx: {who} as a Pro Controller; your Player 1 stays as you set it.")
        return p

    def apply_key(self, owner, c: Change):
        path = Path(c.path)
        d = self._read(path)
        if d is None:
            c.applied = "skipped"
            return
        who = c.key.split("/", 1)[1]
        ic = d.setdefault("input_config", [])
        i = next((k for k, e in enumerate(ic) if e.get("player_index") == who), None)
        want = c.value
        mine = owner.rec["keys"].get(norm(path), {}).get(c.key)
        ours = bool(mine) and i is not None and sha(canon(ic[i])) == mine
        if want is None:                               # nobody in this seat: remove only what's still exactly ours
            if not ours:
                c.applied = "unchanged" if not mine else "kept-yours"
                return
            c.applied = "written"
            if not owner.dry:
                owner.backup(path)
                del ic[i]
                self._write(path, d)
            owner.forget_key(path, c.key)
            return
        if i is not None and canon(ic[i]) == canon(want):
            c.applied = "unchanged"
            owner.remember_key(path, c.key, sha(canon(want)))
            return
        # An entry you changed, or one RetroDuck wrote that you deleted since, is yours: never written again.
        if (i is not None and not ours) or (i is None and mine):
            c.applied = "kept-yours"
            return
        c.applied = "written"
        if owner.dry:
            return
        owner.backup(path)
        if i is None:
            ic.append(want)
        else:
            ic[i] = want
        self._write(path, d)
        owner.remember_key(path, c.key, sha(canon(want)))

    @staticmethod
    def _write(path: Path, d: dict):
        tmp = path.with_name(path.name + ".tmp-retrohub")
        tmp.write_text(json.dumps(d, indent=2), encoding="utf-8")
        tmp.replace(path)
