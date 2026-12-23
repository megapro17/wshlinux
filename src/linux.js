/* ELF32 loader and Linux/MIPS DECstation boot setup.
 * Mirrors LinuxCard loader (c) 2021 Dmitry Grinberg, non-commercial use /
 * licensing@dmitry.gr, and Linux4004 loader/loadLinux.c.
 */
WL.loadELF32 = function (bus, bytes) {
    var isStr = (typeof bytes === "string");
    function byteAt(o) { return isStr ? bytes.charCodeAt(o) : bytes[o]; }
    function u16(o) { return byteAt(o) | (byteAt(o + 1) << 8); }
    function u32(o) {
        return (byteAt(o) | (byteAt(o + 1) << 8) | (byteAt(o + 2) << 16) | (byteAt(o + 3) << 24)) >>> 0;
    }
    var len = bytes.length;
    if (len < 52 || byteAt(0) !== 0x7f || byteAt(1) !== 0x45 ||
        byteAt(2) !== 0x4c || byteAt(3) !== 0x46) {
        return null;
    }
    if (byteAt(4) !== 1 || byteAt(5) !== 1) return null; /* ELF32 LE */
    var machine = u16(18);
    if (machine !== 8 && machine !== 10) return null; /* MIPS */
    var entry = u32(24);
    var phoff = u32(28);
    var phentsize = u16(42);
    var phnum = u16(44);
    var i, j;
    var loaded = 0;
    for (i = 0; i < phnum; i++) {
        var o = phoff + i * phentsize;
        if (o + 32 > len) return null;
        var ptype = u32(o);
        if (ptype !== 1) continue; /* PT_LOAD */
        var off = u32(o + 4);
        var paddr = u32(o + 12) & 0x1fffffff;
        var filesz = u32(o + 16);
        var memsz = u32(o + 20);
        if (off + filesz > len) return null;
        if (isStr) {
            bus.loadString(paddr, bytes, off, filesz);
        } else {
            for (j = 0; j < filesz; j++) bus.ramWrite8(paddr + j, bytes[off + j]);
        }
        if (memsz > filesz) bus.zero((paddr + filesz) >>> 0, memsz - filesz);
        loaded++;
    }
    if (!loaded) return null;
    return { entry: entry, loaded: loaded };
};

/* Install PROM stubs, DecPromVectors table, argv and boot registers.
 * Returns boot info { entry, argc, argvVa, vecsVa }.
 */
