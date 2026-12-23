/* Machine: MIPS R3000 + DECstation-like devices + LinuxCard hypercalls.
 * Disk accessor (if provided): { getSize(): sectors, read(sec): byte[512]|null,
 * write(sec, bytes): bool }.
 */
WL.Machine = function (io, opts) {
    opts = opts || {};
    this.io = io;
    this.bus = new WL.Bus(opts.ramSize || 0x01000000);
    this.decBus = new WL.DecBus();
    this.cpu = new WL.CPU(this.bus, this.decBus);
    this.disk = opts.disk || null;
    this.systypeVa = 0;
    this.stopOnPanic = false;
    this.shellReady = false;
    this._awaitingPrompt = false;
    this._tail = "";
    this._escState = 0;
    this._escBuf = "";
    var self = this;

    /* DEC bus regions (LinuxCard decBus.c) */
    var decErr = {
        access: function (off, size, write, val) {
            return self.decBus.accessErrorReporter(off, size, write, val);
        }
    };
    var decWb = {
        access: function (off, size, write, val) {
            return self.decBus.accessWriteBuffer(off, size, write, val);
        }
    };
    this.bus.addDevice(0x17000000, 0x01000000, decErr);
    this.bus.addDevice(0x1e000000, 0x01000000, decWb);

    /* DZ11 UART: console output goes to host io; input fed via feedChar() */
    this.dz11 = new WL.DZ11(this.cpu, function (line, ch) {
        self.consoleOut(ch);
    });
    this.bus.addDevice(0x1c000000, 0x01000000, this.dz11);

    /* DS1287 RTC */
    this.ds1287 = new WL.DS1287(this.cpu);
    this.bus.addDevice(0x1d000000, 0x01000000, this.ds1287);

    this.cpu.onHypercall = function (cpu) {
        return self.hypercall(cpu);
    };
};

WL.Machine.prototype.consoleOut = function (ch) {
    ch = ch & 0xff;
    /* Strip ANSI/VT escape sequences (guest TERM=dumb; DSR queries etc). */
    if (this._escState === 1) {
        if (ch === 91) { /* '[' CSI */
            this._escState = 2;
            this._escBuf = "";
            return;
        }
        this._escState = 0;
        return;
    }
    if (this._escState === 2) {
        if (ch >= 0x40 && ch <= 0x7e) {
            this._escState = 0;
        }
        return;
    }
    if (ch === 27) {
        this._escState = 1;
        return;
    }
    this._tail = (this._tail + String.fromCharCode(ch)).slice(-96);
    if (!this.shellReady) {
        if (this._tail.indexOf("/ #") >= 0 || this._tail.indexOf("can't access tty") >= 0) {
            this.shellReady = true;
        }
    }
    if (this._awaitingPrompt && this._tail.length >= 2) {
        if (this._tail.slice(-4) === "/ # " || this._tail.slice(-4) === ">>> " ||
            this._tail.slice(-2) === ">>>" || this._tail.slice(-5) === "help>") {
            this._awaitingPrompt = false;
        }
    }
    if (ch === 10) {
        this.io.writeChar("\r");
        this.io.writeChar("\n");
    } else {
        this.io.writeChar(String.fromCharCode(ch));
    }
};

WL.Machine.prototype.feedChar = function (ch, line) {
    if (line === undefined) line = 0;
    this.dz11.charRx(line, ch & 0xff);
};

WL.Machine.prototype.feedString = function (s, line) {
    var i;
    for (i = 0; i < s.length; i++) this.feedChar(s.charCodeAt(i), line);
};

WL.Machine.prototype.bootRaw = function (va, bytes) {
    va = va >>> 0;
    this.bus.loadBytes(va & 0x1fffffff, bytes);
    var i;
    for (i = 0; i < 32; i++) this.cpu.r[i] = 0;
    this.cpu.pc = va;
    this.cpu.npc = (va + 4) >>> 0;
    this.cpu.inDelaySlot = false;
    this.cpu.status = 0;
    this.cpu.cause = 0;
    this.cpu.halted = false;
    this.cpu.exitCode = 0;
    this.cpu.failed = null;
};

