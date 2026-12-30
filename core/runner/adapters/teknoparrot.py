"""TeknoParrot (arcade PC games).

The "game" RetroDuck launches is TeknoParrot's own profile, UserProfiles/<Game>.xml (TeknoParrotUi.exe
--profile=<Game>.xml). Schema (checked against TeknoParrot's 379 shipped GameProfiles/*.xml):
  <GameProfile><GamePath/>...<ConfigValues><FieldInformation><CategoryName/><FieldName/><FieldValue/>
  <FieldType/><FieldOptions><string/>...</FieldOptions></FieldInformation>...</ConfigValues>
  <JoystickButtons><JoystickButtons><ButtonName/><InputMapping/>...[DirectInputButton|XInputButton|RawInputButton]
Fields used: General/"Input API" (Dropdown: DirectInput, XInput, sometimes RawInput), Network/Ip, Mask,
Gateway, Dns1, Dhcp, "Network Adapter IP", BroadcastIP (only where a game has them).
Button bindings are NOT generated: their XML differs per input API and TeknoParrot's "Controller Setup" is the
only tool that records them reliably, so the wizard asks for that once per game.
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from .base import Check, Change, Detection, EmulatorAdapter, LaunchContext, Plan, SAFE_IP, WIN, winreg_value


def fields(root):
    out = {}
    for fi in root.iter("FieldInformation"):
        out[(fi.findtext("CategoryName") or "", fi.findtext("FieldName") or "")] = fi
    return out


def bindings_state(root) -> tuple:
    """(buttons listed, buttons bound) in the profile's JoystickButtons."""
    listed = bound = 0
    for jb in root.iter("JoystickButtons"):
        if jb.find("ButtonName") is None:
            continue
        listed += 1
        if any(jb.find(t) is not None and len(jb.find(t)) for t in ("DirectInputButton", "XInputButton", "RawInputButton")):
            bound += 1
    return listed, bound


class TeknoParrotAdapter(EmulatorAdapter):
    VERSION = 1
    id = "teknoparrot"
    systems = ("teknoparrot",)

    def needs_vcredist(self):
        return True

    def detect(self, game=None) -> Detection:
        exe = self.exe(game)
        return Detection(bool(exe), str(exe or ""), str(Path(exe).parent / "UserProfiles") if exe else "")

    def _profile(self, game):
        if not game:
            return None, "No game profile picked."
        try:
            return ET.parse(game), ""
        except (ET.ParseError, OSError) as e:
            return None, f"Can't read {Path(game).name}: {e}"

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        if WIN:
            rel = winreg_value("HKLM", r"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full", "Release")
            ok = isinstance(rel, int) and rel >= 528040
            checks.append(Check("dotnet", ".NET Framework 4.8", "ok" if ok else "missing",
                                "Installed." if ok else "Not found (TeknoParrotUi needs it).",
                                "" if ok else "Install .NET Framework 4.8 from Microsoft (Windows 10 1903+ has it).", blocking=not ok))
        tree, err = self._profile(game)
        if not game:
            return checks
        if tree is None:
            checks.append(Check("profile", "Game profile", "missing", err, "Set the game up again in TeknoParrot.", blocking=True))
            return checks
        root = tree.getroot()
        gp = (root.findtext("GamePath") or "").strip()
        checks.append(Check("gamepath", "Game files", "ok" if gp and Path(gp).is_file() else "missing",
                            gp or "No game folder set in this profile.",
                            "" if gp and Path(gp).is_file() else "Open TeknoParrot, pick the game > Game Settings and set its executable.",
                            blocking=not (gp and Path(gp).is_file())))
        listed, bound = bindings_state(root)
        api = fields(root).get(("General", "Input API"))
        checks.append(Check("controls", "Controls", "ok" if bound else "manual",
                            f"{bound} of {listed} controls bound" + (f" ({api.findtext('FieldValue')})" if api is not None else ""),
                            "" if bound else "Open TeknoParrot > Controller Setup for this game once, press each control on an "
                                             "Xbox pad (players 2+ use the guests' Xbox pads 2-4)."))
        return checks

    def apply_baseline_qol(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        tree, _ = self._profile(game)
        if tree is None:
            return p
        root = tree.getroot()
        f = fields(root)
        api = f.get(("General", "Input API"))
        opts = [s.text for s in api.iter("string")] if api is not None else []
        listed, bound = bindings_state(root)
        # Only switch to XInput while nothing is bound: bindings belong to one input API.
        if api is not None and "XInput" in opts and not bound:
            p.changes.append(Change("key", "Input API", "XInput: guests' virtual Xbox pads work without extra drivers",
                                    path=str(game), key="General|Input API", value="XInput", default=api.findtext("FieldValue")))
        for cat, name, val, why in (("General", "HideCursor", "1", "Hide the mouse cursor in the stream"),
                                    ("General", "Hide Cursor", "1", "Hide the mouse cursor in the stream")):
            fi = f.get((cat, name))
            if fi is not None and (fi.findtext("FieldType") or "") == "Bool":
                p.changes.append(Change("key", name, why, path=str(game), key=f"{cat}|{name}", value=val, default="0"))
        return p

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        p.manual.append("TeknoParrot: bind the controls once per game in TeknoParrot's Controller Setup (RetroDuck can't "
                        "record TeknoParrot bindings). With Input API = XInput, player 2-4 are the guests' Xbox pads 2-4.")
        return p

    def provision_network(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.mode == "stream" or not game:
            p.notes.append("Streamed lobby: every player is on the host's PC, so no cabinet network is needed.")
            return p
        tree, _ = self._profile(game)
        if tree is None:
            return p
        f = fields(tree.getroot())
        if not ctx.lan_ip or not SAFE_IP.match(ctx.lan_ip):
            p.manual.append("Linked cabinets: give this PC's address on the shared network (Tailscale/LAN IP).")
            return p
        for key, val in ((("Network", "Dhcp"), "0"), (("Network", "Ip"), ctx.lan_ip),
                         (("Network", "Network Adapter IP"), ctx.lan_ip), (("General", "Network Adapter IP"), ctx.lan_ip)):
            fi = f.get(key)
            if fi is not None:
                p.changes.append(Change("key", key[1], f"Cabinet network: {key[1]} = {val}", path=str(game),
                                        key=f"{key[0]}|{key[1]}", value=val, default=fi.findtext("FieldValue")))
        if not p.changes:
            p.manual.append("This game has no network fields in its TeknoParrot profile.")
        return p

    def apply_key(self, owner, c: Change):
        path = Path(c.path)
        try:
            tree = ET.parse(path)
        except (ET.ParseError, OSError):
            c.applied = "skipped"
            return
        cat, name = c.key.split("|", 1)
        fi = fields(tree.getroot()).get((cat, name))
        if fi is None or fi.find("FieldValue") is None:
            c.applied = "skipped"
            return
        cur = fi.findtext("FieldValue")
        if (cur or "").strip().lower() == str(c.value).lower():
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
        fi.find("FieldValue").text = str(c.value)
        ET.register_namespace("xsi", "http://www.w3.org/2001/XMLSchema-instance")
        ET.register_namespace("xsd", "http://www.w3.org/2001/XMLSchema")
        tmp = path.with_suffix(".tmp-retrohub")
        tree.write(tmp, encoding="utf-8", xml_declaration=True)
        tmp.replace(path)
        owner.remember_key(path, c.key, c.value)
