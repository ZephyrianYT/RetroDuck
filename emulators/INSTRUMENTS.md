# Guitars, drum kits and dance mats (Guitar Hero, Rock Band, DDR)

These games run in the native emulators on the host's PC (PS2: PCSX2, Wii: Dolphin, PS3: RPCS3). EmulatorJS in the
browser can't run them.

## Instruments plugged into the host's PC

Set them up in the emulator itself, as you would without Retro Hub. Retro Hub doesn't get in the way.

## Friends playing over the stream

1. Each friend opens **🎸 Instruments** in the hub (☰ menu, or *Sound, controls & stream* in a lobby).
   - **Xbox 360 instruments**: usually nothing to do (*Automatic*). Check them in **Test**.
   - **PS3, Wii and Rock Band / Guitar Hero USB dongles**: press **🎸 Guitar** or **🥁 Drums** and press each part once.
2. On the host's PC each friend's seat is a **virtual Xbox 360 controller** (needs ViGEmBus + `vgamepad`, see
   `requirements-native.txt`; keyboard mode can't carry instruments). The parts always land on the same buttons:

| Guitar | Virtual Xbox button |   | Drums | Virtual Xbox button |
| --- | --- | --- | --- | --- |
| Green fret | A | | Green pad | A |
| Red fret | B | | Red pad | B |
| Yellow fret | Y | | Yellow pad | Y |
| Blue fret | X | | Blue pad | X |
| Orange fret | LB | | Bass (kick) pedal | LB |
| Strum up / down | D-pad up / down | | Orange cymbal (GH kits) | RB |
| Start | Start | | Start | Start |
| Star Power (button or tilt) | Back | | Select | Back |
| Whammy | Right stick, right | | | |

3. In the emulator, give that virtual controller to the player's port and map it to the emulator's guitar / drums,
   using the table. Menu names change between versions; look for these:
   - **RPCS3 (PS3)**: *Pads* → the player's tab → handler *XInput*, the virtual controller → device class **Guitar**
     (or **Drums**) → map the buttons. Several instruments at once have had issues in some RPCS3 versions; give each
     player their own port and check each one.
   - **PCSX2 (PS2)**: *Settings → Controllers* → the player's port → controller type **Guitar** → map the buttons
     (a per-game input profile keeps your normal pad setup untouched). Drum kits are USB devices: *Settings → USB*.
   - **Dolphin (Wii)**: *Controllers* → *Wii Remote* → *Emulated* → *Configure* → *Extension*: **Guitar** or
     **Drum Kit** → map the buttons.
   - **Xenia (Xbox 360)**: 360 music games expect a real guitar or drum kit, and a virtual controller is a normal
     gamepad, so friends' instruments may not be accepted there.
4. **Lag**: friends see and hear the stream a little late. Have each player run the game's own **audio / video
   calibration** once (it's in every Guitar Hero and Rock Band). The host's own instruments don't need it.

# Dance mats (DDR, StepMania)

USB dance mats show up as a gamepad. Some work on *Automatic*; most need a one-time setup.

1. Each player opens **🎸 Instruments**, presses **💃 Dance mat** next to their mat and steps on each arrow once
   (then Start, and optionally Select and the four corners).
2. The **Test** box shows the mat. Step on two arrows at once to check jumps. It also says what the mat can't do:
   - **Arrows are separate buttons**: every jump works.
   - **Arrows come in as a D-pad (hat)**: diagonal jumps (▲+▶) work, but ◀+▶ and ▲+▼ can't be sent together. That's
     the mat or its adapter, not Retro Hub. If it has a mode switch (or a "PC" / "button" mode), try that and set it up again.
3. The mat then works as that player's controller everywhere: in lobbies, in browser games and on the host's PC.

| Mat | Retro Hub / browser (RetroPad) | PlayStation games | Virtual Xbox button (host's PC) |
| --- | --- | --- | --- |
| ◀ ▼ ▲ ▶ | D-pad | D-pad | D-pad |
| Start / Select | Start / Select | Start / Select | Start / Back |
| Top-left corner | B | ✕ | A |
| Top-right corner | A | ○ | B |
| Bottom-left corner | X | △ | Y |
| Bottom-right corner | Y | □ | X |

Where to play:
- **PlayStation DDR in the browser** (EmulatorJS, PS1): the mat is the player's controller, nothing else to set up.
- **PS2 DDR (PCSX2) / Xbox DDR Ultramix (xemu)** on the host's PC: friends' mats arrive as a virtual Xbox 360
  controller with the arrows on the D-pad, which these games read like a normal controller. Give each player's virtual
  controller its own port in the emulator's controller settings.
- **StepMania Online** (Off Site Games, *Music & Rhythm*): a free browser StepMania by another developer. It reads the
  mat itself, so set it up in its own settings. It runs on its own website and has Google Analytics.
- **Lag**: in a dance game use its timing / offset setting (StepMania: global offset; DDR: timing adjust). With several
  players on one computer, **⏱ Lag test** in 🎸 Instruments evens out slow and fast controllers.
