/*
 * Filename: storage-bridge.ts
 * FullPath: modules/projects/fl.ui/src/ui/explorer/storage-bridge.ts
 * FIND:file-markdown
 * Change date: 14.30.00_05.09.2026
 * Reason: storage:write / create-document for Capacitor Save.
 */

import { toExplorerStoragePath } from "./fs-backend";

export type NativeWriteContent = string | Uint8Array;

/** WHY: keep encode local — `navigation/explorer` is a symlink; `../markdown` misses. */
const bytesToCompactHex = (bytes: Uint8Array): string => {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
        out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
};

const nativeWriteFields = (content: NativeWriteContent): { text?: string; hex?: string } =>
    content instanceof Uint8Array
        ? { hex: bytesToCompactHex(content) }
        : { text: String(content ?? "") };

const bytesFromCompactHex = (raw: string): Uint8Array | null => {
    const hex = String(raw || "").replace(/[^0-9a-fA-F]/g, "");
    if (!hex) return null;
    const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
    const out = new Uint8Array(padded.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
};

export type StorageEntry = {
    name: string;
    kind: "file" | "directory";
    path?: string;
    size?: number;
    lastModified?: number;
};

export type SafMount = {
    id: string;
    label: string;
    uri: string;
    path: string;
    primary?: boolean;
};

export type AllFilesStatus = {
    allFilesAccess: boolean;
    runtimeGranted?: boolean;
    note?: string;
};

export type ExplorerStorageApi = {
    list?: (root: "sdcard" | "saf", path?: string, mountId?: string) => Promise<StorageEntry[]>;
    pickSaf?: () => Promise<string>;
    pickSafMount?: () => Promise<SafMount | null>;
    listSafMounts?: () => Promise<SafMount[]>;
    removeSafMount?: (id: string) => Promise<boolean>;
    allFilesStatus?: () => Promise<AllFilesStatus>;
    requestAllFiles?: () => Promise<boolean>;
};

type NativeRoot = "sdcard" | "saf";
type ParsedNativePath = { root: NativeRoot; rel: string; mountId?: string };

let api: ExplorerStorageApi | null = null;

export const setExplorerStorageApi = (next: ExplorerStorageApi | null): void => {
    api = next;
};

const INVOKE_MS = 12_000;

const withTimeout = async <T>(task: Promise<T>, ms: number, fallback: T): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            task,
            new Promise<T>((resolve) => {
                timer = setTimeout(() => resolve(fallback), ms);
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
};

const capacitorInvoke = async (
    channel: string,
    payload: Record<string, unknown> = {},
    timeoutMs = INVOKE_MS
): Promise<Record<string, unknown>> => {
    const g = globalThis as {
        __CWS_BRIDGE_PLUGIN__?: { invoke?: Function };
        Capacitor?: { Plugins?: { CwsBridge?: { invoke?: Function } } };
    };
    const plugin = g.__CWS_BRIDGE_PLUGIN__ || g.Capacitor?.Plugins?.CwsBridge;
    if (typeof plugin?.invoke !== "function") return { ok: false, error: "no-bridge" };
    /* WHY: storage:read on the UI thread + Binder-sized data URLs never resolve — viewer stayed on Loading. */
    const r = await withTimeout(
        Promise.resolve(plugin.invoke({ channel, payload })) as Promise<Record<string, unknown> | null>,
        timeoutMs,
        { ok: false, error: "timeout" }
    );
    const raw = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const wrapped = raw.value && typeof raw.value === "object" ? (raw.value as Record<string, unknown>) : raw;
    let echo: Record<string, unknown> = {};
    if (wrapped.echo && typeof wrapped.echo === "object") {
        echo = wrapped.echo as Record<string, unknown>;
    } else if (typeof wrapped.echo === "string") {
        try {
            const parsed = JSON.parse(wrapped.echo) as unknown;
            if (parsed && typeof parsed === "object") echo = parsed as Record<string, unknown>;
        } catch {
            echo = {};
        }
    }
    return { ...wrapped, ...echo };
};

const NATIVE_CHUNK_BYTES = 64 * 1024;

type NativeChunkSource = {
    channel: string;
    payload: Record<string, unknown>;
};

const joinByteChunks = (chunks: Uint8Array[], total: number): Uint8Array => {
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
    }
    return out;
};

/** Large native files come as chunk metadata; fetch fixed-size hex chunks on demand. */
const readNativeChunkedBytes = async (source: NativeChunkSource, sizeHint?: number): Promise<Uint8Array> => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let offset = 0;
    let expected = Number(sizeHint);
    if (!Number.isFinite(expected) || expected <= 0) expected = -1;
    for (let guard = 0; guard < 4096; guard++) {
        if (expected >= 0 && offset >= expected) break;
        const echo = await capacitorInvoke(source.channel, {
            ...source.payload,
            offset,
            length: NATIVE_CHUNK_BYTES
        });
        const hex = String(echo.hex || "");
        const bytes = hex ? bytesFromCompactHex(hex) : null;
        if (!bytes || bytes.length === 0) break;
        chunks.push(bytes);
        offset += bytes.length;
        total += bytes.length;
        const reported = Number(echo.size);
        if (Number.isFinite(reported) && reported > 0) expected = reported;
        if (bytes.length < NATIVE_CHUNK_BYTES) break;
    }
    return joinByteChunks(chunks, total);
};

const looksBinaryBridgeBytes = (bytes: Uint8Array, mime: string, name: string): boolean => {
    const t = String(mime || "").toLowerCase();
    const n = String(name || "").toLowerCase();
    const textName = /\.(md|markdown|txt|log|csv|json|xml|html?|css|js|ts|ya?ml)$/i.test(n);
    if (
        t.startsWith("image/") ||
        t.startsWith("audio/") ||
        t.startsWith("video/") ||
        t.includes("pdf") ||
        t.includes("zip") ||
        t.includes("octet-stream")
    ) {
        if (textName) return false;
        if (t.includes("pdf") || t.startsWith("image/") || t.startsWith("audio/") || t.startsWith("video/")) {
            return true;
        }
    }
    if (/\.(pdf|png|jpe?g|gif|webp|zip|apk|gz|gzip|svgz|br|bz|bz2)$/i.test(n)) return true;
    const cap = Math.min(bytes.length, 256);
    let nul = 0;
    for (let i = 0; i < cap; i++) if (bytes[i] === 0) nul++;
    return nul > 2;
};

