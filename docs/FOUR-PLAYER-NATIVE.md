# 4 players on native emulators

> 📺 **Video guide coming soon** on [Zephyrian's YouTube channel](https://www.youtube.com/@Zephyrian1st).

When you host a game that runs in a desktop emulator (PS2, PS3, Switch, GameCube, Wii U…), your PC runs the game and streams it to your friends. Their controllers come back to your PC as **virtual Xbox 360 controllers**, one per seat, in seat order:

| Seat | Controller the emulator sees |
| --- | --- |
| P1 (you) | Your own Xbox controller: XInput controller 1 |
| P2 | Guest's virtual Xbox 360 pad: XInput controller 2 |
| P3 | XInput controller 3 |
| P4 | XInput controller 4 |

Each guest always gets the same pad for as long as they hold their seat. Guests need nothing installed: no emulator, no game, no drivers.

## One-time setup on the host's PC

1. **ViGEmBus driver.** It makes the virtual Xbox pads. Get the installer from the official releases page, [github.com/nefarius/ViGEmBus/releases](https://github.com/nefarius/ViGEmBus/releases), and run it.
2. **vgamepad.** It lets RetroDuck talk to that driver. In a terminal, run `py -m pip install vgamepad`.
3. **Restart RetroDuck.**
4. **Plug in your own Xbox controller before you start the lobby**, so it's controller 1. A PlayStation or Switch pad works too if Steam Input or DS4Windows presents it as an Xbox controller.

RetroDuck checks all of this for you. Before a native game starts, its first-time check shows a **🎮 4-player controllers** line:

- ✅ *Guests get virtual Xbox 360 pads, and your Xbox pad is player 1*: you're ready.
- ⚠️ *Guests will press keyboard keys*: ViGEmBus or vgamepad is missing (steps 1–3 above).
- ⚠️ *No Xbox (XInput) controller of yours was found*: plug yours in (step 4), or the first guest becomes player 1.

> Several Pythons on one PC? RetroDuck now picks the one that has vgamepad by itself, so a Store Python without vgamepad doesn't drop your guests to keyboard keys anymore.

## Emulators RetroDuck sets up for you

Press **Set up and start** in the first-time check. RetroDuck maps the players in the game to Xbox pads 1–4. It backs up every file it changes first (`backup/provision-<date>/`), and it never replaces a controller setting you made yourself.

| Emulator | What RetroDuck sets |
| --- | --- |
| **PCSX2** (PS2) | Turns on XInput. Maps P1 → port 1, P2 → port 2 *and* multitap slot 1B, P3 → 1C and P4 → 1D, with the multitap on port 1 for 3–4 players. Two-player games and multitap games both find everyone. |
| **RPCS3** (PS3) | Sets the players in the game (you + seated guests) to the XInput handler, "XInput Pad #n". A player is only filled in while it's still empty and RetroDuck never set it; once you change it in RPCS3 > Pads (even back to Null) it's yours. A player RetroDuck set up for an earlier game and nobody sits in now goes back to Null, unless you changed it. |
| **Ryujinx** (Switch) | Adds a Pro Controller for each seated guest (Player 2 on) on their virtual Xbox pad. Your Player 1 stays as you set it. An entry you change or delete is yours; one RetroDuck added for an earlier game and nobody sits in now is removed again, unless you changed it. |
| **Dolphin** (GameCube) | GameCube ports 1–4 = Xbox pads 1–4. |
| **Cemu** (Wii U) | Controllers 1–4 = Xbox pads 1–4. |
| **Xenia** (Xbox 360) | Reads Xbox pads 1–4 by itself. |
| **TeknoParrot** (arcade) | XInput input for the game profile. |

**Why XInput and not SDL:** with SDL, Windows lists the guests' virtual Xbox 360 pads *before* a real Xbox One or Series controller, so "SDL controller 0" can turn out to be a guest. XInput keeps your controller as number 1. If an emulator still has your Player 1 on an SDL device, the first-time check warns you and says how to switch it.

## Emulators you set up once by hand

RetroDuck can't write these yet. The first-time check shows the same steps.

- **Eden / Citron / Sudachi** (Switch): *Emulation → Configure → Controls*. For Players 1–4, tick **Connected**, set the input device (your pad for Player 1, then the guests' "Xbox 360 Controller" 0, 1 and 2), and set Controller Type to **Pro Controller**. Save it as an input profile.
- **xemu** (Xbox): *Machine → Input*. Port 1 = your pad, Ports 2–4 = the three "Xbox 360 Controller" entries.
- **Flycast** (Dreamcast): *Settings → Controls*. Ports A–D = Sega Controller, one gamepad each: yours on A, the guests' on B, C and D.
- **Project64** (N64): *Options → Configure Controller Plugin*. Pick the Project64 Input (or N-Rage) plugin and set Controllers 1–4 to XInput controllers 1–4.
- **shadPS4** (PS4): a controller only counts when a user is set up for its player. In the shadPS4 launcher's user settings, add users for Players 2–4. shadPS4 hands out pads in the order Windows lists them, so if a guest ends up as player 1, plug your own pad in after the guests are seated. Empty seats never get a virtual pad on PS3, PS4 or Switch, so playing alone your own pad is the only one.

The guests' virtual pads only exist while they hold a seat. Do this setup once while friends are seated (or during a test lobby), then save it.

## If something's off

- **A guest moves player 1:** your own controller wasn't XInput controller 1. Plug it in before starting the lobby, or switch the emulator's Player 1 from SDL to XInput.
- **Only two players in a PS2 multitap game:** that game wants the multitap in port 2. Turn on *Multitap on Port 2* in PCSX2's controller settings for that game.
- **Guests' buttons do nothing at all:** check the first-time check's 🎮 line. If it says keyboard keys, ViGEmBus or vgamepad is missing.
