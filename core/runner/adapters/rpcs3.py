"""RPCS3 (PlayStation 3): players 1-4 on Xbox pads 1-4 through RPCS3's XInput handler.

Facts used here (RPCS3/rpcs3 master):
  * Global input profile: <exe>\\config\\input_configs\\global\\Default.yml (the active one is named in
    config\\input_configs\\active_input_configurations.yml, "global: Default"). One block per player:
    "Player N Input:" with Handler, Device, Config (and Buddy Device). Players 2-7 default to Handler "Null".
  * rpcs3/Emu/system_config_types.cpp: pad_handler::xinput is written "XInput".
  * rpcs3/Input/xinput_pad_handler.cpp: devices "XInput Pad #1".."#4" (XInput slot + 1); buttons A B X Y LB RB LT RT
    LS RS Start Back Guide Up Down Left Right, sticks "LS X-" "LS Y+" "RS X+"...; defaults Square=X Cross=A
    Circle=B Triangle=Y, PS = Guide or Start+Back, deadzones 7849 / 8689 (XINPUT_GAMEPAD_*_THUMB_DEADZONE),
    anti-deadzone 13 %, trigger threshold 30.
Why XInput: SDL lists the guests' virtual pads before a real Xbox One / Series pad, so "XInput Controller 1" in
the SDL handler can be a guest. XInput Pad #1 stays the host's pad (plugged in first).
A player block is written only for the players actually in the game (the host + seated guests, never empty seats),
and only when it's still "Null" (RPCS3's default for players 2-7) or missing and RetroDuck never wrote it, or exactly
what RetroDuck wrote. Once you change a block in RPCS3 > Pads (even back to Null), it's yours for good. A block
RetroDuck wrote for a player who isn't in this game is switched back to Null, unless you've changed it.
Player 1 set to Keyboard (the default) is left alone: the host may play on the keyboard.
"""
from __future__ import annotations

import re
from pathlib import Path

from .base import Change, Check, LaunchContext, Plan, norm, sha
from .fairplay import online_file, yaml_set
from .generic import GenericAdapter

BLOCK = """Player {n} Input:
  Handler: XInput
  Device: "XInput Pad #{n}"
  Config:
    Left Stick Left: LS X-
    Left Stick Down: LS Y-
    Left Stick Right: LS X+
    Left Stick Up: LS Y+
    Right Stick Left: RS X-
    Right Stick Down: RS Y-
    Right Stick Right: RS X+
    Right Stick Up: RS Y+
    Start: Start
    Select: Back
    PS Button: "Guide,Start&Back"
    Square: X
    Cross: A
    Circle: B
    Triangle: Y
    Left: Left
    Down: Down
    Right: Right
    Up: Up
    R1: RB
    R2: RT
    R3: RS
    L1: LB
    L2: LT
    L3: LS
    IR Nose: ""
    IR Tail: ""
    IR Left: ""
    IR Right: ""
    Tilt Left: ""
    Tilt Right: ""
    Motion Sensor X:
      Axis: ""
      Mirrored: false
      Shift: 0
    Motion Sensor Y:
      Axis: ""
      Mirrored: false
      Shift: 0
    Motion Sensor Z:
      Axis: ""
      Mirrored: false
      Shift: 0
    Motion Sensor G:
      Axis: ""
      Mirrored: false
      Shift: 0
    Orientation Reset Button: ""
    Orientation Enabled: false
    Pressure Intensity Button: ""
    Pressure Intensity Percent: 50
    Pressure Intensity Toggle Mode: false
    Pressure Intensity Deadzone: 0
    Analog Limiter Button: ""
    Analog Limiter Toggle Mode: false
    Left Stick Multiplier: 100
    Right Stick Multiplier: 100
    Left Stick Deadzone: 7849
    Right Stick Deadzone: 8689
    Left Stick Anti-Deadzone: 4259
    Right Stick Anti-Deadzone: 4259
    Left Trigger Threshold: 30
    Right Trigger Threshold: 30
    Left Pad Squircling Factor: 4000
    Right Pad Squircling Factor: 4000
    Color Value R: 0
    Color Value G: 0
    Color Value B: 20
    Blink LED when battery is below 20%: true
    Use LED as a battery indicator: false
    LED battery indicator brightness: 10
    Player LED enabled: true
    Large Vibration Motor Multiplier: 100
    Small Vibration Motor Multiplier: 100
    Switch Vibration Motors: false
    Vibration Threshold: 63
    Mouse Movement Mode: Relative
    Mouse Deadzone X Axis: 60
    Mouse Deadzone Y Axis: 60
    Mouse Acceleration X Axis: 200
    Mouse Acceleration Y Axis: 250
    Left Stick Lerp Factor: 100
    Right Stick Lerp Factor: 100
    Analog Button Lerp Factor: 100
    Trigger Lerp Factor: 100
    Device Class Type: 0
    Vendor ID: 0
    Product ID: 0
  Buddy Device: ""
"""
HEAD = re.compile(r"^Player (\d) Input:\s*$")
# 🤝 fair play: keys forced in the online config (Emu/system_config.h names and defaults)
LOCKED_YAML = (("Core", "Clocks scale", "100"), ("Video", "Vblank Rate", "60"), ("Video", "Vblank NTSC Fixup", "true"))


