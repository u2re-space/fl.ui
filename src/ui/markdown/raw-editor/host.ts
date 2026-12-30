/**
 * FIND:raw-editor
 * TAG:raw-editor,raw-editor-layout
 * WHY: Raw scroll + source live in this shadow `<style>`. Capacitor paints that
 * tree; markdown-view adopted `@scope` does not reach a slotted light-DOM `<pre>`.
 * INVARIANT: Capacitor gets RAW_EDITOR_CAPACITOR_CSS — PWA sheet stays untouched.
 * PERF: large / Latin1 buffers paint in idle chunks; small drafts stay one text node.
 * INVARIANT: while painting and the user has not edited, `value` is the source buffer.
 */
import { ensureViewportTracking } from "@fest-lib/dom";
import {
    HEX_PAINT_CHUNK_BYTES,
    HEX_PAINT_FIRST_BYTES,
    HEX_PAINT_SYNC_MAX_BYTES,
    HEX_TEXT_ENCODINGS,
    bytesToLatin1,
    bytesToLatin1Slice,
    normalizeHexEncoding,
    type HexTextEncoding
} from "../hex-editor/hex";
import { attachCodeHighlight, languageFromFilename } from "../highlight";
import { createKeyboardScrollGuard, type KeyboardScrollGuard } from "../keyboard-scroll-guard";
import { yieldToMain } from "../yield-main";
import { rawEditorShadowCss } from "./styles";
import { clampZoom, createPinchZoom, readStoredZoom, storeZoom, type PinchZoomHandle } from "../pinch-zoom";
import {
    LINE_ENDINGS,
    detectLineEnding,
    normalizeLineEnding,
    normalizeToLf,
    type LineEnding
} from "../line-endings";

const RAW_HIGHLIGHT_MAX_CHARS = 48_000;
const RAW_ENCODING_LS_KEY = "cwsp:text-encoding";
const RAW_INPUT_MODE_LS_KEY = "cwsp:input-mode";
const RAW_ZOOM_LS_KEY = "cwsp:text-zoom";
const RAW_ZOOM_MIN = 0.55;
const RAW_ZOOM_MAX = 2.5;
const VALID_RAW_INPUT_MODES = new Set([
    "none",
    "text",
    "decimal",
    "numeric",
    "tel",
    "search",
    "email",
    "url"
]);
/** HTML inputmode choices for the raw editor keyboard (empty = device default). */
export const RAW_INPUT_MODES: Array<[string, string]> = [
    ["", "Auto"],
    ["none", "None"],
    ["text", "Text"],
    ["decimal", "Decimal"],
    ["numeric", "Numeric"],
    ["tel", "Tel"],
    ["search", "Search"],
    ["email", "Email"],
    ["url", "URL"]
];
export const normalizeRawInputMode = (raw: unknown): string => {
    const v = String(raw ?? "").trim().toLowerCase();
    return VALID_RAW_INPUT_MODES.has(v) ? v : "";
};
const defaultRawInputMode = (): string => {
    try {
        const raw = globalThis.localStorage?.getItem?.(RAW_INPUT_MODE_LS_KEY);
        if (raw != null) return normalizeRawInputMode(raw);
    } catch {
        /* private mode */
    }
    return "";
};

const defaultRawEncoding = (): HexTextEncoding => {
    try {
        const raw = globalThis.localStorage?.getItem?.(RAW_ENCODING_LS_KEY);
        if (raw) return normalizeHexEncoding(raw);
    } catch {
        /* private mode */
    }
    return "auto";
};

const isNativeCapacitorHost = (): boolean => {
    try {
        if (typeof document !== "undefined" && document.documentElement.dataset.cwspNativeShell === "capacitor") {
            return true;
        }
        const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
        return typeof cap?.isNativePlatform === "function" && Boolean(cap.isNativePlatform());
    } catch {
        return false;
    }
};

export const RAW_EDITOR_TAG = "cw-raw-editor";

type RawHistoryEntry = {
    start: number;
    removed: string;
    inserted: string;
    beforeSel: [number, number];
    afterSel: [number, number];
    time: number;
    kind: string;
};

const RAW_HISTORY_LIMIT = 200;
const RAW_HISTORY_COALESCE_MS = 600;

export class CwRawEditorElement extends (typeof HTMLElement != "undefined" ? HTMLElement : (Object as any)) {
    #pre: HTMLPreElement | null = null;
    #code: HTMLElement | null = null;
    #scroll: HTMLDivElement | null = null;
    #unsubScreen: (() => void) | null = null;
    #unsubEmpty: (() => void) | null = null;
    #unsubNewlines: (() => void) | null = null;
    #newlineArmed = false;
    #srcText: string | null = null;
    #srcBytes: Uint8Array | null = null;
    #srcTextCache: string | null = null;
    #dirty = false;
    #loading = false;
    #paintGen = 0;
    #scrollGuard: KeyboardScrollGuard | null = null;
    #encodingSelect: HTMLSelectElement | null = null;
    #eolSelect: HTMLSelectElement | null = null;
    #inputModeSelect: HTMLSelectElement | null = null;
    #encoding: HexTextEncoding = defaultRawEncoding();
    #eol: LineEnding = "lf";
    #inputMode: string = defaultRawInputMode();
    #zoom = readStoredZoom(RAW_ZOOM_LS_KEY, 1, RAW_ZOOM_MIN, RAW_ZOOM_MAX);
    #pinchZoom: PinchZoomHandle | null = null;
    #inlineBoundCode: HTMLElement | null = null;
    #unsubInline: (() => void) | null = null;
    #inlineTouch: { pointerId: number; startX: number; startY: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
    #suppressContextOnce = false;
    #pendingUrlRange: Range | null = null;
    #undoBtn: HTMLButtonElement | null = null;
    #redoBtn: HTMLButtonElement | null = null;
    #cutBtn: HTMLButtonElement | null = null;
    #copyBtn: HTMLButtonElement | null = null;
    #pasteBtn: HTMLButtonElement | null = null;
    #undoStack: RawHistoryEntry[] = [];
    #redoStack: RawHistoryEntry[] = [];
    #historyText: string | null = null;
    #historySel: [number, number] = [0, 0];
    #applyingHistory = false;
    #highlightLanguage = "markdown";
    #unsubHistoryKeys: (() => void) | null = null;
    #unsubSelectionSync: (() => void) | null = null;

    get encoding(): HexTextEncoding {
        return this.#encoding;
    }

    set encoding(raw: string) {
        this.setEncoding(raw, true);
    }

    setEncoding(raw: string, emit = false): void {
        const next = normalizeHexEncoding(raw);
        this.#encoding = next;
        this.setAttribute("data-encoding", next);
        if (this.#encodingSelect) this.#encodingSelect.value = next;
        try {
            globalThis.localStorage?.setItem?.(RAW_ENCODING_LS_KEY, next);
        } catch {
            /* private mode */
        }
        if (emit) {
            try {
                this.dispatchEvent(
                    new CustomEvent("cwsp-raw-encoding-change", {
                        detail: { encoding: next },
                        bubbles: true,
                        composed: true
                    })
                );
            } catch {
                /* ignore */
            }
        }
    }

    #onEncodingChange = (e: Event): void => {
        const target = e.currentTarget as HTMLSelectElement | null;
        if (!target) return;
        this.setEncoding(target.value, true);
    };

    get eol(): LineEnding {
        return this.#eol;
    }

    set eol(raw: LineEnding) {
        this.setLineEnding(raw, true);
    }

