/**
 * FIND:hex-editor
 * WHY: Hex matrix lives in this shadow. markdown-view `@scope` does not pierce it.
 * INVARIANT: bytes are the source of truth; grid cells are a projection (CSS Grid, no space padding).
 * INVARIANT: typing overwrites nibbles in place; Space inserts a byte; bytes never shift by 4 bits.
 * INVARIANT: selection/caret are custom model state — native text selection is not used.
 * INVARIANT: text preview is a view of the same bytes; it must not replace hex SoT.
 * PERF: large buffers paint as chunk grids; off-screen chunks use content-visibility.
 * INVARIANT: while a paint is in flight and the user has not edited, commitBytes is #srcBytes.
 */
import { ensureViewportTracking } from "@fest-lib/dom";
import { createKeyboardScrollGuard, type KeyboardScrollGuard } from "../keyboard-scroll-guard";
import { yieldToMain } from "../yield-main";
import {
    HEX_COLUMN_OPTIONS,
    HEX_PAINT_CHUNK_BYTES,
    HEX_PAINT_FIRST_BYTES,
    HEX_PAINT_SYNC_MAX_BYTES,
    HEX_TEXT_ENCODINGS,
    addressDigitsForLength,
    byteToRowDisplayIndex,
    bytesFromHex,
    bytesToCompactHex,
    bytesToTextRowsSlice,
    compactHexDigits,
    formatHexPairs,
    hexAddressRows,
    normalizeHexColumns,
    normalizeHexEncoding,
    sanitizeHexDraft,
    type HexTextEncoding
} from "./hex";
import { deleteHexDigits, insertZeroByteHex, overwriteHexDigits } from "./hex-edit";
import {
    HEX_VALUE_FORMAT_GROUPS,
    HEX_VALUE_FORMAT_LABELS,
    copyBytesAsHexValue,
    parseBytesAsHexValue,
    type HexValueFormat
} from "./hex-values";
import { clampZoom, createPinchZoom, readStoredZoom, storeZoom, type PinchZoomHandle } from "../pinch-zoom";
import { hexEditorShadowCss } from "./styles";

export const HEX_EDITOR_TAG = "cw-hex-editor";

type HexChunk = {
    el: HTMLDivElement;
    wrap: HTMLDivElement;
    cells: HTMLSpanElement[];
    digits: string;
    byteCount: number;
    addressEl: HTMLElement;
    latin1El: HTMLElement | null;
    latin1Plain: string;
    latin1Aligned: boolean;
    eofCell: HTMLSpanElement | null;
};

type HexDrag = {
    chunk: HexChunk;
    pointerId: number;
    mode: "mouse" | "touch-pending" | "touch-selecting";
    startX: number;
    startY: number;
    anchorDigit: number;
    anchorByte: number;
    moved: boolean;
    menuOnly: boolean;
    timer: ReturnType<typeof setTimeout> | null;
};

type HexHistoryEntry = {
    chunk: HexChunk;
    beforeDigits: string;
    afterDigits: string;
    beforeAnchor: number;
    beforeFocus: number;
    afterAnchor: number;
    afterFocus: number;
};

const HEX_HISTORY_LIMIT = 100;

type HexSelectedBytes = {
    chunk: HexChunk;
    a: number;
    b: number;
    startByte: number;
    endByte: number;
    bytes: Uint8Array;
};

const HEX_COLUMNS_LS_KEY = "cwsp:hex-columns";
const HEX_ENCODING_LS_KEY = "cwsp:hex-encoding";
const HEX_KEYPAD_LS_KEY = "cwsp:hex-keypad";
const HEX_ZOOM_LS_KEY = "cwsp:hex-zoom";
const HEX_ZOOM_MIN = 0.55;
const HEX_ZOOM_MAX = 2.5;

const isCompactHexViewport = (): boolean => {
    try {
        return typeof matchMedia === "function" && matchMedia("(max-width: 640px), (pointer: coarse)").matches;
    } catch {
        return false;
    }
};
const isWideHexViewport = (): boolean => {
    try {
        return typeof matchMedia === "function" ? matchMedia("(min-width: 720px)").matches : true;
    } catch {
        return true;
    }
};
const shouldShowHexKeypad = (): boolean => {
    try {
        if (typeof document !== "undefined" && document.documentElement?.dataset?.cwspNativeShell === "capacitor") {
            return true;
        }
        if (typeof matchMedia === "function" && (matchMedia("(pointer: coarse)").matches || matchMedia("(max-width: 640px)").matches)) {
            return true;
        }
    } catch {
        /* platform probe optional */
    }
    try {
        return typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
    } catch {
        return false;
    }
};
const defaultHexKeypad = (): boolean => {
    try {
        const raw = globalThis.localStorage?.getItem?.(HEX_KEYPAD_LS_KEY);
        if (raw === "on") return true;
        if (raw === "off") return false;
    } catch {
        /* private mode */
    }
    return shouldShowHexKeypad();
};
const storeHexKeypad = (on: boolean): void => {
    try {
        globalThis.localStorage?.setItem?.(HEX_KEYPAD_LS_KEY, on ? "on" : "off");
    } catch {
        /* private mode */
    }
};
const defaultHexColumns = (): number => {
    const fallback = isCompactHexViewport() ? 8 : 16;
    try {
        const raw = globalThis.localStorage?.getItem?.(HEX_COLUMNS_LS_KEY);
        if (raw) return normalizeHexColumns(raw, fallback);
    } catch {
        /* private mode */
    }
    return fallback;
};
const defaultHexEncoding = (): HexTextEncoding => {
    try {
        const raw = globalThis.localStorage?.getItem?.(HEX_ENCODING_LS_KEY);
        if (raw) return normalizeHexEncoding(raw);
    } catch {
        /* private mode */
    }
    return "auto";
};

export class CwHexEditorElement extends (typeof HTMLElement != "undefined" ? HTMLElement : (Object as any)) {
    #scroll: HTMLDivElement | null = null;
    #headColsInner: HTMLDivElement | null = null;
    #columnsSelect: HTMLSelectElement | null = null;
    #encodingSelect: HTMLSelectElement | null = null;
    #latin1: HTMLPreElement | null = null;
    #latin1X: HTMLDivElement | null = null;
    #latin1Y: HTMLDivElement | null = null;
    #toggle: HTMLButtonElement | null = null;
    #undoBtn: HTMLButtonElement | null = null;
    #redoBtn: HTMLButtonElement | null = null;
    #undoStack: HexHistoryEntry[] = [];
    #redoStack: HexHistoryEntry[] = [];
    #keypadToggleBtn: HTMLButtonElement | null = null;
    #contextMenu: HTMLDivElement | null = null;
    #contextMenuPanel: "main" | "copy" | "paste" = "main";
    #contextMenuAnchor = { x: 0, y: 0 };
    #keypadEl: HTMLDivElement | null = null;
    #keypadHelpEl: HTMLDivElement | null = null;
    #selectKeyBtn: HTMLButtonElement | null = null;
    #helpKeyBtn: HTMLButtonElement | null = null;
    #selectMode = false;
    #keypadHelpOpen = false;
    #hostBound = false;
    #resize: ResizeObserver | null = null;
    #chunks: HexChunk[] = [];
    #chunkByEl = new WeakMap<HTMLDivElement, HexChunk>();
    #selChunk: HexChunk | null = null;
    #anchorDigit = 0;
    #focusDigit = 0;
    #hlChunk: HexChunk | null = null;
    #highlightedChunk: HexChunk | null = null;
    #hlSelA = 0;
    #hlSelB = 0;
    #hlCur = -1;
    #hlGhost: HTMLSpanElement | null = null;
    #latin1HighlightChunk: HexChunk | null = null;
    #latin1HighlightKey = "";
    #drag: HexDrag | null = null;
    #lastPointerType = "mouse";
    #syncingScroll = false;
    #srcBytes = new Uint8Array(0);
    #paintedOriginEnd = 0;
    #dirty = false;
    #loading = false;
    #paintGen = 0;
    #scrollGuard: KeyboardScrollGuard | null = null;
    #columns = defaultHexColumns();
    #encoding: HexTextEncoding = defaultHexEncoding();
    #zoom = readStoredZoom(HEX_ZOOM_LS_KEY, 1, HEX_ZOOM_MIN, HEX_ZOOM_MAX);
    #pinchZoom: PinchZoomHandle | null = null;
    #addrDigits = 6;
    #addressRefreshRaf = 0;
    #pendingScrollRestore: { top: number; left: number } | null = null;
    #scrollAnims = new Map<HTMLElement, { anim: Animation; axis: "x" | "y" }>();
    #scrollDrivenActive = false;
    #scrollSyncRaf = 0;
    #touchMoveGuard = (e: TouchEvent): void => {
        if (this.#drag?.mode === "touch-selecting") e.preventDefault();
    };

    get columns(): number {
        return this.#columns;
    }

