/*
 * Filename: ChromeFlyout.ts
 * FullPath: modules/projects/fl.ui/src/ui/navigation/flyout/ChromeFlyout.ts
 * Change date and time: 08.30.00_02.08.2026
 * Reason for changes: Shared overlay host for Calendar + Quick Settings (Win11-like).
 */
import { bindOutsideDismiss, ClosePriority, registerTransientOverlay } from "@fest-lib/lure";
import { restoreElementInteractive, startElementEnter, startElementExit } from "fl-ui/containers/motion";


/** Matches env-shell `$bp-desktop-min` / chrome `data-desktop`. */
export const CHROME_DESKTOP_MQ = "(min-width: 641px)";

/** Same as environment-overlay ENV_OVERLAY_Z — above `$z-shell-chrome`. */
export const CHROME_FLYOUT_Z = "2147483600";

export type ChromeFlyoutKind = "calendar" | "quick-settings";
export type ChromeFlyoutAlign = "start" | "end";

export type ChromeFlyoutController = {
    kind: ChromeFlyoutKind;
    el: HTMLElement;
    close: () => void;
    contains: (node: EventTarget | null) => boolean;
    /** Optional guard: PiP-owned calendar must not consume the host back gesture. */
    isBackActive?: () => boolean;
};

type FlyoutSession = {
    disposeDismiss: () => void;
    unregisterBack: () => void;
};
/*
 * WHY: Vite preserveSymlinks can load this module via both `fl-ui/...` and
 * relative shell paths as two graphs. Separate maps made close() no-op when
 * the opener and the flyout element used different copies (e.g. PiP button).
 */
const FLYOUT_STATE_BOOT = "__CWSP_CHROME_FLYOUT_STATE_V1__";
type ChromeFlyoutSharedState = {
    openControllers: Map<ChromeFlyoutKind, ChromeFlyoutController>;
    sessions: Map<ChromeFlyoutKind, FlyoutSession>;
    overlayShellHost: HTMLElement | null;
};
const chromeFlyoutState = (): ChromeFlyoutSharedState => {
    const g = globalThis as Record<string, ChromeFlyoutSharedState | undefined>;
    if (!g[FLYOUT_STATE_BOOT]) {
        g[FLYOUT_STATE_BOOT] = {
            openControllers: new Map(),
            sessions: new Map(),
            overlayShellHost: null
        };
    }
    return g[FLYOUT_STATE_BOOT]!;
};
const sharedFlyoutState = chromeFlyoutState();
const openControllers = sharedFlyoutState.openControllers;
const sessions = sharedFlyoutState.sessions;
const flyoutAnchorSelectors = [
    "[data-chrome-flyout-anchor]",
    ".env-shell-taskbar__clock",
    ".env-ui-statusbar__clock",
    ".env-device-tray",
    ".speed-dial-chrome-rail",
    ".speed-dial-core-rail",
];

export const resolveFlyoutAlign = (anchor?: HTMLElement | null): ChromeFlyoutAlign => {
    if (!anchor) return "end";
    if (anchor.dataset.chromeFlyoutSide === "start") return "start";
    if (anchor.closest?.(".speed-dial-chrome-rail, [data-chrome-flyout-side='start']")) return "start";
    return "end";
};

export const isDesktopChrome = (): boolean => {
    if (typeof document !== "undefined") {
        const chrome = document.querySelector<HTMLElement>(".env-shell-chrome[data-desktop]");
        if (chrome) return true;
        const layout = document.querySelector<HTMLElement>("[data-chrome-layout]");
        if (layout?.dataset.chromeLayout === "desktop") return true;
        if (layout?.dataset.chromeLayout === "mobile") return false;
    }
    return typeof matchMedia !== "undefined" && matchMedia(CHROME_DESKTOP_MQ).matches;
};

/** Optional: shell can register the env-shell host used for overlay mounting. */
export const setChromeFlyoutShellHost = (host: HTMLElement | null): void => {
    chromeFlyoutState().overlayShellHost = host;
};

