/* Physical bus for the DECstation-like WSHLinux machine.
 * Little-endian (target: Linux/MIPS R3000 LE, LinuxCard/Linux4004).
 * RAM is sparse 4 KiB pages of 1024 32-bit words, allocated on write.
 * MMIO devices are registered with addDevice(base, size, dev), where
 * dev.access(offset, size, write, value) returns a value on read or -1 on
 * an invalid access, and 0/-1 on write.
 */
WL.Bus = function (ramSize) {
    this.ramSize = ramSize || 0x01000000; /* 16 MiB */
    this.pages = [];
    this.mmio = [];
    this.romBase = 0x1fc00000;
    this.romSize = 0x00040000; /* 256 KiB */
};

WL.Bus.prototype.addDevice = function (base, size, dev) {
    this.mmio[this.mmio.length] = { base: base >>> 0, size: size >>> 0, dev: dev };
};

WL.Bus.prototype.findDevice = function (pa) {
    var i;
    var r;
    for (i = 0; i < this.mmio.length; i++) {
        r = this.mmio[i];
        if (pa >= r.base && pa < r.base + r.size) return r;
    }
    return null;
};

/* --- RAM byte access (little-endian) --- */
WL.Bus.prototype.ramRead8 = function (pa) {
    pa = pa >>> 0;
    if (pa >= this.ramSize) return 0;
    var p = this.pages[pa >>> 12];
    if (!p) return 0;
    var w = p[(pa >>> 2) & 1023];
    if (w === undefined) return 0;
    return (w >>> ((pa & 3) * 8)) & 0xff;
};

WL.Bus.prototype.ramWrite8 = function (pa, val) {
    pa = pa >>> 0;
    if (pa >= this.ramSize) return;
    val = val & 0xff;
    var pi = pa >>> 12;
    var p = this.pages[pi];
    if (!p) {
        p = new Array(1024);
        this.pages[pi] = p;
    }
    var wi = (pa >>> 2) & 1023;
    var w = p[wi];
    if (w === undefined) w = 0;
    var sh = (pa & 3) * 8;
    w = (w & ~(0xff << sh)) | (val << sh);
    p[wi] = w >>> 0;
};

WL.Bus.prototype.ramRead16 = function (pa) {
    pa = pa >>> 0;
    if ((pa & 1) === 0) {
        return (this.ramRead8(pa) | (this.ramRead8(pa + 1) << 8)) >>> 0;
    }
    return (this.ramRead8(pa) | (this.ramRead8(pa + 1) << 8)) >>> 0;
};

WL.Bus.prototype.ramWrite16 = function (pa, val) {
    this.ramWrite8(pa, val & 0xff);
    this.ramWrite8((pa + 1) >>> 0, (val >>> 8) & 0xff);
};

WL.Bus.prototype.ramRead32 = function (pa) {
    pa = pa >>> 0;
    if ((pa & 3) === 0) {
        var p = this.pages[pa >>> 12];
        if (!p) return 0;
        var w = p[(pa >>> 2) & 1023];
        return w === undefined ? 0 : (w >>> 0);
    }
    return (this.ramRead8(pa) |
            (this.ramRead8(pa + 1) << 8) |
            (this.ramRead8(pa + 2) << 16) |
            (this.ramRead8(pa + 3) << 24)) >>> 0;
};

WL.Bus.prototype.ramWrite32 = function (pa, val) {
    pa = pa >>> 0;
    val = val >>> 0;
    if ((pa & 3) === 0) {
        var pi = pa >>> 12;
        var p = this.pages[pi];
        if (!p) {
            p = new Array(1024);
            this.pages[pi] = p;
        }
        p[(pa >>> 2) & 1023] = val;
        return;
    }
    this.ramWrite8(pa, val & 0xff);
    this.ramWrite8(pa + 1, (val >>> 8) & 0xff);
    this.ramWrite8(pa + 2, (val >>> 16) & 0xff);
    this.ramWrite8(pa + 3, (val >>> 24) & 0xff);
};

