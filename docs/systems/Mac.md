# 🦆 RetroDuck for macOS: step by step

This folder is RetroDuck for **macOS** (Apple Silicon and Intel). On top you'll find only what you use:
**`Install RetroDuck.command`**, **`Start RetroDuck.command`**, **`Stop RetroDuck.command`**, `roms/` (your games and
BIOS) and `emulators/`. The program itself is in `app/`: you never need to open it. Nothing for Windows or Docker.

> **Updated from 0.6.0 or older?** Your folder keeps its old layout (everything at the top, `RetroDuck.command` to start).
> It works exactly the same; only new downloads have the tidy `app` folder.

> Built and checked on Windows with macOS simulated; real-Mac reports are welcome
> (`python3 app/setup/system-check.py` output helps most).

---

## 1. Install

1. **Unzip** this folder somewhere in your home folder, for example `~/RetroDuck` (not inside Downloads if you can
   help it).
2. **Double-click `Install RetroDuck.command`** (later: **`Start RetroDuck.command`**). The first time macOS blocks it: **right-click it > Open > Open**.
   - If macOS offers to install the **command line developer tools**, press **Install** (that gives it Python 3),
     then open `Install RetroDuck.command` again.
   - **Node.js is downloaded by itself** from nodejs.org into `app/runtime/`, checked against nodejs.org's
     SHA-256 list. No admin password.
   - It asks to add a **RetroDuck app icon**.
3. Your browser opens the hub. Make your account, then **Export account** and keep the file safe: it *is* your account (and carries your Flock List).

Still blocked ("damaged" / "can't be opened")? In Terminal, in this folder: `xattr -dr com.apple.quarantine .`

**Optional: the RetroDuck window** (start / stop, settings): install Homebrew (brew.sh), then `brew install python-tk`.

## 2. Add your games

`roms/<console>` in this folder, or your own folders (library settings in the hub / window). BIOS files: `roms/bios`.
RetroDuck never ships BIOS, keys or games.

## 3. Emulators

- **Check for Emus** (Play tab) finds apps in `/Applications`, `~/Applications`, Homebrew, and `.app` bundles inside
  `emulators/<name>/`, plus the **RetroArch app** with its cores.
- **Not seeing yours?** **Deep scan** or **Add manually**.
- Consoles with only Windows emulators (Xbox 360 / Xenia, Project64, TeknoParrot) show greyed as "Windows only".
- **One Mac limit**: macOS has no virtual gamepad driver, so friends can join **browser-core** games you host, but
  not games running in native emulators (Dolphin, PCSX2…) on the Mac. You can still play those yourself.

## 4. Play with friends

**Host a game** > mode > game > **Open lobby** > **Copy invite link**; friends join from any browser. Anywhere on
the internet: `sh app/launch-tunnel.sh` (offers `brew install cloudflared`). Phones: **Swan**. Handhelds: **DuckOs**
(in progress).

## 5. Streaming with OBS

☰ Menu > **📺 OBS overlay** > copy the **Browser Source** URL into OBS (1920x1080): game, players, chat, join QR
and presets. Guide: `app/docs/OBS-STREAMING.md`.

## 6. Updating (macOS)

macOS updates **when you start RetroDuck**:

- `Start RetroDuck.command` checks for a new release and asks **`Update now? [Y/n]`**. Yes downloads
  **`RetroDuck<release>_Mac.zip`** (this system's own package) from the official GitHub releases, checks its SHA-256
  and the zip, installs it, and restarts RetroDuck. It uses the Mac's own certificates, so python.org's Python works.
- The RetroDuck window (with python-tk) has the same **Update…** button.
- By hand: `python3 app/setup/update.py check`, then `python3 app/setup/update.py apply`.
- **Kept**: your settings, library folders, `roms`, `bios`, `cache`, emulators and `runtime/`. `Start RetroDuck.command`
  stays double-clickable after an update.
- Don't want to be asked: `RH_NO_UPDATE_CHECK=1`.

## 7. Stopping and removing

Stop: double-click **`Stop RetroDuck.command`**. Remove: delete the folder and the RetroDuck app icon.

## 8. Trouble?

| Problem | Try this |
| --- | --- |
| "can't be opened" / "damaged" | Right-click > Open, or `xattr -dr com.apple.quarantine .` in the folder. |
| Double-click does nothing after an old update | Open Terminal in the folder: `sh "Start RetroDuck.command"` (it repairs itself). |
| What does RetroDuck see here? | `python3 app/setup/system-check.py` (read only). |
| Anything else | `README.md`, `README-ADVANCED.md` (Known limits). |
