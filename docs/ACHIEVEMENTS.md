# RetroAchievements in RetroDuck: what works where, and why

RetroDuck only does what RetroAchievements allows: **unlocks are awarded only by emulators RetroAchievements
approves** (hardcore-compliant clients that identify themselves with their own user agent), and **you sign in
inside that emulator**, which trades your password for a token itself. RetroDuck never asks for, stores or
forwards a RetroAchievements password, never fakes, replays or relays an unlock, and only *reads* your progress
with your own Web API key (kept in your browser).

The same table is in the app (`public/achievements.js`): Host a game shows it under **Console**, library tiles
show 🏆✔ / 🏆⚠ (reason on hover), and the 🏆 panel repeats it in a match.

## Per console

| Console in RetroDuck | Emulator RetroDuck starts | Achievements | Why / how | How RetroAchievements identifies the game |
|---|---|---|---|---|
| PlayStation 2 | PCSX2 | ✔ | Built in. Sign in: Settings > Achievements | disc boot executable (SYSTEM.CNF BOOT2) |
| PSP (PPSSPP) | PPSSPP | ✔ | Built in. Sign in: Settings > Tools > RetroAchievements | PARAMS.SFO + EBOOT.BIN |
| Dreamcast | Flycast | ✔ | Built in. Sign in: Settings > Achievements | disc's first 512 bytes + boot executable |
| Arcade: NAOMI / Atomiswave | Flycast | ✔ | Built in (RA lists Flycast for these) | romset name |
| GameCube | Dolphin | ⚠ | Dolphin 2407-68 or newer; RA asks for *Enable Dual Core* off | apploader + DOL |
| Wii | Dolphin | ⚠ | Dolphin 2603a (2603-81 nightly) or newer; *Enable Dual Core* off | Dolphin checks the disc |
| Nintendo DS (melonDS) | melonDS | ✖ | Desktop melonDS has no RA client. Use RetroArch (melonDS DS core) | header + boot code + icon block |
| Game Boy / GBA (VBA-M link) | VBA-M | ✖ | No RA in VBA-M on its own. Use RAVBA or RetroArch (mGBA, Gambatte) | whole ROM |
| Nintendo 64 (Project64) | Project64 | ✖ / ✔ | Mainline has no RA. Luna's Project64 and RAProject64 do: put one in `emulators/project64` and RetroDuck sees its RA_Integration.dll and shows ✔ (it is still called Project64.exe). Or RetroArch (Mupen64Plus-Next) | ROM in .z64 byte order |
| Nintendo 3DS | Azahar | ✖ | RetroAchievements moved the 3DS to its unsupported consoles | — |
| Wii U, Switch, PS3, Xbox, Xbox 360 | Cemu, Ryujinx / Eden, RPCS3, xemu, Xenia | ✖ | RetroAchievements has no achievements for these consoles | — |
| TeknoParrot, Android, PC games | — | ✖ | Not covered by RetroAchievements | — |
| **Every browser console** (NES, SNES, GB/GBC/GBA, N64, DS, PS1, PSP, Genesis, Master System, Game Gear, 32X, Sega CD, Saturn, PC Engine, Atari, Lynx, Jaguar, Neo Geo Pocket, WonderSwan, Virtual Boy, ColecoVision, Arcade FBNeo) | EmulatorJS | ✖ | EmulatorJS has no RA client: its maintainers marked it "not planned" (EmulatorJS issues #589, #1016). Play the same file in an approved emulator instead (below) | cartridges: whole ROM, NES without iNES header, SNES/PCE without copier header, Lynx/7800 without header; arcade: set name |

**Streamed co-op lobbies:** the emulator runs on the host's PC, so unlocks go to the account signed in there.
Guests watching and playing on the stream don't earn them.

**Hardcore vs casual (softcore):** hardcore (the leaderboard mode) blocks loading save states, rewind, slow motion,
frame advance and cheats. It's your choice, set in the emulator's achievements page. RetroDuck doesn't change it.

## Playing a browser console's games with achievements

RetroDuck can't download emulators for you: get one from its official site and check it like any download.

- **RetroArch** (most consoles, with the cores RA approves): retroarch.com
- **RALibretro, RANes, RASnes9x, RAVBA, RAProject64, RAMeka**: retroachievements.org/download.php
- **DuckStation** (PS1): its official GitHub releases

Then add it for the console whose files it plays:

```
python apps.py add-ra-emulator nes  "D:\Emulators\RANes\RANes.exe"
python apps.py add-ra-emulator snes "D:\Emulators\RetroArch\retroarch.exe" --core snes9x_libretro.dll
```

This makes a native console such as **NES (RetroArch)** (`emulators/apps.json`, with `raOf` = the browser console)
that takes the same files. Restart the hub and pick it under **Console** when hosting a library game. Only
program names of known RetroAchievements clients are accepted (RetroArch, RALibretro, RAProject64, RAVBA,
RASnes9x, RANes, RAMeka, DuckStation). Sign in inside that emulator.

## The emulator's switch (PCSX2, PPSSPP, Dolphin, Flycast)

`core/runner/adapters/achievements.py` reads, never the token or user name, only *on / signed in / hardcore*:

| Emulator | File | Setting |
|---|---|---|
| PCSX2 | `<inis>/PCSX2.ini` (portable: next to the exe; else Documents\PCSX2\inis) | `[Achievements] Enabled = true` |
| PPSSPP | `memstick/PSP/SYSTEM/ppsspp.ini` (Documents\PPSSPP when installed) | `[Achievements] AchievementsEnable = True` |
| Dolphin | `<User>/Config/RetroAchievements.ini` | `[Achievements] Enabled = True` |
| Flycast | `emu.cfg` (next to the exe, else %APPDATA%\flycast) | `[achievements] Enabled = yes` |

**Switch on in …** (Host a game, owner on the hub's PC) or `python apps.py achievements --system ps2 --on`
changes only that line, after a backup to `backup/provision-<date>/<emulator>/`. **Open … to sign in** opens the
emulator with no game so you can sign in there. The pre-flight wizard lists the state as an optional line.

## Is my ROM a recognised dump?

With your Web API key in 🏆, picking a cartridge or arcade game checks its RetroAchievements hash:

- ✔ **Recognised dump**: the emulator will load the set.
- ⚠ **Not a recognised dump**: RetroAchievements doesn't accept this exact file (patched / translated / hacked,
  bad or overdumped, another revision or region, a leftover header). The panel lists the files it does accept
  (`API_GetGameHashes`, with No-Intro / Redump labels) and links the game's *Supported game files* page.
  Patched copies from the 🩹 Patcher are only recognised when RetroAchievements lists that patch.
- Disc games can't be hashed by the hub (that needs the disc data); they're matched by title and the emulator
  checks the disc itself when the game starts.

## Sources (checked 2026-11-20)

- docs.retroachievements.org: *Emulator Support and Issues*, *Unsupported emulators and cores*, *Hardcore
  compliance requirements*, *Game identification*
- github.com/RetroAchievements/RAIntegration, github.com/RetroAchievements/RALibretro
- EmulatorJS issues #589 and #1016
- Emulator sources for the setting names: PCSX2 `Pcsx2Config.cpp`, PPSSPP `Core/Config.cpp`, Dolphin
  `AchievementSettings.cpp`, Flycast `core/cfg/option.cpp`; checked against the installed builds (their programs
  contain the RetroAchievements client; melonDS, Azahar, Project64, VBA-M and mGBA don't).
