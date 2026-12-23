# images

- `kernel.b64` — base64 Linux 4.4.292/MIPS R3000 LE `vmlinux` (Linux/4004/LinuxCard).
- `rootfs.img` — PVD disk image: MBR partition 3 (ext4, no journal) with busybox + `/init` + all busybox applets.
- `rootfs.b64` — base64 of `rootfs.img` (used by WSH when `ADODB.Stream` is unavailable, e.g. MicroXP XP / Wine).

`dist/wshlinux_single.js` already embeds both kernel and `rootfs.img` in a single composite payload (`WSL1`).
