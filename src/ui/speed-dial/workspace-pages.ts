/*
 * Filename: workspace-pages.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/workspace-pages.ts
 * Change date and time: 22.36.00_23.08.2026
 * Reason for changes: Side snapshots keep appearance; data: icons go to a pointer store.
 * FIND:workspace-pages
 */

import { resolveFsBackend } from "#fl-ui/explorer/path-router";
import {
    addClonedSpeedDialItem,
    applySpeedDialSnapshot,
    captureSpeedDialSnapshot,
    cloneSpeedDialItemPacked,
    packSpeedDialItem,
    persistSpeedDialItems,
    persistSpeedDialMeta,
    restorePackedSpeedDialItem,
    persistSpeedDialIconBlob,
    findNextFreeCellInSnapshot,
    SPEED_DIAL_MUTATION_EVENT,
    wasSpeedDialUserEdited,
    type SpeedDialItem,
    type SpeedDialPersistedItem,
    type SpeedDialSnapshot
} from "./launcher-state";
import { hideAndroidWidgetHosts, syncAndroidWidgetHosts } from "./widgets";

export const WORKSPACES_ROOT = "/user/workspaces/";
export const WORKSPACE_PAGE_EVENT = "cwsp:workspace-page";
const CATALOG_KEY = "cw::workspace::pages";

export type WorkspacePage = {
    id: string;
    label: string;
    path: string;
};

type WorkspaceCatalog = {
    activeId: string;
    pages: WorkspacePage[];
    snapshots: Record<string, SpeedDialSnapshot>;
};

const SIDE_LETTERS = "abcdefghijklmnopqrstuvwxyz";

const slugPath = (id: string): string => `${WORKSPACES_ROOT}${id}/`;

const defaultPages = (): WorkspacePage[] =>
    ["side-a", "side-b", "side-c"].map((id) => ({
        id,
        label: `Side ${id.slice(-1).toUpperCase()}`,
        path: slugPath(id)
    }));

const emptyCatalog = (): WorkspaceCatalog => ({
    activeId: "side-a",
    pages: defaultPages(),
    snapshots: {}
});

const readCatalog = (): WorkspaceCatalog => {
    try {
        const raw = localStorage.getItem(CATALOG_KEY);
        if (!raw) return emptyCatalog();
        const parsed = JSON.parse(raw) as WorkspaceCatalog;
        if (!parsed || !Array.isArray(parsed.pages) || !parsed.pages.length) return emptyCatalog();
        return {
            activeId: String(parsed.activeId || parsed.pages[0].id),
            pages: parsed.pages.map((p) => ({
                id: String(p.id || "").trim(),
                label: String(p.label || p.id),
                path: String(p.path || slugPath(p.id))
            })).filter((p) => p.id),
            snapshots: parsed.snapshots && typeof parsed.snapshots === "object" ? parsed.snapshots : {}
        };
    } catch {
        return emptyCatalog();
    }
};

const slimSnapshot = (snap: SpeedDialSnapshot | null | undefined): SpeedDialSnapshot => ({
    items: (snap?.items || []).map((row) => {
        const iconUrl = String((row.meta as { iconUrl?: string } | undefined)?.iconUrl || "");
        if (!/^(data:|blob:)/i.test(iconUrl)) return row;
        const meta = { ...(row.meta || {}) };
        /* WHY: catalog JSON + data: PNG crashed Cap WebView; keep a pointer, not a wipe. */
        if (/^data:/i.test(iconUrl) && row.id) {
            (meta as { iconUrl?: string }).iconUrl = persistSpeedDialIconBlob(String(row.id), iconUrl);
        } else {
            delete (meta as { iconUrl?: string }).iconUrl;
        }
        return { ...row, meta };
    })
});

const snapshotIds = (snap: SpeedDialSnapshot | null | undefined): Set<string> =>
    new Set((snap?.items || []).map((row) => String(row?.id || "")).filter(Boolean));

const writeCatalog = (catalog: WorkspaceCatalog): void => {
    try {
        localStorage.setItem(CATALOG_KEY, JSON.stringify(catalog));
    } catch (e) {
        console.warn("[workspace-pages] catalog persist failed", e);
    }
};

const emitPageChange = (id: string): void => {
    try {
        window.dispatchEvent(
            new CustomEvent(WORKSPACE_PAGE_EVENT, { detail: { id, pages: listWorkspacePages() } })
        );
    } catch {
        /* ignore */
    }
};

export const listWorkspacePages = (): WorkspacePage[] => readCatalog().pages;

