/*
 * Filename: widgets.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/widgets.ts
 * Change date and time: 18.52.00_03.09.2026
 * Reason for changes: Heal widget action/span; reuse clock/search nodes across CRX remounts.
 * FIND:speed-dial-widgets
 */

import {
    canUseNativeOpenUri,
    defaultWidgetSpan,
    getItemSpan,
    getSpeedDialMeta,
    markSpeedDialUserEditBeforeHydrate,
    persistSpeedDialItems,
    persistSpeedDialMeta,
    resolveSpeedDialIconUrl,
    setItemSpan,
    speedDialItems,
    type SpeedDialItem
} from "./launcher-state";
import {
    logicalToVisualSpan,
    normalizeOrient,
    normalizeSpan,
    visualCellToLogicalOrigin,
    visualLayout,
    type GridCell,
    type GridSpan
} from "./layout";
import { isTilesLocked } from "./tiles-lock";
import { getSpeedDialViewOpener } from "./view-opener";
import { getLauncherBridgeForSpeedDial } from "./action-registry";
import { closeDialogWithMotion, startDialogEnter } from "fl-ui/containers/motion";
import { registerModalDialogBack } from "fl-ui/containers/modal/modal-back";

export type SpeedDialWidgetKind = "clock" | "search" | "android";

export type AndroidWidgetProvider = {
    provider: string;
    packageName: string;
    className?: string;
    label: string;
    spanCols: number;
    spanRows: number;
    preview?: string;
};

export type AndroidWidgetBindResult = AndroidWidgetProvider & { widgetId: number };

export type AndroidWidgetBox = {
    widgetId: number;
    x: number;
    y: number;
    w: number;
    h: number;
    dpr?: number;
    /** Native overlay allowed above WebView; false parks the view GONE under DOM layers. */
    visible?: boolean;
    /** Native widget consumes touches; false passes tap/drag to the WebView tile. */
    interactive?: boolean;
};

export type AndroidWidgetBridge = {
    widgetList: (query?: string) => Promise<AndroidWidgetProvider[]>;
    widgetBind: (provider: string) => Promise<AndroidWidgetBindResult | null>;
    widgetAttach: (box: AndroidWidgetBox) => Promise<boolean>;
    widgetLayout?: (box: AndroidWidgetBox) => Promise<boolean>;
    widgetDetach?: (widgetId: number) => Promise<boolean>;
    widgetDelete?: (widgetId: number) => Promise<boolean>;
    widgetHideAll?: () => Promise<boolean>;
    widgetSnapshot?: (widgetId: number, w: number, h: number, dpr?: number) => Promise<string>;
    widgetConfigure?: (widgetId: number) => Promise<boolean>;
};

export type WidgetPickResult =
    | { kind: "clock" | "search" }
    | { kind: "android"; bound: AndroidWidgetBindResult };

export type AndroidWidgetClickAction = "native" | "none";

export const ANDROID_WIDGET_CLICK_ACTION_OPTIONS: Array<{
    value: AndroidWidgetClickAction;
    label: string;
}> = [
    { value: "native", label: "Native widget (default)" },
    { value: "none", label: "Do nothing (drag tile)" }
];

export const normalizeAndroidWidgetClickAction = (raw: unknown): AndroidWidgetClickAction => {
    const v = String(raw || "")
        .trim()
        .toLowerCase();
    if (v === "none" || v === "nothing" || v === "off" || v === "disabled") return "none";
    return "native";
};

export const isAndroidWidgetInteractive = (item?: SpeedDialItem | null): boolean => {
    if (!item?.id) return true;
    return normalizeAndroidWidgetClickAction(getSpeedDialMeta(item.id)?.androidWidgetClickAction) === "native";
};

/** Secondary Action run by the DOM tile when native widget taps pass through. */
export const getAndroidWidgetSecondaryAction = (item?: SpeedDialItem | null): string => {
    if (!item?.id) return "";
    const value = String(getSpeedDialMeta(item.id)?.widgetAction || "")
        .trim()
        .toLowerCase();
    return value && value !== "widget" ? value : "";
};

/** Widget kinds whose own click handling is disabled ("Do nothing") can run a tile Action. */
export const getWidgetSecondaryAction = (item?: SpeedDialItem | null): string => {
    if (!item?.id) return "";
    const kind = getSpeedDialWidgetKind(item);
    if (!kind) return "";
    if (kind === "android") {
        return isAndroidWidgetInteractive(item) ? "" : getAndroidWidgetSecondaryAction(item);
    }
    if (kind === "clock") {
        const clockAction = normalizeWidgetClockAction(getSpeedDialMeta(item.id)?.clockAction);
        return clockAction === "none" ? getAndroidWidgetSecondaryAction(item) : "";
    }
    return "";
};

export type WidgetClockAction = "calendar" | "none";

export const WIDGET_CLOCK_ACTION_OPTIONS: Array<{ value: WidgetClockAction; label: string }> = [
    { value: "calendar", label: "Open calendar" },
    { value: "none", label: "Do nothing" }
];

export const normalizeWidgetClockAction = (raw: unknown): WidgetClockAction => {
    const v = String(raw || "")
        .trim()
        .toLowerCase();
    if (v === "none" || v === "nothing" || v === "off" || v === "disabled") return "none";
    return "calendar";
};

export type WidgetSearchEngine =
    | "google"
    | "duckduckgo"
    | "bing"
    | "yandex"
    | "brave"
    | "wikipedia"
    | "custom";

export const DEFAULT_WIDGET_SEARCH_ENGINE: WidgetSearchEngine = "google";

export const WIDGET_SEARCH_ENGINE_OPTIONS: Array<{ value: WidgetSearchEngine; label: string }> = [
    { value: "google", label: "Google" },
    { value: "duckduckgo", label: "DuckDuckGo" },
    { value: "bing", label: "Bing" },
    { value: "yandex", label: "Yandex" },
    { value: "brave", label: "Brave Search" },
    { value: "wikipedia", label: "Wikipedia" },
    { value: "custom", label: "Custom URL…" }
];

const WIDGET_SEARCH_ENGINE_TEMPLATES: Record<Exclude<WidgetSearchEngine, "custom">, string> = {
    google: "https://www.google.com/search?q=%s",
    duckduckgo: "https://duckduckgo.com/?q=%s",
    bing: "https://www.bing.com/search?q=%s",
    yandex: "https://yandex.com/search/?text=%s",
    brave: "https://search.brave.com/search?q=%s",
    wikipedia: "https://en.wikipedia.org/w/index.php?search=%s"
};

export const normalizeWidgetSearchEngine = (
    raw: unknown,
    fallback: WidgetSearchEngine = DEFAULT_WIDGET_SEARCH_ENGINE
): WidgetSearchEngine => {
    const v = String(raw || "")
        .trim()
        .toLowerCase();
    if (v === "google" || v === "g") return "google";
    if (v === "duckduckgo" || v === "duck" || v === "ddg") return "duckduckgo";
    if (v === "bing" || v === "msn") return "bing";
    if (v === "yandex" || v === "ya") return "yandex";
    if (v === "brave" || v === "brave-search") return "brave";
    if (v === "wikipedia" || v === "wiki") return "wikipedia";
    if (v === "custom" || v === "url" || v === "template") return "custom";
    return fallback;
};

