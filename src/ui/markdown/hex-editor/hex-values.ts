/**
 * FIND:hex-editor
 * Copy/paste format conversion for selected hex bytes.
 * INVARIANT: numeric reads/writes use explicit endianness; Float16 is IEEE-754 binary16.
 */
export type HexValueFormat =
    | "be-u64"
    | "be-u32"
    | "be-u16"
    | "be-f64"
    | "be-f32"
    | "be-f16"
    | "le-u64"
    | "le-u32"
    | "le-u16"
    | "le-f64"
    | "le-f32"
    | "le-f16"
    | "u8"
    | "u8-array"
    | "base64"
    | "hex"
    | "latin1"
    | "utf8"
    | "utf16le"
    | "utf16be"
    | "utf32le"
    | "utf32be";

export type HexValueFormatSpec = {
    id: HexValueFormat;
    label: string;
    bytes: number | null;
};

export type HexValueFormatGroup = {
    id: string;
    label: string;
    items: HexValueFormatSpec[];
};

export const HEX_VALUE_FORMAT_GROUPS: HexValueFormatGroup[] = [
    {
        id: "be",
        label: "Big-endian (BE)",
        items: [
            { id: "be-u64", label: "Uint64 (BigInt)", bytes: 8 },
            { id: "be-u32", label: "Uint32", bytes: 4 },
            { id: "be-u16", label: "Uint16", bytes: 2 },
            { id: "be-f64", label: "Float64", bytes: 8 },
            { id: "be-f32", label: "Float32", bytes: 4 },
            { id: "be-f16", label: "Float16", bytes: 2 }
        ]
    },
    {
        id: "le",
        label: "Little-endian (LE)",
        items: [
            { id: "le-u64", label: "Uint64 (BigInt)", bytes: 8 },
            { id: "le-u32", label: "Uint32", bytes: 4 },
            { id: "le-u16", label: "Uint16", bytes: 2 },
            { id: "le-f64", label: "Float64", bytes: 8 },
            { id: "le-f32", label: "Float32", bytes: 4 },
            { id: "le-f16", label: "Float16", bytes: 2 }
        ]
    },
    {
        id: "raw",
        label: "Bytes / encoded",
        items: [
            { id: "u8", label: "Uint8 (number)", bytes: 1 },
            { id: "u8-array", label: "Uint8 array", bytes: null },
            { id: "base64", label: "Base64", bytes: null },
            { id: "hex", label: "Hex", bytes: null }
        ]
    },
    {
        id: "text",
        label: "Text encoding",
        items: [
            { id: "latin1", label: "Latin1", bytes: null },
            { id: "utf8", label: "UTF-8", bytes: null },
            { id: "utf16le", label: "UTF-16 LE", bytes: null },
            { id: "utf16be", label: "UTF-16 BE", bytes: null },
            { id: "utf32le", label: "UTF-32 LE", bytes: null },
            { id: "utf32be", label: "UTF-32 BE", bytes: null }
        ]
    }
];

export const HEX_VALUE_FORMAT_LABELS: Record<HexValueFormat, string> = Object.fromEntries(
    HEX_VALUE_FORMAT_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item.label]))
) as Record<HexValueFormat, string>;

export type HexValueResult = { ok: true; value: string } | { ok: false; error: string };
export type HexByteResult = { ok: true; bytes: Uint8Array } | { ok: false; error: string };

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const encodeBytesBase64 = (bytes: Uint8Array): string => {
    const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
    if (typeof native === "function") {
        try {
            return native.call(bytes);
        } catch {
            /* fallback below */
        }
    }
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i];
        const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
        const n = (b0 << 16) | (b1 << 8) | b2;
        out += B64_CHARS[(n >>> 18) & 63] + B64_CHARS[(n >>> 12) & 63];
        out += i + 1 < bytes.length ? B64_CHARS[(n >>> 6) & 63] : "=";
        out += i + 2 < bytes.length ? B64_CHARS[n & 63] : "=";
    }
    return out;
};