const hydrateChunkedDocumentEcho = async (
    echo: Record<string, unknown>,
    payload: Record<string, unknown>
): Promise<Record<string, unknown>> => {
    const bytes = await readNativeChunkedBytes(
        { channel: "document:load", payload },
        Number(echo.size)
    );
    const mime = String(echo.mime || "application/octet-stream");
    const name = String(echo.name || "document.txt");
    const merged: Record<string, unknown> = { ...echo };
    delete merged.chunked;
    delete merged.chunk;
    delete merged.offset;
    delete merged.bytes;
    delete merged.hex;
    delete merged.content;
    delete merged.text;
    if (looksBinaryBridgeBytes(bytes, mime, name)) {
        merged.binary = true;
        merged.error = "binary";
        merged.hex = bytesToCompactHex(bytes);
    } else {
        merged.binary = false;
        merged.content = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        delete merged.error;
    }
    merged.size = bytes.length;
    return merged;
};

/**
 * WHY: Speed Dial / shortcuts store `file:///storage/emulated/0/…`, `/mnt/sdcard/…`,
 * or `sdcard/…`. CwsStorageHost only understands `/sdcard/` `/saf/`.
 */
export const toNativeStorageVirtualPath = (raw: string): string => {
    let s = String(raw || "").trim();
    if (!s) return "";
    try {
        s = decodeURIComponent(s);
    } catch {
        /* keep raw */
    }
    const mapped = toExplorerStoragePath(s, false);
    return /^\/(?:sdcard|saf|saf-mounts)(?:\/|$)/i.test(mapped) ? mapped : "";
};

const parseNativeStoragePath = (
    virtualPath: string
): ParsedNativePath | null => {
    const raw = toNativeStorageVirtualPath(virtualPath) || String(virtualPath || "").trim();
    if (!raw) return null;
    if (raw === "/saf-mounts" || raw.startsWith("/saf-mounts/")) {
        const rest = raw.startsWith("/saf-mounts/") ? raw.slice("/saf-mounts/".length) : "";
        if (!rest) return null;
        const slash = rest.indexOf("/");
        const mountId = slash >= 0 ? rest.slice(0, slash) : rest;
        if (!mountId) return null;
        const rel = slash >= 0 ? rest.slice(slash) : "/";
        return { root: "saf", rel: rel || "/", mountId };
    }
    const root: "sdcard" | "saf" | "" =
        raw === "/saf" || raw.startsWith("/saf/")
            ? "saf"
            : raw === "/sdcard" || raw.startsWith("/sdcard/")
              ? "sdcard"
              : "";
    if (!root) return null;
    if (raw === `/${root}`) return { root, rel: "/" };
    const prefix = root === "saf" ? "/saf/" : "/sdcard/";
    const rel = raw.startsWith(prefix) ? raw.slice(prefix.length - 1) : raw;
    return { root, rel: rel || "/" };
};

const mountFields = (parsed: ParsedNativePath | null): Record<string, unknown> =>
    parsed?.mountId ? { mountId: parsed.mountId } : {};

export const isNativeStorageAvailable = (): boolean => {
    if (api?.list) return true;
    try {
        const c = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
        return typeof c?.isNativePlatform === "function" && c.isNativePlatform();
    } catch {
        return false;
    }
};

export const listNativeStorage = async (
    root: NativeRoot,
    path = "/",
    mountId = ""
): Promise<StorageEntry[]> => {
    if (api?.list && !mountId) return api.list(root, path);
    const echo = await capacitorInvoke("storage:list", {
        root,
        path,
        ...(mountId ? { mountId } : {})
    });
    const rows = (echo.entries || echo.files) as StorageEntry[] | undefined;
    return Array.isArray(rows) ? rows : [];
};

/**
 * WHY: "Open with" a folder often arrives without a trailing `/`. Probe the parent
 * listing so Explorer navigates into the folder instead of trying to read it as a file.
 */
export const isNativeStorageDirectory = async (virtualPath: string): Promise<boolean> => {
    const raw = String(virtualPath || "").trim();
    if (!raw) return false;
    if (raw.endsWith("/")) return true;
    const parsed = parseNativeStoragePath(raw);
    if (!parsed) return false;
    const rel = String(parsed.rel || "/");
    const slash = rel.lastIndexOf("/");
    const name = slash >= 0 ? rel.slice(slash + 1) : rel;
    if (!name) return false;
    const parent = slash > 0 ? rel.slice(0, slash) : "/";
    try {
        const rows = await listNativeStorage(parsed.root, parent, parsed.mountId || "");
        const row = rows.find((entry) => entry?.name === name);
        return row?.kind === "directory";
    } catch {
        return false;
    }
};

const dataUrlToFile = async (dataUrl: string, name: string, mime: string): Promise<File | null> => {
    const src = String(dataUrl || "").trim();
    if (!src) return null;
    const fileName = name || "file";
    const fallbackType = mime || "application/octet-stream";
    /* WHY: Capacitor WebView COEP blocks fetch(data:) — decode bytes here. */
    if (src.startsWith("data:")) {
        const comma = src.indexOf(",");
        if (comma < 0) return null;
        const meta = src.slice(5, comma);
        const payload = src.slice(comma + 1);
        const type = meta.split(";")[0] || fallbackType;
        try {
            if (/;base64/i.test(meta)) {
                const bin = atob(payload);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                return new File([bytes], fileName, { type });
            }
            return new File([decodeURIComponent(payload)], fileName, { type });
        } catch {
            return null;
        }
    }
    if (/^[A-Za-z0-9+/=\s]+$/.test(src) && src.length > 16) {
        try {
            const bin = atob(src.replace(/\s/g, ""));
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new File([bytes], fileName, { type: fallbackType });
        } catch {
            /* not raw base64 */
        }
    }
    try {
        const blob = await (await fetch(src)).blob();
        return new File([blob], fileName, { type: blob.type || fallbackType });
    } catch {
        return null;
    }
};