/** Resolve engine/custom URL → URL template. Empty legacy searchUrl keeps Google default. */
export const resolveWidgetSearchTemplate = (engine?: unknown, customUrl?: unknown): string => {
    const custom = String(customUrl || "").trim();
    const rawEngine = String(engine || "")
        .trim()
        .toLowerCase();
    if (!rawEngine) return custom || WIDGET_SEARCH_ENGINE_TEMPLATES.google;
    const normalized = normalizeWidgetSearchEngine(rawEngine, custom ? "custom" : DEFAULT_WIDGET_SEARCH_ENGINE);
    if (normalized === "custom") return custom || WIDGET_SEARCH_ENGINE_TEMPLATES.google;
    return WIDGET_SEARCH_ENGINE_TEMPLATES[normalized];
};

const ANDROID_BRIDGE_SLOT = "__CWSP_SD_ANDROID_WIDGET_BRIDGE_V1__";

const androidBridgeSlot = (): {
    get: () => AndroidWidgetBridge | null;
    set: (api: AndroidWidgetBridge | null) => void;
} => {
    const g = globalThis as Record<string, AndroidWidgetBridge | null | undefined>;
    return {
        get: () => g[ANDROID_BRIDGE_SLOT] ?? null,
        set: (api) => {
            g[ANDROID_BRIDGE_SLOT] = api;
        }
    };
};

export const setAndroidWidgetBridge = (api: AndroidWidgetBridge | null): void => {
    androidBridgeSlot().set(api);
};

export const hasAndroidWidgetBridge = (): boolean => {
    if (androidBridgeSlot().get()) return true;
    try {
        const c = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
        return typeof c?.isNativePlatform === "function" && c.isNativePlatform();
    } catch {
        return false;
    }
};

/** Lazy fallback for Capacitor entries that did not call {@link setAndroidWidgetBridge}. */
const resolveAndroidWidgetBridge = async (): Promise<AndroidWidgetBridge | null> => {
    const slot = androidBridgeSlot();
    const current = slot.get();
    if (current) return current;
    try {
        /* @ts-ignore — host alias resolved by shell Vite/tsconfig, absent in fl.ui standalone. */
        const mod = (await import("com/routing/native/launcher-bridge")) as Partial<AndroidWidgetBridge>;
        if (
            typeof mod.widgetList === "function" &&
            typeof mod.widgetBind === "function" &&
            typeof mod.widgetAttach === "function"
        ) {
            const bridge: AndroidWidgetBridge = {
                widgetList: mod.widgetList,
                widgetBind: mod.widgetBind,
                widgetAttach: mod.widgetAttach,
                widgetLayout: mod.widgetLayout,
                widgetDetach: mod.widgetDetach,
                widgetDelete: mod.widgetDelete,
                widgetHideAll: mod.widgetHideAll,
                widgetSnapshot: mod.widgetSnapshot
            };
            slot.set(bridge);
            return bridge;
        }
    } catch {
        /* not a Capacitor host / no launcher-bridge alias */
    }
    return null;
};

const VALID_WIDGET_KINDS = new Set<SpeedDialWidgetKind>(["clock", "search", "android"]);

const asWidgetKind = (value: unknown): SpeedDialWidgetKind | "" => {
    const kind = String(value || "").toLowerCase();
    return VALID_WIDGET_KINDS.has(kind as SpeedDialWidgetKind) ? (kind as SpeedDialWidgetKind) : "";
};

/** True when the tile is a widget — `item.action` wins over a stale `meta.action`. */
export const isSpeedDialWidgetItem = (item?: SpeedDialItem | null): boolean => {
    if (!item?.id) return false;
    const meta = getSpeedDialMeta(item.id);
    const itemAction = String(item.action || "").toLowerCase();
    const metaAction = String(meta?.action || "").toLowerCase();
    if (itemAction === "widget" || metaAction === "widget") return true;
    const kind = asWidgetKind(meta?.widgetKind);
    /* WHY: Properties stamped `widgetKind: clock` on shortcuts — clock alone is not proof. */
    return kind === "search" || kind === "android";
};

export const getSpeedDialWidgetKind = (item: SpeedDialItem): SpeedDialWidgetKind | "" => {
    if (!isSpeedDialWidgetItem(item)) return "";
    const meta = getSpeedDialMeta(item.id);
    return asWidgetKind(meta?.widgetKind) || "clock";
};

/** Properties used to stamp `widgetKind: clock` on every save — drop that on shortcuts. */
export const stripStaleWidgetMetaFromShortcuts = (): boolean => {
    let metaChanged = false;
    let itemsChanged = false;
    for (const item of speedDialItems || []) {
        if (!item?.id) continue;
        const meta = getSpeedDialMeta(item.id);
        if (!meta) continue;
        if (isSpeedDialWidgetItem(item)) {
            if (String(item.action || "").toLowerCase() !== "widget") {
                item.action = "widget";
                itemsChanged = true;
            }
            if (String(meta.action || "").toLowerCase() !== "widget") {
                meta.action = "widget";
                metaChanged = true;
            }
            if (!asWidgetKind(meta.widgetKind)) {
                meta.widgetKind = "clock";
                metaChanged = true;
            }
            continue;
        }
        const stampedKind = asWidgetKind(meta.widgetKind);
        if (stampedKind) {
            const [dc, dr] = defaultWidgetSpan(stampedKind);
            delete meta.widgetKind;
            metaChanged = true;
            const cols = Number(meta.spanCols);
            const rows = Number(meta.spanRows);
            /* WHY: only unwind the Properties default span — do not smash user 2×N icon tiles. */
            if (cols === dc && rows === dr) {
                meta.spanCols = 1;
                meta.spanRows = 1;
            }
        }
    }
    if (itemsChanged) persistSpeedDialItems();
    if (metaChanged) persistSpeedDialMeta();
    return metaChanged || itemsChanged;
};

export const getAndroidWidgetId = (item: SpeedDialItem): number => {
    const meta = getSpeedDialMeta(item.id) as { androidWidgetId?: unknown } | null;
    return Math.max(0, Number(meta?.androidWidgetId) || 0);
};

const pad = (n: number): string => String(n).padStart(2, "0");

export const formatWidgetClock = (
    now = new Date(),
    format: string = "24h"
): { time: string; date: string } => {
    const use12 = String(format || "").toLowerCase() === "12h";
    let hours = now.getHours();
    const minutes = pad(now.getMinutes());
    let suffix = "";
    if (use12) {
        suffix = hours >= 12 ? " PM" : " AM";
        hours = hours % 12 || 12;
    }
    const time = `${use12 ? String(hours) : pad(hours)}:${minutes}${suffix}`;
    const date = now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    return { time, date };
};

const openSearchHrefInBrowser = (href: string): boolean => {
    if (typeof window === "undefined") return false;
    try {
        const opened = window.open(href, "_blank");
        if (opened) {
            try {
                opened.opener = null;
            } catch {
                /* ignore */
            }
            return true;
        }
    } catch {
        /* popup blocked */
    }
    /* WHY: popup-blocked browser/PWA still has to reach results instead of silently doing nothing. */
    try {
        window.location.assign(href);
        return true;
    } catch {
        return false;
    }
};