export const getActiveWorkspaceId = (): string => readCatalog().activeId || "side-a";

export const getActiveWorkspace = (): WorkspacePage => {
    const cat = readCatalog();
    return cat.pages.find((p) => p.id === cat.activeId) || cat.pages[0];
};

/** Keep the active page snapshot in sync with add/edit/remove grid mutations. */
const syncActiveWorkspaceSnapshot = (): void => {
    const cat = readCatalog();
    if (!cat.pages.some((page) => page.id === cat.activeId)) return;
    cat.snapshots[cat.activeId] = slimSnapshot(captureSpeedDialSnapshot());
    writeCatalog(cat);
};

try {
    const g = globalThis as typeof globalThis & { __CWSP_WORKSPACE_SNAPSHOT_SYNC_BOUND__?: boolean };
    if (!g.__CWSP_WORKSPACE_SNAPSHOT_SYNC_BOUND__) {
        g.__CWSP_WORKSPACE_SNAPSHOT_SYNC_BOUND__ = true;
        window.addEventListener(SPEED_DIAL_MUTATION_EVENT, syncActiveWorkspaceSnapshot);
    }
} catch {
    /* non-browser test/runtime */
}

const nextSideId = (pages: WorkspacePage[]): string => {
    const used = new Set(pages.map((p) => p.id));
    for (const ch of SIDE_LETTERS) {
        const id = `side-${ch}`;
        if (!used.has(id)) return id;
    }
    return `side-${Date.now().toString(36)}`;
};

/** Best-effort Explorer tree: /user/workspaces/<id>/workspace.json */
export const ensureWorkspaceExplorerDir = async (page: WorkspacePage): Promise<void> => {
    try {
        const backend = resolveFsBackend("/user/");
        if (!backend?.mkdir || !backend.writable) return;
        await backend.mkdir("/user/", "workspaces").catch(() => undefined);
        await backend.mkdir(WORKSPACES_ROOT, page.id).catch(() => undefined);
        if (backend.writeFile) {
            const blob = new File(
                [JSON.stringify({ id: page.id, label: page.label, path: page.path }, null, 2)],
                "workspace.json",
                { type: "application/json" }
            );
            await backend.writeFile(page.path, blob).catch(() => undefined);
        }
    } catch (e) {
        console.warn("[workspace-pages] explorer dir failed", page.id, e);
    }
};

export const addWorkspacePage = (label?: string): WorkspacePage => {
    const cat = readCatalog();
    const id = nextSideId(cat.pages);
    const page: WorkspacePage = {
        id,
        label: String(label || `Side ${id.slice(-1).toUpperCase()}`).trim() || id,
        path: slugPath(id)
    };
    cat.pages.push(page);
    writeCatalog(cat);
    void ensureWorkspaceExplorerDir(page);
    emitPageChange(cat.activeId);
    return page;
};

export const renameWorkspacePage = (id: string, label: string): void => {
    const cat = readCatalog();
    const page = cat.pages.find((p) => p.id === id);
    if (!page) return;
    page.label = String(label || page.label).trim() || page.label;
    writeCatalog(cat);
    void ensureWorkspaceExplorerDir(page);
    emitPageChange(cat.activeId);
};

export const removeWorkspacePage = (id: string): boolean => {
    const cat = readCatalog();
    if (cat.pages.length <= 1) return false;
    const idx = cat.pages.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    cat.pages.splice(idx, 1);
    delete cat.snapshots[id];
    if (cat.activeId === id) cat.activeId = cat.pages[Math.max(0, idx - 1)].id;
    writeCatalog(cat);
    emitPageChange(cat.activeId);
    return true;
};

const prefersReducedMotion = (): boolean => {
    try {
        return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
        return false;
    }
};

type WorkspaceTurnState = {
    token: number;
    root: HTMLElement;
    animations: Animation[];
    timer: ReturnType<typeof setTimeout> | null;
};

type PendingWorkspaceSwitch = {
    root: HTMLElement;
    snapshot: SpeedDialSnapshot;
    dir: number;
    animations: Animation[];
    timer: ReturnType<typeof setTimeout> | null;
};

let workspaceTurnSeq = 0;
const activeWorkspaceTurns = new WeakMap<HTMLElement, WorkspaceTurnState>();
let pendingWorkspaceSwitch: PendingWorkspaceSwitch | null = null;

const resolveWorkspaceTurnRoot = (): HTMLElement | null => {
    if (typeof document === "undefined") return null;
    return (
        document.querySelector<HTMLElement>(".speed-dial-root") ||
        document.getElementById("home")
    );
};

