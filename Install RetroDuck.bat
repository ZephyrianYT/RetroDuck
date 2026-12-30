@echo off
setlocal
rem RetroDuck one-click setup. Double-click this the first time; after that use the RetroDuck shortcut or launch.bat.
cd /d "%~dp0"
title RetroDuck setup
echo.
echo   RetroDuck setup
echo   ===============
echo   1. Checks for Python and Node.js. If one is missing, it asks first, downloads it from the
echo      official site and checks it ^(checksum, publisher signature, Defender scan^) before installing.
echo   2. Asks whether you want a RetroDuck shortcut on your desktop.
echo   3. Starts RetroDuck and opens the setup wizard in your browser. Sign in there and it makes you the
echo      owner of this RetroDuck, then you pick emulators and free games to download ^(official sites only,
echo      each one checked before use^).
echo.
echo   Space: RetroDuck about 50 MB, each PC emulator 0.1 to 0.4 GB, plus your own games.
echo   Keep this window open while you play. Close it ^(or press Ctrl+C^) to stop RetroDuck.
echo.
pause
call "%~dp0launch.bat" --setup
