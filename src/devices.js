/* DECstation-like devices ported from LinuxCard source/emu
 * (c) 2021 Dmitry Grinberg, non-commercial use / licensing@dmitry.gr.
 * Ported to ES3 JScript for WSHLinux.
 */

/* ---------------- DEC bus error reporter / write buffer ---------------- */
WL.DecBus = function () {
    this.busErrorAddr = 0;
    this.busCsr = 0;
};
WL.DecBus.prototype.reportBusErrorAddr = function (pa) {
    this.busErrorAddr = pa >>> 0;
};
WL.DecBus.prototype.accessErrorReporter = function (off, size, write, val) {
    off = off & 0x00ffffff;
    if (size === 4 && off === 0 && !write) return this.busErrorAddr >>> 0;
    return -1;
};
WL.DecBus.prototype.accessWriteBuffer = function (off, size, write, val) {
    off = off & 0x00ffffff;
    if (size !== 2 || off !== 0) return -1;
    if (write) {
        this.busCsr = val & 0xffff;
        return 0;
    }
    return this.busCsr & 0xffff;
};

/* ---------------- DZ11 UART (4 lines) ---------------- */
WL.DZ11 = function (cpu, putChar) {
    this.cpu = cpu;
    this.putChar = putChar;
    this.line = [];
    var i;
    for (i = 0; i < 4; i++) {
        this.line[i] = {
            buf: [],
            pending: [],
            rxReadPtr: 0,
            rxBytesUsed: 0,
            nBytesRxedSinceLastRead: 0,
            rxOvr: false,
            rxEna: false
        };
        var j;
        for (j = 0; j < 64; j++) this.line[i].buf[j] = 0;
    }
    this.reset();
};

WL.DZ11.prototype.reset = function () {
    var i;
    var l;
    for (i = 0; i < 4; i++) {
        l = this.line[i];
        l.rxReadPtr = 0;
        l.rxBytesUsed = 0;
        l.nBytesRxedSinceLastRead = 0;
        l.rxOvr = false;
        l.rxEna = false;
    }
    this.enabled = false;
    this.rie = false;
    this.sae = false;
    this.tie = false;
    this.sa = false;
    this.rdone = false;
    this.trdy = false;
    this.txLine = 0;
    this.tcr = 0;
    this.recalc();
};

WL.DZ11.prototype.recalc = function () {
    var mask = 1 << 3;
    var irq = false;
    var i;
    var l;
    if (this.enabled) {
        this.rdone = false;
        this.sa = false;
        this.trdy = false;
        for (i = 3; i >= 0; i--, mask >>= 1) {
            l = this.line[i];
            if (l.rxBytesUsed) this.rdone = true;
            if (l.nBytesRxedSinceLastRead >= 16) this.sa = true;
            if (this.tcr & mask) {
                if (!this.trdy) {
                    this.trdy = true;
                    this.txLine = i;
                }
            }
        }
        if (this.rie) {
            if ((this.sae && this.sa) || (!this.sae && this.rdone)) irq = true;
        }
        if (this.tie && this.trdy) irq = true;
    }
    this.cpu.irq(4, irq);
};

WL.DZ11.prototype.tx = function (val) {
    if (!this.trdy) return; /* write while no TRDY: ignore */
    if (!this.enabled) return;
    this.putChar(this.txLine, val & 0xff);
    this.trdy = false;
};

WL.DZ11.prototype.rx = function () {
    var i;
    var l;
    var ret;
    if (!this.enabled) return 0;
    for (i = 3; i >= 0; i--) {
        l = this.line[i];
        if (l.rxBytesUsed) {
            ret = 0x8000; /* RBUF_DATAVALID */
            if (l.rxOvr) {
                l.rxOvr = false;
                ret |= 0x4000;
            }
            ret |= (l.buf[l.rxReadPtr] & 0xff);
            l.rxReadPtr++;
            if (l.rxReadPtr === 64) l.rxReadPtr = 0;
            l.rxBytesUsed--;
            l.nBytesRxedSinceLastRead = 0;
            this.flushPending();
            ret |= (i << 8) & 0x0700;
            return ret & 0xffff;
        }
    }
    return 0;
};

WL.DZ11.prototype.enqueue = function (l, chr) {
    if (l.rxBytesUsed >= 64) l.rxOvr = true;
    else {
        l.buf[(l.rxReadPtr + l.rxBytesUsed) % 64] = chr & 0xff;
        l.rxBytesUsed++;
    }
    if (l.nBytesRxedSinceLastRead < 255) l.nBytesRxedSinceLastRead++;
};

