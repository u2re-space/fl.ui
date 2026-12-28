/**
 * FIND:hex-editor
 * WHY: Pure byte/digit editing model — no DOM, no IME, no formatting concerns.
 * INVARIANT: digits are uppercase [0-9A-F] with EVEN length (whole bytes only).
 * INVARIANT: caretDigit is a nibble index 0..digits.length (2 * byteCount).
 * INVARIANT: typing overwrites nibbles in place and only appends bytes past EOF;
 *            bytes are never shifted by 4 bits. Space is the explicit byte inserter.
 */
import { compactHexDigits } from "./hex";

export type HexEditResult = { digits: string; caretDigit: number };

const normalizeDigits = (raw: string): string => {
    const digits = compactHexDigits(raw).toUpperCase();
    return digits.length % 2 === 1 ? `${digits}0` : digits;
};

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/**
 * Type/paste hex digits at a digit selection.
 * Replaces nibbles in place; selection remainder is zeroed; past EOF extends whole bytes.
 */
export const overwriteHexDigits = (
    baseRaw: string,
    startDigit: number,
    endDigit: number,
    inputRaw: string
): HexEditResult => {
    const base = normalizeDigits(baseRaw);
    const input = compactHexDigits(inputRaw).toUpperCase();
    const total = base.length;
    const a = clamp(Math.min(startDigit, endDigit), 0, total);
    const b = clamp(Math.max(startDigit, endDigit), a, total);
    if (!input) return { digits: base, caretDigit: a };
    let len = Math.max(total, a + input.length);
    if (len % 2 === 1) len += 1;
    const out = new Array<string>(len).fill("0");
    for (let i = 0; i < total; i++) out[i] = base[i];
    for (let d = a + input.length; d < Math.min(b, len); d++) out[d] = "0";
    for (let i = 0; i < input.length; i++) out[a + i] = input[i];
    /* Cursor stays on the edited nibble — it only moves on arrow navigation / tap. */
    return { digits: out.join(""), caretDigit: a };
};

/**
 * Backspace/Delete without selection zeroes one nibble (no shift, no merge).
 * With a selection: whole selected bytes are removed, partially selected nibbles are zeroed.
 */
export const deleteHexDigits = (
    baseRaw: string,
    startDigit: number,
    endDigit: number,
    backward: boolean
): HexEditResult | null => {
    const base = normalizeDigits(baseRaw);
    const total = base.length;
    const a = clamp(Math.min(startDigit, endDigit), 0, total);
    const b = clamp(Math.max(startDigit, endDigit), a, total);
    if (a !== b) {
        let out = "";
        let changed = false;
        for (let i = 0; i < total; i += 2) {
            const hiSel = i >= a && i < b;
            const loSel = i + 1 >= a && i + 1 < b;
            if (hiSel && loSel) {
                changed = true;
                continue;
            }
            let hi = base[i];
            let lo = base[i + 1];
            if (hiSel) {
                hi = "0";
                changed = true;
            }
            if (loSel) {
                lo = "0";
                changed = true;
            }
            out += hi + lo;
        }
        if (!changed) return null;
        return { digits: out, caretDigit: Math.min(a, out.length) };
    }
    /* Cursor highlights a nibble; Backspace/Delete zero that highlighted nibble.
       At the empty cell past EOF, Backspace zeroes the last real nibble; Delete does nothing. */
    if (a < total) {
        return {
            digits: `${base.slice(0, a)}0${base.slice(a + 1)}`,
            caretDigit: a
        };
    }
    if (!backward || total === 0) return null;
    const last = total - 1;
    return {
        digits: `${base.slice(0, last)}0`,
        caretDigit: total
    };
};

/**
 * Space: insert one zero byte at the current byte boundary.
 * If there is a selection, remove it first; caret lands on the new byte's high nibble.
 */
export const insertZeroByteHex = (baseRaw: string, startDigit: number, endDigit: number): HexEditResult => {
    const base = normalizeDigits(baseRaw);
    const total = base.length;
    const a = clamp(Math.min(startDigit, endDigit), 0, total);
    const b = clamp(Math.max(startDigit, endDigit), a, total);
    let work = base;
    let pos = a;
    if (a !== b) {
        const removed = deleteHexDigits(base, a, b, true);
        if (removed) {
            work = removed.digits;
            pos = Math.min(removed.caretDigit, work.length);
        }
    }
    const byteIndex = pos & 1 ? (pos >> 1) + 1 : pos >> 1;
    const at = byteIndex * 2;
    const digits = `${work.slice(0, at)}00${work.slice(at)}`;
    return {
        digits,
        caretDigit: Math.min(a, digits.length)
    };
};
