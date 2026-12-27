/**
 * Shared utilities for file manager components
 *
 * Extracted common functionality from RsExplorer, FileManagerContent, and Operative.
 */

import type { FileEntry } from "./types";

// ============================================================================
// ICON MAPPING
// ============================================================================

/**
 * Get icon name by MIME type
 */
export const iconByMime = (mime: string | undefined, def = "file"): string => {
    const m = String(mime || "").trim().toLowerCase();
    if (!m) return def;
    if (m === "application/vnd.android.package-archive" || m.includes("android.package")) return "android-logo";
    if (m.startsWith("image/")) return "file-image";
    if (m.startsWith("audio/")) return "file-audio";
    if (m.startsWith("video/")) return "file-video";
    if (m === "application/pdf") return "file-pdf";
    if (m.includes("zip") || m.includes("7z") || m.includes("rar") || m.includes("tar") || m.includes("compressed")) return "file-archive";
    if (m.includes("json")) return "brackets-curly";
    if (m.includes("csv")) return "file-csv";
    if (m.includes("spreadsheet") || m.includes("excel") || m.includes("ms-excel")) return "file-xls";
    if (m.includes("wordprocessing") || m.includes("msword")) return "file-doc";
    if (m.includes("presentation") || m.includes("powerpoint")) return "file-ppt";
    if (m === "text/css") return "file-css";
    if (m === "text/html" || m === "application/xhtml+xml") return "file-html";
    if (m.includes("javascript") || m.includes("ecmascript")) return "file-js";
    if (m.includes("typescript")) return "file-ts";
    if (m.includes("xml")) return "file-code";
    if (m.startsWith("text/")) return "file-text";
    return def;
};

/**
 * Extension to icon mapping (all names exist in the Phosphor duotone set).
 */
const EXTENSION_ICON_MAP: Record<string, string> = {
    // Documents
    md: "file-md",
    markdown: "file-md",
    mdx: "file-md",
    txt: "file-txt",
    text: "file-txt",
    log: "file-txt",
    pdf: "file-pdf",
    doc: "file-doc",
    docx: "file-doc",
    odt: "file-doc",
    rtf: "file-doc",
    xls: "file-xls",
    xlsx: "file-xls",
    ods: "file-xls",
    csv: "file-csv",
    tsv: "file-csv",
    ppt: "file-ppt",
    pptx: "file-ppt",
    odp: "file-ppt",

    // Images
    png: "file-png",
    jpg: "file-jpg",
    jpeg: "file-jpg",
    svg: "file-svg",
    gif: "file-image",
    webp: "file-image",
    bmp: "file-image",
    tif: "file-image",
    tiff: "file-image",
    avif: "file-image",
    heic: "file-image",
    heif: "file-image",
    ico: "file-image",
    psd: "file-image",

    // Audio / video
    mp3: "file-audio",
    wav: "file-audio",
    ogg: "file-audio",
    oga: "file-audio",
    flac: "file-audio",
    m4a: "file-audio",
    aac: "file-audio",
    opus: "file-audio",
    wma: "file-audio",
    mid: "file-audio",
    midi: "file-audio",
    mp4: "file-video",
    mkv: "file-video",
    mov: "file-video",
    webm: "file-video",
    avi: "file-video",
    wmv: "file-video",
    flv: "file-video",
    m4v: "file-video",
    "3gp": "file-video",
    mpg: "file-video",
    mpeg: "file-video",

    // Archives / Android packages
    zip: "file-archive",
    tar: "file-archive",
    gz: "file-archive",
    tgz: "file-archive",
    bz2: "file-archive",
    xz: "file-archive",
    "7z": "file-archive",
    rar: "file-archive",
    zst: "file-archive",
    jar: "file-archive",
    apk: "android-logo",
    aab: "android-logo",
    xapk: "android-logo",
    apks: "android-logo",

    // Code / config
    js: "file-js",
    mjs: "file-js",
    cjs: "file-js",
    ts: "file-ts",
    mts: "file-ts",
    cts: "file-ts",
    jsx: "file-jsx",
    tsx: "file-tsx",
    html: "file-html",
    htm: "file-html",
    xhtml: "file-html",
    css: "file-css",
    scss: "file-css",
    sass: "file-css",
    less: "file-css",
    json: "brackets-curly",
    jsonc: "brackets-curly",
    json5: "brackets-curly",
    xml: "file-code",
    xsl: "file-code",
    xslt: "file-code",
    vue: "file-vue",
    py: "file-py",
    pyw: "file-py",
    c: "file-c",
    h: "file-c",
    cpp: "file-cpp",
    cc: "file-cpp",
    cxx: "file-cpp",
    hpp: "file-cpp",
    cs: "file-c-sharp",
    rs: "file-rs",
    sql: "file-sql",
    yml: "file-ini",
    yaml: "file-ini",
    toml: "file-ini",
    ini: "file-ini",
    cfg: "file-ini",
    conf: "file-ini",
    env: "file-ini",
    properties: "file-ini",
    lock: "file-lock",
    java: "file-code",
    kt: "file-code",
    kts: "file-code",
    scala: "file-code",
    groovy: "file-code",
    gradle: "file-code",
    swift: "file-code",
    go: "file-code",
    rb: "file-code",
    php: "file-code",
    pl: "file-code",
    lua: "file-code",
    r: "file-code",
    dart: "file-code",
    svelte: "file-code",
    dex: "file-code",
    sh: "terminal",
    bash: "terminal",
    zsh: "terminal",
    fish: "terminal",
    bat: "terminal",
    cmd: "terminal",
    ps1: "terminal",

    // Other common formats
    db: "database",
    sqlite: "database",
    sqlite3: "database",
    ttf: "text-aa",
    otf: "text-aa",
    woff: "text-aa",
    woff2: "text-aa",
    pem: "file-lock",
    crt: "file-lock",
    cer: "file-lock",
    key: "file-lock",
    p12: "file-lock",
    pfx: "file-lock"
};

