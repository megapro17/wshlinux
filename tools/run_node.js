/* Development runner: execute the ES3 core under Node instead of WSH.
 * Usage: node tools/run_node.js --test
 *        node tools/run_node.js --boot images/kernel.b64
 */
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var root = path.resolve(__dirname, "..");
process.chdir(root);

var files = [
    "src/core.js",
    "src/memory.js",
    "src/devices.js",
    "src/fpu.js",
    "src/cpu.js",
    "src/linux.js",
    "src/machine.js",
    "src/demo.js",
    "src/main.js"
];

var i;
for (i = 0; i < files.length; i++) {
    vm.runInThisContext(fs.readFileSync(path.join(root, files[i]), "ascii"), { filename: files[i] });
}

function readLineSync() {
    var buf = Buffer.alloc(1);
    var line = "";
    var got = false;
    try {
        while (true) {
            var n = fs.readSync(0, buf, 0, 1, null);
            if (n === 0) return got ? line : null;
            var c = buf[0];
            if (c === 10) return line;
            if (c !== 13) line += String.fromCharCode(c);
            got = true;
        }
    } catch (e) {
        return got ? line : null;
    }
}

var stdinTty = !!(process.stdin && process.stdin.isTTY);
var rawActive = false;
var ttyFd = -1;
var ttyBuf = Buffer.alloc(64);
function cleanupTty() {
    if (rawActive) {
        rawActive = false;
        try { process.stdin.setRawMode(false); } catch (e) { }
    }
}
if (stdinTty) {
    try {
        process.stdin.setRawMode(true);
        rawActive = true;
        ttyFd = fs.openSync("/dev/tty", fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    } catch (eTty) {
        try {
            ttyFd = fs.openSync("/proc/self/fd/0", fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
        } catch (eTty2) {
            ttyFd = -1;
        }
    }
    process.on("exit", cleanupTty);
}

WL.io = {
    write: function (s) { process.stdout.write(String(s)); },
    writeChar: function (c) { process.stdout.write(String(c)); },
    writeLine: function (s) { process.stdout.write(String(s) + "\n"); },
    readLine: readLineSync,
    pollInputNonBlocking: (ttyFd >= 0),
    pollInput: function (machine) {
        var i, n, ch;
        if (ttyFd >= 0) {
            while (true) {
                try {
                    n = fs.readSync(ttyFd, ttyBuf, 0, ttyBuf.length, null);
                } catch (eRead) {
                    if (eRead && (eRead.code === "EAGAIN" || eRead.code === "EWOULDBLOCK")) break;
                    break;
                }
                if (!n) break;
                for (i = 0; i < n; i++) {
                    ch = ttyBuf[i];
                    if (ch === 0x1d) { /* Ctrl+] exits emulator */
                        cleanupTty();
                        process.exit(0);
                    }
                    machine.feedChar(ch, 0);
                }
            }
            return;
        }
        var line = readLineSync();
        if (line !== null) machine.feedString(String(line) + "\r", 0);
    },
    fileExists: function (p) { try { return fs.existsSync(p); } catch (e) { return false; } },
    readFileText: function (p) { return fs.readFileSync(p, "ascii"); },
    readFileBytes: function (p) { return Array.prototype.slice.call(fs.readFileSync(p)); },
    openDisk: function (p) {
        var fd = fs.openSync(p, "r+");
        var size = fs.fstatSync(fd).size;
        return {
            getSize: function () { return Math.floor(size / 512); },
            read: function (sec) {
                var buf = Buffer.alloc(512);
                var n;
                try { n = fs.readSync(fd, buf, 0, 512, sec * 512); } catch (e) { return null; }
                if (n < 512) return null;
                return buf;
            },
            write: function (sec, data) {
                var buf = Buffer.from(data);
                var n;
                try { n = fs.writeSync(fd, buf, 0, 512, sec * 512); } catch (e2) { return false; }
                return n === 512;
            }
        };
    }
};

var rc = WL.main(process.argv.slice(2));
process.exit(rc | 0);