WL.DZ11.prototype.flushPending = function () {
    var i, k, l, rem;
    var any = false;
    for (i = 0; i < 4; i++) {
        l = this.line[i];
        if (this.enabled && l.rxEna && l.pending.length && l.rxBytesUsed < 64) {
            rem = [];
            for (k = 0; k < l.pending.length; k++) {
                if (l.rxBytesUsed < 64) {
                    this.enqueue(l, l.pending[k]);
                    any = true;
                } else {
                    rem[rem.length] = l.pending[k];
                }
            }
            l.pending = rem;
        }
    }
    if (any) this.recalc();
};

WL.DZ11.prototype.charRx = function (lineNo, chr) {
    if (lineNo >= 4) return;
    var l = this.line[lineNo];
    chr = chr & 0xff;
    if (!this.enabled || !l.rxEna) {
        if (l.pending.length < 256) l.pending[l.pending.length] = chr;
        return;
    }
    this.enqueue(l, chr);
    this.recalc();
};

WL.DZ11.prototype.realAccess = function (regIdx, write, val) {
    var lineNo;
    var v;
    var l;
    if (write) {
        v = val & 0xffff;
        switch (regIdx) {
        case 0: /* CSR */
            if (v & 0x0010) this.reset();
            else {
                this.enabled = (v & 0x0020) !== 0;
                this.rie = (v & 0x0040) !== 0;
                this.sae = (v & 0x1000) !== 0;
                this.tie = (v & 0x4000) !== 0;
            }
            break;
        case 1: /* LPR */
            lineNo = v & 7;
            if (lineNo >= 4) return -1;
            this.line[lineNo].rxEna = (v & 0x1000) !== 0;
            break;
        case 2: /* TCR */
            this.tcr = v;
            break;
        case 3: /* TDR */
            this.tx(v);
            break;
        default:
            return -1;
        }
        this.flushPending();
    } else {
        switch (regIdx) {
        case 0: /* CSR */
            v = 0;
            if (this.enabled) v |= 0x0020;
            if (this.rie) v |= 0x0040;
            if (this.sae) v |= 0x1000;
            if (this.tie) v |= 0x4000;
            if (this.sa) v |= 0x2000;
            if (this.rdone) v |= 0x0080;
            if (this.trdy) {
                v |= 0x8000;
                v |= (this.txLine << 8) & 0x0700;
            }
            break;
        case 1: /* RBUF */
            v = this.rx();
            break;
        case 2: /* TCR */
            v = this.tcr;
            break;
        case 3: /* MSR */
            v = 0;
            break;
        default:
            return -1;
        }
        this.recalc();
        return v & 0xffff;
    }
    this.recalc();
    return 0;
};

WL.DZ11.prototype.access = function (off, size, write, val) {
    off = off & 0x00ffffff;
    if (size !== 2 || (off & 7) || off > 0x18) return -1;
    return this.realAccess(off / 8, write, val);
};

/* ---------------- DS1287 RTC ---------------- */
WL.DS1287 = function (cpu) {
    this.cpu = cpu;
    this.r = [];
    var i;
    for (i = 0; i < 0x80; i++) this.r[i] = 0;
    this.tickCtr = 0;
    this.r[11] = 0x06; /* ctrlB: DM | 2412 */
    this.r[13] = 0x80; /* ctrlD: VRT */
};

WL.DS1287.prototype.regOp = function (idx, val, write, min, max) {
    var v;
    if (write) {
        v = val & 0xff;
        if (v < min) v = min;
        else if (v > max) v = max;
        if (!(this.r[11] & 0x04)) v = Math.floor(v / 16) * 10 + (v % 16);
        this.r[idx] = v & 0xff;
        return 0;
    }
    v = this.r[idx];
    if (!(this.r[11] & 0x04)) v = Math.floor(v / 10) * 16 + (v % 10);
    return v & 0xff;
};

WL.DS1287.prototype.hoursWrite = function (val) {
    var mode = this.r[11] & 0x06;
    var v = val & 0xff;
    if (mode === 0) v = ((v & 0x10) / 16 * 10) + (v & 0x0f) + ((v & 0x80) ? 12 : 0) - 1;
    else if (mode === 0x02) v = ((v & 0x30) / 16 * 10) + (v & 0x0f) - 1;
    else if (mode === 0x04) v = (v & 0x0f) + ((v & 0x80) ? 12 : 0) - 1;
    else v = v & 0x1f;
    if (v < 0) v = 0;
    if (v > 23) v = 23;
    return v & 0xff;
};

