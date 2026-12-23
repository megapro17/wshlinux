#!/bin/sh
# Boot the Debian-mipsel rootfs with Python 3.11 (needs ~128 MiB emulated RAM).
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
exec node tools/run_node.js \
  --mem 128 \
  --disk images/rootfs_py.img \
  --boot images/kernel.b64 \
  "$@"