const openWidgetSearchHref = (href: string): void => {
    if (canUseNativeOpenUri()) {
        void (async () => {
            try {
                const bridge = await getLauncherBridgeForSpeedDial();
                if (bridge?.launcherOpenUri) {
                    /* WHY: Capacitor WebView window.open(_blank) is a no-op — open the browser natively. */
                    const opened = await bridge.launcherOpenUri(href, {
                        chooser: false,
                        title: "Search"
                    });
                    if (opened) return;
                }
            } catch {
                /* fall through to browser navigation */
            }
            openSearchHrefInBrowser(href);
        })();
        return;
    }
    openSearchHrefInBrowser(href);
};

export const runWidgetSearch = (
    query: string,
    template?: string,
    engine?: string
): void => {
    const q = String(query || "").trim();
    if (!q) return;
    const raw =
        engine != null && String(engine).trim()
            ? resolveWidgetSearchTemplate(engine, template)
            : String(template || "").trim() || WIDGET_SEARCH_ENGINE_TEMPLATES.google;
    const href = raw.includes("%s")
        ? raw.replace("%s", encodeURIComponent(q))
        : `${raw}${raw.includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}`;
    openWidgetSearchHref(href);
};

const WIDGET_RESIZE_ANCHORS = ["nw", "ne", "sw", "se"] as const;
type WidgetResizeAnchor = (typeof WIDGET_RESIZE_ANCHORS)[number];

const WIDGET_RESIZE_LABEL: Record<WidgetResizeAnchor, string> = {
    nw: "top left",
    ne: "top right",
    sw: "bottom left",
    se: "bottom right"
};

const ensureWidgetChrome = (el: HTMLElement): void => {
    /* WHY: desktop/CRX need a dedicated grab strip — clock text and search input are poor hit targets. */
    let chrome = el.querySelector<HTMLElement>(".sd-widget-chrome");
    if (!chrome) {
        chrome = document.createElement("div");
        chrome.className = "sd-widget-chrome";
        el.append(chrome);
    }
    chrome.title = "Drag to move widget";
    chrome.setAttribute("data-widget-drag-handle", "top");
    el.querySelectorAll<HTMLElement>(".sd-widget-resize:not([data-anchor])").forEach((node) => node.remove());
    for (const anchor of WIDGET_RESIZE_ANCHORS) {
        if (el.querySelector(`.sd-widget-resize[data-anchor="${anchor}"]`)) continue;
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "sd-widget-resize";
        handle.dataset.anchor = anchor;
        handle.title = `Resize widget (${WIDGET_RESIZE_LABEL[anchor]})`;
        handle.setAttribute("aria-label", `Resize widget (${WIDGET_RESIZE_LABEL[anchor]})`);
        handle.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        el.append(handle);
    }
};

type CachedWidgetNode = { kind: SpeedDialWidgetKind; node: HTMLElement; stop?: () => void };

const widgetNodeCache = (): Map<string, CachedWidgetNode> => {
    const g = globalThis as Record<string, Map<string, CachedWidgetNode> | undefined>;
    if (!(g.__CWSP_SD_WIDGET_NODES_V1__ instanceof Map)) {
        g.__CWSP_SD_WIDGET_NODES_V1__ = new Map();
    }
    return g.__CWSP_SD_WIDGET_NODES_V1__;
};

type CachedWidgetHost = { kind: SpeedDialWidgetKind; host: HTMLElement };

const widgetHostCache = (): Map<string, CachedWidgetHost> => {
    const g = globalThis as Record<string, Map<string, CachedWidgetHost> | undefined>;
    if (!(g.__CWSP_SD_WIDGET_HOSTS_V1__ instanceof Map)) {
        g.__CWSP_SD_WIDGET_HOSTS_V1__ = new Map();
    }
    return g.__CWSP_SD_WIDGET_HOSTS_V1__;
};

export const disposeWidgetNode = (id?: string | null): void => {
    const key = String(id || "").trim();
    if (!key) return;
    const prev = widgetNodeCache().get(key);
    prev?.stop?.();
    widgetNodeCache().delete(key);
    widgetHostCache().delete(key);
};

/** Reuse a disconnected host only — never steal a node still in a live Mapped grid. */
export const reuseWidgetHost = (
    id: string,
    kind: SpeedDialWidgetKind
): HTMLElement | null => {
    const prev = widgetHostCache().get(id);
    if (!prev || prev.kind !== kind) return null;
    if (prev.host.isConnected) return null;
    return prev.host;
};

export const rememberWidgetHost = (
    id: string,
    kind: SpeedDialWidgetKind,
    host: HTMLElement
): void => {
    if (!id || !(host instanceof HTMLElement)) return;
    widgetHostCache().set(id, { kind, host });
};

export const createClockWidgetNode = (item?: SpeedDialItem): HTMLElement => {
    const el = document.createElement("div");
    el.className = "sd-widget sd-widget--clock";
    el.setAttribute("data-widget", "clock");
    const time = document.createElement("div");
    time.className = "sd-widget__time";
    const date = document.createElement("div");
    date.className = "sd-widget__date";
    const paint = (): void => {
        const format = String(getSpeedDialMeta(item?.id)?.clockFormat || "24h");
        const now = formatWidgetClock(new Date(), format);
        time.textContent = now.time;
        date.textContent = now.date;
    };
    paint();
    /* WHY: 15s ticks freeze the minute (status bar 18:09 vs widget 18:00). */
    const timer = window.setInterval(paint, 1_000);
    el.append(time, date);
    el.addEventListener("click", (ev) => {
        const action = normalizeWidgetClockAction(getSpeedDialMeta(item?.id)?.clockAction);
        if (action === "none") {
            ev.preventDefault();
            /* Let the tile host run a configured secondary Action when clock click is disabled. */
            return;
        }
        const opener = getSpeedDialViewOpener();
        if (typeof opener !== "function") return;
        ev.preventDefault();
        ev.stopPropagation();
        opener("calendar", {});
    });
    const stop = (): void => clearInterval(timer);
    (el as HTMLElement & { __cwspClockStop?: () => void }).__cwspClockStop = stop;
    return el;
};

export const DEFAULT_WIDGET_SEARCH_ENTER_KEY_HINT = "search";
export const WIDGET_SEARCH_ENTER_KEY_HINT_OPTIONS: Array<[string, string]> = [
    ["", "Auto (browser default)"],
    ["search", "Search"],
    ["go", "Go"],
    ["enter", "Enter"],
    ["done", "Done"],
    ["next", "Next"],
    ["previous", "Previous"],
    ["send", "Send"]
];
const VALID_WIDGET_ENTER_KEY_HINTS = new Set(["search", "go", "enter", "done", "next", "previous", "send"]);
export const normalizeWidgetSearchEnterKeyHint = (raw: unknown): string => {
    if (raw === undefined || raw === null) return DEFAULT_WIDGET_SEARCH_ENTER_KEY_HINT;
    const v = String(raw).trim().toLowerCase();
    if (!v || v === "auto" || v === "default") return "";
    return VALID_WIDGET_ENTER_KEY_HINTS.has(v) ? v : DEFAULT_WIDGET_SEARCH_ENTER_KEY_HINT;
};

