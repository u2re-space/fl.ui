/*
 * Filename: pointer-interaction.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/pointer-interaction.ts
 * Change date and time: 23.10.00_31.12.2026
 * Reason for changes: Detached top-layer drag clone, cross-side dwell flip, orientation-aware landing.
 */

import {
    findNearestFreeRect,
    logicalCellToVisualOrigin,
    logicalToVisualSpan,
    markOccupiedSpan,
    normalizeSpan,
    pointToVisualOrigin,
    visualCellToLogicalOrigin,
    type GridCell,
    type GridLayout,
    type GridSpan,
    type Orient
} from "./layout";
import { isTilesLocked } from "./tiles-lock";

type GridItem = {
    id: string;
    cell: GridCell;
};

type PointerInteractionOptions = {
    root: HTMLElement;
    item: GridItem;
    items: readonly GridItem[];
    getLayout: () => GridLayout;
    getOrient: () => Orient;
    getSpan?: (id: string) => GridSpan | readonly number[] | null | undefined;
    onCommitCell: (cell: GridCell) => void;
    onSettled?: (cell: GridCell) => void;
    /** Cross-side drag hooks (workspace pages). */
    getSideId?: () => string;
    getSideCount?: () => number;
    onFlipSide?: (direction: -1 | 1) => boolean | void | Promise<boolean | void>;
    onMoveToSide?: (
        cell: GridCell,
        ctx: { sourceId: string; targetId: string }
    ) => Promise<HTMLElement | null> | HTMLElement | null;
    onCancelSide?: (sourceId: string) => void | Promise<unknown>;
};

type DragVisual = {
    layer: HTMLElement;
    clone: HTMLElement;
    leftHint: HTMLElement;
    rightHint: HTMLElement;
};

const DRAG_THRESHOLD_PX = 6;
const SETTLE_DURATION_MS = 240;
const SETTLE_EASING = "cubic-bezier(0.22, 0.8, 0.3, 1)";
const DROP_GHOST_CLASS = "sd-drop-ghost";
const SIDE_EDGE_HOLD_MS = 420;

const translate = (x: number, y: number): string => `translate3d(${x}px, ${y}px, 0)`;

const getGridContentPoint = (
    grid: HTMLElement,
    clientPoint: [number, number]
): { point: [number, number]; size: [number, number] } => {
    const rect = grid.getBoundingClientRect();
    const styles = getComputedStyle(grid);
    const paddingLeft = parseFloat(styles.paddingLeft) || 0;
    const paddingRight = parseFloat(styles.paddingRight) || 0;
    const paddingTop = parseFloat(styles.paddingTop) || 0;
    const paddingBottom = parseFloat(styles.paddingBottom) || 0;
    const width = Math.max(1, rect.width - paddingLeft - paddingRight);
    const height = Math.max(1, rect.height - paddingTop - paddingBottom);

    return {
        point: [
            clientPoint[0] - rect.left - paddingLeft,
            clientPoint[1] - rect.top - paddingTop
        ],
        size: [width, height]
    };
};

const setInteractionState = (
    nodes: readonly HTMLElement[],
    state: string,
    coordinate: "source" | "intermediate" | "destination"
): void => {
    for (const node of nodes) {
        node.dataset.interactionState = state;
        node.dataset.gridCoordinateState = coordinate;
    }
};

const resetTransforms = (nodes: readonly HTMLElement[]): void => {
    for (const node of nodes) {
        node.style.removeProperty("transform");
        node.style.setProperty("--drag-x", "0px");
        node.style.setProperty("--drag-y", "0px");
        node.style.removeProperty("--sd-grab-ox");
        node.style.removeProperty("--sd-grab-oy");
        node.removeAttribute("data-dragging");
    }
};

const readCell = (cell: GridItem["cell"] | undefined): GridCell => [
    Math.floor(Number(cell?.[0]) || 0),
    Math.floor(Number(cell?.[1]) || 0)
];

const occupiedCells = (
    items: readonly GridItem[],
    exceptId: string,
    getSpan?: PointerInteractionOptions["getSpan"]
): Set<string> => {
    const occupied = new Set<string>();
    for (const entry of items) {
        if (entry.id === exceptId) continue;
        markOccupiedSpan(occupied, readCell(entry.cell), normalizeSpan(getSpan?.(entry.id)));
    }
    return occupied;
};