def enabled_patches(f: Path) -> int:
    """How many patches patch_config.yml has switched on ("Enabled: true" or the older "<version>: true")."""
    try:
        text = f.read_text(encoding="utf-8", errors="replace") if f.is_file() else ""
    except OSError:
        return 0
    return len(re.findall(r"^\s+[^\s#][^:\n]*:\s*true\s*$", text, re.M))


def blocks(text: str) -> dict:
    """{player number: block text} of a Default.yml (each block runs to the next "Player N Input:")."""
    out, cur, buf = {}, None, []
    for line in text.splitlines(keepends=True):
        m = HEAD.match(line.rstrip("\r\n"))
        if m:
            if cur is not None:
                out[cur] = "".join(buf)
            cur, buf = int(m.group(1)), [line]
        elif cur is not None:
            buf.append(line)
    if cur is not None:
        out[cur] = "".join(buf)
    return out


def handler_of(block: str) -> str:
    m = re.search(r"^  Handler:\s*\"?([^\"\r\n]*)\"?\s*$", block, re.M)
    return m.group(1).strip() if m else ""


def null_block(block: str) -> str:
    """The same block with Handler and Device set to Null: RPCS3 ignores the rest (its default for unused players)."""
    block = re.sub(r"^(  Handler:).*$", r'\1 "Null"', block, count=1, flags=re.M)
    return re.sub(r"^(  Device:).*$", r'\1 "Null"', block, count=1, flags=re.M)


