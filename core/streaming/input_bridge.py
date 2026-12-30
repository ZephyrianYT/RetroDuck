#!/usr/bin/env python3
"""RetroDuck input bridge: guest controllers -> local input for native emulators.

Started by the hub server (core/streaming/native.mjs) while a native game (PCSX2, Dolphin, RPCS3, Xenia, Cemu)
is hosted. It reads fixed-size binary frames from stdin and turns each online seat into local input:

  gamepad   one virtual Xbox 360 controller per seat (full analog).
            Windows: vgamepad + ViGEmBus driver (pip install vgamepad). Linux: python-evdev + /dev/uinput.
  keyboard  Windows only, no installs: each seat (P2, P3, P4) gets its own set of keys, pressed with the
            system's SendInput. Sticks become 8-way digital. Keys are sent ONLY while the focused window
            belongs to the app RetroDuck started (its container, see apps.py), or with no container to a
            program inside the emulators folder, so guests can never type into anything else.
            Layout: emulators/KEYBOARD.md (python input_bridge.py --keymap prints it).
  auto      gamepad when it works, else keyboard (default).

Frame: [u8 slot][u8 version=1][24 x u16 little-endian], values in the hub's RetroPad numbering:
  0 B, 1 Y, 2 Select, 3 Start, 4 Up, 5 Down, 6 Left, 7 Right, 8 A, 9 X, 10 L, 11 R, 12 L2, 13 R2, 14 L3, 15 R3,
  16-19 left stick right/left/down/up, 20-23 right stick right/left/down/up (0..32767). Buttons are 0/1.
RetroPad is the SNES layout (B bottom, A right, Y left, X top), which maps onto Xbox positions:
  B->A, A->B, Y->X, X->Y.

  python input_bridge.py --check [--mode M] [--emu-dir D]   print {"ok": ..., "mode": ...} and exit
  python input_bridge.py --slots 1,2,3 [--mode M] [--emu-dir D]
  python input_bridge.py --keymap                            print the keyboard layout (Markdown)
"""
import argparse
import json
import os
import re
import struct
import sys
import threading
import time

FRAME = 2 + 24 * 2
UNPACK = struct.Struct("<BB24H").unpack
MAX = 32767
HALF = MAX // 2
ID_NAMES = ["B / Cross (bottom)", "Y / Square (left)", "Select / Back", "Start", "D-pad up", "D-pad down", "D-pad left",
            "D-pad right", "A / Circle (right)", "X / Triangle (top)", "L / L1 / LB", "R / R1 / RB", "L2 / ZL / LT",
            "R2 / ZR / RT", "L3 (left stick click)", "R3 (right stick click)", "Left stick right", "Left stick left",
            "Left stick down", "Left stick up", "Right stick right", "Right stick left", "Right stick down",
            "Right stick up"]


def trig(x):
    """L2/R2: 1 = pressed (digital), 2..32767 = how far (analog, wheel pedals) -> 0..255."""
    if x <= 0:
        return 0
    return 255 if x == 1 else max(0, min(255, round(x * 255 / 32767)))


def axis(pos, neg):
    """Two half-axes (0..32767 each) -> one signed axis."""
    return max(-32768, min(32767, int(pos) - int(neg)))


# ------------------------------------------------------------------ gamepad: Windows (vgamepad / ViGEmBus)
class WindowsPads:
    name = "virtual Xbox 360 controllers (ViGEmBus)"
    mode = "gamepad"

    def __init__(self):
        import vgamepad as vg  # raises if the package or the ViGEmBus driver is missing
        self.vg = vg
        B = vg.XUSB_BUTTON
        self.buttons = {
            0: B.XUSB_GAMEPAD_A, 8: B.XUSB_GAMEPAD_B, 1: B.XUSB_GAMEPAD_X, 9: B.XUSB_GAMEPAD_Y,
            2: B.XUSB_GAMEPAD_BACK, 3: B.XUSB_GAMEPAD_START,
            4: B.XUSB_GAMEPAD_DPAD_UP, 5: B.XUSB_GAMEPAD_DPAD_DOWN, 6: B.XUSB_GAMEPAD_DPAD_LEFT, 7: B.XUSB_GAMEPAD_DPAD_RIGHT,
            10: B.XUSB_GAMEPAD_LEFT_SHOULDER, 11: B.XUSB_GAMEPAD_RIGHT_SHOULDER,
            14: B.XUSB_GAMEPAD_LEFT_THUMB, 15: B.XUSB_GAMEPAD_RIGHT_THUMB,
        }

    def create(self, slot):
        return self.vg.VX360Gamepad()

    def apply(self, pad, v):
        for i, btn in self.buttons.items():
            (pad.press_button if v[i] else pad.release_button)(button=btn)
        pad.left_trigger(value=trig(v[12]))
        pad.right_trigger(value=trig(v[13]))
        # XInput: +Y is up
        pad.left_joystick(x_value=axis(v[16], v[17]), y_value=axis(v[19], v[18]))
        pad.right_joystick(x_value=axis(v[20], v[21]), y_value=axis(v[23], v[22]))
        pad.update()

    def destroy(self, pad):
        try:
            pad.reset()
            pad.update()
        except Exception:
            pass
        del pad


