"""Cemu (Wii U).

Facts used here, checked against Cemu's source (cemu-project/Cemu, main) and a real Cemu 2.x settings folder:
  * Data folder: "portable" next to Cemu.exe, else the old layout (settings.xml next to the exe), else
    %APPDATA%\\Cemu (apps.cemu_paths, same rule as CemuApp::DeterminePaths).
  * controllerProfiles/controller<N>.xml, root <emulated_controller>, <type> from EmulatedController::type_to_string:
    "Wii U GamePad", "Wii U Pro Controller". <controller><api>XInput</api><uuid>N</uuid> = XInput user index N.
  * XInput buttons: bit i of wButtons = button i (DPAD_UP 0, DOWN 1, LEFT 2, RIGHT 3, START 4, BACK 5, LTHUMB 6,
    RTHUMB 7, LSHOULDER 8, RSHOULDER 9, A 12, B 13, X 14, Y 15). Axes: 38 X+, 39 Y+, 40 RX+, 41 RY+, 42 LT, 43 RT,
    44 X-, 45 Y-, 46 RX-, 47 RY- (read from a working profile). XInput's stick +Y is UP (SDL's is down).
  * VPAD mapping ids 1-24: A B X Y L R ZL ZR Plus Minus Up Down Left Right StickL StickR, L-stick U D L R,
    R-stick U D L R. Pro controller: same up to Minus, then 11 Home, 12-15 D-pad, 16/17 sticks, 18-25 directions.
  * settings.xml <check_update> (default true) = the update question at start. -f = fullscreen, -g = game.
Buttons are mapped by POSITION (Nintendo layout): Wii U A (right) = Xbox B, Wii U B (bottom) = Xbox A, X = Y, Y = X.
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from .base import Check, Change, Detection, EmulatorAdapter, LaunchContext, Plan, WIN

XI = {"up": 0, "down": 1, "left": 2, "right": 3, "start": 4, "back": 5, "lthumb": 6, "rthumb": 7,
      "lb": 8, "rb": 9, "a": 12, "b": 13, "x": 14, "y": 15,
      "lx+": 38, "ly+": 39, "rx+": 40, "ry+": 41, "lt": 42, "rt": 43, "lx-": 44, "ly-": 45, "rx-": 46, "ry-": 47}

# (mapping id, XInput source). ly+ is up on XInput.
VPAD = [(1, "b"), (2, "a"), (3, "y"), (4, "x"), (5, "lb"), (6, "rb"), (7, "lt"), (8, "rt"), (9, "start"), (10, "back"),
        (11, "up"), (12, "down"), (13, "left"), (14, "right"), (15, "lthumb"), (16, "rthumb"),
        (17, "ly+"), (18, "ly-"), (19, "lx-"), (20, "lx+"), (21, "ry+"), (22, "ry-"), (23, "rx-"), (24, "rx+")]
PRO = [(1, "b"), (2, "a"), (3, "y"), (4, "x"), (5, "lb"), (6, "rb"), (7, "lt"), (8, "rt"), (9, "start"), (10, "back"),
       (12, "up"), (13, "down"), (14, "left"), (15, "right"), (16, "lthumb"), (17, "rthumb"),
       (18, "ly+"), (19, "ly-"), (20, "lx-"), (21, "lx+"), (22, "ry+"), (23, "ry-"), (24, "rx-"), (25, "rx+")]


def profile_xml(kind: str, index: int) -> str:
    rows = VPAD if kind == "Wii U GamePad" else PRO
    entries = "".join(f"\t\t\t<entry>\n\t\t\t\t<mapping>{m}</mapping>\n\t\t\t\t<button>{XI[s]}</button>\n\t\t\t</entry>\n" for m, s in rows)
    dz = "".join(f"\t\t<{g}>\n\t\t\t<deadzone>0.15</deadzone>\n\t\t\t<range>1</range>\n\t\t</{g}>\n" for g in ("axis", "rotation", "trigger"))
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<emulated_controller>\n'
            f"\t<type>{kind}</type>\n\t<controller>\n\t\t<api>XInput</api>\n\t\t<uuid>{index}</uuid>\n"
            f"\t\t<display_name>Controller {index + 1}</display_name>\n\t\t<rumble>0.5</rumble>\n{dz}"
            f"\t\t<mappings>\n{entries}\t\t</mappings>\n\t</controller>\n</emulated_controller>\n")


class CemuAdapter(EmulatorAdapter):
    VERSION = 1
    id = "cemu"
    systems = ("wiiu",)

    def __init__(self, *a, cemu_paths=None, pretendo_status=None, **k):
        super().__init__(*a, **k)
        self._paths, self._pretendo = cemu_paths, pretendo_status

    def paths(self):
        exe, data = self._paths() if self._paths else (self.exe(), None)
        return exe, Path(data) if data else None

    def detect(self, game=None) -> Detection:
        exe, data = self.paths()
        if not exe:
            return Detection(False)
        cemu1 = (Path(exe).parent / "cemuhook.dll").is_file() and not (Path(exe).parent / "portable").is_dir() and not (data and data.is_dir())
        return Detection(True, str(exe), str(data or ""), "1.x" if cemu1 else "2.x",
                         first_boot_done=bool(data and (data / "settings.xml").is_file()))

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        exe, data = self.paths()
        if not exe:
            return checks
        d = self.detect()
        if d.version == "1.x":
            checks.append(Check("version", "Cemu version", "warn", "Looks like Cemu 1.x (cemuhook.dll).",
                                "Use Cemu 2.0 or newer (github.com/cemu-project/Cemu/releases): controller profiles and Pretendo need it."))
        keys = [p for p in (data / "keys.txt" if data else None, Path(exe).parent / "keys.txt") if p and p.is_file()]
        enc = game and Path(game).suffix.lower() in (".wud", ".wux")
        checks.append(Check("keys", "Disc keys (keys.txt)", "ok" if keys or not enc else "missing",
                            str(keys[0]) if keys else "Not found (only encrypted .wud/.wux dumps need it).",
                            "" if keys or not enc else "Put the keys.txt from your own Wii U dump next to Cemu.exe or in Cemu's data folder.",
                            blocking=bool(enc and not keys)))
        mlc = (data / "mlc01") if data else None
        if data and (data / "settings.xml").is_file():
            try:
                m = (ET.parse(data / "settings.xml").getroot().findtext("mlc_path") or "").strip()
                mlc = Path(m) if m else mlc
            except (ET.ParseError, OSError):
                pass
        checks.append(Check("mlc01", "Wii U storage (mlc01)", "ok" if mlc and mlc.is_dir() else "warn",
                            str(mlc) if mlc else "-", "" if mlc and mlc.is_dir() else "Cemu makes it on its first start (Open Cemu once)."))
        if self._pretendo:
            try:
                st = self._pretendo()
                checks.append(Check("online", "Online (Pretendo Network)", "ok" if st.get("ready") else "manual",
                                    "Ready." if st.get("ready") else (st.get("problems") or ["Not set up."])[0],
                                    "" if st.get("ready") else "Only for the game's own online modes: 🌐 Online in the hub. Lobbies don't need it."))
            except Exception:  # noqa: BLE001 - informational only
                pass
        return checks

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if not ctx.headless:
            p.add_arg("-f", why="Fullscreen (left off for headless games: the page shows them)")
        _, data = self.paths()
        if data and (data / "settings.xml").is_file():
            p.changes.append(Change("key", "settings.xml check_update", "No update question when Cemu starts",
                                    path=str(data / "settings.xml"), key="check_update", value="false", default="true"))
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        _, data = self.paths()
        if not data:
            return p
        prof = data / "controllerProfiles"
        for i in range(4):
            kind = "Wii U GamePad" if i == 0 else "Wii U Pro Controller"
            p.changes.append(Change("file", f"controller{i}.xml", f"Player {i + 1}: {kind} on Xbox pad {i + 1} (XInput {i})",
                                    path=str(prof / f"controller{i}.xml"), content=profile_xml(kind, i)))
        p.notes.append("Player 1 = Wii U GamePad on the host's first pad; guests P2-P4 = Pro Controllers on their virtual pads. "
                       "Your own controller profiles are kept (RetroDuck only writes ones it made).")
        return p

    def provision_network(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        p.notes.append("Lobby guests play through the stream (no Cemu needed on their side). For a game's own online "
                       "modes, Cemu uses Pretendo Network: 🌐 Online in the hub sets it up.")
        return p

    def apply_key(self, owner, c: Change):
        path = Path(c.path)
        try:
            tree = ET.parse(path)
        except (ET.ParseError, OSError):
            c.applied = "skipped"
            return
        root = tree.getroot()
        el = root.find(c.key)
        cur = el.text if el is not None else None
        if cur is not None and cur.strip().lower() == str(c.value).lower():
            c.applied = "unchanged"
            owner.remember_key(path, c.key, c.value)
            return
        if not owner.key_allowed(path, c.key, cur, c.default):
            c.applied = "kept-yours"
            return
        c.applied = "written"
        if owner.dry:
            return
        owner.backup(path)
        if el is None:
            el = ET.SubElement(root, c.key)
        el.text = str(c.value)
        tmp = path.with_suffix(".tmp-retrohub")
        tree.write(tmp, encoding="utf-8", xml_declaration=True)
        tmp.replace(path)
        owner.remember_key(path, c.key, c.value)
