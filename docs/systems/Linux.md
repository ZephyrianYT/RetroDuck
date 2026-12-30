# 🦆 RetroDuck for Linux: step by step

This folder is RetroDuck for **Linux desktops and handheld PCs**: Bazzite, SteamOS (Steam Deck), Fedora, Ubuntu /
Debian, Arch and friends. On top you'll find only what you use: `install.sh`, `start.sh`, `stop.sh`, `roms/` (your
games and BIOS) and `emulators/`. The program itself is in `app/`: you never need to open it. Nothing for Windows
or macOS; for a NAS or server, use the Docker folder instead.

> **Updated from 0.6.0 or older?** Your folder keeps its old layout (everything at the top, `./launch.sh` to start).
> It works exactly the same; only new downloads have the tidy `app` folder.

> Built and checked on Windows with Linux simulated; real-Linux reports are welcome (`python3 app/setup/system-check.py`
> output helps most).

---

## 1. Install

1. **Unzip** this folder into your home folder, for example `~/RetroDuck` (on a Steam Deck in Desktop Mode, or on
   an SD card).
2. Open a terminal in the folder and run:

   ```sh
   ./install.sh
   ```

   (or `sh install.sh`; later `./start.sh` or the RetroDuck icon). The first time it:
   - **downloads Node.js** from nodejs.org into `app/runtime/` if your system doesn't have it, checked
     against nodejs.org's SHA-256 list. No admin password, so it works on Bazzite's and SteamOS's read-only system.
   - installs RetroDuck's server piece,
   - asks to add a **RetroDuck icon** to your desktop and app menu,
   - opens the hub in your browser.
3. Make your account (type a name), then **Export account** and keep the file safe: it *is* your account (and carries your Flock List).
4. Next time, just click the RetroDuck icon.

**Optional: the RetroDuck window** (start / stop, settings) needs tkinter:
`sudo apt install python3-tk` (Ubuntu / Debian), `sudo dnf install python3-tkinter` (Fedora),
`sudo pacman -S tk` (Arch). Without it the hub simply runs in a terminal.

## 2. Add your games

- Put them in `roms/<console>`, or let **EmuDeck** do it (below), or point consoles at your own folders
  (window > Settings > Consoles…, or the hub's library settings).
- BIOS files: `roms/bios` (see its README). RetroDuck never ships BIOS, keys or games.

## 3. Emulators

- **Easiest: EmuDeck** (Bazzite: Bazzite Portal / store). Press **Check for Emus** (Play tab) >
  **Use EmuDeck**: RetroDuck starts games through EmuDeck's own launchers (its settings, saves and cloud sync keep
  working) and EmuDeck's `roms/<console>` folders become library folders.
- **Flatpaks, AppImages and distro packages** are found too, and **RetroArch** (Flatpak) with its cores.
- **Not seeing yours?** **Deep scan** looks on your own drives, SD cards and second drives under `/run/media`
  (up to a minute, read only). **Add manually** takes the path.
- Flatpak emulators only see folders they're allowed to. If a game won't load, allow your ROM folder once:
  `flatpak override --user --filesystem=/path/to/roms org.DolphinEmu.dolphin-emu`.
- Consoles that only have Windows emulators (Xbox 360 / Xenia, Project64, TeknoParrot) show greyed as
  "Windows only".
- **Friends on native emulators** need virtual controllers: `pip install --user evdev` and write access to
  `/dev/uinput`.

## 4. Play with friends

Same as every system: **Host a game** > mode > game > **Open lobby** > **Copy invite link**. Friends join from any
browser. Anywhere on the internet: `./app/launch-tunnel.sh` (offers to install cloudflared with Homebrew if it's missing).
Phones: **Swan**. Handhelds: **DuckOs** (in progress).

## 5. Streaming with OBS

OBS on Linux works the same: ☰ Menu > **📺 OBS overlay** > copy the **Browser Source** URL (1920x1080). Join QR,
presets, Streamer Mode and the `!join` chat command are all there. Guide: `app/docs/OBS-STREAMING.md`.

## 6. Updating (Linux)

Linux updates **when you start RetroDuck from a terminal**:

- `./start.sh` checks for a new release and asks **`Update now? [Y/n]`**. Yes downloads
  **`RetroDuck<release>_Linux.zip`** (this system's own package) from the official GitHub releases, checks its
  SHA-256 and the zip, installs it, and restarts RetroDuck.
- The RetroDuck window (if you have tkinter) has the same **Update…** button.
- By hand: `python3 app/setup/update.py check`, then `python3 app/setup/update.py apply` (stop RetroDuck first).
- **Kept**: `.env`, library folders, `roms`, `bios`, `cache`, `patches`, emulators, the downloaded `runtime/`.
  `start.sh` and friends stay runnable after an update.
- Don't want to be asked: `./start.sh --no-update-check` (or `RH_NO_UPDATE_CHECK=1`).

## 7. Stopping and removing

Stop: `./stop.sh`. Remove: delete the folder and the RetroDuck icon (`~/.local/share/applications/`).

## 8. Trouble?

| Problem | Try this |
| --- | --- |
| `Permission denied` on `./start.sh` | `sh start.sh`, or `chmod +x start.sh install.sh stop.sh`. |
| What does RetroDuck see here? | `python3 app/setup/system-check.py` (read only): Node.js, tunnel, pads, EmuDeck, RetroArch, emulators. |
| An emulator can't open a game | Flatpak permission (see section 3). |
| A friend's pad does nothing in a native emulator | `pip install --user evdev` + `/dev/uinput` access, then **Restart** the game. |
| Anything else | `README.md`, `README-ADVANCED.md` (Known limits). |