const decodeBase64 = (text: string): Uint8Array | null => {
    let clean = String(text ?? "").trim();
    const dataUrl = clean.match(/^data:[^,]*;base64,([\s\S]*)$/i);
    if (dataUrl) clean = dataUrl[1];
    clean = clean.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
    const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
    if (typeof native === "function") {
        try {
            return native.call(Uint8Array, clean);
        } catch {
            /* fallback below */
        }
    }
    try {
        const bin = atob(clean);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
};

const float16ToNumber = (bits: number): number => {
    const sign = bits & 0x8000 ? -1 : 1;
    const exp = (bits >>> 10) & 0x1f;
    const frac = bits & 0x3ff;
    if (exp === 0) {
        if (frac === 0) return sign < 0 ? -0 : 0;
        return sign * Math.pow(2, -14) * (frac / 1024);
    }
    if (exp === 0x1f) return frac ? NaN : sign * Infinity;
    return sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
};

const numberToFloat16 = (value: number): number => {
    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    f32[0] = value;
    const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    const exp = (x >>> 23) & 0xff;
    let mant = x & 0x7fffff;
    if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x0200 : 0);
    const halfExp = exp - 127 + 15;
    if (halfExp >= 0x1f) return sign | 0x7c00;
    if (halfExp <= 0) {
        if (halfExp < -10) return sign;
        mant = (mant | 0x800000) >> (1 - halfExp);
        return sign | ((mant + 0x1000) >> 13);
    }
    const half = sign | (halfExp << 10) | (mant >>> 13);
    const rem = mant & 0x1fff;
    return rem > 0x1000 || (rem === 0x1000 && (half & 1)) ? half + 1 : half;
};

const decodeLatin1 = (bytes: Uint8Array): string => {
    const parts: string[] = [];
    const step = 8192;
    for (let i = 0; i < bytes.length; i += step) {
        const chunk = bytes.subarray(i, Math.min(bytes.length, i + step));
        let s = "";
        for (let j = 0; j < chunk.length; j++) s += String.fromCharCode(chunk[j]);
        parts.push(s);
    }
    return parts.join("");
};

const encodeLatin1 = (text: string): Uint8Array => {
    if ([...text].some((ch) => (ch.codePointAt(0) ?? 0) > 0xff)) {
        throw new Error("Text contains characters outside Latin1");
    }
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
    return out;
};

const decodeUtf8 = (bytes: Uint8Array): string => {
    try {
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
        let out = "";
        for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
        return out;
    }
};

const encodeUtf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const decodeUtf16 = (bytes: Uint8Array, little: boolean): string => {
    const units: number[] = [];
    const end = bytes.length - (bytes.length % 2);
    for (let i = 0; i < end; i += 2) {
        units.push(little ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]);
    }
    let out = "";
    const step = 4096;
    for (let i = 0; i < units.length; i += step) {
        out += String.fromCharCode(...units.slice(i, i + step));
    }
    return out;
};

const encodeUtf16 = (text: string, little: boolean): Uint8Array => {
    const out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (little) {
            out[i * 2] = code & 0xff;
            out[i * 2 + 1] = code >>> 8;
        } else {
            out[i * 2] = code >>> 8;
            out[i * 2 + 1] = code & 0xff;
        }
    }
    return out;
};

