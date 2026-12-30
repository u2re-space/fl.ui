/*
 * Filename: core-rail.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/core-rail.ts
 * Change date and time: 21.25.00_22.08.2026
 * Reason for changes: Tap outside the open core rail dismisses it.
 */

import { ClosePriority, registerCloseable } from "@fest-lib/lure";
import { getSpeedDialActionRegistry } from "./action-registry";
import { bindRailItemMenu } from "./rail-menu";
import {
    bindRailToggleContrast,
    bindSpeedDialRailExclusive,
    clearOtherSpeedDialRailOpenKey,
    notifySpeedDialRailOpen,
    resolveSpeedDialRailHost,
    SPEED_DIAL_RAIL_OPEN_KEYS
} from "./rail-host";
import { openSidebarTarget } from "./sidebar-open";
import {
    NAVIGATION_SHORTCUTS,
    speedDialItems,
    speedDialMeta,
    stripCoreRailTilesFromGrid
} from "./launcher-state";
import { getSpeedDialViewOpener } from "./view-opener";

const RAIL_OPEN_KEY = SPEED_DIAL_RAIL_OPEN_KEYS.core;
/** Views that belong on the rail — not the freeform Speed Dial grid. */
export const CORE_RAIL_VIEWS = ["apps", "explorer", "settings", "viewer"] as const;

export type CoreRailView = (typeof CORE_RAIL_VIEWS)[number];

const isCoreRailView = (view: string): view is CoreRailView =>
    (CORE_RAIL_VIEWS as readonly string[]).includes(view);

export const getCoreRailEntries = (): Array<{ view: string; label: string; icon: string }> => {
    try {
        const sku = String(document.documentElement?.dataset?.cwspSku || "");
        if (sku === "launcher") {
            // WHY: launcher APK no longer enables explorer/viewer/network views — rail launches sibling SKUs.
            return [
                { view: "apps", label: "Apps", icon: "squares-four" },
                { view: "explorer", label: "Explorer", icon: "folder" },
                { view: "viewer", label: "Documents", icon: "books" },
                { view: "workcenter", label: "Process", icon: "magic-wand" },
                { view: "network", label: "Transfer", icon: "drone" },
                { view: "settings", label: "Settings", icon: "gear-six" },
                { view: "home", label: "Home", icon: "house-line" }
            ];
        }
    } catch {
        /* tests */
    }
    return NAVIGATION_SHORTCUTS.filter((s) => isCoreRailView(String(s.view || ""))).map((s) => ({
        view: String(s.view),
        label: String(s.label || s.view),
        icon: String(s.icon || "sparkle")
    }));
};

export const isCoreRailOpen = (): boolean => {
    try {
        const v = localStorage.getItem(RAIL_OPEN_KEY);
        // WHY: first visit has no key — keep the rail collapsed so the grid is the default surface.
        if (v == null || !String(v).trim()) return false;
        return v === "1" || v === "true" || v === "open";
    } catch {
        return false;
    }
};

export const setCoreRailOpen = (open: boolean): void => {
    try {
        localStorage.setItem(RAIL_OPEN_KEY, open ? "1" : "0");
    } catch {
        /* private mode */
    }
};

/**
 * WHY: Legacy boot used to inject Explorer/Settings/Markdown onto the grid.
 * Move those tiles off the desktop into the rail so the grid stays user shortcuts.
 */
export const migrateCoreViewShortcutsOffGrid = (): void => {
    stripCoreRailTilesFromGrid({ markDirty: true });
};

const runCoreView = (view: string): void => {
    if (view === "home") {
        const home = (globalThis as {
            __CWSP_LAUNCHER_HOME__?: { goHome?: () => void };
            __CWSP_LAUNCHER_HOME_HOOKS_V1__?: { navigateHome?: () => void };
        });
        if (typeof home.__CWSP_LAUNCHER_HOME__?.goHome === "function") {
            home.__CWSP_LAUNCHER_HOME__.goHome();
            return;
        }
        if (typeof home.__CWSP_LAUNCHER_HOME_HOOKS_V1__?.navigateHome === "function") {
            home.__CWSP_LAUNCHER_HOME_HOOKS_V1__.navigateHome();
        }
        return;
    }
    if (view === "apps") {
        const home = (globalThis as { __CWSP_LAUNCHER_HOME__?: { openAppMenu?: () => void; openAppMenuPage?: () => void } })
            .__CWSP_LAUNCHER_HOME__;
        /* WHY: Apps rail opens the floating/bottom-sheet app menu, not the full-screen page. */
        if (typeof home?.openAppMenu === "function") {
            home.openAppMenu();
            return;
        }
        if (typeof home?.openAppMenuPage === "function") {
            home.openAppMenuPage();
            return;
        }
    }
    openSidebarTarget(view, {
        openEmbedded: () => runCoreViewInProcess(view)
    });
};

