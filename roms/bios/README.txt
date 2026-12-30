Retro Hub BIOS folder
=====================

Put your OWN BIOS, firmware and key files here, one folder per console. Retro Hub never downloads or ships
any of them: dump them from hardware you own.

Before each game Retro Hub copies what the emulator needs to the right place (it never replaces a file that
is already there), or tells you exactly which file to pick when the emulator must install it itself.
The hub's 📖 Setup guide (☰ Menu > Setup guide > BIOS) shows the same table.

  bios/                     arcade BIOS sets (neogeo.zip, pgm.zip ...) for FBNeo and MAME 2003-Plus,
  bios/all_mame_bios/         here or in any sub-folder
  bios/ps2/                 PS2 BIOS .bin (+ .mec / .nvm)        -> copied into PCSX2's bios folder
  bios/triforce/            segaboot.gcm (Triforce test menu)    -> copied into Dolphin's User/Triforce folder
    (or bios/dolphin/)
  bios/switch/              prod.keys, title.keys                -> copied for Ryujinx / Eden
                            Firmware x.y.z.zip                   -> the hub names the newest one to install
  bios/wiiu/                keys.txt                             -> copied next to Cemu
  bios/ps3/                 PS3UPDAT.PUP (free, playstation.com) -> install in RPCS3: File > Install Firmware
  bios/psv/                 PSVUPDAT.PUP, PSP2UPDAT.PUP          -> install in Vita3K: File > Install Firmware
  bios/xemu/                mcpx_1.0.bin, flash BIOS, HDD image  -> set once in xemu: Machine > Settings > System
  bios/<any folder>/        RetroArch core BIOS (Amiga Kickstart, 5200.rom, palmos40-en-m500.rom ...)
                                                                 -> copied into RetroArch's system folder

Folder names are not case-sensitive. Files in sub-folders are found too (up to 3 levels).
