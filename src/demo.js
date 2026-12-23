/* Tiny MIPS assembler helpers and the built-in demo program.
 * Hypercalls use the LinuxCard COP3 HYPERCALL instruction.
 */
WL.asm = {};

WL.asm.insn = function (w) {
    w = w >>> 0;
    return [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, (w >>> 24) & 255];
};

WL.asm.addiu = function (rt, rs, imm) {
    return WL.asm.insn((0x09 << 26) | ((rs & 31) << 21) | ((rt & 31) << 16) | (imm & 0xffff));
};

WL.asm.ori = function (rt, rs, imm) {
    return WL.asm.insn((0x0d << 26) | ((rs & 31) << 21) | ((rt & 31) << 16) | (imm & 0xffff));
};

WL.asm.lui = function (rt, imm) {
    return WL.asm.insn((0x0f << 26) | ((rt & 31) << 16) | (imm & 0xffff));
};

WL.asm.addu = function (rd, rs, rt) {
    return WL.asm.insn(((rs & 31) << 21) | ((rt & 31) << 16) | ((rd & 31) << 11) | 0x21);
};

WL.asm.beq = function (rs, rt, off) {
    return WL.asm.insn((0x04 << 26) | ((rs & 31) << 21) | ((rt & 31) << 16) | (off & 0xffff));
};

WL.asm.mult = function (rs, rt) {
    return WL.asm.insn(((rs & 31) << 21) | ((rt & 31) << 16) | 0x18);
};

WL.asm.div = function (rs, rt) {
    return WL.asm.insn(((rs & 31) << 21) | ((rt & 31) << 16) | 0x1a);
};

WL.asm.hypercall = function () {
    return WL.asm.insn(0x4f646776);
};

WL.asm.nop = function () {
    return WL.asm.insn(0);
};

/* Program: print text via H_CONSOLE_WRITE (1), then H_TERM (5). */
WL.demoProgram = function (text) {
    if (text === undefined) text = "WSH Linux OK\n";
    var code = [];
    var i;
    var j;
    var chunk;

    function emit(arr) {
        for (i = 0; i < arr.length; i++) code[code.length] = arr[i];
    }

    emit(WL.asm.addiu(1, 0, 1)); /* $at = H_CONSOLE_WRITE */
    for (j = 0; j < text.length; j++) {
        chunk = text.charCodeAt(j) & 0xff;
        emit(WL.asm.addiu(4, 0, chunk)); /* $a0 = char */
        emit(WL.asm.hypercall());
    }
    emit(WL.asm.addiu(1, 0, 5)); /* H_TERM */
    emit(WL.asm.hypercall());
    return code;
};
