/**
 * FIND:hex-editor
 * INVARIANT: disk gets bytes; letter case is display-only.
 * INVARIANT: HEX and Latin1 use the same row and cell width so scroll stays 1:1.
 * COMPAT: Android WebView often lacks Uint8Array.fromHex — use the loop fallback.
 * PERF: encode HEX/Latin1 in slices — the host yields between chunks.
 */

const HEX_CHARS = /[^0-9a-fA-F]/g;

export const compactHexDigits = (raw: string): string => String(raw ?? "").replace(HEX_CHARS, "");

export const sanitizeHexDraft = (raw: string): string => String(raw ?? "").replace(/[^0-9a-fA-F\s]/g, "");

export const padOddNibble = (compact: string): string =>
    compact.length % 2 === 1 ? `${compact}0` : compact;

export const formatHexPairs = (compact: string): string => {
    const digits = compactHexDigits(compact).toUpperCase();
    const parts: string[] = [];
    for (let i = 0; i < digits.length; i += 2) {
        parts.push(digits.length === i + 1 ? digits[i] : digits.slice(i, i + 2));
    }
    return parts.join(" ");
};

/** WHY: one HEX row = one text row — same line count, same scroll. */
export const HEX_ROW_BYTES = 16;
export const HEX_COLUMN_OPTIONS = [8, 12, 16, 24, 28, 32] as const;
export type HexColumns = (typeof HEX_COLUMN_OPTIONS)[number];
export type HexTextEncoding = "auto" | "utf-8" | "latin1" | "windows-1251";
export const HEX_TEXT_ENCODINGS: ReadonlyArray<[HexTextEncoding, string]> = [
    ["auto", "Auto (UTF-8)"],
    ["utf-8", "UTF-8"],
    ["latin1", "Latin-1 / ASCII"],
    ["windows-1251", "Windows-1251"]
];
export const normalizeHexColumns = (raw: unknown, fallback: number = HEX_ROW_BYTES): number => {
    const n = Math.round(Number(raw));
    return (HEX_COLUMN_OPTIONS as readonly number[]).includes(n) ? n : fallback;
};
export const normalizeHexEncoding = (raw: unknown): HexTextEncoding => {
    const v = String(raw ?? "").trim().toLowerCase();
    if (v === "utf-8" || v === "utf8") return "utf-8";
    if (v === "latin1" || v === "latin-1" || v === "ascii") return "latin1";
    if (v === "windows-1251" || v === "cp1251" || v === "win1251") return "windows-1251";
    return "auto";
};
/** WHY: `AA ` and one Latin1 glyph + pad share 3ch so scrollLeft is a mirror. */
export const HEX_CELL_CHARS = 3;

const padHexPair = (pair: string): string => (pair.length >= HEX_CELL_CHARS ? pair : pair.padEnd(HEX_CELL_CHARS, " "));

export const formatHexRows = (compact: string, width = HEX_ROW_BYTES): string => {
    const pairs = formatHexPairs(compact);
    if (!pairs || width <= 0) return pairs;
    const parts = pairs.split(" ");
    const lines: string[] = [];
    for (let i = 0; i < parts.length; i += width) {
        lines.push(parts.slice(i, i + width).map(padHexPair).join(""));
    }
    return lines.join("\n");
};

/** Map a byte index onto the Latin1/HEX row string (cells + row newlines). */
export const byteToRowDisplayIndex = (byte: number, width: number = HEX_ROW_BYTES): number => {
    const n = Math.max(0, byte);
    const cols = Math.max(1, Math.floor(Number(width) || HEX_ROW_BYTES));
    return n * HEX_CELL_CHARS + Math.floor(n / cols);
};

export const hexColumnHeader = (width: number = HEX_ROW_BYTES): string => {
    const cols = Math.max(1, Math.floor(Number(width) || HEX_ROW_BYTES));
    const digits = Math.max(2, (cols - 1).toString(16).length);
    const parts: string[] = [];
    for (let i = 0; i < cols; i++) {
        parts.push(i.toString(16).toUpperCase().padStart(digits, "0") + " ");
    }
    return parts.join("");
};

export const addressDigitsForLength = (length: number): number => {
    const max = Math.max(0, (Number(length) || 0) - 1);
    return Math.max(4, max.toString(16).length);
};

