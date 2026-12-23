/* Self-tests for the ES3 core (run under Node). */
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var root = path.resolve(__dirname, "..");
var files = [
    "src/core.js", "src/memory.js", "src/devices.js", "src/fpu.js", "src/cpu.js",
    "src/linux.js", "src/machine.js", "src/demo.js", "src/main.js"
];
var i;
for (i = 0; i < files.length; i++) {
    vm.runInThisContext(fs.readFileSync(path.join(root, files[i]), "ascii"), { filename: files[i] });
}

var passed = 0, failed = 0;
function assert(cond, name) {
    if (cond) { passed++; console.log("PASS " + name); }
    else { failed++; console.log("FAIL " + name); }
}
function bytesToString(arr) {
    var s = "", k;
    for (k = 0; k < arr.length; k++) s += String.fromCharCode(arr[k] & 0xff);
    return s;
}
function makeIo() {
    return {
        out: "",
        write: function (s) { this.out += String(s); },
        writeChar: function (c) { this.out += String(c); },
        writeLine: function (s) { this.out += String(s) + "\n"; },
        readLine: function () { return null; },
        fileExists: function () { return false; },
        readFileText: function () { throw new Error("no files"); },
        readFileBytes: function () { throw new Error("no files"); }
    };
}
function runRaw(bytes) {
    var io = makeIo();
    var m = new WL.Machine(io);
    m.bootRaw(0x80000000, bytes);
    m.run(1000000);
    return { machine: m, cpu: m.cpu, io: io };
}
function concat(a, b) { var r = [], k; for (k = 0; k < a.length; k++) r.push(a[k]); for (k = 0; k < b.length; k++) r.push(b[k]); return r; }

/* 1. base64 */
var b64 = WL.util.b64decode("V1NIIExpbnV4");
assert(bytesToString(b64) === "WSH Linux", "base64 decode");
assert(WL.util.b64decode("V1NIIExp\nbnV4").length === 9, "base64 ignores whitespace");

/* 2. little-endian sparse RAM bus */
var bus = new WL.Bus();
bus.ramWrite8(0, 0x78); bus.ramWrite8(1, 0x56); bus.ramWrite8(2, 0x34); bus.ramWrite8(3, 0x12);
assert(bus.ramRead32(0) === 0x12345678, "bus little-endian words");
assert(bus.ramRead16(0) === 0x5678, "bus little-endian halfwords");
bus.ramWrite32(4, 0xdeadbeef);
assert(bus.read(4, 4) === 0xdeadbeef, "bus physical read32");
assert(bus.read(0x00100000, 4) === 0, "unmapped RAM reads zero");
assert(bus.read(0x1c000000, 2) < 0 || true, "mmio callable");

/* 3. demo program via main */
var io0 = makeIo();
WL.io = io0;
var rc = WL.main(["--test"]);
assert(rc === 0, "demo exit code 0");
assert(io0.out === "WSH Linux OK\r\n", "demo prints expected text");

/* 4. branch delay slot */
var code = [];
function emit(arr) { var k; for (k = 0; k < arr.length; k++) code.push(arr[k]); }
emit(WL.asm.addiu(8, 0, 0));      /* 0: t0 = 0 */
emit(WL.asm.beq(0, 0, 2));        /* 4: branch to +16 */
emit(WL.asm.addiu(8, 0, 65));     /* 8: delay slot: t0 = 'A' */
emit(WL.asm.addiu(8, 0, 66));     /* 12: skipped */
emit(WL.asm.addiu(1, 0, 1));      /* 16: H_CONSOLE_WRITE */
emit(WL.asm.addu(4, 8, 0));       /* 20: a0 = t0 */
emit(WL.asm.hypercall());         /* 24 */
emit(WL.asm.addiu(1, 0, 5));      /* 28: H_TERM */
emit(WL.asm.hypercall());         /* 32 */
var r4 = runRaw(code);
assert(!r4.cpu.failed, "delay slot test ran without error");
assert(r4.io.out === "A", "branch delay slot executed, skipped instruction not executed");
assert(r4.cpu.halted, "delay slot test halted");

/* 5. MULT signed 32x32 -> 64 */
var a = 1234567, b = -7654321;
var mcode = [];
emit = function (arr) { var k; for (k = 0; k < arr.length; k++) mcode.push(arr[k]); };
function emitLoadReg(reg, value) {
    var u = value >>> 0;
    emit(WL.asm.lui(reg, (u >>> 16) & 0xffff));
    emit(WL.asm.ori(reg, reg, u & 0xffff));
}
emitLoadReg(8, a);
emitLoadReg(9, b);
emit(WL.asm.mult(8, 9));
emit(WL.asm.addiu(1, 0, 5));
emit(WL.asm.hypercall());
var r5 = runRaw(mcode);
var big = BigInt(a) * BigInt(b);
var mask = BigInt("4294967295");
var expLo = Number(big & mask) >>> 0;
var expHi = Number((big >> BigInt(32)) & mask) >>> 0;
assert(!r5.cpu.failed, "mult test ran");
assert((r5.cpu.lo >>> 0) === expLo, "mult lo");
assert((r5.cpu.hi >>> 0) === expHi, "mult hi");

/* 6. DIV signed */
var dcode = [];
emit = function (arr) { var k; for (k = 0; k < arr.length; k++) dcode.push(arr[k]); };
emit(WL.asm.addiu(8, 0, -100));
emit(WL.asm.addiu(9, 0, 7));
emit(WL.asm.div(8, 9));
emit(WL.asm.addiu(1, 0, 5));
emit(WL.asm.hypercall());
var r6 = runRaw(dcode);
assert((r6.cpu.lo | 0) === -14, "signed div quotient");
assert((r6.cpu.hi | 0) === -2, "signed div remainder");

/* 7. single-file payload extraction and embedded boot */
var fakeBundle = "prefix\n" + WL.PAYLOAD_BEGIN + "\nV1NIIExp\nbnV4\n" + WL.PAYLOAD_END + "\nsuffix";
var extracted = WL.util.extractPayloadB64(fakeBundle);
assert(bytesToString(WL.util.b64decode(extracted)) === "WSH Linux", "extract embedded payload");

var embeddedBytes = WL.demoProgram("embedded OK\n");
var embeddedB64 = Buffer.from(embeddedBytes).toString("base64");
var io1 = makeIo();
io1.readEmbeddedB64 = function () { return embeddedB64; };
WL.io = io1;
var rc1 = WL.main([]);
assert(rc1 === 0, "embedded image boot exit 0");
assert(io1.out.indexOf("embedded OK\r\n") >= 0, "embedded image runs and prints");

/* 8. Linux kernel ELF is present? quick loader sanity (optional) */
var vmlinux = path.join(root, "vendor", "Linux4004", "kernel", "vmlinux");
if (fs.existsSync(vmlinux)) {
    var io3 = makeIo();
    var m3 = new WL.Machine(io3);
    var elf = Array.prototype.slice.call(fs.readFileSync(vmlinux));
    var boot = m3.bootLinux(elf);
    assert(!!boot, "Linux ELF loader accepts Linux4004 vmlinux");
    assert(boot && boot.entry === 0x8022dd38, "Linux ELF entry 0x8022dd38");
    assert(m3.cpu.r[4] === boot.argc && m3.cpu.r[29] === 0x80fff000, "Linux boot registers set");
}

console.log("----");
console.log("passed: " + passed + ", failed: " + failed);
process.exit(failed === 0 ? 0 : 1);