# ------------------------------------------------------------------ gamepad: Linux (python-evdev / uinput)
class LinuxPads:
    name = "virtual gamepads (uinput)"
    mode = "gamepad"

    def __init__(self):
        from evdev import AbsInfo, UInput, ecodes as e  # raises if python-evdev is missing
        self.UInput, self.e = UInput, e
        self.buttons = {
            0: e.BTN_SOUTH, 8: e.BTN_EAST, 1: e.BTN_WEST, 9: e.BTN_NORTH, 2: e.BTN_SELECT, 3: e.BTN_START,
            10: e.BTN_TL, 11: e.BTN_TR, 14: e.BTN_THUMBL, 15: e.BTN_THUMBR,
        }
        stick = AbsInfo(value=0, min=-32768, max=32767, fuzz=16, flat=128, resolution=0)
        trig = AbsInfo(value=0, min=0, max=255, fuzz=0, flat=0, resolution=0)
        hat = AbsInfo(value=0, min=-1, max=1, fuzz=0, flat=0, resolution=0)
        self.caps = {
            e.EV_KEY: list(self.buttons.values()) + [e.BTN_MODE],
            e.EV_ABS: [(e.ABS_X, stick), (e.ABS_Y, stick), (e.ABS_RX, stick), (e.ABS_RY, stick),
                       (e.ABS_Z, trig), (e.ABS_RZ, trig), (e.ABS_HAT0X, hat), (e.ABS_HAT0Y, hat)],
        }
        # Fail now (not on the first guest) when /dev/uinput isn't writable.
        self.destroy(self.create(-1))

    def create(self, slot):
        # Xbox 360 ids so SDL-based emulators pick a sensible default mapping.
        return self.UInput(self.caps, name=f"RetroDuck Virtual Pad {slot + 1}", vendor=0x045E, product=0x028E, version=0x110)

    def apply(self, ui, v):
        e = self.e
        for i, code in self.buttons.items():
            ui.write(e.EV_KEY, code, 1 if v[i] else 0)
        ui.write(e.EV_ABS, e.ABS_Z, trig(v[12]))
        ui.write(e.EV_ABS, e.ABS_RZ, trig(v[13]))
        ui.write(e.EV_ABS, e.ABS_HAT0X, (1 if v[7] else 0) - (1 if v[6] else 0))
        ui.write(e.EV_ABS, e.ABS_HAT0Y, (1 if v[5] else 0) - (1 if v[4] else 0))
        # evdev: +Y is down
        ui.write(e.EV_ABS, e.ABS_X, axis(v[16], v[17]))
        ui.write(e.EV_ABS, e.ABS_Y, axis(v[18], v[19]))
        ui.write(e.EV_ABS, e.ABS_RX, axis(v[20], v[21]))
        ui.write(e.EV_ABS, e.ABS_RY, axis(v[22], v[23]))
        ui.syn()

    def destroy(self, ui):
        try:
            ui.close()
        except Exception:
            pass


# ------------------------------------------------------------------ keyboard: Windows SendInput (no installs)
# Keys are sent as hardware scan codes (set 1), which DirectInput, Raw Input, SDL and Qt all read, independent
# of the keyboard language. F-keys, Esc, Tab, Space, Enter, Backspace and modifiers are never used: emulators
# keep their hotkeys there. Order of each list = hub ids 0..23 (see ID_NAMES).
def _k(name, scan, ext=False):
    return (name, scan, ext)