/* --- Physical bus access --- */
WL.Bus.prototype.read = function (pa, size) {
    pa = pa >>> 0;
    if (pa < this.ramSize) {
        if (size === 1) return this.ramRead8(pa);
        if (size === 2) return this.ramRead16(pa);
        if (size === 4) return this.ramRead32(pa);
        if (size === 8) {
            return (this.ramRead32(pa) | (this.ramRead32(pa + 4) * 4294967296));
        }
    }
    if (pa >= this.romBase && pa < this.romBase + this.romSize) return 0;
    var r = this.findDevice(pa);
    if (r) {
        var off = (pa - r.base) >>> 0;
        if (size === 8) {
            var lo = r.dev.access(off, 4, false, 0);
            if (lo < 0) return -1;
            var hi = r.dev.access((off + 4) >>> 0, 4, false, 0);
            if (hi < 0) return -1;
            return (lo >>> 0) + (hi >>> 0) * 4294967296;
        }
        return r.dev.access(off, size, false, 0);
    }
    return -1;
};

WL.Bus.prototype.write = function (pa, size, val) {
    pa = pa >>> 0;
    if (pa < this.ramSize) {
        if (size === 1) { this.ramWrite8(pa, val); return true; }
        if (size === 2) { this.ramWrite16(pa, val); return true; }
        if (size === 4) { this.ramWrite32(pa, val); return true; }
        if (size === 8) {
            this.ramWrite32(pa, val % 4294967296);
            this.ramWrite32(pa + 4, Math.floor(val / 4294967296));
            return true;
        }
    }
    if (pa >= this.romBase && pa < this.romBase + this.romSize) return false;
    var r = this.findDevice(pa);
    if (r) {
        var off = (pa - r.base) >>> 0;
        if (size === 8) {
            if (r.dev.access(off, 4, true, val % 4294967296) < 0) return false;
            if (r.dev.access((off + 4) >>> 0, 4, true, Math.floor(val / 4294967296)) < 0) return false;
            return true;
        }
        return r.dev.access(off, size, true, val) >= 0;
    }
    return false;
};

WL.Bus.prototype.loadBytes = function (pa, bytes) {
    pa = pa >>> 0;
    var i;
    if (typeof bytes === "string") { this.loadString(pa, bytes, 0, bytes.length); return; }
    var len = bytes.length;
    if ((pa & 3) === 0) {
        for (i = 0; i + 4 <= len; i += 4) {
            this.ramWrite32(pa + i,
                (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0);
        }
        for (; i < len; i++) this.ramWrite8(pa + i, bytes[i]);
    } else {
        for (i = 0; i < len; i++) this.ramWrite8(pa + i, bytes[i]);
    }
};

/* Fast copy from a binary string (charCodeAt = byte). */
WL.Bus.prototype.loadString = function (pa, str, start, len) {
    pa = pa >>> 0;
    start = start || 0;
    if (len === undefined) len = str.length - start;
    var end = start + len;
    var pos = start;
    var outPa = pa;
    var pages = this.pages;
    var w, pi, p, i;
    if ((pa & 3) === 0) {
        while (pos + 4 <= end) {
            w = (str.charCodeAt(pos) |
                 (str.charCodeAt(pos + 1) << 8) |
                 (str.charCodeAt(pos + 2) << 16) |
                 (str.charCodeAt(pos + 3) << 24)) >>> 0;
            pi = outPa >>> 12;
            p = pages[pi];
            if (!p) { p = []; pages[pi] = p; }
            p[(outPa >>> 2) & 1023] = w;
            pos += 4;
            outPa = (outPa + 4) >>> 0;
        }
    }
    for (i = pos; i < end; i++) this.ramWrite8((pa + (i - start)) >>> 0, str.charCodeAt(i));
};

/* Fast zero fill. */
WL.Bus.prototype.zero = function (pa, len) {
    pa = pa >>> 0;
    var i = 0;
    while (i + 4 <= len && ((pa + i) & 3) === 0) {
        this.ramWrite32(pa + i, 0);
        i += 4;
    }
    while (i < len) { this.ramWrite8(pa + i, 0); i++; }
};

WL.Bus.prototype.readBytes = function (pa, len) {
    pa = pa >>> 0;
    var out = [];
    var i;
    for (i = 0; i < len; i++) out[i] = this.ramRead8(pa + i);
    return out;
};