export const ensureOverlayRoot = (host?: HTMLElement | null): HTMLElement => {
    const ATTR = "data-env-shell-overlays";
    const tryHost =
        host ||
        chromeFlyoutState().overlayShellHost ||
        document.querySelector<HTMLElement>(".env-shell-root") ||
        document.querySelector<HTMLElement>("#app") ||
        document.body;

    const existing = tryHost.querySelector<HTMLElement>(`[${ATTR}]`);
    if (existing) {
        if (!existing.style.zIndex) existing.style.zIndex = CHROME_FLYOUT_Z;
        return existing;
    }

    /* Prefer shell helper when available (CWSP / env-shell). */
    try {
        const mod = (globalThis as { __ENV_OVERLAY_MOUNT__?: (h: HTMLElement) => HTMLElement })
            .__ENV_OVERLAY_MOUNT__;
        if (typeof mod === "function") return mod(tryHost);
    } catch {
        /* fall through */
    }

    const el = document.createElement("div");
    el.setAttribute(ATTR, "");
    el.className = "env-shell-overlays";
    el.setAttribute("data-part", "env-overlays");
    el.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:${CHROME_FLYOUT_Z};box-sizing:border-box;`;
    tryHost.appendChild(el);
    return el;
};

/**
 * Place flyout for desktop (bottom-right) or mobile (calendar center / QS top-center).
 * INVARIANT: panel itself must set `pointer-events: auto`.
 */
export const positionFlyout = (
    el: HTMLElement,
    mode: ChromeFlyoutKind,
    opts?: { align?: ChromeFlyoutAlign; anchor?: HTMLElement | null }
): void => {
    const desktop = isDesktopChrome();
    const align = opts?.align ?? resolveFlyoutAlign(opts?.anchor);
    el.dataset.flyoutAlign = align;
    el.style.position = "fixed";
    el.style.zIndex = String(Number(CHROME_FLYOUT_Z) + 1);
    el.style.pointerEvents = "auto";
    el.style.margin = "0";

    if (desktop) {
        el.style.top = "auto";
        el.style.bottom = "4.5rem";
        el.style.transform = "none";
        if (align === "start") {
            el.style.left = "0.75rem";
            el.style.right = "auto";
        } else {
            el.style.left = "auto";
            el.style.right = "0.75rem";
        }
        return;
    }

    if (mode === "calendar") {
        el.style.top = "50%";
        el.style.left = "50%";
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.transform = "translate(-50%, -50%)";
        return;
    }

    /* quick-settings mobile */
    el.style.top = "calc(env(safe-area-inset-top, 0px) + 0.75rem)";
    el.style.left = "50%";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.transform = "translateX(-50%)";
};

export const closeChromeFlyout = (kind: ChromeFlyoutKind): void => {
    const ctrl = openControllers.get(kind);
    if (!ctrl) return;
    openControllers.delete(kind);
    const session = sessions.get(kind);
    sessions.delete(kind);
    session?.disposeDismiss();
    session?.unregisterBack();
    const el = ctrl.el;
    const finalize = (): void => {
        try {
            const closable = el as HTMLElement & { close?: () => void };
            /* Prefer CE close() so local open/hidden attrs stay consistent. */
            if (typeof closable.close === "function") closable.close();
            else {
                el.removeAttribute("open");
                el.hidden = true;
            }
            el.dispatchEvent(new CustomEvent("chrome-flyout-close", { bubbles: true }));
        } catch {
            /* ignore */
        }
    };
    if (!el.isConnected || el.hidden || !el.hasAttribute("open")) {
        finalize();
        return;
    }
    /* WHY: logical closed state flips now; the node fades in place until finalize. */
    el.removeAttribute("open");
    void startElementExit(el, { onFinished: finalize });
};

export const closeAllChromeFlyouts = (): void => {
    for (const kind of [...openControllers.keys()]) closeChromeFlyout(kind);
};

/**
 * Register an open flyout; closes the other kind (exclusive).
 * Caller must already append `el` into the overlay root and call `positionFlyout`.
 */
export const registerOpenFlyout = (ctrl: ChromeFlyoutController): void => {
    if (openControllers.has(ctrl.kind)) closeChromeFlyout(ctrl.kind);
    for (const kind of [...openControllers.keys()]) {
        if (kind === ctrl.kind) continue;
        closeChromeFlyout(kind);
    }
    openControllers.set(ctrl.kind, {
        ...ctrl,
        /* WHY: Always unregister from the map when panel closes. */
        close: () => closeChromeFlyout(ctrl.kind)
    });
    /* WHY: reopen during fade cancels hide/inert so the panel is interactive at once. */
    restoreElementInteractive(ctrl.el);
    ctrl.el.hidden = false;
    ctrl.el.removeAttribute("hidden");
    ctrl.el.setAttribute("open", "");
    startElementEnter(ctrl.el);
    sessions.set(ctrl.kind, {
        disposeDismiss: bindOutsideDismiss({
            root: document,
            inside: ctrl.el,
            isInside: (event) => ctrl.contains(event.target),
            exceptSelectors: flyoutAnchorSelectors,
            onDismiss: () => closeChromeFlyout(ctrl.kind),
        }),
        unregisterBack: registerTransientOverlay({
            id: `chrome-flyout-${ctrl.kind}`,
            kind: "overlay",
            /* WHY: chrome flyouts sit above rails/sidebars and must close on Back before them. */
            priority: ClosePriority.DIALOG,
            element: ctrl.el,
            isActive: () => openControllers.get(ctrl.kind)?.el === ctrl.el
                && ctrl.el.isConnected
                && !ctrl.el.hidden
                && ctrl.el.hasAttribute("open")
                && (ctrl.isBackActive ? ctrl.isBackActive() : true),
            close: () => {
                closeChromeFlyout(ctrl.kind);
                return true;
            },
        }),
    });
};

export const isChromeFlyoutOpen = (kind: ChromeFlyoutKind): boolean => openControllers.has(kind);

/**
 * Toggle helper: if open → close; else open via `mountAndOpen`.
 */
export const toggleChromeFlyout = (
    kind: ChromeFlyoutKind,
    mountAndOpen: () => ChromeFlyoutController
): void => {
    if (isChromeFlyoutOpen(kind)) {
        closeChromeFlyout(kind);
        return;
    }
    const ctrl = mountAndOpen();
    registerOpenFlyout(ctrl);
};