export const hexAddressRows = (
    startByte: number,
    byteCount: number,
    width: number,
    digits = 6
): string => {
    const cols = Math.max(1, Math.floor(Number(width) || HEX_ROW_BYTES));
    const rows = Math.ceil(Math.max(0, byteCount) / cols);
    if (rows <= 0) return "";
    const lines: string[] = [];
    for (let r = 0; r < rows; r++) {
        lines.push((startByte + r * cols).toString(16).toUpperCase().padStart(digits, "0"));
    }
    return lines.join("\n");
};

const isAsciiOnly = (bytes: Uint8Array, start: number, end: number): boolean => {
    for (let i = start; i < end; i++) if (bytes[i] >= 0x80) return false;
    return true;
};

const cleanDisplayChar = (ch: string): string => {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || code < 32 || code === 127) return "·";
    return ch;
};

const encodedByteLength = (ch: string, encoding: HexTextEncoding): number => {
    if (encoding !== "utf-8") return 1;
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f) return 1;
    if (code <= 0x7ff) return 2;
    if (code <= 0xffff) return 3;
    return 4;
};

export const bytesToTextRowsSlice = (
    bytes: Uint8Array,
    start: number,
    end: number,
    width: number,
    encoding: HexTextEncoding = "auto"
): { text: string; aligned: boolean } => {
    const lo = Math.max(0, start | 0);
    const hi = Math.min(bytes.length, end | 0);
    const cols = Math.max(1, Math.floor(Number(width) || HEX_ROW_BYTES));
    if (hi <= lo) return { text: "", aligned: true };
    const auto = encoding === "auto";
    const useLatin1 =
        encoding === "latin1" ||
        (auto && (isAsciiOnly(bytes, lo, hi) || !bytesAreUtf8Text(bytes.subarray(lo, hi))));
    if (useLatin1) {
        return { text: bytesToLatin1RowsSlice(bytes, lo, hi, cols), aligned: true };
    }
    const enc = encoding === "windows-1251" ? "windows-1251" : "utf-8";
    const rows = Math.ceil((hi - lo) / cols);
    const lines: string[] = new Array(rows).fill("");
    try {
        const text = new TextDecoder(enc, { fatal: false }).decode(bytes.subarray(lo, hi));
        let bytePos = lo;
        for (const rawChar of Array.from(text)) {
            const row = Math.min(rows - 1, Math.max(0, Math.floor((bytePos - lo) / cols)));
            lines[row] += cleanDisplayChar(rawChar);
            bytePos += encodedByteLength(rawChar, enc);
        }
    } catch {
        return { text: bytesToLatin1RowsSlice(bytes, lo, hi, cols), aligned: true };
    }
    return { text: lines.join("\n"), aligned: false };
};

export const countHexDigitsBefore = (text: string, index: number): number =>
    compactHexDigits(text.slice(0, Math.max(0, index))).length;

/** Map a hex-pairs caret/selection to Latin1 byte offsets (one char per byte). */
export const hexSelectionToByteRange = (
    formatted: string,
    start: number,
    end: number
): { from: number; to: number } => {
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    const a = countHexDigitsBefore(formatted, lo);
    const b = countHexDigitsBefore(formatted, hi);
    return { from: Math.floor(a / 2), to: Math.ceil(b / 2) };
};

export const caretFromDigitIndex = (formatted: string, digitIndex: number): number => {
    if (digitIndex <= 0) return 0;
    let seen = 0;
    for (let i = 0; i < formatted.length; i++) {
        if (/[0-9A-Fa-f]/.test(formatted[i])) {
            seen += 1;
            if (seen >= digitIndex) return i + 1;
        }
    }
    return formatted.length;
};

/** PERF: first screen paints this many bytes before yielding. */
export const HEX_PAINT_FIRST_BYTES = 4 * 1024;
/** PERF: later HEX/raw slices — keep under one frame on Capacitor. */
export const HEX_PAINT_CHUNK_BYTES = 16 * 1024;
/** PERF: at or below this, paint HEX/raw in one turn (no idle split). */
export const HEX_PAINT_SYNC_MAX_BYTES = 16 * 1024;