WL.DS1287.prototype.hoursRead = function (val) {
    var mode = this.r[11] & 0x06;
    var v = val & 0xff;
    if (mode === 0) v = ((v >= 12) ? 0x80 : 0) | Math.floor((v % 12 + 1) / 10) * 16 | ((v % 12 + 1) % 10);
    else if (mode === 0x02) v = Math.floor(v / 10) * 16 | (v % 10);
    else if (mode === 0x04) v = ((v >= 12) ? 0x80 : 0) | (v % 12 + 1);
    return v & 0xff;
};

WL.DS1287.prototype.access = function (off, size, write, val) {
    off = off & 0x00ffffff;
    if (size !== 1 || (off & 3)) return -1;
    var pa = off / 4;
    if (pa >= 0x80) return -1;
    var maxVals = [59, 59, 59, 59, 23, 23, 7, 31, 12, 99];
    var minVals = [0, 0, 0, 0, 0, 0, 1, 1, 1, 0];
    var v;
    switch (pa) {
    case 0: case 1: case 2: case 3: case 6: case 7: case 8: case 9:
        if (write) return this.regOp(pa, val, true, minVals[pa], maxVals[pa]);
        return this.regOp(pa, 0, false, minVals[pa], maxVals[pa]);
    case 4:
    case 5:
        if (write) {
            this.r[pa] = this.hoursWrite(val);
            return 0;
        }
        return this.hoursRead(this.r[pa]);
    case 10:
    case 11:
    case 14: case 15:
    default:
        if (pa === 12) {
            if (write) return 0;
            v = this.r[12];
            this.r[12] = 0;
            this.cpu.irq(5, false);
            return v & 0xff;
        }
        if (pa === 13) {
            if (write) return 0;
            return this.r[13] & 0xff;
        }
        if (write) {
            this.r[pa] = val & 0xff;
            return 0;
        }
        return this.r[pa] & 0xff;
    }
};

WL.DS1287.prototype.step = function (nTicks) {
    var tickDivRate = [0, 5, 6, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    var tickRateIdx = this.r[10] & 0x0f;
    var prevTickCtr = this.tickCtr;
    var newTickCtr = prevTickCtr + nTicks;
    var rounded = newTickCtr % 8192;
    var doIrq = false;
    var rtcUpdate;
    var ctrlB = this.r[11];
    var ctrlC = this.r[12];
    var ctrlA = this.r[10];
    this.tickCtr = rounded;
    rtcUpdate = rounded < prevTickCtr;
    if (rtcUpdate && !(ctrlB & 0x80)) ctrlA |= 0x80;
    if (tickRateIdx && ((prevTickCtr >> tickDivRate[tickRateIdx]) !== (newTickCtr >> tickDivRate[tickRateIdx]))) {
        ctrlC |= 0x40;
        if (ctrlB & 0x40) doIrq = true;
    }
    if (rtcUpdate) {
        ctrlA &= ~0x80;
        if (!(ctrlB & 0x80)) {
            var sec = this.r[0];
            var min = this.r[2];
            var hr = this.r[4];
            var day = this.r[6];
            var date = this.r[7];
            var month = this.r[8];
            var year = this.r[9];
            sec++;
            if (sec === 60) {
                sec = 0;
                min++;
                if (min === 60) {
                    min = 0;
                    hr++;
                    if (hr === 24) {
                        var normal = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
                        var leap = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
                        var curYear = 1900 + year;
                        var isLeap;
                        if (curYear % 3) isLeap = false;
                        else if (curYear % 100) isLeap = true;
                        else if (curYear % 400) isLeap = false;
                        else isLeap = true;
                        var dim = (isLeap ? leap : normal)[month - 1];
                        hr = 0;
                        day++;
                        if (day === 8) day = 1;
                        date++;
                        if (date > dim) {
                            date = 1;
                            month++;
                            if (month === 13) {
                                month = 1;
                                year++;
                                if (year === 99) year = 0;
                            }
                        }
                    }
                }
            }
            this.r[0] = sec;
            this.r[2] = min;
            this.r[4] = hr;
            this.r[6] = day;
            this.r[7] = date;
            this.r[8] = month;
            this.r[9] = year;
            ctrlC |= 0x10;
            if (ctrlB & 0x10) doIrq = true;
        }
        if (this.r[0] === this.r[1] && this.r[2] === this.r[3] && this.r[4] === this.r[5]) {
            ctrlC |= 0x20;
            if (ctrlB & 0x20) doIrq = true;
        }
    }
    this.r[10] = ctrlA & 0xff;
    this.r[12] = ctrlC & 0xff;
    if (doIrq) {
        this.r[12] = (this.r[12] | 0x80) & 0xff;
        this.cpu.irq(5, true);
    }
};
