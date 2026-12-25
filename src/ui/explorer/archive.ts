/*
 * Filename: archive.ts
 * FullPath: modules/projects/fl.ui/src/ui/explorer/archive.ts
 * FIND:explorer-archive
 * Reason: Multi-select ZIP creation — Java ZipOutputStream on Capacitor, store-ZIP fallback on OPFS/other backends.
 */

import { normalizeVirtualPath } from "./fs-backend.js";
import { resolveFsBackend } from "./path-router.js";
import {
    createNativeZipArchive,
    isNativeStorageAvailable
} from "./storage-bridge.js";

export type ExplorerZipItem = {
    path: string;
    name: string;
    kind: "file" | "directory";
};

export type ExplorerZipResult = {
    ok: boolean;
    path?: string;
    name?: string;
    message: string;
};

const NATIVE_PATH = /^\/(?:sdcard|saf|saf-mounts)(?:\/|$)/i;

const isNativeZipPath = (path: string): boolean => NATIVE_PATH.test(String(path || "").trim());

const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = crcTable[(c ^ bytes[i]) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
};

const dosDateTime = (date = new Date()): { time: number; date: number } => {
    const year = Math.max(1980, date.getFullYear());
    const time =
        ((date.getHours() & 0x1f) << 11) |
        ((date.getMinutes() & 0x3f) << 5) |
        ((Math.floor(date.getSeconds() / 2)) & 0x1f);
    const day =
        (((year - 1980) & 0x7f) << 9) |
        (((date.getMonth() + 1) & 0x0f) << 5) |
        (date.getDate() & 0x1f);
    return { time, date: day };
};

const writeU16 = (view: DataView, offset: number, value: number): void => {
    view.setUint16(offset, value & 0xffff, true);
};

const writeU32 = (view: DataView, offset: number, value: number): void => {
    view.setUint32(offset, value >>> 0, true);
};

/** Store-method ZIP (UTF-8 names, no compression) — compatible with Android/desktop unzippers. */
export const buildStoreZip = (
    entries: Array<{ name: string; data: Uint8Array }>
): Uint8Array => {
    const encoder = new TextEncoder();
    const stamp = dosDateTime();
    const parts: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBytes = encoder.encode(entry.name.replace(/\\/g, "/"));
        const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(0);
        const crc = crc32(data);
        const local = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(local.buffer);
        writeU32(lv, 0, 0x04034b50);
        writeU16(lv, 4, 20);
        writeU16(lv, 6, 0x0800);
        writeU16(lv, 8, 0);
        writeU16(lv, 10, stamp.time);
        writeU16(lv, 12, stamp.date);
        writeU32(lv, 14, crc);
        writeU32(lv, 18, data.length);
        writeU32(lv, 22, data.length);
        writeU16(lv, 26, nameBytes.length);
        writeU16(lv, 28, 0);
        local.set(nameBytes, 30);
        parts.push(local);
        if (data.length) parts.push(data);

        const centralHeader = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(centralHeader.buffer);
        writeU32(cv, 0, 0x02014b50);
        writeU16(cv, 4, 20);
        writeU16(cv, 6, 20);
        writeU16(cv, 8, 0x0800);
        writeU16(cv, 10, 0);
        writeU16(cv, 12, stamp.time);
        writeU16(cv, 14, stamp.date);
        writeU32(cv, 16, crc);
        writeU32(cv, 20, data.length);
        writeU32(cv, 24, data.length);
        writeU16(cv, 28, nameBytes.length);
        writeU16(cv, 30, 0);
        writeU16(cv, 32, 0);
        writeU16(cv, 34, 0);
        writeU16(cv, 36, 0);
        writeU32(cv, 38, 0);
        writeU32(cv, 42, offset);
        centralHeader.set(nameBytes, 46);
        central.push(centralHeader);

        offset += local.length + data.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const row of central) {
        parts.push(row);
        centralSize += row.length;
    }
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    writeU32(ev, 0, 0x06054b50);
    writeU16(ev, 4, 0);
    writeU16(ev, 6, 0);
    writeU16(ev, 8, entries.length);
    writeU16(ev, 10, entries.length);
    writeU32(ev, 12, centralSize);
    writeU32(ev, 16, centralOffset);
    writeU16(ev, 20, 0);
    parts.push(eocd);

    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of parts) {
        out.set(part, pos);
        pos += part.length;
    }
    return out;
};

const readBackendBytes = async (path: string): Promise<Uint8Array | null> => {
    const backend = resolveFsBackend(path);
    if (typeof backend?.readFile === "function") {
        const file = await backend.readFile(path).catch(() => null);
        if (file) return new Uint8Array(await file.arrayBuffer());
    }
    try {
        const { provide } = await import("@fest-lib/lure");
        const provided = await provide(path).catch(() => null);
        if (provided instanceof File) return new Uint8Array(await provided.arrayBuffer());
    } catch {
        /* optional */
    }
    return null;
};

const collectZipEntries = async (
    path: string,
    entryName: string,
    kind: "file" | "directory",
    out: Array<{ name: string; data: Uint8Array }>
): Promise<void> => {
    const clean = normalizeVirtualPath(path, kind === "directory");
    const name = entryName.replace(/^\/+/, "");
    if (kind === "directory") {
        const dirName = name.endsWith("/") ? name : `${name}/`;
        out.push({ name: dirName, data: new Uint8Array(0) });
        const backend = resolveFsBackend(clean);
        const rows = (await backend?.list?.(clean).catch(() => [])) || [];
        for (const row of rows) {
            const childPath = row.path || `${clean}${row.name}${row.kind === "directory" ? "/" : ""}`;
            await collectZipEntries(childPath, `${dirName}${row.name}`, row.kind, out);
        }
        return;
    }
    const bytes = await readBackendBytes(clean);
    if (!bytes) throw new Error(`Could not read ${name}`);
    out.push({ name, data: bytes });
};

export const createExplorerZipArchive = async (
    items: ExplorerZipItem[],
    destDir: string,
    name: string
): Promise<ExplorerZipResult> => {
    const fileName = String(name || "archive.zip").trim() || "archive.zip";
    if (!items.length) return { ok: false, message: "No items selected" };
    const dir = normalizeVirtualPath(destDir || "/", true);
    const destPath = `${dir}${fileName}`;
    const nativeRoute =
        isNativeStorageAvailable() &&
        isNativeZipPath(dir) &&
        items.every((item) => isNativeZipPath(item.path));
    if (nativeRoute) {
        const result = await createNativeZipArchive(
            items.map((item) => item.path),
            dir,
            fileName
        );
        if (!result.ok) return { ok: false, message: result.error || "ZIP failed" };
        return {
            ok: true,
            path: result.path || destPath,
            name: result.name || fileName,
            message: `Created ${fileName}`
        };
    }
    try {
        const entries: Array<{ name: string; data: Uint8Array }> = [];
        for (const item of items) {
            await collectZipEntries(
                item.path,
                item.name || item.path.split("/").filter(Boolean).pop() || "item",
                item.kind,
                entries
            );
        }
        const bytes = buildStoreZip(entries);
        const backend = resolveFsBackend(dir);
        if (typeof backend?.writeFile !== "function") {
            return { ok: false, message: "This folder is read-only" };
        }
        await backend.writeFile(dir, new File([bytes as unknown as BlobPart], fileName, { type: "application/zip" }));
        return {
            ok: true,
            path: destPath,
            name: fileName,
            message: `Created ${fileName}`
        };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
};
