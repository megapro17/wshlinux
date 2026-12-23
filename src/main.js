/* WSHLinux entry point. Runs under WSH (cscript) and under Node (dev). */
WL.runTest = function (io) {
    var m = new WL.Machine(io);
    m.bootRaw(0x80000000, WL.demoProgram());
    var steps = m.run(1000000);
    if (m.cpu.failed) {
        io.writeLine("CPU error: " + m.cpu.failed);
        return 1;
    }
    if (!m.cpu.halted) {
        io.writeLine("CPU did not halt");
        return 1;
    }
    return m.cpu.exitCode;
};

WL.printUsage = function (io) {
    io.writeLine("WSHLinux " + WL.VERSION);
    io.writeLine("Usage: cscript //nologo wshlinux.js [--test | --boot <file.b64|file.bin> [addr]]");
    io.writeLine("  --test       run built-in MIPS smoke test");
    io.writeLine("  --boot FILE  boot ELF32 LE MIPS Linux kernel or raw binary");
    io.writeLine("  --mem MB     emulated RAM in MiB (multiple of 16, default 16)");
    io.writeLine("  --steps N    max CPU instructions to run (default 300000000)");
    io.writeLine("  --disk FILE  attach PVD disk image (raw sectors)");
    io.writeLine("  --input STR  feed console input (queued until DZ11 RX enabled)");
    io.writeLine("  .b64 images are base64 text; other files need ADODB.Stream in WSH");
};

WL.isELF = function (bytes) {
    if (!bytes || bytes.length <= 4) return false;
    if (typeof bytes === "string") {
        return bytes.charCodeAt(0) === 0x7f && bytes.charCodeAt(1) === 0x45 &&
            bytes.charCodeAt(2) === 0x4c && bytes.charCodeAt(3) === 0x46;
    }
    return bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
};