    setLineEnding(raw: string, emit = false): void {
        const next = normalizeLineEnding(raw, this.#eol);
        const changed = next !== this.#eol;
        this.#eol = next;
        this.setAttribute("data-eol", next);
        if (this.#eolSelect) this.#eolSelect.value = next;
        if (emit && changed) {
            try {
                this.dispatchEvent(
                    new CustomEvent("cwsp-raw-eol-change", {
                        detail: { eol: next },
                        bubbles: true,
                        composed: true
                    })
                );
            } catch {
                /* ignore */
            }
        }
    }

    #onEolChange = (e: Event): void => {
        const target = e.currentTarget as HTMLSelectElement | null;
        if (!target) return;
        this.setLineEnding(target.value, true);
    };

    get zoom(): number {
        return this.#zoom;
    }

    set zoom(raw: number) {
        this.#setZoom(raw, true);
    }

    #setZoom(raw: number, persist: boolean): void {
        const next = clampZoom(raw, this.#zoom, RAW_ZOOM_MIN, RAW_ZOOM_MAX);
        if (next === this.#zoom && !persist) return;
        this.#zoom = next;
        this.style.setProperty("--raw-zoom", String(next));
        if (persist) storeZoom(RAW_ZOOM_LS_KEY, next);
    }

    get rawInputMode(): string {
        return this.#inputMode;
    }

    set rawInputMode(raw: string) {
        this.setInputMode(raw, true);
    }

    #applyInputMode(): void {
        const code = this.#code;
        /* WHY: inputmode is a global attribute; contenteditable needs it on the editable code node. */
        if (this.#inputMode) {
            this.setAttribute("inputmode", this.#inputMode);
            code?.setAttribute("inputmode", this.#inputMode);
        } else {
            this.removeAttribute("inputmode");
            code?.removeAttribute("inputmode");
        }
        this.setAttribute("data-input-mode", this.#inputMode || "auto");
    }

    setInputMode(raw: string, emit = false): void {
        const next = normalizeRawInputMode(raw);
        this.#inputMode = next;
        if (this.#inputModeSelect) this.#inputModeSelect.value = next;
        this.#applyInputMode();
        try {
            globalThis.localStorage?.setItem?.(RAW_INPUT_MODE_LS_KEY, next);
        } catch {
            /* private mode */
        }
        if (emit) {
            try {
                this.dispatchEvent(
                    new CustomEvent("cwsp-raw-input-mode-change", {
                        detail: { inputMode: next },
                        bubbles: true,
                        composed: true
                    })
                );
            } catch {
                /* ignore */
            }
        }
    }

    #onInputModeChange = (e: Event): void => {
        const target = e.currentTarget as HTMLSelectElement | null;
        if (!target) return;
        this.setInputMode(target.value, true);
    };

    get value(): string {
        if (!this.#dirty) {
            if (this.#srcText != null) return this.#srcText;
            if (this.#srcBytes) {
                this.#srcTextCache ??= bytesToLatin1(this.#srcBytes);
                return this.#srcTextCache;
            }
        }
        const t = this.#code?.textContent ?? "";
        /* WHY: do not #ensureTree here — flush would mint an empty code node. */
        /* WHY: one trailing LF is the HTML swallow pad, not a user blank line. */
        const raw = t.endsWith("\n") ? t.slice(0, -1) : t;
        return raw.includes("\r") ? normalizeToLf(raw) : raw;
    }

    set value(next: string) {
        const raw = String(next ?? "");
        if (raw.includes("\r")) this.setLineEnding(detectLineEnding(raw, this.#eol), false);
        this.#srcText = normalizeToLf(raw);
        this.#srcBytes = null;
        this.#srcTextCache = null;
        this.#dirty = false;
        this.#undoStack = [];
        this.#redoStack = [];
        this.#historyText = null;
        this.#syncBarButtons();
        void this.#paintText(this.#srcText);
    }

    /** PERF: Latin1 of lastGoodBytes — do not join a 2MB string on the viewer first. */
    setLatin1Bytes(bytes: Uint8Array): void {
        this.#srcBytes = bytes;
        this.#srcText = null;
        this.#srcTextCache = null;
        this.#dirty = false;
        this.#undoStack = [];
        this.#redoStack = [];
        this.#historyText = null;
        this.#syncBarButtons();
        void this.#paintLatin1(bytes);
    }

    /* WHY: empty contenteditable has no line box — Capacitor caret jumps off-canvas.
     * Keep one newline so "|" sits on a real row; scroll to origin. */
    clearDraft(): void {
        this.#paintGen += 1;
        this.#srcText = "";
        this.#srcBytes = null;
        this.#srcTextCache = null;
        this.#dirty = false;
        this.#loading = false;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        const code = this.#ensureTree();
        code.setAttribute("contenteditable", "plaintext-only");
        code.textContent = "\n";
        this.#resetHistoryState("");
        if (this.#scroll) {
            this.#scroll.scrollTop = 0;
            this.#scroll.scrollLeft = 0;
            this.#scrollGuard?.capture();
        }
        try {
            this.highlight("markdown");
        } catch {
            /* overlay optional */
        }
    }

    placeCaretAtStart(): void {
        this.#placeCaretAtStartOnce();
        if (isNativeCapacitorHost() && typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => this.#placeCaretAtStartOnce());
        }
    }

    get sourceElement(): HTMLElement | null {
        this.#ensureTree();
        return this.#code;
    }

    hasFocus(): boolean {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (!active) return false;
        if (active === this) return true;
        return Boolean(this.shadowRoot?.contains(active));
    }

    highlight(language?: string): void {
        const code = this.#ensureTree();
        if (this.#loading) return;
        const n = this.#srcBytes?.length ?? this.#srcText?.length ?? (code.textContent?.length ?? 0);
        if (n > RAW_HIGHLIGHT_MAX_CHARS) return;
        const lang = language || languageFromFilename("") || "markdown";
        this.#highlightLanguage = lang;
        attachCodeHighlight(code, { language: lang, lineNumbers: false });
    }

    connectedCallback(): void {
        try {
            ensureViewportTracking();
        } catch {
            /* Viewport optional — must not block view mount. */
        }
        this.#ensureTree();
        this.#bindEmptyFocus();
        this.#bindNewlines();
        this.#bindHistoryKeys();
        this.#bindSelectionSync();
        this.#bindScrollGuard();
        this.#bindInlineBase64();
        if (isNativeCapacitorHost()) this.#bindKeyboardPad();
    }

    disconnectedCallback(): void {
        this.#paintGen += 1;
        this.#scrollGuard?.unbind();
        this.#unsubScreen?.();
        this.#unsubScreen = null;
        this.#unsubEmpty?.();
        this.#unsubEmpty = null;
        this.#unsubNewlines?.();
        this.#unsubNewlines = null;
        this.#unsubHistoryKeys?.();
        this.#unsubHistoryKeys = null;
        this.#unsubSelectionSync?.();
        this.#unsubSelectionSync = null;
        this.#unbindInlineBase64();
    }

    #unbindInlineBase64(): void {
        this.#unsubInline?.();
        this.#unsubInline = null;
        this.#inlineBoundCode = null;
        if (this.#inlineTouch?.timer) clearTimeout(this.#inlineTouch.timer);
        this.#inlineTouch = null;
        this.#suppressContextOnce = false;
    }

    #cancelInlineTouch(): void {
        const touch = this.#inlineTouch;
        if (touch?.timer) clearTimeout(touch.timer);
        this.#inlineTouch = null;
    }

    #emitNotice(message: string): void {
        try {
            this.dispatchEvent(
                new CustomEvent("cwsp-raw-notice", {
                    detail: { message },
                    bubbles: true,
                    composed: true
                })
            );
        } catch {
            /* notice optional */
        }
    }

    #selectedCodeRange(): Range | null {
        const code = this.#code;
        if (!code) return null;
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel || !sel.rangeCount) return null;
        const range = sel.getRangeAt(0);
        if (range.collapsed) return null;
        const common = range.commonAncestorContainer;
        if (common !== code && !code.contains(common)) return null;
        return range.cloneRange();
    }

    #offsetAtDomPoint(container: Node, offset: number): number {
        const code = this.#code;
        if (!code) return 0;
        if (container === code) {
            let total = 0;
            let index = 0;
            for (let child = code.firstChild; child; child = child.nextSibling, index++) {
                if (index >= offset) break;
                total += child.textContent?.length ?? 0;
            }
            return total;
        }
        const nodes = this.#textNodesInCode();
        let pos = 0;
        for (const node of nodes) {
            if (node === container) return pos + Math.max(0, Math.min(offset, node.data.length));
            pos += node.data.length;
        }
        try {
            const range = document.createRange();
            range.setStart(code, 0);
            range.setEnd(container, offset);
            return range.toString().length;
        } catch {
            return 0;
        }
    }

    #selectionOffsets(): [number, number] {
        const code = this.#code;
        if (!code) return [0, 0];
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel || !sel.rangeCount) return [0, 0];
        const range = sel.getRangeAt(0);
        const common = range.commonAncestorContainer;
        if (common !== code && !code.contains(common)) return [0, 0];
        const start = this.#offsetAtDomPoint(range.startContainer, range.startOffset);
        const end = this.#offsetAtDomPoint(range.endContainer, range.endOffset);
        return [Math.min(start, end), Math.max(start, end)];
    }

    #selectionText(): string {
        const [start, end] = this.#selectionOffsets();
        const value = this.value;
        const lo = Math.max(0, Math.min(start, value.length));
        const hi = Math.max(lo, Math.min(end, value.length));
        return hi > lo ? value.slice(lo, hi) : "";
    }

