/* MIPS FPU (COP1) interpreter for WSHLinux.
 * Ported/adapted from LinuxCard source/emu/fpu.c
 * (c) 2021 Dmitry Grinberg, non-commercial use / licensing@dmitry.gr.
 */
WL.FCR_C = 0x00800000;
WL.FCR_UNIMPL = 0x00020000;
WL.FCR_INVAL_OP = 0x10;
WL.FCR_DIV0 = 0x08;
WL.FCR_OVF = 0x04;
WL.FCR_UDF = 0x02;
WL.FCR_INEX = 0x01;
WL.FCR_FLAGS_SHIFT = 2;
WL.FCR_ENABLES_SHIFT = 7;
WL.FCR_CAUSE_SHIFT = 12;

WL._f64buf = null;
WL._f32buf = null;
if (typeof ArrayBuffer !== "undefined" && typeof Float64Array !== "undefined" &&
    typeof Uint32Array !== "undefined" && typeof Float32Array !== "undefined") {
    WL._f64buf = new ArrayBuffer(8);
    WL._f64 = new Float64Array(WL._f64buf);
    WL._u32 = new Uint32Array(WL._f64buf);
    WL._f32buf = new ArrayBuffer(4);
    WL._f32 = new Float32Array(WL._f32buf);
    WL._f32u = new Uint32Array(WL._f32buf);
}

WL.f32 = function (x) {
    if (WL._f32) { WL._f32[0] = x; return WL._f32[0]; }
    return x;
};

WL.f32ToBits = function (x) {
    if (WL._f32) { WL._f32[0] = x; return WL._f32u[0] >>> 0; }
    /* ES3 fallback: approximate float32 encoding (JScript has no typed arrays) */
    if (x !== x) return 0x7fc00000;
    var sign = (x < 0 || (x === 0 && 1 / x < 0)) ? 0x80000000 : 0;
    x = Math.abs(x);
    if (x === 0) return sign;
    if (x === Infinity) return (sign | 0x7f800000) >>> 0;
    var e = Math.floor(Math.log(x) / Math.LN2);
    var m = x / Math.pow(2, e) - 1;
    var exp = e + 127;
    if (exp <= 0) {
        var mm = Math.round(x / Math.pow(2, -126) * 8388608);
        return (sign | (mm & 0x7fffff)) >>> 0;
    }
    if (exp >= 255) return (sign | 0x7f800000) >>> 0;
    var frac = Math.round(m * 8388608);
    if (frac >= 8388608) { frac = 0; exp++; }
    if (exp >= 255) return (sign | 0x7f800000) >>> 0;
    return (sign | (exp << 23) | (frac & 0x7fffff)) >>> 0;
};

WL.bitsToF32 = function (u) {
    u = u >>> 0;
    if (WL._f32) { WL._f32u[0] = u; return WL._f32[0]; }
    var sign = (u >>> 31) ? -1 : 1;
    var exp = (u >>> 23) & 0xff;
    var frac = u & 0x7fffff;
    if (exp === 0) return frac === 0 ? 0 : sign * frac * Math.pow(2, -149);
    if (exp === 255) return frac ? NaN : sign * Infinity;
    return sign * (1 + frac / 8388608) * Math.pow(2, exp - 127);
};

WL.doubleToBits = function (x) {
    if (WL._f64) {
        WL._f64[0] = x;
        return [WL._u32[0] >>> 0, WL._u32[1] >>> 0];
    }
    /* approximate ES3 fallback */
    if (x !== x) return [0, 0x7ff80000];
    if (x === 0) return [0, (1 / x < 0) ? 0x80000000 : 0];
    var hi = 0;
    if (x < 0) { hi = 0x80000000; x = -x; }
    if (x === Infinity) return [0, (hi | 0x7ff00000) >>> 0];
    var e = Math.floor(Math.log(x) / Math.LN2);
    var m = x / Math.pow(2, e) - 1;
    var exp = e + 1023;
    var hiMant = Math.floor(m * 1048576) & 0xfffff;
    var loMant = Math.floor((m * 1048576 - hiMant) * 4294967296) >>> 0;
    return [loMant, (hi | (exp << 20) | hiMant) >>> 0];
};