class RPCS3Adapter(GenericAdapter):
    VERSION = 3
    id = "rpcs3"
    systems = ("ps3",)

    def profile(self) -> Path | None:
        exe = self.exe()
        return Path(exe).parent / "config" / "input_configs" / "global" / "Default.yml" if exe else None

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        f = self.profile()
        if f and f.is_file():
            b = blocks(f.read_text(encoding="utf-8", errors="replace")).get(1, "")
            if handler_of(b) == "SDL":
                checks.append(Check("p1pad", "Player 1 controller", "warn",
                    "Player 1 uses the SDL handler. When guests join, SDL lists their virtual Xbox pads first, so "
                    "'Controller 1' can become a guest's pad.",
                    "In RPCS3 > Pads, set Player 1's Handler to XInput and Device to 'XInput Pad #1' (your own pad)."))
        return checks

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        f = self.profile()
        if not f:
            return p
        for n in range(1, ctx.players + 1):
            p.changes.append(Change("key", f"Player {n} Input", f"P{n} -> XInput Pad #{n} (Xbox pad {n})",
                                    path=str(f), key=f"Player {n} Input", value=BLOCK.format(n=n)))
        # Players nobody sits in: a block RetroDuck wrote in an earlier game goes back to Null (yours stay).
        for n in range(ctx.players + 1, 5):
            p.changes.append(Change("key", f"Player {n} Input", f"P{n} -> off (nobody in that seat)",
                                    path=str(f), key=f"Player {n} Input", value=None))
        p.notes.append(f"RPCS3: {ctx.players} player{'s' if ctx.players != 1 else ''}, player n = Xbox pad n (XInput). "
                       "Players you set up yourself in RPCS3 > Pads are kept.")
        return p

    def online_lock(self, ctx: LaunchContext, game=None) -> Plan:
        """🤝 --config (with --no-gui) = "config override" mode (Emu/System.cpp): config.yml and
        custom_configs/config_<TITLEID>.yml aren't read. The online file is the owner's config.yml with the timing
        keys forced, so their renderer/GPU settings still apply. Pads live in input_configs/ and keep working."""
        p = Plan()
        exe = self.exe()
        if not exe:
            return p
        cfg_dir = Path(exe).parent / "config"
        f = cfg_dir / "config.yml"
        try:
            text = f.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n") if f.is_file() else ""
        except OSError:
            text = ""
        for section, key, value in LOCKED_YAML:
            text = yaml_set(text, section, key, value)
        c = online_file("rpcs3-online.yml", text, "Fair play: RPCS3 settings for online play (your config.yml with stock "
                        "clock scale and VBlank; per-game custom configs skipped)")
        p.changes.append(c)
        p.add_arg("--config", c.path, why="Fair play: boot with RetroDuck's online config (no per-game custom configs)")
        on = enabled_patches(cfg_dir / "patch_config.yml")
        if on:
            p.manual.append(f"RPCS3 has {on} game patch{'es' if on != 1 else ''} turned on (60 fps, resolution, cheats...). "
                            "RPCS3 can't switch patches off from the command line: turn them off in Manage > Game Patches "
                            "before playing online, so everyone plays the same game.")
        return p

    def apply_key(self, owner, c: Change):
        path = Path(c.path)
        n = int(c.key.split()[1])
        text = path.open(encoding="utf-8", errors="replace", newline="").read() if path.is_file() else ""
        have = blocks(text).get(n)
        want = c.value
        mine = owner.rec["keys"].get(norm(path), {}).get(c.key)
        ours = bool(mine) and have is not None and sha(have.replace("\r\n", "\n")) == mine
        if want is None:                               # nobody in this seat: undo only what's still exactly ours
            if not ours:
                c.applied = "unchanged" if not mine else "kept-yours"
                return
            want = null_block(have.replace("\r\n", "\n"))
            c.applied = "written"
            if not owner.dry:
                owner.backup(path)
                nl = "\r\n" if "\r\n" in text else "\n"
                self._write(path, text.replace(have, want.replace("\n", nl), 1))
            owner.forget_key(path, c.key)
            return
        if have is not None and have.replace("\r\n", "\n") == want:
            c.applied = "unchanged"
            owner.remember_key(path, c.key, sha(want))
            return
        # Free = still RPCS3's default and never touched by RetroDuck, or exactly what RetroDuck wrote. A block we
        # wrote that you changed afterwards (even back to Null, or deleted) is yours from then on.
        free = ours or (not mine and (have is None or handler_of(have) in ("Null", "")))
        if not free:
            c.applied = "kept-yours"
            return
        c.applied = "written"
        if owner.dry:
            return
        owner.backup(path)
        nl = "\r\n" if "\r\n" in text else "\n"
        body = want.replace("\n", nl)
        if have is not None:
            text = text.replace(have, body, 1)
        else:
            if text and not text.endswith(("\n", "\r\n")):
                text += nl
            text += body
        self._write(path, text)
        owner.remember_key(path, c.key, sha(want))

    @staticmethod
    def _write(path: Path, text: str):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp-retrohub")
        tmp.write_text(text, encoding="utf-8", newline="")
        tmp.replace(path)
