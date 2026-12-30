# Emulator adapters: gap analysis and design

RetroDuck 0.3.7 (internal 1.27.0). Code: `core/runner/adapters/`, called by `apps.py` and the 🧰 pre-flight wizard.

## How native play works (and why that shapes this design)

RetroDuck **streams** native emulators. The host's PC runs the emulator; the host's browser captures its window
and sends it to the guests over WebRTC; guests' controllers come back as **virtual Xbox 360 pads**
(`core/streaming/input_bridge.py`, ViGEmBus), created in seat order before the emulator starts.

So in a normal lobby, guests need **no emulator, ROM, BIOS, port forwarding or controller setup**. Everything that
can still go wrong is on the host's PC, and it comes down to three things:

1. The emulator must start straight into the game (and have the files it needs: BIOS, keys, firmware).
2. Player *n* must read **XInput pad *n*-1** (P1 = the host's own pad, P2–P4 = the guests' virtual pads).
3. Nothing may stop the game with a pop-up nobody can click (update checks, "stop emulation?", analytics questions),
   especially when the window is headless (off-screen and only shown in the page).

Per-emulator network settings only matter for the few modes where **every player runs their own copy**: the
VBA-M link cable (`--link`, already automatic), Dolphin GBA netplay (🗡️ button, traversal already automatic) and
a game's own online service (Pretendo, RPCN, Insignia: the 🌐 Online panel).

## 1. Gap analysis: manual steps before 0.3.7

What a host had to do by hand, per emulator, before a lobby worked. "Now" = what 0.3.7 does.

| Emulator | Manual steps before | Now |
|---|---|---|
| **Cemu** (Wii U) | Open Cemu once (first-run window, makes `settings.xml`/`mlc01`); map controller 1 as Wii U GamePad and controllers 2–4 as Pro Controllers on Xbox pads 2–4, in Cemu's input settings; dismiss the update question; `keys.txt` for `.wud/.wux`; Pretendo setup for online games. | Pre-flight checks Cemu 2.x, `settings.xml`, `mlc01`, `keys.txt` (only when the game needs it), VC++ runtime, Pretendo (info only). Writes `controller0-3.xml` (GamePad on XInput 0, Pro on 1–3) **unless you have your own**; turns off `check_update` (only while it's still the default); `-f` fullscreen unless headless. **Open Cemu once** button. |
| **Dolphin** (GC/Wii) | Map GameCube ports 2–4 to Xbox pads 2–4 and set ports 2–4 to "Standard Controller"; answer the analytics question; click away "stop emulation?" (stuck in headless mode); update pop-ups. | Ports 1..*players* = Standard Controller, rest empty, **for this run only** (`-C`); `GCPadNew.ini` port *n* = XInput *n*-1 with deadzones + rumble **unless you have your own**; ConfirmStop off, analytics asked/off, no update track, no panic pop-ups when headless, fullscreen unless headless — all `-C`, never saved. |
| **Dolphin** (Wii) | Wii Remote mapping per game. | **Still manual** (pointer, extensions, sideways play differ per game). Wizard says so. |
| **TeknoParrot** | Set the game's executable in TeknoParrot; switch Input API to XInput so virtual pads work; bind every control in Controller Setup. | Pre-flight checks .NET 4.8, VC++, profile readable, **game executable set and present**, how many controls are bound. Switches Input API to XInput **only while nothing is bound**; hides the cursor where the profile has that field. Binding controls: **still manual** (see below). |
| **PCSX2** | PS2 BIOS; controller 2 mapping; fullscreen. | BIOS check (blocking); `-fullscreen` unless headless. **Adapter `pcsx2.py` (2026-11-23):** XInput source on; P1→Pad1, P2→Pad2 + Pad3 (multitap 1B), P3→Pad4, P4→Pad5 as `XInput-n/…`; multitap port 1 for 3–4 players; bindings only where empty or RetroDuck's; warns when Player 1 is on SDL. |
| **RPCS3** | Firmware; pads. | Firmware check (blocking). **Adapter `rpcs3.py`:** the players in the game (host + seated guests) = XInput handler, "XInput Pad #n", only blocks that are still Null and never set by RetroDuck (or still exactly RetroDuck's); RetroDuck's blocks for empty seats go back to Null; once you edit a block it's yours; Keyboard P1 kept; warns when P1 uses SDL. |
| **Ryujinx / Eden** | `prod.keys`; pads. | `prod.keys` check (blocking). **Ryujinx adapter `ryujinx.py`:** seated guests (Player 2 on) = Pro Controllers on their virtual pads (SDL GUID 0300b9695e0400008e02000000007200, measured), only where a player has no entry that RetroDuck ever set; RetroDuck's entries for empty seats are removed; once you edit or delete an entry it's yours. Eden: exact manual steps in the wizard. |
| **xemu** | MCPX boot ROM, BIOS, HDD image. | Setup check (blocking). Pads: xemu maps XInput pads by default. |
| **Xenia, Azahar, melonDS, PPSSPP, Flycast, Project64, VBA-M** | Varies. | Program + VC++ checks; controller setup listed as a manual step. |
| **Browser consoles** (NES…PS1, N64 via EmulatorJS) | None: controls and cores are in the page. | Unchanged (zero-config already). RetroArch itself is not integrated as a native emulator. |

## 2. The interface

`core/runner/adapters/base.py`, Python (the launcher is Python, standard library only):

```python
class EmulatorAdapter:
    VERSION = 1                                    # bump -> existing installs are provisioned again
    def detect(self, game=None) -> Detection       # exe, data dir, version, first_boot_done
    def preflight(self, game=None) -> list[Check]  # ok | warn | missing | manual, blocking flag, fix text
    def first_boot_command(self) -> list[str]      # emulator with no game, for its own first-run window
    def apply_baseline_qol(self, ctx, game=None) -> Plan
    def provision_controllers(self, ctx, game=None) -> Plan   # ctx.players seats -> XInput 0..n-1
    def provision_network(self, ctx, game=None) -> Plan       # only does something in ctx.mode == "link"
    def build_launch_command(self, game, ctx)      # apps.build_command + Plan.args (adapter args go first)
```

A `Plan` holds launch arguments, file/key `Change`s and notes/manual steps. Nothing is written until
`apply()`, so the wizard can show exactly what will change (`apps.py provision --dry-run`).

**Rules for an emulator's own files** (`Owner` in base.py):
- Prefer command-line settings (nothing saved, nothing to undo).
- A whole file is written only if it doesn't exist, or RetroDuck wrote it and it is unchanged since (sha-256 in
  `emulators/provision.json`). Your own profiles are never replaced.