const decodeUtf32 = (bytes: Uint8Array, little: boolean): string => {
    let out = "";
    const end = bytes.length - (bytes.length % 4);
    for (let i = 0; i < end; i += 4) {
        const cp = little
            ? (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0
            : ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
        out += cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\uFFFD";
    }
    return out;
};

const encodeUtf32 = (text: string, little: boolean): Uint8Array => {
    const cps: number[] = [];
    for (const ch of text) cps.push(ch.codePointAt(0) ?? 0);
    const out = new Uint8Array(cps.length * 4);
    for (let i = 0; i < cps.length; i++) {
        const cp = cps[i];
        if (little) {
            out[i * 4] = cp & 0xff;
            out[i * 4 + 1] = (cp >>> 8) & 0xff;
            out[i * 4 + 2] = (cp >>> 16) & 0xff;
            out[i * 4 + 3] = (cp >>> 24) & 0xff;
        } else {
            out[i * 4] = (cp >>> 24) & 0xff;
            out[i * 4 + 1] = (cp >>> 16) & 0xff;
            out[i * 4 + 2] = (cp >>> 8) & 0xff;
            out[i * 4 + 3] = cp & 0xff;
        }
    }
    return out;
};

const formatSpecById = (() => {
    const map = new Map<HexValueFormat, HexValueFormatSpec>();
    for (const group of HEX_VALUE_FORMAT_GROUPS) {
        for (const item of group.items) map.set(item.id, item);
    }
    return map;
})();

const widthFor = (format: HexValueFormat): number | null => formatSpecById.get(format)?.bytes ?? null;

const valueBuffer = (bytes: Uint8Array, width: number): Uint8Array => {
    const out = new Uint8Array(width);
    out.set(bytes.subarray(0, Math.min(width, bytes.length)));
    return out;
};

export const copyBytesAsHexValue = (bytes: Uint8Array, format: HexValueFormat): HexValueResult => {
    if (!bytes.length) return { ok: false, error: "Select bytes first" };
    const width = widthFor(format);
    if (width != null && bytes.length < width) {
        return { ok: false, error: `Select at least ${width} byte${width === 1 ? "" : "s"} for ${HEX_VALUE_FORMAT_LABELS[format]}` };
    }
    if (format === "u8") return { ok: true, value: String(bytes[0]) };
    if (format === "u8-array") return { ok: true, value: `[${Array.from(bytes).join(", ")}]` };
    if (format === "base64") return { ok: true, value: encodeBytesBase64(bytes) };
    if (format === "latin1") return { ok: true, value: decodeLatin1(bytes) };
    if (format === "utf8") return { ok: true, value: decodeUtf8(bytes) };
    if (format === "utf16le") return { ok: true, value: decodeUtf16(bytes, true) };
    if (format === "utf16be") return { ok: true, value: decodeUtf16(bytes, false) };
    if (format === "utf32le") return { ok: true, value: decodeUtf32(bytes, true) };
    if (format === "utf32be") return { ok: true, value: decodeUtf32(bytes, false) };
    if (format === "hex") {
        let out = "";
        for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0").toUpperCase();
        return { ok: true, value: out };
    }
    const little = format.startsWith("le-");
    const kind = format.slice(3);
    const view = new DataView(valueBuffer(bytes, width ?? 0).buffer);
    if (kind === "u64") return { ok: true, value: view.getBigUint64(0, little).toString() };
    if (kind === "u32") return { ok: true, value: view.getUint32(0, little).toString() };
    if (kind === "u16") return { ok: true, value: view.getUint16(0, little).toString() };
    if (kind === "f64") return { ok: true, value: String(view.getFloat64(0, little)) };
    if (kind === "f32") return { ok: true, value: String(view.getFloat32(0, little)) };
    if (kind === "f16") return { ok: true, value: String(float16ToNumber(view.getUint16(0, little))) };
    return { ok: false, error: "Unsupported format" };
};

const parseBigUint = (raw: string, max: bigint): bigint => {
    const clean = raw.trim().replace(/_/g, "");
    if (!clean) throw new Error("Clipboard is empty");
    let value: bigint;
    try {
        value = BigInt(clean);
    } catch {
        const num = Number(clean);
        if (!Number.isFinite(num) || !Number.isInteger(num)) throw new Error("Not an integer");
        value = BigInt(num);
    }
    if (value < 0n || value > max) throw new Error(`Out of range (0…${max.toString()})`);
    return value;
};

const parseFloatValue = (raw: string): number => {
    const clean = raw.trim();
    if (!clean) throw new Error("Clipboard is empty");
    const value = Number(clean);
    if (Number.isNaN(value) && !/^[+-]?nan$/i.test(clean)) throw new Error("Not a number");
    return value;
};

const parseUint8Array = (raw: string): Uint8Array => {
    let body = raw.trim();
    body = body
        .replace(/^new\s+u?int8array\s*\(/i, "")
        .replace(/^u?int8array\s*\(/i, "")
        .replace(/\)\s*$/i, "");
    if (body.startsWith("[") && body.endsWith("]")) body = body.slice(1, -1);
    const tokens = body.replace(/[\[\]()]/g, " ").split(/[\s,;]+/).filter(Boolean);
    if (!tokens.length) throw new Error("Clipboard is empty");
    const out = new Uint8Array(tokens.length);
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(token)) throw new Error(`Invalid byte: ${token}`);
        const value = Number(token);
        if (!Number.isInteger(value) || value < 0 || value > 255) throw new Error(`Byte out of range: ${token}`);
        out[i] = value;
    }
    return out;
};

