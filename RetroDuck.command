#!/bin/sh
# Double-click to start RetroDuck on macOS (opens in Terminal). First time: right-click > Open.
cd "$(dirname "$0")" || exit 1
exec sh ./launch.sh "$@"
