/**
 * FIND:raw-editor
 * Line-ending helpers shared by raw editor + viewer (PWA + Capacitor).
 * INVARIANT: editor model uses LF internally; file EOL is applied only on save/encode.
 */
export type LineEnding = "lf" | "cr" | "crlf";

export const LINE_ENDINGS: ReadonlyArray<[LineEnding, string]> = [
    ["lf", "LF"],
    ["cr", "CR"],
    ["crlf", "CRLF"]
];

export const normalizeLineEnding = (raw: unknown, fallback: LineEnding = "lf"): LineEnding => {
    const v = String(raw ?? "").trim().toLowerCase();
    if (v === "lf" || v === "\n") return "lf";
    if (v === "cr" || v === "\r") return "cr";
    if (v === "crlf" || v === "\r\n") return "crlf";
    return fallback;
};

export const detectLineEnding = (text: string, fallback: LineEnding = "lf"): LineEnding => {
    const s = String(text ?? "");
    let crlf = 0;
    let cr = 0;
    let lf = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c === 13) {
            if (i + 1 < s.length && s.charCodeAt(i + 1) === 10) {
                crlf++;
                i++;
            } else {
                cr++;
            }
        } else if (c === 10) {
            lf++;
        }
    }
    if (!crlf && !cr && !lf) return fallback;
    if (crlf >= cr && crlf >= lf) return "crlf";
    if (cr > lf) return "cr";
    return "lf";
};

export const detectLineEndingFromBytes = (bytes: Uint8Array, fallback: LineEnding = "lf"): LineEnding => {
    let crlf = 0;
    let cr = 0;
    let lf = 0;
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 13) {
            if (i + 1 < bytes.length && bytes[i + 1] === 10) {
                crlf++;
                i++;
            } else {
                cr++;
            }
        } else if (b === 10) {
            lf++;
        }
    }
    if (!crlf && !cr && !lf) return fallback;
    if (crlf >= cr && crlf >= lf) return "crlf";
    if (cr > lf) return "cr";
    return "lf";
};

export const normalizeToLf = (text: string): string => String(text ?? "").replace(/\r\n?/g, "\n");

export const applyLineEnding = (text: string, eol: LineEnding): string => {
    const lf = normalizeToLf(text);
    if (eol === "crlf") return lf.replace(/\n/g, "\r\n");
    if (eol === "cr") return lf.replace(/\n/g, "\r");
    return lf;
};
