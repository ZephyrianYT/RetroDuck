# Native emulators

`python apps.py` (in the hub folder) lists what is found here and adds anything else: emulators installed
elsewhere, emulators not in this list (e.g. a Ryujinx fork), and PC games. It never modifies an emulator.

Drop a **portable build** of each emulator you want into its folder. The hub finds the executable in the
folder itself or one subfolder down, so an unzipped release works as-is. On Windows it also recognises an
emulator by the program's own name (ProductName), so a renamed exe in any folder here is still found.

| Folder     | Emulator | Consoles          | Executable it looks for                       | Library folder names                 |
| ---------- | -------- | ----------------- | --------------------------------------------- | ------------------------------------ |
| `pcsx2/`   | PCSX2    | PlayStation 2     | `pcsx2-qt.exe` / `pcsx2-qt` / `*pcsx2*.AppImage` | `roms/ps2/`                          |
| `dolphin/` | Dolphin  | GameCube, Wii     | `Dolphin.exe` / `dolphin-emu`                 | `roms/gamecube/`, `roms/wii/`        |
| `rpcs3/`   | RPCS3    | PlayStation 3     | `rpcs3.exe` / `rpcs3` / `*rpcs3*.AppImage`    | `roms/ps3/<Game>/PS3_GAME/USRDIR/EBOOT.BIN` |
| `ps4/shadps4/` | shadPS4 | PlayStation 4 | `shadPS4QtLauncher.exe` (official Qt launcher; it downloads `shadPS4.exe` builds, listed in `launcher/versions.json`) | `roms/ps4/<CUSAxxxxx>/eboot.bin` (an installed game folder with `sce_sys/param.sfo`) |
| `vita3k/` | Vita3K | PlayStation Vita | `Vita3K.exe` (vita3k.org). RetroDuck keeps its storage in `vita3k/portable/` | A ux0 folder: `roms/psvita/app/<TITLE ID>/eboot.bin`. The first start of a game installs it into Vita3K (it decrypts NoNpDrm dumps with their `work.bin`), later starts use the title ID. Needs the PS Vita firmware (PSVUPDAT.PUP) and font package (PSP2UPDAT.PUP), installed once in Vita3K. |
| `ngage/` | EKA2L1 | N-Gage | `eka2l1_qt.exe` (github.com/EKA2L1/EKA2L1/releases) | `roms/ngage/<Game>.zip`: a game card dump with the card's `System` folder at the zip's root. Needs an N-Gage device (your own N-Gage / N-Gage QD firmware) installed once in EKA2L1. |
| `xenia/`   | Xenia    | Xbox 360          | `xenia_canary.exe` / `xenia.exe`              | `roms/xbox360/`                      |
| `xenia/` (or `xenia-netplay/`) | Xenia Canary netplay | Xbox 360 System Link rooms | `xenia_canary_netplay.exe` (AdrianCassar/xenia-canary releases) | same Xbox 360 library (hub: **Xbox 360 System Link**, see `docs/SYSTEM-LINK.md`) |
| `cemu/`    | Cemu     | Wii U             | `Cemu.exe` / `cemu` / `*cemu*.AppImage`       | `roms/wiiu/`                         |
| `ryujinx/` | Ryujinx  | Switch            | `Ryujinx.exe` / `ryujinx`                     | `roms/switch/`                       |
| `eden/` (or `citron/`, `sudachi/`) | Eden / Citron / Sudachi | Switch | `eden.exe` / `citron.exe` / `sudachi.exe` | `roms/switch/` |
| `xbox/` (or `xemu/`) | xemu | Xbox            | `xemu.exe`                                    | `roms/xbox/`                         |
| `azahar/` (or `lime3ds/`, `citra/`, `3ds/`) | Azahar | 3DS | `azahar.exe` / `lime3ds.exe` / `citra-qt.exe` | `roms/3ds/`               |
| `melonds/` | melonDS  | Nintendo DS (melonDS) | `melonDS.exe`                             | `roms/melonds/` (`roms/nds/` stays in the browser) |
| `vbam/`    | VBA-M    | GBA link cable    | `visualboyadvance-m.exe`                      | any `.gba` in the library (hub: **GBA link cable**) |
| `flycast/` | Flycast  | Dreamcast         | `flycast.exe`                                 | `roms/dreamcast/`                    |
| `flycast/` | Flycast  | Arcade: NAOMI / NAOMI 2 / Atomiswave | `flycast.exe`              | `roms/naomi/`, `roms/atomiswave/`, and known NAOMI sets (`hotd2.zip`, `mvsc2.zip` ...) in the arcade folder |
| `teknoparrot/` | TeknoParrot | Arcade PC (TeknoParrot) | `TeknoParrotUi.exe`                  | TeknoParrot's own `UserProfiles/` folder (see below) |
| `project64/` (or `pj64/`) | Project64 | Nintendo 64 (Project64) | `Project64.exe` (Windows) | `roms/project64/`, or pick *Nintendo 64 (Project64)* under **Console** for any N64 game (`roms/n64/` stays in the browser) |
| `scrcpy/` and/or `android/` | adb + any Android emulator | Android (APK) | `adb` (scrcpy's zip has it), optional `scrcpy.exe`, optional emulator (see below) | `roms/android/`, `roms/apks/` (`.apk`, `.apks`, `.xapk`) |

Set it up once on the host computer, in the emulator itself: BIOS / firmware / keys, graphics settings,
**windowed mode** (a fullscreen window can't be captured reliably), and controller ports:

Guests' virtual controllers are plugged in before the emulator starts, so emulators that don't hot-plug see them. PS3, PS4 and Switch are the exception: only guests who are seated when the game starts get one (an empty seat's controller would take a player slot), and a guest who joins later gets one when the host presses **Restart**.

- **Port 1** = your own controller (remove any keyboard bindings from it).
- **Ports 2–4**, one of:
  - **Keyboard mode** (default on Windows, nothing to install): bind each port to that seat's keys from
    [`KEYBOARD.md`](KEYBOARD.md). Keys only reach the emulator while its window is focused.
  - **Gamepad mode** (after `pip install -r requirements-native.txt`): "Xbox 360 Controller" devices 2–4.
    RetroDuck creates one virtual pad per online seat, in seat order, while a game is hosted.

Only download emulators from their official sites (pcsx2.net, dolphin-emu.org, rpcs3.net, xenia.jp,
cemu.info, xemu.app, melonds.kuribo64.net, visualboyadvance-m.org, azahar-emu.org, pj64-emu.com, teknoparrot.com).

**N64 ROM hacks bigger than 64 MB** (for example OoT Multiplayer built on the OoT Debug ROM) crash the browser's N64 core:
host them with *Nintendo 64 (Project64)*. Hacks that need a Project64 cheat list (OoT Multiplayer: "4 Swords Codes" or
"OoT 2 Player Codes") need those cheats switched on in Project64's own **Cheats** menu; for browser N64 games, use 🧩 Cheats in the lobby.

**Pretendo Network (Wii U online):** Cemu 2.0+, your Wii U's own `otp.bin` and `seeprom.bin` in Cemu's data folder, and an
`account.dat` for your Pretendo Network ID. Hosting a Wii U game tells you what's missing; **Use Pretendo** selects the
Pretendo network service for Cemu's active account (keeps `settings.xml.bak-retrohub`). Use a different location with `EMULATORS_DIR` in `.env`.

**Arcade: NAOMI / NAOMI 2 / Atomiswave (Flycast):** the same Flycast as Dreamcast. Games are MAME-style sets
(`hotd2.zip`); put Flycast's arcade BIOS files in its `data/` folder: `naomi.zip` (NAOMI), `naomi2.zip` (NAOMI 2),
`awbios.zip` (Atomiswave). GD-ROM games also need their `.chd` in a folder named after the set (`ggxx/gdl-0011.chd`
next to `ggxx.zip`). Well-known NAOMI / Atomiswave sets in the arcade folder are listed under this console by themselves
(the browser's FBNeo can't run them); any other set can be hosted with it by picking it under **Console**.

**RetroArch consoles (ZX Spectrum, Amiga, DOS, WASM-4, TIC-80, MSX, Vectrex, Atari 5200, Watara Supervision, PC-98,
X68000, Pokémon Mini, PC-FX, CD-i, Palm OS):** one RetroArch plays all of them, each with its own libretro core
(`fuse`, `puae`, `dosbox_pure`, `wasm4`, `tic80`, `bluemsx`, `vecx`, `a5200`, `potator`, `np2kai`, `px68k`, `pokemini`,
`mednafen_pcfx`, `same_cdi`, `mu`). Palm OS (Mu core) needs `palmos40-en-m500.rom` in RetroArch's `system/` folder; its core is for non-commercial use only. RetroDuck finds RetroArch by itself, first hit wins: `python apps.py set-retroarch <folder>`,
`RETROARCH_DIR` in `.env`, `emulators/retroarch/`, any Steam library (`steamapps/common/RetroArch`, the Steam copy works),
then `C:\RetroArch-Win64` and `%APPDATA%\RetroArch`. `python apps.py retroarch` shows where it was found and which cores
it has. A console shows ✖ until RetroArch has its core: get it in RetroArch > **Online Updater > Core Downloader** (the
Steam copy only has the cores offered as free DLC on its store page). Some cores need BIOS files in RetroArch's `system/`
folder (Amiga Kickstart, MSX, Atari 5200, PC-98, X68000, CD-i). RetroDuck starts RetroArch windowed with a small
`cache/retroarch-hub.cfg` added on top (`--appendconfig`: windowed, keeps running in the background, pads mapped
automatically, nothing saved back), so your own `retroarch.cfg` is never changed. These consoles only list games from
their own folders (`dos/`, `msx/`, `amiga/`...) or their library folder, never by file type alone: `.exe`, `.bat`, `.rom`
and `.dsk` files elsewhere are left alone.

**Arcade: Sega Model 3 (Supermodel):** put Supermodel (supermodel3.com, Windows build) in `emulators/supermodel/`.
Games are MAME-style sets (`scud.zip`, `vf3.zip`, `daytona2.zip`...) in a `model3/` or `supermodel/` folder (only there:
other arcade zips are left alone). RetroDuck starts it windowed with `-input-system=sdlgamepad`, so guests' virtual
Xbox pads work; set the controls once with `Supermodel.exe -config-inputs`.

**Symbian S60v3 / N-Gage 2.0 (EKA2L1):** `.sis` / `.sisx` installers (in a `symbian/`, `s60/` or `ngage2/` folder, or
anywhere) open the same EKA2L1 as N-Gage with `--install <file>`. Pick an S60v3 phone in EKA2L1 first (install its
firmware there, e.g. a Nokia N95), then start the installed game from EKA2L1's app list; share that window.

**iPhone OS (touchHLE):** put touchHLE (touchhle.org) in `emulators/touchhle/`. It runs a small list of old iPhone OS
2.x/3.x apps and games from their `.ipa`; check its compatibility list first. Guests' pads reach it as controllers
only where the game supports them; most of these games are touch-only (the mouse is the finger).

**OUYA (Android):** OUYA games are Android APKs, so they run through the Android console above (adb + an Android
emulator such as MuMu or BlueStacks). Put them in an `ouya/` folder (or set the OUYA library folder) and they list as
*OUYA (Android)*. Most need the **OUYA Framework** installed on the emulator once (your own copy of its APK; RetroDuck
warns when it's missing but never installs it). OUYA's store servers are gone: paid games only unlock through the
community's replacement servers, which you set up yourself. Guests' controllers arrive as normal gamepads.

**Arcade PC (TeknoParrot):** set each game up in TeknoParrot first (game path, controls, *Windowed* on); that writes
`UserProfiles/<Game>.xml`. Then point the library folder for *Arcade PC (TeknoParrot)* at that `UserProfiles` folder
(**Library folders** in the hub). Only games set up in TeknoParrot are listed (the empty templates in `GameProfiles/` aren't),
named from TeknoParrot's `Metadata/` when it has them. TeknoParrot can stay where it is: the hub looks for
`TeknoParrotUi.exe` in the folder above `UserProfiles`, or in `emulators/teknoparrot/`. It starts the game with
`TeknoParrotUi.exe --profile=<Game>.xml`. For guests' controllers, set the profile's *Input API* to XInput (gamepad mode)
or DirectInput / keyboard (keyboard mode). Games whose profile needs administrator rights won't start from the hub.

**Android (APK):** RetroDuck doesn't emulate Android itself. It installs the game with `adb` on an Android device this
computer can reach, starts it, and you share the window that shows it, like any other native game. You need:

- **adb**: the easiest way is the official [scrcpy](https://github.com/Genymobile/scrcpy) zip unpacked into `emulators/scrcpy/`
  (it ships `adb.exe`, and its mirror window is what you share). Android's platform-tools, Android Studio's SDK, the
  emulator's own `adb.exe`, or `ANDROID_ADB=<path>` in `.env` also work.
- **a device**: an Android emulator (MuMu, BlueStacks, LDPlayer, Nox, MEmu, Android Studio) that is already running with
  ADB turned on in its settings, or a phone with USB debugging. If none is running, RetroDuck starts the emulator itself
  when it finds it in `emulators/android/` or its usual install folder (`ANDROID_PLAYER=<exe>` in `.env` for any other one).

The first launch installs the game (big games take a few minutes; the host page shows each step); later launches start
it straight away, unless the file is a newer version. `.apks` / `.xapk` split packages are unpacked to a temporary folder
first, and an `.xapk`'s OBB game data is copied to the device. Most games are ARM builds: use an emulator with ARM support.
Games need controller support to be played with gamepads; touch-only games need the emulator's own key mapping.
**In the page (default with scrcpy 2.0 or newer):** when `emulators/scrcpy/` has scrcpy and its `scrcpy-server` file,
there is no window to share: the hub runs scrcpy's server on the device and the host page shows the Android screen
with its sound (Android 11+). Click or tap the screen to touch it, right-click for Back. Press **Show Android** when the
game is ready. Guests get it like any other game; their controllers reach Android as virtual gamepads (gamepad mode).
Use Chrome or Edge (it needs WebCodecs). `ANDROID_VIEW=window` in `.env` goes back to sharing scrcpy's own window;
`ANDROID_VIEW_SIZE=1280` is the longest side of the picture.

Several devices: pick one with `ANDROID_SERIAL=<serial from adb devices>`; an emulator on an unusual port:
`ANDROID_CONNECT=127.0.0.1:<port>`.
