"""Emulator adapters (see base.py for the interface and the rules for touching emulator files).

get_adapter(eid, entry, ...) returns the dedicated adapter for Cemu, Dolphin, TeknoParrot, Xenia, PCSX2, RPCS3, Ryujinx, shadPS4, Vita3K, EKA2L1 and Flycast, and the
GenericAdapter (pre-flight checks only) for every other emulator, including ones the owner added in apps.json.
A user-added emulator that points at Cemu.exe / Dolphin.exe gets the dedicated adapter through "adapter": "<id>".
"""
from __future__ import annotations

from .base import Check, Detection, EmulatorAdapter, LaunchContext, Plan, State  # noqa: F401
from .cemu import CemuAdapter
from .dolphin import DolphinAdapter
from .generic import GenericAdapter
from .pcsx2 import PCSX2Adapter
from .rpcs3 import RPCS3Adapter
from .ryujinx import RyujinxAdapter
from .shadps4 import ShadPS4Adapter
from .vita3k import Vita3KAdapter
from .eka2l1 import EKA2L1Adapter
from .flycast import FlycastAdapter
from .teknoparrot import TeknoParrotAdapter
from .xenia import XeniaAdapter

ADAPTERS = {"cemu": CemuAdapter, "dolphin": DolphinAdapter, "teknoparrot": TeknoParrotAdapter, "xenia": XeniaAdapter,
            "pcsx2": PCSX2Adapter, "rpcs3": RPCS3Adapter, "ryujinx": RyujinxAdapter,
            "shadps4": ShadPS4Adapter, "vita3k": Vita3KAdapter, "eka2l1": EKA2L1Adapter,
            "flycast": FlycastAdapter}


def get_adapter(eid, entry, find_exe, emu_dir, state, **extra):
    cls = ADAPTERS.get(entry.get("adapter") or eid, GenericAdapter)
    if cls is CemuAdapter:
        return cls(eid, entry, find_exe, emu_dir, state, cemu_paths=extra.get("cemu_paths"), pretendo_status=extra.get("pretendo_status"))
    return cls(eid, entry, find_exe, emu_dir, state)