const HEX = "0123456789ABCDEF";

export const bytesToHexPairsSlice = (bytes: Uint8Array, start: number, end: number): string => {
    const lo = Math.max(0, start | 0);
    const hi = Math.min(bytes.length, end | 0);
    const n = hi - lo;
    if (n <= 0) return "";
    const parts = new Array<string>(n);
    for (let i = 0; i < n; i++) {
        const b = bytes[lo + i];
        parts[i] = HEX[(b >> 4) & 15] + HEX[b & 15];
    }
    return parts.join(" ");
};

export const bytesToHexPairs = (bytes: Uint8Array): string => bytesToHexPairsSlice(bytes, 0, bytes.length);

export const bytesToHexRowsSlice = (
    bytes: Uint8Array,
    start: number,
    end: number,
    width = HEX_ROW_BYTES
): string => {
    const lo = Math.max(0, start | 0);
    const hi = Math.min(bytes.length, end | 0);
    if (hi <= lo) return "";
    const lines: string[] = [];
    let parts: string[] = [];
    for (let i = lo; i < hi; i++) {
        const b = bytes[i];
        parts.push(HEX[(b >> 4) & 15] + HEX[b & 15] + " ");
        if (parts.length === width) {
            lines.push(parts.join(""));
            parts = [];
        }
    }
    if (parts.length) lines.push(parts.join(""));
    return lines.join("\n");
};

const HEX_BYTE_PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

export const bytesToCompactHex = (bytes: Uint8Array): string => {
    const n = bytes.length;
    const parts = new Array<string>(n);
    for (let i = 0; i < n; i++) parts[i] = HEX_BYTE_PAIRS[bytes[i]];
    return parts.join("");
};

const hexNibbleCode = (code: number): number => (code <= 57 ? code - 48 : (code | 32) - 87);

const bytesFromHexFallback = (compact: string): Uint8Array => {
    const hex = padOddNibble(compactHexDigits(compact));
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0, j = 0; i < out.length; i++, j += 2) {
        out[i] = (hexNibbleCode(hex.charCodeAt(j)) << 4) | hexNibbleCode(hex.charCodeAt(j + 1));
    }
    return out;
};

export const bytesToLatin1Slice = (bytes: Uint8Array, start: number, end: number): string => {
    const lo = Math.max(0, start | 0);
    const hi = Math.min(bytes.length, end | 0);
    if (hi <= lo) return "";
    const slice = lo === 0 && hi === bytes.length ? bytes : bytes.subarray(lo, hi);
    if (typeof TextDecoder !== "undefined") {
        try {
            return new TextDecoder("latin1").decode(slice);
        } catch {
            /* COMPAT: some WebViews reject latin1 — fall through */
        }
    }
    const parts: string[] = [];
    const step = 4096;
    for (let i = 0; i < slice.length; i += step) {
        const last = Math.min(i + step, slice.length);
        let chunk = "";
        for (let j = i; j < last; j++) chunk += String.fromCharCode(slice[j]);
        parts.push(chunk);
    }
    return parts.join("");
};

export const bytesToLatin1 = (bytes: Uint8Array): string => bytesToLatin1Slice(bytes, 0, bytes.length);

/** WHY: CR/LF/TAB in the file would insert extra Latin1 lines and desync HEX rows. */
const latin1Cell = (b: number): string =>
    b >= 0x09 && b <= 0x0d ? "·" : String.fromCharCode(b);

export const bytesToLatin1RowsSlice = (
    bytes: Uint8Array,
    start: number,
    end: number,
    width = HEX_ROW_BYTES
): string => {
    const lo = Math.max(0, start | 0);
    const hi = Math.min(bytes.length, end | 0);
    if (hi <= lo) return "";
    const lines: string[] = [];
    let row = "";
    let cells = 0;
    for (let i = lo; i < hi; i++) {
        row += `${latin1Cell(bytes[i])}  `;
        cells += 1;
        if (cells === width) {
            lines.push(row);
            row = "";
            cells = 0;
        }
    }
    if (row.length) lines.push(row);
    return lines.join("\n");
};

