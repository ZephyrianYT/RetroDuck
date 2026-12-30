<p align="center"><img src="public/icon.svg" width="140" alt="RetroDuck's duck mascot"><br>
<sub>Duck mascot by Owen Brew (DefiancesKings)</sub></p>

<h1 align="center">RetroDuck</h1>

<p align="center"><b>Your retro games. Your friends. One link.</b><br>
Run it on your PC, send the link, and play together in the browser: co-op, races, or side by side as ghosts.<br>
Nothing for friends to install, and your games never leave your PC.</p>

<p align="center">
  <a href="https://github.com/ZephyrianYT/RetroDuck/releases/latest"><img src="https://img.shields.io/github/v/release/ZephyrianYT/RetroDuck?label=download&color=f5b027&style=for-the-badge" alt="Download"></a>
  <a href="https://zephyrianyt.github.io/RetroDuck/"><img src="https://img.shields.io/badge/website-zephyrianyt.github.io-2ec4b6?style=for-the-badge" alt="Website"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-6b7a90?style=for-the-badge" alt="GPL-3.0"></a>
</p>

<p align="center">
  <b><a href="https://github.com/ZephyrianYT/RetroDuck/releases/latest">⬇ Download</a></b> ·
  <a href="https://zephyrianyt.github.io/RetroDuck/">🌐 Website</a> ·
  <a href="NEWBIE.md">🐣 Beginner's guide</a> ·
  <a href="#need-help">🆘 Help</a> ·
  <a href="https://ko-fi.com/zephyrian">☕ Ko-fi</a>
</p>

<p align="center">🪟 Windows · 🐧 Linux / Steam Deck / Bazzite · 🍎 macOS · 🐳 Docker / NAS · 🦢 Android · 📺 TV boxes · 🎮 Wi-Fi handhelds</p>

> **New in RetroDuck 0.6.2:** 🗂 **organized and easier**: each system's folder now shows only Install / Start / Stop, your `roms` and `emulators` (the program sits in `app`), and ☰ Menu is grouped. (0.6.0 brought the one-click installer, Controllers 2.0, TV & console browsers and V-Formation.)

## ✨ Why you'll love it

<table>
<tr>
<td width="33%" valign="top"><h3>🔗 One link, they're in</h3>Friends click your invite and play: on a PC, phone or tablet, in the browser. No account to make, nothing to download.</td>
<td width="33%" valign="top"><h3>🕹 Every console, one lobby</h3>NES to PS1 run right in the browser. PS2, GameCube, Wii U, Switch, Xbox 360 and more run in real emulators on your PC and stream to friends.</td>
<td width="33%" valign="top"><h3>🔒 Your games stay yours</h3>Friends get a video stream, never your files. Accounts are keys on each player's own device: no passwords, no server database.</td>
</tr>
<tr>
<td valign="top"><h3>🏁 Race your friends</h3>Ghost mode shows everyone's run side by side; Race adds one timer, splits and results. 🏆 RetroAchievements, save states and voice chat built in.</td>
<td valign="top"><h3>📺 Made for streaming</h3>An OBS overlay with the game, the players and your chat. Viewers scan a QR, wait in line and take turns in the seats, and spend points on chaos.</td>
<td valign="top"><h3>🪺 Your Flock, everywhere</h3>A friends list with messages and invites that follows you across your PC, phone, TV box and handheld, counting you once.</td>
</tr>
</table>

## 🚀 Playing in 4 steps

