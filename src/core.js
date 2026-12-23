/* WSHLinux core: namespace, ES3 helpers, base64.
 * Must stay compatible with JScript 5.x (Windows 98 .. Windows 11 WSH).
 */
var WL = {};
WL.VERSION = "0.1.0";
WL.io = null;

WL.util = {};

WL.util.hex32 = function (v) {
    var s = (v >>> 0).toString(16);
    while (s.length < 8) s = "0" + s;
    return "0x" + s;
};

/* Base64 lookup table (ES3, built once) */
WL.B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
WL.B64TBL = [];
var _b64i;
for (_b64i = 0; _b64i < 256; _b64i++) WL.B64TBL[_b64i] = -1;
for (_b64i = 0; _b64i < 64; _b64i++) WL.B64TBL[WL.B64CHARS.charCodeAt(_b64i)] = _b64i;

/* Decode base64 text to an array of bytes (0..255). Whitespace is ignored. */
WL.util.b64decode = function (s) {
    var out = [];
    var n = 0;
    var buf = 0, bits = 0, i, c, v;
    var len = s.length;
    var tbl = WL.B64TBL;
    for (i = 0; i < len; i++) {
        c = s.charCodeAt(i);
        if (c > 255) continue;
        if (c === 61) break; /* '=' */
        v = tbl[c];
        if (v < 0) continue;
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[n++] = (buf >>> bits) & 0xff;
            if (bits === 0) buf = 0;
            else buf = buf & ((1 << bits) - 1);
        }
    }
    return out;
};

/* Decode base64 text into a binary string (one char per byte, 0..255).
 * Used for large images on WSH/MicroXP where JS number arrays are too slow. */
WL.util.b64decodeToStr = function (s) {
    var buf = 0, bits = 0, i, c, v;
    var chunk = [];
    var parts = [];
    var len = s.length;
    var tbl = WL.B64TBL;
    var fromCharCode = String.fromCharCode;
    function flush() {
        if (chunk.length) {
            parts[parts.length] = fromCharCode.apply(null, chunk);
            chunk = [];
        }
    }
    for (i = 0; i < len; i++) {
        c = s.charCodeAt(i);
        if (c > 255) continue;
        if (c === 61) break;
        v = tbl[c];
        if (v < 0) continue;
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            chunk[chunk.length] = (buf >>> bits) & 0xff;
            if (chunk.length >= 1024) flush();
            if (bits === 0) buf = 0;
            else buf = buf & ((1 << bits) - 1);
        }
    }
    flush();
    return parts.join("");
};

/* Single-file bundle: base64 payload is appended after a marker inside a JS
 * block comment. Extract the base64 text (whitespace ignored by decoder). */
WL.PAYLOAD_BEGIN = "/*@@WSHLINUX_PAYLOAD_BEGIN@@";
WL.PAYLOAD_END = "@@WSHLINUX_PAYLOAD_END@@*/";

WL.util.extractPayloadB64 = function (text) {
    /* lastIndexOf: the marker strings also appear in this source file itself */
    var i = text.lastIndexOf(WL.PAYLOAD_BEGIN);
    if (i < 0) return null;
    i += WL.PAYLOAD_BEGIN.length;
    var j = text.indexOf(WL.PAYLOAD_END, i);
    if (j < 0) return null;
    var body = text.substring(i, j);
    if (body.length === 0) return null;
    return body;
};

/* Decode base64 text into a binary string (one char per byte, 0..255).
 * Used by the WSH disk fallback to avoid huge JS number arrays. */
WL.util.b64decodeToStr = function (s) {
    var tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var buf = 0, bits = 0, i, c, v;
    var chunk = [];
    var parts = [];
    function flush() {
        if (chunk.length) {
            parts[parts.length] = String.fromCharCode.apply(null, chunk);
            chunk = [];
        }
    }
    for (i = 0; i < s.length; i++) {
        c = s.charAt(i);
        if (c === "=") break;
        v = tbl.indexOf(c);
        if (v < 0) continue;
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            chunk[chunk.length] = (buf >>> bits) & 0xff;
            if (chunk.length >= 1024) flush();
            if (bits === 0) buf = 0;
            else buf = buf & ((1 << bits) - 1);
        }
    }
    flush();
    return parts.join("");
};