const cancelAnimations = (animations: readonly Animation[]): void => {
    for (const animation of animations) {
        try {
            animation.cancel();
        } catch {
            /* ignore */
        }
    }
};

const stopWorkspaceTurn = (root: HTMLElement | null): void => {
    if (!root) return;
    root.classList.remove("sd-turn-active");
    const prev = activeWorkspaceTurns.get(root);
    if (!prev) return;
    activeWorkspaceTurns.delete(root);
    if (prev.timer !== null) clearTimeout(prev.timer);
    cancelAnimations(prev.animations);
};

const liveTurnGrids = (root: HTMLElement): HTMLElement[] =>
    [...root.querySelectorAll<HTMLElement>(".speed-dial-grid")].filter(
        (grid) =>
            !grid.classList.contains("speed-dial-grid--turn-ghost") &&
            typeof grid.animate === "function"
    );

const animateTurnIn = (root: HTMLElement, dir: number): Animation[] => {
    const animations: Animation[] = [];
    const fromTransform = `translateX(${dir * 100}%)`;
    for (const grid of liveTurnGrids(root)) {
        try {
            animations.push(
                grid.animate(
                    [
                        { transform: fromTransform },
                        { transform: "translateX(0%)" }
                    ],
                    {
                        duration: 240,
                        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)"
                    }
                )
            );
        } catch {
            /* WAAPI unavailable for this node */
        }
    }
    return animations;
};

/**
 * Finish the queued side swap immediately: restore the outgoing grid and apply
 * the pending snapshot. Called by the exit animation end and by any mutating
 * workspace action that arrives mid-transition.
 */
const flushPendingWorkspaceSwitch = (): void => {
    const pending = pendingWorkspaceSwitch;
    if (!pending) return;
    pendingWorkspaceSwitch = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    cancelAnimations(pending.animations);
    applySpeedDialSnapshot(pending.snapshot, false);
    const root = resolveWorkspaceTurnRoot() || pending.root;
    if (!root || !root.isConnected) {
        persistSpeedDialItems();
        persistSpeedDialMeta();
        return;
    }
    if (prefersReducedMotion()) {
        root.classList.remove("sd-turn-active");
        persistSpeedDialItems();
        persistSpeedDialMeta();
        return;
    }
    const incoming = animateTurnIn(root, pending.dir);
    if (!incoming.length) {
        root.classList.remove("sd-turn-active");
        persistSpeedDialItems();
        persistSpeedDialMeta();
        return;
    }
    const token = ++workspaceTurnSeq;
    const state: WorkspaceTurnState = { token, root, animations: incoming, timer: null };
    activeWorkspaceTurns.set(root, state);
    const cleanup = (): void => {
        if (activeWorkspaceTurns.get(root)?.token !== token) return;
        activeWorkspaceTurns.delete(root);
        if (state.timer !== null) clearTimeout(state.timer);
        cancelAnimations(incoming);
        root.classList.remove("sd-turn-active");
        persistSpeedDialItems();
        persistSpeedDialMeta();
        syncAndroidWidgetHosts(root);
    };
    const done = Promise.all(incoming.map((animation) => animation.finished.catch(() => undefined)));
    const watchdog = new Promise<void>((resolve) => {
        state.timer = setTimeout(resolve, 560);
    });
    void Promise.race([done, watchdog]).then(cleanup);
};

/**
 * Animate the outgoing Side live grids, then swap the snapshot and animate the
 * incoming Side. No DOM clones/ghosts: cloning live grids crashed Chromium's
 * compositor and duplicated widgets during the turn.
 * Direction: next moves content left, prev moves content right.
 */