KEYMAP = {
    1: [  # P2: letters
        _k("K", 0x25), _k("J", 0x24), _k("V", 0x2F), _k("B", 0x30), _k("T", 0x14), _k("G", 0x22), _k("F", 0x21),
        _k("H", 0x23), _k("L", 0x26), _k("I", 0x17), _k("Q", 0x10), _k("E", 0x12), _k("Z", 0x2C), _k("C", 0x2E),
        _k("X", 0x2D), _k("M", 0x32), _k("D", 0x20), _k("A", 0x1E), _k("S", 0x1F), _k("W", 0x11), _k("O", 0x18),
        _k("Y", 0x15), _k("N", 0x31), _k("U", 0x16)],
    2: [  # P3: number row and punctuation
        _k("'", 0x28), _k(";", 0x27), _k("P", 0x19), _k("R", 0x13), _k("5", 0x06), _k("6", 0x07), _k("4", 0x05),
        _k("7", 0x08), _k("\\", 0x2B), _k("]", 0x1B), _k("1", 0x02), _k("0", 0x0B), _k("2", 0x03), _k("9", 0x0A),
        _k("`", 0x29), _k("Numpad *", 0x37), _k("/", 0x35), _k(",", 0x33), _k(".", 0x34), _k("[", 0x1A), _k("=", 0x0D),
        _k("3", 0x04), _k("8", 0x09), _k("-", 0x0C)],
    3: [  # P4: numpad, arrows and the navigation block (keep Num Lock ON)
        _k("Numpad 2", 0x50), _k("Numpad 4", 0x4B), _k("Numpad -", 0x4A), _k("Numpad +", 0x4E), _k("Up", 0x48, True),
        _k("Down", 0x50, True), _k("Left", 0x4B, True), _k("Right", 0x4D, True), _k("Numpad 6", 0x4D),
        _k("Numpad 8", 0x48), _k("Numpad 7", 0x47), _k("Numpad 9", 0x49), _k("Numpad 1", 0x4F), _k("Numpad 3", 0x51),
        _k("Numpad 0", 0x52), _k("Numpad .", 0x53), _k("Page Down", 0x51, True), _k("Delete", 0x53, True),
        _k("End", 0x4F, True), _k("Home", 0x47, True), _k("Numpad Enter", 0x1C, True), _k("Numpad /", 0x35, True),
        _k("Numpad 5", 0x4C), _k("Insert", 0x52, True)],
}


def keymap_markdown():
    code = lambda s: f"`` {s} ``" if "`" in s else f"`{s}`"  # noqa: E731
    rows = ["| Button | P2 | P3 | P4 |", "| --- | --- | --- | --- |"]
    for i, n in enumerate(ID_NAMES):
        rows.append(f"| {n} | {code(KEYMAP[1][i][0])} | {code(KEYMAP[2][i][0])} | {code(KEYMAP[3][i][0])} |")
    return "\n".join(rows)


# 🌐 Web page lobbies (--web KEY): every seat presses the same keys most browser games use, and keys only go to a
# browser window whose title holds this lobby's KEY. The lobby page made the key and told only the hub's own game
# pages (same-origin BroadcastChannel), which add "🔑 KEY" to their tab title. Any other site can name itself
# "RetroDuck · ..." but can't know the key, so it never receives guests' keys.
def _web_map():
    up, down, left, right = _k("Up", 0x48, True), _k("Down", 0x50, True), _k("Left", 0x4B, True), _k("Right", 0x4D, True)
    return [_k("Z", 0x2C), _k("C", 0x2E), _k("Left Shift", 0x2A), _k("Enter", 0x1C), up, down, left, right,
            _k("X", 0x2D), _k("Space", 0x39), _k("Q", 0x10), _k("W", 0x11), _k("A", 0x1E), _k("S", 0x1F),
            _k("1", 0x02), _k("2", 0x03), right, left, down, up, _k("L", 0x26), _k("J", 0x24), _k("K", 0x25), _k("I", 0x17)]