/**
 * Get icon name by file extension
 */
export const getFileIcon = (filename: string): string => {
    const base = String(filename || "").split(/[\\/]/).pop() || "";
    const dot = base.lastIndexOf(".");
    const ext = dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
    return EXTENSION_ICON_MAP[ext] || "file";
};

/**
 * Get icon for file entry item (unified function)
 * Handles FileEntry objects and string types.
 * Extension wins because native storage rows often have no MIME type.
 */
export const iconFor = (item: FileEntry | string, type?: string): string => {
    // Handle string type (legacy support)
    if (typeof item === "string") {
        if (item === "directory") return "folder";
        const byExt = getFileIcon(item);
        return byExt !== "file" ? byExt : iconByMime(type || item || "", "file");
    }

    // Handle FileEntry object
    if (item?.kind === "directory") return "folder";

    const byExt = getFileIcon(item?.name || item?.path || "");
    if (byExt !== "file") return byExt;
    return iconByMime(item?.type || type, "file");
};

/**
 * Normalize the identity kind used by row rendering and context-menu lookup.
 * A legacy entry may expose a File object without a `kind` field.
 */
export const entryKind = (item: Pick<FileEntry, "kind" | "file"> | null | undefined): "file" | "directory" =>
    item?.kind === "file" || item?.file ? "file" : "directory";

/**
 * Keep file and directory rows distinct even when their names match.
 */
export const entryKey = (item: Pick<FileEntry, "name" | "kind" | "file">): string =>
    `${entryKind(item)}:${item?.name ?? ""}`;

// ============================================================================
// SIZE FORMATTING
// ============================================================================

const sizeCache = new Map<number, string>();

/**
 * Format file size with caching
 * Uses cached values for performance in lists.
 */