export const createSearchWidgetNode = (item?: SpeedDialItem): HTMLElement => {
    const el = document.createElement("form");
    el.className = "sd-widget sd-widget--search";
    el.setAttribute("data-widget", "search");
    const input = document.createElement("input");
    input.type = "search";
    input.className = "sd-widget__search";
    input.placeholder = "Search";
    input.autocomplete = "off";
    input.setAttribute("aria-label", "Search");
    const applyEnterKeyHint = (): void => {
        const hint = normalizeWidgetSearchEnterKeyHint(getSpeedDialMeta(item?.id)?.searchEnterKeyHint);
        if (hint) {
            input.setAttribute("enterkeyhint", hint);
            try {
                (input as HTMLInputElement & { enterKeyHint?: string }).enterKeyHint = hint;
            } catch {
                /* older WebView */
            }
        } else {
            try {
                (input as HTMLInputElement & { enterKeyHint?: string }).enterKeyHint = "";
            } catch {
                /* older WebView */
            }
            input.removeAttribute("enterkeyhint");
        }
    };
    applyEnterKeyHint();
    input.addEventListener("pointerdown", (ev) => {
        applyEnterKeyHint();
        ev.stopPropagation();
    });
    input.addEventListener("focus", applyEnterKeyHint);
    const submitSearch = (): void => {
        const meta = getSpeedDialMeta(item?.id);
        runWidgetSearch(
            input.value,
            String(meta?.searchUrl || ""),
            String(meta?.searchEngine || "")
        );
    };
    input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" || ev.isComposing) return;
        /* WHY: Capacitor/mobile IME search actions can deliver Enter without implicit form submission. */
        ev.preventDefault();
        ev.stopPropagation();
        submitSearch();
    });
    el.addEventListener("submit", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        submitSearch();
    });
    /* WHY: only the field eats the pointer — the tile must stay draggable. */
    el.append(input);
    return el;
};

type AndroidPreviewCanvas = HTMLCanvasElement & {
    __cwspPreviewSource?: CanvasImageSource | null;
    __cwspPaintPreview?: (source?: CanvasImageSource | null) => void;
};

type AndroidSnapshotCacheEntry = { dataUrl: string; at: number };

const androidSnapshotCache = (): Map<string, AndroidSnapshotCacheEntry> => {
    const g = globalThis as Record<string, Map<string, AndroidSnapshotCacheEntry> | undefined>;
    if (!(g.__CWSP_SD_ANDROID_SNAPSHOTS_V1__ instanceof Map)) {
        g.__CWSP_SD_ANDROID_SNAPSHOTS_V1__ = new Map();
    }
    return g.__CWSP_SD_ANDROID_SNAPSHOTS_V1__;
};

const androidSnapshotPending = (): Set<string> => {
    const g = globalThis as Record<string, Set<string> | undefined>;
    if (!(g.__CWSP_SD_ANDROID_SNAPSHOTS_PENDING_V1__ instanceof Set)) {
        g.__CWSP_SD_ANDROID_SNAPSHOTS_PENDING_V1__ = new Set();
    }
    return g.__CWSP_SD_ANDROID_SNAPSHOTS_PENDING_V1__;
};

const loadAndroidImage = (url: string): Promise<HTMLImageElement | null> =>
    new Promise((resolve) => {
        if (!url) {
            resolve(null);
            return;
        }
        const img = new Image();
        img.decoding = "async";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });

/** Draw a preview/snapshot bitmap onto the fallback canvas with contain fit. */
const paintAndroidPreviewCanvas = (
    canvas: AndroidPreviewCanvas,
    source: CanvasImageSource | null
): void => {
    const host = canvas.closest<HTMLElement>(".sd-widget--android") || canvas;
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(3, Math.max(1, Number(globalThis.devicePixelRatio) || 1));
    const cssW = Math.max(1, rect.width || host.clientWidth || 128);
    const cssH = Math.max(1, rect.height || host.clientHeight || 128);
    const w = Math.max(1, Math.min(1024, Math.round(cssW * dpr)));
    const h = Math.max(1, Math.min(1024, Math.round(cssH * dpr)));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d", {
        colorSpace: "srgb",
        colorType: "float16",
        toneMapping: { mode: "extended" }
    });
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (!source) return;
    let sw = 0;
    let sh = 0;
    if (source instanceof HTMLImageElement) {
        sw = source.naturalWidth;
        sh = source.naturalHeight;
    } else if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
        sw = source.width;
        sh = source.height;
    } else if (source instanceof HTMLCanvasElement) {
        sw = source.width;
        sh = source.height;
    } else {
        const sized = source as { width?: number; height?: number };
        sw = Number(sized.width) || 0;
        sh = Number(sized.height) || 0;
    }
    if (!(sw > 0 && sh > 0)) return;
    const scale = Math.min(w / sw, h / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
};

const requestAndroidWidgetSnapshot = (
    item: SpeedDialItem,
    host: HTMLElement,
    maxAgeMs = 3500
): void => {
    const id = String(item?.id || "").trim();
    const widgetId = getAndroidWidgetId(item);
    if (!id || !widgetId) return;
    const canvas = host.querySelector<AndroidPreviewCanvas>(".sd-widget__preview--canvas");
    if (!canvas) return;
    const rect = host.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const cache = androidSnapshotCache();
    const cached = cache.get(id);
    if (cached && Date.now() - cached.at < maxAgeMs) return;
    const pending = androidSnapshotPending();
    if (pending.has(id)) return;
    const dpr = Math.min(3, Math.max(1, Number(globalThis.devicePixelRatio) || 1));
    pending.add(id);
    void resolveAndroidWidgetBridge()
        .then(async (bridge) => {
            if (!bridge?.widgetSnapshot) return;
            const dataUrl = await bridge.widgetSnapshot(
                widgetId,
                Math.round(rect.width),
                Math.round(rect.height),
                dpr
            );
            if (!dataUrl) return;
            cache.set(id, { dataUrl, at: Date.now() });
            const img = await loadAndroidImage(dataUrl);
            if (!img || !host.isConnected) return;
            canvas.__cwspPreviewSource = img;
            canvas.__cwspPaintPreview?.(img);
        })
        .catch((e) => {
            console.warn("[widgets] snapshot failed", e);
        })
        .finally(() => {
            pending.delete(id);
        });
};