WL.main = function (argv) {
    var io = WL.io;
    if (!io) throw new Error("WL.io is not set");
    var mode = "auto";
    var bootFile = null;
    var loadAddr = 0x80000000;
    var memMB = 16;
    var maxSteps = 0; /* 0 = unlimited (interactive shell) */
    var diskFile = null;
    var inputStr = null;
    var i;
    var arg;
    var bytes = null;
    var payload = null;
    var embeddedDisk = null;
    var m;
    var steps;
    var boot;

    for (i = 0; i < argv.length; i++) {
        arg = String(argv[i]);
        if (arg === "--help" || arg === "-h") {
            WL.printUsage(io);
            return 0;
        }
        if (arg === "--version") {
            io.writeLine("WSHLinux " + WL.VERSION);
            return 0;
        }
        if (arg === "--test") {
            mode = "test";
            continue;
        }
        if (arg === "--mem") {
            i++;
            if (i >= argv.length) { io.writeLine("--mem requires MB value"); return 2; }
            memMB = parseInt(String(argv[i]), 10) || 16;
            if (memMB < 16) memMB = 16;
            memMB = Math.floor(memMB / 16) * 16;
            continue;
        }
        if (arg === "--steps") {
            i++;
            if (i >= argv.length) { io.writeLine("--steps requires count"); return 2; }
            maxSteps = parseInt(String(argv[i]), 10) || 300000000;
            continue;
        }
        if (arg === "--disk") {
            i++;
            if (i >= argv.length) { io.writeLine("--disk requires file"); return 2; }
            diskFile = String(argv[i]);
            continue;
        }
        if (arg === "--input") {
            i++;
            if (i >= argv.length) { io.writeLine("--input requires string"); return 2; }
            inputStr = String(argv[i]);
            continue;
        }
        if (arg === "--boot") {
            mode = "boot";
            i++;
            if (i >= argv.length) {
                io.writeLine("--boot requires a file name");
                return 2;
            }
            bootFile = String(argv[i]);
            continue;
        }
        if (mode === "auto") {
            mode = "boot";
            bootFile = arg;
            continue;
        }
        if (mode === "boot" && bootFile !== null) {
            loadAddr = parseInt(arg, arg.indexOf("0x") === 0 ? 16 : 10);
            continue;
        }
    }

    if (mode === "auto") {
        io.writeLine("WSHLinux " + WL.VERSION + " - Linux/MIPS emulator in WSH JScript");
        if (io.fileExists("images/kernel.b64")) {
            mode = "boot";
            bootFile = "images/kernel.b64";
            if (!diskFile && io.openDisk) {
                if (io.fileExists("images/rootfs.img")) diskFile = "images/rootfs.img";
                else if (io.fileExists("images/rootfs.b64")) diskFile = "images/rootfs.b64";
            }
        } else {
            if (io.readEmbeddedB64) payload = io.readEmbeddedB64();
            if (payload) {
                io.writeLine("Booting embedded image...");
                mode = "boot";
                var rawPayload = WL.util.b64decodeToStr(payload);
                var parts = WL.unpackPayload(rawPayload);
                bytes = parts.kernel;
                if (parts.disk) embeddedDisk = WL.makeDiskFromString(parts.disk);
            } else {
                io.writeLine("No images/kernel.b64 or embedded image - running built-in demo.");
                mode = "test";
            }
        }
    }

    if (mode === "test") {
        return WL.runTest(io);
    }

    if (mode === "boot") {
        if (!bytes) {
            if (!bootFile) {
                io.writeLine("No boot image specified");
                return 2;
            }
            try {
                if (/\.b64$/i.test(bootFile)) {
                    bytes = WL.util.b64decodeToStr(io.readFileText(bootFile));
                } else {
                    bytes = io.readFileBytes(bootFile);
                }
            } catch (e) {
                /* Wine's cscript swallows uncaught JScript errors silently */
                io.writeLine("Cannot read image '" + bootFile + "': " + e.message);
                return 2;
            }
        }
        if (!bytes || bytes.length === 0) {
            io.writeLine("Image is empty or unreadable: " + bootFile);
            return 2;
        }
        var disk = embeddedDisk;
        if (!disk && diskFile && io.openDisk) {
            try { disk = io.openDisk(diskFile); }
            catch (e4) { io.writeLine("Cannot open disk '" + diskFile + "': " + e4.message); return 2; }
        }
        m = new WL.Machine(io, { ramSize: memMB * 1024 * 1024, disk: disk });
        if (WL.isELF(bytes)) {
            boot = m.bootLinux(bytes);
            if (!boot) {
                io.writeLine("Not a supported ELF32 LE MIPS image");
                return 2;
            }
            io.writeLine("Loaded Linux/MIPS ELF: entry " + WL.util.hex32(boot.entry) +
                         ", " + boot.loaded + " segment(s), " + bytes.length + " bytes");
            if (inputStr !== null) m.feedString(inputStr + "\r", 0);
            steps = m.run(maxSteps || 2000000000);
            if (m.cpu.failed) {
                io.writeLine("CPU error: " + m.cpu.failed);
                return 1;
            }
            io.writeLine("Stopped after " + steps + " instructions, pc=" + WL.util.hex32(m.cpu.pc));
            return 0;
        }
        m.bootRaw(loadAddr, bytes);
        io.writeLine("Loaded " + bytes.length + " bytes at " + WL.util.hex32(loadAddr));
        steps = m.run(maxSteps || 2000000000);
        if (m.cpu.failed) {
            io.writeLine("CPU error: " + m.cpu.failed);
            return 1;
        }
        io.writeLine("Halted after " + steps + " instructions, exit code " + m.cpu.exitCode);
        return m.cpu.exitCode;
    }

    WL.printUsage(io);
    return 2;
};

if (typeof WScript !== "undefined") {
    var __wshArgv = [];
    var __wshI;
    for (__wshI = 0; __wshI < WScript.Arguments.length; __wshI++) {
        __wshArgv[__wshArgv.length] = WScript.Arguments(__wshI);
    }
    WScript.Quit(WL.main(__wshArgv));
}
