# 🦆 RetroDuck for Windows: step by step

This folder is RetroDuck for **Windows 10 / 11** only. On top you'll find only what you use: **`Install RetroDuck.bat`**,
**`Start RetroDuck.bat`**, **`Stop RetroDuck.bat`**, `roms\` (your games and BIOS) and `emulators\`. The program
itself is in `app\`: you never need to open it. Mac, Linux and Docker have their own folders and guides.

> **Updated from 0.6.0 or older?** Your folder keeps its old layout (everything at the top, `launch.bat` to start).
> It works exactly the same; only new downloads have the tidy `app` folder.

---

## 1. Install

1. **Unzip** this folder anywhere you like, for example `C:\Games\RetroDuck`. Avoid `Program Files` (Windows
   blocks writing there) and OneDrive folders (syncing fights with save files).
2. **Double-click `Install RetroDuck.bat`** the first time (later: **`Start RetroDuck.bat`** or the desktop shortcut).
   - No Python or Node.js? It offers to download and install them for you, from python.org and nodejs.org, and
     checks every download before running it.
   - The first time it installs its one server piece (needs internet once).
   - It asks if you want a **desktop shortcut** with the duck. Say yes; next time just click the duck.
3. The **RetroDuck window** opens. Press **▶ Start**. Your browser opens the hub.
4. Type a name to **make your account** (one click, no password). Then **Export account** from the top bar and
   keep that file safe: it *is* your account (it also signs you in on Swan and DuckOs, and carries your Flock List).

## 2. Add your games

- Put them in `roms\<console>` (`roms\snes`, `roms\gba`, `roms\psx`…), **or** point a console at the folder they
  already live in: RetroDuck window > **Settings > Consoles…** (network shares work).
- In the hub, press **Unlock library** and enter the owner password (window: **Settings > Owner password > Show**).
- BIOS files go in `roms\bios` (see the README there). RetroDuck never ships or downloads BIOS, keys or games.

## 3. Emulators (PS2, GameCube, Switch, Xbox 360…)

Browser consoles (NES to PS1, GBA, N64 and more) work out of the box. For the big consoles:

1. Press **Check for Emus** (Play tab). You get **one row per console**: ✔ ready, or what it needs.
2. Already installed somewhere? It finds programs in Program Files / AppData. **Not seeing yours?** >
   **Deep scan** (your own drives, up to a minute, read only) or **Add manually** (point at the .exe).
3. Or drop a portable build into `emulators\<name>\`.
4. **Friends on native emulators** need virtual controllers: the RetroDuck window offers to install
   **ViGEmBus + vgamepad** the first time. A pad is plugged in only while someone sits in a seat.

## 4. Play with friends

1. **Host a game**: pick a mode (**Co-op**, **Ghost**, **Race / Speedrun**, **🔀 Shuffle**), a game, **Open lobby**.
2. **Copy invite link** and send it. Friends open it in any browser: nothing to install.
3. Same Wi-Fi: *Copy Wi-Fi link*. Anywhere: in the window pick **Internet (Cloudflare Tunnel)** before Start
   (free, no account).
4. Phones in a clamp controller: **Swan** (Android) scans the lobby's QR. Handhelds: **DuckOs** (in progress).

## 5. Streaming with OBS

☰ Menu > **📺 OBS overlay** gives one **Browser Source** URL: the game, the players, chat (Twitch / YouTube,
read-only), pop-ups and a **join QR** (presets: Bottom-Left QR, Couch, Arcade, Custom). Add it in OBS as a Browser
Source at 1920x1080. **Streamer Mode** in a co-op lobby lines viewers up for seats; the `!join` command for Nightbot /
StreamElements is ready to copy. Full guide: `app\docs\OBS-STREAMING.md`.

## 6. Updating (Windows)

Windows updates **from the RetroDuck window**:

- It checks when it opens. When a new release is out it says so: press **Update…** (or Server tab >
  **Check for updates**).
- It downloads **`RetroDuck<release>_Windows.zip`** (this system's own package) from the official GitHub releases,
  checks its SHA-256, runs a **Microsoft Defender scan**, checks the zip, then installs it.
- **Kept**: `.env`, your library folders, `roms`, `bios`, `cache`, `patches`, emulators and settings. Replaced files
  are backed up first. Stop the hub before updating (the window does it for you).
- From a terminal instead: `python app\setup\update.py check`, then `python app\setup\update.py apply`.

## 7. Stopping and removing

- Stop: **■ Stop** in the window, or double-click **`Stop RetroDuck.bat`**.
- Remove: delete the folder (and the desktop shortcut). Nothing is installed elsewhere except Python / Node.js /
  ViGEmBus if you let it install them.

## 8. Trouble?

| Problem | Try this |
| --- | --- |
| The window says "failed to start" | Run `Start RetroDuck.bat` from a terminal (`cmd`) to see the message. |
| Library tab missing | **Unlock library** with the owner password. |
| A friend can't connect | Use the Internet (Cloudflare Tunnel) mode. |
| A native game ignores a friend's pad | Install ViGEmBus + vgamepad (window offers it), then **Restart** the game. |
| Anything else | `README.md`, `NEWBIE.md`, `README-ADVANCED.md` (Known limits). |
