/*
 * Filename: sidebar-prefs.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/sidebar-prefs.ts
 * Reason for changes: Sidebar rail behavior settings — open apps/views in a window or embedded.
 * FIND:chrome-rail
 */

export type SidebarOpenMode = "auto" | "window" | "embedded";
export type SidebarOpenTarget = "apps" | "views";

const SIDEBAR_OPEN_KEYS: Record<SidebarOpenTarget, string> = {
    apps: "cwsp:sidebar-open-apps",
    views: "cwsp:sidebar-open-views"
};

export const normalizeSidebarOpenMode = (raw: unknown): SidebarOpenMode => {
    const v = String(raw ?? "").trim().toLowerCase();
    if (v === "window" || v === "win" || v === "separate-window" || v === "native-window") {
        return "window";
    }
    if (v === "embedded" || v === "embed" || v === "inline" || v === "in-shell") {
        return "embedded";
    }
    return "auto";
};

export const getSidebarOpenMode = (target: SidebarOpenTarget): SidebarOpenMode => {
    try {
        const raw = globalThis.localStorage?.getItem?.(SIDEBAR_OPEN_KEYS[target]);
        return normalizeSidebarOpenMode(raw);
    } catch {
        return "auto";
    }
};

export const setSidebarOpenMode = (target: SidebarOpenTarget, mode: unknown): void => {
    const next = normalizeSidebarOpenMode(mode);
    try {
        globalThis.localStorage?.setItem?.(SIDEBAR_OPEN_KEYS[target], next);
    } catch {
        /* private mode */
    }
};