    set columns(raw: number) {
        const next = normalizeHexColumns(raw, this.#columns);
        if (next === this.#columns) return;
        const scrollTop = this.#scroll?.scrollTop ?? 0;
        const scrollLeft = this.#scroll?.scrollLeft ?? 0;
        this.#columns = next;
        try {
            globalThis.localStorage?.setItem?.(HEX_COLUMNS_LS_KEY, String(next));
        } catch {
            /* private mode */
        }
        this.style.setProperty("--hex-cols", String(next));
        this.#renderHeadColumns();
        this.#syncControls();
        this.#refreshAddresses();
        this.#rerenderLatin1All();
        this.#alignPairHeights();
        this.#syncHighlights();
        if (this.#scroll) {
            this.#scroll.scrollTop = scrollTop;
            this.#scroll.scrollLeft = scrollLeft;
            this.#syncPanelsFromHex();
        }
        this.#scheduleScrollSyncUpdate();
    }

    get zoom(): number {
        return this.#zoom;
    }

    set zoom(raw: number) {
        this.#setZoom(raw, true);
    }

    #setZoom(raw: number, persist: boolean): void {
        const next = clampZoom(raw, this.#zoom, HEX_ZOOM_MIN, HEX_ZOOM_MAX);
        if (next === this.#zoom && !persist) return;
        this.#zoom = next;
        this.style.setProperty("--hex-zoom", String(next));
        if (persist) storeZoom(HEX_ZOOM_LS_KEY, next);
    }

    get encoding(): HexTextEncoding {
        return this.#encoding;
    }

    set encoding(raw: string) {
        const next = normalizeHexEncoding(raw);
        if (next === this.#encoding) return;
        this.#encoding = next;
        try {
            globalThis.localStorage?.setItem?.(HEX_ENCODING_LS_KEY, next);
        } catch {
            /* private mode */
        }
        this.#syncControls();
        this.#rerenderLatin1All();
    }

    get value(): string {
        return this.#allDigits();
    }

    set value(next: string) {
        this.bytes = bytesFromHex(next);
    }

    get bytes(): Uint8Array {
        if (!this.#dirty) return this.#srcBytes;
        return this.#bytesFromChunksAndTail();
    }

    set bytes(next: Uint8Array) {
        this.#srcBytes = next;
        this.#dirty = false;
        void this.#paintHex(next);
    }

    get canUndo(): boolean {
        return this.#undoStack.length > 0;
    }

    get canRedo(): boolean {
        return this.#redoStack.length > 0;
    }

    undo(): boolean {
        return this.#applyHistory("undo");
    }

    redo(): boolean {
        return this.#applyHistory("redo");
    }

    #clearHistory(): void {
        this.#undoStack = [];
        this.#redoStack = [];
        this.#syncHistoryButtons();
    }

    #syncHistoryButtons(): void {
        if (this.#undoBtn) this.#undoBtn.disabled = this.#undoStack.length === 0;
        if (this.#redoBtn) this.#redoBtn.disabled = this.#redoStack.length === 0;
    }

    #applyHistory(direction: "undo" | "redo"): boolean {
        const source = direction === "undo" ? this.#undoStack : this.#redoStack;
        const entry = source.pop();
        if (!entry) return false;
        if (!this.#chunks.includes(entry.chunk)) {
            this.#clearHistory();
            return false;
        }
        const target = direction === "undo" ? this.#redoStack : this.#undoStack;
        const digits = direction === "undo" ? entry.beforeDigits : entry.afterDigits;
        const anchor = direction === "undo" ? entry.beforeAnchor : entry.afterAnchor;
        const focus = direction === "undo" ? entry.beforeFocus : entry.afterFocus;
        this.#applyChunkDigits(entry.chunk, digits);
        const len = entry.chunk.digits.length;
        this.#selChunk = entry.chunk;
        this.#anchorDigit = Math.max(0, Math.min(anchor, len));
        this.#focusDigit = Math.max(0, Math.min(focus, len));
        if (this.#selectMode) this.#setSelectMode(false);
        target.push(entry);
        this.#syncHistoryButtons();
        this.#syncHighlights();
        this.#ensureFocusVisible(entry.chunk, this.#focusDigit);
        this.#scheduleScrollSyncUpdate();
        this.#syncPanelsFromHex();
        this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        return true;
    }

    commitBytes(): Uint8Array {
        if (!this.#dirty) return this.#srcBytes;
        const out = this.#bytesFromChunksAndTail();
        this.#srcBytes = out;
        this.#dirty = false;
        this.#loading = false;
        this.#paintedOriginEnd = out.length;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        return out;
    }

    clearDraft(): void {
        this.#paintGen += 1;
        this.#cancelDrag();
        this.#clearHistory();
        this.#srcBytes = new Uint8Array(0);
        this.#paintedOriginEnd = 0;
        this.#dirty = false;
        this.#loading = false;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        this.#ensureTree();
        this.#addrDigits = 6;
        this.style.setProperty("--addr-chars", "6");
        this.#clearChunks();
        this.#createChunk("", 0);
        this.#setLatin1Open(false);
        if (this.#scroll) {
            this.#scroll.scrollTop = 0;
            this.#scroll.scrollLeft = 0;
            this.#scrollGuard?.capture();
        }
        this.#syncPanelsFromHex();
        this.#syncHighlights();
    }

    placeCaretAtStart(): void {
        this.#ensureTree();
        this.#setLatin1Open(false);
        const chunk = this.#chunks[0] ?? this.#createChunk("", 0);
        this.#focusHost();
        this.#setSelection(chunk, 0, 0);
        this.#syncHighlights();
    }

    get sourceElement(): HTMLTextAreaElement | null {
        this.#ensureTree();
        return null;
    }

    hasFocus(): boolean {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (!active) return false;
        if (active === this) return true;
        return Boolean(this.shadowRoot?.contains(active));
    }

    focus(options?: FocusOptions): void {
        this.#focusHost(options);
    }

    selectAll(): void {
        this.#ensureTree();
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        this.#focusHost();
        this.#setSelection(chunk, 0, chunk.digits.length);
    }

    selectedText(): string {
        const chunk = this.#selChunk && this.#chunks.includes(this.#selChunk) ? this.#selChunk : this.#chunks[0];
        if (!chunk) return "";
        const { a, b } = this.#selectionDigits(chunk);
        if (a === b) return "";
        return formatHexPairs(chunk.digits.slice(a, b));
    }

    insertText(text: string): boolean {
        this.#ensureTree();
        const digits = compactHexDigits(String(text ?? ""));
        if (!digits) return false;
        const chunk = this.#activeChunkForInput();
        if (!chunk) return false;
        const { a, b } = this.#selectionDigits(chunk);
        const next = overwriteHexDigits(chunk.digits, a, b, digits);
        this.#commitEdit(chunk, next, true);
        return true;
    }

    connectedCallback(): void {
        try {
            ensureViewportTracking();
        } catch {
            /* Viewport optional */
        }
        this.#ensureTree();
        this.#bindHost();
        this.#bindScrollGuard();
        this.#scheduleScrollSyncUpdate();
    }

    disconnectedCallback(): void {
        this.#paintGen += 1;
        this.#cancelDrag();
        this.#closeContextMenu();
        this.#scrollGuard?.unbind();
        if (this.#addressRefreshRaf) {
            cancelAnimationFrame(this.#addressRefreshRaf);
            this.#addressRefreshRaf = 0;
        }
        if (this.#scrollSyncRaf) {
            cancelAnimationFrame(this.#scrollSyncRaf);
            this.#scrollSyncRaf = 0;
        }
        for (const { anim } of this.#scrollAnims.values()) anim.cancel();
        this.#scrollAnims.clear();
        this.#scrollDrivenActive = false;
        this.#resize?.disconnect();
        this.#resize = null;
    }

    #bindScrollGuard(): void {
        if (!this.#scrollGuard) {
            this.#scrollGuard = createKeyboardScrollGuard({
                getElements: () => [this.#scroll, this.#latin1].filter((el): el is HTMLElement => el instanceof HTMLElement),
                isActive: () => this.hasFocus()
            });
        }
        this.#scrollGuard.bind();
    }

    #syncControls(): void {
        if (this.#columnsSelect) this.#columnsSelect.value = String(this.#columns);
        if (this.#encodingSelect) this.#encodingSelect.value = this.#encoding;
        if (this.#toggle) {
            const open = this.hasAttribute("data-latin1");
            this.#toggle.setAttribute("aria-expanded", open ? "true" : "false");
            this.#toggle.setAttribute("aria-pressed", open ? "true" : "false");
            this.#toggle.title = open ? "Hide ASCII preview" : "Show ASCII preview";
            this.#toggle.textContent = open ? "ASCII on" : "ASCII off";
        }
    }

    #digitsFromBytesSlice(bytes: Uint8Array, start: number, end: number): string {
        if (end <= start) return "";
        return bytesToCompactHex(bytes.subarray(start, end)).toUpperCase();
    }

    #allDigits(): string {
        return this.#chunks.map((chunk) => chunk.digits).join("");
    }

    #bytesFromChunksAndTail(): Uint8Array {
        const painted = bytesFromHex(this.#allDigits());
        if (this.#loading && this.#paintedOriginEnd < this.#srcBytes.length) {
            const tail = this.#srcBytes.subarray(this.#paintedOriginEnd);
            const out = new Uint8Array(painted.length + tail.length);
            out.set(painted, 0);
            out.set(tail, painted.length);
            return out;
        }
        return painted;
    }

    #activeChunkForInput(): HexChunk | null {
        if (this.#selChunk && this.#chunks.includes(this.#selChunk)) return this.#selChunk;
        const first = this.#chunks[0] ?? null;
        if (first) {
            this.#selChunk = first;
            this.#anchorDigit = 0;
            this.#focusDigit = 0;
        }
        return first;
    }

    #selectionDigits(chunk: HexChunk): { a: number; b: number } {
        const len = chunk.digits.length;
        const anchor = Math.max(0, Math.min(this.#anchorDigit, len));
        const focus = Math.max(0, Math.min(this.#focusDigit, len));
        return { a: Math.min(anchor, focus), b: Math.max(anchor, focus) };
    }

    #setSelection(chunk: HexChunk, anchor: number, focus: number): void {
        const len = chunk.digits.length;
        this.#selChunk = chunk;
        this.#anchorDigit = Math.max(0, Math.min(anchor, len));
        this.#focusDigit = Math.max(0, Math.min(focus, len));
        this.#syncHighlights();
    }

    #bindHost(): void {
        if (this.#hostBound) return;
        this.#hostBound = true;
        this.addEventListener("keydown", this.#onKeyDown);
        this.addEventListener("focus", this.#onHostFocus);
        this.addEventListener("blur", this.#onHostBlur);
    }

    #focusHost(options?: FocusOptions): void {
        if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "-1");
        try {
            HTMLElement.prototype.focus.call(this, options ?? { preventScroll: true });
        } catch {
            try {
                HTMLElement.prototype.focus.call(this);
            } catch {
                /* focus optional */
            }
        }
    }

    #onHostFocus = (): void => {
        this.#syncHighlights();
    };

    #onHostBlur = (): void => {
        this.#syncHighlights();
    };

    #buildChunkCells(grid: HTMLDivElement, digits: string): HTMLSpanElement[] {
        const parts = new Array<string>(digits.length / 2);
        for (let i = 0, bi = 0; i < digits.length; i += 2, bi++) {
            parts[bi] = `<span class="cw-hex-editor__byte" data-byte-index="${bi}">${digits.slice(i, i + 2)}</span>`;
        }
        grid.innerHTML = parts.join("");
        return Array.from(grid.children) as HTMLSpanElement[];
    }

    #createChunk(digitsRaw: string, startByte: number): HexChunk {
        const digits = compactHexDigits(digitsRaw).toUpperCase();
        const grid = document.createElement("div");
        grid.className = "cw-hex-editor__grid";
        const cells = this.#buildChunkCells(grid, digits);
        const byteCount = digits.length / 2;
        const rows = String(Math.ceil(byteCount / Math.max(1, this.#columns)));
        grid.style.setProperty("--hex-rows", rows);
        const addressEl = document.createElement("span");
        addressEl.className = "cw-hex-editor__address-chunk";
        this.#renderAddressChunk(addressEl, startByte, byteCount);
        const wrap = document.createElement("div");
        wrap.className = "cw-hex-editor__chunk";
        wrap.style.setProperty("--hex-rows", rows);
        wrap.append(addressEl, grid);
        const chunk: HexChunk = {
            el: grid,
            wrap,
            cells,
            digits,
            byteCount,
            addressEl,
            latin1El: null,
            latin1Plain: "",
            latin1Aligned: true,
            eofCell: null
        };
        this.#chunks.push(chunk);
        this.#chunkByEl.set(grid, chunk);
        this.#scroll?.append(wrap);
        if (this.hasAttribute("data-latin1")) this.#ensureLatin1Chunk(chunk);
        if (!this.#selChunk) {
            this.#selChunk = chunk;
            this.#anchorDigit = 0;
            this.#focusDigit = 0;
        }
        return chunk;
    }

    #updateChunkRows(chunk: HexChunk): void {
        const rows = String(Math.ceil(chunk.byteCount / Math.max(1, this.#columns)));
        chunk.el.style.setProperty("--hex-rows", rows);
        chunk.wrap.style.setProperty("--hex-rows", rows);
        if (chunk.latin1El) chunk.latin1El.style.setProperty("--hex-rows", rows);
    }

    #ensureLatin1Chunk(chunk: HexChunk): void {
        if (!this.#latin1) return;
        if (!chunk.latin1El) {
            const span = document.createElement("span");
            span.className = "cw-hex-editor__latin1-chunk";
            (this.#latin1Y ?? this.#latin1).append(span);
            chunk.latin1El = span;
        }
        this.#updateChunkRows(chunk);
        this.#renderLatin1Chunk(chunk);
    }

    #renderLatin1Chunk(chunk: HexChunk): void {
        if (!chunk.latin1El) return;
        const bytes = bytesFromHex(chunk.digits);
        const decoded = bytesToTextRowsSlice(bytes, 0, bytes.length, this.#columns, this.#encoding);
        chunk.latin1Plain = decoded.text;
        chunk.latin1Aligned = decoded.aligned;
        this.#paintLatin1Text(chunk);
    }

    #paintLatin1Text(chunk: HexChunk): void {
        const el = chunk.latin1El;
        if (!el) return;
        const plain = chunk.latin1Plain;
        el.replaceChildren();
        if (
            chunk === this.#selChunk &&
            this.#anchorDigit !== this.#focusDigit &&
            chunk.latin1Aligned &&
            plain.length > 0
        ) {
            const { a, b } = this.#selectionDigits(chunk);
            const from = byteToRowDisplayIndex(Math.floor(a / 2), this.#columns);
            const to = byteToRowDisplayIndex(Math.ceil(b / 2), this.#columns);
            const lo = Math.max(0, Math.min(from, plain.length));
            const hi = Math.max(lo, Math.min(to, plain.length));
            if (lo < hi) {
                if (lo > 0) el.append(plain.slice(0, lo));
                const mark = document.createElement("mark");
                mark.className = "cw-hex-editor__latin1-sel";
                mark.textContent = plain.slice(lo, hi);
                el.append(mark);
                if (hi < plain.length) el.append(plain.slice(hi));
                return;
            }
        }
        el.textContent = plain;
    }

    #rerenderLatin1All(): void {
        if (!this.hasAttribute("data-latin1") || !this.#latin1) {
            for (const chunk of this.#chunks) chunk.latin1El = null;
            (this.#latin1Y ?? this.#latin1)?.replaceChildren();
            this.#latin1HighlightChunk = null;
            this.#latin1HighlightKey = "";
            return;
        }
        (this.#latin1Y ?? this.#latin1).replaceChildren();
        this.#latin1HighlightChunk = null;
        this.#latin1HighlightKey = "";
        for (const chunk of this.#chunks) {
            chunk.latin1El = null;
            this.#ensureLatin1Chunk(chunk);
        }
        this.#syncLatin1Highlight();
        this.#alignPairHeights();
        this.#syncPanelsFromHex();
    }

    #syncLatin1Highlight(): void {
        const active =
            this.#selChunk && this.#chunks.includes(this.#selChunk) && this.#anchorDigit !== this.#focusDigit
                ? this.#selChunk
                : null;
        let key = "";
        if (active) {
            const { a, b } = this.#selectionDigits(active);
            key = `${a}:${b}`;
        }
        const prev = this.#latin1HighlightChunk;
        const prevKey = this.#latin1HighlightKey;
        if (prev && (prev !== active || key !== prevKey)) this.#paintLatin1Text(prev);
        if (active && (active !== prev || key !== prevKey)) this.#paintLatin1Text(active);
        this.#latin1HighlightChunk = active;
        this.#latin1HighlightKey = key;
    }

    #setLatin1Open(open: boolean): void {
        this.toggleAttribute("data-latin1", open);
        this.#syncControls();
        this.#rerenderLatin1All();
    }

    #toggleLatin1 = (e: Event): void => {
        e.preventDefault();
        e.stopPropagation();
        this.#setLatin1Open(!this.hasAttribute("data-latin1"));
    };

    #onColumnsChange = (e: Event): void => {
        const target = e.currentTarget as HTMLSelectElement | null;
        if (!target) return;
        this.columns = Number(target.value);
    };

    #onEncodingChange = (e: Event): void => {
        const target = e.currentTarget as HTMLSelectElement | null;
        if (!target) return;
        this.encoding = target.value;
    };

    #setCellSelection(chunk: HexChunk, byteIndex: number, a: number, b: number): void {
        const cell = chunk.cells[byteIndex];
        if (!cell) return;
        const hiSel = byteIndex * 2 >= a && byteIndex * 2 < b;
        const loSel = byteIndex * 2 + 1 >= a && byteIndex * 2 + 1 < b;
        if (hiSel && loSel) cell.dataset.sel = "b";
        else if (hiSel) cell.dataset.sel = "h";
        else if (loSel) cell.dataset.sel = "l";
        else if (cell.dataset.sel) delete cell.dataset.sel;
    }

    #clearCellSelection(chunk: HexChunk, byteIndex: number): void {
        const cell = chunk.cells[byteIndex];
        if (cell?.dataset.sel) delete cell.dataset.sel;
    }

    #clearHighlightState(): void {
        const chunk = this.#hlChunk ?? this.#highlightedChunk;
        if (chunk) {
            if (this.#hlSelA !== this.#hlSelB) {
                const first = this.#hlSelA >> 1;
                const last = (this.#hlSelB - 1) >> 1;
                for (let bi = first; bi <= last; bi++) this.#clearCellSelection(chunk, bi);
            }
            if (this.#hlCur >= 0) {
                const cell = chunk.cells[this.#hlCur >> 1];
                if (cell?.dataset.cur) delete cell.dataset.cur;
            }
        }
        if (this.#hlGhost) {
            this.#hlGhost.remove();
            this.#hlGhost = null;
        }
        this.#hlChunk = null;
        this.#highlightedChunk = null;
        this.#hlSelA = 0;
        this.#hlSelB = 0;
        this.#hlCur = -1;
    }

    #syncHighlights(): void {
        const chunk = this.#selChunk && this.#chunks.includes(this.#selChunk) ? this.#selChunk : null;
        if (!chunk) {
            this.#clearHighlightState();
            this.#syncLatin1Highlight();
            return;
        }
        if (this.#hlChunk !== chunk) {
            this.#clearHighlightState();
            this.#hlChunk = chunk;
            this.#highlightedChunk = chunk;
        }
        const len = chunk.digits.length;
        const anchor = Math.max(0, Math.min(this.#anchorDigit, len));
        const focus = Math.max(0, Math.min(this.#focusDigit, len));
        const a = Math.min(anchor, focus);
        const b = Math.max(anchor, focus);
        const hasSel = a !== b;

        if (!hasSel) {
            if (this.#hlSelA !== this.#hlSelB) {
                const first = this.#hlSelA >> 1;
                const last = (this.#hlSelB - 1) >> 1;
                for (let bi = first; bi <= last; bi++) this.#clearCellSelection(chunk, bi);
                this.#hlSelA = 0;
                this.#hlSelB = 0;
            }
        } else {
            const oldA = this.#hlSelA;
            const oldB = this.#hlSelB;
            const newFirst = a >> 1;
            const newLast = (b - 1) >> 1;
            if (oldA === oldB) {
                for (let bi = newFirst; bi <= newLast; bi++) this.#setCellSelection(chunk, bi, a, b);
            } else {
                const oldFirst = oldA >> 1;
                const oldLast = (oldB - 1) >> 1;
                if (newFirst > oldFirst) {
                    const stop = Math.min(oldLast, newFirst - 1);
                    for (let bi = oldFirst; bi <= stop; bi++) this.#clearCellSelection(chunk, bi);
                }
                if (newLast < oldLast) {
                    const start = Math.max(oldFirst, newLast + 1);
                    for (let bi = start; bi <= oldLast; bi++) this.#clearCellSelection(chunk, bi);
                }
                if (oldFirst > newFirst) {
                    const stop = Math.min(newLast, oldFirst - 1);
                    for (let bi = newFirst; bi <= stop; bi++) this.#setCellSelection(chunk, bi, a, b);
                }
                if (oldLast < newLast) {
                    const start = Math.max(newFirst, oldLast + 1);
                    for (let bi = start; bi <= newLast; bi++) this.#setCellSelection(chunk, bi, a, b);
                }
                const overlapStart = Math.max(oldFirst, newFirst);
                const overlapEnd = Math.min(oldLast, newLast);
                if (overlapStart <= overlapEnd) {
                    this.#setCellSelection(chunk, overlapStart, a, b);
                    if (overlapEnd !== overlapStart) this.#setCellSelection(chunk, overlapEnd, a, b);
                }
            }
            this.#hlSelA = a;
            this.#hlSelB = b;
        }

        const newCur = !hasSel && this.hasFocus() ? focus : -1;
        if (this.#hlCur !== newCur) {
            if (this.#hlCur >= 0) {
                const cell = chunk.cells[this.#hlCur >> 1];
                if (cell?.dataset.cur) delete cell.dataset.cur;
            }
            this.#hlCur = newCur;
            if (newCur >= 0) {
                if (newCur < len) {
                    const cell = chunk.cells[newCur >> 1];
                    if (cell) cell.dataset.cur = (newCur & 1) === 0 ? "h" : "l";
                } else if (newCur === len) {
                    const ghost = document.createElement("span");
                    ghost.className = "cw-hex-editor__byte cw-hex-editor__byte--ghost";
                    ghost.textContent = "\u00a0\u00a0";
                    ghost.dataset.cur = "h";
                    chunk.el.append(ghost);
                    this.#hlGhost = ghost;
                }
            } else if (this.#hlGhost) {
                this.#hlGhost.remove();
                this.#hlGhost = null;
            }
        }
        this.#syncLatin1Highlight();
    }

    #applyChunkDigits(chunk: HexChunk, rawDigits: string): boolean {
        const digits = compactHexDigits(rawDigits).toUpperCase();
        const old = chunk.digits;
        if (digits === old) return false;
        chunk.digits = digits;
        chunk.byteCount = digits.length / 2;
        if (old.length === digits.length) {
            let first = -1;
            let last = -1;
            const bytes = chunk.cells.length;
            for (let b = 0; b < bytes; b++) {
                const s = b * 2;
                if (old[s] !== digits[s] || old[s + 1] !== digits[s + 1]) {
                    if (first < 0) first = b;
                    last = b;
                }
            }
            if (first >= 0) {
                for (let b = first; b <= last; b++) {
                    const cell = chunk.cells[b];
                    if (cell) cell.textContent = digits.slice(b * 2, b * 2 + 2);
                }
            }
        } else {
            if (chunk.eofCell) {
                chunk.eofCell.remove();
                chunk.eofCell = null;
            }
            this.#clearHighlightState();
            chunk.cells = this.#buildChunkCells(chunk.el, digits);
            this.#updateChunkRows(chunk);
            this.#refreshAddresses();
            this.#alignPairHeights();
        }
        this.#dirty = true;
        if (chunk.latin1El) this.#renderLatin1Chunk(chunk);
        this.#scheduleScrollSyncUpdate();
        return true;
    }

    #commitEdit(chunk: HexChunk, result: { digits: string; caretDigit: number }, emit: boolean): void {
        const beforeDigits = chunk.digits;
        const beforeLen = beforeDigits.length;
        const beforeAnchor = Math.max(0, Math.min(this.#anchorDigit, beforeLen));
        const beforeFocus = Math.max(0, Math.min(this.#focusDigit, beforeLen));
        const changed = this.#applyChunkDigits(chunk, result.digits);
        const len = chunk.digits.length;
        this.#selChunk = chunk;
        this.#anchorDigit = Math.max(0, Math.min(result.caretDigit, len));
        this.#focusDigit = this.#anchorDigit;
        if (changed) {
            const entry: HexHistoryEntry = {
                chunk,
                beforeDigits,
                afterDigits: chunk.digits,
                beforeAnchor,
                beforeFocus,
                afterAnchor: this.#anchorDigit,
                afterFocus: this.#focusDigit
            };
            this.#undoStack.push(entry);
            if (this.#undoStack.length > HEX_HISTORY_LIMIT) this.#undoStack.shift();
            this.#redoStack = [];
            this.#syncHistoryButtons();
        }
        if (this.#selectMode) this.#setSelectMode(false);
        this.#syncHighlights();
        if (emit) this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }

    #applyInsertBase(
        chunk: HexChunk,
        baseDigits: string,
        digit: number,
        endDigit: number,
        data: string,
        emit: boolean
    ): boolean {
        if (compactHexDigits(data)) {
            const next = overwriteHexDigits(baseDigits, digit, endDigit, data);
            this.#commitEdit(chunk, next, emit);
            return true;
        }
        if (/\s/.test(data)) {
            const next = insertZeroByteHex(baseDigits, digit, endDigit);
            this.#commitEdit(chunk, next, emit);
            return true;
        }
        return false;
    }

    #applyDeleteBase(
        chunk: HexChunk,
        baseDigits: string,
        digit: number,
        endDigit: number,
        backward: boolean,
        emit: boolean
    ): void {
        const next = deleteHexDigits(baseDigits, digit, endDigit, backward);
        if (!next) return;
        this.#commitEdit(chunk, next, emit);
    }

    #handleInsertInput(data: string): void {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        const { a, b } = this.#selectionDigits(chunk);
        this.#applyInsertBase(chunk, chunk.digits, a, b, data, true);
    }

    #handleDeleteInput(backward: boolean): void {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        const { a, b } = this.#selectionDigits(chunk);
        this.#applyDeleteBase(chunk, chunk.digits, a, b, backward, true);
    }

    #onKeyDown = (e: KeyboardEvent): void => {
        const key = String(e.key || "");
        const mod = e.ctrlKey || e.metaKey;
        if (mod && key.toLowerCase() === "z") {
            e.preventDefault();
            if (e.shiftKey) this.redo();
            else this.undo();
            return;
        }
        if (mod && key.toLowerCase() === "y") {
            e.preventDefault();
            this.redo();
            return;
        }
        if (mod && key.toLowerCase() === "a") {
            e.preventDefault();
            this.selectAll();
            return;
        }
        if (mod && key.toLowerCase() === "c") {
            e.preventDefault();
            this.#copySelectionToClipboard(false);
            return;
        }
        if (mod && key.toLowerCase() === "x") {
            e.preventDefault();
            this.#copySelectionToClipboard(true);
            return;
        }
        if (mod && key.toLowerCase() === "v") return;
        if (key === "Backspace" || key === "Delete") {
            if (e.altKey || mod) return;
            e.preventDefault();
            this.#handleDeleteInput(key === "Backspace");
            return;
        }
        if (key === " " || key === "Spacebar") {
            if (mod || e.altKey) return;
            e.preventDefault();
            this.#handleInsertInput(" ");
            return;
        }
        if (key.length === 1 && /[0-9a-fA-F]/.test(key)) {
            if (mod || e.altKey) return;
            e.preventDefault();
            this.#handleInsertInput(key);
            return;
        }
        if (key === "Enter") {
            e.preventDefault();
            return;
        }
        const nav =
            key.startsWith("Arrow") ||
            key === "Home" ||
            key === "End" ||
            key === "PageUp" ||
            key === "PageDown";
        if (nav) {
            e.preventDefault();
            this.#moveCursorKey(key, e.shiftKey, mod);
            return;
        }
        if (key === "ContextMenu" || (key === "F10" && e.shiftKey)) {
            e.preventDefault();
            const chunk = this.#activeChunkForInput();
            if (!chunk) return;
            const byteIndex = Math.min(Math.max(0, chunk.byteCount - 1), this.#focusDigit >> 1);
            const cell = chunk.cells[byteIndex];
            const rect = cell?.getBoundingClientRect();
            this.#openContextMenuAt(
                rect ? rect.left + rect.width / 2 : 16,
                rect ? rect.top + rect.height / 2 : 16,
                { chunk, byteIndex, digit: this.#focusDigit }
            );
            return;
        }
        if (key === "Escape") {
            e.preventDefault();
            if (this.#contextMenu && !this.#contextMenu.hidden) {
                this.#closeContextMenu();
                return;
            }
            const chunk = this.#activeChunkForInput();
            if (chunk) this.#setSelection(chunk, this.#focusDigit, this.#focusDigit);
        }
    };

    #emitNotice(message: string): void {
        try {
            this.dispatchEvent(
                new CustomEvent("cwsp-hex-notice", {
                    detail: { message },
                    bubbles: true,
                    composed: true
                })
            );
        } catch {
            /* notice optional */
        }
    }

    #copyTextToClipboard(text: string, message?: string): void {
        if (!text) return;
        const ev = new CustomEvent("cwsp-hex-copy", {
            bubbles: true,
            composed: true,
            cancelable: true,
            detail: { text, message }
        });
        if (!this.dispatchEvent(ev)) return;
        try {
            void navigator.clipboard?.writeText?.(text)?.catch?.(() => undefined);
        } catch {
            /* clipboard unavailable */
        }
    }

    #copySelectionToClipboard(cut: boolean): void {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        const { a, b } = this.#selectionDigits(chunk);
        if (cut && a === b) return;
        const selected = this.selectedText();
        const text = selected || (cut ? "" : this.value);
        if (!text) return;
        this.#copyTextToClipboard(text);
        if (cut && a !== b) this.#applyDeleteBase(chunk, chunk.digits, a, b, true, true);
    }

    #requestPasteFromClipboard(): void {
        const detail = {
            apply: (text: string): void => {
                this.insertText(text);
            }
        };
        const ev = new CustomEvent("cwsp-hex-paste", {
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
                    if (text) this.insertText(text);
                })
                ?.catch?.(() => undefined);
        } catch {
            /* clipboard unavailable */
        }
    }

    #moveCursorKey(key: string, shift: boolean, mod: boolean): void {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        const len = chunk.digits.length;
        const cols = Math.max(1, this.#columns);
        const rowDigits = cols * 2;
        const hadSelection = this.#anchorDigit !== this.#focusDigit;
        const oldFocus = Math.max(0, Math.min(this.#focusDigit, len));
        const rowStart = Math.floor((oldFocus >> 1) / cols) * rowDigits;
        let focus = oldFocus;
        if (key === "ArrowLeft") focus = Math.max(0, oldFocus - 1);
        else if (key === "ArrowRight") focus = Math.min(len, oldFocus + 1);
        else if (key === "ArrowUp") focus = Math.max(0, oldFocus - rowDigits);
        else if (key === "ArrowDown") focus = Math.min(len, oldFocus + rowDigits);
        else if (key === "Home") focus = mod ? 0 : Math.min(len, rowStart);
        else if (key === "End") focus = mod ? len : Math.min(len, rowStart + rowDigits);
        else if (key === "PageUp") focus = Math.max(0, oldFocus - rowDigits * 10);
        else if (key === "PageDown") focus = Math.min(len, oldFocus + rowDigits * 10);
        const extend = shift || this.#selectMode;
        const anchor = extend ? (hadSelection ? this.#anchorDigit : oldFocus) : focus;
        this.#setSelection(chunk, anchor, focus);
        this.#ensureFocusVisible(chunk, focus);
    }

    #ensureFocusVisible(chunk: HexChunk, digit: number): void {
        const scroll = this.#scroll;
        if (!scroll) return;
        const cell =
            digit < chunk.digits.length
                ? chunk.cells[digit >> 1]
                : chunk.eofCell ?? chunk.cells[chunk.cells.length - 1];
        if (!cell) return;
        const cr = cell.getBoundingClientRect();
        const sr = scroll.getBoundingClientRect();
        if (cr.top < sr.top) scroll.scrollTop -= sr.top - cr.top;
        else if (cr.bottom > sr.bottom) scroll.scrollTop += cr.bottom - sr.bottom;
        if (cr.left < sr.left) scroll.scrollLeft -= sr.left - cr.left;
        else if (cr.right > sr.right) scroll.scrollLeft += cr.right - sr.right;
    }

    #setSelectMode(on: boolean): void {
        if (this.#selectMode === on) return;
        this.#selectMode = on;
        this.#syncKeypadState();
        if (on) {
            const chunk = this.#activeChunkForInput();
            if (chunk) {
                const len = chunk.digits.length;
                const focus = Math.max(0, Math.min(this.#focusDigit, len));
                this.#setSelection(chunk, focus, focus);
            }
        }
    }

    #syncKeypadState(): void {
        this.toggleAttribute("data-select-mode", this.#selectMode);
        if (this.#selectKeyBtn) this.#selectKeyBtn.setAttribute("aria-pressed", this.#selectMode ? "true" : "false");
        if (this.#helpKeyBtn) this.#helpKeyBtn.setAttribute("aria-expanded", this.#keypadHelpOpen ? "true" : "false");
        if (this.#keypadHelpEl) this.#keypadHelpEl.hidden = !this.#keypadHelpOpen;
        if (this.#keypadToggleBtn) {
            const open = this.hasAttribute("data-keypad");
            this.#keypadToggleBtn.setAttribute("aria-pressed", open ? "true" : "false");
            this.#keypadToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
            this.#keypadToggleBtn.title = open ? "Hide hex keypad" : "Show hex keypad";
            this.#keypadToggleBtn.textContent = open ? "Keypad on" : "Keypad off";
        }
    }

    #toggleSelectMode(): void {
        const next = !this.#selectMode;
        if (!next) {
            const chunk = this.#activeChunkForInput();
            if (chunk) {
                const len = chunk.digits.length;
                const focus = Math.max(0, Math.min(this.#focusDigit, len));
                this.#setSelection(chunk, focus, focus);
            }
        }
        this.#setSelectMode(next);
    }

    #toggleKeypadHelp(): void {
        this.#keypadHelpOpen = !this.#keypadHelpOpen;
        this.#syncKeypadState();
    }

    #toggleKeypad = (e?: Event): void => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        const open = !this.hasAttribute("data-keypad");
        if (open) this.setAttribute("data-keypad", "on");
        else {
            this.removeAttribute("data-keypad");
            this.#keypadHelpOpen = false;
            if (this.#selectMode) this.#setSelectMode(false);
        }
        storeHexKeypad(open);
        this.#syncKeypadState();
    };

    #requestReplaceFromClipboard(): void {
        const detail = {
            mode: "replace",
            apply: (text: string): void => {
                this.replaceText(text);
            }
        };
        const ev = new CustomEvent("cwsp-hex-paste", {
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
                    if (text) this.replaceText(text);
                })
                ?.catch?.(() => undefined);
        } catch {
            /* clipboard unavailable */
        }
    }

    /** Replace selection (or whole active chunk when collapsed) with clipboard hex digits. */
    replaceText(text: string): boolean {
        this.#ensureTree();
        const chunk = this.#activeChunkForInput();
        if (!chunk) return false;
        const digits = compactHexDigits(String(text ?? ""));
        if (!digits) return false;
        const { a, b } = this.#selectionDigits(chunk);
        const next = overwriteHexDigits(a === b ? "" : chunk.digits, a === b ? 0 : a, a === b ? 0 : b, digits);
        this.#commitEdit(chunk, next, true);
        return true;
    }

    #handleKeypadButton(btn: HTMLButtonElement): void {
        const key = btn.dataset.hexKey;
        if (key) {
            this.#handleInsertInput(key);
            return;
        }
        const action = btn.dataset.hexAction;
        if (!action) return;
        if (action === "left") this.#moveCursorKey("ArrowLeft", false, false);
        else if (action === "right") this.#moveCursorKey("ArrowRight", false, false);
        else if (action === "up") this.#moveCursorKey("ArrowUp", false, false);
        else if (action === "down") this.#moveCursorKey("ArrowDown", false, false);
        else if (action === "backspace") this.#handleDeleteInput(true);
        else if (action === "delete") this.#handleDeleteInput(false);
        else if (action === "space") this.#handleInsertInput(" ");
        else if (action === "copy") this.#copySelectionToClipboard(false);
        else if (action === "cut") this.#copySelectionToClipboard(true);
        else if (action === "paste") this.#requestPasteFromClipboard();
        else if (action === "replace") this.#requestReplaceFromClipboard();
        else if (action === "select") this.#toggleSelectMode();
        else if (action === "help") this.#toggleKeypadHelp();
        else if (action === "all") this.selectAll();
    }

    #onKeypadPointerDown = (e: PointerEvent): void => {
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest(".cw-hex-editor__key") as HTMLButtonElement | null;
        if (!btn || !this.#keypadEl?.contains(btn)) return;
        e.preventDefault();
        e.stopPropagation();
        this.#focusHost();
        this.#handleKeypadButton(btn);
    };

    #onKeypadClick = (e: MouseEvent): void => {
        if (e.detail !== 0) return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest(".cw-hex-editor__key") as HTMLButtonElement | null;
        if (!btn || !this.#keypadEl?.contains(btn)) return;
        e.preventDefault();
        this.#focusHost();
        this.#handleKeypadButton(btn);
    };

    #cellHit(e: PointerEvent | MouseEvent): { chunk: HexChunk; byteIndex: number; digit: number } | null {
        const target = e.target;
        if (!(target instanceof Element)) return null;
        const cell = target.closest(".cw-hex-editor__byte") as HTMLElement | null;
        if (!cell || cell.classList.contains("cw-hex-editor__byte--ghost")) return null;
        const grid = cell.closest(".cw-hex-editor__grid") as HTMLDivElement | null;
        if (!grid) return null;
        const chunk = this.#chunkByEl.get(grid);
        if (!chunk) return null;
        const byteIndex = Number(cell.dataset.byteIndex ?? -1);
        if (!Number.isFinite(byteIndex) || byteIndex < 0 || byteIndex >= chunk.byteCount) return null;
        const rect = cell.getBoundingClientRect();
        const split = this.hasAttribute("data-keypad") ? rect.width * 0.5 : rect.width / 3;
        const nibble = e.clientX - rect.left < split ? 0 : 1;
        return { chunk, byteIndex, digit: Math.min(chunk.digits.length, byteIndex * 2 + nibble) };
    }

    #byteHitAtPoint(clientX: number, clientY: number): { chunk: HexChunk; byteIndex: number } | null {
        const cols = Math.max(1, this.#columns);
        for (const chunk of this.#chunks) {
            if (!chunk.byteCount) continue;
            const gridRect = chunk.el.getBoundingClientRect();
            if (clientX < gridRect.left || clientX >= gridRect.right || clientY < gridRect.top || clientY >= gridRect.bottom) {
                continue;
            }
            const ref = chunk.cells[0];
            if (!ref) continue;
            const rr = ref.getBoundingClientRect();
            const cellW = rr.width;
            const cellH = rr.height;
            if (!(cellW > 0) || !(cellH > 0)) continue;
            const col = Math.floor((clientX - gridRect.left) / cellW);
            const row = Math.floor((clientY - gridRect.top) / cellH);
            if (col < 0 || col >= cols || row < 0) continue;
            const byteIndex = row * cols + col;
            if (byteIndex < 0 || byteIndex >= chunk.byteCount) continue;
            return { chunk, byteIndex };
        }
        return null;
    }

    #selectByteRange(chunk: HexChunk, anchorByte: number, focusByte: number): void {
        const totalBytes = chunk.byteCount;
        if (totalBytes <= 0) {
            this.#setSelection(chunk, 0, 0);
            return;
        }
        const a = Math.max(0, Math.min(anchorByte, totalBytes - 1));
        const b = Math.max(0, Math.min(focusByte, totalBytes - 1));
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        this.#setSelection(chunk, lo * 2, Math.min((hi + 1) * 2, chunk.digits.length));
    }

    #cancelDrag(): void {
        const drag = this.#drag;
        if (drag?.timer) clearTimeout(drag.timer);
        if (drag) {
            try {
                this.#scroll?.releasePointerCapture?.(drag.pointerId);
            } catch {
                /* pointer may already be released */
            }
        }
        document.removeEventListener("touchmove", this.#touchMoveGuard);
        this.#drag = null;
    }

    #onPointerDown = (e: PointerEvent): void => {
        this.#lastPointerType = e.pointerType || "mouse";
        if (!e.isPrimary || e.button !== 0) return;
        const hit = this.#cellHit(e);
        if (!hit) return;
        this.#cancelDrag();
        if (e.pointerType === "mouse" || e.pointerType === "pen") {
            e.preventDefault();
            this.#focusHost();
            if (e.shiftKey || this.#selectMode) {
                const current = this.#selChunk === hit.chunk ? (this.#selectMode && this.#anchorDigit !== this.#focusDigit ? this.#anchorDigit : this.#focusDigit) >> 1 : hit.byteIndex;
                this.#drag = {
                    chunk: hit.chunk,
                    pointerId: e.pointerId,
                    mode: "mouse",
                    startX: e.clientX,
                    startY: e.clientY,
                    anchorDigit: current * 2,
                    anchorByte: current,
                    moved: true,
                    menuOnly: false,
                    timer: null
                };
                if (this.#selectMode && this.#selChunk === hit.chunk) {
                    this.#setSelection(hit.chunk, this.#anchorDigit, hit.digit);
                } else {
                    this.#selectByteRange(hit.chunk, current, hit.byteIndex);
                }
            } else {
                this.#setSelection(hit.chunk, hit.digit, hit.digit);
                this.#drag = {
                    chunk: hit.chunk,
                    pointerId: e.pointerId,
                    mode: "mouse",
                    startX: e.clientX,
                    startY: e.clientY,
                    anchorDigit: hit.digit,
                    anchorByte: hit.byteIndex,
                    moved: false,
                    menuOnly: false,
                    timer: null
                };
            }
            try {
                this.#scroll?.setPointerCapture?.(e.pointerId);
            } catch {
                /* capture optional */
            }
            return;
        }
        const activeSel = this.#selChunk === hit.chunk ? this.#selectionDigits(hit.chunk) : null;
        const insideSelection = Boolean(
            activeSel &&
                activeSel.a !== activeSel.b &&
                hit.byteIndex * 2 >= Math.min(activeSel.a, activeSel.b) &&
                hit.byteIndex * 2 < Math.max(activeSel.a, activeSel.b)
        );
        const state: HexDrag = {
            chunk: hit.chunk,
            pointerId: e.pointerId,
            mode: "touch-pending",
            startX: e.clientX,
            startY: e.clientY,
            anchorDigit: hit.digit,
            anchorByte: hit.byteIndex,
            moved: false,
            menuOnly: insideSelection,
            timer: null
        };
        this.#drag = state;
        state.timer = setTimeout(() => {
            if (this.#drag !== state || state.mode !== "touch-pending") return;
            state.timer = null;
            if (state.menuOnly) {
                const x = state.startX;
                const y = state.startY;
                this.#cancelDrag();
                this.#openContextMenuAt(x, y);
                return;
            }
            state.mode = "touch-selecting";
            state.moved = true;
            this.#focusHost();
            this.#selectByteRange(state.chunk, state.anchorByte, state.anchorByte);
            document.addEventListener("touchmove", this.#touchMoveGuard, { passive: false });
            try {
                this.#scroll?.setPointerCapture?.(state.pointerId);
            } catch {
                /* capture optional */
            }
        }, 380);
    };

    #onPointerMove = (e: PointerEvent): void => {
        const drag = this.#drag;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (drag.mode === "touch-pending") {
            if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 10) this.#cancelDrag();
            return;
        }
        if (drag.mode === "mouse" && !drag.moved) {
            if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
            drag.moved = true;
        }
        e.preventDefault();
        const hit = this.#byteHitAtPoint(e.clientX, e.clientY);
        if (!hit || hit.chunk !== drag.chunk) return;
        this.#selectByteRange(drag.chunk, drag.anchorByte, hit.byteIndex);
    };

    #onPointerUp = (e: PointerEvent): void => {
        const drag = this.#drag;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (drag.mode === "touch-pending") {
            e.preventDefault();
            if (drag.timer) clearTimeout(drag.timer);
            this.#drag = null;
            this.#focusHost();
            if (this.#selectMode && this.#selChunk === drag.chunk) {
                this.#setSelection(drag.chunk, this.#anchorDigit, drag.anchorDigit);
            } else {
                this.#setSelection(drag.chunk, drag.anchorDigit, drag.anchorDigit);
            }
            return;
        }
        if (drag.mode === "touch-selecting") e.preventDefault();
        this.#cancelDrag();
    };

    #onPointerCancel = (e: PointerEvent): void => {
        if (this.#drag?.pointerId === e.pointerId) this.#cancelDrag();
    };

    #selectedBytes(): HexSelectedBytes | null {
        const chunk = this.#selChunk && this.#chunks.includes(this.#selChunk) ? this.#selChunk : null;
        if (!chunk) return null;
        const { a, b } = this.#selectionDigits(chunk);
        if (a === b) return null;
        const startByte = Math.floor(a / 2);
        const endByte = Math.min(chunk.byteCount, Math.ceil(b / 2));
        if (endByte <= startByte) return null;
        const bytes = bytesFromHex(chunk.digits.slice(startByte * 2, endByte * 2));
        return { chunk, a, b, startByte, endByte, bytes };
    }

    #selectByteAtHit(hit: { chunk: HexChunk; byteIndex: number; digit: number }): void {
        const byteStart = hit.byteIndex * 2;
        const byteEnd = Math.min(byteStart + 2, hit.chunk.digits.length);
        const current = this.#selChunk === hit.chunk ? this.#selectionDigits(hit.chunk) : null;
        if (current && current.a !== current.b && byteStart >= current.a && byteEnd <= current.b) return;
        this.#setSelection(hit.chunk, byteStart, byteEnd);
    }

    #closeContextMenu(): void {
        const menu = this.#contextMenu;
        if (menu) {
            menu.hidden = true;
            menu.replaceChildren();
        }
        this.#contextMenuPanel = "main";
        document.removeEventListener("pointerdown", this.#onMenuDocPointerDown, true);
        document.removeEventListener("keydown", this.#onMenuDocKeyDown, true);
    }

    #onMenuDocPointerDown = (e: PointerEvent): void => {
        const menu = this.#contextMenu;
        if (!menu || menu.hidden) return;
        if (e.composedPath().includes(menu)) return;
        this.#closeContextMenu();
    };

    #onMenuDocKeyDown = (e: KeyboardEvent): void => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        this.#closeContextMenu();
        this.#focusHost();
    };

    #positionContextMenu(): void {
        const menu = this.#contextMenu;
        const wrap = menu?.parentElement;
        if (!menu || !wrap) return;
        const wr = wrap.getBoundingClientRect();
        const mw = menu.offsetWidth;
        const mh = menu.offsetHeight;
        const maxLeft = Math.max(4, wrap.clientWidth - mw - 4);
        const maxTop = Math.max(4, wrap.clientHeight - mh - 4);
        let left = Math.round(this.#contextMenuAnchor.x - wr.left);
        let top = Math.round(this.#contextMenuAnchor.y - wr.top);
        left = Math.max(4, Math.min(left, maxLeft));
        top = Math.max(4, Math.min(top, maxTop));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
    }

    #menuButton(label: string, action: string, opts?: { format?: HexValueFormat; disabled?: boolean; title?: string; back?: boolean }): HTMLButtonElement {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cw-hex-editor__menu-item";
        btn.setAttribute("role", opts?.back ? "menuitem" : "menuitem");
        btn.dataset.hexMenuAction = action;
        if (opts?.format) btn.dataset.hexFormat = opts.format;
        btn.textContent = label;
        if (opts?.title) btn.title = opts.title;
        if (opts?.disabled) btn.disabled = true;
        return btn;
    }

    #renderContextMenu(panel: "main" | "copy" | "paste"): void {
        const menu = this.#contextMenu;
        if (!menu) return;
        this.#contextMenuPanel = panel;
        menu.replaceChildren();
        const selected = this.#selectedBytes();
        if (panel === "main") {
            const copyBtn = this.#menuButton("Copy as…", "panel-copy", { disabled: !selected });
            const pasteBtn = this.#menuButton("Paste as…", "panel-paste");
            const sep = document.createElement("div");
            sep.className = "cw-hex-editor__menu-sep";
            sep.setAttribute("role", "separator");
            const eraseBtn = this.#menuButton("Erase", "erase", { disabled: !selected });
            menu.append(copyBtn, pasteBtn, sep, eraseBtn);
            return;
        }
        const header = document.createElement("div");
        header.className = "cw-hex-editor__menu-head";
        const back = this.#menuButton("←", "back", { back: true, title: "Back" });
        back.classList.add("cw-hex-editor__menu-back");
        const title = document.createElement("span");
        title.className = "cw-hex-editor__menu-title";
        title.textContent = panel === "copy" ? "Copy as" : "Paste as";
        header.append(back, title);
        menu.append(header);
        for (const group of HEX_VALUE_FORMAT_GROUPS) {
            const label = document.createElement("div");
            label.className = "cw-hex-editor__menu-label";
            label.textContent = group.label;
            menu.append(label);
            for (const item of group.items) {
                const tooShort = panel === "copy" && item.bytes != null && Boolean(selected) && selected!.bytes.length < item.bytes;
                const disabled = panel === "copy" && (!selected || tooShort);
                const btn = this.#menuButton(item.label, "format", {
                    format: item.id,
                    disabled,
                    title: tooShort ? `Select at least ${item.bytes} bytes` : undefined
                });
                menu.append(btn);
            }
        }
    }

    #openContextMenuAt(clientX: number, clientY: number, hit?: { chunk: HexChunk; byteIndex: number; digit: number } | null): void {
        this.#ensureTree();
        if (hit) this.#selectByteAtHit(hit);
        this.#contextMenuAnchor = { x: clientX, y: clientY };
        this.#renderContextMenu("main");
        const menu = this.#contextMenu;
        if (!menu) return;
        menu.hidden = false;
        this.#positionContextMenu();
        document.addEventListener("pointerdown", this.#onMenuDocPointerDown, true);
        document.addEventListener("keydown", this.#onMenuDocKeyDown, true);
    }

    #copyBytesAs(format: HexValueFormat): void {
        const selected = this.#selectedBytes();
        if (!selected) {
            this.#emitNotice("Select bytes first");
            return;
        }
        const result = copyBytesAsHexValue(selected.bytes, format);
        if (!result.ok) {
            this.#emitNotice(result.error);
            return;
        }
        this.#copyTextToClipboard(result.value, `Copied as ${HEX_VALUE_FORMAT_LABELS[format]}`);
    }

    #replaceBytesAtSelection(bytes: Uint8Array): boolean {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return false;
        const len = chunk.digits.length;
        const { a, b } = this.#selectionDigits(chunk);
        let start: number;
        let end: number;
        if (a === b) {
            start = a >= len ? len : (a & 1 ? a + 1 : a);
            end = start;
        } else {
            start = Math.floor(a / 2) * 2;
            end = Math.min(len, Math.ceil(b / 2) * 2);
        }
        const hex = bytesToCompactHex(bytes).toUpperCase();
        const digits = `${chunk.digits.slice(0, start)}${hex}${chunk.digits.slice(end)}`;
        const caret = Math.min(digits.length, start + hex.length);
        this.#commitEdit(chunk, { digits, caretDigit: caret }, true);
        return true;
    }

    #pasteBytesAs(format: HexValueFormat, text: string): void {
        const parsed = parseBytesAsHexValue(text, format);
        if (!parsed.ok) {
            this.#emitNotice(parsed.error);
            return;
        }
        if (!parsed.bytes.length) {
            this.#emitNotice("Clipboard is empty");
            return;
        }
        if (this.#replaceBytesAtSelection(parsed.bytes)) {
            this.#focusHost();
        }
    }

    #pasteBytesAsFromClipboard(format: HexValueFormat): void {
        const detail = {
            textOnly: true,
            message: `Pasted as ${HEX_VALUE_FORMAT_LABELS[format]}`,
            apply: (text: string): void => {
                this.#pasteBytesAs(format, text);
            }
        };
        const ev = new CustomEvent("cwsp-hex-paste", {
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

    #eraseSelection(): void {
        const chunk = this.#activeChunkForInput();
        if (!chunk) return;
        const { a, b } = this.#selectionDigits(chunk);
        if (a === b) {
            this.#emitNotice("Select bytes first");
            return;
        }
        this.#applyDeleteBase(chunk, chunk.digits, a, b, true, true);
        this.#focusHost();
    }

    #onContextMenuClick = (e: MouseEvent): void => {
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest("[data-hex-menu-action]") as HTMLButtonElement | null;
        if (!btn || !this.#contextMenu?.contains(btn) || btn.disabled) return;
        e.preventDefault();
        e.stopPropagation();
        const action = btn.dataset.hexMenuAction || "";
        if (action === "panel-copy" || action === "panel-paste") {
            this.#renderContextMenu(action === "panel-copy" ? "copy" : "paste");
            this.#positionContextMenu();
            return;
        }
        if (action === "back") {
            this.#renderContextMenu("main");
            this.#positionContextMenu();
            return;
        }
        if (action === "erase") {
            this.#closeContextMenu();
            this.#eraseSelection();
            return;
        }
        if (action === "format") {
            const format = btn.dataset.hexFormat as HexValueFormat | undefined;
            const panel = this.#contextMenuPanel;
            this.#closeContextMenu();
            if (!format) return;
            if (panel === "copy") this.#copyBytesAs(format);
            else this.#pasteBytesAsFromClipboard(format);
        }
    };

    #onContextMenu = (e: Event): void => {
        const target = e.target;
        if (!(target instanceof Element) || !target.closest(".cw-hex-editor__grid")) return;
        e.preventDefault();
        const menu = this.#contextMenu;
        if (menu && !menu.hidden) return;
        /* WHY: Android WebView fires contextmenu during a held touch; our own long-press gesture
         * handles selection vs menu, so native contextmenu must not cancel/reset the selection. */
        if (this.#lastPointerType === "touch") return;
        this.#cancelDrag();
        const existing = this.#selectedBytes();
        const me = e as MouseEvent;
        const hit = this.#cellHit(me);
        this.#openContextMenuAt(me.clientX, me.clientY, existing ? null : hit);
    };

    #renderHeadColumns(): void {
        const el = this.#headColsInner;
        if (!el) return;
        const cols = Math.max(1, this.#columns);
        const digits = Math.max(2, (cols - 1).toString(16).length);
        const frag = document.createDocumentFragment();
        for (let i = 0; i < cols; i++) {
            const label = document.createElement("span");
            label.className = "cw-hex-editor__head-col";
            label.textContent = i.toString(16).toUpperCase().padStart(digits, "0");
            frag.append(label);
        }
        el.replaceChildren(frag);
    }

    #renderAddressChunk(addressEl: HTMLElement, startByte: number, byteCount: number): void {
        const text = hexAddressRows(startByte, byteCount, this.#columns, this.#addrDigits);
        addressEl.replaceChildren();
        if (!text) return;
        const frag = document.createDocumentFragment();
        for (const line of text.split("\n")) {
            const row = document.createElement("span");
            row.className = "cw-hex-editor__address-row";
            row.textContent = line;
            frag.append(row);
        }
        addressEl.append(frag);
    }

    #refreshAddresses(): void {
        let offset = 0;
        for (const chunk of this.#chunks) {
            const bytes = chunk.byteCount;
            this.#renderAddressChunk(chunk.addressEl, offset, bytes);
            offset += bytes;
        }
    }

    #scheduleAddressRefresh(): void {
        if (this.#addressRefreshRaf) return;
        if (typeof requestAnimationFrame !== "function") {
            this.#refreshAddresses();
            return;
        }
        this.#addressRefreshRaf = requestAnimationFrame(() => {
            this.#addressRefreshRaf = 0;
            this.#refreshAddresses();
        });
    }

    #alignPairHeights(): void {
        for (const chunk of this.#chunks) {
            this.#updateChunkRows(chunk);
            if (chunk.addressEl.style.minHeight) chunk.addressEl.style.minHeight = "";
            if (chunk.latin1El?.style.minHeight) chunk.latin1El.style.minHeight = "";
        }
    }

    #fitAll = (): void => {
        this.#alignPairHeights();
        this.#scheduleScrollSyncUpdate();
        this.#syncPanelsFromHex();
        this.#syncHighlights();
    };

    #syncHeadScroll(): void {
        if (this.#scrollDrivenActive) return;
        const hex = this.#scroll;
        if (!hex || !this.#headColsInner) return;
        this.#headColsInner.style.transform = `translateX(${-hex.scrollLeft}px)`;
    }

    #syncLatin1Transforms(): void {
        if (this.#scrollDrivenActive) return;
        const hex = this.#scroll;
        if (!hex) return;
        if (this.#latin1X) this.#latin1X.style.transform = `translateX(${-hex.scrollLeft}px)`;
        if (this.#latin1Y) this.#latin1Y.style.transform = `translateY(${-hex.scrollTop}px)`;
    }

    #syncPanelsFromHex(): void {
        if (this.#scrollDrivenActive) return;
        this.#syncHeadScroll();
        this.#syncLatin1Transforms();
    }

    #onHexScroll = (): void => {
        if (this.#contextMenu && !this.#contextMenu.hidden) this.#closeContextMenu();
        this.#syncPanelsFromHex();
    };

    #onLatin1Wheel = (e: WheelEvent): void => {
        const hex = this.#scroll;
        if (!hex) return;
        e.preventDefault();
        hex.scrollTop += e.deltaY;
        hex.scrollLeft += e.deltaX;
    };

    #scheduleScrollSyncUpdate(): void {
        if (typeof requestAnimationFrame !== "function") {
            this.#updateScrollDrivenSync();
            return;
        }
        if (this.#scrollSyncRaf) return;
        this.#scrollSyncRaf = requestAnimationFrame(() => {
            this.#scrollSyncRaf = 0;
            this.#updateScrollDrivenSync();
        });
    }

    #ensureScrollAnim(target: HTMLElement, axis: "x" | "y"): Animation | null {
        const existing = this.#scrollAnims.get(target);
        if (existing) return existing.anim;
        const scroll = this.#scroll;
        const ScrollTimelineCtor = (globalThis as unknown as { ScrollTimeline?: new (opts: { source: Element; axis: string }) => AnimationTimeline }).ScrollTimeline;
        if (!scroll || typeof ScrollTimelineCtor !== "function") return null;
        const timeline = new ScrollTimelineCtor({ source: scroll, axis });
        const frames =
            axis === "x"
                ? [{ transform: "translateX(0px)" }, { transform: "translateX(0px)" }]
                : [{ transform: "translateY(0px)" }, { transform: "translateY(0px)" }];
        const anim = (target as HTMLElement & { animate: (k: Keyframe[], o: KeyframeAnimationOptions) => Animation }).animate(
            frames,
            { timeline, fill: "both", easing: "linear" } as KeyframeAnimationOptions
        );
        this.#scrollAnims.set(target, { anim, axis });
        return anim;
    }

    #setScrollAnimRange(target: HTMLElement, axis: "x" | "y", max: number): void {
        const rec = this.#scrollAnims.get(target);
        if (!rec) return;
        const frames =
            axis === "x"
                ? [{ transform: "translateX(0px)" }, { transform: `translateX(${-max}px)` }]
                : [{ transform: "translateY(0px)" }, { transform: `translateY(${-max}px)` }];
        const effect = rec.anim.effect as KeyframeEffect | null;
        if (effect && typeof effect.setKeyframes === "function") effect.setKeyframes(frames);
    }

    #updateScrollDrivenSync(): void {
        const scroll = this.#scroll;
        if (!scroll) return;
        const maxX = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
        const maxY = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
        const hasTimeline = typeof (globalThis as unknown as { ScrollTimeline?: unknown }).ScrollTimeline === "function";
        if (hasTimeline) {
            this.#scrollDrivenActive = true;
            const targets: Array<[HTMLElement | null, "x" | "y", number]> = [
                [this.#headColsInner, "x", maxX],
                [this.#latin1X, "x", maxX],
                [this.#latin1Y, "y", maxY]
            ];
            for (const [target, axis, max] of targets) {
                if (!target) continue;
                if (!this.#scrollAnims.has(target)) target.style.transform = "";
                if (!this.#ensureScrollAnim(target, axis)) continue;
                this.#setScrollAnimRange(target, axis, max);
            }
            return;
        }
        this.#scrollDrivenActive = false;
        for (const { anim } of this.#scrollAnims.values()) anim.cancel();
        this.#scrollAnims.clear();
        this.#syncPanelsFromHex();
    }

    #clearChunks(): void {
        this.#cancelDrag();
        this.#closeContextMenu();
        for (const chunk of this.#chunks) {
            chunk.wrap.remove();
            chunk.latin1El?.remove();
        }
        this.#chunks = [];
        this.#chunkByEl = new WeakMap();
        this.#selChunk = null;
        this.#anchorDigit = 0;
        this.#focusDigit = 0;
        this.#hlChunk = null;
        this.#highlightedChunk = null;
        this.#hlSelA = 0;
        this.#hlSelB = 0;
        this.#hlCur = -1;
        this.#hlGhost = null;
        this.#latin1HighlightChunk = null;
        this.#latin1HighlightKey = "";
        (this.#latin1Y ?? this.#latin1)?.replaceChildren();
        if (this.#addressRefreshRaf) {
            cancelAnimationFrame(this.#addressRefreshRaf);
            this.#addressRefreshRaf = 0;
        }
    }

    async #paintHex(bytes: Uint8Array): Promise<void> {
        const gen = ++this.#paintGen;
        this.#ensureTree();
        this.#clearHistory();
        this.#loading = true;
        this.toggleAttribute("data-loading", true);
        this.setAttribute("aria-busy", "true");
        this.#addrDigits = addressDigitsForLength(bytes.length);
        this.style.setProperty("--addr-chars", String(Math.max(6, this.#addrDigits)));
        this.#renderHeadColumns();
        this.#clearChunks();
        this.#paintedOriginEnd = 0;

        if (!bytes.length) {
            this.#createChunk("", 0);
            this.#finishPaint(gen);
            return;
        }

        const cols = this.#columns;
        const firstTarget = Math.max(cols, Math.floor(HEX_PAINT_FIRST_BYTES / cols) * cols);
        const chunkTarget = Math.max(cols, Math.floor(HEX_PAINT_CHUNK_BYTES / cols) * cols);
        const syncAll = bytes.length <= HEX_PAINT_SYNC_MAX_BYTES;
        const paintSlice = (start: number, end: number): void => {
            const digits = this.#digitsFromBytesSlice(bytes, start, end);
            this.#createChunk(digits, start);
            this.#paintedOriginEnd = end;
        };

        const first = syncAll ? bytes.length : Math.min(bytes.length, firstTarget);
        paintSlice(0, first);
        if (syncAll) {
            this.#finishPaint(gen);
            return;
        }

        let i = first;
        while (i < bytes.length) {
            await yieldToMain();
            if (gen !== this.#paintGen) return;
            const end = Math.min(i + chunkTarget, bytes.length);
            paintSlice(i, end);
            i = end;
        }
        this.#finishPaint(gen);
    }

    #finishPaint(gen: number): void {
        if (gen !== this.#paintGen) return;
        this.#loading = false;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        this.#refreshAddresses();
        this.#alignPairHeights();
        const pending = this.#pendingScrollRestore;
        if (pending) {
            this.#pendingScrollRestore = null;
            if (this.#scroll) {
                this.#scroll.scrollTop = pending.top;
                this.#scroll.scrollLeft = pending.left;
            }
        }
        this.#scheduleScrollSyncUpdate();
        this.#syncPanelsFromHex();
        this.#syncHighlights();
    }

    #ensureTree(): void {
        this.#bindHost();
        this.toggleAttribute("data-hex-target", true);
        this.classList.add("markdown-viewer-hex");
        if (!this.hasAttribute("aria-label")) this.setAttribute("aria-label", "Hex content");

        const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
        if (!this.#scroll || !shadow.contains(this.#scroll)) {
            this.#scrollGuard?.unbind();
            this.#scrollGuard = null;
            this.#pinchZoom?.destroy();
            this.#pinchZoom = null;
            this.style.setProperty("--hex-cols", String(this.#columns));
            this.style.setProperty("--hex-zoom", String(this.#zoom));
            const style = document.createElement("style");
            style.textContent = hexEditorShadowCss();

            const wrap = document.createElement("div");
            wrap.className = "cw-hex-editor__wrap";

            const head = document.createElement("div");
            head.className = "cw-hex-editor__head";
            const headAddr = document.createElement("div");
            headAddr.className = "cw-hex-editor__head-addr";
            headAddr.textContent = "OFFSET";
            const headCols = document.createElement("div");
            headCols.className = "cw-hex-editor__head-cols";
            const headColsInner = document.createElement("div");
            headColsInner.className = "cw-hex-editor__head-cols-inner";
            headCols.append(headColsInner);
            const headAscii = document.createElement("div");
            headAscii.className = "cw-hex-editor__head-ascii";
            headAscii.textContent = "ASCII";
            head.append(headAddr, headCols, headAscii);

            const scroll = document.createElement("div");
            scroll.className = "cw-hex-editor__scroll";
            scroll.setAttribute("data-ime-scroll-guard", "");
            scroll.addEventListener("scroll", this.#onHexScroll, { passive: true });
            scroll.addEventListener("pointerdown", this.#onPointerDown);
            scroll.addEventListener("pointermove", this.#onPointerMove);
            scroll.addEventListener("pointerup", this.#onPointerUp);
            scroll.addEventListener("pointercancel", this.#onPointerCancel);
            scroll.addEventListener("contextmenu", this.#onContextMenu);
            scroll.addEventListener("mousedown", (e) => {
                const target = e.target;
                if (target instanceof Element && target.closest(".cw-hex-editor__grid")) e.preventDefault();
            });
            scroll.addEventListener("click", (e) => {
                const target = e.target;
                if (target instanceof Element && target.closest(".cw-hex-editor__grid")) e.preventDefault();
            });

            const latin1 = document.createElement("pre");
            latin1.className = "cw-hex-editor__latin1";
            latin1.setAttribute("data-ime-scroll-guard", "");
            latin1.setAttribute("aria-label", "Text preview");
            const latin1X = document.createElement("div");
            latin1X.className = "cw-hex-editor__latin1-shift";
            const latin1Y = document.createElement("div");
            latin1Y.className = "cw-hex-editor__latin1-shift";
            latin1X.append(latin1Y);
            latin1.append(latin1X);
            latin1.addEventListener("wheel", this.#onLatin1Wheel, { passive: false });

            const bar = document.createElement("div");
            bar.className = "cw-hex-editor__bar";
            const colsLabel = document.createElement("label");
            colsLabel.className = "cw-hex-editor__ctl";
            colsLabel.textContent = "Columns ";
            const colsSelect = document.createElement("select");
            colsSelect.setAttribute("data-hex-columns", "");
            colsSelect.setAttribute("aria-label", "Hex columns per row");
            for (const value of HEX_COLUMN_OPTIONS) {
                const opt = document.createElement("option");
                opt.value = String(value);
                opt.textContent = String(value);
                colsSelect.append(opt);
            }
            colsSelect.value = String(this.#columns);
            colsSelect.addEventListener("change", this.#onColumnsChange);
            colsLabel.append(colsSelect);

            const encLabel = document.createElement("label");
            encLabel.className = "cw-hex-editor__ctl";
            encLabel.textContent = "Encoding ";
            const encSelect = document.createElement("select");
            encSelect.setAttribute("data-hex-encoding", "");
            encSelect.setAttribute("aria-label", "Hex text encoding");
            for (const [value, label] of HEX_TEXT_ENCODINGS) {
                const opt = document.createElement("option");
                opt.value = value;
                opt.textContent = label;
                encSelect.append(opt);
            }
            encSelect.value = this.#encoding;
            encSelect.addEventListener("change", this.#onEncodingChange);
            encLabel.append(encSelect);

            const undoBtn = document.createElement("button");
            undoBtn.type = "button";
            undoBtn.className = "cw-hex-editor__bar-btn";
            undoBtn.textContent = "Undo";
            undoBtn.title = "Undo (Ctrl+Z)";
            undoBtn.setAttribute("aria-label", "Undo");
            undoBtn.setAttribute("data-hex-undo", "");
            undoBtn.disabled = true;
            undoBtn.addEventListener("click", () => this.undo());

            const redoBtn = document.createElement("button");
            redoBtn.type = "button";
            redoBtn.className = "cw-hex-editor__bar-btn";
            redoBtn.textContent = "Redo";
            redoBtn.title = "Redo (Ctrl+Y / Ctrl+Shift+Z)";
            redoBtn.setAttribute("aria-label", "Redo");
            redoBtn.setAttribute("data-hex-redo", "");
            redoBtn.disabled = true;
            redoBtn.addEventListener("click", () => this.redo());

            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "cw-hex-editor__toggle";
            toggle.setAttribute("aria-expanded", "false");
            toggle.setAttribute("aria-label", "ASCII preview");
            toggle.title = "Show ASCII preview";
            toggle.textContent = "ASCII off";
            toggle.addEventListener("click", this.#toggleLatin1);

            const keypadToggle = document.createElement("button");
            keypadToggle.type = "button";
            keypadToggle.className = "cw-hex-editor__toggle cw-hex-editor__keypad-toggle";
            keypadToggle.setAttribute("aria-pressed", "false");
            keypadToggle.setAttribute("aria-label", "Hex keypad");
            keypadToggle.title = "Show hex keypad";
            keypadToggle.textContent = "Keypad off";
            keypadToggle.addEventListener("click", this.#toggleKeypad);

            const keypadDock = document.createElement("div");
            keypadDock.className = "cw-hex-editor__keypad-dock";
            const helpEl = document.createElement("div");
            helpEl.className = "cw-hex-editor__keypad-help";
            helpEl.hidden = true;
            helpEl.textContent = "0-F type · Sel selection · +00 insert byte · arrows move · Del zero/delete · Cut/Copy/Paste clipboard";
            const keypad = document.createElement("div");
            keypad.className = "cw-hex-editor__keypad";
            keypad.setAttribute("role", "group");
            keypad.setAttribute("aria-label", "Hex keypad");

            const ICONS = {
                clipR: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5" width="13" height="15.5" rx="2"/><rect x="9" y="3" width="6" height="3.2" rx="1"/><text x="12" y="16.2" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor" stroke="none">R</text></svg>',
                cut: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="7" r="2.2"/><circle cx="6" cy="17" r="2.2"/><path d="M8 8.2 19 17M8 15.8 19 7"/></svg>',
                copy: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="10" height="11" rx="2"/><path d="M6 15V6a2 2 0 0 1 2-2h9"/></svg>',
                paste: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="3" rx="1"/></svg>'
            };

            type KeySpec = { label?: string; hexKey?: string; action?: string; icon?: keyof typeof ICONS; aria?: string; title?: string };
            const addKey = (spec: KeySpec, parent: HTMLElement = keypad): HTMLButtonElement => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "cw-hex-editor__key";
                if (spec.icon) {
                    btn.classList.add("cw-hex-editor__key--icon");
                    btn.innerHTML = ICONS[spec.icon];
                } else {
                    btn.textContent = spec.label ?? "";
                }
                if (spec.hexKey !== undefined) btn.dataset.hexKey = spec.hexKey;
                if (spec.action !== undefined) {
                    btn.dataset.hexAction = spec.action;
                    btn.classList.add("cw-hex-editor__key--action");
                }
                if (spec.aria) btn.setAttribute("aria-label", spec.aria);
                if (spec.title) btn.title = spec.title;
                parent.append(btn);
                return btn;
            };

            // Row-major order per keypad sketch (7 columns × 4 rows).
            const rows: KeySpec[][] = [
                [
                    { hexKey: "0", label: "0" }, { hexKey: "1", label: "1" }, { hexKey: "2", label: "2" }, { hexKey: "3", label: "3" },
                    { label: "Sel", action: "select", aria: "Selection mode", title: "Selection mode — arrows extend selection" },
                    { label: "?", action: "help", aria: "Keypad help", title: "Show keypad help" },
                    { icon: "clipR", action: "replace", aria: "Replace with clipboard", title: "Replace selection or content with clipboard" }
                ],
                [
                    { hexKey: "4", label: "4" }, { hexKey: "5", label: "5" }, { hexKey: "6", label: "6" }, { hexKey: "7", label: "7" },
                    { icon: "cut", action: "cut", aria: "Cut", title: "Cut selection" },
                    { icon: "copy", action: "copy", aria: "Copy", title: "Copy selection" },
                    { icon: "paste", action: "paste", aria: "Paste", title: "Paste from clipboard" }
                ],
                [
                    { hexKey: "8", label: "8" }, { hexKey: "9", label: "9" }, { hexKey: "A", label: "A" }, { hexKey: "B", label: "B" },
                    { label: "Del", action: "delete", aria: "Delete", title: "Delete selected bytes / zero nibble" },
                    { label: "\u2191", action: "up", aria: "Up", title: "Move up" },
                    { label: "\u2193", action: "down", aria: "Down", title: "Move down" }
                ],
                [
                    { hexKey: "C", label: "C" }, { hexKey: "D", label: "D" }, { hexKey: "E", label: "E" }, { hexKey: "F", label: "F" },
                    { label: "+00", action: "space", aria: "Insert zero byte", title: "Insert 00 byte" },
                    { label: "\u2190", action: "left", aria: "Left", title: "Move left" },
                    { label: "\u2192", action: "right", aria: "Right", title: "Move right" }
                ]
            ];
            let selectKeyRef: HTMLButtonElement | null = null;
            let helpKeyRef: HTMLButtonElement | null = null;
            for (const row of rows) {
                for (const spec of row) {
                    const btn = addKey(spec);
                    if (spec.action === "select") selectKeyRef = btn;
                    if (spec.action === "help") helpKeyRef = btn;
                }
            }
            keypadDock.addEventListener("pointerdown", this.#onKeypadPointerDown);
            keypadDock.addEventListener("click", this.#onKeypadClick);

            keypadDock.append(helpEl, keypad);

            const contextMenu = document.createElement("div");
            contextMenu.className = "cw-hex-editor__context-menu";
            contextMenu.setAttribute("role", "menu");
            contextMenu.hidden = true;
            contextMenu.addEventListener("pointerdown", (e) => e.stopPropagation());
            contextMenu.addEventListener("contextmenu", (e) => e.preventDefault());
            contextMenu.addEventListener("click", this.#onContextMenuClick);
            const primaryGroup = document.createElement("div");
            primaryGroup.className = "cw-hex-editor__bar-group cw-hex-editor__bar-primary";
            primaryGroup.append(colsLabel, encLabel);
            const historyGroup = document.createElement("div");
            historyGroup.className = "cw-hex-editor__bar-group cw-hex-editor__bar-history";
            historyGroup.append(undoBtn, redoBtn);
            const displayGroup = document.createElement("div");
            displayGroup.className = "cw-hex-editor__bar-group cw-hex-editor__bar-toggles";
            displayGroup.append(toggle, keypadToggle);
            bar.append(primaryGroup, historyGroup, displayGroup);
            wrap.append(head, scroll, latin1, bar, keypadDock, contextMenu);
            shadow.replaceChildren(style, wrap);

            this.#headColsInner = headColsInner;
            this.#renderHeadColumns();
            this.#scroll = scroll;
            this.#latin1 = latin1;
            this.#latin1X = latin1X;
            this.#latin1Y = latin1Y;
            this.#toggle = toggle;
            this.#undoBtn = undoBtn;
            this.#redoBtn = redoBtn;
            this.#keypadToggleBtn = keypadToggle;
            this.#columnsSelect = colsSelect;
            this.#encodingSelect = encSelect;
            this.#keypadEl = keypadDock;
            this.#contextMenu = contextMenu;
            this.#keypadHelpEl = helpEl;
            this.#selectKeyBtn = selectKeyRef;
            this.#helpKeyBtn = helpKeyRef;
            this.#chunks = [];
            this.#chunkByEl = new WeakMap();
            this.#selChunk = null;
            if (isWideHexViewport()) this.setAttribute("data-latin1", "");
            if (defaultHexKeypad()) this.setAttribute("data-keypad", "on");
            else this.removeAttribute("data-keypad");
            const pinch = createPinchZoom({
                min: HEX_ZOOM_MIN,
                max: HEX_ZOOM_MAX,
                getScale: () => this.#zoom,
                setScale: (scale) => this.#setZoom(scale, false),
                onStart: () => this.#cancelDrag(),
                onEnd: () => storeZoom(HEX_ZOOM_LS_KEY, this.#zoom)
            });
            pinch.attach(scroll);
            pinch.attach(latin1);
            this.#pinchZoom = pinch;
            if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "-1");
            this.style.setProperty("--addr-chars", String(Math.max(6, this.#addrDigits)));
            this.#syncControls();
            this.#syncKeypadState();
            this.#syncHistoryButtons();
            if (typeof ResizeObserver === "function") {
                this.#resize = new ResizeObserver(this.#fitAll);
                this.#resize.observe(scroll);
            }
            this.#scheduleScrollSyncUpdate();
        }
    }
}

export const isHexEditorHost = (el: Element | null | undefined): el is CwHexEditorElement =>
    el instanceof CwHexEditorElement || Boolean(el && el.localName === HEX_EDITOR_TAG);

export function ensureHexEditor(): string {
    if (!customElements.get(HEX_EDITOR_TAG)) {
        customElements.define(HEX_EDITOR_TAG, CwHexEditorElement);
    }
    return HEX_EDITOR_TAG;
}

export function createHexEditorHost(opts?: { slot?: string }): CwHexEditorElement {
    ensureHexEditor();
    const host = document.createElement(HEX_EDITOR_TAG) as CwHexEditorElement;
    host.hidden = true;
    if (opts?.slot) host.slot = opts.slot;
    host.sourceElement;
    return host;
}