export const createAndroidWidgetNode = (item: SpeedDialItem): HTMLElement => {
    const meta = getSpeedDialMeta(item.id) as { iconUrl?: string; preview?: string } | null;
    const el = document.createElement("div");
    el.className = "sd-widget sd-widget--android";
    el.setAttribute("data-widget", "android");
    el.setAttribute("data-android-widget", String(getAndroidWidgetId(item) || ""));

    const canvas = document.createElement("canvas") as AndroidPreviewCanvas;
    canvas.className = "sd-widget__preview sd-widget__preview--canvas";
    canvas.setAttribute("role", "presentation");
    canvas.width = 1;
    canvas.height = 1;
    const paint = (source?: CanvasImageSource | null): void => {
        if (source !== undefined) canvas.__cwspPreviewSource = source;
        paintAndroidPreviewCanvas(canvas, canvas.__cwspPreviewSource ?? null);
    };
    canvas.__cwspPaintPreview = paint;

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(() => paint());
        resizeObserver.observe(el);
    }
    const stop = (): void => {
        resizeObserver?.disconnect();
        resizeObserver = null;
    };
    (el as HTMLElement & { __cwspClockStop?: () => void }).__cwspClockStop = stop;

    const preview = String(
        resolveSpeedDialIconUrl(item.id, String(meta?.iconUrl || meta?.preview || "")) || ""
    ).trim();
    if (preview) {
        void loadAndroidImage(preview).then((img) => {
            if (img && el.isConnected) paint(img);
            else if (img) paint(img);
        });
    }
    const cached = androidSnapshotCache().get(String(item.id || "").trim());
    if (cached?.dataUrl) {
        void loadAndroidImage(cached.dataUrl).then((img) => {
            if (img) paint(img);
        });
    }
    el.append(canvas);
    return el;
};

export const createWidgetNode = (kind: SpeedDialWidgetKind, item?: SpeedDialItem): HTMLElement => {
    const id = String(item?.id || "").trim();
    const cache = widgetNodeCache();
    if (id) {
        const prev = cache.get(id);
        if (prev && prev.kind === kind) return prev.node;
        prev?.stop?.();
        cache.delete(id);
    }
    const node =
        kind === "search"
            ? createSearchWidgetNode(item)
            : kind === "android" && item
              ? createAndroidWidgetNode(item)
              : createClockWidgetNode(item);
    const stop = (node as HTMLElement & { __cwspClockStop?: () => void }).__cwspClockStop;
    if (id) cache.set(id, { kind, node, stop });
    return node;
};

export const decorateWidgetHost = (host: HTMLElement, _kind: SpeedDialWidgetKind): void => {
    ensureWidgetChrome(host);
    host.dataset.widgetChromeBound = "1";
};

export const bindWidgetResize = (
    host: HTMLElement,
    item: SpeedDialItem,
    hooks: { refresh: () => void }
): void => {
    if (host.dataset.widgetResizeBound === "1") return;
    const handles = Array.from(host.querySelectorAll<HTMLElement>(".sd-widget-resize"));
    if (!handles.length) return;
    host.dataset.widgetResizeBound = "1";

    const readVisualCellSize = (
        orient: ReturnType<typeof normalizeOrient>
    ): { cellW: number; cellH: number; visualSpan: GridSpan } => {
        const rect = host.getBoundingClientRect();
        const cs = getComputedStyle(host);
        const rawX = host.style.getPropertyValue("--cell-span-x") || cs.getPropertyValue("--cell-span-x");
        const rawY = host.style.getPropertyValue("--cell-span-y") || cs.getPropertyValue("--cell-span-y");
        const visualSpan = String(rawX || "").trim() && String(rawY || "").trim()
            ? normalizeSpan([Number(rawX) || 1, Number(rawY) || 1])
            : logicalToVisualSpan(getItemSpan(item.id), orient);
        return {
            cellW: Math.max(16, rect.width / visualSpan[0]),
            cellH: Math.max(16, rect.height / visualSpan[1]),
            visualSpan
        };
    };

    const readVisualOrigin = (): GridCell => {
        const col = Math.floor(Number(host.style.getPropertyValue("--cell-column") || host.dataset.cellColumn || "1"));
        const row = Math.floor(Number(host.style.getPropertyValue("--cell-row") || host.dataset.cellRow || "1"));
        return [Math.max(0, (Number.isFinite(col) ? col : 1) - 1), Math.max(0, (Number.isFinite(row) ? row : 1) - 1)];
    };

    const bindHandle = (handle: HTMLElement): void => {
        const anchor = String(handle.dataset.anchor || "se").toLowerCase() as WidgetResizeAnchor;
        const west = anchor.includes("w");
        const east = anchor.includes("e");
        const north = anchor.includes("n");
        const south = anchor.includes("s");
        let pointerId: number | null = null;
        let releaseContextMenuGuard: (() => void) | null = null;
        let start: {
            x: number;
            y: number;
            visualOrigin: GridCell;
            visualSpan: GridSpan;
            cellW: number;
            cellH: number;
            orient: ReturnType<typeof normalizeOrient>;
            layout: [number, number];
            visCols: number;
            visRows: number;
        } | null = null;

        const suppressResizeContextMenu = (ev: Event): void => {
            ev.preventDefault();
            ev.stopPropagation();
        };
        const guardResizeContextMenu = (): void => {
            if (releaseContextMenuGuard) return;
            window.addEventListener("contextmenu", suppressResizeContextMenu, true);
            releaseContextMenuGuard = () => {
                window.removeEventListener("contextmenu", suppressResizeContextMenu, true);
                releaseContextMenuGuard = null;
            };
        };
        const releaseResizeContextMenuGuard = (): void => {
            releaseContextMenuGuard?.();
        };
        /* WHY: resize handles are drag surfaces; touch long-press must not open the tile menu. */
        handle.addEventListener("contextmenu", suppressResizeContextMenu);

        handle.addEventListener("pointerdown", (ev) => {
            if (ev.button !== 0 || isTilesLocked()) return;
            ev.preventDefault();
            ev.stopPropagation();
            pointerId = ev.pointerId;
            handle.setPointerCapture?.(ev.pointerId);
            const root = host.closest<HTMLElement>(".speed-dial-root");
            const orient = normalizeOrient(root?.dataset.orient || root?.style.getPropertyValue("--orient"));
            const grid = host.closest<HTMLElement>(".speed-dial-grid");
            const layout: [number, number] = [
                Math.max(1, Math.floor(Number(grid?.dataset.gridColumns || root?.style.getPropertyValue("--layout-c")) || 4)),
                Math.max(1, Math.floor(Number(grid?.dataset.gridRows || root?.style.getPropertyValue("--layout-r")) || 8))
            ];
            const [visCols, visRows] = visualLayout(layout, orient);
            const size = readVisualCellSize(orient);
            const visualOrigin = readVisualOrigin();
            start = {
                x: ev.clientX,
                y: ev.clientY,
                visualOrigin,
                visualSpan: size.visualSpan,
                cellW: size.cellW,
                cellH: size.cellH,
                orient,
                layout,
                visCols,
                visRows
            };
            host.dataset.resizing = "1";
            guardResizeContextMenu();
        });

        handle.addEventListener("pointermove", (ev) => {
            if (pointerId !== ev.pointerId || !start) return;
            ev.preventDefault();
            ev.stopPropagation();
            const dxCells = Math.round((ev.clientX - start.x) / start.cellW);
            const dyCells = Math.round((ev.clientY - start.y) / start.cellH);
            const [origX, origY] = start.visualOrigin;
            const [spanX, spanY] = start.visualSpan;
            let nextVisX = origX;
            let nextVisY = origY;
            let nextSpanX = spanX;
            let nextSpanY = spanY;

            if (west) {
                const westEdge = Math.max(0, Math.min(origX + spanX - 1, origX + dxCells));
                nextVisX = westEdge;
                nextSpanX = origX + spanX - westEdge;
            } else if (east) {
                nextSpanX = Math.max(1, Math.min(start.visCols - origX, spanX + dxCells));
            }
            if (north) {
                const northEdge = Math.max(0, Math.min(origY + spanY - 1, origY + dyCells));
                nextVisY = northEdge;
                nextSpanY = origY + spanY - northEdge;
            } else if (south) {
                nextSpanY = Math.max(1, Math.min(start.visRows - origY, spanY + dyCells));
            }

            const logicalSpan = logicalToVisualSpan([nextSpanX, nextSpanY], start.orient);
            const logicalOrigin = visualCellToLogicalOrigin(
                [nextVisX, nextVisY],
                logicalSpan,
                start.layout,
                start.orient
            );
            const currentCell = [
                Math.floor(Number(item.cell?.[0]) || 0),
                Math.floor(Number(item.cell?.[1]) || 0)
            ];
            const currentSpan = getItemSpan(item.id);
            const cellChanged = currentCell[0] !== logicalOrigin[0] || currentCell[1] !== logicalOrigin[1];
            const spanChanged = currentSpan[0] !== logicalSpan[0] || currentSpan[1] !== logicalSpan[1];
            if (!cellChanged && !spanChanged) return;
            if (cellChanged && item.cell) {
                item.cell[0] = logicalOrigin[0];
                item.cell[1] = logicalOrigin[1];
            }
            setItemSpan(item.id, logicalSpan);
            markSpeedDialUserEditBeforeHydrate();
            hooks.refresh();
        });

        const endResize = (ev: PointerEvent): void => {
            if (pointerId !== ev.pointerId) return;
            pointerId = null;
            start = null;
            delete host.dataset.resizing;
            releaseResizeContextMenuGuard();
            try {
                handle.releasePointerCapture?.(ev.pointerId);
            } catch {
                /* capture already lost */
            }
            markSpeedDialUserEditBeforeHydrate();
            persistSpeedDialItems();
            persistSpeedDialMeta();
            hooks.refresh();
        };
        handle.addEventListener("pointerup", endResize);
        handle.addEventListener("pointercancel", endResize);
        handle.addEventListener("lostpointercapture", endResize);
    };

    handles.forEach(bindHandle);
};

