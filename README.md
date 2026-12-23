# WSHLinux

Linux/MIPS (R3000 LE) emulator written in **ES3 JScript** and runnable out of
the box via Windows Script Host (`cscript.exe`) — Windows 98/2000/XP..11 and
Wine. A single self-contained `.js` file (~10.5 MiB) contains the emulator,
Linux 4.4.292/MIPS kernel and a busybox rootfs; double-click and get a Linux
shell.

> Status: working prototype. Verified on Linux (Node), Wine, and real
> MicroXP 0.82 (Windows XP) in QEMU: `WSHLinux.bat` boots to busybox shell in
> ~2.5 min and executes commands (`uname -a` → `Linux uMIPS 4.4.292+ ... mips`).
> Real Windows 98/2000/7/10/11 hardware is still to be tested by users.

## Quick start (Windows)

Option A — single file, firmly self-contained:

1. Download `dist/wshlinux_single.js` (or clone repo).
2. Double-click it. `.js` is associated with WSH (`wscript.exe`); the script
   detects the GUI host and relaunches itself under `cscript.exe` in a console
   window (via `WScript.Shell.Run`).
3. Wait ~2–3 min on XP-era PCs (kernel boot is ~32M MIPS instructions; WSH
   JScript executes ~65–75k instr/s). At `/ #` type commands (line-based;
   press Enter after each line).

If `.js` is associated with an editor or blocked by policy:

Option B — folder + launcher:

```bat
win\WSHLinux.bat
```

It uses `dist\wshlinux.js` + `images\kernel.b64` + `images\rootfs.img` (or
`rootfs.b64` when `ADODB.Stream` is absent, e.g. MicroXP/Wine). Keep the
folder structure.

No network, no Python in the busybox image; root is mounted read-only. This is
an offline rescue/demo Linux, not a WSL replacement.

## Demo commands

See `docs/DEMO.md` (proves real Linux/MIPS: `/proc/cpuinfo` shows R3000,
`/proc/partitions` shows `pvd3`, `dmesg` shows DECstation/DZ11/ext4, plus awk
math, `/dev/urandom`, sha256sum, tar, busybox applets).

## Host run (Node, fast)

Needs `node` (any recent version; the core is ES3 and also runs under WSH).
The dev runner is `tools/run_node.js` (Node adapter); the WSH build is in
`dist/wshlinux.js`.

```sh
./run.sh                # boots busybox rootfs (~7 s) with interactive input
./run.sh --mem 64       # 64 MiB emulated RAM
./run.sh --steps 150000000   # limit instructions for scripted runs
printf 'echo HI; exit\n' | ./run.sh --steps 120000000
node tools/run_node.js --test   # smoke test: WSH Linux OK
node tools/test.js              # 23+ self-tests
```

Build:

```sh
node tools/build.js                 # dist/wshlinux.js (bundle)
node tools/build.js --single        # dist/wshlinux_single.js (emulator+kernel+rootfs)
```

## Architecture

- `src/cpu.js` — MIPS R3000/MIPS32r2 LE interpreter ported from LinuxCard's
  `cpu.c` (exceptions, CP0, TLB, delay slots, LWL/LWR/SWL/SWR, MULT/DIV,
  CLZ/CLO, MADD/MSUB, ROTR/ROTRV, MOVF/MOVT, MFHC1/MTHC1, COP3 hypercalls).
- `src/fpu.js` — MIPS FPU (S/D/W arithmetic/compare/convert, FCR/FCC).
- `src/devices.js` — DZ11 UART (4 lines), DS1287 RTC, DEC bus error/write-buffer.
- `src/memory.js` — sparse little-endian 32-bit bus with MMIO regions.
- `src/linux.js` — ELF32 loader, DECstation/REX PROM stubs, boot setup,
  single-file `WSL1` payload unpacker, in-memory PVD disk.
- `src/machine.js` — machine + LinuxCard hypercalls (console, storage, memory
  map, PROM printf/getenv/getmembitmap, PS/2-free console input, ANSI filter).
- `src/io_wsh.js` — WSH adapter: cscript stdout, FSO, ADODB.Stream fallback to
  base64, `wscript → cscript` relaunch, line-based console input.
- `tools/run_node.js` — Node adapter: raw non-blocking TTY input, live echo,
  Ctrl+] exits; file-backed PVD disk.
- `win/WSHLinux.bat`, `win/WSHLinux98.bat` — launchers (XP..11 and 95/98/ME).
- `images/` — kernel, busybox rootfs (ext4 partition 3 on PVD disk).
- `docs/DEMO.md` — commands to demonstrate Linux/usefulness.

## What works / limitations

- **Works**: real Linux 4.4.292/MIPS kernel boots to busybox shell; all 269
  busybox applets linked in `/bin`; `/proc`, `/sys`, `/dev` mounted; `/init`
  sets `TERM=dumb`; CPU/FPU/TLB/interrupts/DZ11/RTC/PVD disk; single-file
  payload with embedded rootfs; Wine and Windows XP (MicroXP) tested.
- **Input**: WSH is line-based (type line + Enter); Node TTY is
  character-by-character raw mode (Ctrl+] quits). Wine's cscript lacks StdIn,
  so interactive input under Wine doesn't work (use `--input`/`--steps`).
- **No network** in this kernel (`CONFIG_NET` not set). The busybox image has no Python.
- Python 3.11 (Debian-mipsel) is in `images/rootfs_py.img` (~80 MiB):
  - `./run_py.sh` — boots it in the Node emulator (`--mem 128`), slow but works:
    `python3 -c "print(123)"`, math, lists, pyc stdlib.
  - `./qemu_py.sh` — boots the same rootfs in QEMU `malta` via included
    `vm/vmlinuz-6.1.0-47-4kc-malta` + `vm/initrd_py.cpio.gz` (~3.5 s, much
    faster; `Ctrl+A x` to exit).
  - `qemu-mipsel -L rootfs_py ...` or `-L rootfs_py` is the fastest way for
    single binaries, but the extracted `rootfs_py/` directory is not in git.
- Root is mounted `ro`; writing to `/` fails by design.
- Windows XP: full boot ~2.5 min; Win98/ME have old JScript and slower
  base64 decode (use `.b64` fallback; untested on real hardware yet).

## Attribution / license

See `LICENSE`. Portions derived from Dmitry Grinberg's LinuxCard (2021) and
Linux/4004 (2024): free for non-commercial use, credit required; commercial
use — contact@dmitry.gr. Kernel is Linux 4.4.292 (GPLv2) with LinuxCard
patches. Bundled Debian busybox retains its licenses.
