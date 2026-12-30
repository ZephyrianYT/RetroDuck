"""Xenia (Xbox 360): System Link across PCs.

Facts used here (checked 2026-11-19 against the sources, not guides):
  * Mainline Xenia Canary (xenia-canary/xenia-canary) has NO network play: its README only links to the netplay
    fork under "Experimental Netplay". System Link needs AdrianCassar/xenia-canary (branch
    netplay_canary_experimental, release v6.0.0 of 2026-08-01, zip xenia_canary_netplay_windows.zip with
    xenia_canary_netplay.exe; its settings file is xenia-canary-netplay.config.toml).
  * Its settings (src/xenia/kernel/XLiveAPI.cpp, util/network_adapter_manager_win.cc, upnp.cc), section [Live]:
      network_mode       int, default 2: 0 Offline, 1 Systemlink, 2 Xbox Live
      network_interface  string: the Windows adapter GUID (IP_ADAPTER_ADDRESSES.AdapterName, "{...}"); empty or
                         unknown -> Xenia picks one itself
      api_address        Xenia Web Services server (not needed for System Link: without it Xenia stays in LAN mode)
      upnp               default false; bind_interface (for tunnels such as XLink Kai)
  * Every setting is also a command-line flag, and the command-line value wins over the config file without being
    saved into it (src/xenia/base/cvar.h: commandline_value_ first). So RetroDuck passes
    --network_mode=1 --network_interface={GUID} and never edits the owner's config.
  * System Link sessions are found by broadcast on the selected adapter's network: every PC must be on one LAN or one
    layer-2 virtual LAN (Radmin VPN, ZeroTier, Hamachi). Tunnels that don't carry broadcasts don't work.
  * Windows build is portable by default (xenia_main.cc: portable=true on Win32): settings and content/ (saves,
    title updates) live next to the exe.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from .base import Check, Detection, EmulatorAdapter, LaunchContext, Plan, SAFE_IP, WIN
from .generic import GenericAdapter

NETPLAY_EXES = ("xenia_canary_netplay.exe",)
NETPLAY_FOLDERS = ("xenia-netplay", "xenia_netplay", "xenia")
SYSTEMLINK = 1


def adapter_guid(ip: str) -> dict:
    """The Windows network adapter that has this IPv4 address: {guid, name} or {} (never raises)."""
    if not WIN or not SAFE_IP.match(ip or ""):
        return {}
    ps = ("$a = Get-NetIPAddress -AddressFamily IPv4 -IPAddress '%s' -ErrorAction Stop | Select-Object -First 1; "
          "$n = Get-NetAdapter -InterfaceIndex $a.InterfaceIndex -IncludeHidden -ErrorAction Stop; "
          "@{ guid = [string]$n.InterfaceGuid; name = [string]$n.Name } | ConvertTo-Json -Compress") % ip
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True,
                           timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        d = json.loads(r.stdout.strip() or "{}")
        guid = str(d.get("guid") or "")
        if guid and not guid.startswith("{"):
            guid = "{" + guid + "}"
        return {"guid": guid.upper(), "name": str(d.get("name") or "")} if guid else {}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}


class XeniaAdapter(GenericAdapter):
    VERSION = 1
    id = "xenia"
    systems = ("xbox360",)

    def netplay_exe(self) -> Path | None:
        link = self.entry.get("link") or {}
        names = {n.lower() for n in link.get("win") or NETPLAY_EXES}
        for folder in link.get("folders") or NETPLAY_FOLDERS:
            base = self.emu_dir / folder
            for p in (base, *(sorted(x for x in base.iterdir() if x.is_dir()) if base.is_dir() else [])):
                try:
                    hit = next((x for x in p.iterdir() if x.is_file() and x.name.lower() in names), None)
                except OSError:
                    hit = None
                if hit:
                    return hit
        return None

    def detect(self, game=None) -> Detection:
        d = super().detect(game)
        nx = self.netplay_exe()
        if not d.installed and nx:
            return Detection(True, str(nx))
        return d

    def preflight(self, game=None) -> list:
        checks = super().preflight(game)
        nx = self.netplay_exe()
        checks.append(Check("netplay", "System Link build (Xenia Canary netplay)", "ok" if nx else "warn",
                            str(nx) if nx else "Not installed. Streamed lobbies don't need it; System Link rooms do.",
                            "" if nx else "Get xenia_canary_netplay_windows.zip from github.com/AdrianCassar/xenia-canary/releases "
                                          "and put xenia_canary_netplay.exe in emulators/xenia/ (it shares saves and title updates "
                                          "with the normal Xenia there)."))
        return checks

    def provision_controllers(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        p.notes.append("Xenia reads Xbox 360 pads natively: player n = XInput pad n-1 (the host's pad, then the guests' virtual pads).")
        return p

    def provision_network(self, ctx: LaunchContext, game=None) -> Plan:
        p = Plan()
        if ctx.mode != "link":
            p.notes.append("Streamed lobby: guests play through the host's stream, so no network setup is needed.")
            return p
        p.add_arg(f"--network_mode={SYSTEMLINK}", why="System Link for this run only (the config file isn't changed)")
        a = adapter_guid(ctx.lan_ip) if ctx.lan_ip else {}
        if a.get("guid"):
            p.add_arg(f"--network_interface={a['guid']}", why=f"Use the network adapter '{a['name']}' ({ctx.lan_ip}) for System Link")
        else:
            p.manual.append(f"Couldn't find the network adapter for {ctx.lan_ip or 'this PC'}: if no sessions show up, pick it in "
                            "Xenia under Netplay > Settings > Network Interface (before starting the game).")
        p.manual.append("Allow Xenia through Windows Firewall (private networks) when Windows asks, or other PCs won't see the session.")
        return p

    def online_lock(self, ctx: LaunchContext, game=None) -> Plan:
        """🤝 Both cvars exist in Canary and in the netplay fork (patch_db.cc, plugin_loader.cc); the command-line
        value wins over xenia-canary(-netplay).config.toml and isn't saved, so patches/*.patch.toml (60 fps,
        FOV, cheats) and plugins/<title id>/ trainers never load for this run."""
        p = Plan()
        p.add_arg("--apply_patches=false", why="Fair play: no game patches (patches/*.patch.toml) for this run")
        p.add_arg("--allow_plugins=false", why="Fair play: no plugins/trainers for this run")
        return p