WL.setupLinuxBoot = function (machine, entry, cmdlineArgs) {
    var bus = machine.bus;
    var cpu = machine.cpu;
    var base = 0x80001000; /* VA; physical = base & 0x1fffffff */
    var pa = base & 0x1fffffff;
    var i;
    var j;

    function put32(va, val) { bus.ramWrite32((va & 0x1fffffff) >>> 0, val); }
    function putStr(va, s) {
        var k;
        for (k = 0; k < s.length; k++) bus.ramWrite8((va + k) & 0x1fffffff, s.charCodeAt(k));
        bus.ramWrite8((va + s.length) & 0x1fffffff, 0);
    }

    /* Write a PROM stub: li $at, code; jr $ra; .word HYPERCALL */
    var stubPa = 0x1000;
    function stubHyper(code) {
        var a = stubPa;
        bus.ramWrite32(a, (0x24010000 | (code & 0xffff)) >>> 0);
        bus.ramWrite32(a + 4, 0x03e00008 >>> 0); /* jr $ra */
        bus.ramWrite32(a + 8, 0x4f646776 >>> 0); /* hypercall in delay slot */
        stubPa += 16;
        return (0x80000000 | a) >>> 0;
    }
    function stubRet0() {
        var a = stubPa;
        bus.ramWrite32(a, 0x24020000 >>> 0); /* addiu v0, zero, 0 */
        bus.ramWrite32(a + 4, 0x03e00008 >>> 0);
        bus.ramWrite32(a + 8, 0);
        stubPa += 16;
        return (0x80000000 | a) >>> 0;
    }
    function stubRetM1() {
        var a = stubPa;
        bus.ramWrite32(a, 0x2402ffff >>> 0); /* addiu v0, zero, -1 */
        bus.ramWrite32(a + 4, 0x03e00008 >>> 0);
        bus.ramWrite32(a + 8, 0);
        stubPa += 16;
        return (0x80000000 | a) >>> 0;
    }
    function stubGetSysId() {
        var a = stubPa;
        bus.ramWrite32(a, 0x3c020001 >>> 0); /* lui v0, 1 -> 0x00010000 */
        bus.ramWrite32(a + 4, 0x03e00008 >>> 0);
        bus.ramWrite32(a + 8, 0);
        stubPa += 16;
        return (0x80000000 | a) >>> 0;
    }

    var fnGetchar = stubRetM1();
    var fnPrintf = stubHyper(0x101);
    var fnGetenv = stubHyper(0x102);
    var fnSlotAddr = stubRet0();
    var fnClearCache = stubRet0();
    var fnGetSysId = stubGetSysId();
    var fnGetMemBitmap = stubHyper(0x106);
    var fnGetTcInfo = stubRet0();

    /* DecPromVectors table at 0x80001200 (loader struct layout) */
    var vecsVa = 0x80001200;
    var vecPa = (vecsVa & 0x1fffffff) >>> 0;
    for (i = 0; i < 0x100; i += 4) bus.ramWrite32(vecPa + i, 0);
    put32(vecsVa + 0x24, fnGetchar);
    put32(vecsVa + 0x30, fnPrintf);
    put32(vecsVa + 0x64, fnGetenv);
    put32(vecsVa + 0x6c, fnSlotAddr);
    put32(vecsVa + 0x7c, fnClearCache);
    put32(vecsVa + 0x80, fnGetSysId);
    put32(vecsVa + 0x84, fnGetMemBitmap);
    put32(vecsVa + 0xa4, fnGetTcInfo);

    /* systype string for PROM getenv("systype") */
    var systypeVa = 0x80001380;
    putStr(systypeVa, "0x00010000");
    machine.systypeVa = systypeVa;

    if (!cmdlineArgs) {
        cmdlineArgs = [
            "console=ttyS0",
            "root=/dev/pvd3",
            "rootfstype=ext4",
            "ro",
            "init=/init",
            "lpj=31232"
        ];
    }
    /* argv[0] = program, argv[1] = "unused" (prom_init_cmdline starts at 2) */
    var all = ["vmlinux", "unused"];
    for (i = 0; i < cmdlineArgs.length; i++) all[all.length] = cmdlineArgs[i];

    var argvVa = 0x80001400;
    var strVa = 0x80001500;
    for (i = 0; i < all.length; i++) {
        put32(argvVa + i * 4, strVa);
        putStr(strVa, all[i]);
        strVa += all[i].length + 1;
    }

    /* CPU initial state (as after loader callWithGpVal) */
    for (i = 0; i < 32; i++) cpu.r[i] = 0;
    cpu.r[4] = all.length;       /* $a0 = argc */
    cpu.r[5] = argvVa;           /* $a1 = argv */
    cpu.r[6] = 0x30464354;       /* $a2 = REX magic */
    cpu.r[7] = vecsVa;           /* $a3 = prom vectors */
    cpu.r[28] = 0;               /* $gp */
    cpu.r[29] = 0x80fff000;      /* $sp */
    cpu.pc = entry >>> 0;
    cpu.npc = (entry + 4) >>> 0;
    cpu.inDelaySlot = false;
    cpu.status = 0;
    cpu.cause = 0;
    cpu.halted = false;
    cpu.exitCode = 0;
    return { entry: entry, argc: all.length, argvVa: argvVa, vecsVa: vecsVa };
};

/* Single-file composite payload: "WSL1" + u32 kernelLen + kernel +
 * u32 diskLen + disk (all little-endian), passed as a binary string. */
WL.unpackPayload = function (raw) {
    if (raw.length < 8 || raw.charCodeAt(0) !== 0x57 || raw.charCodeAt(1) !== 0x53 ||
        raw.charCodeAt(2) !== 0x4c || raw.charCodeAt(3) !== 0x31) {
        return { kernel: raw, disk: null };
    }
    function u32(o) {
        return (raw.charCodeAt(o) | (raw.charCodeAt(o + 1) << 8) |
                (raw.charCodeAt(o + 2) << 16) | (raw.charCodeAt(o + 3) << 24)) >>> 0;
    }
    var klen = u32(4);
    var koff = 8;
    var doff = koff + klen;
    if (doff + 4 > raw.length) return { kernel: raw, disk: null };
    var dlen = u32(doff);
    var disk = raw.substring(doff + 4, doff + 4 + dlen);
    return { kernel: raw.substring(koff, koff + klen), disk: disk };
};

/* In-memory PVD disk backed by a binary string (one char per byte). */
WL.makeDiskFromString = function (str) {
    var sectors = [];
    var i;
    for (i = 0; i + 512 <= str.length; i += 512) {
        sectors[sectors.length] = str.substring(i, i + 512);
    }
    return {
        getSize: function () { return sectors.length; },
        read: function (sec) {
            var s = sectors[sec];
            if (s === undefined) return null;
            var a = [];
            var k;
            for (k = 0; k < 512; k++) a[k] = s.charCodeAt(k) & 0xff;
            return a;
        },
        write: function (sec, data) {
            var s = "";
            var k;
            for (k = 0; k < 512; k++) s += String.fromCharCode(data[k] & 0xff);
            sectors[sec] = s;
            return true;
        }
    };
};
