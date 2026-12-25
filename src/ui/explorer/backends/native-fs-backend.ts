/*
 * Filename: native-fs-backend.ts
 * FullPath: modules/projects/fl.ui/src/ui/explorer/backends/native-fs-backend.ts
 * Change date and time: 12.42.00_30.08.2026
 * Reason: Capacitor /sdcard/ /saf/ /saf-mounts/ backends via storage IPC.
 */

import { normalizeVirtualPath, type FileEntryLike, type FsBackend } from "../fs-backend.js";
import {
    listNativeStorage,
    listSafMounts,
    nativeMkdir,
    nativeMove,
    nativeRename,
    readNativeStorageFile,
    removeNativeStorage,
    writeNativeStorageFile,
    type StorageEntry
} from "../storage-bridge.js";

const toEntries = (path: string, rows: StorageEntry[]): FileEntryLike[] => {
    const base = normalizeVirtualPath(path, true);
    return rows
        .filter((row) => row?.name)
        .map((row) => {
            const kind = row.kind === "directory" ? "directory" : "file";
            return {
                name: String(row.name),
                kind,
                path: row.path || `${base}${row.name}${kind === "directory" ? "/" : ""}`,
                size: typeof row.size === "number" ? row.size : undefined,
                lastModified: typeof row.lastModified === "number" ? row.lastModified : undefined
            };
        });
};

const parseNativeRoot = (root: "/sdcard/" | "/saf/" | "/saf-mounts/", path: string) => {
    const normalized = normalizeVirtualPath(path, true);
    if (root === "/saf-mounts/") {
        const rest = normalized.startsWith("/saf-mounts/") ? normalized.slice("/saf-mounts/".length) : "";
        if (!rest) return null;
        const slash = rest.indexOf("/");
        const mountId = slash >= 0 ? rest.slice(0, slash) : rest;
        const rel = slash >= 0 ? rest.slice(slash) : "/";
        return mountId ? { mountId, rel: rel || "/" } : null;
    }
    const rel = normalized.slice(root.length - 1) || "/";
    return { mountId: "", rel };
};

const nativeList = async (root: "/sdcard/" | "/saf/" | "/saf-mounts/", path: string) => {
    if (root === "/saf-mounts/" && normalizeVirtualPath(path, true) === "/saf-mounts/") {
        const mounts = await listSafMounts().catch(() => []);
        return mounts.map((mount) => ({
            name: mount.label,
            kind: "directory" as const,
            path: mount.path
        }));
    }
    const parsed = parseNativeRoot(root, path);
    if (!parsed) return [];
    const rows = await listNativeStorage(
        root === "/sdcard/" ? "sdcard" : "saf",
        parsed.rel,
        parsed.mountId
    );
    return toEntries(path, rows);
};

export const createNativeFsBackend = (
    root: "/sdcard/" | "/saf/" | "/saf-mounts/"
): FsBackend => ({
    root,
    writable: true,
    async list(path: string) {
        return nativeList(root, path);
    },
    async readFile(path: string) {
        return readNativeStorageFile(path);
    },
    async writeFile(parentPath: string, file: File) {
        const base = normalizeVirtualPath(parentPath, true);
        const name = String(file?.name || `file-${Date.now()}`).trim();
        const target = `${base}${name}`;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const ok = await writeNativeStorageFile(target, bytes, {
            mimeType: file.type || "application/octet-stream"
        });
        if (!ok) throw new Error("write failed");
    },
    async mkdir(parentPath: string, name: string) {
        const base = normalizeVirtualPath(parentPath, true);
        const folder = String(name || "").trim();
        if (!folder) return;
        await nativeMkdir(`${base}${folder}/`);
    },
    async rename(path: string, newName: string) {
        await nativeRename(path, newName);
    },
    async move(fromPath: string, toDirPath: string) {
        const source = normalizeVirtualPath(fromPath, fromPath.endsWith("/"));
        const dir = normalizeVirtualPath(toDirPath, true);
        const isDir = fromPath.endsWith("/");
        const name = source.split("/").filter(Boolean).pop() || "";
        if (!name) return;
        await nativeMove(source, `${dir}${name}${isDir ? "/" : ""}`);
    },
    async remove(path: string, _recursive?: boolean) {
        await removeNativeStorage(path);
    }
});

/** `/saf-mounts/` lists persisted SAF trees and delegates each mount subtree to native ops. */
export const createNativeSafMountsBackend = (): FsBackend => {
    const backend = createNativeFsBackend("/saf-mounts/");
    return {
        ...backend,
        root: "/saf-mounts/",
        async list(path: string) {
            return nativeList("/saf-mounts/", path);
        },
        async remove(path: string, recursive?: boolean) {
            await removeNativeStorage(path);
            void recursive;
        }
    };
};