const prefersReducedMotion = (): boolean => {
    try {
        return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    } catch {
        return false;
    }
};

/** Animate a fixed clone from its current viewport rect into the target tile rect. */
const animateCloneToRect = async (
    clone: HTMLElement,
    fromRect: DOMRect,
    toRect: DOMRect
): Promise<void> => {
    const scaleX = fromRect.width > 0 ? toRect.width / fromRect.width : 1;
    const scaleY = fromRect.height > 0 ? toRect.height / fromRect.height : 1;
    const startTransform = `translate3d(${fromRect.left}px, ${fromRect.top}px, 0) scale(1, 1)`;
    const endTransform = `translate3d(${toRect.left}px, ${toRect.top}px, 0) scale(${scaleX}, ${scaleY})`;
    if (prefersReducedMotion() || typeof clone.animate !== "function") {
        clone.style.transform = endTransform;
        return;
    }
    clone.style.transform = startTransform;
    const animation = clone.animate(
        [{ transform: startTransform }, { transform: endTransform }],
        { duration: SETTLE_DURATION_MS, easing: SETTLE_EASING, fill: "forwards" }
    );
    try {
        await animation.finished;
    } catch {
        /* A newer interaction may cancel the landing animation. */
    }
};

/**
 * Bind one launcher tile to a pointer-driven drag lifecycle.
 * Original nodes are hidden during drag; a top-layer clone (independent of sides)
 * follows the pointer while preserving the initial pointer→tile-center offset.
 */