WEB_KEYMAP = {s: _web_map() for s in range(4)}
WEB_BROWSERS = {"chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "chromium.exe"}
WEB_KEY_RE = re.compile(r"^[A-Z0-9]{8,16}$")


class KeyboardPads:
    name = "keyboard keys (no driver needed)"
    mode = "keyboard"

    def __init__(self, emu_dir, job="", web=""):
        if sys.platform != "win32":
            raise RuntimeError("Keyboard mode is Windows-only.")
        if web and not WEB_KEY_RE.match(str(web)):
            raise RuntimeError("web page lobby key missing or malformed")
        self.web = str(web or "")
        self.keymap = WEB_KEYMAP if web else KEYMAP
        if not web and not job and (not emu_dir or not os.path.isdir(emu_dir)):
            raise RuntimeError("No app container or emulators folder was given, so there's no window keys may be sent to.")
        self.job = job
        import ctypes
        from ctypes import wintypes
        self.ct, self.wt = ctypes, wintypes
        self.emu_dir = os.path.normcase(os.path.abspath(emu_dir)).rstrip("\\/") + os.sep if emu_dir else None
        u32, k32 = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                        ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

        class MOUSEINPUT(ctypes.Structure):  # only here so the union (and INPUT) has the size Windows expects
            _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                        ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

        class _U(ctypes.Union):
            _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT)]

        class INPUT(ctypes.Structure):
            _fields_ = [("type", wintypes.DWORD), ("u", _U)]

        self.KEYBDINPUT, self.INPUT = KEYBDINPUT, INPUT
        u32.SendInput.argtypes = [wintypes.UINT, ctypes.c_void_p, ctypes.c_int]
        u32.SendInput.restype = wintypes.UINT
        u32.GetForegroundWindow.restype = wintypes.HWND
        u32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
        u32.GetWindow.restype = wintypes.HWND
        u32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u32.GetClassNameW.restype = ctypes.c_int
        u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u32.GetWindowTextW.restype = ctypes.c_int
        u32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        k32.OpenProcess.restype = wintypes.HANDLE
        k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
        k32.CloseHandle.argtypes = [wintypes.HANDLE]
        k32.OpenJobObjectW.restype = wintypes.HANDLE
        k32.OpenJobObjectW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
        k32.IsProcessInJob.argtypes = [wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)]
        self.u32, self.k32 = u32, k32
        self.want = {}            # slot -> values
        self.held = set()         # (scan, ext) currently pressed by us
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.stop = False
        self.thread = None
        self.focus_pid = None     # cache: pid -> is it the hosted app?
        self.focus_ok = False
        self.focus_at = 0.0

    # Foreground window belongs to the hosted app: a process inside RetroDuck's app container (apps.py run),
    # or, when no container name was given, an executable under the emulators folder.
    # Only the emulator's MAIN window: never a dialog it opened (file picker, message box, settings). Guests' keys
    # include letters, digits, \ / . and Numpad Enter, so in a file dialog they could type a path and confirm it.
    # A dialog has the standard dialog class "#32770" or an owner window; either one means no keys.
    def is_dialog(self, hwnd):
        if self.u32.GetWindow(hwnd, 4):  # GW_OWNER: owned pop-ups are dialogs / tool windows
            return True
        buf = self.ct.create_unicode_buffer(64)
        self.u32.GetClassNameW(hwnd, buf, 64)
        return buf.value == "#32770"

    def emulator_focused(self):
        hwnd = self.u32.GetForegroundWindow()
        if not hwnd:
            return False
        now = time.monotonic()
        # Cached per WINDOW (not per program): a dialog of the same emulator gets its own check.
        if hwnd == self.focus_pid and now - self.focus_at < 2:
            return self.focus_ok
        if self.is_dialog(hwnd):
            self.focus_pid, self.focus_ok, self.focus_at = hwnd, False, now
            return False
        pid = self.wt.DWORD()
        self.u32.GetWindowThreadProcessId(hwnd, self.ct.byref(pid))
        ok = False
        h = self.k32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
        if h:
            try:
                if self.web:
                    ok = self.web_page_focused(hwnd, h)
                elif self.job:
                    job = self.k32.OpenJobObjectW(0x0004, False, self.job)  # JOB_OBJECT_QUERY; none = no app running
                    if job:
                        try:
                            inside = self.wt.BOOL()
                            ok = bool(self.k32.IsProcessInJob(h, job, self.ct.byref(inside)) and inside.value)
                        finally:
                            self.k32.CloseHandle(job)
                else:
                    buf = self.ct.create_unicode_buffer(1024)
                    size = self.wt.DWORD(len(buf))
                    if self.k32.QueryFullProcessImageNameW(h, 0, buf, self.ct.byref(size)):
                        ok = os.path.normcase(buf.value).startswith(self.emu_dir)
            finally:
                self.k32.CloseHandle(h)
        self.focus_pid, self.focus_ok, self.focus_at = hwnd, ok, now
        return ok

    def web_page_focused(self, hwnd, h):
        """--web KEY: a browser (by its program file) whose window title holds this lobby's key ("🔑 KEY")."""
        buf = self.ct.create_unicode_buffer(1024)
        size = self.wt.DWORD(len(buf))
        if not self.k32.QueryFullProcessImageNameW(h, 0, buf, self.ct.byref(size)):
            return False
        if os.path.basename(buf.value).lower() not in WEB_BROWSERS:
            return False
        title = self.ct.create_unicode_buffer(512)
        self.u32.GetWindowTextW(hwnd, title, 512)
        return f"\U0001F511 {self.web}" in title.value

    def send(self, keys, up):
        if not keys:
            return
        arr = (self.INPUT * len(keys))()
        for n, (scan, ext) in enumerate(keys):
            arr[n].type = 1  # INPUT_KEYBOARD
            arr[n].u.ki = self.KEYBDINPUT(0, scan, 0x8 | (0x1 if ext else 0) | (0x2 if up else 0), 0, 0)
        self.u32.SendInput(len(keys), arr, self.ct.sizeof(self.INPUT))

    def wanted_keys(self):
        keys = set()
        with self.lock:
            items = list(self.want.items())
        for slot, v in items:
            km = self.keymap.get(slot)
            if not km:
                continue
            for i in range(24):
                on = v[i] > HALF if 16 <= i <= 23 else v[i] > 0
                if on:
                    keys.add(km[i][1:])
        return keys

    def loop(self):
        while not self.stop:
            self.wake.wait(0.05)  # new input wakes it at once; otherwise re-check focus 20x a second
            self.wake.clear()
            want = self.wanted_keys() if self.emulator_focused() else set()
            self.send(sorted(self.held - want), up=True)
            self.send(sorted(want - self.held), up=False)
            self.held = want
        self.send(sorted(self.held), up=True)
        self.held = set()

    def start(self):
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def create(self, slot):
        if slot not in self.keymap:
            raise RuntimeError(f"keyboard mode has keys for P2-P4 only (got P{slot + 1})")
        return slot

    def apply(self, slot, v):
        with self.lock:
            self.want[slot] = v
        self.wake.set()

    def destroy(self, slot):
        with self.lock:
            self.want.pop(slot, None)
        self.wake.set()

    def close(self):
        self.stop = True
        self.wake.set()
        if self.thread:
            self.thread.join(1)