export const releaseAndroidWidget = (item: SpeedDialItem): void => {
    const id = getAndroidWidgetId(item);
    const bridge = androidBridgeSlot().get();
    if (!id || !bridge?.widgetDelete) return;
    void bridge.widgetDelete(id);
};

const boxFromElement = (
    widgetId: number,
    el: HTMLElement,
    visible: boolean,
    interactive: boolean
): AndroidWidgetBox => {
    const rect = el.getBoundingClientRect();
    return {
        widgetId,
        x: rect.left,
        y: rect.top,
        w: Math.max(8, rect.width),
        h: Math.max(8, rect.height),
        dpr: Number(window.devicePixelRatio) || 1,
        visible,
        interactive
    };
};

type OccluderRect = { left: number; top: number; right: number; bottom: number };

const WIDGET_OCCLUDER_SELECTOR = [
    ".env-shell-app-menu:not([hidden])",
    ".cw-context-menu",
    "dialog[open]",
    "[data-ui-closing]",
    ".ui-modal-backdrop",
    ".ui-anchored-modal-backdrop",
    "[data-exit-ghost]",
    ".env-shell-chrome",
    ".speed-dial-workspace-pager",
    ".speed-dial-chrome-rail__toggle",
    ".speed-dial-chrome-rail__panel",
    ".speed-dial-core-rail__toggle",
    ".speed-dial-core-rail__panel",
    "ui-window",
    ".wf-frame"
].join(", ");