/** Read one `/sdcard/` or `/saf/` file through CwsBridge (`storage:read`). */
export const readNativeStorageFile = async (
    virtualPath: string,
    opts?: { requestAccess?: boolean }
): Promise<File | null> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return null;
    const readOnce = async (): Promise<{ file: File | null; error: string }> => {
        const payload = {
            root: parsed.root,
            path: parsed.rel,
            ...mountFields(parsed)
        };
        const echo = await capacitorInvoke("storage:read", payload);
        const name = String(echo.name || virtualPath.split("/").filter(Boolean).pop() || "file");
        const error = String(echo.error || "");
        const file = await fileFromReadEcho(echo, name, { channel: "storage:read", payload });
        return { file, error };
    };
    let got = await readOnce();
    if (got.file) return got.file;
    /* WHY: Opening Settings mid-await pauses the WebView — Document path bar stayed on Loading. */
    if (opts?.requestAccess === false) return null;
    if (parsed.root === "sdcard" && isAllFilesPermissionError(got.error)) {
        const requested = await requestAllFilesAccessIfNeeded(got.error);
        if (requested) got = await readOnce();
    }
    return got.file;
};

const fileFromReadEcho = async (
    echo: Record<string, unknown>,
    fallbackName: string,
    chunkSource?: NativeChunkSource
): Promise<File | null> => {
    const name = String(echo.name || fallbackName || "file");
    const mime = String(echo.mime || echo.mimeType || "application/octet-stream");
    if (echo.chunked === true) {
        if (!chunkSource) return null;
        const bytes = await readNativeChunkedBytes(chunkSource, Number(echo.size));
        return bytes.length ? new File([bytes], name, { type: mime || "application/octet-stream" }) : null;
    }
    const hex = String(echo.hex || "");
    const fromHex = hex ? bytesFromCompactHex(hex) : null;
    if (fromHex) return new File([fromHex], name, { type: mime || "application/octet-stream" });
    const hasText = echo.text != null || echo.content != null;
    const text = hasText ? String(echo.text ?? echo.content ?? "") : "";
    /* WHY: reflect zero-byte text files as valid empty documents; only absent body is null. */
    if (hasText) return new File([text], name, { type: mime || "text/markdown" });
    const data = String(echo.data || echo.dataUrl || "");
    if (data) return dataUrlToFile(data, name, mime);
    return null;
};

export type CapacitorLoadedDocument = {
    content: string;
    name: string;
    mime: string;
    hex?: string;
    binary?: boolean;
    uri?: string;
    virtualPath?: string;
    stashedAt?: number;
};

/**
 * Canonical Capacitor document read (`document:load`).
 * INVARIANT: UTF-8 `content` or compact `hex` — no data: URLs.
 */
const documentFromLoadEcho = (echo: Record<string, unknown>): CapacitorLoadedDocument | null => {
    const nested = echo.echo && typeof echo.echo === "object"
        ? (echo.echo as Record<string, unknown>)
        : null;
    const content = String(echo.content ?? echo.text ?? nested?.content ?? nested?.text ?? "");
    const hex = String(echo.hex ?? nested?.hex ?? "").trim();
    const hasContent = echo.content != null || echo.text != null || nested?.content != null || nested?.text != null;
    if (!hasContent && !hex) return null;
    const virtualPath =
        String(echo.virtualPath || echo.path || nested?.virtualPath || nested?.path || "").trim()
        || toNativeStorageVirtualPath(String(echo.uri || echo.url || nested?.uri || nested?.url || ""));
    const binary =
        echo.binary === true
        || nested?.binary === true
        || echo.error === "binary"
        || nested?.error === "binary"
        || Boolean(hex && !content);
    return {
        content,
        hex: hex || undefined,
        binary,
        name: String(echo.name || echo.title || nested?.name || nested?.title || "document.txt"),
        mime: String(echo.mime || nested?.mime || (hex ? "application/octet-stream" : "text/plain")),
        uri: String(echo.uri || echo.url || nested?.uri || nested?.url || "").trim() || undefined,
        virtualPath: virtualPath || undefined,
        stashedAt: Number(echo.stashedAt || nested?.stashedAt || 0) || undefined
    };
};

export const fileFromCapacitorDocument = (doc: CapacitorLoadedDocument): File | null => {
    const name = String(doc.name || "file");
    const mime = String(doc.mime || "application/octet-stream");
    if (doc.hex) {
        const bytes = bytesFromCompactHex(doc.hex);
        if (bytes) return new File([bytes], name, { type: mime });
    }
    return new File([doc.content || ""], name, { type: mime || "text/plain" });
};

export const loadCapacitorDocument = async (input: {
    pending?: boolean;
    uri?: string;
    path?: string;
}): Promise<CapacitorLoadedDocument | null> => {
    const payload = {
        pending: Boolean(input.pending),
        uri: String(input.uri || "").trim(),
        url: String(input.uri || "").trim(),
        path: String(input.path || "").trim(),
        virtualPath: String(input.path || "").trim()
    };
    let echo = await capacitorInvoke("document:load", payload);
    if (echo.chunked === true) echo = await hydrateChunkedDocumentEcho(echo, payload);
    let doc = documentFromLoadEcho(echo);
    if (doc) return doc;
    const retryUri = payload.uri || String(echo.uri || echo.url || "").trim();
    const retryPath = payload.path || String(echo.virtualPath || echo.path || "").trim();
    const err = String(echo.error || "");
    /*
     * INVARIANT: only an actual all-files denial may open Settings, and only while
     * the permission is still off. Generic "unreadable"/"is-directory"/"timeout"
     * errors (folders, dead content:// grants) must never loop the user into Settings.
     */
    if ((retryUri || retryPath) && isAllFilesPermissionError(err)) {
        const requested = await requestAllFilesAccessIfNeeded(err);
        if (!requested) return null;
        if (input.pending) await capacitorInvoke("launcher:restash-share-file", {});
        const retryPayload = {
            pending: false,
            uri: retryUri,
            url: retryUri,
            path: retryPath,
            virtualPath: retryPath
        };
        echo = await capacitorInvoke("document:load", retryPayload);
        if (echo.chunked === true) echo = await hydrateChunkedDocumentEcho(echo, retryPayload);
        doc = documentFromLoadEcho(echo);
    }
    return doc;
};

