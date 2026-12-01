# 🦆 RetroDuck 0.5.2: pick your system

**Play retro games with your friends from a link.** One person runs RetroDuck, friends open the link in a browser,
a phone or a handheld, and you play together: co-op, races or side by side as ghosts. Nothing for friends to
install, and no games are ever uploaded anywhere.

This download has **one folder per system**. Open only yours and follow its guide.

| Folder | For | Guide | Start with |
| --- | --- | --- | --- |
| 🪟 `RetroDuckWindows` | Windows 10 / 11 PCs | `README-Windows.md` | `launch.bat` |
| 🐧 `RetroDuckLinux` | Bazzite, SteamOS (Steam Deck), Fedora, Ubuntu, Arch | `README-Linux.md` | `./launch.sh` |
| 🍎 `RetroDuckMac` | macOS (Apple Silicon and Intel) | `README-Mac.md` | `RetroDuck.command` |
| 🐳 `RetroDuckDocker` | NAS, Unraid, home server, VPS | `README-Docker.md` | `docker compose up -d --build` |
| 🦢 `Swan` | Android phones in a clamp controller | `README.md` | the `.apk` |
| 🦆🎮 `DuckOs` | Wi-Fi handhelds, R36S Pro first | `README.md` | 🚧 **in progress** |

---

## Why the systems are separate now

Every system starts, finds emulators and updates **differently**: Windows has a window and Defender, Bazzite and
SteamOS have a read-only system and Flatpaks, macOS blocks scripts it doesn't know, and a Docker container must never
rewrite its own files. Until 0.5.1 everything sat in one folder, so the guides were full of "if you're on…" and every
install carried launchers for systems it would never run.

Now each folder holds **only what that system runs**, a **step-by-step guide written for it**, and an **updater that
installs its own package** (`RetroDuck<release>_Windows.zip`, `_Linux`, `_Mac`, `_Docker`): it never puts Windows
files on a Mac, and never touches a Docker install. The program inside is the same code everywhere, so **every
system has the same features and plays in the same lobbies** as the others.

| System | How it updates |
| --- | --- |
| Windows | The RetroDuck window says when a release is out: **Update…** (SHA-256 + Defender scan, your files kept). |
| Linux | `./launch.sh` asks `Update now? [Y/n]` when it starts (or the window's **Update…**). |
| macOS | `RetroDuck.command` asks at start, using the Mac's own certificates. |
| Docker | Download the new `_Docker` zip, keep your `.env` and compose edits, `docker compose up -d --build`. |
| Swan | Install the new APK over the old one. |
| DuckOs | 🚧 not packaged yet. |

## What each system gives you

- **🪟 Windows**: everything, including guests on native emulators (PS2, GameCube, Switch, PS3, Xbox 360…) through
  virtual Xbox pads (ViGEmBus), the RetroDuck window, guest Steam sessions, stations (one screen + pad each).
- **🐧 Linux** (new focus in 0.5.2): `./launch.sh` and done. Node.js is fetched by itself into the folder (checked
  against nodejs.org's SHA-256 list, no admin password, works on read-only Bazzite / SteamOS). **Use EmuDeck** in
  Check for Emus picks up EmuDeck's emulators and ROM folders in one press; Flatpaks, AppImages and RetroArch with
  its cores are found too. Guests on native emulators through `/dev/uinput`.
- **🍎 macOS**: double-click `RetroDuck.command`; `.app` emulators and the RetroArch app are found. Guests play
  browser-core games (macOS has no virtual gamepad driver for native emulators).
- **🐳 Docker**: the browser consoles, lobbies and the 🌊 Pond event page on an always-on box, reading your ROM share
  read-only.
- **On every desktop**: ✅ Check for Emus shows **one row per console** ("PlayStation 2 ✔ PCSX2", "needs PCSX2", or
  greyed "Windows only"), 🔍 **Deep scan** and **Add manually** when an emulator isn't found, and
  `setup/system-check.py` to see what RetroDuck finds (read only).

## Why we have Swan (Android)

A phone browser can already join a lobby, but a phone **in a clamp controller** needs more: landscape locked (and
flipped when the clamp's plug is on the other side), each controller's calibration remembered, the screen kept awake
but dimmed to save battery, a buzz when it's your turn, and signing in by scanning a QR with no typing and no
password. **🦢 Swan** does all that and shows the hub's own lobby page inside, so the phone and the hub can't drift
apart (a hub test pins every page part Swan reads: 57/57 with 0.5.2, Swan's own tests 26/26). It also lists your
Pond's games, checks SeaDuck relays, opens the emulator apps already on the phone and plays browser cores on the
phone itself. *Alpha: tested on the Android emulator, not yet on a real phone.*

## Why we're making DuckOs for the R36S Pro (🚧 in progress)

Plenty of people own a cheap Wi-Fi handheld like the **R36S Pro**: a screen, a good controller, Wi-Fi, and no way
into a RetroDuck lobby (no browser, no Swan). **DuckOs** is a tiny add-on on top of the handheld's own system that
signs in to your **Flock**, takes **Flock invites**, and joins a lobby or a **local Pond game as a controller**: hand
the handheld to a friend and they're player 2.

It uses the handheld's **built-in Wi-Fi**, which is weak on these devices, so it sends only the controller (a few
dozen bytes at a time) and keeps the game's picture light. **It may not be perfect** on a busy or far-away network;
close to the router works best.

**Ready now:** the hub side (controller-only players, in 0.5.2) and the handheld's sign-in / Flock / join / controller
client, tested on a PC against a test hub. **Still coming:** the on-screen app, the game's picture on the handheld's
screen, and a ready install. Details: `DuckOs/README.md`.

## Made easier for players

- 🌐 **Universal multiplayer**: any game, any console RetroDuck runs, gets the same lobby: **Co-op** (friends play
  on your game over the link), **Ghost** (everyone plays their own copy and sees each other), **Race / Speedrun**
  and **🔀 Shuffle**. Friends join from a **browser, Swan, or (soon) DuckOs**, all in the same lobby. Native
  emulators get a virtual controller **only for people in a seat** (0 guests = 0 pads), and RetroDuck never rewrites
  your emulator's own controller settings when launching.
- 📺 **OBS overlay**: one Browser Source with the game, the players, your Twitch / YouTube chat (read-only), pop-ups
  and a **join QR** that drops viewers straight into a seat or the line. Presets (Bottom-Left QR, Couch, Arcade) or a
  **Custom** layout with your own PNGs, a control dock, and a ready `!join` command for Nightbot / StreamElements.
  **Streamer Mode** rotates viewers through the seats.
- 🎟 **Guest pass**: someone with an invite link just types a name and plays; nothing is saved.
- 🌊 **Pond**: pick games for an event; guests scan a QR and play on their own phone or laptop.
- 🪺 **Flock List**: see who's on, message them, send an invite.
- 🔒 **Your PC stays yours**: owner tools only work from your own computer; nothing that can reach a stream shows
  your paths or addresses; every download (Node.js, updates) is checked before it runs.

## Need help?

Each folder's guide ends with a **Trouble?** table. More: `README.md`, `NEWBIE.md` (which setup fits you) and
`README-ADVANCED.md` (everything, plus **Known limits**) inside any RetroDuck folder.

RetroDuck is free and made by **Zephyrian**: ☕ [Ko-fi](https://ko-fi.com/zephyrian) ·
▶ [YouTube](https://www.youtube.com/@Zephyrian1st)