WL.bitsToDouble = function (lo, hi) {
    lo = lo >>> 0; hi = hi >>> 0;
    if (WL._f64) {
        WL._u32[0] = lo;
        WL._u32[1] = hi;
        return WL._f64[0];
    }
    var sign = (hi >>> 31) ? -1 : 1;
    var exp = (hi >>> 20) & 0x7ff;
    var mant = ((hi & 0xfffff) * 4294967296 + lo) / 4503599627370496;
    if (exp === 0) return mant === 0 ? 0 : sign * mant * Math.pow(2, -1022);
    if (exp === 2047) return mant ? NaN : sign * Infinity;
    return sign * (1 + mant) * Math.pow(2, exp - 1023);
};

WL.fpuGetS = function (cpu, r) { return WL.bitsToF32(cpu.fpr[r]); };
WL.fpuSetS = function (cpu, r, v) { cpu.fpr[r] = WL.f32ToBits(WL.f32(v)); };
WL.fpuGetD = function (cpu, r) {
    var k = (r & 30);
    return WL.bitsToDouble(cpu.fpr[k], cpu.fpr[k + 1]);
};
WL.fpuSetD = function (cpu, r, v) {
    var k = (r & 30);
    var b = WL.doubleToBits(v);
    cpu.fpr[k] = b[0];
    cpu.fpr[k + 1] = b[1];
};
WL.fpuGetW = function (cpu, r) { return cpu.fpr[r] | 0; };
WL.fpuSetW = function (cpu, r, v) { cpu.fpr[r] = v | 0; };

WL.roundAway = function (x) {
    if (x < 0) return -Math.round(-x);
    return Math.round(x);
};