const beginWorkspacePageTurn = (
    direction: number,
    snapshot: SpeedDialSnapshot
): void => {
    const root = resolveWorkspaceTurnRoot();
    const dir = direction < 0 ? -1 : 1;
    if (!root || !root.isConnected || prefersReducedMotion()) {
        applySpeedDialSnapshot(snapshot);
        return;
    }
    flushPendingWorkspaceSwitch();
    stopWorkspaceTurn(root);
    root.classList.add("sd-turn-active");
    const outAnimations: Animation[] = [];
    const outTransform = `translateX(${-dir * 100}%)`;
    for (const grid of liveTurnGrids(root)) {
        try {
            outAnimations.push(
                grid.animate(
                    [
                        { transform: "translateX(0%)" },
                        { transform: outTransform }
                    ],
                    {
                        duration: 160,
                        easing: "cubic-bezier(0.4, 0, 1, 1)",
                        fill: "forwards"
                    }
                )
            );
        } catch {
            /* WAAPI unavailable for this node */
        }
    }
    if (!outAnimations.length) {
        applySpeedDialSnapshot(snapshot);
        return;
    }
    const pending: PendingWorkspaceSwitch = {
        root,
        snapshot,
        dir,
        animations: outAnimations,
        timer: null
    };
    pendingWorkspaceSwitch = pending;
    const finish = (): void => {
        if (pendingWorkspaceSwitch !== pending) return;
        flushPendingWorkspaceSwitch();
    };
    const done = Promise.all(outAnimations.map((animation) => animation.finished.catch(() => undefined)));
    const watchdog = new Promise<void>((resolve) => {
        pending.timer = setTimeout(resolve, 220);
    });
    void Promise.race([done, watchdog]).then(finish);
};

/**
 * Clone a shortcut onto another Side without sharing the live id.
 * INVARIANT: inactive pages only receive a packed snapshot row — live meta stays on the active grid.
 */
export const cloneSpeedDialItemToWorkspace = (item: SpeedDialItem, targetId: string): boolean => {
    flushPendingWorkspaceSwitch();
    const cat = readCatalog();
    if (!item || !cat.pages.some((page) => page.id === targetId)) return false;
    if (targetId === (cat.activeId || "side-a")) {
        return Boolean(addClonedSpeedDialItem(item));
    }
    const snap = cat.snapshots[targetId] || { items: [] };
    const packed = cloneSpeedDialItemPacked(item);
    packed.cell = findNextFreeCellInSnapshot(snap, packed.cell as [number, number], [
        Number(packed.meta?.spanCols) || 1,
        Number(packed.meta?.spanRows) || 1
    ]);
    snap.items = [...(snap.items || []), packed];
    cat.snapshots[targetId] = snap;
    writeCatalog(cat);
    return true;
};

/**
 * Persist the live Speed Dial into the active page, then load another page.
 * INVARIANT: the in-memory `speedDialItems` array is always the active workspace.
 */
export const switchWorkspacePage = (id: string, direction?: number): boolean => {
    flushPendingWorkspaceSwitch();
    const cat = readCatalog();
    const next = cat.pages.find((p) => p.id === id);
    if (!next) return false;
    const currentId = cat.activeId || cat.pages[0].id;
    if (currentId === next.id) return true;
    const fromIdx = Math.max(0, cat.pages.findIndex((p) => p.id === currentId));
    const toIdx = Math.max(0, cat.pages.findIndex((p) => p.id === next.id));
    /*
     * Direction is visual page motion: next (forward) slides content left,
     * prev (backward) slides content right.
     * WHY: explicit delta (edge dwell / hotkeys) owns cyclic wrap; direct jumps
     * follow list order, except first↔last on 3+ sides which is the wrap edge
     * (C→A forward/left, A→C backward/right).
     */
    const explicitDir = Number(direction);
    const pageCount = cat.pages.length;
    let turnDir: number;
    if (Number.isFinite(explicitDir) && explicitDir !== 0) {
        turnDir = Math.sign(explicitDir);
    } else if (pageCount > 2 && fromIdx === pageCount - 1 && toIdx === 0) {
        turnDir = 1;
    } else if (pageCount > 2 && fromIdx === 0 && toIdx === pageCount - 1) {
        turnDir = -1;
    } else {
        turnDir = toIdx === fromIdx ? 1 : Math.sign(toIdx - fromIdx);
    }
    cat.snapshots[currentId] = slimSnapshot(captureSpeedDialSnapshot());
    cat.activeId = next.id;
    writeCatalog(cat);
    hideAndroidWidgetHosts();
    beginWorkspacePageTurn(turnDir, cat.snapshots[next.id] || { items: [] });
    requestAnimationFrame(() => {
        requestAnimationFrame(() => syncAndroidWidgetHosts());
        setTimeout(() => syncAndroidWidgetHosts(), 220);
        setTimeout(() => syncAndroidWidgetHosts(), 520);
    });
    void ensureWorkspaceExplorerDir(next);
    emitPageChange(next.id);
    return true;
};

/**
 * Move a live tile to another Side preserving its id/appearance.
 * INVARIANT: the target side must be the active side (drag flips sides before drop).
 */