export const bindPointerInteraction = (
    node: HTMLElement,
    options: PointerInteractionOptions
): (() => void) => {
    let pointerId: number | null = null;
    let pointerDownAt: [number, number] | null = null;
    let grabOffset: [number, number] = [0, 0];
    // Pointer → tile-center offset stays constant during drag (independent of CSS scale/lag).
    let centerOffset: [number, number] = [0, 0];
    let lastPointerClient: [number, number] | null = null;
    let dragging = false;
    let suppressClickUntil = 0;
    let animationRun = 0;
    let sourceSideId: string | null = null;
    let visual: DragVisual | null = null;
    let hiddenNodes = new Set<HTMLElement>();
    let edgeZone: -1 | 1 | null = null;
    let edgeLocked = false;
    let edgeTimer: ReturnType<typeof setTimeout> | null = null;
    let hintKey = "";
    let hideObserver: MutationObserver | null = null;
    let hideObserverActive = false;

    const itemId = (): string => options.item.id;

    const collectNodes = (): { primary: HTMLElement | null; labels: HTMLElement[]; unders: HTMLElement[] } => {
        const id = itemId();
        const root = options.root;
        let primary: HTMLElement | null = null;
        if (
            node.isConnected &&
            node.dataset.id === id &&
            node.dataset.layer === "icons" &&
            !node.closest(".speed-dial-grid--turn-ghost")
        ) {
            primary = node;
        }
        if (!primary) {
            const icons = root.querySelectorAll<HTMLElement>(
                '[data-speed-dial-item][data-layer="icons"]'
            );
            for (const el of icons) {
                if (el.dataset.id !== id) continue;
                if (el.closest(".speed-dial-grid--turn-ghost")) continue;
                primary = el;
                break;
            }
        }
        const labels: HTMLElement[] = [];
        root.querySelectorAll<HTMLElement>('[data-speed-dial-item][data-layer="labels"]').forEach((el) => {
            if (el.dataset.id !== id) return;
            if (el.closest(".speed-dial-grid--turn-ghost")) return;
            labels.push(el);
        });
        const unders: HTMLElement[] = [];
        root.querySelectorAll<HTMLElement>(".ui-ws-item-icon-under").forEach((el) => {
            if (el.dataset.id !== id) return;
            if (el.closest(".speed-dial-grid--turn-ghost")) return;
            unders.push(el);
        });
        return { primary, labels, unders };
    };

    const allLiveNodes = (): HTMLElement[] => {
        const { primary, labels, unders } = collectNodes();
        return [primary, ...unders, ...labels].filter((el): el is HTMLElement => Boolean(el));
    };

    const liveCell = (): GridCell => {
        const live = options.items.find((entry) => entry.id === itemId());
        return readCell(live?.cell ?? options.item.cell);
    };

    const itemSpan = (): GridSpan => normalizeSpan(options.getSpan?.(itemId()) || [1, 1]);

    const iconGrid = (): HTMLElement | null => {
        const live = options.root.querySelector<HTMLElement>(
            ".speed-dial-grid[data-grid-layer='icons']:not(.speed-dial-grid--turn-ghost)"
        );
        if (live) return live;
        const closest = node.closest<HTMLElement>(".speed-dial-grid");
        if (closest && !closest.classList.contains("speed-dial-grid--turn-ghost")) return closest;
        return null;
    };

    const liveLogicalLayout = (grid: HTMLElement): GridLayout => {
        const cols = Number(grid.dataset.gridColumns);
        const rows = Number(grid.dataset.gridRows);
        if (cols >= 1 && rows >= 1) return [Math.floor(cols), Math.floor(rows)];
        return options.getLayout();
    };

    const getDropCell = (clientPoint: [number, number]): GridCell => {
        const grid = iconGrid();
        if (!grid) return liveCell();
        const layout = liveLogicalLayout(grid);
        const orient = options.getOrient();
        const span = itemSpan();
        // Preserve pointer→tile-center offset; never assume the center sits under the pointer.
        const center: [number, number] = [
            clientPoint[0] + centerOffset[0],
            clientPoint[1] + centerOffset[1]
        ];
        const { point, size } = getGridContentPoint(grid, center);
        const visualOrigin = pointToVisualOrigin(point, size, layout, orient, span, "round");
        const preferred = visualCellToLogicalOrigin(visualOrigin, span, layout, orient);
        return findNearestFreeRect(
            preferred,
            span,
            occupiedCells(options.items, itemId(), options.getSpan),
            layout
        );
    };

    const paintDropGhost = (cell: GridCell): void => {
        const grid = iconGrid();
        if (!grid) return;
        let ghost = grid.querySelector<HTMLElement>(`:scope > .${DROP_GHOST_CLASS}`);
        if (!ghost) {
            ghost = document.createElement("div");
            ghost.className = DROP_GHOST_CLASS;
            ghost.setAttribute("aria-hidden", "true");
            grid.append(ghost);
        }
        const layout = liveLogicalLayout(grid);
        const orient = options.getOrient();
        const span = itemSpan();
        const [vx, vy] = logicalCellToVisualOrigin(cell, span, layout, orient);
        const [sx, sy] = logicalToVisualSpan(span, orient);
        ghost.style.gridColumn = `${vx + 1} / span ${sx}`;
        ghost.style.gridRow = `${vy + 1} / span ${sy}`;
        ghost.hidden = false;
    };

    const clearDropGhost = (): void => {
        iconGrid()?.querySelector(`:scope > .${DROP_GHOST_CLASS}`)?.remove();
    };

    const hideCurrentNodes = (): void => {
        const { primary, labels, unders } = collectNodes();
        const list = [primary, ...unders, ...labels].filter((el): el is HTMLElement => Boolean(el));
        for (const el of list) {
            el.dataset.sdDragHidden = "1";
            /* WHY: visibility:hidden on the captured tile crashes Chromium compositor when the clone transforms. */
            el.style.setProperty("opacity", "0", "important");
            el.style.setProperty("pointer-events", "none", "important");
            hiddenNodes.add(el);
        }
    };

    const revealAllNodes = (): void => {
        for (const el of hiddenNodes) {
            if (!el.isConnected) continue;
            el.style.removeProperty("opacity");
            el.style.removeProperty("pointer-events");
            delete el.dataset.sdDragHidden;
        }
        hiddenNodes = new Set();
        for (const el of allLiveNodes()) {
            el.style.removeProperty("opacity");
            el.style.removeProperty("pointer-events");
            delete el.dataset.sdDragHidden;
        }
    };

    const stopHideObserver = (): void => {
        hideObserverActive = false;
        hideObserver?.disconnect();
        hideObserver = null;
    };

    const startHideObserver = (): void => {
        hideObserverActive = true;
        if (hideObserver || typeof MutationObserver === "undefined") return;
        /*
         * WHY: reactivity replaces tiles on side flip / cross-side insert. The
         * replacement node is new, so hide it before paint while the clone drags.
         */
        hideObserver = new MutationObserver(() => {
            if (!hideObserverActive) return;
            hideCurrentNodes();
        });
        hideObserver.observe(options.root, { childList: true, subtree: true });
    };

    const createHint = (side: "left" | "right"): HTMLElement => {
        const hint = document.createElement("div");
        hint.className = `sd-side-collision-hint sd-side-collision-hint--${side}`;
        hint.dataset.side = side;
        const fill = document.createElement("span");
        fill.className = "sd-side-collision-hint__fill";
        hint.append(fill);
        return hint;
    };

    const clonePart = (original: HTMLElement, baseRect: DOMRect): HTMLElement | null => {
        const computed = getComputedStyle(original);
        if (computed.display === "none" || computed.visibility === "hidden") return null;
        const rect = original.getBoundingClientRect();
        const clone = original.cloneNode(true) as HTMLElement;
        clone.removeAttribute("id");
        clone.removeAttribute("data-speed-dial-item");
        clone.removeAttribute("data-id");
        clone.removeAttribute("data-interaction-state");
        clone.removeAttribute("data-grid-coordinate-state");
        clone.removeAttribute("data-dragging");
        clone.querySelectorAll("[id]").forEach((child) => child.removeAttribute("id"));
        const isUnder = original.classList.contains("ui-ws-item-icon-under");
        const isLabel = original.dataset.layer === "labels";
        clone.style.setProperty("position", "absolute", "important");
        clone.style.setProperty("left", `${rect.left - baseRect.left}px`, "important");
        clone.style.setProperty("top", `${rect.top - baseRect.top}px`, "important");
        clone.style.setProperty("width", `${rect.width}px`, "important");
        clone.style.setProperty("height", `${rect.height}px`, "important");
        clone.style.setProperty("margin", "0", "important");
        clone.style.setProperty("transform", "none", "important");
        clone.style.setProperty("translate", "none", "important");
        clone.style.setProperty("rotate", "none", "important");
        clone.style.setProperty("scale", "none", "important");
        clone.style.setProperty("transition", "none", "important");
        clone.style.setProperty("animation", "none", "important");
        clone.style.setProperty("visibility", "visible", "important");
        clone.style.setProperty("opacity", "1", "important");
        clone.style.setProperty("pointer-events", "none", "important");
        clone.style.setProperty("grid-column", "auto", "important");
        clone.style.setProperty("grid-row", "auto", "important");
        clone.style.setProperty("z-index", isUnder ? "0" : isLabel ? "1" : "2", "important");
        /* WHY: native Android widgets hide their DOM fallback while the native
         * overlay is up; the drag clone must show the canvas fallback at once. */
        if (clone.dataset.widget === "android" || clone.querySelector('[data-widget="android"]')) {
            clone.dataset.nativeVisible = "0";
            if (clone.dataset.widget === "android") clone.dataset.nativeVisible = "0";
        }
        /* cloneNode does not copy canvas bitmaps — copy pixels for Android previews. */
        const sourceCanvases = original.querySelectorAll<HTMLCanvasElement>("canvas");
        const cloneCanvases = clone.querySelectorAll<HTMLCanvasElement>("canvas");
        sourceCanvases.forEach((source, index) => {
            const target = cloneCanvases[index];
            if (!target) return;
            try {
                target.width = source.width;
                target.height = source.height;
                target.getContext("2d", {
                    alpha: true,
                    colorSpace: "srgb",
                    colorType: "float16",
                    toneMapping: { mode: "extended" }
                })?.drawImage(source, 0, 0);
            } catch {
                /* canvas unavailable */
            }
        });
        return clone;
    };

    const buildVisual = (): DragVisual | null => {
        const info = collectNodes();
        if (!info.primary || typeof document === "undefined" || !document.body) return null;
        const baseRect = info.primary.getBoundingClientRect();
        const layer = document.createElement("div");
        layer.className = "speed-dial-root sd-drag-root sd-drag-layer";
        const clone = document.createElement("div");
        clone.className = "sd-drag-clone";
        clone.style.width = `${baseRect.width}px`;
        clone.style.height = `${baseRect.height}px`;
        clone.style.transform = translate(baseRect.left, baseRect.top);
        const iconGridClone = document.createElement("div");
        iconGridClone.className = "speed-dial-grid sd-drag-clone-grid";
        iconGridClone.dataset.layer = "items";
        iconGridClone.dataset.gridLayer = "icons";
        const labelGridClone = document.createElement("div");
        labelGridClone.className = "speed-dial-grid sd-drag-clone-grid";
        labelGridClone.dataset.layer = "items";
        labelGridClone.dataset.gridLayer = "labels";
        for (const under of info.unders) {
            const part = clonePart(under, baseRect);
            if (part) iconGridClone.append(part);
        }
        const primaryClone = clonePart(info.primary, baseRect);
        if (primaryClone) iconGridClone.append(primaryClone);
        for (const label of info.labels) {
            const part = clonePart(label, baseRect);
            if (part) labelGridClone.append(part);
        }
        clone.append(iconGridClone, labelGridClone);
        const leftHint = createHint("left");
        const rightHint = createHint("right");
        layer.append(clone, leftHint, rightHint);
        document.body.append(layer);
        return { layer, clone, leftHint, rightHint };
    };

    const destroyVisual = (): void => {
        if (!visual) return;
        visual.layer.remove();
        visual = null;
        hintKey = "";
    };

    const updateHints = (zone: -1 | 1 | null, phase: "idle" | "holding" | "locked"): void => {
        if (!visual) return;
        const active = zone === -1 ? visual.leftHint : zone === 1 ? visual.rightHint : null;
        for (const hint of [visual.leftHint, visual.rightHint]) {
            if (hint === active) {
                hint.dataset.active = "1";
                if (phase === "holding") {
                    hint.dataset.holding = "1";
                    delete hint.dataset.locked;
                } else if (phase === "locked") {
                    hint.dataset.locked = "1";
                    delete hint.dataset.holding;
                } else {
                    delete hint.dataset.holding;
                    delete hint.dataset.locked;
                }
            } else {
                delete hint.dataset.active;
                delete hint.dataset.holding;
                delete hint.dataset.locked;
            }
        }
    };

    const setHints = (zone: -1 | 1 | null, phase: "idle" | "holding" | "locked"): void => {
        const key = `${zone ?? 0}:${phase}`;
        if (key === hintKey) return;
        hintKey = key;
        updateHints(zone, phase);
    };

    const clearEdgeTimer = (): void => {
        if (edgeTimer !== null) {
            clearTimeout(edgeTimer);
            edgeTimer = null;
        }
    };

    const clearEdgeState = (): void => {
        clearEdgeTimer();
        edgeZone = null;
        edgeLocked = false;
        hintKey = "";
        updateHints(null, "idle");
    };

    const placeClone = (clientX: number, clientY: number): void => {
        if (!visual) return;
        // Clone top-left = pointer - initial grab offset ⇒ clone center stays pointer + centerOffset.
        const left = clientX - grabOffset[0];
        const top = clientY - grabOffset[1];
        visual.clone.style.transform = translate(left, top);
    };

    const dispatchDragging = (cell: GridCell, dx: number, dy: number): void => {
        const target = collectNodes().primary ?? options.root;
        target.dispatchEvent(
            new CustomEvent("m-dragging", {
                bubbles: true,
                detail: { dx, dy, cell: [...cell] }
            })
        );
    };

    const flipSide = async (direction: -1 | 1): Promise<void> => {
        if (!options.onFlipSide) return;
        await Promise.resolve(options.onFlipSide(direction));
        if (!dragging) return;
        // New active side may contain this item (e.g. flipped back) — keep it hidden while clone drags.
        hideCurrentNodes();
        clearDropGhost();
        const point = lastPointerClient ?? pointerDownAt;
        if (point) {
            const cell = getDropCell(point);
            paintDropGhost(cell);
            dispatchDragging(cell, point[0] - (pointerDownAt?.[0] ?? point[0]), point[1] - (pointerDownAt?.[1] ?? point[1]));
        }
    };

    const handleEdgeDwell = (clientX: number, clientY: number): void => {
        const sideCount = options.getSideCount?.() ?? 0;
        if (sideCount <= 1 || !options.onFlipSide) {
            if (edgeZone !== null) clearEdgeState();
            return;
        }
        const rect = options.root.getBoundingClientRect();
        const edge = Math.min(64, Math.max(30, rect.width * 0.12));
        let zone: -1 | 1 | null = null;
        if (clientX <= rect.left + edge && clientY >= rect.top && clientY <= rect.bottom) zone = -1;
        else if (clientX >= rect.right - edge && clientY >= rect.top && clientY <= rect.bottom) zone = 1;
        if (zone !== edgeZone) {
            clearEdgeTimer();
            edgeZone = zone;
            edgeLocked = false;
        }
        if (zone === null) {
            setHints(null, "idle");
            return;
        }
        if (edgeLocked) {
            /* WHY: one flip per edge entry; keep the hint hidden while locked. */
            setHints(null, "idle");
            return;
        }
        if (edgeTimer === null) {
            setHints(zone, "holding");
            edgeTimer = setTimeout(() => {
                edgeTimer = null;
                if (!dragging || edgeZone !== zone || edgeLocked) return;
                edgeLocked = true;
                setHints(null, "idle");
                void flipSide(zone);
            }, SIDE_EDGE_HOLD_MS);
        }
    };

    const clearPointer = (): void => {
        pointerId = null;
        pointerDownAt = null;
        grabOffset = [0, 0];
        centerOffset = [0, 0];
        lastPointerClient = null;
    };

    const attachWindowPointer = (): void => {
        window.addEventListener("pointermove", onPointerMove, { passive: false });
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerCancel);
    };

    const detachWindowPointer = (): void => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
    };

    const onPointerDown = (event: PointerEvent): void => {
        /* INVARIANT: pinned tiles must not capture the pointer — swipes stay on the desktop. */
        if (isTilesLocked()) return;
        if (pointerId !== null || event.button !== 0) return;
        pointerId = event.pointerId;
        lastPointerClient = null;
        pointerDownAt = [event.clientX, event.clientY];
        options.item.cell = liveCell();
        const main = collectNodes().primary ?? node;
        const rect = main.getBoundingClientRect();
        grabOffset = [event.clientX - rect.left, event.clientY - rect.top];
        centerOffset = [
            rect.left + rect.width / 2 - event.clientX,
            rect.top + rect.height / 2 - event.clientY
        ];
        main.style.setProperty("--sd-grab-ox", `${grabOffset[0]}px`);
        main.style.setProperty("--sd-grab-oy", `${grabOffset[1]}px`);
        sourceSideId = options.getSideId?.() ?? null;
        attachWindowPointer();
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (pointerId !== event.pointerId || !pointerDownAt) return;
        const dx = event.clientX - pointerDownAt[0];
        const dy = event.clientY - pointerDownAt[1];

        if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        if (!dragging) {
            dragging = true;
            suppressClickUntil = performance.now() + SETTLE_DURATION_MS + 80;
            visual = buildVisual();
            hideCurrentNodes();
            startHideObserver();
            placeClone(event.clientX, event.clientY);
            const live = allLiveNodes();
            for (const entry of live) entry.dataset.dragging = "";
            setInteractionState(live, "onGrab", "source");
            const startTarget = collectNodes().primary ?? node;
            startTarget.dispatchEvent(new CustomEvent("m-dragstart", { bubbles: true }));
        }

        event.preventDefault();
        lastPointerClient = [event.clientX, event.clientY];
        placeClone(event.clientX, event.clientY);
        const activeNodes = allLiveNodes();
        for (const entry of activeNodes) {
            entry.style.setProperty("--drag-x", "0px");
            entry.style.setProperty("--drag-y", "0px");
        }
        setInteractionState(activeNodes, "onMoving", "intermediate");
        const hoverCell = getDropCell(lastPointerClient);
        paintDropGhost(hoverCell);
        dispatchDragging(hoverCell, dx, dy);
        handleEdgeDwell(event.clientX, event.clientY);
    };

    const finishDrag = async (event: PointerEvent): Promise<void> => {
        if (pointerId !== event.pointerId || !pointerDownAt) return;
        const wasDragging = dragging;
        dragging = false;
        detachWindowPointer();
        if (!wasDragging) {
            clearPointer();
            return;
        }
        const dropPoint = lastPointerClient ?? [event.clientX, event.clientY];
        const run = ++animationRun;
        const targetCell = getDropCell(dropPoint);
        const visualNow = visual;
        const fromRect = visualNow?.clone.getBoundingClientRect() ?? null;
        const sourceId = sourceSideId;
        const targetSide = options.getSideId?.() ?? sourceId;
        const crossSide = Boolean(sourceId && targetSide && sourceId !== targetSide);
        event.preventDefault();
        clearDropGhost();
        clearEdgeState();
        clearPointer();

        let movedPrimary: HTMLElement | null = null;
        if (crossSide && options.onMoveToSide && sourceId && targetSide) {
            movedPrimary = await Promise.resolve(
                options.onMoveToSide(targetCell, { sourceId, targetId: targetSide })
            );
            if (run !== animationRun) return;
        } else {
            options.onCommitCell(targetCell);
        }

        const info = collectNodes();
        const targetPrimary = movedPrimary ?? info.primary ?? null;
        const targetNodes = [targetPrimary, ...info.unders, ...info.labels].filter(
            (el): el is HTMLElement => Boolean(el)
        );
        for (const el of targetNodes) {
            el.style.setProperty("opacity", "0", "important");
            el.style.setProperty("pointer-events", "none", "important");
            el.dataset.sdDragHidden = "1";
            hiddenNodes.add(el);
        }
        resetTransforms(targetNodes);
        const targetRect = targetPrimary?.getBoundingClientRect() ?? null;

        if (visualNow && fromRect && targetRect) {
            await animateCloneToRect(visualNow.clone, fromRect, targetRect);
        }
        if (run !== animationRun) return;
        stopHideObserver();
        destroyVisual();
        revealAllNodes();
        const liveNodes = allLiveNodes();
        resetTransforms(liveNodes);
        setInteractionState(liveNodes, "onPlace", "destination");
        const settleTarget = collectNodes().primary ?? options.root;
        settleTarget.dispatchEvent(
            new CustomEvent("m-dragsettled", {
                bubbles: true,
                detail: {
                    cell: [...targetCell],
                    interactionState: "onPlace",
                    coordinateState: "destination",
                    ...(targetSide ? { side: targetSide } : {})
                }
            })
        );
        options.onSettled?.(targetCell);

        window.setTimeout(() => {
            if (run !== animationRun) return;
            setInteractionState(allLiveNodes(), "onHover", "source");
        }, SETTLE_DURATION_MS);
    };

    const onPointerUp = (event: PointerEvent): void => {
        void finishDrag(event);
    };

    const onPointerCancel = (event: PointerEvent): void => {
        if (pointerId !== event.pointerId) return;
        animationRun += 1;
        const wasDragging = dragging;
        const sourceId = sourceSideId;
        dragging = false;
        clearEdgeState();
        stopHideObserver();
        destroyVisual();
        clearDropGhost();
        detachWindowPointer();
        clearPointer();
        const currentSide = options.getSideId?.() ?? sourceId;
        const restore = async (): Promise<void> => {
            if (wasDragging && sourceId && currentSide && sourceId !== currentSide && options.onCancelSide) {
                await Promise.resolve(options.onCancelSide(sourceId));
            }
            revealAllNodes();
            if (wasDragging) setInteractionState(allLiveNodes(), "onHover", "source");
        };
        void restore();
    };

    const onClick = (event: MouseEvent): void => {
        if (performance.now() < suppressClickUntil) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("click", onClick, true);

    return () => {
        animationRun += 1;
        clearEdgeTimer();
        detachWindowPointer();
        stopHideObserver();
        destroyVisual();
        revealAllNodes();
        node.removeEventListener("pointerdown", onPointerDown);
        node.removeEventListener("click", onClick, true);
        resetTransforms(allLiveNodes());
        clearPointer();
    };
};