/** ACTION_VIEW `content://` / `file://` — ContentResolver, then `/sdcard/` unwrap. */
export const readNativeStorageUri = async (uri: string): Promise<File | null> => {
    const target = String(uri || "").trim();
    if (!/^(?:content|file):/i.test(target)) return null;
    const payload = { uri: target };
    const echo = await capacitorInvoke("storage:read-uri", payload);
    const fromUri = await fileFromReadEcho(
        echo,
        target.split("/").filter(Boolean).pop() || "file",
        { channel: "storage:read-uri", payload }
    );
    if (fromUri) return fromUri;
    const mapped = toNativeStorageVirtualPath(target);
    if (mapped) return readNativeStorageFile(mapped, { requestAccess: false });
    return null;
};

/** content:// or file:// for Document ACTION_VIEW — do not read bytes. */
export const resolveNativeStorageUri = async (virtualPath: string): Promise<string> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return "";
    const echo = await capacitorInvoke("storage:uri", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed)
    });
    return String(echo.uri || echo.url || "").trim();
};

/** Put `/sdcard/` `/saf/` image on the Android clipboard (ClipData URI). */
export const copyNativeStorageImage = async (virtualPath: string): Promise<boolean> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return false;
    const echo = await capacitorInvoke("storage:copy-image", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed)
    });
    return echo.copied === true || echo.ok === true;
};

/** Bytes (data URL) → cache FileProvider URI → system clipboard. */
export const writeNativeClipboardImage = async (
    dataUrl: string,
    mimeType = "image/png",
    name = "image.png"
): Promise<boolean> => {
    const data = String(dataUrl || "").trim();
    if (!data) return false;
    const echo = await capacitorInvoke("clipboard:write-local-image", {
        data,
        mimeType: String(mimeType || "image/png"),
        name: String(name || "image.png")
    });
    return echo.copied === true || echo.ok === true;
};

const writeEchoOk = (echo: Record<string, unknown>): boolean =>
    echo.written === true || echo.ok === true;

/** Write UTF-8 text or raw bytes to `/sdcard/` or `/saf/` (creates parents + file). */
export const writeNativeStorageFile = async (
    virtualPath: string,
    content: NativeWriteContent,
    opts?: { mimeType?: string; requestAccess?: boolean }
): Promise<boolean> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return false;
    const payload = {
        root: parsed.root,
        path: parsed.rel,
        mimeType: String(opts?.mimeType || (content instanceof Uint8Array ? "application/octet-stream" : "text/markdown")),
        ...mountFields(parsed),
        ...nativeWriteFields(content)
    };
    const echo = await capacitorInvoke("storage:write", payload);
    if (writeEchoOk(echo)) return true;
    if (opts?.requestAccess === false) return false;
    if (parsed.root === "sdcard") {
        const error = String(echo.error || "");
        if (isAllFilesPermissionError(error)) {
            const requested = await requestAllFilesAccessIfNeeded(error);
            if (!requested) return false;
            const again = await capacitorInvoke("storage:write", payload);
            return writeEchoOk(again);
        }
    }
    return false;
};

/** Overwrite a remembered `content://` / `file://` from ACTION_CREATE_DOCUMENT. */
export const writeNativeStorageUri = async (uri: string, content: NativeWriteContent): Promise<boolean> => {
    const target = String(uri || "").trim();
    if (!target) return false;
    const echo = await capacitorInvoke("storage:write-uri", {
        uri: target,
        ...nativeWriteFields(content)
    });
    return writeEchoOk(echo);
};

export type NativeCreateDocumentResult = {
    ok: boolean;
    cancelled?: boolean;
    uri?: string;
};

const nativeBridgePlugin = (): { invoke?: Function } | null => {
    const g = globalThis as {
        __CWS_BRIDGE_PLUGIN__?: { invoke?: Function };
        Capacitor?: { Plugins?: { CwsBridge?: { invoke?: Function } } };
    };
    return g.__CWS_BRIDGE_PLUGIN__ || g.Capacitor?.Plugins?.CwsBridge || null;
};

/** WHY: Android MimeTypeMap maps `.ts` → `video/mp2t`. CREATE_DOCUMENT then
 * treats TypeScript as MPEG-TS or rewrites the extension. Octet-stream keeps the name. */
export const saveDocumentMimeForName = (filename: string, fallback = "text/markdown"): string => {
    const n = String(filename || "").trim().toLowerCase();
    if (/\.(tsx?|mts|cts|jsx?|mjs|cjs|css|scss|sass|less|vue|svelte|json|xml|ya?ml|sh|bash|py|rs|go|java|kt)$/.test(n)) {
        return "application/octet-stream";
    }
    if (n.endsWith(".md") || n.endsWith(".markdown")) return "text/markdown";
    if (n.endsWith(".txt") || n.endsWith(".log") || n.endsWith(".csv")) return "text/plain";
    if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
    if (n.endsWith(".svg")) return "image/svg+xml";
    if (n.endsWith(".svgz")) return "application/gzip";
    return fallback;
};

const mimeFromSavePickerOptions = (options?: {
    suggestedName?: string;
    types?: Array<{ accept?: Record<string, string[]> }>;
}): string => {
    const name = String(options?.suggestedName || "").trim();
    const fromName = saveDocumentMimeForName(name, "");
    if (fromName) return fromName;
    const accept = options?.types?.[0]?.accept;
    if (accept && typeof accept === "object") {
        const first = Object.keys(accept).find((key) => key && key !== "*/*" && !key.startsWith("video/"));
        if (first) return first;
    }
    return "text/markdown";
};

