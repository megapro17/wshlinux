/* Windows Script Host I/O adapter (Windows 98 .. Windows 11, Wine).
 * Included in the WSH bundle only; Node uses tools/run_node.js adapter.
 */
WL.createWshIo = function () {
    var fso = null;
    var stdout = null;
    var stdin = null;
    var canStdOut = false;
    var echoBuf = "";
    try { fso = new ActiveXObject("Scripting.FileSystemObject"); } catch (e) { fso = null; }
    try { stdout = WScript.StdOut; } catch (e2) { stdout = null; }
    try { stdin = WScript.StdIn; } catch (e3) { stdin = null; }
    /* Wine's jscript reports COM objects as typeof "unknown" and has no
     * working StdOut.Write; probe it explicitly instead of truthiness. */
    try {
        if (stdout) {
            stdout.Write("");
            canStdOut = true;
        }
    } catch (e4) { canStdOut = false; }

    var io = {};

    io.write = function (s) {
        s = String(s);
        if (canStdOut) {
            stdout.Write(s);
            return;
        }
        /* Line-buffered fallback for wscript / Wine: WScript.Echo adds newline. */
        echoBuf += s;
        var idx;
        var line;
        while ((idx = echoBuf.indexOf("\n")) >= 0) {
            line = echoBuf.substring(0, idx);
            if (line.length > 0 && line.charAt(line.length - 1) === "\r") {
                line = line.substring(0, line.length - 1);
            }
            echoBuf = echoBuf.substring(idx + 1);
            WScript.Echo(line);
        }
    };

    io.writeChar = function (c) {
        io.write(c);
    };

    io.writeLine = function (s) {
        if (canStdOut) {
            io.write(String(s) + "\r\n");
        } else {
            echoBuf += String(s);
            io.write("\n");
        }
    };

    io.readLine = function () {
        try {
            if (stdin && !stdin.AtEndOfStream) return stdin.ReadLine();
        } catch (e) { /* wscript host or EOF */ }
        return null;
    };

    /* Called by Machine.run only when the guest CPU is in the idle loop
     * (shell waits for input). Blocks on console line input (WSH is line-based). */
    io.pollInput = function (machine) {
        var line;
        if (machine._awaitingPrompt) return;
        try {
            if (!stdin) return;
            line = stdin.ReadLine();
        } catch (eIn) { return; }
        if (line !== null && line !== undefined) {
            machine._awaitingPrompt = true;
            machine.feedString(String(line) + "\r", 0);
        }
    };

    io.fileExists = function (p) {
        if (!fso) return false;
        try { return fso.FileExists(p); } catch (e) { return false; }
    };

    io.readFileText = function (p) {
        if (!fso) throw new Error("Scripting.FileSystemObject unavailable");
        var f = fso.OpenTextFile(p, 1, false);
        var s = f.ReadAll();
        f.Close();
        return s;
    };

    /* Raw binary read through ADODB.Stream when available; otherwise treat the
     * file as base64 text (portable path that works with FSO alone). */
    io.readFileBytes = function (p) {
        try {
            var st = new ActiveXObject("ADODB.Stream");
            st.Type = 1;
            st.Open();
            st.LoadFromFile(p);
            var data = st.Read();
            st.Close();
            return (new VBArray(data)).toArray();
        } catch (e) {
            return WL.util.b64decode(io.readFileText(p));
        }
    };

    io.readSelfText = function () {
        try { return io.readFileText(WScript.ScriptFullName); } catch (e) { return ""; }
    };

    io.readEmbeddedB64 = function () {
        return WL.util.extractPayloadB64(io.readSelfText());
    };

    /* Random-access disk for the PVD driver. Tries ADODB.Stream (real Windows)
     * and falls back to a base64 text image (<name>.b64) for systems without
     * working ADODB (e.g. Wine dev, Win98 without MDAC). */
    io.openDisk = function (p) {
        try {
            var st = new ActiveXObject("ADODB.Stream");
            st.Type = 1;
            st.Open();
            st.LoadFromFile(p);
            var stSize = st.Size;
            return {
                getSize: function () { return Math.floor(stSize / 512); },
                read: function (sec) {
                    try {
                        st.Position = sec * 512;
                        var d = st.Read(512);
                        if (!d) return null;
                        return (new VBArray(d)).toArray();
                    } catch (e) { return null; }
                },
                write: function (sec, data) {
                    try {
                        st.Position = sec * 512;
                        st.Write(data);
                        return true;
                    } catch (e2) { return false; }
                }
            };
        } catch (e3) { /* fallback below */ }
        var bp = /\.b64$/i.test(p) ? p : (p + ".b64");
        if (!io.fileExists(bp) && /\.img$/i.test(p)) bp = p.replace(/\.img$/i, ".b64");
        if (!io.fileExists(bp)) throw new Error("Cannot read disk " + p + " (and no " + bp + ")");
        var str = WL.util.b64decodeToStr(io.readFileText(bp));
        var sectors = [];
        var i;
        for (i = 0; i + 512 <= str.length; i += 512) sectors[sectors.length] = str.substring(i, i + 512);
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

    return io;
};

if (typeof WScript !== "undefined") {
    /* If the single-file .js was double-clicked, WSH runs it under wscript.exe
     * (GUI host, no console). Relaunch the same file under cscript.exe so the
     * user gets a real console with stdin/stdout. */
    var __host = "";
    try { __host = String(WScript.FullName).toLowerCase(); } catch (e0) { __host = ""; }
    if (__host.indexOf("wscript") >= 0 && __host.indexOf("cscript") < 0) {
        try {
            /* no //E:JScript: Wine's cscript rejects that switch, .js picks JScript anyway */
            var __cmd = 'cscript //nologo "' + WScript.ScriptFullName + '"';
            var __ai;
            for (__ai = 0; __ai < WScript.Arguments.length; __ai++) {
                __cmd += ' "' + String(WScript.Arguments(__ai)).replace(/"/g, '""') + '"';
            }
            var __rc = new ActiveXObject("WScript.Shell").Run(__cmd, 1, true);
            WScript.Quit(__rc);
        } catch (e1) { /* fall through to non-console host */ }
    }
    WL.io = WL.createWshIo();
}
