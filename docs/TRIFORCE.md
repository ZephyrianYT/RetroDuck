# Triforce arcade games (F-Zero AX, Mario Kart Arcade GP, Virtua Striker)

The Triforce is the arcade board Nintendo, Sega and Namco built on GameCube hardware. Mainline Dolphin plays it
since **Dolphin 2512-395** (February 2026), and RetroDuck hosts it like any other native console: **Arcade: Triforce
(Dolphin)**.

## 1. Dolphin new enough

RetroDuck uses the Dolphin in `emulators/dolphin/`. It must be **2512-395 or newer** (its `Sys` folder then has
`triforcetdb-en.txt`). The pre-flight check says so when yours is older. To update:

- open `emulators/dolphin/Dolphin.exe` by itself, **Help > Check for Updates** (Dev track), or
- download the newest development build from **dolphin-emu.org/download**, unzip it, and put its files in
  `emulators/dolphin/` (your settings live in Dolphin's own User folder, so they stay).

## 2. The games

Put your own Triforce dumps (`.iso`) in a folder called **`triforce`**. Either:

- `roms/triforce/` in the hub's folder, or
- a `triforce` folder **inside your GameCube library folder** (for example `GameCube/Games/triforce/`). RetroDuck
  lists everything in it under *Arcade: Triforce*, not under GameCube.

| Game | Notes |
| --- | --- |
| F-Zero AX | Rev C / D / E all boot. The seat-motor check may stop it at start-up on some revisions. |
| Mario Kart Arcade GP | Card reader and cabinet link aren't needed to play. |
| Mario Kart Arcade GP 2 | Waits for the camera (NamCam) on some versions: use a version or patch without it. |
| Virtua Striker 2002 / 4 / 4 Ver. 2006 | Boots; card features are optional. |
| F-Zero AX Monster Ride | Not supported by Dolphin yet. |

## 3. The firmware (segaboot.gcm), optional

Games start without it. It's needed for the cabinet's **test menu** (settings, coin options, free play). Put your
own `segaboot.gcm` in **`roms/bios/triforce/`** (or `roms/bios/dolphin/`). The first time you host a Triforce game,
RetroDuck copies it into Dolphin's `User/Triforce/` folder (it never replaces one that is already there).

## 4. Controls

Dolphin attaches the Triforce board to port 1 by itself; RetroDuck doesn't change the controller ports for these
games. The game reads GameCube pad 1, which RetroDuck maps to the host's Xbox-style controller:

| Game | Controls |
| --- | --- |
| Mario Kart Arcade GP 1 / 2 | wheel = left stick, accelerate = R, brake = L, item = A, cancel = B |
| F-Zero AX | wheel = left stick, accelerate = R, brake = L, boost = Y, views = D-pad |
| Virtua Striker 4 | move = left stick, short pass = A, long pass = X, shoot = B, dash = Y |

**Coin, Test and Service** are cabinet buttons: set them once in Dolphin, **Options > Configuration > Triforce >
Controllers > Configure** (for example Coin = Back/Select, Test = right stick click).

These are one-cabinet games: guests watch the stream and take turns (🎮 *Pass the controller* doesn't apply to native
games, so hand the seat over in the lobby).

## 5. Host it

1. **Play** tab > **Host a game** > search the game > its console shows *Arcade: Triforce (Dolphin)*.
2. **Open lobby**, then **Start match**. The pre-flight check runs first and shows anything missing.
3. Press **Share the window** and pick Dolphin.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "This Dolphin is too old for Triforce" | Update Dolphin (step 1). |
| Stuck on a check / error screen at boot | The game waits for cabinet hardware Dolphin doesn't emulate (motor, camera, link). Try another revision of the game. |
| The test menu says segaboot is missing | Put `segaboot.gcm` in `roms/bios/triforce/` (step 3). |
| The game shows under GameCube | The folder must be called `triforce` (any case). |