const invokeCreateDocument = async (
    filename: string,
    content: NativeWriteContent,
    mimeType: string
): Promise<NativeCreateDocumentResult> => {
    const plugin = nativeBridgePlugin();
    if (typeof plugin?.invoke !== "function") return { ok: false };
    const r = (await Promise.resolve(plugin.invoke({
        channel: "storage:create-document",
        payload: { name: filename, mimeType, ...nativeWriteFields(content) }
    })) as { ok?: boolean; error?: string; echo?: { uri?: string; written?: boolean; error?: string; ok?: boolean } } | null);
    const echo = (r?.echo || {}) as Record<string, unknown>;
    const err = String(echo.error || r?.error || "");
    if (/cancel/i.test(err)) return { ok: false, cancelled: true };
    const uri = String(echo.uri || echo.url || "").trim();
    const hasBody = content instanceof Uint8Array ? content.length > 0 : Boolean(content);
    if (uri && hasBody && echo.written !== true) {
        if (await writeNativeStorageUri(uri, content)) return { ok: true, uri };
    }
    const ok = r?.ok !== false && (echo.written === true || echo.ok === true || Boolean(uri));
    return ok ? { ok: true, uri: uri || undefined } : { ok: false };
};

type NativeSaveHandle = FileSystemFileHandle & { __cwsNativeUri?: string };

const nativeFileHandle = (uri: string, name: string): NativeSaveHandle => {
    const chunks: BlobPart[] = [];
    const handle = {
        kind: "file" as const,
        name,
        __cwsNativeUri: uri,
        queryPermission: async () => "granted" as const,
        requestPermission: async () => "granted" as const,
        getFile: async () => new File([], name),
        createWritable: async () => ({
            write: async (chunk: BlobPart | { type?: string; data?: BlobPart }) => {
                const data = chunk && typeof chunk === "object" && "data" in chunk ? chunk.data : chunk;
                if (data != null && (typeof data === "string" || data instanceof Blob || ArrayBuffer.isView(data) || data instanceof ArrayBuffer)) {
                    chunks.push(data as BlobPart);
                }
            },
            close: async () => {
                const blob = new Blob(chunks);
                chunks.length = 0;
                const bytes = new Uint8Array(await blob.arrayBuffer());
                if (!(await writeNativeStorageUri(uri, bytes))) {
                    throw new DOMException("Write failed.", "InvalidStateError");
                }
            },
            abort: async () => {
                chunks.length = 0;
            }
        })
    };
    return handle as NativeSaveHandle;
};

/**
 * Capacitor stand-in for `showSaveFilePicker`: ACTION_CREATE_DOCUMENT, then write.
 * WHY: Android WebView has no FSA picker; this call waits on the system sheet (no 12s cap).
 */
export const createNativeStorageDocument = async (
    filename: string,
    content: NativeWriteContent,
    mimeType = "text/markdown"
): Promise<NativeCreateDocumentResult> => {
    if (!isNativeStorageAvailable()) return { ok: false };
    const name = String(filename || "document.md").trim() || "document.md";
    return invokeCreateDocument(name, content, mimeType || saveDocumentMimeForName(name));
};

export const nativeUriFromSaveHandle = (handle: FileSystemFileHandle | null | undefined): string =>
    String((handle as NativeSaveHandle | null | undefined)?.__cwsNativeUri || "").trim();

export const nativeHandleFromUri = (uri: string, name: string): FileSystemFileHandle | null => {
    const target = String(uri || "").trim();
    if (!target) return null;
    return nativeFileHandle(target, String(name || "document.md").trim() || "document.md");
};

export type NativeOpenDocumentResult = {
    ok: boolean;
    cancelled?: boolean;
    uri?: string;
    virtualPath?: string;
    name?: string;
    file?: File | null;
};

/** ACTION_OPEN_DOCUMENT — persist write grant and map primary: files to `/sdcard/…`. */
export const openNativeStorageDocument = async (): Promise<NativeOpenDocumentResult> => {
    if (!isNativeStorageAvailable()) return { ok: false };
    const plugin = nativeBridgePlugin();
    if (typeof plugin?.invoke !== "function") return { ok: false };
    const r = (await Promise.resolve(plugin.invoke({
        channel: "storage:open-document",
        payload: {}
    })) as { ok?: boolean; error?: string; echo?: Record<string, unknown> } | null);
    const rawEcho = r?.echo && typeof r.echo === "object" ? (r.echo as Record<string, unknown>) : (r as Record<string, unknown> | null);
    const echo = (rawEcho || {}) as Record<string, unknown>;
    const err = String(echo.error || r?.error || "");
    if (/cancel/i.test(err)) return { ok: false, cancelled: true };
    const uri = String(echo.uri || echo.url || "").trim();
    const virtualPath = String(echo.virtualPath || echo.path || "").trim()
        || toNativeStorageVirtualPath(uri);
    const name = String(echo.name || virtualPath.split("/").filter(Boolean).pop() || "document.md");
    const mime = String(echo.mime || echo.mimeType || "text/markdown");
    let file: File | null = null;
    if (echo.chunked === true) {
        try {
            let bytes: Uint8Array | null = null;
            if (uri) {
                bytes = await readNativeChunkedBytes({ channel: "storage:read-uri", payload: { uri } }, Number(echo.size));
            } else if (virtualPath) {
                const parsed = parseNativeStoragePath(virtualPath);
                if (parsed) {
                    bytes = await readNativeChunkedBytes(
                        {
                            channel: "storage:read",
                            payload: { root: parsed.root, path: parsed.rel, ...mountFields(parsed) }
                        },
                        Number(echo.size)
                    );
                }
            }
            if (bytes && bytes.length) file = new File([bytes], name, { type: mime || "application/octet-stream" });
        } catch {
            file = null;
        }
    } else {
        const hasText = echo.text != null || echo.content != null;
        const text = hasText ? String(echo.text ?? echo.content ?? "") : "";
        if (hasText) file = new File([text], name, { type: mime || "text/markdown" });
        else if (uri) {
            const loaded = await loadCapacitorDocument({ uri, path: virtualPath });
            if (loaded?.hex) {
                const bytes = bytesFromCompactHex(loaded.hex);
                if (bytes) file = new File([bytes], name, { type: mime || "application/octet-stream" });
            } else if (loaded?.content) {
                file = new File([loaded.content], name, { type: mime || "text/markdown" });
            }
        }
    }
    const ok = r?.ok !== false && Boolean(file);
    return {
        ok,
        uri: uri || undefined,
        virtualPath: virtualPath || undefined,
        name,
        file
    };
};