export const parseBytesAsHexValue = (text: string, format: HexValueFormat): HexByteResult => {
    try {
        if (format === "latin1" || format === "utf8" || format === "utf16le" || format === "utf16be" || format === "utf32le" || format === "utf32be") {
            const raw = String(text ?? "");
            if (!raw.length) return { ok: false, error: "Clipboard is empty" };
            if (format === "latin1") return { ok: true, bytes: encodeLatin1(raw) };
            if (format === "utf8") return { ok: true, bytes: encodeUtf8(raw) };
            if (format === "utf16le") return { ok: true, bytes: encodeUtf16(raw, true) };
            if (format === "utf16be") return { ok: true, bytes: encodeUtf16(raw, false) };
            if (format === "utf32le") return { ok: true, bytes: encodeUtf32(raw, true) };
            return { ok: true, bytes: encodeUtf32(raw, false) };
        }
        if (format === "u8") {
            const value = parseBigUint(text, 255n);
            return { ok: true, bytes: Uint8Array.of(Number(value)) };
        }
        if (format === "u8-array") return { ok: true, bytes: parseUint8Array(text) };
        if (format === "base64") {
            const bytes = decodeBase64(text);
            if (!bytes || !bytes.length) return { ok: false, error: "Invalid Base64" };
            return { ok: true, bytes };
        }
        if (format === "hex") {
            const clean = String(text ?? "")
                .trim()
                .replace(/^0x/i, "")
                .replace(/\\x/gi, "")
                .replace(/0x/gi, "")
                .replace(/[\s,;:_-]+/g, "");
            if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) return { ok: false, error: "Invalid hex" };
            if (clean.length % 2 !== 0) return { ok: false, error: "Hex needs an even number of digits" };
            const bytes = new Uint8Array(clean.length / 2);
            for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            return { ok: true, bytes };
        }
        const width = widthFor(format);
        if (width == null) return { ok: false, error: "Unsupported format" };
        const little = format.startsWith("le-");
        const kind = format.slice(3);
        const bytes = new Uint8Array(width);
        const view = new DataView(bytes.buffer);
        if (kind === "u64") view.setBigUint64(0, parseBigUint(text, 0xffffffffffffffffn), little);
        else if (kind === "u32") view.setUint32(0, Number(parseBigUint(text, 0xffffffffn)), little);
        else if (kind === "u16") view.setUint16(0, Number(parseBigUint(text, 0xffffn)), little);
        else if (kind === "f64") view.setFloat64(0, parseFloatValue(text), little);
        else if (kind === "f32") view.setFloat32(0, parseFloatValue(text), little);
        else if (kind === "f16") view.setUint16(0, numberToFloat16(parseFloatValue(text)), little);
        else return { ok: false, error: "Unsupported format" };
        return { ok: true, bytes };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Invalid value" };
    }
};