const visibleRectOf = (el: HTMLElement): OccluderRect | null => {
    if (!el.isConnected) return null;
    if (el.hidden) return null;
    if (el.hasAttribute("hidden") || el.hasAttribute("hidden-window")) return null;
    if (el.hasAttribute("minimized") || el.hasAttribute("data-minimized")) return null;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return null;
    if (Number.parseFloat(cs.opacity || "1") <= 0) {
        /*
         * WHY: shared appear/exit motion starts at opacity 0. The layer watcher
         * syncs on the first rAF (while the surface is still transparent) and
         * WAAPI does not trigger a later DOM animationend mutation, so treating
         * the animating element as invisible leaves native widgets above it.
         */
        let animating = false;
        try {
            animating =
                typeof el.getAnimations === "function" &&
                el.getAnimations().some((animation) => {
                    const state = animation.playState;
                    return state === "running" || state === "pending";
                });
        } catch {
            animating = false;
        }
        if (!animating) return null;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

const collectAndroidWidgetOccluders = (): OccluderRect[] => {
    const rects: OccluderRect[] = [];
    if (typeof document === "undefined") return rects;
    const viewportRect = (): OccluderRect => ({
        left: 0,
        top: 0,
        right: window.innerWidth || document.documentElement.clientWidth || 0,
        bottom: window.innerHeight || document.documentElement.clientHeight || 0
    });
    document.querySelectorAll<HTMLElement>(WIDGET_OCCLUDER_SELECTOR).forEach((el) => {
        if (el.matches(".env-shell-app-menu")) {
            if (!el.hasAttribute("data-open") && el.hidden) return;
        }
        const rect = visibleRectOf(el);
        if (!rect) return;
        /* WHY: a modal dialog backdrop spans the whole viewport; native views outside the
         * dialog box still paint above it unless every widget is occluded. */
        let modal = false;
        try {
            modal = el.matches(":modal");
        } catch {
            modal = false;
        }
        if (modal || el.matches(".ui-modal-backdrop, .ui-anchored-modal-backdrop")) {
            rects.push(viewportRect());
        } else {
            rects.push(rect);
        }
    });
    /* WHY: top-layer popovers expose `:popover-open`, not an `open` attribute. */
    try {
        document.querySelectorAll<HTMLElement>(":popover-open").forEach((el) => {
            const rect = visibleRectOf(el);
            if (rect) rects.push(rect);
        });
    } catch {
        /* engine without :popover-open */
    }
    document
        .querySelectorAll<HTMLElement>("[data-env-shell-overlays] > *, .env-shell-overlays > *")
        .forEach((el) => {
            if (el.matches(".cw-context-menu-layer, .cw-context-menu")) return;
            let popoverOpen = false;
            try {
                popoverOpen = el.matches(":popover-open");
            } catch {
                popoverOpen = false;
            }
            if (!el.hasAttribute("open") && !popoverOpen && !el.hasAttribute("data-ui-closing")) return;
            const rect = visibleRectOf(el);
            if (rect) rects.push(rect);
        });
    return rects;
};

const isAndroidWidgetSurfaceVisible = (
    node: HTMLElement,
    occluders: OccluderRect[]
): boolean => {
    const home =
        node.closest<HTMLElement>("#home, .speed-dial-root") ||
        document.getElementById("home");
    if (!home || !home.isConnected) return false;
    const homeStyle = getComputedStyle(home);
    if (
        homeStyle.display === "none" ||
        homeStyle.visibility === "hidden" ||
        Number.parseFloat(homeStyle.opacity || "1") <= 0
    ) {
        return false;
    }
    const viewHost = home.closest<HTMLElement>(".env-shell-home-mount, .wf-mounted-view, .view-home");
    if (viewHost) {
        const viewStyle = getComputedStyle(viewHost);
        if (
            viewStyle.display === "none" ||
            viewStyle.visibility === "hidden" ||
            Number.parseFloat(viewStyle.opacity || "1") <= 0
        ) {
            return false;
        }
    }
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const interactionState = String(node.dataset.interactionState || "");
    if (interactionState === "onGrab" || interactionState === "onMoving" || interactionState === "onRelax") {
        return false;
    }
    /* Native overlay cannot follow DOM slide: use canvas fallback during turns. */
    const grid = node.closest<HTMLElement>(".speed-dial-grid");
    if (grid && typeof grid.getAnimations === "function") {
        const turning = grid.getAnimations().some((animation) => {
            const state = animation.playState;
            return state === "running" || state === "pending";
        });
        if (turning) return false;
    }
    if (
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= (window.innerWidth || document.documentElement.clientWidth || 0) ||
        rect.top >= (window.innerHeight || document.documentElement.clientHeight || 0)
    ) {
        return false;
    }
    for (const o of occluders) {
        if (
            o.left < rect.right - 0.5 &&
            o.right > rect.left + 0.5 &&
            o.top < rect.bottom - 0.5 &&
            o.bottom > rect.top + 0.5
        ) {
            return false;
        }
    }
    return true;
};

const scheduleAndroidWidgetLayerSync = (): void => {
    const g = globalThis as { __CWSP_SD_WIDGET_LAYER_SYNC_PENDING__?: boolean };
    if (g.__CWSP_SD_WIDGET_LAYER_SYNC_PENDING__) return;
    g.__CWSP_SD_WIDGET_LAYER_SYNC_PENDING__ = true;
    const run = (): void => {
        g.__CWSP_SD_WIDGET_LAYER_SYNC_PENDING__ = false;
        syncAndroidWidgetHosts();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
};

const WIDGET_LAYER_BASE_SELECTOR = [
    ".env-shell-app-menu",
    ".cw-context-menu",
    "dialog",
    ".ui-modal-backdrop",
    ".ui-anchored-modal-backdrop",
    "[data-lure-exit-layer]",
    "[data-exit-ghost]",
    ".env-shell-chrome",
    ".speed-dial-workspace-pager",
    ".speed-dial-chrome-rail__toggle",
    ".speed-dial-chrome-rail__panel",
    ".speed-dial-core-rail__toggle",
    ".speed-dial-core-rail__panel",
    "ui-window",
    ".wf-frame",
    "[data-env-shell-overlays]",
    ".env-shell-overlays"
].join(", ");

const mutationTouchesWidgetLayer = (record: MutationRecord): boolean => {
    const target = record.target;
    if (target instanceof Element) {
        if (target.closest(WIDGET_LAYER_BASE_SELECTOR)) return true;
    }
    if (record.type === "childList") {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
            if (!(node instanceof Element)) continue;
            if (node.matches(WIDGET_LAYER_BASE_SELECTOR)) return true;
            if (node.querySelector?.(WIDGET_LAYER_BASE_SELECTOR)) return true;
        }
    }
    return false;
};

const ensureAndroidWidgetLayerWatcher = (): void => {
    const g = globalThis as { __CWSP_SD_WIDGET_LAYER_WATCHER_V1__?: boolean };
    if (g.__CWSP_SD_WIDGET_LAYER_WATCHER_V1__) return;
    g.__CWSP_SD_WIDGET_LAYER_WATCHER_V1__ = true;
    try {
        if (typeof MutationObserver === "function" && document.body) {
            const observer = new MutationObserver((records) => {
                if (!records.some(mutationTouchesWidgetLayer)) return;
                scheduleAndroidWidgetLayerSync();
            });
            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["hidden", "open", "data-open", "minimized", "data-minimized", "class", "data-ui-closing"]
            });
        }
    } catch {
        /* ignore */
    }
    try {
        for (const type of ["window-move", "window-resize", "window-focus", "transitionend", "animationend", "toggle", "close"]) {
            document.addEventListener(type, scheduleAndroidWidgetLayerSync, { capture: true, passive: true });
        }
        for (const type of ["resize", "scroll", "focus", "pageshow"]) {
            window.addEventListener(type, scheduleAndroidWidgetLayerSync, { capture: true, passive: true });
        }
        /* Tile drag: hide the native overlay while the DOM tile moves, restore after settle. */
        for (const type of ["m-dragstart", "m-dragsettled"]) {
            document.addEventListener(type, scheduleAndroidWidgetLayerSync, { capture: true, passive: true });
        }
        /* Android long-press on a native widget opens the shell context menu (edit/remove). */
        window.addEventListener("cwsp-widget-contextmenu", (ev) => {
            const detail = (ev as CustomEvent<{ widgetId?: unknown }>).detail;
            const id = String(detail?.widgetId || "").trim();
            if (!id) return;
            const inner = document.querySelector<HTMLElement>(
                `.sd-widget--android[data-android-widget="${CSS.escape(id)}"]`
            );
            const host = inner?.closest<HTMLElement>(".sd-widget-host");
            if (!host) return;
            const r = host.getBoundingClientRect();
            host.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    button: 2,
                    clientX: r.left + r.width / 2,
                    clientY: r.top + Math.min(r.height / 2, 120)
                })
            );
        });
        document.addEventListener(
            "pointercancel",
            (ev) => {
                const target = ev.target;
                if (target instanceof Element && target.closest('[data-widget="android"]')) {
                    scheduleAndroidWidgetLayerSync();
                }
            },
            { capture: true, passive: true }
        );
        document.addEventListener("visibilitychange", scheduleAndroidWidgetLayerSync, { passive: true });
    } catch {
        /* ignore */
    }
};

export const syncAndroidWidgetHosts = (root?: HTMLElement | null): void => {
    const bridge = androidBridgeSlot().get();
    if (!bridge) return;
    ensureAndroidWidgetLayerWatcher();
    const host = root || document.getElementById("home");
    if (!host) return;
    const occluders = collectAndroidWidgetOccluders();
    host.querySelectorAll<HTMLElement>('[data-speed-dial-item][data-widget="android"][data-layer="icons"]').forEach(
        (node) => {
            if (node.closest(".speed-dial-grid--turn-ghost")) return;
            const item = (speedDialItems || []).find((it) => it?.id === node.dataset.id);
            if (!item) return;
            const widgetId = getAndroidWidgetId(item);
            if (!widgetId) return;
            const visible = isAndroidWidgetSurfaceVisible(node, occluders);
            const interactive = isAndroidWidgetInteractive(item);
            node.dataset.nativeInteractive = interactive ? "1" : "0";
            const box = boxFromElement(widgetId, node, visible, interactive);
            if (!visible) node.dataset.nativeVisible = "0";
            else if (!node.dataset.nativeVisible || node.dataset.nativeVisible === "hidden") {
                node.dataset.nativeVisible = "0";
            }
            const seq = String((Number(node.dataset.widgetAttachSeq) || 0) + 1);
            node.dataset.widgetAttachSeq = seq;
            void bridge.widgetAttach(box)
                .then((ok) => {
                    if (!node.isConnected || node.dataset.widgetAttachSeq !== seq) return;
                    const nativeShown = Boolean(ok && visible);
                    node.dataset.nativeVisible = nativeShown ? "1" : "0";
                    if (!nativeShown) {
                        requestAndroidWidgetSnapshot(item, node);
                        globalThis.setTimeout(() => requestAndroidWidgetSnapshot(item, node, 0), 260);
                    } else {
                        /* Warm the canvas fallback with the live widget snapshot. */
                        globalThis.setTimeout(() => requestAndroidWidgetSnapshot(item, node, 30000), 300);
                    }
                })
                .catch(() => {
                    if (!node.isConnected || node.dataset.widgetAttachSeq !== seq) return;
                    node.dataset.nativeVisible = "0";
                    requestAndroidWidgetSnapshot(item, node);
                    globalThis.setTimeout(() => requestAndroidWidgetSnapshot(item, node, 0), 260);
                });
        }
    );
    /*
     * WHY: do not detach ids missing from this page — other workspace sides
     * still own those AppWidget ids. hideAll() parks them GONE until return.
     */
};