/**
 * Overwrite WebView `showSaveFilePicker` (stub / NotAllowedError) with ACTION_CREATE_DOCUMENT.
 * INVARIANT: only on Capacitor; web/PWA/CRX keep the browser picker.
 */
export const installNativeShowSaveFilePicker = (): boolean => {
    if (!isNativeStorageAvailable()) return false;
    const g = globalThis as {
        showSaveFilePicker?: (opts?: Record<string, unknown>) => Promise<FileSystemFileHandle>;
        __CWS_NATIVE_SAVE_PICKER__?: boolean;
    };
    if (g.__CWS_NATIVE_SAVE_PICKER__ && typeof g.showSaveFilePicker === "function") return true;
    g.showSaveFilePicker = async (options?: Record<string, unknown>) => {
        const opts = (options || {}) as {
            suggestedName?: string;
            types?: Array<{ accept?: Record<string, string[]> }>;
        };
        const name = String(opts.suggestedName || "document.md").trim() || "document.md";
        const mime = mimeFromSavePickerOptions(opts);
        const created = await invokeCreateDocument(name, "", mime);
        if (created.cancelled) {
            throw new DOMException("The user aborted a request.", "AbortError");
        }
        if (!created.uri) {
            throw new DOMException("Could not create file.", "InvalidStateError");
        }
        return nativeFileHandle(created.uri, name);
    };
    g.__CWS_NATIVE_SAVE_PICKER__ = true;
    return true;
};

/** Delete a `/sdcard/` or `/saf/` file or folder through CwsBridge (`storage:delete`). */
export const removeNativeStorage = async (virtualPath: string): Promise<void> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) throw new Error("not native storage");
    const plugin = (globalThis as { Capacitor?: { Plugins?: { CwsBridge?: { invoke?: Function } } } })
        .Capacitor?.Plugins?.CwsBridge;
    if (typeof plugin?.invoke !== "function") throw new Error("no native storage");
    const r = (await plugin.invoke({
        channel: "storage:delete",
        payload: { root: parsed.root, path: parsed.rel, ...mountFields(parsed) }
    })) as { ok?: boolean; echo?: { deleted?: boolean; error?: string; ok?: boolean } };
    const echo = r?.echo || {};
    if (r?.ok === false || echo.deleted !== true) {
        throw new Error(String(echo.error || "delete failed"));
    }
};

/** ACTION_SEND chooser — Android share sheet, no JS byte hop. */
export const shareNativeStorageFile = async (
    virtualPath: string,
    opts: { mimeType?: string; title?: string; packageName?: string } = {}
): Promise<boolean> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return false;
    const mimeType = String(opts.mimeType || "").trim();
    const title = String(opts.title || "Share").trim();
    const packageName = String(opts.packageName || "").trim();
    const echo = await capacitorInvoke("storage:share", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed),
        ...(mimeType ? { mimeType } : {}),
        ...(title ? { title } : {}),
        ...(packageName ? { packageName } : {})
    });
    return echo.opened === true || echo.sent === true || echo.ok === true;
};

/** Absolute `/storage/emulated/0/…` or SAF `content://` URI. */
export const resolveNativeStorageRealPath = async (virtualPath: string): Promise<string> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return "";
    const echo = await capacitorInvoke("storage:realpath", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed)
    });
    return String(echo.path || echo.uri || echo.url || "").trim();
};

/**
 * WHY: Capacitor Explorer must open `/sdcard/` / `/saf/` in one native hop
 * (FileProvider + SEND/VIEW). Reading bytes in JS then hopping URI often never launches.
 */
export const openNativeStorageFile = async (
    virtualPath: string,
    opts: { chooser?: boolean; packageName?: string; mimeType?: string; title?: string } = {}
): Promise<boolean> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return false;
    const packageName = String(opts.packageName || "").trim();
    const mimeType = String(opts.mimeType || "").trim();
    const title = String(opts.title || (packageName ? "Open" : "Open with")).trim();
    const echo = await capacitorInvoke("storage:open", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed),
        chooser: packageName ? opts.chooser === true : opts.chooser !== false,
        ...(packageName ? { packageName } : {}),
        ...(mimeType ? { mimeType } : {}),
        ...(title ? { title } : {})
    });
    if (echo.opened === true || echo.sent === true || echo.ok === true) return true;
    const err = String(echo.error || "");
    if (isAllFilesPermissionError(err)) await requestAllFilesAccessIfNeeded(err);
    return false;
};

/**
 * WHY: Explorer "Install APK" must hand the system installer a native
 * FileProvider URI without reading APK bytes through the WebView.
 */
export const installNativeStorageApk = async (
    virtualPath: string
): Promise<{ ok: boolean; message: string }> => {
    if (!/\.apk$/i.test(String(virtualPath || "").trim())) {
        return { ok: false, message: "Not an APK file" };
    }
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) {
        return { ok: false, message: "APK install requires /sdcard/ or SAF storage on Android" };
    }
    const echo = await capacitorInvoke(
        "storage:install-apk",
        {
            root: parsed.root,
            path: parsed.rel,
            ...mountFields(parsed)
        },
        120_000
    );
    if (echo.launchedInstaller === true) {
        return { ok: true, message: "Installer launched — confirm on the system prompt." };
    }
    const err = String(echo.error || "");
    if (err === "no-bridge") {
        return { ok: false, message: "APK install is only available in the Android app" };
    }
    if (/all-files-required/i.test(err)) {
        await requestAllFilesAccessIfNeeded(err);
        return { ok: false, message: "All-files access required — grant it and try again" };
    }
    return { ok: false, message: err || "Could not install APK" };
};

