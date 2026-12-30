#!/bin/sh
# RetroDuck one-click setup (Linux). Run it once:  ./install.sh   (later: ./launch.sh or the desktop icon)
# 1. asks for a desktop shortcut  2. starts RetroDuck  3. opens the setup wizard in your browser with a one-time
# link that makes you this RetroDuck's owner, where you pick emulators and free games to download (official sites
# only, each checked first). Needs Python 3 and Node.js 18+ (your package manager has both).
cd "$(dirname "$0")" || exit 1
echo "RetroDuck setup: a desktop shortcut, then the setup wizard opens in your browser."
echo "Keep this terminal open while you play; Ctrl+C stops RetroDuck."
exec sh ./launch.sh --setup