export const moveSpeedDialItemToWorkspace = (
    sourceId: string,
    targetId: string,
    item: SpeedDialItem,
    cell: [number, number]
): SpeedDialItem | null => {
    flushPendingWorkspaceSwitch();
    if (!item?.id || !targetId) return null;
    if (getActiveWorkspaceId() !== targetId) return null;
    const packed: SpeedDialPersistedItem = {
        ...packSpeedDialItem(item),
        cell: [Number(cell?.[0]) || 0, Number(cell?.[1]) || 0]
    };
    if (sourceId && sourceId !== targetId) {
        const cat = readCatalog();
        const snap = cat.snapshots[sourceId];
        if (snap && Array.isArray(snap.items)) {
            const next = snap.items.filter((row) => row?.id !== packed.id);
            if (next.length !== snap.items.length) {
                snap.items = next;
                writeCatalog(cat);
            }
        }
    }
    return restorePackedSpeedDialItem(packed);
};

export const switchWorkspaceByDelta = (delta: number): boolean => {
    const cat = readCatalog();
    if (cat.pages.length < 2 || !delta) return false;
    const idx = Math.max(0, cat.pages.findIndex((p) => p.id === cat.activeId));
    const next = cat.pages[(idx + delta + cat.pages.length) % cat.pages.length];
    return switchWorkspacePage(next.id, delta);
};

/** First boot: treat the current grid as side-a; ensure Explorer folders. */
export const bootWorkspacePages = (): void => {
    const cat = readCatalog();
    const g = globalThis as typeof globalThis & { __CWSP_WS_BOOT_APPLIED__?: boolean };
    const live = slimSnapshot(captureSpeedDialSnapshot());
    const stored = cat.snapshots[cat.activeId];
    if (!stored) {
        cat.snapshots[cat.activeId] = live;
        writeCatalog(cat);
    } else if (!g.__CWSP_WS_BOOT_APPLIED__) {
        g.__CWSP_WS_BOOT_APPLIED__ = true;
        const storedIds = snapshotIds(stored);
        const liveHasExtra = [...snapshotIds(live)].some((id) => !storedIds.has(id));
        const liveHasItems = (live.items || []).length > 0;
        /*
         * WHY: pin/share often lands before SpeedDial mounts. Applying a stale
         * Side snapshot splices the live grid; persist then seals the wipe.
         * Catalog snapshots also slim data:/blob: iconUrl — applying them over LS
         * resets customized icons. Keep live whenever LS already has a grid.
         */
        if (wasSpeedDialUserEdited() || liveHasExtra || liveHasItems) {
            cat.snapshots[cat.activeId] = live;
            writeCatalog(cat);
        } else {
            applySpeedDialSnapshot(stored);
        }
    }
    for (const page of cat.pages) void ensureWorkspaceExplorerDir(page);
};

export const WORKSPACE_CMD_EVENT = "cwsp:workspace-cmd";

export const handleWorkspaceCommand = (cmd: string, id?: string, label?: string): void => {
    if (cmd === "add") addWorkspacePage(label);
    else if (cmd === "prev") switchWorkspaceByDelta(-1);
    else if (cmd === "next") switchWorkspaceByDelta(1);
    else if (cmd === "switch" && id) switchWorkspacePage(id);
    else if (cmd === "rename" && id) renameWorkspacePage(id, String(label || ""));
    else if (cmd === "remove" && id) removeWorkspacePage(id);
};

export const bindWorkspacePageHotkeys = (): () => void => {
    const g = globalThis as { __CWSP_WS_HOTKEYS__?: boolean };
    if (g.__CWSP_WS_HOTKEYS__) return () => undefined;
    g.__CWSP_WS_HOTKEYS__ = true;
    const onKey = (ev: KeyboardEvent): void => {
        if (!(ev.ctrlKey || ev.metaKey) || !ev.altKey) return;
        if (ev.key === "ArrowLeft") {
            ev.preventDefault();
            switchWorkspaceByDelta(-1);
        } else if (ev.key === "ArrowRight") {
            ev.preventDefault();
            switchWorkspaceByDelta(1);
        }
    };
    window.addEventListener("keydown", onKey);
    const onCmd = (ev: Event): void => {
        const detail = (ev as CustomEvent).detail || {};
        handleWorkspaceCommand(String(detail.cmd || ""), detail.id, detail.label);
    };
    window.addEventListener(WORKSPACE_CMD_EVENT, onCmd);
    return () => {
        window.removeEventListener("keydown", onKey);
        window.removeEventListener(WORKSPACE_CMD_EVENT, onCmd);
    };
};