/**
 * WHY: Document / Process do not import Explorer path-router, so `provide("/sdcard/…")`
 * had no backend and the viewer stayed empty.
 */
export const ensureNativeStorageProvide = async (): Promise<void> => {
    if (!isNativeStorageAvailable()) return;
    try {
        const { registerProvideBackend } = await import("@fest-lib/lure");
        const { registerMarkdownFilePicker } = await import("@fest-lib/lure/markdown-assets");
        registerMarkdownFilePicker(async () => {
            const opened = await openNativeStorageDocument();
            if (opened.cancelled) return null;
            if (!opened.ok || !opened.file) return undefined;
            return {
                file: opened.file,
                sidecars: [],
                virtualPath: opened.virtualPath || null,
                handle: opened.uri ? nativeHandleFromUri(opened.uri, opened.file.name) : null
            };
        });
        const bind = (root: "/sdcard/" | "/saf/" | "/saf-mounts/"): void => {
            registerProvideBackend({
                root,
                list: async (path) => {
                    const parsed = parseNativeStoragePath(String(path || root));
                    if (root === "/saf-mounts/" && (!parsed || !parsed.mountId)) {
                        const mounts = await listSafMounts();
                        return mounts.map((mount) => ({
                            name: mount.label,
                            kind: "directory" as const,
                            path: mount.path
                        }));
                    }
                    const rows = await listNativeStorage(
                        parsed?.root || (root === "/saf/" || root === "/saf-mounts/" ? "saf" : "sdcard"),
                        parsed?.rel || "/",
                        parsed?.mountId || ""
                    );
                    const base = String(path || root).endsWith("/") ? String(path || root) : `${path || root}/`;
                    return rows
                        .filter((row) => row?.name)
                        .map((row) => ({
                            name: String(row.name),
                            kind: row.kind === "directory" ? "directory" : "file",
                            path: row.path || `${base}${row.name}${row.kind === "directory" ? "/" : ""}`
                        }));
                },
                readFile: (path) => readNativeStorageFile(path),
                writeFile: async (path, file) => {
                    const text = await file.text().catch(() => "");
                    return writeNativeStorageFile(path, text, { mimeType: file.type || "text/markdown" });
                }
            });
        };
        bind("/sdcard/");
        bind("/saf/");
        bind("/saf-mounts/");
    } catch {
        /* web / lure missing */
    }
};

export const pickSafTree = async (): Promise<string> => {
    if (api?.pickSaf) return api.pickSaf();
    const echo = await capacitorInvoke("storage:pick-saf", {});
    return String(echo.uri || echo.treeUri || "");
};

const safMountFromEcho = (echo: Record<string, unknown>): SafMount | null => {
    const uri = String(echo.uri || echo.treeUri || "").trim();
    if (!uri) return null;
    const id = String(echo.id || "").trim();
    const label = String(echo.label || echo.name || "").trim() || "SAF folder";
    return {
        id,
        label,
        uri,
        path: String(echo.path || (id ? `/saf-mounts/${id}/` : "")).trim(),
        primary: echo.primary === true
    };
};

/** Pick a SAF folder and return its persisted mount descriptor (id/label/path). */
export const pickSafMount = async (): Promise<SafMount | null> => {
    if (api?.pickSafMount) return api.pickSafMount();
    const echo = await capacitorInvoke("storage:pick-saf", {});
    return safMountFromEcho(echo);
};

export const listSafMounts = async (): Promise<SafMount[]> => {
    if (api?.listSafMounts) return api.listSafMounts();
    const echo = await capacitorInvoke("storage:saf-mounts", {});
    const rows = (echo.mounts || echo.entries) as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(rows)) return [];
    return rows
        .map((row) => ({
            id: String(row.id || "").trim(),
            label: String(row.label || row.name || "").trim() || "SAF folder",
            uri: String(row.uri || "").trim(),
            path: String(row.path || (row.id ? `/saf-mounts/${String(row.id).trim()}/` : "")).trim(),
            primary: row.primary === true
        }))
        .filter((row) => row.id && row.path);
};

export const removeSafMount = async (id: string): Promise<boolean> => {
    if (api?.removeSafMount) return api.removeSafMount(id);
    const target = String(id || "").trim();
    if (!target) return false;
    const echo = await capacitorInvoke("storage:remove-saf-mount", { id: target });
    return echo.removed === true || echo.ok === true;
};

type NativeItemRef = { root: NativeRoot; path: string; mountId?: string };

const nativeItemRef = (virtualPath: string): NativeItemRef | null => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) return null;
    return {
        root: parsed.root,
        path: parsed.rel,
        ...(parsed.mountId ? { mountId: parsed.mountId } : {})
    };
};

const nativeFlatFields = (prefix: string, parsed: ParsedNativePath): Record<string, unknown> => ({
    [`${prefix}Root`]: parsed.root,
    [`${prefix}Path`]: parsed.rel,
    ...(parsed.mountId ? { [`${prefix}MountId`]: parsed.mountId } : {})
});

/** Create a native directory (parents included) under /sdcard/ or a SAF mount. */
export const nativeMkdir = async (virtualPath: string): Promise<void> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) throw new Error("not native storage");
    const echo = await capacitorInvoke("storage:mkdir", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed)
    });
    if (echo.ok === false || echo.created !== true) {
        throw new Error(String(echo.error || "mkdir failed"));
    }
};

/** Rename one native file/folder in place (single path segment newName). */
export const nativeRename = async (virtualPath: string, newName: string): Promise<void> => {
    const parsed = parseNativeStoragePath(virtualPath);
    if (!parsed) throw new Error("not native storage");
    const name = String(newName || "").trim();
    if (!name) throw new Error("bad name");
    const echo = await capacitorInvoke("storage:rename", {
        root: parsed.root,
        path: parsed.rel,
        ...mountFields(parsed),
        newName: name
    });
    if (echo.ok === false || echo.renamed !== true) {
        throw new Error(String(echo.error || "rename failed"));
    }
};

