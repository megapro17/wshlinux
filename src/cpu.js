/* MIPS R3000 CPU core (little-endian), ported to ES3 JScript.
 * Based on LinuxCard source/emu/cpu.c (c) 2021 Dmitry Grinberg
 * https://dmitry.gr - non-commercial use / licensing@dmitry.gr.
 * WSHLinux port keeps the R3000 exception model, CP0, TLB and instruction
 * semantics of that reference implementation (Linux 4.4.292 MIPS LE R3000).
 */
WL.CPU = function (bus, decBus) {
    this.bus = bus;
    this.decBus = decBus || null;
    this.r = [];
    var i;
    for (i = 0; i < 32; i++) this.r[i] = 0;
    this.fpr = [];
    for (i = 0; i < 32; i++) this.fpr[i] = 0;
    this.fcr = 0;
    this.hi = 0;
    this.lo = 0;
    this.pc = 0xbfc00000 >>> 0;
    this.npc = (this.pc + 4) >>> 0;
    this.inDelaySlot = false;
    this.llbit = false;
    this.randomSeed = 0;
    this.index = 0;
    this.cause = 0;
    this.status = 0;
    this.epc = 0;
    this.badva = 0;
    this.entryHi = 0;
    this.entryLo = 0;
    this.context = 0;
    this.tlb = [];
    for (i = 0; i < 64; i++) {
        this.tlb[i] = { va: 0, pa: 0, asid: 0, flags: 0, prevIdx: -1, nextIdx: -1 };
    }
    this.tlbHash = [];
    for (i = 0; i < 128; i++) this.tlbHash[i] = -1;
    this.halted = false;
    this.exitCode = 0;
    this.failed = null;
    this.cycles = 0;
    this.onHypercall = null;
    this._insn = 0;
    this._dval = 0;
    this._trace = false;
};

/* CP0 constants */
var C0_KUO = 0x00000020, C0_IEO = 0x00000010, C0_KUP = 0x00000008;
var C0_IEP = 0x00000004, C0_KUC = 0x00000002, C0_IE  = 0x00000001;
var C0_IM  = 0x0000ff00, C0_ISC = 0x00010000, C0_SWC = 0x00020000;
var C0_CUMASK = 0xf0000000;
var C0_STATUS_WR_MASK = C0_ISC | C0_SWC | C0_CUMASK | C0_IM |
    C0_KUO | C0_IEO | C0_KUP | C0_IEP | C0_KUC | C0_IE;
var C0_CAUSE_BD = 0x80000000, C0_CAUSE_CE_MASK = 0x30000000;
var C0_CAUSE_IV = 0x00800000, C0_CAUSE_WP = 0x00400000;
var C0_CAUSE_IP_MASK = 0x0000ff00, C0_CAUSE_EXC_MASK = 0x0000007c;
var C0_CAUSE_IP_SW_MASK = 0x00000300;

var EXC_IRQ = 0, EXC_MOD = 1, EXC_TLBL = 2, EXC_TLBS = 3, EXC_ADEL = 4;
var EXC_ADES = 5, EXC_IBE = 6, EXC_DBE = 7, EXC_SYS = 8, EXC_BP = 9;
var EXC_RI = 10, EXC_CPU = 11, EXC_OV = 12, EXC_TR = 13, EXC_FPE = 15;
var EXC_REFILL = 0x20, EXC_KU = 0x40;

WL.CPU.prototype.setReg = function (rn, val) {
    if (rn) this.r[rn] = val | 0;
};
WL.CPU.prototype.regS = function (insn) { return this.r[(insn >>> 21) & 31]; };
WL.CPU.prototype.regT = function (insn) { return this.r[(insn >>> 16) & 31]; };
WL.CPU.prototype.regD = function (insn) { return (insn >>> 11) & 31; };
WL.CPU.prototype.setRegT = function (insn, val) {
    var rn = (insn >>> 16) & 31;
    if (rn) this.r[rn] = val | 0;
};
WL.CPU.prototype.setRegD = function (insn, val) {
    var rn = (insn >>> 11) & 31;
    if (rn) this.r[rn] = val | 0;
};
WL.CPU.prototype.simm = function (insn) { return (insn << 16) >> 16; };
WL.CPU.prototype.uimm = function (insn) { return insn & 0xffff; };