const runCoreViewInProcess = (view: string): void => {
    const opener = getSpeedDialViewOpener();
    const registry = getSpeedDialActionRegistry();
    const action = registry.get(`open-view-${view}`) || registry.get("open-view");
    try {
        action?.(
            {
                id: `rail-${view}`,
                items: speedDialItems,
                meta: speedDialMeta,
                viewMaker: opener
            },
            { view, type: view, label: view }
        );
    } catch (e) {
        console.warn("[core-rail] open failed", view, e);
    }
};

/** Mount collapsible right rail into the Speed Dial root. */
export function mountCoreRail(host: HTMLElement): () => void {
    const railHost = host ? resolveSpeedDialRailHost(host) : null;
    if (!host || !railHost || railHost.querySelector(".speed-dial-core-rail")) {
        return () => undefined;
    }
    migrateCoreViewShortcutsOffGrid();

    let open = isCoreRailOpen();
    if (open) clearOtherSpeedDialRailOpenKey("core");
    const rail = document.createElement("aside");
    rail.className = "speed-dial-core-rail";
    rail.setAttribute("aria-label", "Native apps");
    rail.toggleAttribute("data-open", open);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "speed-dial-core-rail__toggle";
    toggle.title = open ? "Hide apps" : "Show apps";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    toggle.setAttribute("aria-controls", "speed-dial-core-rail-panel");
    toggle.innerHTML =
        '<ui-icon icon="caret-left" icon-style="duotone" aria-hidden="true"></ui-icon>';

    const panel = document.createElement("div");
    panel.id = "speed-dial-core-rail-panel";
    panel.className = "speed-dial-core-rail__panel";
    panel.setAttribute("role", "toolbar");

    const paintEntries = (): void => {
        panel.replaceChildren();
        for (const entry of getCoreRailEntries()) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "speed-dial-core-rail__item";
            btn.title = entry.label;
            btn.setAttribute("aria-label", entry.label);
            btn.dataset.view = entry.view;
            btn.innerHTML = `<ui-icon icon="${entry.icon}" icon-style="duotone" aria-hidden="true"></ui-icon><span class="speed-dial-core-rail__label">${entry.label}</span>`;
            btn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                /* WHY: drawer-style rail closes after launching a target (Settings, Apps, …). */
                open = false;
                syncOpen();
                runCoreView(entry.view);
            });
            bindRailItemMenu(btn, {
                view: entry.view,
                open: () => runCoreView(entry.view)
            });
            panel.append(btn);
        }
    };
    paintEntries();

    const syncOpen = (): void => {
        rail.toggleAttribute("data-open", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        toggle.title = open ? "Hide apps" : "Show apps";
        const icon = toggle.querySelector("ui-icon");
        if (icon) icon.setAttribute("icon", open ? "caret-right" : "caret-left");
        setCoreRailOpen(open);
    };

    toggle.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        open = !open;
        if (open) notifySpeedDialRailOpen("core");
        syncOpen();
    });

    syncOpen();
    rail.append(toggle, panel);
    railHost.append(rail);
    const disposeContrast = bindRailToggleContrast(rail, toggle);
    const disposeExclusive = bindSpeedDialRailExclusive("core", () => {
        if (!open) return;
        open = false;
        syncOpen();
    });
    const disposeBack = registerCloseable({
        id: "speed-dial-core-rail",
        priority: ClosePriority.SIDEBAR,
        isActive: () => open && rail.isConnected,
        close: () => {
            if (!open) return false;
            open = false;
            syncOpen();
            return true;
        }
    });

    const isRailKeepOpenTarget = (ev: Event): boolean => {
        const path =
            typeof (ev as PointerEvent).composedPath === "function"
                ? (ev as PointerEvent).composedPath()
                : [];
        for (const n of path) {
            if (n === rail || (n instanceof Node && rail.contains(n))) return true;
            if (
                n instanceof Element &&
                n.closest?.(
                    "dialog, .cw-context-menu-layer, .env-shell-app-menu, .speed-dial-editor, .sd-icon-picker, .speed-dial-chrome-rail, ui-calendar-flyout, ui-quick-settings"
                )
            ) {
                return true;
            }
        }
        return false;
    };
    /* WHY: rail is pointer-events:none except toggle/panel — empty grid/wallpaper must close it. */
    const onDocPointer = (ev: Event): void => {
        if (!open) return;
        if ((ev as PointerEvent).button != null && (ev as PointerEvent).button !== 0) return;
        if (isRailKeepOpenTarget(ev)) return;
        open = false;
        syncOpen();
    };
    document.addEventListener("pointerdown", onDocPointer, { capture: true });

    return () => {
        disposeBack();
        disposeExclusive();
        disposeContrast();
        document.removeEventListener("pointerdown", onDocPointer, { capture: true } as EventListenerOptions);
        rail.remove();
    };
}