/** Copy one native file/folder (recursively) to another native path. */
export const nativeCopy = async (fromPath: string, toPath: string): Promise<void> => {
    const from = parseNativeStoragePath(fromPath);
    const to = parseNativeStoragePath(toPath);
    if (!from || !to) throw new Error("not native storage");
    const echo = await capacitorInvoke("storage:copy", {
        ...nativeFlatFields("from", from),
        ...nativeFlatFields("to", to)
    });
    if (echo.ok === false || echo.copied !== true) {
        throw new Error(String(echo.error || "copy failed"));
    }
};

/** Move one native file/folder (recursively) to another native path. */
export const nativeMove = async (fromPath: string, toPath: string): Promise<void> => {
    const from = parseNativeStoragePath(fromPath);
    const to = parseNativeStoragePath(toPath);
    if (!from || !to) throw new Error("not native storage");
    const echo = await capacitorInvoke("storage:move", {
        ...nativeFlatFields("from", from),
        ...nativeFlatFields("to", to)
    });
    if (echo.ok === false || echo.moved !== true) {
        throw new Error(String(echo.error || "move failed"));
    }
};

export type NativeZipResult = {
    ok: boolean;
    path?: string;
    name?: string;
    error?: string;
};

/** Zip selected native files/folders into destDir/name (Java ZipOutputStream). */
export const createNativeZipArchive = async (
    itemPaths: string[],
    destDir: string,
    name: string
): Promise<NativeZipResult> => {
    const dest = parseNativeStoragePath(destDir);
    if (!dest) return { ok: false, error: "not native storage" };
    const fileName = String(name || "archive.zip").trim() || "archive.zip";
    const baseRel = dest.rel === "/" ? "" : dest.rel.replace(/^\/+|\/+$/g, "");
    const destRel = `${baseRel ? `${baseRel}/` : ""}${fileName}`;
    const items: NativeItemRef[] = [];
    for (const itemPath of itemPaths) {
        const ref = nativeItemRef(itemPath);
        if (ref) items.push(ref);
    }
    if (!items.length) return { ok: false, error: "no items" };
    const echo = await capacitorInvoke("storage:zip", {
        ...nativeFlatFields("dest", { ...dest, rel: destRel }),
        items
    });
    if (echo.ok === false || echo.written !== true) {
        return { ok: false, error: String(echo.error || "zip failed") };
    }
    const prefix =
        dest.root === "sdcard"
            ? "/sdcard/"
            : dest.mountId
              ? `/saf-mounts/${dest.mountId}/`
              : "/saf/";
    return {
        ok: true,
        name: fileName,
        path: `${prefix}${destRel}`
    };
};

/** ACTION_SEND_MULTIPLE for selected native files (expands dirs one level in Java). */
export const shareNativeStorageFiles = async (
    virtualPaths: string[],
    opts: { mimeType?: string; title?: string; packageName?: string } = {}
): Promise<boolean> => {
    const items: NativeItemRef[] = [];
    for (const virtualPath of virtualPaths) {
        const ref = nativeItemRef(virtualPath);
        if (ref) items.push(ref);
    }
    if (!items.length) return false;
    const mimeType = String(opts.mimeType || "").trim();
    const title = String(opts.title || "Share").trim();
    const packageName = String(opts.packageName || "").trim();
    const echo = await capacitorInvoke("storage:share-many", {
        items,
        ...(mimeType ? { mimeType } : {}),
        ...(title ? { title } : {}),
        ...(packageName ? { packageName } : {})
    });
    return echo.opened === true || echo.sent === true || echo.ok === true;
};

export const getAllFilesStatus = async (): Promise<AllFilesStatus> => {
    if (api?.allFilesStatus) return api.allFilesStatus();
    const echo = await capacitorInvoke("storage:all-files-status", {});
    return {
        allFilesAccess: echo.allFilesAccess === true,
        runtimeGranted: echo.runtimeGranted === true,
        note: echo.note ? String(echo.note) : undefined
    };
};

export const isAllFilesPermissionError = (error: string | null | undefined): boolean => {
    const text = String(error || "");
    if (!text || /timeout/i.test(text)) return false;
    return /all-files-required|permission|EACCES|denied/i.test(text);
};

let lastAllFilesRequestAt = 0;
let allFilesRequestInFlight: Promise<boolean> | null = null;
const ALL_FILES_REQUEST_COOLDOWN_MS = 2000;

/**
 * Guarded auto-request used by error recovery paths.
 * INVARIANT: never open Settings when access is already granted, on non-permission
 * errors, or repeatedly from resume/visibility loops.
 */
export const requestAllFilesAccessIfNeeded = async (
    error?: string | null
): Promise<boolean> => {
    if (error != null && !isAllFilesPermissionError(error)) return false;
    if (allFilesRequestInFlight) return false;
    const status = await getAllFilesStatus().catch(() => null);
    if (!status || status.allFilesAccess) return false;
    const now = Date.now();
    if (now - lastAllFilesRequestAt < ALL_FILES_REQUEST_COOLDOWN_MS) return false;
    lastAllFilesRequestAt = now;
    allFilesRequestInFlight = (async () => {
        try {
            return await requestAllFilesAccess();
        } catch {
            return false;
        } finally {
            allFilesRequestInFlight = null;
        }
    })();
    return allFilesRequestInFlight;
};

export const requestAllFilesAccess = async (): Promise<boolean> => {
    if (api?.requestAllFiles) return api.requestAllFiles();
    const echo = await capacitorInvoke("storage:all-files-request", {});
    return echo.ok === true || echo.opened === true;
};

export const canShowDirectoryPicker = (): boolean =>
    typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

export const pickBrowserDirectory = async (): Promise<FileSystemDirectoryHandle | null> => {
    const pick = (globalThis as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle> })
        .showDirectoryPicker;
    if (typeof pick !== "function") return null;
    try {
        return await pick({ mode: "readwrite" });
    } catch {
        return null;
    }
};