    #resetHistoryState(text?: string): void {
        this.#undoStack = [];
        this.#redoStack = [];
        this.#historyText = text ?? this.value;
        this.#historySel = [0, 0];
        this.#syncBarButtons();
    }

    #syncBarButtons(): void {
        if (this.#undoBtn) this.#undoBtn.disabled = this.#undoStack.length === 0;
        if (this.#redoBtn) this.#redoBtn.disabled = this.#redoStack.length === 0;
        if (this.#cutBtn || this.#copyBtn) {
            const hasSelection = Boolean(this.#selectionText());
            if (this.#cutBtn) this.#cutBtn.disabled = !hasSelection;
            if (this.#copyBtn) this.#copyBtn.disabled = !hasSelection;
        }
    }

    #recordHistory(inputType = ""): void {
        if (this.#loading || this.#applyingHistory) return;
        const afterText = this.value;
        const afterSel = this.#selectionOffsets();
        const beforeText = this.#historyText;
        if (beforeText == null) {
            this.#historyText = afterText;
            this.#historySel = afterSel;
            return;
        }
        if (afterText === beforeText) {
            this.#historySel = afterSel;
            return;
        }
        const beforeSel = this.#historySel;
        let p = 0;
        const max = Math.min(beforeText.length, afterText.length);
        while (p < max && beforeText.charCodeAt(p) === afterText.charCodeAt(p)) p++;
        let suffix = 0;
        const maxSuffix = Math.min(beforeText.length - p, afterText.length - p);
        while (
            suffix < maxSuffix &&
            beforeText.charCodeAt(beforeText.length - 1 - suffix) === afterText.charCodeAt(afterText.length - 1 - suffix)
        ) {
            suffix++;
        }
        const removed = beforeText.slice(p, beforeText.length - suffix);
        const inserted = afterText.slice(p, afterText.length - suffix);
        if (!removed && !inserted) {
            this.#historySel = afterSel;
            return;
        }
        const now = Date.now();
        const kind = inputType || "";
        const last = this.#undoStack[this.#undoStack.length - 1];
        let merged = false;
        if (last && now - last.time < RAW_HISTORY_COALESCE_MS && last.kind === kind) {
            if (!last.removed && !removed && last.start + last.inserted.length === p) {
                last.inserted += inserted;
                last.afterSel = afterSel;
                last.time = now;
                merged = true;
            } else if (!last.inserted && !inserted) {
                if (p + removed.length === last.start) {
                    last.start = p;
                    last.removed = removed + last.removed;
                    last.afterSel = afterSel;
                    last.time = now;
                    merged = true;
                } else if (p === last.start) {
                    last.removed += removed;
                    last.afterSel = afterSel;
                    last.time = now;
                    merged = true;
                }
            }
        }
        if (!merged) {
            this.#undoStack.push({
                start: p,
                removed,
                inserted,
                beforeSel,
                afterSel,
                time: now,
                kind
            });
            if (this.#undoStack.length > RAW_HISTORY_LIMIT) this.#undoStack.shift();
        }
        this.#redoStack = [];
        this.#historyText = afterText;
        this.#historySel = afterSel;
        this.#syncBarButtons();
    }

    get canUndo(): boolean {
        return this.#undoStack.length > 0;
    }

    get canRedo(): boolean {
        return this.#redoStack.length > 0;
    }

    undo(): boolean {
        return this.#applyHistory(true);
    }

    redo(): boolean {
        return this.#applyHistory(false);
    }

    #restoreSelection(sel: [number, number], textLength: number): void {
        const code = this.#ensureTree();
        const a = Math.max(0, Math.min(sel[0], textLength));
        const b = Math.max(a, Math.min(sel[1], textLength));
        const range = this.#rangeForOffsets(a, b);
        try {
            code.focus({ preventScroll: true });
        } catch {
            /* focus optional */
        }
        if (!range) return;
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const current = root?.getSelection?.() ?? document.getSelection();
        if (!current) return;
        current.removeAllRanges();
        current.addRange(range);
    }

    #applyHistory(undo: boolean): boolean {
        const source = undo ? this.#undoStack : this.#redoStack;
        const entry = source.pop();
        if (!entry) return false;
        const current = this.value;
        const start = entry.start;
        let next: string;
        let sel: [number, number];
        if (undo) {
            if (current.slice(start, start + entry.inserted.length) !== entry.inserted) {
                this.#resetHistoryState();
                return false;
            }
            next = current.slice(0, start) + entry.removed + current.slice(start + entry.inserted.length);
            sel = entry.beforeSel;
        } else {
            if (current.slice(start, start + entry.removed.length) !== entry.removed) {
                this.#resetHistoryState();
                return false;
            }
            next = current.slice(0, start) + entry.inserted + current.slice(start + entry.removed.length);
            sel = entry.afterSel;
        }
        const code = this.#ensureTree();
        this.#applyingHistory = true;
        try {
            code.textContent = `${next}\n`;
            this.#dirty = true;
            this.#srcText = null;
            this.#srcBytes = null;
            this.#srcTextCache = null;
            this.#historyText = next;
            this.#historySel = sel;
            (undo ? this.#redoStack : this.#undoStack).push(entry);
            try {
                this.highlight(this.#highlightLanguage);
            } catch {
                /* highlight optional */
            }
            this.#restoreSelection(sel, next.length);
            code.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        } finally {
            this.#applyingHistory = false;
        }
        this.#syncBarButtons();
        return true;
    }

    copySelection(): boolean {
        const text = this.#selectionText();
        if (!text) {
            this.#emitNotice("Select text to copy");
            return false;
        }
        const ev = new CustomEvent("cwsp-raw-copy", {
            bubbles: true,
            composed: true,
            cancelable: true,
            detail: { text, cut: false }
        });
        if (!this.dispatchEvent(ev)) {
            try {
                void navigator.clipboard?.writeText?.(text)?.catch?.(() => undefined);
            } catch {
                /* clipboard unavailable */
            }
        }
        return true;
    }

    cutSelection(): boolean {
        const text = this.#selectionText();
        if (!text) {
            this.#emitNotice("Select text to cut");
            return false;
        }
        const ev = new CustomEvent("cwsp-raw-copy", {
            bubbles: true,
            composed: true,
            cancelable: true,
            detail: { text, cut: true }
        });
        if (!this.dispatchEvent(ev)) {
            try {
                void navigator.clipboard?.writeText?.(text)?.catch?.(() => undefined);
            } catch {
                /* clipboard unavailable */
            }
        }
        return this.#deleteSelection();
    }

    pasteFromClipboard(): void {
        const detail = {
            apply: (text: string): void => {
                if (text) this.insertTextAtSelection(text);
            }
        };
        const ev = new CustomEvent("cwsp-raw-paste", {
            bubbles: true,
            composed: true,
            cancelable: true,
            detail
        });
        if (!this.dispatchEvent(ev)) return;
        try {
            void navigator.clipboard
                ?.readText?.()
                ?.then((text) => {
                    if (text) detail.apply(text);
                })
                ?.catch?.(() => undefined);
        } catch {
            /* clipboard unavailable */
        }
    }

    #deleteSelection(): boolean {
        const range = this.#selectedCodeRange();
        if (!range) return false;
        const code = this.#ensureTree();
        code.focus({ preventScroll: true });
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
        }
        let ok = false;
        try {
            ok = document.execCommand("delete", false);
        } catch {
            ok = false;
        }
        if (!ok) {
            range.deleteContents();
            range.collapse(true);
            sel?.removeAllRanges();
            sel?.addRange(range);
        }
        const data = code.textContent || "";
        if (!data.endsWith("\n")) code.append("\n");
        if (!ok) code.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        this.#syncBarButtons();
        return true;
    }

    insertTextAtSelection(text: string): boolean {
        const normalized = normalizeToLf(String(text ?? ""));
        const code = this.#ensureTree();
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        code.focus({ preventScroll: true });
        let inside = false;
        if (sel && sel.rangeCount) {
            const common = sel.getRangeAt(0).commonAncestorContainer;
            inside = common === code || code.contains(common);
        }
        if (!inside) this.#placeCaretBeforeTrailingPad();
        let ok = false;
        try {
            ok = document.execCommand("insertText", false, normalized);
        } catch {
            ok = false;
        }
        if (!ok) {
            const range = this.#selectedCodeRange() ?? this.#rangeForOffsets(this.value.length, this.value.length);
            if (!range) return false;
            range.deleteContents();
            const node = document.createTextNode(normalized);
            range.insertNode(node);
            range.setStartAfter(node);
            range.collapse(true);
            sel?.removeAllRanges();
            sel?.addRange(range);
            const data = code.textContent || "";
            if (!data.endsWith("\n")) code.append("\n");
            code.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        }
        this.#syncBarButtons();
        return true;
    }

    #bindHistoryKeys(): void {
        const code = this.#code;
        if (!code || this.#unsubHistoryKeys) return;
        const onKey = (e: KeyboardEvent): void => {
            const mod = e.ctrlKey || e.metaKey;
            if (!mod || e.altKey) return;
            const key = String(e.key || "").toLowerCase();
            if (key === "z") {
                e.preventDefault();
                e.stopPropagation();
                if (e.shiftKey) this.redo();
                else this.undo();
            } else if (key === "y") {
                e.preventDefault();
                e.stopPropagation();
                this.redo();
            }
        };
        code.addEventListener("keydown", onKey, true);
        this.#unsubHistoryKeys = () => code.removeEventListener("keydown", onKey, true);
    }

    #bindSelectionSync(): void {
        const code = this.#code;
        if (!code || this.#unsubSelectionSync) return;
        const onChange = (): void => {
            if (this.#historyText === this.value) {
                this.#historySel = this.#selectionOffsets();
            }
            this.#syncBarButtons();
        };
        code.addEventListener("keyup", onChange);
        code.addEventListener("mouseup", onChange);
        code.addEventListener("pointerup", onChange);
        code.addEventListener("touchend", onChange);
        this.addEventListener("focusin", onChange);
        this.addEventListener("focusout", onChange);
        document.addEventListener("selectionchange", onChange);
        this.#unsubSelectionSync = () => {
            code.removeEventListener("keyup", onChange);
            code.removeEventListener("mouseup", onChange);
            code.removeEventListener("pointerup", onChange);
            code.removeEventListener("touchend", onChange);
            this.removeEventListener("focusin", onChange);
            this.removeEventListener("focusout", onChange);
            document.removeEventListener("selectionchange", onChange);
        };
    }

    #textNodesInCode(): Text[] {
        const code = this.#code;
        const out: Text[] = [];
        if (!code) return out;
        const walk = (node: Node): void => {
            if (node.nodeType === Node.TEXT_NODE) {
                out.push(node as Text);
                return;
            }
            for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
        };
        walk(code);
        return out;
    }

    #rangeForOffsets(start: number, end: number): Range | null {
        const code = this.#code;
        if (!code) return null;
        const nodes = this.#textNodesInCode();
        let pos = 0;
        let startNode: Text | null = null;
        let startOffset = 0;
        let endNode: Text | null = null;
        let endOffset = 0;
        for (const node of nodes) {
            const len = node.data.length;
            const next = pos + len;
            if (!startNode && start <= next) {
                startNode = node;
                startOffset = Math.max(0, Math.min(len, start - pos));
            }
            if (!endNode && end <= next) {
                endNode = node;
                endOffset = Math.max(0, Math.min(len, end - pos));
                break;
            }
            pos = next;
        }
        if (!startNode || !endNode) return null;
        const range = document.createRange();
        try {
            range.setStart(startNode, startOffset);
            range.setEnd(endNode, endOffset);
        } catch {
            return null;
        }
        return range;
    }

    #transformUrl(mode: "encode" | "decode", savedRange?: Range | null): void {
        const code = this.#ensureTree();
        let range: Range | null = null;
        if (savedRange && code.contains(savedRange.commonAncestorContainer)) {
            range = savedRange;
        } else {
            range = this.#selectedCodeRange();
        }
        const hadSelection = Boolean(range);
        let targetText: string;
        if (range) {
            targetText = range.toString();
        } else {
            const value = this.value;
            if (!value) {
                this.#emitNotice("Nothing to URL encode/decode");
                return;
            }
            const full = this.#rangeForOffsets(0, value.length);
            if (!full) return;
            range = full;
            targetText = value;
        }
        let transformed: string;
        try {
            transformed = mode === "encode" ? encodeURIComponent(targetText) : decodeURIComponent(targetText);
        } catch {
            this.#emitNotice("Invalid URL-encoded text");
            return;
        }
        if (transformed === targetText) {
            this.#emitNotice(mode === "encode" ? "Nothing to URL encode" : "Nothing to URL decode");
            return;
        }
        code.focus({ preventScroll: true });
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel) return;
        sel.removeAllRanges();
        sel.addRange(range);
        let ok = false;
        try {
            ok = document.execCommand("insertText", false, transformed);
        } catch {
            ok = false;
        }
        if (!ok) {
            range.deleteContents();
            const node = document.createTextNode(transformed);
            range.insertNode(node);
            range.setStartAfter(node);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            if (!(code.textContent || "").endsWith("\n")) code.append("\n");
            code.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        }
        this.#scrollGuard?.capture?.();
        const scope = hadSelection ? "selection" : "text";
        this.#emitNotice(mode === "encode" ? `URL-encoded ${scope}` : `URL-decoded ${scope}`);
    }

    #offsetAtPoint(clientX: number, clientY: number): number | null {
        const code = this.#code;
        if (!code) return null;
        const root = this.shadowRoot as (ShadowRoot & { elementFromPoint?: (x: number, y: number) => Element | null }) | null;
        const hit = root?.elementFromPoint?.(clientX, clientY) ?? null;
        const docHit = document.elementFromPoint?.(clientX, clientY) ?? null;
        const target = hit && (hit === code || code.contains(hit)) ? hit : null;
        if (!target) {
            if (!(docHit instanceof Element) || (docHit !== this && !docHit.contains(this))) return null;
        }
        const nodes = this.#textNodesInCode();
        if (!nodes.length) return null;
        let style: CSSStyleDeclaration | null = null;
        try {
            style = getComputedStyle(code);
        } catch {
            style = null;
        }
        const parsedLineHeight = Number.parseFloat(style?.lineHeight || "");
        const fallbackLineHeight = parsedLineHeight > 0 ? parsedLineHeight : 20;
        let pos = 0;
        for (const node of nodes) {
            const data = node.data;
            const len = data.length;
            if (!len) continue;
            const probe = document.createRange();
            probe.selectNodeContents(node);
            const rects = Array.from(probe.getClientRects());
            if (!rects.length) {
                pos += len;
                continue;
            }
            let firstTop = Infinity;
            let lastBottom = -Infinity;
            for (const rect of rects) {
                if (rect.top < firstTop) firstTop = rect.top;
                if (rect.bottom > lastBottom) lastBottom = rect.bottom;
            }
            const lineHeight = Number.isFinite(rects[0].height) && rects[0].height > 0
                ? Math.max(rects[0].height, fallbackLineHeight)
                : fallbackLineHeight;
            if (clientY < firstTop - lineHeight * 1.5 || clientY > lastBottom + lineHeight * 1.5) {
                pos += len;
                continue;
            }
            const lines = data.split("\n");
            const lineStep = lineHeight > 0 ? lineHeight : fallbackLineHeight;
            let lineStart = 0;
            let bestLi = -1;
            let bestDist = Infinity;
            for (let li = 0; li < lines.length; li++) {
                const lineTop = firstTop + li * lineStep;
                const lineBottom = lineTop + lineStep;
                /* WHY: tight vertical hit prevents a token on the next line matching the previous line's margin. */
                if (clientY >= lineTop - 2 && clientY <= lineBottom + 2) {
                    const dist = Math.abs(clientY - (lineTop + lineStep * 0.5));
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestLi = li;
                    }
                }
            }
            if (bestLi >= 0) {
                const lineText = lines[bestLi];
                const lineTop = firstTop + bestLi * lineStep;
                for (let i = 0; i < bestLi; i++) lineStart += lines[i].length + 1;
                const lineRect =
                    rects.find((r) => Math.abs(r.top - lineTop) < 2 && r.width > 0)
                    || rects.find((r) => Math.abs(r.top - lineTop) < 2)
                    || rects[0];
                const left = lineRect ? lineRect.left : rects[0].left;
                let charWidth = lineText.length && lineRect && lineRect.width > 0 ? lineRect.width / lineText.length : 0;
                if (!(charWidth > 0)) {
                    try {
                        const one = document.createRange();
                        one.setStart(node, lineStart);
                        one.setEnd(node, Math.min(len, lineStart + 1));
                        const cr = one.getClientRects()[0];
                        if (cr && cr.width > 0) charWidth = cr.width;
                    } catch {
                        /* fallback */
                    }
                }
                if (!(charWidth > 0)) charWidth = 7.8;
                let ci = lineText.length ? Math.round((clientX - left) / charWidth) : 0;
                ci = Math.max(0, Math.min(lineText.length, ci));
                return pos + lineStart + ci;
            }
            pos += len;
        }
        return null;
    }

    #scanInlineBase64(text: string, offset: number): { start: number; end: number; text: string; kind: "data" | "bare" } | null {
        if (!text) return null;
        const anchorOffset = Math.max(0, Math.min(offset, text.length));
        const scanDataInRange = (
            rangeStart: number,
            rangeEnd: number,
            multiline: boolean
        ): { start: number; end: number; text: string; kind: "data" } | null => {
            if (rangeEnd <= rangeStart) return null;
            const lower = text.slice(rangeStart, rangeEnd).toLowerCase();
            let search = 0;
            let first: { start: number; end: number; text: string; kind: "data" } | null = null;
            while (search < lower.length) {
                const idx = lower.indexOf("data:", search);
                if (idx < 0) break;
                const start = rangeStart + idx;
                const comma = text.indexOf(",", start);
                if (comma < 0 || comma >= rangeEnd) {
                    search = idx + 5;
                    continue;
                }
                const header = text.slice(start, comma).toLowerCase();
                let end = comma + 1;
                if (header.includes(";base64")) {
                    /* WHY: SVG editors wrap href data URLs across lines; base64 payload ignores whitespace. */
                    const allowed = multiline ? /[A-Za-z0-9+/=_\-\s]/ : /[A-Za-z0-9+/=_-]/;
                    while (end < rangeEnd && allowed.test(text[end])) end += 1;
                    while (end > comma + 1 && /\s/.test(text[end - 1])) end -= 1;
                } else if (multiline) {
                    end = rangeEnd;
                    while (end > comma + 1 && /[\s.,;:!?]/.test(text[end - 1])) end -= 1;
                } else {
                    while (end < rangeEnd && !/\s/.test(text[end])) end += 1;
                    while (end > comma + 1 && /[.,;:!?]/.test(text[end - 1])) end -= 1;
                }
                if (end <= comma + 1) {
                    search = idx + 5;
                    continue;
                }
                const token = { start, end, text: text.slice(start, end), kind: "data" as const };
                if (anchorOffset >= start && anchorOffset <= end) return token;
                if (!first) first = token;
                search = idx + Math.max(5, end - start);
            }
            return first;
        };
        /* WHY: quoted href="data:..." can be 300KB across thousands of lines; resolve whole value first. */
        for (const q of ['"', "'"]) {
            const before = text.lastIndexOf(q, Math.min(anchorOffset, Math.max(0, text.length - 1)));
            if (before < 0) continue;
            const after = text.indexOf(q, anchorOffset);
            if (after <= before) continue;
            if (anchorOffset < before + 1 || anchorOffset > after) continue;
            const seg = text.slice(before + 1, after);
            if (!/data:/i.test(seg)) continue;
            const token = scanDataInRange(before + 1, after, true);
            if (token) return token;
        }
        /* Clicking the href= attribute name right before its quoted data URL also opens the token. */
        for (const q of ['"', "'"]) {
            const open = text.indexOf(q, anchorOffset);
            if (open < 0 || open - anchorOffset > 24) continue;
            const close = text.indexOf(q, open + 1);
            if (close <= open) continue;
            const before = text.slice(Math.max(0, open - 24), open);
            if (!/(?:href|src)\s*=\s*$/i.test(before)) continue;
            const token = scanDataInRange(open + 1, close, true);
            if (token) return token;
        }
        const boundary = /[\s"'`<>()\[\]{}]/;
        const isBoundary = (ch: string): boolean => boundary.test(ch);
        let anchor = anchorOffset;
        if (anchor > 0 && (anchor >= text.length || isBoundary(text[anchor]))) anchor -= 1;
        let segStart = anchor;
        while (segStart > 0 && !isBoundary(text[segStart - 1])) segStart -= 1;
        let segEnd = anchor;
        while (segEnd < text.length && !isBoundary(text[segEnd])) segEnd += 1;
        if (segEnd <= segStart) return null;
        const seg = text.slice(segStart, segEnd);
        if (/data:/i.test(seg)) {
            const token = scanDataInRange(segStart, segEnd, false);
            if (token) return token;
        }
        if (!/^[A-Za-z0-9+/=_-]+$/.test(seg)) return null;
        const compact = seg.replace(/[\r\n\t]/g, "");
        if (compact.length < 8) return null;
        if (!(/[=+/_-]/.test(compact) || /\d/.test(compact) || compact.length >= 24)) return null;
        return { start: segStart, end: segEnd, text: seg, kind: "bare" };
    }

    #inlineTokenAtPoint(clientX: number, clientY: number): { start: number; end: number; text: string; kind: "data" | "bare" } | null {
        const offset = this.#offsetAtPoint(clientX, clientY);
        if (offset === null) return null;
        const value = this.value;
        return this.#scanInlineBase64(value, Math.min(offset, value.length));
    }

    #dispatchInlineBase64(token: { start: number; end: number; text: string; kind: "data" | "bare" }): void {
        try {
            this.dispatchEvent(
                new CustomEvent("cwsp-open-inline-base64", {
                    detail: token,
                    bubbles: true,
                    composed: true,
                    cancelable: true
                })
            );
        } catch {
            /* ignore */
        }
    }

    #scanLinkAtOffset(text: string, offset: number): { start: number; end: number; text: string } | null {
        if (!text) return null;
        const anchor = Math.max(0, Math.min(offset, text.length));
        const lineStart = text.lastIndexOf("\n", Math.max(0, anchor - 1)) + 1;
        const nl = text.indexOf("\n", anchor);
        const lineEnd = nl < 0 ? text.length : nl;
        const line = text.slice(lineStart, lineEnd);
        const local = Math.max(0, Math.min(line.length, anchor - lineStart));
        const make = (s: number, e: number): { start: number; end: number; text: string } | null => {
            if (s < 0 || e <= s) return null;
            const raw = text.slice(lineStart + s, lineStart + e);
            const trimmed = raw.trim();
            if (!trimmed) return null;
            const start = lineStart + s + raw.indexOf(trimmed);
            return { start, end: start + trimmed.length, text: trimmed };
        };
        const mdRe = /!?\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+["'][^"'\n]*["'])?\s*\)/g;
        for (const m of line.matchAll(mdRe)) {
            const start = m.index ?? 0;
            const end = start + m[0].length;
            if (local < start || local > end) continue;
            const target = m[1] || m[2] || "";
            const rel = m[0].lastIndexOf(target);
            if (target && rel >= 0) return make(start + rel, start + rel + target.length);
        }
        const refMatch = /^\s*\[[^\]]+\]:\s*(\S+)/.exec(line);
        if (refMatch && local >= (refMatch.index || 0) && local <= refMatch[0].length) {
            const target = refMatch[1] || "";
            const rel = refMatch[0].indexOf(target);
            if (target && rel >= 0) return make((refMatch.index || 0) + rel, (refMatch.index || 0) + rel + target.length);
        }
        const attrRe = /\b(?:href|src)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s>\n]+))/gi;
        for (const m of line.matchAll(attrRe)) {
            const start = m.index ?? 0;
            const end = start + m[0].length;
            if (local < start || local > end) continue;
            const target = m[1] ?? m[2] ?? m[3] ?? "";
            const rel = m[0].lastIndexOf(target);
            if (target && rel >= 0) return make(start + rel, start + rel + target.length);
        }
        const autoRe = /<((?:https?:\/\/|www\.|\.{0,2}\/|\/)[^>\s]+)>/gi;
        for (const m of line.matchAll(autoRe)) {
            const start = m.index ?? 0;
            const end = start + m[0].length;
            if (local < start || local > end) continue;
            const target = m[1] || "";
            const rel = m[0].indexOf(target);
            if (target && rel >= 0) return make(start + rel, start + rel + target.length);
        }
        const urlRe = /(?:https?:\/\/|www\.)[^\s"'`<>()\[\]{}]+/gi;
        for (const m of line.matchAll(urlRe)) {
            const start = m.index ?? 0;
            const target = m[0].replace(/[.,;:!?]+$/, "");
            const end = start + target.length;
            if (target && local >= start && local <= end) return make(start, end);
        }
        const boundary = /[\s"'`<>()\[\]{}]/;
        let segStart = Math.max(0, Math.min(local, line.length));
        if (segStart > 0 && (segStart >= line.length || boundary.test(line[segStart]))) segStart -= 1;
        let segEnd = segStart;
        while (segStart > 0 && !boundary.test(line[segStart - 1])) segStart -= 1;
        while (segEnd < line.length && !boundary.test(line[segEnd])) segEnd += 1;
        if (segEnd <= segStart) return null;
        let seg = line.slice(segStart, segEnd).replace(/[.,;:!?]+$/, "");
        if (!seg || /^data:/i.test(seg)) return null;
        const hasSlashPath = /^(?:\.{1,2}\/|\/|[\w.@%+\-]+\/)[^\s]*$/.test(seg) && !/^\/\//.test(seg);
        const hasKnownExt = /^[\w.@%+\-]+\.(?:md|markdown|mdown|mkd|mkdn|mdtxt|mdtext|txt|text|html?|xhtml|xml|svg|svgz|jsonc?|json5|ya?ml|toml|ini|cfg|conf|env|log|csv|tsv|tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|cs|php|sh|bash|zsh|fish|sql|graphql|gql|proto|lua|r|dart|scala|rst|tex|bat|ps1|b64|base64|gz|gzip|br|bz2?|zip|7z|pdf|png|jpe?g|gif|webp|bmp|ico|avif|jxl|tiff?|heic|heif|mp4|webm|mp3|wav|ogg|avi|mov)$/i.test(seg);
        if (!hasSlashPath && !hasKnownExt) return null;
        return make(segStart, segStart + seg.length);
    }

    #linkTokenAtPoint(clientX: number, clientY: number): { start: number; end: number; text: string } | null {
        const offset = this.#offsetAtPoint(clientX, clientY);
        if (offset === null) return null;
        const value = this.value;
        return this.#scanLinkAtOffset(value, Math.min(offset, value.length));
    }

    #dispatchLink(token: { start: number; end: number; text: string }): void {
        try {
            this.dispatchEvent(
                new CustomEvent("cwsp-open-raw-link", {
                    detail: token,
                    bubbles: true,
                    composed: true,
                    cancelable: true
                })
            );
        } catch {
            /* ignore */
        }
    }

    #openSourceTokenAtPoint(clientX: number, clientY: number): boolean {
        const token = this.#inlineTokenAtPoint(clientX, clientY);
        if (token) {
            this.#dispatchInlineBase64(token);
            return true;
        }
        const link = this.#linkTokenAtPoint(clientX, clientY);
        if (link) {
            this.#dispatchLink(link);
            return true;
        }
        return false;
    }

    #bindInlineBase64(): void {
        const code = this.#code;
        if (!code || this.#inlineBoundCode === code) return;
        this.#unbindInlineBase64();
        this.#inlineBoundCode = code;
        const onCodeClick = (e: MouseEvent): void => {
            if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return;
            if (!this.#openSourceTokenAtPoint(e.clientX, e.clientY)) return;
            e.preventDefault();
            e.stopPropagation();
        };
        const onPointerDown = (e: PointerEvent): void => {
            if (e.pointerType !== "touch") return;
            this.#cancelInlineTouch();
            const state: { pointerId: number; startX: number; startY: number; timer: ReturnType<typeof setTimeout> | null } = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                timer: null
            };
            state.timer = setTimeout(() => {
                if (this.#inlineTouch !== state) return;
                state.timer = null;
                this.#inlineTouch = null;
                if (!this.#openSourceTokenAtPoint(state.startX, state.startY)) return;
                this.#suppressContextOnce = true;
                setTimeout(() => {
                    this.#suppressContextOnce = false;
                }, 800);
                try {
                    navigator.vibrate?.(10);
                } catch {
                    /* optional */
                }
            }, 380);
            this.#inlineTouch = state;
        };
        const onPointerMove = (e: PointerEvent): void => {
            const state = this.#inlineTouch;
            if (!state || state.pointerId !== e.pointerId) return;
            if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) > 10) this.#cancelInlineTouch();
        };
        const onPointerEnd = (e: PointerEvent): void => {
            if (this.#inlineTouch?.pointerId === e.pointerId) this.#cancelInlineTouch();
        };
        const onContextMenu = (e: Event): void => {
            if (!this.#suppressContextOnce) return;
            e.preventDefault();
            e.stopPropagation();
            this.#suppressContextOnce = false;
        };
        code.addEventListener("click", onCodeClick);
        code.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("pointermove", onPointerMove, { passive: true });
        window.addEventListener("pointerup", onPointerEnd, { passive: true });
        window.addEventListener("pointercancel", onPointerEnd, { passive: true });
        code.addEventListener("contextmenu", onContextMenu);
        this.#unsubInline = () => {
            code.removeEventListener("click", onCodeClick);
            code.removeEventListener("pointerdown", onPointerDown);
            window.removeEventListener("pointermove", onPointerMove);
            window.removeEventListener("pointerup", onPointerEnd);
            window.removeEventListener("pointercancel", onPointerEnd);
            code.removeEventListener("contextmenu", onContextMenu);
            this.#cancelInlineTouch();
            this.#suppressContextOnce = false;
        };
    }

    #bindScrollGuard(): void {
        if (!this.#scrollGuard) {
            this.#scrollGuard = createKeyboardScrollGuard({
                getElements: () => (this.#scroll ? [this.#scroll] : []),
                isActive: () => this.hasFocus()
            });
        }
        this.#scrollGuard.bind();
    }

    /* WHY: Android WebView often skips insertParagraph; HTML also eats a trailing LF. */
    #bindNewlines(): void {
        const code = this.#code;
        if (!code || this.#unsubNewlines) return;
        const onBefore = (e: Event): void => {
            const ev = e as InputEvent;
            if (ev.inputType !== "insertParagraph" && ev.inputType !== "insertLineBreak") return;
            ev.preventDefault();
            this.#newlineArmed = true;
            this.#insertNewline();
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key !== "Enter" || e.altKey || e.metaKey || e.ctrlKey) return;
            if (this.#newlineArmed) return;
            e.preventDefault();
            e.stopPropagation();
            this.#insertNewline();
        };
        const onKeyUp = (e: KeyboardEvent): void => {
            if (e.key === "Enter") this.#newlineArmed = false;
        };
        code.addEventListener("beforeinput", onBefore);
        code.addEventListener("keydown", onKey);
        this.addEventListener("keydown", onKey);
        code.addEventListener("keyup", onKeyUp);
        this.addEventListener("keyup", onKeyUp);
        this.#unsubNewlines = () => {
            code.removeEventListener("beforeinput", onBefore);
            code.removeEventListener("keydown", onKey);
            this.removeEventListener("keydown", onKey);
            code.removeEventListener("keyup", onKeyUp);
            this.removeEventListener("keyup", onKeyUp);
        };
    }

    #firstText(node: Node | null | undefined): Text | null {
        if (!node) return null;
        if (node.nodeType === Node.TEXT_NODE) return node as Text;
        for (let i = 0; i < node.childNodes.length; i++) {
            const found = this.#firstText(node.childNodes[i]);
            if (found) return found;
        }
        return null;
    }

    #lastText(node: Node | null | undefined): Text | null {
        if (!node) return null;
        if (node.nodeType === Node.TEXT_NODE) return node as Text;
        for (let i = node.childNodes.length - 1; i >= 0; i--) {
            const found = this.#lastText(node.childNodes[i]);
            if (found) return found;
        }
        return null;
    }

    #caretAtDomEnd(): boolean {
        const code = this.#code;
        if (!code) return false;
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
        const range = sel.getRangeAt(0);
        const text = this.#lastText(code);
        if (text) {
            return range.endContainer === text && range.endOffset >= (text.textContent?.length ?? 0);
        }
        return range.endContainer === code;
    }

    #placeCaretBeforeTrailingPad(): void {
        const code = this.#code;
        const text = this.#lastText(code);
        if (!code || !text) return;
        const data = text.textContent || "";
        const off = data.endsWith("\n") ? Math.max(0, data.length - 1) : data.length;
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel) return;
        const range = document.createRange();
        range.setStart(text, off);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
    }

    #insertNewline(): void {
        const code = this.#code;
        if (!code) return;
        code.focus({ preventScroll: true });
        if (this.#caretAtDomEnd()) this.#placeCaretBeforeTrailingPad();
        let ok = false;
        try {
            ok = document.execCommand("insertText", false, "\n");
        } catch {
            ok = false;
        }
        if (!ok) {
            const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
            const sel = root?.getSelection?.() ?? document.getSelection();
            if (sel && sel.rangeCount) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                range.insertNode(document.createTextNode("\n"));
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
            }
        }
        const data = code.textContent || "";
        if (!data.endsWith("\n")) code.append("\n");
        code.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }

    /* WHY: calc-size height can be shorter than the scrollport — tap empty chrome, not the source. */
    #bindEmptyFocus(): void {
        const scroll = this.#scroll;
        if (!scroll || this.#unsubEmpty) return;
        const onDown = (e: PointerEvent): void => {
            if (e.button !== 0) return;
            const code = this.#code;
            if (!code) return;
            const hit = e.composedPath()[0];
            if (hit instanceof Node && (hit === code || code.contains(hit))) return;
            e.preventDefault();
            this.#focusSource();
        };
        scroll.addEventListener("pointerdown", onDown);
        this.#unsubEmpty = () => scroll.removeEventListener("pointerdown", onDown);
    }

    #focusSource(): void {
        const code = this.#code;
        if (!code) return;
        const empty = !(code.textContent || "").replace(/\n/g, "").trim();
        if (empty) {
            this.#placeCaretAtStartOnce();
            return;
        }
        code.focus({ preventScroll: true });
        this.#placeCaretBeforeTrailingPad();
    }

    #placeCaretAtStartOnce(): void {
        const code = this.#code;
        if (!code) return;
        code.focus({ preventScroll: true });
        const root = this.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
        const sel = root?.getSelection?.() ?? document.getSelection();
        if (!sel) return;
        const range = document.createRange();
        const text = this.#firstText(code);
        if (text) {
            range.setStart(text, 0);
            range.collapse(true);
        } else {
            range.selectNodeContents(code);
            range.collapse(true);
        }
        sel.removeAllRanges();
        sel.addRange(range);
        if (this.#scroll) {
            this.#scroll.scrollTop = 0;
            this.#scroll.scrollLeft = 0;
            this.#scrollGuard?.capture();
        }
    }

    /* WHY: do not import new @fest-lib/dom names — package `exports` is dist/dom.js.
     * Viewport already writes --virtual-keyboard-height on <html>; copy CSS-px here. */
    #bindKeyboardPad(): void {
        if (this.#unsubScreen) return;
        const on = (): void => {
            this.#stampKeyboardPad();
            /* WHY: Viewport updates html var in rAF; restamp next frame so inline copy is never stale. */
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => {
                    if (this.isConnected) this.#stampKeyboardPad();
                });
            }
        };
        window.addEventListener("keyboardDidShow", on);
        window.addEventListener("keyboardWillShow", on);
        window.addEventListener("keyboardDidHide", on);
        window.addEventListener("keyboardWillHide", on);
        window.visualViewport?.addEventListener("resize", on);
        this.#unsubScreen = () => {
            window.removeEventListener("keyboardDidShow", on);
            window.removeEventListener("keyboardWillShow", on);
            window.removeEventListener("keyboardDidHide", on);
            window.removeEventListener("keyboardWillHide", on);
            window.visualViewport?.removeEventListener("resize", on);
        };
        on();
    }

    #stampKeyboardPad(): void {
        try {
            const raw = getComputedStyle(document.documentElement).getPropertyValue("--virtual-keyboard-height");
            const kb = Math.max(0, Number.parseFloat(raw) || 0);
            const px = `${kb}px`;
            this.style.setProperty("--virtual-keyboard-height", px);
            //if (this.#pre) this.#pre.style.paddingBottom = px;
        } catch {
            /* ignore */
        }
    }

    #snapTextEnd(text: string, start: number, end: number): number {
        if (end >= text.length) return text.length;
        const nl = text.lastIndexOf("\n", end);
        return nl > start ? nl + 1 : end;
    }

    #appendRawChunk(code: HTMLElement, text: string): void {
        const span = document.createElement("span");
        span.className = "cw-raw-editor__chunk";
        span.textContent = text;
        code.append(span);
    }

    #beginPaint(): number {
        const gen = ++this.#paintGen;
        this.#loading = true;
        this.toggleAttribute("data-loading", true);
        this.setAttribute("aria-busy", "true");
        return gen;
    }

    #finishPaint(gen: number, code: HTMLElement): void {
        if (gen !== this.#paintGen) return;
        this.#loading = false;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        code.setAttribute("contenteditable", "plaintext-only");
        this.#resetHistoryState();
    }

    async #paintText(text: string): Promise<void> {
        const code = this.#ensureTree();
        const gen = this.#beginPaint();
        if (text.length <= HEX_PAINT_SYNC_MAX_BYTES) {
            code.setAttribute("contenteditable", "plaintext-only");
            /* WHY: pre/code hides a trailing LF — keep an extra one so last empty rows paint. */
            code.textContent = `${text}\n`;
            this.#finishPaint(gen, code);
            return;
        }
        code.setAttribute("contenteditable", "false");
        code.replaceChildren();
        let i = 0;
        const first = Math.min(HEX_PAINT_FIRST_BYTES, text.length);
        const firstEnd = this.#snapTextEnd(text, 0, first);
        this.#appendRawChunk(code, text.slice(0, firstEnd));
        i = firstEnd;
        while (i < text.length) {
            await yieldToMain();
            if (gen !== this.#paintGen) return;
            const want = Math.min(i + HEX_PAINT_CHUNK_BYTES, text.length);
            const end = this.#snapTextEnd(text, i, want);
            this.#appendRawChunk(code, text.slice(i, end));
            i = end;
        }
        code.append("\n");
        this.#finishPaint(gen, code);
    }

    async #paintLatin1(bytes: Uint8Array): Promise<void> {
        const code = this.#ensureTree();
        const gen = this.#beginPaint();
        if (bytes.length <= HEX_PAINT_SYNC_MAX_BYTES) {
            code.setAttribute("contenteditable", "plaintext-only");
            code.textContent = `${bytesToLatin1Slice(bytes, 0, bytes.length)}\n`;
            this.#finishPaint(gen, code);
            return;
        }
        code.setAttribute("contenteditable", "false");
        code.replaceChildren();
        let i = 0;
        const first = Math.min(HEX_PAINT_FIRST_BYTES, bytes.length);
        this.#appendRawChunk(code, bytesToLatin1Slice(bytes, 0, first));
        i = first;
        while (i < bytes.length) {
            await yieldToMain();
            if (gen !== this.#paintGen) return;
            const end = Math.min(i + HEX_PAINT_CHUNK_BYTES, bytes.length);
            this.#appendRawChunk(code, bytesToLatin1Slice(bytes, i, end));
            i = end;
        }
        code.append("\n");
        this.#finishPaint(gen, code);
    }

    #onRawInput = (e?: Event): void => {
        if (this.#loading || this.#applyingHistory) return;
        this.#dirty = true;
        this.#srcText = null;
        this.#srcBytes = null;
        this.#srcTextCache = null;
        this.#recordHistory(e instanceof InputEvent ? e.inputType : "");
        this.#syncBarButtons();
    };

    #ensureTree(): HTMLElement {
        this.toggleAttribute("data-raw-target", true);
        this.classList.add("markdown-viewer-raw");
        if (!this.hasAttribute("aria-label")) this.setAttribute("aria-label", "Raw content");

        const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
        if (!this.#code || !shadow.contains(this.#code)) {
            this.#scrollGuard?.unbind();
            this.#scrollGuard = null;
            this.#pinchZoom?.destroy();
            this.#pinchZoom = null;
            this.style.setProperty("--raw-zoom", String(this.#zoom));
            const native = isNativeCapacitorHost();
            this.toggleAttribute("data-capacitor", native);
            const style = document.createElement("style");
            style.textContent = rawEditorShadowCss(native);
            const scroll = document.createElement("div");
            scroll.className = "cw-raw-editor__scroll";
            scroll.setAttribute("data-ime-scroll-guard", "");
            const pre = document.createElement("pre");
            pre.className = "cw-raw-editor__pre markdown-viewer-raw";
            const code = document.createElement("code");
            code.className = "cw-raw-editor__source code-highlight-source";
            /* WHY: plaintext-only keeps textContent as the draft (Chromium). */
            code.setAttribute("contenteditable", "plaintext-only");
            code.setAttribute("spellcheck", "false");
            code.setAttribute("autocapitalize", "off");
            code.setAttribute("autocorrect", "off");
            code.addEventListener("input", this.#onRawInput);
            pre.appendChild(code);
            scroll.appendChild(pre);

            const bar = document.createElement("div");
            bar.className = "cw-raw-editor__bar";
            const label = document.createElement("label");
            label.textContent = "Encoding ";
            const select = document.createElement("select");
            select.setAttribute("data-raw-encoding", "");
            select.setAttribute("aria-label", "Text encoding");
            for (const [value, text] of HEX_TEXT_ENCODINGS) {
                const opt = document.createElement("option");
                opt.value = value;
                opt.textContent = text;
                select.append(opt);
            }
            select.value = this.#encoding;
            select.addEventListener("change", this.#onEncodingChange);
            label.append(select);

            const eolLabel = document.createElement("label");
            eolLabel.textContent = "EOL ";
            const eolSelect = document.createElement("select");
            eolSelect.setAttribute("data-raw-eol", "");
            eolSelect.setAttribute("aria-label", "Line endings");
            for (const [value, text] of LINE_ENDINGS) {
                const opt = document.createElement("option");
                opt.value = value;
                opt.textContent = text;
                eolSelect.append(opt);
            }
            eolSelect.value = this.#eol;
            eolSelect.addEventListener("change", this.#onEolChange);
            eolLabel.append(eolSelect);
            this.#eolSelect = eolSelect;

            const inputLabel = document.createElement("label");
            inputLabel.textContent = "Input ";
            const inputSelect = document.createElement("select");
            inputSelect.setAttribute("data-raw-input-mode", "");
            inputSelect.setAttribute("aria-label", "Keyboard input mode");
            for (const [value, text] of RAW_INPUT_MODES) {
                const opt = document.createElement("option");
                opt.value = value;
                opt.textContent = text;
                inputSelect.append(opt);
            }
            inputSelect.value = this.#inputMode;
            inputSelect.addEventListener("change", this.#onInputModeChange);
            inputLabel.append(inputSelect);
            this.#inputModeSelect = inputSelect;

            const makeActionBtn = (
                label: string,
                title: string,
                dataset: string,
                onClick: () => void
            ): HTMLButtonElement => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "cw-raw-editor__btn";
                btn.textContent = label;
                btn.title = title;
                btn.setAttribute("aria-label", title);
                btn.setAttribute(dataset, "");
                btn.addEventListener("click", () => {
                    this.#ensureTree();
                    onClick();
                    this.#syncBarButtons();
                });
                return btn;
            };
            const undoBtn = makeActionBtn("Undo", "Undo (Ctrl+Z)", "data-raw-undo", () => this.undo());
            const redoBtn = makeActionBtn("Redo", "Redo (Ctrl+Y / Ctrl+Shift+Z)", "data-raw-redo", () => this.redo());
            const cutBtn = makeActionBtn("Cut", "Cut selection", "data-raw-cut", () => this.cutSelection());
            const copyBtn = makeActionBtn("Copy", "Copy selection", "data-raw-copy", () => this.copySelection());
            const pasteBtn = makeActionBtn("Paste", "Paste from clipboard", "data-raw-paste", () => this.pasteFromClipboard());
            undoBtn.disabled = true;
            redoBtn.disabled = true;
            cutBtn.disabled = true;
            copyBtn.disabled = true;
            this.#undoBtn = undoBtn;
            this.#redoBtn = redoBtn;
            this.#cutBtn = cutBtn;
            this.#copyBtn = copyBtn;
            this.#pasteBtn = pasteBtn;

            const makeUrlBtn = (mode: "encode" | "decode"): HTMLButtonElement => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "cw-raw-editor__btn";
                btn.textContent = mode === "encode" ? "URL enc" : "URL dec";
                btn.title = mode === "encode" ? "URL-encode selection or whole text" : "URL-decode selection or whole text";
                btn.setAttribute("aria-label", mode === "encode" ? "URL encode" : "URL decode");
                btn.setAttribute(mode === "encode" ? "data-raw-url-encode" : "data-raw-url-decode", "");
                btn.addEventListener("pointerdown", () => {
                    this.#pendingUrlRange = this.#selectedCodeRange();
                });
                btn.addEventListener("click", () => {
                    const saved = this.#pendingUrlRange;
                    this.#pendingUrlRange = null;
                    this.#transformUrl(mode, saved);
                });
                return btn;
            };
            bar.append(
                label,
                eolLabel,
                inputLabel,
                undoBtn,
                redoBtn,
                cutBtn,
                copyBtn,
                pasteBtn,
                makeUrlBtn("encode"),
                makeUrlBtn("decode")
            );

            shadow.replaceChildren(style, scroll, bar);
            this.#scroll = scroll;
            this.#pre = pre;
            this.#code = code;
            this.#encodingSelect = select;
            this.setEncoding(this.#encoding, false);
            this.setLineEnding(this.#eol, false);
            this.#applyInputMode();
            const pinch = createPinchZoom({
                min: RAW_ZOOM_MIN,
                max: RAW_ZOOM_MAX,
                getScale: () => this.#zoom,
                setScale: (scale) => this.#setZoom(scale, false),
                onStart: () => this.#cancelInlineTouch(),
                onEnd: () => storeZoom(RAW_ZOOM_LS_KEY, this.#zoom)
            });
            pinch.attach(scroll);
            this.#pinchZoom = pinch;
            this.#bindHistoryKeys();
            this.#bindSelectionSync();
            this.#syncBarButtons();
            this.#bindInlineBase64();
        }
        return this.#code;
    }
}

export const isRawEditorHost = (el: Element | null | undefined): el is CwRawEditorElement =>
    el instanceof CwRawEditorElement || Boolean(el && el.localName === RAW_EDITOR_TAG);

export function ensureRawEditor(): string {
    if (!customElements.get(RAW_EDITOR_TAG)) {
        customElements.define(RAW_EDITOR_TAG, CwRawEditorElement);
    }
    return RAW_EDITOR_TAG;
}

export function createRawEditorHost(opts?: { slot?: string }): CwRawEditorElement {
    ensureRawEditor();
    const host = document.createElement(RAW_EDITOR_TAG) as CwRawEditorElement;
    host.hidden = true;
    if (opts?.slot) host.slot = opts.slot;
    host.sourceElement;
    return host;
}