/* ---------------- IRQ / exceptions ---------------- */
WL.CPU.prototype.irq = function (idx, raise) {
    if (idx < 8) {
        var bit = 0x100 << idx;
        if (raise) this.cause = (this.cause | bit) >>> 0;
        else this.cause = (this.cause & ~bit) >>> 0;
    }
};
WL.CPU.prototype.irqsPending = function () {
    return ((this.status & C0_IM) & (this.cause & C0_IM)) !== 0;
};
WL.CPU.prototype.takeException = function (excCode) {
    var vector = 0x80000000;
    if (excCode === EXC_IRQ) {
        vector += (this.cause & C0_CAUSE_IV) ? 0x80 : 0x80;
    } else if (excCode === (EXC_REFILL | EXC_TLBL) || excCode === (EXC_REFILL | EXC_TLBS)) {
        excCode &= ~EXC_REFILL;
        vector += 0x80;
    } else if (excCode === (EXC_REFILL | EXC_KU | EXC_TLBL) ||
               excCode === (EXC_REFILL | EXC_KU | EXC_TLBS)) {
        excCode &= ~(EXC_REFILL | EXC_KU);
        vector += 0x000;
    } else {
        vector += 0x80;
    }
    if (this.inDelaySlot) {
        this.epc = (this.pc - 4) >>> 0;
        this.cause = (this.cause | C0_CAUSE_BD) >>> 0;
    } else {
        this.epc = this.pc >>> 0;
        this.cause = (this.cause & ~C0_CAUSE_BD) >>> 0;
    }
    this.status = ((this.status & ~(C0_KUO | C0_IEO | C0_KUP | C0_IEP | C0_KUC | C0_IE)) |
                   ((this.status & (C0_KUP | C0_IEP | C0_KUC | C0_IE)) << 2)) >>> 0;
    this.cause = ((this.cause & ~C0_CAUSE_EXC_MASK) |
                  ((excCode << 2) & C0_CAUSE_EXC_MASK)) >>> 0;
    this.inDelaySlot = false;
    this.pc = vector >>> 0;
    this.npc = (vector + 4) >>> 0;
};
WL.CPU.prototype.setBadVA = function (va) {
    this.badva = va >>> 0;
    this.context = ((this.context & 0xffe00000) |
                    (((va >>> 12) << 2) & 0x001ffffc)) >>> 0;
};
WL.CPU.prototype.setEntryHiVa = function (va) {
    this.entryHi = ((this.entryHi & ~0xfffff000) | (va & 0xfffff000)) >>> 0;
};
WL.CPU.prototype.takeAddressError = function (va, wasWrite) {
    this.setBadVA(va);
    this.takeException(wasWrite ? EXC_ADES : EXC_ADEL);
};
WL.CPU.prototype.takeTlbRefillExc = function (va, wasWrite) {
    var cause = wasWrite ? EXC_TLBS : EXC_TLBL;
    cause |= EXC_REFILL;
    if ((va >>> 0) < 0x80000000) cause |= EXC_KU;
    this.setBadVA(va);
    this.setEntryHiVa(va);
    this.takeException(cause);
};
WL.CPU.prototype.takeTlbInvalidExc = function (va, wasWrite) {
    this.setBadVA(va);
    this.setEntryHiVa(va);
    this.takeException(wasWrite ? EXC_TLBS : EXC_TLBL);
};
WL.CPU.prototype.takeTlbModifiedExc = function (va) {
    this.setBadVA(va);
    this.setEntryHiVa(va);
    this.takeException(EXC_MOD);
};
WL.CPU.prototype.takeBusError = function (pa, wasInstrFetch) {
    if (this.decBus) this.decBus.reportBusErrorAddr(pa);
    this.takeException(wasInstrFetch ? EXC_IBE : EXC_DBE);
};
WL.CPU.prototype.takeIntegerOverflowExc = function () { this.takeException(EXC_OV); };
WL.CPU.prototype.takeTrapExc = function () { this.takeException(EXC_TR); };
WL.CPU.prototype.takeSyscallExc = function () { this.takeException(EXC_SYS); };
WL.CPU.prototype.takeBreakpointExc = function () { this.takeException(EXC_BP); };
WL.CPU.prototype.takeReservedInstrExc = function () { this.takeException(EXC_RI); };
WL.CPU.prototype.takeCoprocUnusableExc = function (cpNo) {
    this.cause = ((this.cause & ~C0_CAUSE_CE_MASK) |
                  ((cpNo << 28) & C0_CAUSE_CE_MASK)) >>> 0;
    this.takeException(EXC_CPU);
};
WL.CPU.prototype.takeFloatingPointExc = function () { this.takeException(EXC_RI); };
WL.CPU.prototype.takeIrq = function () { this.takeException(EXC_IRQ); };

/* ---------------- TLB ---------------- */
WL.CPU.prototype.tlbHashIdx = function (va) {
    return ((((va >>> 24) ^ (va >>> 12)) & 0xffffffff) % 128);
};
WL.CPU.prototype.tlbHashRemove = function (idx) {
    var e = this.tlb[idx];
    if (e.nextIdx >= 0) this.tlb[e.nextIdx].prevIdx = e.prevIdx;
    if (e.prevIdx >= 0) this.tlb[e.prevIdx].nextIdx = e.nextIdx;
    else this.tlbHash[this.tlbHashIdx(e.va)] = e.nextIdx;
};
WL.CPU.prototype.tlbHashAdd = function (idx) {
    var e = this.tlb[idx];
    var bucket = this.tlbHashIdx(e.va);
    var cur = this.tlbHash[bucket];
    e.nextIdx = cur;
    e.prevIdx = -1;
    this.tlbHash[bucket] = idx;
    if (cur >= 0) this.tlb[cur].prevIdx = idx;
};
WL.CPU.prototype.tlbHashSearch = function (pageVa) {
    pageVa = pageVa >>> 0;
    var curAsid = (this.entryHi & 0xfc0) >>> 6;
    var idx = this.tlbHash[this.tlbHashIdx(pageVa)];
    while (idx >= 0) {
        var e = this.tlb[idx];
        if (e.va === pageVa &&
            (e.asid === curAsid || (e.flags & 0x10))) {
            return idx;
        }
        idx = e.nextIdx;
    }
    return -1;
};
WL.CPU.prototype.tlbr = function () {
    var index = ((this.index >>> 8) & 0x3f) % 64;
    var e = this.tlb[index];
    this.entryHi = (e.va | (e.asid << 6)) >>> 0;
    this.entryLo = (e.pa | (e.flags << 4)) >>> 0;
};
WL.CPU.prototype.tlbWrite = function (index) {
    var e = this.tlb[index];
    this.tlbHashRemove(index);
    e.va = (this.entryHi & 0xfffff000) >>> 0;
    e.asid = (this.entryHi & 0xfc0) >>> 6;
    e.pa = (this.entryLo & 0xfffff000) >>> 0;
    e.flags = (this.entryLo & 0xff0) >>> 4;
    this.tlbHashAdd(index);
};
WL.CPU.prototype.tlbwi = function () {
    this.tlbWrite(((this.index >>> 8) & 0x3f) % 64);
};
WL.CPU.prototype.refreshRandom = function () {
    var rnd = (this.randomSeed * 214013 + 2531011) % 4294967296;
    this.randomSeed = rnd;
    rnd = (rnd >>> 24) % (64 - 8) + 8;
    return rnd;
};
WL.CPU.prototype.tlbwr = function () {
    this.tlbWrite(this.refreshRandom());
};
WL.CPU.prototype.tlbp = function () {
    var idx = this.tlbHashSearch((this.entryHi & 0xfffff000) >>> 0);
    if (idx < 0) this.index = 0x80000000;
    else this.index = idx << 8;
};

