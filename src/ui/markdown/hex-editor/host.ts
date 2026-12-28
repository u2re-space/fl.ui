/**
 * FIND:hex-editor
 * WHY: Hex pairs live in this shadow. markdown-view `@scope` does not pierce it.
 * INVARIANT: only [0-9a-fA-F] and pair spaces; blur/save pads an odd nibble with 0.
 * INVARIANT: text preview is a view of the same bytes — it must not replace hex SoT.
 * INVARIANT: HEX and text preview share row width/line height; scroll stays 1:1.
 * PERF: large buffers paint as chunk textareas; off-screen chunks use content-visibility.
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
    bytesToHexRowsSlice,
    bytesToTextRowsSlice,
    caretFromDigitIndex,
    compactHexDigits,
    countHexDigitsBefore,
    formatHexRows,
    hexAddressRows,
    hexColumnHeader,
    hexSelectionToByteRange,
    normalizeHexColumns,
    normalizeHexEncoding,
    padOddNibble,
    sanitizeHexDraft,
    type HexTextEncoding
} from "./hex";
import { hexEditorShadowCss } from "./styles";

export const HEX_EDITOR_TAG = "cw-hex-editor";

const HEX_COLUMNS_LS_KEY = "cwsp:hex-columns";
const HEX_ENCODING_LS_KEY = "cwsp:hex-encoding";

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
    #addresses: HTMLPreElement | null = null;
    #headColsInner: HTMLDivElement | null = null;
    #columnsSelect: HTMLSelectElement | null = null;
    #encodingSelect: HTMLSelectElement | null = null;
    #chunks: HTMLTextAreaElement[] = [];
    #addressEls: HTMLElement[] = [];
    #latin1: HTMLPreElement | null = null;
    #toggle: HTMLButtonElement | null = null;
    #resize: ResizeObserver | null = null;
    #painting = false;
    #latin1Parts: string[] = [];
    #latin1AlignedParts: boolean[] = [];
    #latin1Els: HTMLElement[] = [];
    #latin1OriginEnd = 0;
    #selFrom = -1;
    #selTo = -1;
    #syncingScroll = false;
    #srcBytes = new Uint8Array(0);
    #paintedOriginEnd = 0;
    #dirty = false;
    #loading = false;
    #paintGen = 0;
    #scrollGuard: KeyboardScrollGuard | null = null;
    #columns = defaultHexColumns();
    #encoding: HexTextEncoding = defaultHexEncoding();
    #addrDigits = 6;
    #addressRefreshRaf = 0;
    #pendingScrollRestore: { top: number; left: number } | null = null;

    get columns(): number {
        return this.#columns;
    }

    set columns(raw: number) {
        const next = normalizeHexColumns(raw, this.#columns);
        if (next === this.#columns) return;
        const scrollTop = this.#scroll?.scrollTop ?? 0;
        const scrollLeft = this.#scroll?.scrollLeft ?? 0;
        const bytes = this.bytes;
        this.#columns = next;
        try {
            globalThis.localStorage?.setItem?.(HEX_COLUMNS_LS_KEY, String(next));
        } catch {
            /* private mode */
        }
        this.#syncControls();
        this.#pendingScrollRestore = { top: scrollTop, left: scrollLeft };
        void this.#paintHex(bytes);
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
        this.#rerenderTextFromChunks();
    }

    get value(): string {
        return this.#chunkHex();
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

    /** Pad the trailing nibble, reformat pairs, return disk bytes. */
    commitBytes(): Uint8Array {
        if (!this.#dirty) {
            this.#padLastChunk();
            return this.#srcBytes;
        }
        this.#padLastChunk();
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
        this.#srcBytes = new Uint8Array(0);
        this.#paintedOriginEnd = 0;
        this.#dirty = false;
        this.#loading = false;
        this.toggleAttribute("data-loading", false);
        this.removeAttribute("aria-busy");
        this.#ensureTree();
        this.#addrDigits = 6;
        this.#replaceChunks([""]);
        this.#setLatin1Open(false);
        this.#resetLatin1();
        const first = this.#chunks[0];
        if (first) {
            first.scrollTop = 0;
            first.scrollLeft = 0;
        }
        if (this.#scroll) {
            this.#scroll.scrollTop = 0;
            this.#scroll.scrollLeft = 0;
            this.#scrollGuard?.capture();
        }
        this.#syncPanelsFromHex();
    }

    placeCaretAtStart(): void {
        const ta = this.#chunks[0] ?? this.#ensureTree();
        this.#setLatin1Open(false);
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(0, 0);
    }

    get sourceElement(): HTMLTextAreaElement | null {
        this.#ensureTree();
        return this.#chunks[0] ?? null;
    }

    hasFocus(): boolean {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (!active) return false;
        if (active === this) return true;
        return Boolean(this.shadowRoot?.contains(active));
    }

    connectedCallback(): void {
        try {
            ensureViewportTracking();
        } catch {
            /* Viewport optional */
        }
        this.#ensureTree();
        this.#bindScrollGuard();
        document.addEventListener("selectionchange", this.#onHexSelection);
    }

    disconnectedCallback(): void {
        this.#paintGen += 1;
        this.#scrollGuard?.unbind();
        if (this.#addressRefreshRaf) {
            cancelAnimationFrame(this.#addressRefreshRaf);
            this.#addressRefreshRaf = 0;
        }
        document.removeEventListener("selectionchange", this.#onHexSelection);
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

    #chunkHex(): string {
        return this.#chunks
            .map((ta) => ta.value)
            .filter((part) => part.length > 0)
            .join(" ");
    }

    #bytesFromChunksAndTail(): Uint8Array {
        const painted = bytesFromHex(this.#chunkHex());
        if (this.#loading && this.#paintedOriginEnd < this.#srcBytes.length) {
            const tail = this.#srcBytes.subarray(this.#paintedOriginEnd);
            const out = new Uint8Array(painted.length + tail.length);
            out.set(painted, 0);
            out.set(tail, painted.length);
            return out;
        }
        return painted;
    }

    #activeChunk(): HTMLTextAreaElement | null {
        const active = this.shadowRoot?.activeElement;
        if (active instanceof HTMLTextAreaElement && this.#chunks.includes(active)) return active;
        return this.#chunks[0] ?? null;
    }

    #padLastChunk(): void {
        const ta = this.#chunks[this.#chunks.length - 1];
        if (!ta) return;
        const next = formatHexRows(padOddNibble(compactHexDigits(ta.value)), this.#columns);
        if (next === ta.value) return;
        ta.value = next;
        this.#stampChunk(ta);
        this.#fitChunk(ta);
        this.#refreshAddressChunks();
    }

    #stampChunk(ta: HTMLTextAreaElement): void {
        ta.dataset.bytes = String((compactHexDigits(ta.value).length / 2) | 0);
    }

    #bytesBefore(ta: HTMLTextAreaElement): number {
        let n = 0;
        for (const chunk of this.#chunks) {
            if (chunk === ta) return n;
            n += Number(chunk.dataset.bytes || 0) || (compactHexDigits(chunk.value).length / 2) | 0;
        }
        return n;
    }

    #addressChunkText(startByte: number, byteCount: number): string {
        return hexAddressRows(startByte, byteCount, this.#columns, this.#addrDigits);
    }

    #appendAddressChunk(startByte: number, byteCount: number): void {
        if (!this.#addresses) return;
        const span = document.createElement("span");
        span.className = "cw-hex-editor__address-chunk";
        span.textContent = this.#addressChunkText(startByte, byteCount);
        this.#addresses.append(span);
        this.#addressEls.push(span);
    }

    #refreshAddressChunks(): void {
        if (!this.#addresses) return;
        let offset = 0;
        for (let i = 0; i < this.#chunks.length; i++) {
            const ta = this.#chunks[i];
            const bytes = Number(ta.dataset.bytes || 0) || (compactHexDigits(ta.value).length / 2) | 0;
            const span = this.#addressEls[i];
            if (span) span.textContent = this.#addressChunkText(offset, bytes);
            offset += bytes;
        }
    }

    #scheduleAddressRefresh(): void {
        if (this.#addressRefreshRaf) return;
        if (typeof requestAnimationFrame !== "function") {
            this.#refreshAddressChunks();
            return;
        }
        this.#addressRefreshRaf = requestAnimationFrame(() => {
            this.#addressRefreshRaf = 0;
            this.#refreshAddressChunks();
        });
    }

    #rewriteLive(ta = this.#activeChunk()): void {
        if (!ta || this.#painting) return;
        const digits = compactHexDigits(ta.value);
        const next = formatHexRows(digits, this.#columns);
        if (next === ta.value) {
            this.#stampChunk(ta);
            this.#syncLatin1Sel();
            return;
        }
        const caretDigits = countHexDigitsBefore(ta.value, ta.selectionStart ?? 0);
        this.#painting = true;
        ta.value = next;
        const pos = caretFromDigitIndex(next, caretDigits);
        ta.setSelectionRange(pos, pos);
        this.#painting = false;
        this.#stampChunk(ta);
        this.#fitChunk(ta);
        this.#dirty = true;
        this.#refreshLatin1Chunk(ta);
        this.#scheduleAddressRefresh();
        this.#syncLatin1Sel();
    }

    #onBeforeInput = (e: InputEvent): void => {
        if (e.inputType === "insertText" && e.data && /[^0-9a-fA-F\s]/.test(e.data)) {
            e.preventDefault();
            const data = sanitizeHexDraft(e.data);
            if (!data) return;
            this.#insertSanitized(data, e.currentTarget as HTMLTextAreaElement);
        }
    };

    #onPaste = (e: ClipboardEvent): void => {
        e.preventDefault();
        const data = sanitizeHexDraft(e.clipboardData?.getData("text") || "");
        if (!data) return;
        this.#insertSanitized(data, e.currentTarget as HTMLTextAreaElement);
    };

    #insertSanitized(raw: string, target?: HTMLTextAreaElement | null): void {
        const ta = target ?? this.#activeChunk() ?? this.#ensureTree();
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        ta.value = `${ta.value.slice(0, start)}${raw}${ta.value.slice(end)}`;
        const caret = start + raw.length;
        ta.setSelectionRange(caret, caret);
        this.#dirty = true;
        this.#rewriteLive(ta);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    #onBlur = (e: Event): void => {
        const ta = e.currentTarget instanceof HTMLTextAreaElement ? e.currentTarget : this.#activeChunk();
        if (!ta) return;
        ta.value = formatHexRows(padOddNibble(compactHexDigits(ta.value)), this.#columns);
        this.#stampChunk(ta);
        this.#fitChunk(ta);
        this.#refreshLatin1Chunk(ta);
        this.#refreshAddressChunks();
    };

    #resetLatin1(): void {
        this.#latin1Parts = [];
        this.#latin1AlignedParts = [];
        this.#latin1Els = [];
        this.#latin1OriginEnd = 0;
        this.#selFrom = -1;
        this.#selTo = -1;
        this.#latin1?.replaceChildren();
    }

    #appendLatin1Slice(bytes: Uint8Array, start: number, end: number): void {
        if (end <= start || end <= this.#latin1OriginEnd) return;
        const lo = Math.max(start, this.#latin1OriginEnd);
        const decoded = bytesToTextRowsSlice(bytes, lo, end, this.#columns, this.#encoding);
        this.#latin1Parts.push(decoded.text);
        this.#latin1AlignedParts.push(decoded.aligned);
        this.#latin1OriginEnd = end;
        if (!this.#latin1 || !this.hasAttribute("data-latin1")) return;
        const span = this.#latin1Span(decoded.text);
        this.#latin1Els.push(span);
        this.#latin1.append(span);
        this.#alignPairHeight(this.#latin1Els.length - 1);
    }

    #latin1Span(text: string): HTMLSpanElement {
        const span = document.createElement("span");
        span.className = "cw-hex-editor__latin1-chunk";
        span.textContent = text;
        return span;
    }

    #refreshLatin1Chunk(ta: HTMLTextAreaElement): void {
        if (!this.hasAttribute("data-latin1") || !this.#latin1) return;
        const idx = this.#chunks.indexOf(ta);
        if (idx < 0) return;
        if (idx >= this.#latin1Parts.length) return;
        const decoded = bytesFromHex(ta.value);
        const next = bytesToTextRowsSlice(decoded, 0, decoded.length, this.#columns, this.#encoding);
        this.#latin1Parts[idx] = next.text;
        this.#latin1AlignedParts[idx] = next.aligned;
        this.#selFrom = -1;
        this.#selTo = -1;
        this.#renderLatin1Plain();
    }

    #rerenderTextFromChunks(): void {
        const scrollTop = this.#scroll?.scrollTop ?? 0;
        this.#resetLatin1();
        for (const ta of this.#chunks) {
            const decoded = bytesFromHex(ta.value);
            const next = bytesToTextRowsSlice(decoded, 0, decoded.length, this.#columns, this.#encoding);
            this.#latin1Parts.push(next.text);
            this.#latin1AlignedParts.push(next.aligned);
            this.#latin1OriginEnd += decoded.length;
        }
        if (this.hasAttribute("data-latin1")) {
            this.#renderLatin1Plain();
        } else {
            this.#latin1?.replaceChildren();
            this.#latin1Els = [];
        }
        this.#syncLatin1Sel();
        if (this.#scroll) this.#scroll.scrollTop = scrollTop;
        this.#syncPanelsFromHex();
    }

    async #catchUpLatin1(): Promise<void> {
        if (!this.hasAttribute("data-latin1")) return;
        const bytes = this.#dirty ? this.#bytesFromChunksAndTail() : this.#srcBytes;
        const end = this.#loading && !this.#dirty ? this.#paintedOriginEnd : bytes.length;
        while (this.#latin1OriginEnd < end) {
            const start = this.#latin1OriginEnd;
            const next = Math.min(start + (start === 0 ? HEX_PAINT_FIRST_BYTES : HEX_PAINT_CHUNK_BYTES), end);
            this.#appendLatin1Slice(bytes, start, next);
            if (next < end) await yieldToMain();
        }
        this.#alignPairHeights();
        this.#syncPanelsFromHex();
    }

    #renderLatin1Plain(): void {
        const pre = this.#latin1;
        if (!pre) return;
        pre.replaceChildren();
        this.#latin1Els = [];
        for (const part of this.#latin1Parts) {
            const span = this.#latin1Span(part);
            this.#latin1Els.push(span);
            pre.append(span);
        }
        this.#alignPairHeights();
        this.#syncScrollFromHex();
    }

    #onHexSelection = (): void => {
        if (!this.hasAttribute("data-latin1")) return;
        const active = this.shadowRoot?.activeElement ?? document.activeElement;
        if (active !== this && !(active instanceof HTMLTextAreaElement && this.#chunks.includes(active))) return;
        this.#syncLatin1Sel();
    };

    #clearLatin1Selection(): void {
        if (this.#selFrom === -1 && this.#selTo === -1) return;
        this.#selFrom = -1;
        this.#selTo = -1;
        this.#renderLatin1Plain();
    }

    #syncLatin1Sel(): void {
        const ta = this.#activeChunk();
        const pre = this.#latin1;
        if (!ta || !pre || !this.hasAttribute("data-latin1")) return;
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? start;
        if (start === end) {
            this.#clearLatin1Selection();
            return;
        }
        if (!this.#latin1AlignedParts.every(Boolean)) {
            this.#clearLatin1Selection();
            return;
        }
        const local = hexSelectionToByteRange(ta.value, start, end);
        const base = this.#bytesBefore(ta);
        const from = byteToRowDisplayIndex(base + local.from, this.#columns);
        const to = byteToRowDisplayIndex(base + local.to, this.#columns);
        const total = this.#latin1Parts.reduce((n, part) => n + part.length, 0);
        const lo = Math.max(0, Math.min(from, total));
        const hi = Math.max(lo, Math.min(to, total));
        if (lo === this.#selFrom && hi === this.#selTo) return;
        this.#selFrom = lo;
        this.#selTo = hi;
        pre.replaceChildren();
        this.#latin1Els = [];
        let pos = 0;
        for (const part of this.#latin1Parts) {
            const wrap = this.#latin1Span("");
            wrap.replaceChildren();
            const a = pos;
            const b = pos + part.length;
            if (hi <= a || lo >= b) {
                wrap.textContent = part;
            } else {
                const s0 = Math.max(0, lo - a);
                const s1 = Math.min(part.length, hi - a);
                if (s0 > 0) wrap.append(part.slice(0, s0));
                const mark = document.createElement("mark");
                mark.className = "cw-hex-editor__latin1-sel";
                mark.textContent = part.slice(s0, s1);
                wrap.append(mark);
                if (s1 < part.length) wrap.append(part.slice(s1));
            }
            this.#latin1Els.push(wrap);
            pre.append(wrap);
            pos = b;
        }
        this.#alignPairHeights();
        this.#syncScrollFromHex();
    }

    #setLatin1Open(open: boolean): void {
        this.toggleAttribute("data-latin1", open);
        this.#syncControls();
        if (open) {
            void this.#catchUpLatin1().then(() => {
                this.#renderLatin1Plain();
                this.#syncLatin1Sel();
                this.#alignPairHeights();
                this.#syncPanelsFromHex();
            });
        }
        this.#syncPanelsFromHex();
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

    #fitChunk(ta: HTMLTextAreaElement): void {
        ta.style.height = "auto";
        ta.style.height = `${Math.max(ta.scrollHeight, 0)}px`;
    }

    #fitAll = (): void => {
        for (const ta of this.#chunks) this.#fitChunk(ta);
        this.#alignPairHeights();
        this.#syncPanelsFromHex();
    };

    #alignPairHeight(index: number): void {
        const ta = this.#chunks[index];
        if (!ta) return;
        const h = Math.max(ta.offsetHeight, 0);
        if (!h) return;
        const lat = this.#latin1Els[index];
        if (lat) lat.style.minHeight = `${h}px`;
        const addr = this.#addressEls[index];
        if (addr) addr.style.minHeight = `${h}px`;
    }

    #alignPairHeights(): void {
        const n = Math.max(this.#chunks.length, this.#latin1Els.length, this.#addressEls.length);
        for (let i = 0; i < n; i++) this.#alignPairHeight(i);
    }

    #copyScroll(from: HTMLElement, to: HTMLElement): void {
        to.scrollTop = from.scrollTop;
        to.scrollLeft = from.scrollLeft;
    }

    #syncHeadScroll(): void {
        const hex = this.#scroll;
        if (!hex || !this.#headColsInner) return;
        this.#headColsInner.style.transform = `translateX(${-hex.scrollLeft}px)`;
    }

    #syncAddressesScroll(): void {
        const hex = this.#scroll;
        const addr = this.#addresses;
        if (!hex || !addr) return;
        if (addr.scrollTop !== hex.scrollTop) addr.scrollTop = hex.scrollTop;
    }

    #syncScrollFromHex(): void {
        const hex = this.#scroll;
        const lat = this.#latin1;
        this.#syncAddressesScroll();
        this.#syncHeadScroll();
        if (!hex || !lat || !this.hasAttribute("data-latin1") || this.#syncingScroll) return;
        this.#syncingScroll = true;
        this.#copyScroll(hex, lat);
        this.#syncingScroll = false;
    }

    #syncPanelsFromHex(): void {
        this.#syncAddressesScroll();
        this.#syncHeadScroll();
        const hex = this.#scroll;
        const lat = this.#latin1;
        if (!hex || !lat || !this.hasAttribute("data-latin1") || this.#syncingScroll) return;
        this.#syncingScroll = true;
        this.#copyScroll(hex, lat);
        this.#syncingScroll = false;
    }

    #onHexScroll = (): void => {
        this.#syncPanelsFromHex();
    };

    #onLatin1Scroll = (): void => {
        const hex = this.#scroll;
        const lat = this.#latin1;
        if (this.#syncingScroll || !hex || !lat) return;
        this.#syncingScroll = true;
        hex.scrollTop = lat.scrollTop;
        if (hex.scrollLeft !== lat.scrollLeft) hex.scrollLeft = lat.scrollLeft;
        this.#syncingScroll = false;
        this.#syncPanelsFromHex();
    };

    #bindChunk(ta: HTMLTextAreaElement): void {
        ta.className = "cw-hex-editor__input";
        ta.spellcheck = false;
        ta.setAttribute("autocapitalize", "off");
        ta.setAttribute("autocorrect", "off");
        ta.setAttribute("autocomplete", "off");
        ta.setAttribute("wrap", "off");
        ta.addEventListener("beforeinput", this.#onBeforeInput);
        ta.addEventListener("paste", this.#onPaste);
        ta.addEventListener("dragover", (e) => e.preventDefault());
        ta.addEventListener("drop", (e) => {
            e.preventDefault();
            const data = sanitizeHexDraft(e.dataTransfer?.getData("text") || "");
            if (data) this.#insertSanitized(data, ta);
        });
        ta.addEventListener("input", () => {
            if (this.#painting) return;
            this.#dirty = true;
            this.#rewriteLive(ta);
        });
        ta.addEventListener("blur", this.#onBlur);
        ta.addEventListener("select", () => this.#syncLatin1Sel());
        ta.addEventListener("keyup", this.#onHexSelection);
        ta.addEventListener("pointerup", () => this.#syncLatin1Sel());
    }

    #addChunk(text: string, startByte = 0): HTMLTextAreaElement {
        const ta = document.createElement("textarea");
        this.#bindChunk(ta);
        ta.value = text;
        this.#stampChunk(ta);
        this.#scroll?.append(ta);
        this.#chunks.push(ta);
        const byteCount = Number(ta.dataset.bytes || 0) || 0;
        this.#appendAddressChunk(startByte, byteCount);
        this.#fitChunk(ta);
        return ta;
    }

    #clearChunks(): void {
        if (this.#scroll) this.#scroll.replaceChildren();
        if (this.#addresses) this.#addresses.replaceChildren();
        this.#chunks = [];
        this.#addressEls = [];
        if (this.#addressRefreshRaf) {
            cancelAnimationFrame(this.#addressRefreshRaf);
            this.#addressRefreshRaf = 0;
        }
    }

    #replaceChunks(texts: string[]): void {
        this.#clearChunks();
        const parts = texts.length ? texts : [""];
        let start = 0;
        for (const text of parts) {
            const ta = this.#addChunk(text, start);
            start += Number(ta.dataset.bytes || 0) || 0;
        }
    }

    async #paintHex(bytes: Uint8Array): Promise<void> {
        const gen = ++this.#paintGen;
        this.#ensureTree();
        this.#loading = true;
        this.toggleAttribute("data-loading", true);
        this.setAttribute("aria-busy", "true");
        this.#addrDigits = addressDigitsForLength(bytes.length);
        if (this.#headColsInner) this.#headColsInner.textContent = hexColumnHeader(this.#columns);
        this.#resetLatin1();
        this.#paintedOriginEnd = 0;
        this.#clearChunks();

        if (!bytes.length) {
            this.#addChunk("", 0);
            this.#finishPaint(gen);
            return;
        }

        const cols = this.#columns;
        const firstTarget = Math.max(cols, Math.floor(HEX_PAINT_FIRST_BYTES / cols) * cols);
        const chunkTarget = Math.max(cols, Math.floor(HEX_PAINT_CHUNK_BYTES / cols) * cols);
        const syncAll = bytes.length <= HEX_PAINT_SYNC_MAX_BYTES;
        const paintSlice = (start: number, end: number): void => {
            this.#addChunk(bytesToHexRowsSlice(bytes, start, end, cols), start);
            this.#paintedOriginEnd = end;
            if (this.hasAttribute("data-latin1")) this.#appendLatin1Slice(bytes, start, end);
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
        this.#fitAll();
        const pending = this.#pendingScrollRestore;
        if (pending) {
            this.#pendingScrollRestore = null;
            if (this.#scroll) {
                this.#scroll.scrollTop = pending.top;
                this.#scroll.scrollLeft = pending.left;
            }
            this.#syncPanelsFromHex();
        }
    }

    #ensureTree(): HTMLTextAreaElement {
        this.toggleAttribute("data-hex-target", true);
        this.classList.add("markdown-viewer-hex");
        if (!this.hasAttribute("aria-label")) this.setAttribute("aria-label", "Hex content");

        const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
        if (!this.#scroll || !shadow.contains(this.#scroll)) {
            this.#scrollGuard?.unbind();
            this.#scrollGuard = null;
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
            headColsInner.textContent = hexColumnHeader(this.#columns);
            headCols.append(headColsInner);
            const headAscii = document.createElement("div");
            headAscii.className = "cw-hex-editor__head-ascii";
            headAscii.textContent = "ASCII";
            head.append(headAddr, headCols, headAscii);

            const addresses = document.createElement("pre");
            addresses.className = "cw-hex-editor__addresses";
            addresses.setAttribute("aria-hidden", "true");

            const scroll = document.createElement("div");
            scroll.className = "cw-hex-editor__scroll";
            scroll.setAttribute("data-ime-scroll-guard", "");
            const latin1 = document.createElement("pre");
            latin1.className = "cw-hex-editor__latin1";
            latin1.setAttribute("data-ime-scroll-guard", "");
            latin1.setAttribute("aria-label", "Text preview");
            scroll.addEventListener("scroll", this.#onHexScroll, { passive: true });
            latin1.addEventListener("scroll", this.#onLatin1Scroll, { passive: true });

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

            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "cw-hex-editor__toggle";
            toggle.setAttribute("aria-expanded", "false");
            toggle.setAttribute("aria-label", "ASCII preview");
            toggle.title = "Show ASCII preview";
            toggle.textContent = "ASCII off";
            toggle.addEventListener("click", this.#toggleLatin1);

            bar.append(colsLabel, encLabel, toggle);
            wrap.append(head, addresses, scroll, latin1, bar);
            shadow.replaceChildren(style, wrap);

            this.#addresses = addresses;
            this.#headColsInner = headColsInner;
            this.#scroll = scroll;
            this.#latin1 = latin1;
            this.#toggle = toggle;
            this.#columnsSelect = colsSelect;
            this.#encodingSelect = encSelect;
            this.#chunks = [];
            this.#addressEls = [];
            if (isWideHexViewport()) this.setAttribute("data-latin1", "");
            this.#syncControls();
            this.#addChunk("", 0);
            if (typeof ResizeObserver === "function") {
                this.#resize = new ResizeObserver(this.#fitAll);
                this.#resize.observe(scroll);
            }
        }
        return this.#chunks[0]!;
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