WL.Machine.prototype.loadBytes = function (addr, bytes) {
    this.bus.loadBytes((addr & 0x1fffffff) >>> 0, bytes);
};

WL.Machine.prototype.bootLinux = function (elfBytes, cmdlineArgs) {
    var info = WL.loadELF32(this.bus, elfBytes);
    if (!info) return null;
    var boot = WL.setupLinuxBoot(this, info.entry, cmdlineArgs);
    boot.loaded = info.loaded;
    return boot;
};

/* Read a C string from guest memory (KSEG0/KSEG1 virtual or physical). */
WL.Machine.prototype.readCString = function (va, maxLen) {
    var pa = (va & 0x1fffffff) >>> 0;
    var s = "";
    var i;
    if (maxLen === undefined) maxLen = 4096;
    for (i = 0; i < maxLen; i++) {
        var c = this.bus.ramRead8((pa + i) >>> 0);
        if (c === 0) break;
        s += String.fromCharCode(c);
    }
    return s;
};

WL.Machine.prototype.promPrintf = function (cpu) {
    var pa = (cpu.r[4] & 0x1fffffff) >>> 0;
    var args = [cpu.r[5] >>> 0, cpu.r[6] >>> 0, cpu.r[7] >>> 0];
    var argIdx = 0;
    var sp = cpu.r[29] >>> 0;
    var stkIdx = 0;
    var bus = this.bus;
    var self = this;
    function nextArg() {
        if (argIdx < 3) return args[argIdx++] >>> 0;
        var p = ((sp + 16 + stkIdx * 4) >>> 0) & 0x1fffffff;
        stkIdx++;
        return bus.ramRead32(p) >>> 0;
    }
    var out = "";
    var i = 0;
    var c;
    while (true) {
        c = bus.ramRead8((pa + i) >>> 0);
        i++;
        if (c === 0) break;
        if (c !== 37) { out += String.fromCharCode(c); continue; }
        /* parse format: flags/width/precision/length up to conversion */
        var spec = "";
        var conv;
        var guard = 0;
        while (guard++ < 16) {
            conv = bus.ramRead8((pa + i) >>> 0);
            i++;
            if (conv === 0) break;
            if ((conv >= 48 && conv <= 57) || conv === 45 || conv === 43 ||
                conv === 32 || conv === 35 || conv === 46 || conv === 108 ||
                conv === 104) {
                spec += String.fromCharCode(conv);
            } else break;
        }
        if (conv === 37) { out += "%"; continue; }
        if (conv === 115) { /* %s */
            var ptr = nextArg();
            out += self.readCString(ptr, 8192);
            continue;
        }
        if (conv === 99) { /* %c */
            out += String.fromCharCode(nextArg() & 0xff);
            continue;
        }
        if (conv === 100 || conv === 105) {
            var sd = nextArg() | 0;
            out += String(sd);
            continue;
        }
        if (conv === 117) {
            out += String(nextArg() >>> 0);
            continue;
        }
        if (conv === 120 || conv === 88 || conv === 112) {
            var hv = nextArg() >>> 0;
            var hs = hv.toString(16);
            if (conv === 88) hs = hs.toUpperCase();
            /* zero-pad if spec has leading zero + width */
            var m = /^0([0-9]+)/.exec(spec);
            if (m) {
                while (hs.length < parseInt(m[1], 10)) hs = "0" + hs;
            }
            out += (conv === 112 ? "0x" : "") + hs;
            continue;
        }
        if (conv === 111) {
            out += (nextArg() >>> 0).toString(8);
            continue;
        }
    }
    var k;
    for (k = 0; k < out.length; k++) this.consoleOut(out.charCodeAt(k) & 0xff);
    return true;
};

