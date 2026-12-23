#!/bin/sh
# Fast host run (Node): Linux/MIPS R3000 to busybox shell (~7 s).
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
exec node tools/run_node.js \
  --disk images/rootfs.img \
  --boot images/kernel.b64 \
  "$@"
