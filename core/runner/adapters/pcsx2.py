"""PCSX2 (PlayStation 2): players 1-4 on Xbox pads 1-4 (XInput slots), with the multitap for 3-4 players.

Facts used here (PCSX2/pcsx2 master):
  * Settings: <exe>\\inis\\PCSX2.ini when portable (portable.ini / portable.txt next to the exe), else
    Documents\\PCSX2\\inis\\PCSX2.ini. Keys are written as "Key = Value".
  * pcsx2/SIO/Pad/Pad.cpp GetConfigSection(i) = "Pad{i+1}"; pcsx2/SIO/Sio.cpp sioConvertPortAndSlotToPad(port, slot):
    slot 0 -> port (Pad1 = port 1, Pad2 = port 2); port 1 slots 1-3 -> 2,3,4 (Pad3-Pad5 = multitap 1B-1D);
    port 2 slots 1-3 -> 5,6,7 (Pad6-Pad8 = multitap 2B-2D). Defaults: [Pad] MultitapPort1/2 = false.
  * pcsx2/Input/XInputSource.cpp: device "XInput-<n>" (n = XInput slot 0-3), bindings "XInput-n/<Button>" with
    DPadUp DPadDown DPadLeft DPadRight Start Back LeftStick RightStick LeftShoulder RightShoulder A B X Y Guide,
    axes "XInput-n/+LeftX" "-LeftY" ... "+LeftTrigger", motors "XInput-n/LargeMotor" / "SmallMotor".
    [InputSources] XInput defaults to false (SDL is on).
Why XInput and not SDL: SDL numbers the guests' virtual pads BEFORE a real Xbox One / Series pad (measured with
RetroDuck's own virtual pads), so "SDL-0" can be a guest. XInput slot 0 stays the host's pad that was plugged in
first, and slots 1-3 are the guests' pads in seat order.
Seat -> PCSX2 pad: P1 -> Pad1 (port 1), P2 -> Pad2 (port 2) AND Pad3 (multitap 1B), P3 -> Pad4 (1C), P4 -> Pad5 (1D).
So a 2-player game finds player 2 on port 2, and a multitap game finds players 1-4 on 1A-1D.
"""
from __future__ import annotations

from pathlib import Path

from .base import Change, Check, LaunchContext, Plan, apply_ini_key, documents_dir, ini_get
from .fairplay import VERSION as FAIR_VERSION, online_file
from .generic import GenericAdapter

DS2_BUTTONS = {
    "Up": "DPadUp", "Right": "DPadRight", "Down": "DPadDown", "Left": "DPadLeft",
    "Triangle": "Y", "Circle": "B", "Cross": "A", "Square": "X",
    "Select": "Back", "Start": "Start",
    "L1": "LeftShoulder", "L2": "+LeftTrigger", "R1": "RightShoulder", "R2": "+RightTrigger",
    "L3": "LeftStick", "R3": "RightStick",
    "LUp": "-LeftY", "LRight": "+LeftX", "LDown": "+LeftY", "LLeft": "-LeftX",
    "RUp": "-RightY", "RRight": "+RightX", "RDown": "+RightY", "RLeft": "-RightX",
    "Analog": "Guide", "LargeMotor": "LargeMotor", "SmallMotor": "SmallMotor",
}
# seat index (0 = P1) -> PCSX2 [PadN] sections
SEAT_PADS = {0: ("Pad1",), 1: ("Pad2", "Pad3"), 2: ("Pad4",), 3: ("Pad5",)}


class PCSX2Adapter(GenericAdapter):
    VERSION = 2
    id = "pcsx2"
    systems = ("ps2",)

    def ini(self) -> Path | None:
        exe = self.exe()
        if not exe:
            return None
        exe = Path(exe)
        portable = (exe.parent / "portable.ini").is_file() or (exe.parent / "portable.txt").is_file()
        return (exe.parent if portable else documents_dir() / "PCSX2") / "inis" / "PCSX2.ini"

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        f = self.ini()
        if f and f.is_file():
            p1 = (ini_get(f, "Pad1", "Cross") or "").strip()
            if p1.upper().startswith("SDL-"):
                checks.append(Check("p1pad", "Player 1 controller", "warn",
                    f"Player 1 is bound to {p1.split('/')[0]} (SDL). When guests join, Windows lists their virtual Xbox pads "
                    "first, so SDL-0 can become a guest's controller.",
                    "In PCSX2 > Settings > Controllers > Controller Port 1, press 'Automatic Mapping' and pick 'XInput Controller 0' "
                    "(your own pad), or clear Port 1 and RetroDuck maps it for you."))
        elif f:
            checks.append(Check("firstboot", "First start", "warn", "PCSX2 has no settings file yet.",
                                "Press 'Open PCSX2 once', finish its setup (BIOS), then close it. RetroDuck maps the controllers after that."))
        return checks

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        f = self.ini()
        if not f:
            return p
        path = str(f)
        key = lambda k, v, why, default=None: p.changes.append(Change("key", k, why, path=path, key=k, value=v, default=default))
        key("InputSources/XInput", "true", "Read Xbox pads by XInput slot (pad n = player n)", default="false")
        if ctx.players >= 3:
            key("Pad/MultitapPort1", "true", "Multitap on port 1, for 3-4 players", default="false")
        for seat in range(ctx.players):
            for sec in SEAT_PADS[seat]:
                key(f"{sec}/Type", "DualShock2", f"{sec}: DualShock 2", default="DualShock2")
                for btn, src in DS2_BUTTONS.items():
                    key(f"{sec}/{btn}", f"XInput-{seat}/{src}", f"P{seat + 1} -> {sec} {btn}")
        p.notes.append("PCSX2: player n = Xbox pad n (XInput). Player 2 is on port 2 and on multitap slot 1B, so it works "
                       "in 2-player games and in multitap games.")
        p.manual.append("PCSX2: some 3-4 player games want the multitap in port 2 instead. If a game only sees two players, "
                        "turn on 'Multitap on Port 2' in Settings > Controllers for that game.")
        return p

    def online_lock(self, ctx: LaunchContext, game=None) -> Plan:
        """🤝 -gamecfg replaces the per-game settings file (VMManager::GetGameSettingsPath), so a player's
        gamesettings/*.ini cheats and patches can't load. Controller bindings live in PCSX2.ini and keep working."""
        p = Plan()
        c = online_file("pcsx2-online.ini", ONLINE_INI, "Fair play: PCSX2 game settings for online play (cheats, "
                        "widescreen/no-interlace patches off, stock EE cycle rate/skip and speed)")
        p.changes.append(c)
        p.add_arg("-gamecfg", c.path, why="Fair play: use RetroDuck's online game settings instead of gamesettings/*.ini")
        return p

    def apply_key(self, owner, c: Change):
        apply_ini_key(owner, c, " = ")


# The per-game layer RetroDuck boots against online. [Patches]/[Cheats] Enable name a patch that doesn't exist:
# an empty list would fall through to the lists in PCSX2.ini (LayeredSettingsInterface::GetStringList).
ONLINE_INI = f"""; Written by RetroDuck for fair online play (fair play lock v{FAIR_VERSION}). Rewritten before every online launch.
[EmuCore]
EnableCheats = false
EnableWideScreenPatches = false
EnableNoInterlacingPatches = false
EnablePatches = true

[EmuCore/Speedhacks]
EECycleRate = 0
EECycleSkip = 0

[Framerate]
NominalScalar = 1

[Patches]
Enable = RetroDuck fair play (none)

[Cheats]
Enable = RetroDuck fair play (none)
"""