export const hideAndroidWidgetHosts = (): void => {
    const host = document.getElementById("home");
    host?.querySelectorAll<HTMLElement>('[data-speed-dial-item][data-widget="android"][data-layer="icons"]')
        .forEach((node) => {
            node.dataset.nativeVisible = "0";
        });
    void androidBridgeSlot().get()?.widgetHideAll?.();
};

/** Refresh canvas snapshots for fallback widgets (focus/resume or attach failure). */
export const refreshAndroidWidgetSnapshots = (root?: HTMLElement | null): void => {
    const host = root || document.getElementById("home");
    if (!host) return;
    host.querySelectorAll<HTMLElement>('[data-speed-dial-item][data-widget="android"][data-layer="icons"]').forEach(
        (node) => {
            if (node.closest(".speed-dial-grid--turn-ghost")) return;
            if (node.dataset.nativeVisible === "1") return;
            const item = (speedDialItems || []).find((it) => it?.id === node.dataset.id);
            if (item) requestAndroidWidgetSnapshot(item, node);
        }
    );
};

const closeDialog = (dialog: HTMLDialogElement): void => {
    if (!dialog.isConnected) return;
    closeDialogWithMotion(dialog, () => {
        try {
            if (dialog.open) dialog.close();
        } catch {
            /* ignore */
        }
        dialog.remove();
    });
};

const showProviderPicker = async (): Promise<AndroidWidgetBindResult | null> => {
    const bridge = await resolveAndroidWidgetBridge();
    if (!bridge?.widgetList || !bridge.widgetBind) return null;

    return new Promise((resolve) => {
        const dialog = document.createElement("dialog");
        dialog.className = "sd-widget-picker";
        const title = document.createElement("h3");
        title.textContent = "Native widgets";
        const status = document.createElement("p");
        status.className = "sd-widget-picker__status";
        status.textContent = "Loading widgets…";
        const list = document.createElement("div");
        list.className = "sd-widget-picker__list";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "btn";
        cancel.textContent = "Cancel";
        let settled = false;
        let unregisterBack: (() => void) | null = null;
        const finish = (value: AndroidWidgetBindResult | null): void => {
            if (settled) return;
            settled = true;
            unregisterBack?.();
            unregisterBack = null;
            closeDialog(dialog);
            resolve(value);
        };
        cancel.addEventListener("click", () => finish(null));
        dialog.addEventListener("cancel", (ev) => {
            ev.preventDefault();
            finish(null);
        });
        dialog.append(title, status, list, cancel);
        document.body.append(dialog);
        try {
            dialog.showModal();
        } catch {
            finish(null);
            return;
        }
        unregisterBack = registerModalDialogBack(dialog);
        startDialogEnter(dialog);

        void (async () => {
            let providers: AndroidWidgetProvider[] = [];
            try {
                providers = await bridge.widgetList();
            } catch (e) {
                console.warn("[widgets] list failed", e);
                if (!settled) status.textContent = "Could not load native widgets";
                return;
            }
            if (settled) return;
            if (!providers.length) {
                status.textContent = "No native widgets available";
                return;
            }
            status.hidden = true;
            for (const provider of providers) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "sd-widget-picker__item";
                if (provider.preview) {
                    const img = document.createElement("img");
                    img.alt = "";
                    img.src = provider.preview;
                    btn.append(img);
                }
                const label = document.createElement("span");
                label.textContent = `${provider.label} · ${provider.spanCols}×${provider.spanRows}`;
                btn.append(label);
                btn.addEventListener("click", async () => {
                    btn.disabled = true;
                    try {
                        const bound = await bridge.widgetBind(provider.provider);
                        if (!bound) {
                            if (!settled) {
                                btn.disabled = false;
                                status.hidden = false;
                                status.textContent = "Could not add this widget";
                            }
                            return;
                        }
                        finish(bound);
                    } catch (e) {
                        console.warn("[widgets] bind failed", e);
                        if (!settled) {
                            btn.disabled = false;
                            status.hidden = false;
                            status.textContent = "Could not add this widget";
                        }
                    }
                });
                list.append(btn);
            }
        })();
    });
};

/** Clock / Search on CRX + web; native widget provider list is the third option on Capacitor. */
export const openWidgetPicker = async (): Promise<WidgetPickResult | null> =>
    new Promise((resolve) => {
        const dialog = document.createElement("dialog");
        dialog.className = "sd-widget-picker";
        const title = document.createElement("h3");
        title.textContent = "Add widget";
        const list = document.createElement("div");
        list.className = "sd-widget-picker__list";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "btn";
        cancel.textContent = "Cancel";
        let unregisterBack: (() => void) | null = null;
        const finish = (value: WidgetPickResult | null): void => {
            unregisterBack?.();
            unregisterBack = null;
            closeDialog(dialog);
            resolve(value);
        };
        cancel.addEventListener("click", () => finish(null));
        dialog.addEventListener("cancel", (ev) => {
            ev.preventDefault();
            finish(null);
        });
        const builtins: Array<{ kind: "clock" | "search"; label: string }> = [
            { kind: "clock", label: "Clock · 2×1" },
            { kind: "search", label: "Search · 2×1" }
        ];
        for (const entry of builtins) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "sd-widget-picker__item";
            btn.textContent = entry.label;
            btn.addEventListener("click", () => finish({ kind: entry.kind }));
            list.append(btn);
        }
        if (hasAndroidWidgetBridge()) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "sd-widget-picker__item";
            btn.textContent = "Native widgets…";
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                unregisterBack?.();
                unregisterBack = null;
                closeDialog(dialog);
                const bound = await showProviderPicker();
                resolve(bound ? { kind: "android", bound } : null);
            });
            list.append(btn);
        }
        dialog.append(title, list, cancel);
        document.body.append(dialog);
        try {
            dialog.showModal();
        } catch {
            finish(null);
        }
        unregisterBack = registerModalDialogBack(dialog);
        startDialogEnter(dialog);
    });

export const openAndroidWidgetPicker = async (): Promise<AndroidWidgetBindResult | null> =>
    showProviderPicker();