# ------------------------------------------------------------------ backend choice
def backend(mode, emu_dir, job="", web=""):
    errors = []
    if web:          # browser games read the keyboard, not gamepads: always keys
        return KeyboardPads(emu_dir, job, web=web), errors
    if mode in ("auto", "gamepad"):
        try:
            if sys.platform == "win32":
                return WindowsPads(), errors
            if sys.platform.startswith("linux"):
                return LinuxPads(), errors
            raise RuntimeError("virtual gamepads are supported on Windows and Linux only")
        except Exception as err:  # noqa: BLE001
            errors.append(gamepad_hint(err))
            if mode == "gamepad":
                raise RuntimeError(errors[0]) from err
    try:
        return KeyboardPads(emu_dir, job), errors
    except Exception as err:  # noqa: BLE001
        raise RuntimeError("; ".join(errors + [f"keyboard mode unavailable: {err}"])) from err


def gamepad_hint(err):
    if sys.platform == "win32":
        return f"virtual gamepads need vgamepad + the ViGEmBus driver (pip install vgamepad): {err}"
    return f"virtual gamepads need python-evdev and write access to /dev/uinput (pip install evdev): {err}"


def xinput_slots():
    """XInput slots (0-3) with a controller in them right now, or None off Windows / without XInput. Read-only:
    the 4-player check shows whether the host's own Xbox pad holds slot 0 (player 1), as the emulator setups expect."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        dll = None
        for name in ("xinput1_4", "xinput1_3", "xinput9_1_0"):
            try:
                dll = ctypes.WinDLL(name)
                break
            except OSError:
                continue
        if dll is None:
            return None
        state = (ctypes.c_byte * 16)()                  # XINPUT_STATE is 16 bytes
        return [i for i in range(4) if dll.XInputGetState(i, ctypes.byref(state)) == 0]
    except Exception:  # noqa: BLE001
        return None


def check(mode, emu_dir, job=""):
    try:
        b, errors = backend(mode, emu_dir, job)
        print(json.dumps({"ok": True, "backend": b.name, "mode": b.mode, "note": "; ".join(errors), "xinput": xinput_slots()}))
    except Exception as err:  # noqa: BLE001 - reported to the hub as text
        print(json.dumps({"ok": False, "error": str(err)}))


CTRL_VER = 2  # control frame: same size as an input frame, values[0] = 1 plug / 0 unplug this slot


class SeatPads:
    """🪑 The virtual controllers that exist right now: one per OCCUPIED remote seat, never padding. A pad is
    created when a guest sits down (plug) and destroyed as soon as they leave or go back to watching (unplug).
    0 seated guests = 0 virtual controllers. `backend` is any object with create(slot) / apply(pad, v) / destroy(pad)."""

    def __init__(self, backend, allowed=range(4)):
        self.b = backend
        self.allowed = set(allowed)
        self.pads = {}
        self.last = {}

    def plug(self, slot):
        if slot in self.pads or slot not in self.allowed:
            return False
        try:
            self.pads[slot] = self.b.create(slot)
        except Exception as err:  # noqa: BLE001 - e.g. keyboard mode has no keys for this seat
            print(f"seat P{slot + 1}: {err}", file=sys.stderr, flush=True)
            return False
        self.last[slot] = None
        return True

    def unplug(self, slot):
        pad = self.pads.pop(slot, None)
        self.last.pop(slot, None)
        if pad is None:
            return False
        try:
            self.b.apply(pad, [0] * 24)   # let go of everything before the device disappears
        except Exception:  # noqa: BLE001
            pass
        self.b.destroy(pad)
        return True

    def input(self, slot, values):
        if slot not in self.pads:
            return False
        values = [min(MAX, x) for x in values]
        if values == self.last[slot]:
            return False
        self.last[slot] = values
        self.b.apply(self.pads[slot], values)
        return True

    def count(self):
        return len(self.pads)

    def slots(self):
        return sorted(self.pads)

    def close(self):
        for s in list(self.pads):
            self.unplug(s)


def run(slots, mode, emu_dir, stdin=None, job="", web="", out=None, b=None):
    if b is None:
        b, _ = backend(mode, emu_dir, job, web)
    out = out or sys.stdout
    seats = SeatPads(b)
    for s in slots:        # the seats that are occupied right now, in seat order (often none)
        seats.plug(s)
    stdin = stdin or sys.stdin.buffer
    if hasattr(b, "start"):
        b.start()

    def say():
        print(json.dumps({"t": "pads", "slots": seats.slots(), "mode": b.mode}), file=out, flush=True)

    # Tell the hub which pads exist, so it can boot the emulator only after they are plugged in: emulators that
    # don't hot-plug (xemu, melonDS, Dolphin's bindings) only see controllers that were there when they started.
    if b.mode == "gamepad" and slots:
        time.sleep(0.4)  # let the OS finish enumerating the new devices
    say()
    try:
        while True:
            frame = stdin.read(FRAME)
            if not frame or len(frame) < FRAME:
                break  # the hub closed the pipe
            slot, ver, *values = UNPACK(frame)
            if ver == CTRL_VER:
                if (seats.plug(slot) if values[0] else seats.unplug(slot)):
                    if b.mode == "gamepad" and values[0]:
                        time.sleep(0.2)
                    say()
                continue
            if ver == 1:
                seats.input(slot, values)
    finally:
        seats.close()
        if hasattr(b, "close"):
            b.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--keymap", action="store_true")
    ap.add_argument("--slots", default="", help="seats occupied at start (often none); more are plugged in over stdin")
    ap.add_argument("--mode", choices=["auto", "gamepad", "keyboard"], default="auto")
    ap.add_argument("--emu-dir", default="")
    ap.add_argument("--job", default="", help="name of the app container (apps.py run --job); keys only go there")
    ap.add_argument("--web", default="", metavar="KEY", help="web page lobby: the same keys for every seat, only into a browser window whose title holds KEY")
    a = ap.parse_args()
    if a.keymap:
        return print(keymap_markdown())
    if a.check:
        return check(a.mode, a.emu_dir, a.job)
    slots = []
    for s in a.slots.split(","):
        if s.strip().isdigit() and 0 <= int(s) < 4 and int(s) not in slots:
            slots.append(int(s))
    try:
        run(slots, a.mode, a.emu_dir, job=a.job)
    except Exception as err:  # noqa: BLE001
        sys.exit(str(err))


if __name__ == "__main__":
    main()
