/*
 * Filename: sidebar-open.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/sidebar-open.ts
 * Reason for changes: Sidebar rail open behavior — window on desktop/CRX or embedded in shell.
 * FIND:chrome-rail
 */

import {
    openSiblingViewInApp,
    tryLaunchSiblingView
} from "./action-registry";
import {
    buildSpeedDialViewPathHref,
    canUseNativeOpenUri,
    isInstalledPwaDisplayContext,
    openInDetachedBrowserWindow
} from "./launcher-state";
import { getSidebarOpenMode } from "./sidebar-prefs";

const SIDEBAR_APP_VIEWS = new Set([
    "explorer",
    "viewer",
    "editor",
    "workcenter",
    "network",
    "calendar",
    "print",
    "document",
    "process",
    "transfer"
]);

const isSidebarAppView = (view: string): boolean => SIDEBAR_APP_VIEWS.has(String(view || "").trim().toLowerCase());

/** Desktop browser / CRX — separate windows are reliable; mobile/PWA stay embedded. */
export const isSidebarWindowPlatform = (): boolean => {
    try {
        if (canUseNativeOpenUri()) return false;
        if (isInstalledPwaDisplayContext()) return false;
        const surface = String(document.documentElement?.dataset?.cwspSurface || "").toLowerCase();
        if (surface.includes("pwa")) return false;
        if (typeof matchMedia === "function" && matchMedia("(max-width: 640px), (pointer: coarse)").matches) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
};

const buildSidebarViewWindowHref = (view: string): string => {
    try {
        const url = new URL(globalThis.location?.href || "https://u2eo.ru/");
        url.searchParams.set("shell", "environment");
        url.searchParams.set("view", view);
        url.searchParams.delete("native");
        url.hash = "";
        return url.href;
    } catch {
        return buildSpeedDialViewPathHref(view, true, { native: false });
    }
};

const openSidebarAppInWindow = async (view: string): Promise<boolean> => {
    try {
        if (await openSiblingViewInApp(view, { fallback: "none" })) return true;
    } catch {
        /* fall through to browser window */
    }
    try {
        const eco = await import("../../../../subsystem/src/other/config/ecosystem-skus.ts");
        const sku = eco.siblingSkuForView(view);
        const appUrl = sku ? eco.pwaAppUrlForSku(sku) : null;
        const absolute = appUrl
            ? new URL(appUrl, globalThis.location?.href || undefined).href
            : "";
        if (absolute && openInDetachedBrowserWindow(absolute)) return true;
    } catch {
        /* fall through to shell view URL */
    }
    const href = buildSidebarViewWindowHref(view);
    return Boolean(href && openInDetachedBrowserWindow(href));
};

export type OpenSidebarTargetOptions = {
    /** Force apps/views preference; otherwise sibling SKU views count as apps. */
    kind?: "apps" | "views";
    /** Open the view inside this shell (managed window / iframe / full-bleed). */
    openEmbedded: () => void;
    /** Chrome rail Calendar keeps the in-process view on Capacitor in auto mode. */
    autoEmbeddedOnNative?: boolean;
};

/** Sidebar rail click: respect Workspace → Sidebar behavior preference. */
export function openSidebarTarget(view: string, opts: OpenSidebarTargetOptions): void {
    const id = String(view || "").trim().toLowerCase();
    if (!id) return;
    const kind = opts.kind ?? (isSidebarAppView(id) ? "apps" : "views");
    const mode = getSidebarOpenMode(kind);

    if (mode === "embedded") {
        opts.openEmbedded();
        return;
    }

    if (mode === "window") {
        if (isSidebarWindowPlatform()) {
            if (kind === "apps") {
                void openSidebarAppInWindow(id).then((opened) => {
                    if (!opened) opts.openEmbedded();
                });
                return;
            }
            const href = buildSidebarViewWindowHref(id);
            if (href && openInDetachedBrowserWindow(href)) return;
        }
        opts.openEmbedded();
        return;
    }

    /* auto — current behavior: apps try sibling APK/PWA first, views stay in shell. */
    if (kind === "views") {
        opts.openEmbedded();
        return;
    }
    if (opts.autoEmbeddedOnNative && canUseNativeOpenUri()) {
        opts.openEmbedded();
        return;
    }
    void tryLaunchSiblingView(id).then((launched) => {
        if (launched) return;
        void openSiblingViewInApp(id, { fallback: "new-tab" }).then((opened) => {
            if (opened) return;
            opts.openEmbedded();
        });
    });
}
