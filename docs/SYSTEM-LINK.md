# Xbox 360 System Link rooms

Play an Xbox 360 game's own **System Link** mode across 2–4 PCs, each running its own RetroDuck and its own
Xenia with its own copy of the game. RetroDuck arranges the room, checks that everyone has the same game, and starts
Xenia on every PC set up for the shared network. The games then find each other by themselves.

This is different from RetroDuck's normal play, where one PC runs the emulator and streams it to everyone. Streaming
already gives split-screen games 2–4 players. A System Link room is for games where each player needs their own
console and screen (Halo 3, Gears of War, racing games with System Link, ...).

## What each player needs

- Their own RetroDuck, signed in as the owner, on the PC that will run the game.
- **Xenia Canary netplay build:** `xenia_canary_netplay.exe` from
  [AdrianCassar/xenia-canary releases](https://github.com/AdrianCassar/xenia-canary/releases)
  (`xenia_canary_netplay_windows.zip`), put in `emulators/xenia/` next to the normal Xenia (they share saves and
  title updates) or in `emulators/xenia-netplay/`. Normal Xenia Canary has no network play.
- Their own copy of the game in the Xbox 360 library (`.iso`, `.xex`). Same title ID at least; ideally the same
  release, build and title update.
- All PCs on **one network that carries broadcasts**: the same LAN, or one virtual LAN such as Radmin VPN, ZeroTier or
  Hamachi. Tailscale does **not** carry broadcasts, so games can't find each other over it (the hub marks it).
- Windows Firewall: allow Xenia on private networks when Windows asks.

## How a room works

1. **Host:** *Lobbies → Xbox 360 System Link*: pick the game and the network, press **Host room**.
2. **Others:** press **Join room** on it under *Other hubs nearby* (same LAN), or type the host hub's address
   (`26.10.0.5:8080`) under **Join by address** (virtual LANs often don't carry the hub's LAN beacon). Their hub finds
   its own copy of the game by title ID and takes a seat (P2–P4).
3. Everyone presses **Ready**. Each row shows the player's network address, the game's identity and a match badge:
   - ✔ match: same title ID, media ID (release), version and title update
   - ⚠ differs: same game, different release/build/title update. They may not see each other or may desync, so
     **Start** asks first.
   - ✖ different game: refused (System Link only finds sessions of the same title).
4. The host presses **Start** (2–4 ready hubs; hubs that aren't ready are left out). Every ready hub starts its Xenia with
   `--network_mode=1 --network_interface={adapter}`, the adapter that has the address it uses on the shared network.
   These are command-line settings for this run only; Xenia's config file isn't changed.
5. **In the game:** P1 (the room's host) opens the game's System Link menu and creates a game; the others join it from
   their System Link menu. Xenia has no way to create or join a session from outside the game.

**Open Xenia again** restarts this PC's Xenia if it was closed. **Leave room** / **Close room** stops this PC's Xenia.

## Verified facts (2026-11-19, from source code, not guides)

| Claim | Status |
| --- | --- |
| Xenia Canary has System Link | Only the **netplay fork** (AdrianCassar/xenia-canary, `netplay_canary_experimental`, v6.0.0 of 2026-08-01). Mainline Canary's README only links to it. |
| Config keys | `[Live]` `network_mode` (0 Offline, 1 Systemlink, 2 Xbox Live; default 2), `network_interface` (Windows adapter GUID), `api_address`, `upnp` (default off), `bind_interface` (for tunnels like XLink Kai). Config file `xenia-canary-netplay.config.toml`. |
| Command line wins over the config file and isn't saved | Yes (`src/xenia/base/cvar.h`: command-line value first). |
| System Link needs a Xenia Web Services server | No. In mode 1 Xenia only sends a heartbeat to `api_address` and stays in LAN mode when it can't reach it. |
| Sessions are found by broadcast | Yes (fork wiki: "only discoverable on the same LAN network as host"). |
| "~30 ms System Link latency ceiling" | A **retail console** limit (Team XLink wiki; RGH consoles patch it out). Xenia answers the games' QoS probes with a fixed 10 ms (`xam_net.cc`), so Xenia never applies it. High real latency can still cause lag or desyncs (the fork wiki warns about it), so a LAN or a nearby virtual LAN is best. |
| XLink Kai | Supports the netplay fork (build 263+), experimental, uses `bind_interface`. Not used by RetroDuck (RetroDuck uses a plain LAN/virtual LAN). |
| RetroDuck "is a Godot desktop frontend" | Wrong: RetroDuck is a Node server + browser app + Python runner. |

## Code

- `core/library/x360id.mjs`: game identity from ISO (XDVDFS → `default.xex` → XEX2 execution info), `.xex`, or STFS
  packages; installed title updates from Xenia's `content/<profile>/<TITLEID>/000B0000/`.
- `core/net/syslink.mjs`: the room (seats, ready, start rule, identity match, LAN beacon entry).
- `core/net/syslink-routes.mjs`: owner routes `/api/syslink*`, hub-to-hub routes `/api/syslink/peer/*` (only from a
  private address or one inside a subnet of this PC's own adapters, no proxy headers, rate-limited), member poll (2 s).
- `core/runner/adapters/xenia.py`: finds the netplay build, turns the address into the adapter GUID, adds the
  System Link arguments. `core/runner/catalog.json` → `xenia.link` names the netplay exe.
- `public/syslink.js`: the panel.

## Not tested yet

Tested on one PC with two test hubs, real Xbox 360 game files (identity) and a stand-in for `xenia_canary_netplay.exe`
that records its arguments. **Not tested:** the real Xenia netplay build, a real System Link game between two PCs, a
virtual LAN (Radmin/ZeroTier), joining from the LAN beacon list across two PCs, title-update detection with real TUs.

## 🤝 Fair play lock (2026-11-26)

Every System Link launch adds `--apply_patches=false --allow_plugins=false`, so nobody joins with a 60 fps patch,
FOV mod or trainer from `patches/` or `plugins/`. A hub with a different lock version (an older RetroDuck) can't take
a seat: update RetroDuck on both PCs. Details: docs/EMULATOR-ADAPTERS.md.