1. **Download** the [latest release](https://github.com/ZephyrianYT/RetroDuck/releases/latest) and unzip your system's folder.
2. **Start it**: `Install RetroDuck.bat` (Windows), `./install.sh` (Linux), `Install RetroDuck.command` (Mac) the first time; later **Start RetroDuck**. It fetches what it needs and checks every download.
3. **Add your games** to `roms/<console>`, or point RetroDuck at the folders they're already in.
4. **Open a lobby, send the link.** Same Wi-Fi works right away; the free 🌍 Internet link works for friends anywhere.

Never done anything like this? [NEWBIE.md](NEWBIE.md) walks you through it, one click at a time.

## 🎮 Join from anything

| | | |
| --- | --- | --- |
| 💻 **Any browser** | Open the invite link. Chrome or Edge, keyboard or any controller. | ✅ |
| 🦢 **Swan** (Android) | A phone in a clamp controller becomes a RetroDuck handheld: scan the lobby's QR and you're in. Also on Android TV / Google TV boxes. | 🧪 alpha |
| 🎮 **DuckOs** | Wi-Fi handhelds (R36S, Anbernic, Miyoo, TrimUI…): take Flock invites, be a controller and see the game (🦆📺 Duck View). | 🧪 alpha |
| 🐦 **Sparrow** | Old or fake-spec Android phones and tablets (Android 5.0+, 300 KB): be a controller. | 🧪 alpha |

---

## 🧠 How it works

RetroDuck has two halves:

1. **The hub** runs on your PC (the one with the games). It's a small web server: it serves the website, keeps the list of lobbies and introduces players to each other. You start and stop it from the **RetroDuck window**.
2. **Everyone's browser** is the actual game machine and screen. There's nothing to install for players: a link and a browser are enough, on PC, Mac, tablet or phone.

When you play together, the hub only does the introductions. The game itself goes **straight between the players' browsers** (WebRTC, the same tech as video calls), so it's as fast as your connections allow and the hub never has to carry the video.

There are three ways to play a game together, and you pick one when you host:

| Mode | What happens | Pick it when |
| --- | --- | --- |
| **Co-op** | The host's browser runs the game and streams the picture and sound to everyone. Friends' controllers drive players 2-4. | You want to play *one* game together, like on a couch. Friends don't need the game. |
| **Ghost** | Everyone runs their own copy of the same game, side by side. Other players show as see-through ghosts over yours. | Single-player games, playing "together" with no lag at all. Everyone needs the game. |
| **Race / Speedrun** | Ghost mode plus one shared timer, splits and results. Alone, it's a speedrun timer with personal bests. | Racing friends, or practising runs. |

**Big consoles** (PS2 and newer) are too heavy for a browser, so they run in a real emulator on your PC. The hub starts it for you, your browser captures its window, and from then on it streams to friends exactly like a Co-op game.

## 💡 Why it works this way

- **Your games never leave your PC.** In Co-op, friends get a video stream, not the game file. In Ghost and Race, each player uses their own copy, and only a checksum is compared to make sure it's the same game.
- **No accounts on a server.** Your account is a key made and kept by your browser. Signing in proves you have the key; there is no password database to leak. Keep a backup with **Export account**.
- **Nothing for friends to install** means anyone with a link can join in a minute, and there's no software on their side to update or trust.
- **Your PC isn't opened up.** The owner's tools (emulators, library folders, the OBS overlay and its controls) only work from your own computer, and are checked several ways so other websites or the internet can't reach them.
- **The trade-off:** in Co-op, every button press travels to the host and the picture travels back, so far-away friends feel some delay. That's what Ghost and Race are for.

---

## 🦆 The RetroDuck family

RetroDuck grew from one hub into a small family of parts that work together, from one PC on your desk up to a LAN party with a dozen screens. These are the words we use for them:

| Word | What it is | Closest real-world example | |
| --- | --- | --- | --- |
| 🦆 **Duck** (a hub) | RetroDuck running on a PC: the website, your library, your lobbies. Your everyday one is the **main hub**. | Hosting your own game server for friends, like a Minecraft server, but for retro games. | ✅ |
| 🐣 **Duckling** | An extra RetroDuck server started from the same folder, on its own port: more lobbies at once, with the same library and the same sign-in. | Opening more tables in the same arcade: one building, separate games. | ✅ |
| 🖥 **Station** | A duckling with its own screen and its own controller: one full-screen window per monitor. | An arcade cabinet: one screen, one stick, one game. | 🧪 |
| 🎮 **Player mode** / **Seat mode** | How a station gets its player 1: you sign in and press A (player mode), or a fixed controller always plays there (seat mode). | Signing in to your profile on a console / walking up to an arcade machine. | 🧪 |
| 🔀 **Pad router** | The small helper that sends each controller to its own station, even when another window has focus. | A switchboard operator putting each call through to the right desk. | 🧪 |
| 📡 **Presence** | A duck saying "I'm here" on the network every few seconds, even when idle. Off for a normal hub. | The green "online" dot in a chat app. | 🧪 |
| 🦆👑 **MommaDock** | The boss duck, usually in Docker on a NAS: one board of every duck and duckling on the network, and the one that adopts PCs and starts their stations. | The main unit of a mesh Wi-Fi system, or an airport's control tower. | 🧪 |
| 🐣🔗 **Duckling node** / **adoption** | A PC a MommaDock has adopted, after both screens showed the same 6-digit code. The MommaDock can then start and stop its stations, nothing else. | Adding a satellite to a mesh Wi-Fi system, with a pairing code like Bluetooth. | 🧪 |
| 🌊 **Pond** | A public join site for an event: people scan a QR code and play the owner's picked browser games on their own phone or laptop. | A venue's guest Wi-Fi page, or a party game you join by scanning a code. | 🧪 ☰ Menu > 🌊 Pond |
| 🪺 **Flock** | Your friends: mutual flockmates from the Flock List, with friends-only high score boards (typed-in scores, marked Unverified, for now). | A friends-only leaderboard on a console. | 🧪 |
| 🎒 **LanParty** | The event kit: a checklist and scripts for several PCs × stations plus a MommaDock, fully offline. | A stage crew's road cases and run sheet. | 🗺 |
| 🌊🦆 **SeaDuck** | A relay for far-away players: when two computers can't reach each other directly (strict routers, other countries), the game's connection bounces through a SeaDuck. Logins are short-lived and come from your MommaDock. | A TURN server, the relay video-call apps fall back on. | 🧪 |
| 🦢 **Swan** | The **Android app**: a phone in a clamp controller becomes a RetroDuck handheld. Join a couch, a Pond or a stream's seat line by scanning a QR code, or play browser cores on the phone. | A console's companion app with a Remote Play mode. | 🧪 alpha |
| 🦆🎮 **DuckOs** | A tiny add-on for **Wi-Fi handhelds** (ArkOS, ROCKNIX, KNULLI, muOS, Onion, spruceOS, MinUI…): sign in to your Flock, take a Flock invite and join a lobby or a local Pond as a **controller** over the handheld's own Wi-Fi. | A console's remote-play controller app, on a pocket handheld. | 🧪 alpha |

✅ works · 🧪 new and **off until you switch it on** (stations, MommaDock and nodes since 0.4.6; Pond and score boards since 0.4.8), tested on one PC with test servers but not yet with real controllers, phones, several PCs or a NAS · 🚧 in progress · 🗺 planned · 💡 idea. The details for each: [The RetroDuck family](README-ADVANCED.md#the-retroduck-family-words-used-in-this-guide) in the advanced guide.

---

## 📦 Pick your system

Download **only your system** (`RetroDuck0.6.2_Windows.zip`, `_Linux`, `_Mac`, `_Docker`, about 20 MB each), or the
all-systems `RetroDuck0.6.2.zip` with one folder per system. A PC folder shows only **Install / Start / Stop**, `roms`
(your games and BIOS), `emulators` and its own step-by-step `README.md` (install, games, emulators, friends, OBS,
**updating**, trouble); the program itself is in `app`.

| Folder | For | Start with | Updates |
| --- | --- | --- | --- |
| `RetroDuckWindows` | Windows 10 / 11 PCs | `Install RetroDuck.bat`, then `Start RetroDuck.bat` | the RetroDuck window's **Update…** button |
| `RetroDuckLinux` | Bazzite, SteamOS, Fedora, Ubuntu, Arch | `./install.sh`, then `./start.sh` | `./start.sh` asks at start, or the window |
| `RetroDuckMac` | macOS | `Install RetroDuck.command`, then `Start RetroDuck.command` | `Start RetroDuck.command` asks at start, or the window |
| `RetroDuckDocker` | NAS, Unraid, home server, VPS | `sh docker-start.sh` | download the new Docker zip, run it again |
| `Swan` | Android phones in a clamp controller, Android TV boxes; `Swan/OldDevices` = 🐦 Sparrow for old devices | the APK | install the new APK over the old one |
| `DuckOs` | Wi-Fi handhelds (ArkOS, ROCKNIX, muOS, Onion, MinUI…) | `DuckOs-0.1.0-alpha.5.zip` | copy the new DuckOs folder over the old one |

**Why separate?** Every system starts, finds emulators and updates differently (a Windows window, a Linux terminal
on a read-only Bazzite, a Mac that blocks unsigned scripts, a container that must not rewrite itself). One mixed
folder meant guides full of "if you're on…" and launchers for the wrong system. Now each system gets only what it
runs, a guide written for it, and an updater that installs **its own** package (`RetroDuck<release>_<System>.zip`).
The code inside is the same everywhere, so every system has the same features and plays in the same lobbies.

## Get started (Windows)

1. **Unzip** the `RetroDuckWindows` folder anywhere (for example `C:\Games\RetroDuck`).
2. **Double-click `Install RetroDuck.bat`** (later: `Start RetroDuck.bat`, or the duck on your desktop).
   - Missing Python or Node.js? It offers to download and install them for you, and checks every download first.
   - It asks whether you want a **desktop shortcut** with the RetroDuck duck. Say yes, and next time just click the duck.
3. In the RetroDuck window, press **▶ Start**. Your browser opens the hub.
4. Type a name to **make your account** (one click, no password). Then **Export account** from the top bar and keep the file somewhere safe: it's the only way to move or restore your account.

**macOS / Linux:** use the `RetroDuckMac` / `RetroDuckLinux` folder and its guide. Node.js is downloaded by the launcher if it's missing; Python 3 is all you need. Then:
- **macOS:** double-click **`Install RetroDuck.command`** (later `Start RetroDuck.command`). The first time, macOS may block it: right-click it > **Open** > **Open**.
- **Linux:** run `./install.sh` in the folder (later `./start.sh`). On Bazzite / SteamOS, EmuDeck users press **Check for Emus > Use EmuDeck**.
- **Emulators you already installed are found for you** (**Check for Emus**, or `python3 apps.py discover`): Flatpak apps (Steam Deck / Flathub), programs from apt, pacman or Homebrew, AppImages in `~/Applications`, and macOS apps in `/Applications`. Press **Use it** to pick one. Not there? **Deep scan** looks through your own drives (SD cards and second drives too, up to a minute), or **Add manually** takes the path to the program.
- Flatpak emulators can only open folders they're allowed to. If a game won't load, give it your ROM folder once, e.g. `flatpak override --user --filesystem=/path/to/roms org.DolphinEmu.dolphin-emu`.

**Docker / NAS:** the `RetroDuckDocker` folder and its `README-Docker.md`; more in the [advanced guide](README-ADVANCED.md#10-docker-and-nas).

**What doesn't work yet:** see [Known limits](README-ADVANCED.md#known-limits).

## 📂 Add your games

- Put games in the **`roms`** folder, one folder per console: `roms/snes`, `roms/gba`, `roms/psx`…
- Or point each console at the folder your games are already in: **Settings → Consoles…** in the RetroDuck window.
- In the hub, press **Unlock library** and enter the owner password (in the window: **Settings → Owner password → Show**).

Disc games show up once (the `.cue` or `.m3u`, not every track), and BIOS files are left out on their own. Friends can also play a game file from their own computer; it stays on their computer. How the library decides what's a game: [The ROM library](README-ADVANCED.md#7-the-rom-library).

## 👥 Play with friends

1. **Host a game**: pick a mode (**Co-op**, **Ghost**, **Race / Speedrun** or **🔀 Shuffle**), pick a game, press **Open lobby**.
2. **Copy invite link** and send it to your friends. Set a lobby password if you like (send it separately).
3. When everyone is ready, press **Start match**. After the game, **↻ Play again** brings everyone back to the lobby.

**Friends on the same Wi-Fi** can use the *Copy Wi-Fi link* button. **Friends anywhere** need the Internet mode: in the window, pick **Internet (Cloudflare Tunnel)** before pressing Start. It's free, no account needed. The hub still opens on localhost for you; invite links use the public address. More: [Playing over the internet](README-ADVANCED.md#9-playing-over-the-internet).

In a match: **☰ Guide** (or the **`** key, or hold Select + Start) opens the in-game menu: save and load, controls, picture (4:3, 16:9, integer, CRT shaders, scanlines) and speed. **/** to chat, the 🎙 button for voice, **F2** / **F4** to save and load (co-op host), **📶 Stream** to change the quality. Every shortcut: the **⌨** button.

## 🖥️ Big consoles (PS2, GameCube, Switch…)

1. Drop a portable build of the emulator into its folder in `emulators/` (for example `emulators/pcsx2/`). You supply BIOS, firmware and keys yourself.
2. Press **Check for Emus** in the hub: it shows which ones it found.
3. Host the game from the hub on your own PC. The first time, a short **setup check** says if anything is missing and sets up controllers for your friends (without touching your own settings).
4. When the match starts, press **Share the window** once.

Every emulator, its folder and its quirks: [emulators/README.md](emulators/README.md). How it works: [Native emulators](README-ADVANCED.md#8-native-emulators-and-pc-games). Online play in the emulators themselves (Pretendo, RPCN, Insignia…): the **🌐 Online** button and [Online services](README-ADVANCED.md#online-services).

## 📺 Streaming

Turn on **Streamer Mode** in a Co-op lobby: viewers wait in line and take turns in the seats (↻ Rotate, 👑 winner stays, optional turn timer), and 🎲 **viewer effects** let them spend points on things like inverted controls or an upside-down screen.

For OBS: **☰ → 📺 OBS overlay** opens the 🎬 **Overlay Studio** (new in 0.5.6): one window with **the game itself**, the players, a clock, pop-ups, up to 2 cameras, your alerts and your **Twitch or YouTube chat** (read-only, no login), where chat can fire effects with `!flip`, `!mirror`… Pick one of 5 ready scenes or 🎨 Custom, save up to 12 layouts, and copy one Browser Source URL for OBS; the first time, a short wizard sets up your channel, blocked words and the join QR. **📡 Second PC** (off until you switch it on): stream from another computer on your home network, game picture and sound included, no capture card. There's also a control dock for OBS and a 🪟 **pop-out window** for apps that capture a window instead. Full guide: [docs/OBS-STREAMING.md](docs/OBS-STREAMING.md).

**Join QR and chat bot (new in 0.5.1).** The overlay can show a **join QR** while seats are open: viewers scan it and land in your lobby **taking a seat** (or the line, when it's full). Drag it anywhere on the Studio's stage (it snaps to corners and never covers the game) or pick a corner; **Persistent** keeps a small QR badge in game while a seat is open (new in 0.5.6). 🎨 **Custom** lets you move every box and add up to 3 PNG pictures and 3 web layers such as an alerts box or a chat widget. Press **Force QR** to show it any time, and copy the ready-made **`!join`** command for Nightbot or StreamElements. Both use your hub's **public address** (🌍 Internet link), never your home address.

---

## 🦢 Play from your phone: Swan (Android)

**🦢 Swan** is RetroDuck's Android app, made for a phone in a **clamp controller** (Backbone, Kishi, GameSir, 8BitDo…). Scan a lobby's QR code and you're in, signed in with the same account as on your PC (no password, nothing to type). It also lists your Pond's games, checks SeaDuck relays, opens the emulator apps already on the phone, and plays browser cores right on the phone. Got an invite in Discord or a text? **Share** it to Swan or press **Paste invite**; MommaDock invite links and SeaDuck relay lists work the same way, flockmates' invites pop up while Swan is open, and Ponds on the same Wi-Fi show up by themselves. **New in 0.5.5:** Swan's screens slide as **blades** (LB / RB), and holding Select + Start opens a blade **Guide** that also reaches the game's own in-game Guide; plus the duck as its icon and TV banner. **New in 0.5.3:** a 🪺 **Flock menu** (who's online, messages, invites and *Share a Pond*), every RetroDuck **🎨 theme**, a home row you can arrange (move, hide, add any app), **📺 app size and TV safe area**, **🖼 bezels** around games played on the phone, a **🔌 Dock check** for USB-C hubs and TV docks, and **🎮 pairing guides** for Xbox One, PS4, Switch Pro and Joy-Con (1st gen) controllers. It's in the `Swan` folder of the download, with its own README. *Alpha: tested on the Android emulator, not yet on real phones.*

**Why an app and not just the browser?** A phone browser can join a lobby, but it can't lock to landscape in a clamp,
remember each controller's calibration, keep the screen awake and dimmed while you play, buzz when you're up, or scan
a QR and sign in for you. Swan does those, and still uses the hub's own lobby page inside, so the hub and the phone
never drift apart (a test in the hub pins every page part Swan reads).

## 🎮 Handhelds, old devices and TVs (new in 0.5.4)

**🦆🎮 DuckOs (alpha)** puts RetroDuck on cheap **Wi-Fi handhelds**: a 70 KB add-on on top of the system the handheld
already runs (it never replaces your emulators, games or saves). Sign in with your duck, see your **Flock**, accept
**invites**, be a **controller** in a friend's lobby or a local Pond game, and start the games already on the card.

| Your handheld runs | Copy this folder | Then |
| --- | --- | --- |
| ArkOS / dArkOS (R36S and other RK3326) | `arkos` | Ports > **Install DuckOs**, reboot: DuckOs becomes the start screen |
| ROCKNIX, KNULLI, Batocera, AmberELEC, EmuELEC | `es` | Ports > **DuckOs** |
| muOS (Anbernic H700, TrimUI) | `muos` | Applications > **DuckOs** |
| Onion, spruceOS, stock Miyoo / TrimUI | `miyoo` | Apps > **DuckOs** |
| MinUI / NextUI | `minui` | Tools > **DuckOs** |

It's in the `DuckOs` folder of the download (`DuckOs-0.1.0-alpha.3.zip` + its README). Stuck? Hold SELECT + START
for 3 s and you're back in your own system. The handheld's Wi-Fi is weak, so DuckOs sends only your buttons (a few
dozen bytes); **🦆📺 Duck View** (new in 0.5.6, alpha.3) shows a friend's browser game on the handheld's screen as small pictures (no sound yet; Settings → Duck View turns it off). *Alpha: built and tested on a PC, not yet on a real handheld; send `duckos.log` if something goes wrong.*

**🐦 Sparrow** is for old or fake-spec Android devices (that "16 GB, Android 15" tablet that turned out to be a 2017
chip): Android 5.0+, 300 KB, a controller for RetroDuck lobbies plus a check of what the device really is. In
`Swan/OldDevices`. **📺 Swan on a TV**: Swan installs on Android TV and Google TV boxes and shows up in the TV's Apps
row; the Swan guide shows how to sideload it.

---

## 🎉 More screens and LAN parties

Not sure which parts you need, or why ducklings and a MommaDock beat a separate RetroDuck on every PC? [NEWBIE.md](NEWBIE.md) compares them and has a step-by-step for an arcade cabinet, several screens on one PC, a LAN party and a NAS.

Everything here is **off until you switch it on**; a normal hub works exactly as before. It is new, so tell us how it goes.

1. **Ducklings**: more lobbies from one PC. `python launch.py --instance duck1 --port 8081` starts one; `python stop.py --list` shows what is running, `python stop.py --instance duck1` stops it.
2. **Stations**: one play station per monitor. `python stations.py init --count 2` writes `stations.json`, `python stations.py start --windowed` opens them in normal windows the first time (sign in once on each), then `python stations.py start` runs them full screen. Each station's controller is its player 1, even while another window has focus (Xbox-style controllers; others through Steam Input). Sound plays on the PC's default speakers: a speaker per station isn't built yet.
3. **MommaDock**: on your NAS (Unraid: Docker on `br0`) or any PC, set `MOMMADOCK=1`. The owner gets ☰ Menu > 🦆 **MommaDock**: every duck on the network, up / down / stopped, who is playing.
4. **Duckling nodes**: on each event PC set `RH_NODE=1`. It shows up on the MommaDock with a 6-digit code: **Approve** there, then **Accept** on the PC (☰ > 🐣 Duckling node) if it shows the same code. From then on the MommaDock can start and stop that PC's stations.
5. **Pond**: ☰ Menu > 🌊 **Pond**, pick up to 60 browser games and switch **Pond is open** on. Guests scan the QR code, make an account with one tap and play on their own phone or laptop; players without library access see only those games, and closing the Pond takes that away at once. **📺 Show on a TV** puts the code on a big screen. On the LAN it also lists **On this network**: open rooms and idle ducks (cabinets, laptops) on your other RetroDucks, one tap to join.

The full how-to, and how each part is kept safe: [Ducklings](README-ADVANCED.md#-ducklings-more-servers-from-one-folder), [Stations](README-ADVANCED.md#-stations-several-screens-on-one-pc), [MommaDock](README-ADVANCED.md#-mommadock-the-nas-as-the-boss-of-your-retroducks), [Duckling nodes](README-ADVANCED.md#-duckling-nodes-adopt-a-pc-then-run-its-stations-from-the-mommadock), [Pond](README-ADVANCED.md#-pond-event-join-page).

## 🧩 More to try

| Feature | Where | Read more |
| --- | --- | --- |
| 🪿 **Relay assist**: a teammate with a good connection passes the game on to a friend on a weak one (both opt in) | 🪿 in a co-op lobby's Match card | [Relay assist](README-ADVANCED.md#-relay-assist-new-not-yet-tested-on-real-networks) |
| 🔀 **Shuffler**: 2-8 games, it jumps between them at random right where you left each one | link under *Host a game*, or the 🔀 Shuffle mode | [Shuffler](README-ADVANCED.md#shuffler) |
| 🏆 **RetroAchievements**: progress and unlocks in the match | 🏆 in the top bar | [RetroAchievements](README-ADVANCED.md#retroachievements), [docs/ACHIEVEMENTS.md](docs/ACHIEVEMENTS.md) |
| 👥 **Flock List**: a classic messenger: see who's on, IM, join their lobby; one account on your phone, PC and laptop counts once | 👥 in the top bar | [Flock List](README-ADVANCED.md#flock-list-messenger) |
| 🔎 **Lobby Browser**: every lobby here and on nearby hubs, ⏳ wait for a seat, 🔔 alerts | tab next to *Play* | [Lobby Browser](README-ADVANCED.md#lobby-browser) |
| 🩹 **Patcher**: translations, hacks, randomizers, co-op patches (makes a copy, never changes the original) | *Patches & variants* when you pick a library game | [Patches and the Patcher](README-ADVANCED.md#patches-variants-and-the-patcher) |
| 🏝 **Archipelago + co-op projects**: for the picked game, links to its Archipelago options and a 5-step guide, plus known co-op mods and PC ports | the box under the picked game in *Host a game* | [Archipelago](README-ADVANCED.md#-archipelago-multiworld), [Co-op projects](README-ADVANCED.md#-co-op-projects-co-op-anything) |
| 🤝 **Fair play**: cheats, game patches and speed hacks off for a versus room (PS2, PS3, Xbox 360, Dreamcast, NAOMI) | checkbox under the emulator steps in a lobby | [Fair play lock](README-ADVANCED.md#-fair-play-lock) |
| 🏠 **Wi-Fi name**: friends at home open `http://yourname.local`, no numbers to remember | ☰ Menu > 🏠 Wi-Fi name | [Wi-Fi name](README-ADVANCED.md#-wi-fi-name-yournamelocal) |
| 🤝 **Co-op ROM hacks**: 2-4 player N64 hacks, set up in one click | *Host a game* with a known N64 ROM | [Co-op ROM hacks](README-ADVANCED.md#co-op-rom-hacks) |
| 🎸💃 **Guitars, drum kits, dance mats** for friends over the stream | 🎸 Instruments (☰) | [Guitars, drums, dance mats](README-ADVANCED.md#guitars-drum-kits-and-dance-mats) |
| 🎞️📱🗝️🖥️ **Flash, phone games, ScummVM, DOS / Windows 9x** | Off Site Games tab | [Hub players](README-ADVANCED.md#hub-players-flash-phone-games-java-applets-scummvm-and-pc) |
| 🔗 **Link play**: GBA link cable, Four Swords GBA screens, Xbox 360 System Link | *Play* tab panels | [GBA link](README-ADVANCED.md#gba-and-game-boy-link-cable-vba-m), [GBA screens](README-ADVANCED.md#four-swords-adventures-gba-screens), [System Link](README-ADVANCED.md#xbox-360-system-link-rooms) |
| 🎨 **Themes**: 18 looks, launcher styles, or make and share your own | 🎨 Theme in the top bar | [Themes and emotes](README-ADVANCED.md#themes-and-emotes) |

## 🔄 Staying up to date

Each system updates its own way (see its `README.md`): **Windows** from the RetroDuck window (**Update…**), **Linux / macOS** when `./start.sh` / `Start RetroDuck.command` starts (it asks; older folders: `./launch.sh` / `RetroDuck.command`), **Docker** by rebuilding with the new Docker zip. The updater installs this system's own package (`RetroDuck<release>_<System>.zip`); your settings, games and emulators are kept, replaced files are backed up first, and the download is checked before it's installed. What changed: [CHANGELOG.md](CHANGELOG.md).

## ☕ Support RetroDuck

RetroDuck is free and made by **Zephyrian**. If it brings you and your friends some fun:

- ☕ [Support it on Ko-fi](https://ko-fi.com/zephyrian)
- ▶ [Zephyrian on YouTube](https://www.youtube.com/@Zephyrian1st)

## Need help?

| Problem | Try this |
| --- | --- |
| The library tab is missing | Press **Unlock library** and enter the owner password. |
| A friend can't connect | Use the Internet (Cloudflare Tunnel) mode, or see *TURN* in the [advanced guide](README-ADVANCED.md#9-playing-over-the-internet). |
| The game lags for a friend far away | Try **Ghost** or **Race** mode (no lag), or lower **📶 Stream** quality. |
| The hub link opens some other page (for example "freej2me-web … Loading…") | Another program uses the same port. RetroDuck refuses to start and names it; close it or change **Port** in **Settings**. |
| An emulator shows ✖ | The window shows a **Setup needs a look** box with a fix button. |
| A game is missing from the library | Check its folder in **Settings → Consoles…**, and **Show hidden** in the library. |
| Lost your account | Import the file from **Export account** on the sign-in page. Without one, make a new account. |
| A duckling says it can't change library folders | That's on purpose: change them on the main hub; ducklings follow within a few seconds. |
| A station ignores my controller | The pad router reads Xbox-style controllers; use Steam Input (or DS4Windows) for others. In player mode, sign in first, then press A. |
| A PC never shows up on the MommaDock | Both must be on the same network, the PC needs `RH_NODE=1`, and on Unraid the MommaDock container must be on `br0` (Docker's default network can't hear the other ducks). |
| Phones can't open the Pond's link | The page warns when its link only works on the hub PC. Turn on ☰ Menu > 🏠 **Wi-Fi name**, open the Pond page from another device, or use the 🌍 Internet link. |
| Auto covers stopped arriving | `thumbnails.libretro.com` went empty in November 2026; this version gets covers from libretro's GitHub repos instead. Restart the hub. |

**Where to find everything else**

| You want… | Go to |
| --- | --- |
| Which setup fits you, step by step (home, cabinet, LAN party, NAS) | [NEWBIE.md](NEWBIE.md) |
| Every setting, the window's tabs, the command-line launcher | [Advanced guide §4-5, §11](README-ADVANCED.md#4-the-retroduck-window-launcher-and-admin-panel) |
| How lobbies, streaming, input and accounts work inside | [Architecture](README-ADVANCED.md#1-architecture-at-a-glance), [Internals](README-ADVANCED.md#13-internals-api-websocket-protocol-webrtc) |
| What's protected and how | [Security model](README-ADVANCED.md#12-security-model), [docs/SECURITY-LOCAL.md](docs/SECURITY-LOCAL.md) |
| Docker / NAS | [Docker and NAS](README-ADVANCED.md#10-docker-and-nas) |
| Ducklings, stations, MommaDock, nodes | [The RetroDuck family](README-ADVANCED.md#the-retroduck-family-words-used-in-this-guide) |
| Where files live, what to back up | [Files and folders](README-ADVANCED.md#14-files-and-folders) |
| More fixes | [Troubleshooting](README-ADVANCED.md#15-troubleshooting), [FIXLOG.md](FIXLOG.md) |

---

RetroDuck contains no games, BIOS files or keys. Only play games you own. GPL-3.0, see [LICENSE](LICENSE). Bundled libraries (EmulatorJS, TweetNaCl.js, qrcode-generator) keep their own licenses: see [Legal and license](README-ADVANCED.md#16-legal-and-license). RetroDuck isn't affiliated with the emulators, launchers (such as Quiver) or websites it works with: it's only a wrapper that links to them or starts what you installed ([Outside projects](README-ADVANCED.md#outside-projects)).