export const formatSize = (bytes?: number): string => {
    if (bytes === undefined || bytes === null) return "";

    if (sizeCache.has(bytes)) {
        return sizeCache.get(bytes)!;
    }

    let formatted: string;
    if (bytes < 1024) {
        formatted = bytes + " B";
    } else if (bytes < 1024 * 1024) {
        formatted = (bytes / 1024).toFixed(2) + " kB";
    } else if (bytes < 1024 * 1024 * 1024) {
        formatted = (bytes / 1024 / 1024).toFixed(2) + " MB";
    } else {
        formatted = (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
    }

    sizeCache.set(bytes, formatted);
    return formatted;
};

/** @deprecated Use formatSize instead */
export const getSize = formatSize;

// ============================================================================
// DATE FORMATTING
// ============================================================================

const dateCache = new Map<number, string>();

/**
 * Format date with caching
 */
export const formatDate = (timestamp: number | Date | undefined): string => {
    if (timestamp === undefined || timestamp === null) return "";

    const ts = timestamp instanceof Date ? timestamp.getTime() : timestamp;

    if (dateCache.has(ts)) {
        return dateCache.get(ts)!;
    }

    const formatted = new Date(ts).toLocaleString("en-US", {
        dateStyle: "short",
        timeStyle: "short"
    });
    dateCache.set(ts, formatted);
    return formatted;
};

/** @deprecated Use formatDate instead */
export const getFormattedDate = formatDate;

// ============================================================================
// PATH UTILITIES
// ============================================================================

/**
 * Get parent directory path
 */
export const getParentPath = (path: string): string => {
    const parts = path.replace(/\/+$/g, "").split("/").filter(Boolean);
    if (parts.length <= 1) return "/";
    return "/" + parts.slice(0, -1).join("/") + "/";
};

/**
 * Normalize path (ensure trailing slash for directories)
 */
export const normalizePath = (path: string, isDirectory: boolean = false): string => {
    if (isDirectory && !path.endsWith("/")) {
        return path + "/";
    }
    return path;
};

/**
 * Join path segments
 */
export const joinPath = (...segments: string[]): string => {
    return "/" + segments
        .map(s => s.replace(/^\/+|\/+$/g, ""))
        .filter(Boolean)
        .join("/");
};

/**
 * Get file extension
 */
export const getExtension = (filename: string): string => {
    const idx = filename.lastIndexOf(".");
    return idx > 0 ? filename.slice(idx + 1).toLowerCase() : "";
};

// ============================================================================
// SORTING UTILITIES
// ============================================================================

/**
 * Get sort order index by first letter (for alphabetical ordering)
 */
export const getAlphaOrder = (name: string): number => {
    const firstChar = name?.charAt?.(0)?.toUpperCase?.() || "A";
    return firstChar.charCodeAt(0) - 65; // A=0, B=1, etc.
};

/**
 * Get sort order index by first two letters (finer granularity)
 */
export const getAlphaOrderFine = (name: string): number => {
    const first = (name?.charCodeAt?.(0) || 65) - 65;
    const second = (name?.charCodeAt?.(1) || 65) - 65;
    return first * 26 + second;
};

// ============================================================================
// IDLE SCHEDULING (file manager / filesystem background work)
// ============================================================================

/**
 * Schedule non-urgent filesystem/manager work during browser idle time.
 * Races requestIdleCallback (when available) against a setTimeout deadline so
 * whichever fires first runs the callback; `timeout` keeps it bounded.
 * Returns a cancel function that cleans up both racers.
 */
export const scheduleIdle = (callback: () => void, timeout = 100): (() => void) => {
    const g = globalThis as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
    };
    let cancelled = false;
    let idleId: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let releaseRace: (() => void) | null = null;

    const cleanup = (): void => {
        if (idleId !== null) {
            try {
                g.cancelIdleCallback?.(idleId);
            } catch {
                /* already ran */
            }
            idleId = null;
        }
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };

    const run = (): void => {
        if (cancelled) return;
        cancelled = true;
        cleanup();
        callback();
    };

    const racers: Promise<void>[] = [];
    if (typeof g.requestIdleCallback === "function") {
        racers.push(
            new Promise<void>((resolve) => {
                idleId = g.requestIdleCallback!(() => resolve(), { timeout });
            })
        );
    }
    racers.push(
        new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, timeout));
        })
    );
    // Cancellation also settles the race so no pending racer/promise is retained.
    racers.push(new Promise<void>((resolve) => { releaseRace = resolve; }));
    void Promise.race(racers).then(run);

    return () => {
        if (cancelled) return;
        cancelled = true;
        cleanup();
        releaseRace?.();
    };
};
