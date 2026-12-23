#!/bin/sh
# Boot rootfs_py in QEMU malta (full Linux VM) via initramfs: much faster than JS emulator.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
if [ ! -f vm/initrd_py.cpio.gz ]; then
  (cd rootfs_py && find . -print0 | cpio --null -o -H newc 2>/dev/null | gzip -1 > "$DIR/vm/initrd_py.cpio.gz")
fi
exec qemu-system-mipsel -M malta -cpu 24Kf -m 512 \
  -kernel vm/vmlinuz-6.1.0-47-4kc-malta \
  -initrd vm/initrd_py.cpio.gz \
  -append "console=ttyS0" \
  -nographic "$@"