WL.CPU.prototype.inKernelMode = function () {
    return (this.status & C0_KUC) === 0;
};

/* Returns physical address or -1 if an exception was taken. */
WL.CPU.prototype.memTranslate = function (va, write) {
    va = va >>> 0;
    var seg = va >>> 29;
    var pa;
    if (seg === 4 || seg === 5) {
        if (!this.inKernelMode()) {
            this.takeAddressError(va, false);
            return -1;
        }
        return (va & 0x1fffffff) >>> 0;
    }
    if (seg === 6 || seg === 7) {
        if (!this.inKernelMode()) {
            this.takeAddressError(va, false);
            return -1;
        }
    }
    /* kuseg (0..3), ksseg/kseg3 (6,7): consult TLB */
    var idx = this.tlbHashSearch((va & 0xfffff000) >>> 0);
    if (idx < 0) {
        this.takeTlbRefillExc(va, write);
        return -1;
    }
    var e = this.tlb[idx];
    if (!(e.flags & 0x20)) { /* V bit */
        this.takeTlbInvalidExc(va, write);
        return -1;
    }
    if (write && !(e.flags & 0x40)) { /* D bit */
        this.takeTlbModifiedExc(va);
        return -1;
    }
    return ((e.pa >>> 0) | (va & 0x00000fff)) >>> 0;
};

/* Data access: returns bool; read value is stored in this._dval. */
WL.CPU.prototype.dataAccess = function (va, size, write, val) {
    va = va >>> 0;
    if (va & (size - 1)) {
        this.takeAddressError(va, write);
        return false;
    }
    var pa;
    var seg = va >>> 29;
    if (seg === 4 || seg === 5) {
        if (this.status & C0_KUC) {
            this.takeAddressError(va, false);
            return false;
        }
        pa = (va & 0x1fffffff) >>> 0;
    } else {
        pa = this.memTranslate(va, write);
        if (pa < 0) return false;
    }
    if (this.status & C0_ISC) {
        if (!write) this._dval = 0;
        return true;
    }
    var bus = this.bus;
    if (pa < bus.ramSize) {
        if (write) {
            if (size === 1) bus.ramWrite8(pa, val);
            else if (size === 2) bus.ramWrite16(pa, val);
            else if (size === 4) bus.ramWrite32(pa, val);
            else return false;
            return true;
        }
        if (size === 1) this._dval = bus.ramRead8(pa);
        else if (size === 2) this._dval = bus.ramRead16(pa);
        else if (size === 4) this._dval = bus.ramRead32(pa);
        else return false;
        return true;
    }
    if (write) {
        if (!bus.write(pa, size, val)) {
            this.takeBusError(pa, false);
            return false;
        }
        return true;
    }
    var v = bus.read(pa, size);
    if (v < 0) {
        this.takeBusError(pa, false);
        return false;
    }
    this._dval = v;
    return true;
};

WL.CPU.prototype.fetch = function () {
    var va = this.pc >>> 0;
    var pa;
    var seg = va >>> 29;
    if (seg === 4 || seg === 5) {
        if (this.status & C0_KUC) {
            this.takeAddressError(va, false);
            return false;
        }
        pa = (va & 0x1fffffff) >>> 0;
    } else {
        pa = this.memTranslate(va, false);
        if (pa < 0) return false;
    }
    var v;
    if (pa < this.bus.ramSize) {
        v = this.bus.ramRead32(pa);
    } else {
        v = this.bus.read(pa, 4);
        if (v < 0) {
            this.takeBusError(pa, true);
            return false;
        }
    }
    this._insn = v >>> 0;
    return true;
};

WL.CPU.prototype.copAccess = function (cpNo) {
    if (cpNo) {
        if (this.status & (0x10000000 << cpNo)) return true;
    } else if (this.inKernelMode()) {
        return true;
    }
    this.takeCoprocUnusableExc(cpNo);
    return false;
};

WL.CPU.prototype.branchTo = function (to) {
    this.pc = this.npc >>> 0;
    this.npc = to >>> 0;
    this.inDelaySlot = true;
};
WL.CPU.prototype.noBranchTaken = function () {
    this.pc = this.npc >>> 0;
    this.npc = (this.npc + 4) >>> 0;
    this.inDelaySlot = false;
};
WL.CPU.prototype.skipNextInstr = function () {
    this.pc = (this.npc + 4) >>> 0;
    this.npc = (this.npc + 8) >>> 0;
    this.inDelaySlot = false;
};

WL.CPU.prototype.mul64u = function (a, b) {
    a = a >>> 0;
    b = b >>> 0;
    var al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
    var p0 = al * bl, p1 = al * bh, p2 = ah * bl, p3 = ah * bh;
    var mid = (p0 >>> 16) + (p1 & 0xffff) + (p2 & 0xffff);
    var lo = (((mid & 0xffff) << 16) | (p0 & 0xffff)) >>> 0;
    var hi = (p3 + (p1 >>> 16) + (p2 >>> 16) + (mid >>> 16)) >>> 0;
    return [lo, hi];
};
WL.CPU.prototype.clz32 = function (v) {
    v = v >>> 0;
    if (v === 0) return 32;
    var n = 0;
    if ((v & 0xffff0000) === 0) { n += 16; v = (v << 16) >>> 0; }
    if ((v & 0xff000000) === 0) { n += 8; v = (v << 8) >>> 0; }
    if ((v & 0xf0000000) === 0) { n += 4; v = (v << 4) >>> 0; }
    if ((v & 0xc0000000) === 0) { n += 2; v = (v << 2) >>> 0; }
    if ((v & 0x80000000) === 0) { n += 1; }
    return n;
};

