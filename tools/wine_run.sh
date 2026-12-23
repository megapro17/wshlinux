#!/bin/sh
# Run WSHLinux under Wine (uses a Wine runner from Bottles if available).
# Usage: tools/wine_run.sh --test
#        WINE_BIN=/path/to/bin/wine WINEPREFIX=... tools/wine_run.sh --test
set -e
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

if [ -z "$WINE_BIN" ]; then
    for w in "$HOME"/.var/app/com.usebottles.bottles/data/bottles/runners/*/bin/wine; do
        if [ -x "$w" ]; then WINE_BIN="$w"; break; fi
    done
fi
if [ -z "$WINE_BIN" ] || [ ! -x "$WINE_BIN" ]; then
    echo "wine runner not found; set WINE_BIN=/path/to/bin/wine" >&2
    exit 127
fi

WINEPREFIX=${WINEPREFIX:-"$HOME/.cache/wshlinux-wine"}
WINEDEBUG=${WINEDEBUG:--all}
export WINEPREFIX WINEDEBUG
exec "$WINE_BIN" cscript //nologo dist/wshlinux.js "$@"