/** WHY: HEX of UTF-8 кириллица must return to raw as UTF-8, not Latin1 mojibake. */
export const bytesAreUtf8Text = (bytes: Uint8Array): boolean => {
    if (!bytes.length) return true;
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0) return false;
    }
    try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return true;
    } catch {
        return false;
    }
};

export const latin1ToBytes = (text: string): Uint8Array => {
    const raw = String(text ?? "");
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
    return out;
};

let cp1251EncodeMap: Map<string, number> | null = null;
const getCp1251EncodeMap = (): Map<string, number> => {
    if (cp1251EncodeMap) return cp1251EncodeMap;
    const map = new Map<string, number>();
    try {
        const dec = new TextDecoder("windows-1251", { fatal: false });
        for (let b = 0; b < 256; b++) {
            const ch = dec.decode(Uint8Array.of(b));
            if (ch && ch !== "\uFFFD" && !map.has(ch)) map.set(ch, b);
        }
    } catch {
        /* fallback below */
    }
    if (!map.size) {
        for (let b = 0x20; b < 0x7f; b++) map.set(String.fromCharCode(b), b);
        for (let i = 0; i < 64; i++) map.set(String.fromCharCode(0x0410 + i), 0xc0 + i);
    }
    cp1251EncodeMap = map;
    return map;
};

const looksLikeWindows1251 = (bytes: Uint8Array): boolean => {
    let high = 0;
    let cyr = 0;
    const n = Math.min(bytes.length, 8192);
    for (let i = 0; i < n; i++) {
        const b = bytes[i];
        if (b >= 0x80) high++;
        if (b >= 0xc0) cyr++;
    }
    return high > 0 && cyr / Math.max(1, high) >= 0.35;
};

/** Decode bytes for the text editor / hex text panel with Auto / UTF-8 / Latin-1 / Windows-1251. */
export const decodeBytesWithEncoding = (
    bytes: Uint8Array,
    encoding: HexTextEncoding = "auto"
): string => {
    if (!bytes.length) return "";
    const mode = normalizeHexEncoding(encoding);
    if (mode === "latin1") {
        try {
            return new TextDecoder("latin1").decode(bytes);
        } catch {
            return bytesToLatin1Slice(bytes, 0, bytes.length);
        }
    }
    if (mode === "windows-1251") {
        try {
            return new TextDecoder("windows-1251").decode(bytes);
        } catch {
            return bytesToLatin1Slice(bytes, 0, bytes.length);
        }
    }
    if (mode === "utf-8") {
        try {
            return new TextDecoder("utf-8").decode(bytes);
        } catch {
            return bytesToLatin1Slice(bytes, 0, bytes.length);
        }
    }
    if (bytesAreUtf8Text(bytes)) {
        return new TextDecoder("utf-8").decode(bytes);
    }
    if (looksLikeWindows1251(bytes)) {
        try {
            return new TextDecoder("windows-1251").decode(bytes);
        } catch {
            /* fallback latin1 */
        }
    }
    try {
        return new TextDecoder("latin1").decode(bytes);
    } catch {
        return bytesToLatin1Slice(bytes, 0, bytes.length);
    }
};

/** Encode text for save/hex from the text editor. Auto = UTF-8. */
export const encodeTextWithEncoding = (
    text: string,
    encoding: HexTextEncoding = "auto"
): Uint8Array => {
    const raw = String(text ?? "");
    const mode = normalizeHexEncoding(encoding);
    if (mode === "latin1") return latin1ToBytes(raw);
    if (mode === "windows-1251") {
        const map = getCp1251EncodeMap();
        const out = new Uint8Array(raw.length);
        let n = 0;
        for (const ch of raw) {
            const code = map.get(ch);
            out[n++] = typeof code === "number" ? code : 0x3f;
        }
        return out.slice(0, n);
    }
    return new TextEncoder().encode(raw);
};

export const bytesFromHex = (raw: string): Uint8Array => {
    const hex = padOddNibble(compactHexDigits(raw));
    const fromHex = (Uint8Array as unknown as { fromHex?: (s: string) => Uint8Array }).fromHex;
    if (typeof fromHex === "function") {
        try {
            return fromHex.call(Uint8Array, hex);
        } catch {
            /* COMPAT: fromHex rejects some engines' empty/odd input */
        }
    }
    return bytesFromHexFallback(hex);
};