WL.CPU.prototype.setHilo = function (lo, hi) {
    this.lo = lo >>> 0;
    this.hi = hi >>> 0;
};

/* ---------------- cfc1/ctc1/mtc1/mfc1/BC1 subset ---------------- */
WL.CPU.prototype.cop1 = function (insn) {
    var rs = (insn >>> 21) & 31;
    var rt = (insn >>> 16) & 31;
    var fs = (insn >>> 11) & 31;
    var v;
    switch (rs) {
    case 0: /* MFC1 */
        this.setRegT(insn, this.fpr[fs]);
        return true;
    case 2: /* CFC1 */
        if (fs === 0) v = 0x320;
        else if (fs === 31) v = this.fcr;
        else { this.takeFloatingPointExc(); return false; }
        this.setRegT(insn, v);
        return true;
    case 3: /* MFHC1 */
        this.setRegT(insn, this.fpr[(fs + 1) & 31]);
        return true;
    case 4: /* MTC1 */
        this.fpr[fs] = this.r[rt] >>> 0;
        return true;
    case 6: /* CTC1 */
        if (fs === 31) {
            this.fcr = this.r[rt] >>> 0;
            return true;
        }
        this.takeFloatingPointExc();
        return false;
    case 7: /* MTHC1 */
        this.fpr[(fs + 1) & 31] = this.r[rt] >>> 0;
        return true;
    case 8: /* BC1 */
        v = ((this.fcr >>> (23 + ((insn >>> 18) & 7))) & 1) === ((insn >>> 16) & 1);
        if (insn & 0x00020000) { /* likely */
            if (v) this.branchTo(this.npc + (((insn << 16) >> 16) << 2));
            else this.skipNextInstr();
            return false;
        }
        if (v) {
            this.branchTo(this.npc + (((insn << 16) >> 16) << 2));
            return false;
        }
        return true;
    case 16: /* S */
    case 17: /* D */
    case 20: /* W */
        if (!WL.fpuOp(insn, this)) {
            this.takeFloatingPointExc();
            return false;
        }
        return true;
    default:
        this.takeFloatingPointExc();
        return false;
    }
};