- A single setting is changed only while it still has the emulator's default or RetroDuck's value.
- Replaced files go to `backup/provision-<date>/` first.

**State** (`emulators/provision.json`, kept by the updater, never shipped): per emulator
`first_run_completed`, `provisioned_version`, `provisioned_at`, file hashes and setting values RetroDuck wrote.

**Commands:** `apps.py preflight|provision|first-boot --app ID | --system SYS [--game PATH] [--players N] [--headless]`;
`apps.py run ... --players N` provisions right before the emulator starts (a failure is reported and the
emulator starts as installed). Server: `GET /api/native/preflight`, `POST /api/native/setup {action}` (owner, this PC).

**Adding an emulator:** subclass `EmulatorAdapter` (start from `generic.py`), register it in `ADAPTERS`, and only
use config keys/files you have checked against the emulator's source or a real config file (note them in the
module docstring, as `cemu.py` and `dolphin.py` do). A user-added emulator can use a built-in adapter with
`"adapter": "cemu"` in `emulators/apps.json`.

## 3. Parts of the original request that were not built, and why

- **`retrohub://join/<lobby>` protocol handler.** Invites are already one-click https links (`PUBLIC_URL`) that open
  the lobby in any browser on any device with nothing installed. A custom URL scheme would need a registry entry
  on every guest PC, and would let any web page start an emulator on that PC. Not worth that risk for no gain.
- **Tailscale / UPnP / port forwarding per emulator.** Streamed lobbies go through WebRTC (+TURN) already; the
  emulator never talks to the network. Own-copy modes use the emulator's own relay (Dolphin traversal) or the
  hub's link session.
- **Title / patch hash matching on invite.** Guests in a streamed lobby don't need the game. For own-copy link
  modes, Dolphin NetPlay checks it itself; a hub-side check is a possible follow-up.
- **Controller profiles 4–7 for Cemu.** XInput has four pads, and the input bridge makes at most three guest pads.
- **TeknoParrot button bindings.** The binding XML differs per input API and isn't documented; a wrong one can
  break a game profile. TeknoParrot's Controller Setup is used once per game instead.
- **DuckStation, Mednafen, MAME (native), RetroArch.** Not in RetroDuck's native catalog: PS1, 16-bit consoles,
  N64 and arcade run in the browser (EmulatorJS) with no setup.

## 4. Known limits

- **No pad on the host:** if the host has no physical controller, the first guest's virtual pad becomes XInput
  pad 1, so that guest plays as P1 (Windows gives virtual pads the lowest free slot).
- The generated mappings use Cemu's and Dolphin's documented XInput names and were checked against Cemu's source
  and the user's own config files, but **not yet in a real game with real pads**.

## 🤝 Fair play lock (online_lock)

When every player runs their own copy (link mode, e.g. Xenia System Link) or the hub starts a game with
`apps.py run --fair`, the adapter's `online_lock()` boots the emulator against RetroDuck's clean baseline for that
run only. Your own settings files are never edited, and controller bindings keep working.

| Emulator | How | What is locked |
|---|---|---|
| PCSX2 | `-gamecfg emulators/.retroduck_online/pcsx2-online.ini` (replaces `gamesettings/*.ini`) | cheats, widescreen + no-interlace patches, patch/cheat lists off; EE cycle rate/skip 0; speed 100 % |
| RPCS3 | `--config emulators/.retroduck_online/rpcs3-online.yml` (skips `config.yml` and `custom_configs/`) | your config.yml with Clocks scale 100, Vblank Rate 60, NTSC fixup on |
| Flycast | `-config section:key=value` (never saved) | no auto load/save state, no widescreen hacks |
| Xenia | `--apply_patches=false --allow_plugins=false` | `patches/*.patch.toml` and plugins/trainers |

Not lockable from the command line, so RetroDuck tells you instead: RPCS3 patches switched on in Manage > Game
Patches, Flycast per-game settings (they win over `-config`) and Flycast's Cheats menu.
System Link refuses a peer whose RetroDuck has a different lock version (`FAIR_PLAY` in core/library/x360id.mjs =
`VERSION` in core/runner/adapters/fairplay.py). This keeps honest players on the same game; it isn't anti-cheat.