/* Returns true if instruction completed; false if it took an exception. */
WL.fpuOp = function (instr, cpu) {
    var fmt = (instr >>> 21) & 31;
    var rs = (instr >>> 11) & 31; /* source */
    var rt = (instr >>> 16) & 31; /* source 2 / dest for W */
    var rd = (instr >>> 6) & 31;  /* dest */
    var op = instr & 63;
    var isDouble = (fmt === 17);
    var isFloat = (fmt === 16);
    var isFixed = (fmt === 20);
    var s, t, r, ret, cond;
    var fcr = cpu.fcr >>> 0;

    if (fcr & ((WL.FCR_INVAL_OP | WL.FCR_OVF | WL.FCR_UDF | WL.FCR_INEX) << WL.FCR_ENABLES_SHIFT)) {
        /* Trapping enabled: let kernel emulate. Report invalid. */
        cpu.fcr = fcr | WL.FCR_UNIMPL;
        return false;
    }
    fcr &= ~((WL.FCR_INVAL_OP | WL.FCR_OVF | WL.FCR_UDF | WL.FCR_INEX) << WL.FCR_CAUSE_SHIFT);
    cpu.fcr = fcr >>> 0;

    function getVal(reg) {
        if (isDouble) return WL.fpuGetD(cpu, reg);
        if (isFloat) return WL.fpuGetS(cpu, reg);
        return WL.fpuGetW(cpu, reg);
    }
    function setVal(reg, v) {
        if (isDouble) WL.fpuSetD(cpu, reg, v);
        else if (isFloat) WL.fpuSetS(cpu, reg, v);
        else WL.fpuSetW(cpu, reg, v);
    }
    function setDest(val) {
        if (isDouble) WL.fpuSetD(cpu, rd, val);
        else if (isFloat) WL.fpuSetS(cpu, rd, val);
        else WL.fpuSetW(cpu, rd, val);
    }
    function flagsDiv0() {
        cpu.fcr = (cpu.fcr | ((WL.FCR_DIV0 << WL.FCR_CAUSE_SHIFT) | (WL.FCR_DIV0 << WL.FCR_FLAGS_SHIFT))) >>> 0;
        return !(cpu.fcr & (WL.FCR_DIV0 << WL.FCR_ENABLES_SHIFT));
    }

    switch (op) {
    case 0x00: /* ADD */
        if (!isDouble && !isFloat) return false;
        setDest(getVal(rs) + getVal(rt));
        return true;
    case 0x01: /* SUB */
        if (!isDouble && !isFloat) return false;
        setDest(getVal(rs) - getVal(rt));
        return true;
    case 0x02: /* MUL */
        if (!isDouble && !isFloat) return false;
        setDest(getVal(rs) * getVal(rt));
        return true;
    case 0x03: /* DIV */
        if (!isDouble && !isFloat) return false;
        t = getVal(rt);
        s = getVal(rs);
        if (t === 0) {
            if (!flagsDiv0()) return false;
        }
        setDest(s / t);
        return true;
    case 0x04: /* SQRT (MIPS IV, harmless to support) */
        if (!isDouble && !isFloat) return false;
        s = getVal(rs);
        if (s < 0) {
            cpu.fcr = (cpu.fcr | WL.FCR_INVAL_OP) >>> 0;
            setDest(NaN);
        } else setDest(Math.sqrt(s));
        return true;
    case 0x05: /* ABS */
        if (!isDouble && !isFloat) return false;
        s = getVal(rs);
        setDest(s < 0 ? -s : s);
        return true;
    case 0x06: /* MOV */
        if (!isDouble && !isFloat) return false;
        setDest(getVal(rs));
        return true;
    case 0x07: /* NEG */
        if (!isDouble && !isFloat) return false;
        setDest(-getVal(rs));
        return true;
    case 0x0c: /* ROUND.W */
        if (!isDouble && !isFloat) return false;
        WL.fpuSetW(cpu, rd, WL.roundAway(getVal(rs)));
        return true;
    case 0x0d: /* TRUNC.W */
        if (!isDouble && !isFloat) return false;
        s = getVal(rs);
        WL.fpuSetW(cpu, rd, s < 0 ? Math.ceil(s) : Math.floor(s));
        return true;
    case 0x0e: /* CEIL.W */
        if (!isDouble && !isFloat) return false;
        WL.fpuSetW(cpu, rd, Math.ceil(getVal(rs)));
        return true;
    case 0x0f: /* FLOOR.W */
        if (!isDouble && !isFloat) return false;
        WL.fpuSetW(cpu, rd, Math.floor(getVal(rs)));
        return true;
    case 0x20: /* CVT.S */
        if (isFloat) return false;
        if (isDouble) { s = WL.fpuGetD(cpu, rs); WL.fpuSetS(cpu, rd, s); return true; }
        if (isFixed) { s = WL.fpuGetW(cpu, rs); WL.fpuSetS(cpu, rd, s); return true; }
        return false;
    case 0x21: /* CVT.D */
        if (isDouble) return false;
        if (isFloat) { s = WL.fpuGetS(cpu, rs); WL.fpuSetD(cpu, rd, s); return true; }
        if (isFixed) { s = WL.fpuGetW(cpu, rs); WL.fpuSetD(cpu, rd, s); return true; }
        return false;
    case 0x24: /* CVT.W */
        if (!isDouble && !isFloat) return false;
        s = getVal(rs);
        switch (cpu.fcr & 3) {
        case 0: ret = WL.roundAway(s); break;
        case 1: ret = s < 0 ? Math.ceil(s) : Math.floor(s); break;
        case 2: ret = Math.ceil(s); break;
        case 3: ret = Math.floor(s); break;
        default: ret = WL.roundAway(s);
        }
        WL.fpuSetW(cpu, rd, ret);
        return true;
    default:
        if (op >= 0x30 && op <= 0x3f) { /* C.cond.fmt */
            if (!isDouble && !isFloat) return false;
            s = getVal(rs);
            t = getVal(rt);
            cond = 0;
            if (s !== s || t !== t) cond = 1;
            else {
                if (s === t) cond |= 2;
                if (s < t) cond |= 4;
            }
            if ((cond & 1) && (op & 8)) {
                cpu.fcr = (cpu.fcr | ((WL.FCR_INVAL_OP << WL.FCR_CAUSE_SHIFT) |
                                       (WL.FCR_INVAL_OP << WL.FCR_FLAGS_SHIFT))) >>> 0;
                return false;
            }
            var cc = (instr >>> 8) & 7;
            var cbit = 1 << (23 + cc);
            if (op & cond) cpu.fcr = (cpu.fcr | cbit) >>> 0;
            else cpu.fcr = (cpu.fcr & ~cbit) >>> 0;
            return true;
        }
        cpu.fcr = (cpu.fcr | WL.FCR_UNIMPL) >>> 0;
        return false;
    }
};
