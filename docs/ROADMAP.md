# WSHLinux roadmap

## 0.1.0 (готово)
- ES3 core, sparse big-endian memory, MIPS-I interpreter core.
- Hypercall ABI (exit/putc/getc/puts), demo program, self-tests (Node).
- WSH adapter (FSO, ADODB.Stream fallback, wscript→cscript relaunch).
- Single-file bundle with base64 payload marker.

## 0.2.0 — CPU для Linux/MIPS
- Исключения и векторы (`SYSCALL/BREAK`, адресные ошибки, счётчик CP0 Cause/EPC/Status).
- CP0: Count/Compare, TLB (Index/Random/EntryHi/EntryLo0/EntryLo1/Context/Wired),
  TLBWI/TLBWR/TLBR/TLBP, ERET; трансляция адресов и KSEG0/KSEG1/User-режимы.
- Unaligned `LWL/LWR/SWL/SWR`.
- MIPS32 инструкции, которые может генерировать gcc: SPECIAL2 `MUL/MADD/MSUB/CLZ/CLO`,
  `SEB/SEH/WSBH`, `EXT/INS`, `ROTR/ROTRV` (по мере появления в образе).
- Проверка на реальном ядре: ELF32-загрузчик (`vmlinux` или raw `vmlinuz`).

## 0.3.0 — минимальный Linux
- Сборка (в контейнере/на хосте) Linux/MIPS big-endian R3000-класса с урезанным
  конфигом (serial console, initramfs, paravirt PVD block driver как в LinuxCard/4004
  либо минимальный собственный драйвер).
- Устройства: DZ11-подобный UART (консоль + stdin), DS1287 RTC/таймер (16 Гц тик),
  DEC bus fault register, PVD hypercalls чтения/записи секторов.
- Initramfs со статическим busybox (`/bin/sh`), загрузка через `init=/bin/sh`.
- Host I/O: образ диска как файл/папка на стороне Windows (FSO/ADODB.Stream).

## 0.4.0 — юзабельность
- Доступ к хостовой папке как `/mnt/host` через hypercalls.
- Профилирование ES3: кэш декодирования, оптимизация доступа к памяти, уменьшение
  числа аллокаций; замер скорости на Node и на Windows/Wine.
- Единый файл с сжатием образа (собственный inflate на ES3) и проверкой на Win98/ME.
- Wine-тесты (`wine cscript //nologo ...`) и, по возможности, реальные Win98/XP в VM.

## Идеи после MVP
- Меню/лаунчер: выбор образа, rescue-режим busybox, монтирование хостовых дисков.
- Совместимость с ABI Linux/4004/LinuxCard для готовых образов.
- Другие гостевые ISA (ARM/RISC-V) — маловероятно, MIPS проще всего для ES3.