/* ---------------- main execution ---------------- */
WL.CPU.prototype.exec = function (instr) {
    instr = instr >>> 0;
    var op = instr >>> 26;
    var rs = (instr >>> 21) & 31;
    var rt = (instr >>> 16) & 31;
    var rd = (instr >>> 11) & 31;
    var sa = (instr >>> 6) & 31;
    var fn = instr & 63;
    var a, b, c, d, t, va, idx, e;

    switch (op) {
    case 0:
        switch (fn) {
        case 0: /* SLL */
            this.setRegD(instr, this.r[(instr >>> 16) & 31] << sa);
            break;
        case 1: /* MOVCI: MOVF/MOVT */
            var cc_ = (instr >>> 18) & 7;
            var tf_ = (instr >>> 16) & 1;
            var cond_ = (this.fcr >>> (23 + cc_)) & 1;
            if (cond_ === tf_) {
                this.setRegD(instr, this.r[(instr >>> 21) & 31]);
            }
            break;
        case 2: /* SRL / ROTR (rs==1) */
            if (((instr >>> 21) & 31) === 1) {
                this.setRegD(instr, ((this.r[(instr >>> 16) & 31] >>> sa) |
                                     (this.r[(instr >>> 16) & 31] << (32 - sa))) | 0);
            } else {
                this.setRegD(instr, (this.r[(instr >>> 16) & 31] >>> 0) >>> sa);
            }
            break;
        case 3: /* SRA */
            this.setRegD(instr, this.r[(instr >>> 16) & 31] >> sa);
            break;
        case 4: /* SLLV */
            this.setRegD(instr, this.r[(instr >>> 16) & 31] << (this.r[(instr >>> 21) & 31] & 31));
            break;
        case 6: /* SRLV / ROTRV (sa==1) */
            if (sa === 1) {
                var rrs = this.r[(instr >>> 21) & 31] & 31;
                var rrt = this.r[(instr >>> 16) & 31] >>> 0;
                this.setRegD(instr, ((rrt >>> rrs) | (rrt << (32 - rrs))) | 0);
            } else {
                this.setRegD(instr, (this.r[(instr >>> 16) & 31] >>> 0) >>> (this.r[(instr >>> 21) & 31] & 31));
            }
            break;
        case 7: /* SRAV */
            this.setRegD(instr, this.r[(instr >>> 16) & 31] >> (this.r[(instr >>> 21) & 31] & 31));
            break;
        case 8: /* JR */
            this.branchTo(this.r[(instr >>> 21) & 31] >>> 0);
            return;
        case 9: /* JALR */
            a = this.r[(instr >>> 21) & 31];
            this.setRegD(instr, (this.pc + 8) >>> 0);
            this.branchTo(a);
            return;
        case 10: /* MOVZ */
            if (this.r[(instr >>> 16) & 31] === 0) this.setRegD(instr, this.r[(instr >>> 21) & 31]);
            break;
        case 11: /* MOVN */
            if (this.r[(instr >>> 16) & 31] !== 0) this.setRegD(instr, this.r[(instr >>> 21) & 31]);
            break;
        case 12: /* SYSCALL */
            this.takeSyscallExc();
            return;
        case 13: /* BREAK */
            this.takeBreakpointExc();
            return;
        case 15: /* SYNC */
            break;
        case 16: /* MFHI */
            this.setRegD(instr, this.hi);
            break;
        case 17: /* MTHI */
            this.hi = this.r[(instr >>> 21) & 31] >>> 0;
            break;
        case 18: /* MFLO */
            this.setRegD(instr, this.lo);
            break;
        case 19: /* MTLO */
            this.lo = this.r[(instr >>> 21) & 31] >>> 0;
            break;
        case 24: /* MULT */
            a = this.r[(instr >>> 21) & 31] | 0;
            b = this.r[(instr >>> 16) & 31] | 0;
            if (a < 0) a = -a;
            if (b < 0) b = -b;
            /* multiplication is unsigned on absolute values */
            var hiLo = this.mul64u(a, b);
            var lo = hiLo[0], hi = hiLo[1];
            if (((this.r[(instr >>> 21) & 31] | 0) < 0) !== ((this.r[(instr >>> 16) & 31] | 0) < 0)) {
                var carry = (lo === 0) ? 1 : 0;
                lo = (-lo) >>> 0;
                hi = (~hi + carry) >>> 0;
            }
            this.setHilo(lo, hi);
            break;
        case 25: /* MULTU */
            hiLo = this.mul64u(this.r[(instr >>> 21) & 31], this.r[(instr >>> 16) & 31]);
            this.setHilo(hiLo[0], hiLo[1]);
            break;
        case 26: /* DIV */
            a = this.r[(instr >>> 21) & 31] | 0;
            b = this.r[(instr >>> 16) & 31] | 0;
            if (b !== 0) {
                var q = (a / b) | 0;
                this.lo = q >>> 0;
                this.hi = ((a - q * b) | 0) >>> 0;
            }
            break;
        case 27: /* DIVU */
            a = this.r[(instr >>> 21) & 31] >>> 0;
            b = this.r[(instr >>> 16) & 31] >>> 0;
            if (b !== 0) {
                q = Math.floor(a / b);
                this.lo = q >>> 0;
                this.hi = (a - q * b) >>> 0;
            }
            break;
        case 32: /* ADD */
            a = this.r[(instr >>> 21) & 31] | 0;
            b = this.r[(instr >>> 16) & 31] | 0;
            c = (a + b) | 0;
            if (((a ^ c) & (b ^ c)) < 0) {
                this.takeIntegerOverflowExc();
                return;
            }
            this.setRegD(instr, c);
            break;
        case 33: /* ADDU */
            this.setRegD(instr, (this.r[(instr >>> 21) & 31] | 0) + (this.r[(instr >>> 16) & 31] | 0));
            break;
        case 34: /* SUB */
            a = this.r[(instr >>> 21) & 31] | 0;
            b = this.r[(instr >>> 16) & 31] | 0;
            c = (a - b) | 0;
            if (((a ^ b) & (a ^ c)) < 0) {
                this.takeIntegerOverflowExc();
                return;
            }
            this.setRegD(instr, c);
            break;
        case 35: /* SUBU */
            this.setRegD(instr, (this.r[(instr >>> 21) & 31] | 0) - (this.r[(instr >>> 16) & 31] | 0));
            break;
        case 36: /* AND */
            this.setRegD(instr, this.r[(instr >>> 21) & 31] & this.r[(instr >>> 16) & 31]);
            break;
        case 37: /* OR */
            this.setRegD(instr, this.r[(instr >>> 21) & 31] | this.r[(instr >>> 16) & 31]);
            break;
        case 38: /* XOR */
            this.setRegD(instr, this.r[(instr >>> 21) & 31] ^ this.r[(instr >>> 16) & 31]);
            break;
        case 39: /* NOR */
            this.setRegD(instr, ~(this.r[(instr >>> 21) & 31] | this.r[(instr >>> 16) & 31]));
            break;
        case 42: /* SLT */
            this.setRegD(instr, ((this.r[(instr >>> 21) & 31] | 0) < (this.r[(instr >>> 16) & 31] | 0)) ? 1 : 0);
            break;
        case 43: /* SLTU */
            this.setRegD(instr, ((this.r[(instr >>> 21) & 31] >>> 0) < (this.r[(instr >>> 16) & 31] >>> 0)) ? 1 : 0);
            break;
        case 48: /* TGE */
            if ((this.r[(instr >>> 21) & 31] | 0) >= (this.r[(instr >>> 16) & 31] | 0)) { this.takeTrapExc(); return; }
            break;
        case 49: /* TGEU */
            if ((this.r[(instr >>> 21) & 31] >>> 0) >= (this.r[(instr >>> 16) & 31] >>> 0)) { this.takeTrapExc(); return; }
            break;
        case 50: /* TLT */
            if ((this.r[(instr >>> 21) & 31] | 0) < (this.r[(instr >>> 16) & 31] | 0)) { this.takeTrapExc(); return; }
            break;
        case 51: /* TLTU */
            if ((this.r[(instr >>> 21) & 31] >>> 0) < (this.r[(instr >>> 16) & 31] >>> 0)) { this.takeTrapExc(); return; }
            break;
        case 52: /* TEQ */
            if (this.r[(instr >>> 21) & 31] === this.r[(instr >>> 16) & 31]) { this.takeTrapExc(); return; }
            break;
        case 54: /* TNE */
            if (this.r[(instr >>> 21) & 31] !== this.r[(instr >>> 16) & 31]) { this.takeTrapExc(); return; }
            break;
        default:
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 1: /* REGIMM */
        b = (instr >>> 16) & 0x1f;
        switch (b) {
        case 16: /* BLTZAL */
            this.r[31] = (this.pc + 8) | 0;
            /* fallthrough */
        case 0: /* BLTZ */
            if ((this.r[(instr >>> 21) & 31] | 0) < 0) {
                this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
                return;
            }
            break;
        case 17: /* BGEZAL */
            this.r[31] = (this.pc + 8) | 0;
            /* fallthrough */
        case 1: /* BGEZ */
            if ((this.r[(instr >>> 21) & 31] | 0) >= 0) {
                this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
                return;
            }
            break;
        case 18: /* BLTZALL */
            this.r[31] = (this.pc + 8) | 0;
            /* fallthrough */
        case 2: /* BLTZL */
            if ((this.r[(instr >>> 21) & 31] | 0) < 0) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
            this.skipNextInstr();
            return;
        case 19: /* BGEZALL */
            this.r[31] = (this.pc + 8) | 0;
            /* fallthrough */
        case 3: /* BGEZL */
            if ((this.r[(instr >>> 21) & 31] | 0) >= 0) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
            this.skipNextInstr();
            return;
        case 8: /* TGEI */
            if ((this.r[(instr >>> 21) & 31] | 0) >= ((instr << 16) >> 16)) { this.takeTrapExc(); return; }
            break;
        case 9: /* TGEIU */
            if ((this.r[(instr >>> 21) & 31] >>> 0) >= (((instr << 16) >> 16) >>> 0)) { this.takeTrapExc(); return; }
            break;
        case 10: /* TLTI */
            if ((this.r[(instr >>> 21) & 31] | 0) < ((instr << 16) >> 16)) { this.takeTrapExc(); return; }
            break;
        case 11: /* TLTIU */
            if ((this.r[(instr >>> 21) & 31] >>> 0) < (((instr << 16) >> 16) >>> 0)) { this.takeTrapExc(); return; }
            break;
        case 12: /* TEQI */
            if ((this.r[(instr >>> 21) & 31] | 0) === ((instr << 16) >> 16)) { this.takeTrapExc(); return; }
            break;
        case 14: /* TNEI */
            if ((this.r[(instr >>> 21) & 31] | 0) !== ((instr << 16) >> 16)) { this.takeTrapExc(); return; }
            break;
        default:
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 2: /* J */
        this.branchTo(((this.npc & 0xf0000000) | ((instr << 2) & 0x0ffffffc)) >>> 0);
        return;
    case 3: /* JAL */
        this.r[31] = (this.pc + 8) | 0;
        this.branchTo(((this.npc & 0xf0000000) | ((instr << 2) & 0x0ffffffc)) >>> 0);
        return;
    case 4: /* BEQ */
        if (this.r[(instr >>> 21) & 31] === this.r[(instr >>> 16) & 31]) {
            this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
            return;
        }
        break;
    case 5: /* BNE */
        if (this.r[(instr >>> 21) & 31] !== this.r[(instr >>> 16) & 31]) {
            this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
            return;
        }
        break;
    case 6: /* BLEZ */
        if ((this.r[(instr >>> 21) & 31] | 0) <= 0) {
            this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
            return;
        }
        break;
    case 7: /* BGTZ */
        if ((this.r[(instr >>> 21) & 31] | 0) > 0) {
            this.branchTo(this.npc + (((instr << 16) >> 16) << 2));
            return;
        }
        break;
    case 8: /* ADDI */
        a = ((instr << 16) >> 16);
        b = this.r[(instr >>> 21) & 31] | 0;
        c = (a + b) | 0;
        if (((a ^ c) & (b ^ c)) < 0) {
            this.takeIntegerOverflowExc();
            return;
        }
        this.setRegT(instr, c);
        break;
    case 9: /* ADDIU */
        this.setRegT(instr, ((instr << 16) >> 16) + (this.r[(instr >>> 21) & 31] | 0));
        break;
    case 10: /* SLTI */
        this.setRegT(instr, ((this.r[(instr >>> 21) & 31] | 0) < ((instr << 16) >> 16)) ? 1 : 0);
        break;
    case 11: /* SLTIU */
        this.setRegT(instr, ((this.r[(instr >>> 21) & 31] >>> 0) < (((instr << 16) >> 16) >>> 0)) ? 1 : 0);
        break;
    case 12: /* ANDI */
        this.setRegT(instr, this.r[(instr >>> 21) & 31] & (instr & 0xffff));
        break;
    case 13: /* ORI */
        this.setRegT(instr, this.r[(instr >>> 21) & 31] | (instr & 0xffff));
        break;
    case 14: /* XORI */
        this.setRegT(instr, this.r[(instr >>> 21) & 31] ^ (instr & 0xffff));
        break;
    case 15: /* LUI */
        this.setRegT(instr, (instr & 0xffff) << 16);
        break;

    case 16: /* COP0 */
        if (!this.copAccess(0)) return;
        switch (rs) {
        case 0: /* MFC0 */
            if (instr & 0x7ff) { this.takeReservedInstrExc(); return; }
            switch (rd) {
            case 0: this.setRegT(instr, this.index); break;
            case 1: this.setRegT(instr, this.refreshRandom() << 8); break;
            case 2: this.setRegT(instr, this.entryLo); break;
            case 4: this.setRegT(instr, this.context); break;
            case 8: this.setRegT(instr, this.badva); break;
            case 10: this.setRegT(instr, this.entryHi); break;
            case 12: this.setRegT(instr, this.status); break;
            case 13: this.setRegT(instr, this.cause); break;
            case 14: this.setRegT(instr, this.epc); break;
            case 15: this.setRegT(instr, 0x0220); break; /* R3000 PRID */
            default: this.takeReservedInstrExc(); return;
            }
            break;
        case 4: /* MTC0 */
            if (instr & 0x7ff) { this.takeReservedInstrExc(); return; }
            switch (rd) {
            case 0: this.index = this.r[(instr >>> 16) & 31] >>> 0; break;
            case 2: this.entryLo = this.r[(instr >>> 16) & 31] >>> 0; break;
            case 4: this.context = ((this.context & ~0xffe00000) |
                                    (this.r[(instr >>> 16) & 31] & 0xffe00000)) >>> 0; break;
            case 8: this.badva = this.r[(instr >>> 16) & 31] >>> 0; break;
            case 10: this.entryHi = this.r[(instr >>> 16) & 31] >>> 0; break;
            case 12:
                this.status = ((this.status & ~C0_STATUS_WR_MASK) |
                               (this.r[(instr >>> 16) & 31] & C0_STATUS_WR_MASK)) >>> 0;
                break;
            case 13:
                a = C0_CAUSE_IV | C0_CAUSE_WP | C0_CAUSE_IP_SW_MASK;
                this.cause = ((this.cause & ~a) | (this.r[(instr >>> 16) & 31] & a)) >>> 0;
                break;
            case 14: this.epc = this.r[(instr >>> 16) & 31] >>> 0; break;
            default: this.takeReservedInstrExc(); return;
            }
            break;
        case 8: /* bc0f (write-buffer flush) */
            if (instr === 0x4100ffff) break;
            this.takeReservedInstrExc();
            return;
        case 16: /* CO=1 */
            if (instr & 0x01ffffe0) { this.takeReservedInstrExc(); return; }
            switch (fn) {
            case 1: this.tlbr(); break;
            case 2: this.tlbwi(); break;
            case 6: this.tlbwr(); break;
            case 8: this.tlbp(); break;
            case 16: /* RFE */
                this.status = ((this.status & ~(C0_KUP | C0_IEP | C0_KUC | C0_IE)) |
                               ((this.status & (C0_KUO | C0_IEO | C0_KUP | C0_IEP)) >> 2)) >>> 0;
                this.llbit = false;
                break;
            default:
                this.takeReservedInstrExc();
                return;
            }
            break;
        default:
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 17: /* COP1 */
        if (!this.copAccess(1)) return;
        if (!this.cop1(instr)) return;
        break;
    case 18: /* COP2 */
        if (!this.copAccess(2)) return;
        this.takeReservedInstrExc();
        return;
    case 19: /* COP3: hypercall (0x4f646776) */
        if (!this.inKernelMode()) { this.takeReservedInstrExc(); return; }
        if (instr !== 0x4f646776) { this.takeReservedInstrExc(); return; }
        if (!this.onHypercall || !this.onHypercall(this)) {
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 20: /* BEQL */
        if (this.r[(instr >>> 21) & 31] === this.r[(instr >>> 16) & 31]) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
        this.skipNextInstr();
        return;
    case 21: /* BNEL */
        if (this.r[(instr >>> 21) & 31] !== this.r[(instr >>> 16) & 31]) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
        this.skipNextInstr();
        return;
    case 22: /* BLEZL */
        if ((this.r[(instr >>> 21) & 31] | 0) <= 0) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
        this.skipNextInstr();
        return;
    case 23: /* BGTZL */
        if ((this.r[(instr >>> 21) & 31] | 0) > 0) { this.branchTo(this.npc + (((instr << 16) >> 16) << 2)); return; }
        this.skipNextInstr();
        return;

    case 28: /* SPECIAL2 */
        switch (fn) {
        case 0: /* MADD */
        case 1: /* MADDU */
        case 4: /* MSUB */
        case 5: /* MSUBU */
            var ma = this.r[(instr >>> 21) & 31];
            var mb = this.r[(instr >>> 16) & 31];
            var mlo, mhi, mcarry;
            if (fn === 0 || fn === 4) {
                var sa_ = ma | 0, sb_ = mb | 0;
                var ahiLo = this.mul64u(sa_ < 0 ? (-sa_) >>> 0 : sa_ >>> 0,
                                        sb_ < 0 ? (-sb_) >>> 0 : sb_ >>> 0);
                mlo = ahiLo[0]; mhi = ahiLo[1];
                if ((sa_ < 0) !== (sb_ < 0)) {
                    mcarry = (mlo === 0) ? 1 : 0;
                    mlo = (-mlo) >>> 0;
                    mhi = (~mhi + mcarry) >>> 0;
                }
            } else {
                var uhiLo = this.mul64u(ma, mb);
                mlo = uhiLo[0]; mhi = uhiLo[1];
            }
            if (fn === 0 || fn === 1) {
                var oldLo = this.lo >>> 0;
                var newLo = (oldLo + mlo) >>> 0;
                this.hi = ((this.hi >>> 0) + mhi + (newLo < oldLo ? 1 : 0)) >>> 0;
                this.lo = newLo;
            } else {
                var oldLo2 = this.lo >>> 0;
                var newLo2 = (oldLo2 - mlo) >>> 0;
                this.hi = ((this.hi >>> 0) - mhi - (oldLo2 < mlo ? 1 : 0)) >>> 0;
                this.lo = newLo2;
            }
            break;
        case 2: /* MUL */
            if (instr & 0x7c0) { this.takeReservedInstrExc(); return; }
            this.setRegD(instr, (this.r[(instr >>> 21) & 31] | 0) * (this.r[(instr >>> 16) & 31] | 0));
            break;
        case 32: /* CLZ */
            this.setRegD(instr, this.clz32(this.r[(instr >>> 21) & 31]));
            break;
        case 33: /* CLO */
            this.setRegD(instr, this.clz32(~this.r[(instr >>> 21) & 31]));
            break;
        default:
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 31: /* SPECIAL3 */
        switch (fn) {
        case 0: /* EXT */
            a = (instr >>> 6) & 0x1f;
            b = ((instr >>> 11) & 0x1f) + 1;
            c = 32 - b - a;
            d = 32 - b;
            t = (this.r[(instr >>> 21) & 31] << c) >>> d;
            this.setRegT(instr, t);
            break;
        case 4: /* INS */
            a = (instr >>> 6) & 0x1f;
            b = (instr >>> 11) & 0x1f;
            c = b - a + 1;
            d = ((1 << c) - 1) << a;
            t = this.r[(instr >>> 16) & 31];
            t = (t & ~d) | ((this.r[(instr >>> 21) & 31] << a) & d);
            this.setRegT(instr, t);
            break;
        case 32:
            switch (sa) {
            case 2: /* WSBH */
                t = this.r[(instr >>> 16) & 31];
                t = ((t & 0xff00ff00) >>> 8) | ((t << 8) & 0xff00ff00);
                this.setRegD(instr, t);
                break;
            case 16: /* SEB */
                this.setRegD(instr, ((this.r[(instr >>> 16) & 31] & 0xff) << 24) >> 24);
                break;
            case 24: /* SEH */
                this.setRegD(instr, ((this.r[(instr >>> 16) & 31] & 0xffff) << 16) >> 16);
                break;
            default:
                this.takeReservedInstrExc();
                return;
            }
            break;
        default:
            this.takeReservedInstrExc();
            return;
        }
        break;

    case 32: /* LB */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 1, false, 0)) return;
        this.setRegT(instr, (this._dval << 24) >> 24);
        break;
    case 33: /* LH */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 2, false, 0)) return;
        this.setRegT(instr, (this._dval << 16) >> 16);
        break;
    case 34: /* LWL */
    case 38: /* LWR */
    case 42: /* SWL */
    case 46: /* SWR */
        va = (this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0;
        b = this.r[(instr >>> 16) & 31] >>> 0;
        if (!this.dataAccess(va & 0xfffffffc, 4, false, 0)) return;
        d = this._dval >>> 0;
        if (op & 8) { /* store */
            if (op & 4) { /* SWR */
                if (va & 3) {
                    var nswr = (va & 3) * 8;
                    b = (b << nswr) >>> 0;
                    d = (d << (32 - nswr)) >>> (32 - nswr);
                    d = (d | b) >>> 0;
                } else d = b;
            } else { /* SWL */
                var nswl = 3 - (va & 3);
                if (nswl) {
                    var shswl = nswl * 8;
                    b = b >>> shswl;
                    d = (d >>> (32 - shswl)) << (32 - shswl);
                    d = (d | b) >>> 0;
                } else d = b;
            }
            if (!this.dataAccess(va & 0xfffffffc, 4, true, d)) return;
        } else { /* load */
            if (op & 4) { /* LWR */
                if (va & 3) {
                    var nlwr = (va & 3) * 8;
                    d = d >>> nlwr;
                    b = (b >>> (32 - nlwr)) << (32 - nlwr);
                    b = (b | d) >>> 0;
                } else b = d;
            } else { /* LWL */
                var nlwl = 3 - (va & 3);
                if (nlwl) {
                    var shlwl = nlwl * 8;
                    d = (d << shlwl) >>> 0;
                    b = (b << (32 - shlwl)) >>> (32 - shlwl);
                    b = (b | d) >>> 0;
                } else b = d;
            }
            this.setRegT(instr, b);
        }
        break;
    case 35: /* LW */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, false, 0)) return;
        this.setRegT(instr, this._dval);
        break;
    case 36: /* LBU */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 1, false, 0)) return;
        this.setRegT(instr, this._dval & 0xff);
        break;
    case 37: /* LHU */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 2, false, 0)) return;
        this.setRegT(instr, this._dval & 0xffff);
        break;
    case 40: /* SB */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 1, true, this.r[(instr >>> 16) & 31] & 0xff)) return;
        break;
    case 41: /* SH */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 2, true, this.r[(instr >>> 16) & 31] & 0xffff)) return;
        break;
    case 43: /* SW */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, true, this.r[(instr >>> 16) & 31] >>> 0)) return;
        break;
    case 48: /* LL */
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, false, 0)) return;
        this.setRegT(instr, this._dval);
        this.llbit = true;
        break;
    case 56: /* SC */
        if (!this.llbit) this.setRegT(instr, 0);
        else {
            if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, true, this.r[(instr >>> 16) & 31] >>> 0)) return;
            this.setRegT(instr, 1);
        }
        this.llbit = false;
        break;
    case 47: /* CACHE */
    case 51: /* PREF */
        break;
    case 49: /* LWC1 */
        if (!this.copAccess(1)) return;
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, false, 0)) return;
        this.fpr[rt] = this._dval >>> 0;
        break;
    case 57: /* SWC1 */
        if (!this.copAccess(1)) return;
        if (!this.dataAccess((this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0, 4, true, this.fpr[rt])) return;
        break;
    case 53: /* LDC1 */
        if (!this.copAccess(1)) return;
        va = (this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0;
        if (va & 7) { this.takeAddressError(va, false); return; }
        if (!this.dataAccess(va, 4, false, 0)) return;
        this.fpr[rt] = this._dval >>> 0;
        if (!this.dataAccess(va + 4, 4, false, 0)) return;
        this.fpr[(rt + 1) & 31] = this._dval >>> 0;
        break;
    case 61: /* SDC1 */
        if (!this.copAccess(1)) return;
        va = (this.r[(instr >>> 21) & 31] + ((instr << 16) >> 16)) >>> 0;
        if (va & 7) { this.takeAddressError(va, true); return; }
        if (!this.dataAccess(va, 4, true, this.fpr[rt])) return;
        if (!this.dataAccess(va + 4, 4, true, this.fpr[(rt + 1) & 31])) return;
        break;
    default:
        this.takeReservedInstrExc();
        return;
    }

    this.noBranchTaken();
};

WL.CPU.prototype.step = function () {
    if (this.halted) return false;
    this.cycles++;
    if (!this.inDelaySlot && (this.status & C0_IE) &&
        (((this.status & C0_IM) & (this.cause & C0_IM)) !== 0)) {
        this.takeIrq();
        return true;
    }
    if (!this.fetch()) return true;
    this.exec(this._insn);
    return true;
};

WL.CPU.prototype.run = function (maxSteps) {
    var n = 0;
    if (maxSteps === undefined) maxSteps = 100000000;
    while (!this.halted && n < maxSteps) {
        this.step();
        n++;
    }
    return n;
};