WL.Machine.prototype.hypercall = function (cpu) {
    var num = cpu.r[1] >>> 0; /* $at */
    var a0 = cpu.r[4] >>> 0;
    var a1 = cpu.r[5] >>> 0;
    var i;
    var blk;
    var pa;
    var data;
    var ret;

    switch (num) {
    case 0: /* H_GET_MEM_MAP: bitmap of 16MiB chunks */
        var chunks = Math.floor(this.bus.ramSize / 0x01000000);
        if (a0 === 0) ret = chunks; /* number of bits/chunks */
        else if (a0 === 1) ret = 0x01000000; /* each bit means 16MiB */
        else if (a0 >= 2) {
            var wi = a0 - 2;
            ret = 0;
            var b;
            for (b = 0; b < 32; b++) {
                if (wi * 32 + b < chunks) ret |= (1 << b);
            }
        } else ret = 0;
        cpu.r[2] = ret | 0;
        return true;
    case 1: /* H_CONSOLE_WRITE */
        this.consoleOut(a0 & 0xff);
        return true;
    case 2: /* H_STOR_GET_SZ */
        ret = 0;
        if (this.disk) {
            try { ret = this.disk.getSize() >>> 0; } catch (e) { ret = 0; }
        }
        cpu.r[2] = ret | 0;
        return true;
    case 3: /* H_STOR_READ */
        blk = a0;
        pa = a1 & 0x1fffffff;
        ret = 0;
        if (this.disk && pa + 512 <= this.bus.ramSize) {
            try { data = this.disk.read(blk); } catch (e2) { data = null; }
            if (data && data.length >= 512) {
                for (i = 0; i < 512; i++) this.bus.ramWrite8(pa + i, data[i]);
                ret = 1;
            }
        }
        cpu.r[2] = ret;
        return true;
    case 4: /* H_STOR_WRITE */
        blk = a0;
        pa = a1 & 0x1fffffff;
        ret = 0;
        if (this.disk && pa + 512 <= this.bus.ramSize) {
            data = [];
            for (i = 0; i < 512; i++) data[i] = this.bus.ramRead8(pa + i);
            try { ret = this.disk.write(blk, data) ? 1 : 0; } catch (e3) { ret = 0; }
        }
        cpu.r[2] = ret;
        return true;
    case 5: /* H_TERM */
        cpu.halted = true;
        cpu.exitCode = 0;
        return true;
    case 0x101: /* PROM printf */
        return this.promPrintf(cpu);
    case 0x102: /* PROM getenv("systype") */
        ret = this.readCString(a0, 256);
        if (ret === "systype") cpu.r[2] = this.systypeVa | 0;
        else cpu.r[2] = 0;
        return true;
    case 0x106: /* PROM getmembitmap(out): one 0xff byte per 16MiB */
        pa = (a0 & 0x1fffffff) >>> 0;
        var nchunks = Math.floor(this.bus.ramSize / 0x01000000);
        this.bus.ramWrite32(pa, 0x00200000); /* pagesize = eachBitSz/8 = 2MiB */
        for (i = 0; i < nchunks; i++) this.bus.ramWrite8((pa + 4 + i) >>> 0, 0xff);
        cpu.r[2] = nchunks;
        return true;
    default:
        cpu.failed = "unknown hypercall " + num + " at pc=" + WL.util.hex32(cpu.pc);
        cpu.halted = true;
        return false;
    }
};

WL.Machine.prototype.run = function (maxSteps) {
    var n = 0;
    var cpu = this.cpu;
    var io = this.io;
    var pollCountdown = 65536;
    var pollPages = [0x80079000, 0x8007a000, 0x80046000];
    if (maxSteps === undefined) maxSteps = 500000000;
    while (!cpu.halted && n < maxSteps) {
        cpu.step();
        n++;
        if ((n & 0x3ff) === 0) this.ds1287.step(1);
        if (io && io.pollInput && this.shellReady && --pollCountdown <= 0) {
            var nonblock = io.pollInputNonBlocking === true;
            pollCountdown = nonblock ? 4096 : 65536;
            if (nonblock) {
                if (!cpu.halted) {
                    try { io.pollInput(this); } catch (ePoll) { }
                }
            } else {
                var pc = cpu.pc >>> 0;
                var page = (pc & 0xfffff000) >>> 0;
                var idle = false;
                var pi;
                for (pi = 0; pi < pollPages.length; pi++) {
                    if (page === pollPages[pi]) { idle = true; break; }
                }
                if (idle && !cpu.halted) {
                    try { io.pollInput(this); } catch (ePoll) { }
                }
            }
        }
    }
    return n;
};
