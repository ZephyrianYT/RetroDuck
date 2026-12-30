#!/bin/sh
# RetroDuck one-click setup (macOS). Double-click it once (first time: right-click > Open > Open).
# Later: RetroDuck.command or the desktop icon. Opens the setup wizard in your browser with a one-time link that
# makes you this RetroDuck's owner. PC emulators for macOS come from each project's own site (the wizard links them).
cd "$(dirname "$0")" || exit 1
echo "RetroDuck setup: a desktop shortcut, then the setup wizard opens in your browser."
echo "Keep this window open while you play; Ctrl+C stops RetroDuck."
exec sh ./launch.sh --setup
