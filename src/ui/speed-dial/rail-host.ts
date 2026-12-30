/*
 * Filename: rail-host.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/rail-host.ts
 * Change date and time: 18.20.00_29.12.2026
 * Reason for changes: Mount launcher rails outside Speed Dial stacking context and keep transparent rail toggles readable over any backdrop.
 */

/**
 * WHY: `.speed-dial-root` (perspective) and `.view-home` (isolation/z-index) trap
 * fixed rail z-index below managed windows. Mount rails in the shell root (same
 * stacking context as the app menu) and keep them above both via CSS z-index.
 */
export const resolveSpeedDialRailHost = (fallback: HTMLElement): HTMLElement => {
    try {
        const doc = fallback.ownerDocument;
        return (
            doc?.querySelector<HTMLElement>(".env-shell-root") ||
            doc?.querySelector<HTMLElement>("env-shell-container") ||
            fallback.closest<HTMLElement>(".env-shell-chrome")?.parentElement ||
            doc?.querySelector<HTMLElement>(".env-shell-workspace") ||
            fallback
        );
    } catch {
        return fallback;
    }
};

export type SpeedDialRailId = "core" | "chrome";

export const SPEED_DIAL_RAIL_OPEN_KEYS: Record<SpeedDialRailId, string> = {
    core: "cw::workspace::speed-dial::core-rail-open",
    chrome: "cw::workspace::speed-dial::chrome-rail-open"
};

const RAIL_OPEN_EVENT = "cwsp-sd-rail-open";

const otherRailId = (rail: SpeedDialRailId): SpeedDialRailId => (rail === "core" ? "chrome" : "core");

export const clearOtherSpeedDialRailOpenKey = (rail: SpeedDialRailId): void => {
    try {
        localStorage.setItem(SPEED_DIAL_RAIL_OPEN_KEYS[otherRailId(rail)], "0");
    } catch {
        /* private mode */
    }
};

/** Close the sibling rail when this one opens (only one sidebar open at a time). */
export const notifySpeedDialRailOpen = (rail: SpeedDialRailId): void => {
    clearOtherSpeedDialRailOpenKey(rail);
    try {
        document.dispatchEvent(
            new CustomEvent(RAIL_OPEN_EVENT, { detail: { rail } })
        );
    } catch {
        /* tests */
    }
};

export const bindSpeedDialRailExclusive = (
    rail: SpeedDialRailId,
    onOtherOpen: () => void
): (() => void) => {
    const handler = (ev: Event): void => {
        const detail = (ev as CustomEvent<{ rail?: string }>).detail;
        if (detail?.rail && detail.rail !== rail) onOtherOpen();
    };
    document.addEventListener(RAIL_OPEN_EVENT, handler);
    return () => document.removeEventListener(RAIL_OPEN_EVENT, handler);
};

type Rgba = { r: number; g: number; b: number; a: number };

let colorCanvas: CanvasRenderingContext2D | null | undefined;

const parseCssColor = (color: string): Rgba | null => {
    if (!color || color === "transparent" || color === "none") return null;
    try {
        if (colorCanvas === undefined) {
            const canvas = document.createElement("canvas");
            canvas.width = 1;
            canvas.height = 1;
            colorCanvas = canvas.getContext("2d", { 
                willReadFrequently: true, 
                alpha: true,
                colorSpace: "srgb",
                colorType: "float16",
                toneMapping: { mode: "extended" }
            });
        }
        const ctx = colorCanvas;
        if (!ctx) return null;
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "rgba(0,0,0,0)";
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1, {
            pixelFormat: "rgba-float16",
            colorType: "float16",
            colorSpace: "srgb"
        }).data;
        if (a <= 0) return null;
        return { r, g, b, a };
    } catch {
        return null;
    }
};

const compositeOver = (fg: Rgba, bg: Rgba | null): Rgba => {
    const alpha = Math.max(0, Math.min(1, fg.a));
    if (!bg || alpha >= 0.999) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
    return {
        r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
        g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
        b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
        a: 1
    };
};

const channel = (v: number): number => {
    const s = v;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

const luminance = (c: Rgba): number =>
    0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);

const contrastRatio = (a: Rgba, b: Rgba): number => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const INK_DARK: Rgba = { r: 20, g: 20, b: 22, a: 1 };
const INK_LIGHT: Rgba = { r: 247, g: 247, b: 248, a: 1 };

const inkForBackground = (bg: Rgba): string =>
    contrastRatio(bg, INK_DARK) >= contrastRatio(bg, INK_LIGHT)
        ? "rgb(20, 20, 22)"
        : "rgb(247, 247, 248)";

const wallpaperColors = (rail: HTMLElement): { contrast: string; underlying: Rgba | null } => {
    try {
        const cs = getComputedStyle(rail);
        const contrast = cs.getPropertyValue("--wallpaper-contrast-color").trim();
        const underlying = parseCssColor(cs.getPropertyValue("--wallpaper-underlying-color").trim());
        return { contrast, underlying };
    } catch {
        return { contrast: "", underlying: null };
    }
};

const isRailNode = (node: Node, rail: HTMLElement): boolean => {
    if (node === rail || rail.contains(node)) return true;
    if (!(node instanceof Element)) return false;
    return Boolean(node.closest(".speed-dial-core-rail, .speed-dial-chrome-rail"));
};

/**
 * Sample the topmost visible surface underneath the transparent toggle.
 * Settings / app menu / other windows paint a concrete background-color;
 * over Home/wallpaper all layers are transparent and we fall back to the
 * wallpaper contrast token (derived from the photo luma).
 */
const SURFACE_SELECTOR =
    ".env-shell-app-menu__frame, .speed-dial-editor, dialog[open], .view-settings, .wf-frame, ui-window, .cw-context-menu, .ui-modal, .ui-anchored-modal";

const backdropAt = (x: number, y: number, rail: HTMLElement): Rgba | null => {
    const doc = rail.ownerDocument;
    if (!doc) return null;
    const { underlying } = wallpaperColors(rail);
    const stack =
        typeof doc.elementsFromPoint === "function"
            ? doc.elementsFromPoint(x, y)
            : [doc.elementFromPoint(x, y)].filter((n): n is Element => Boolean(n));
    for (const node of stack) {
        if (isRailNode(node, rail)) continue;
        if (!(node instanceof Element)) continue;
        if (
            node.matches(
                ".speed-dial-root, .view-home, .env-shell-home-mount, .env-shell-workspace, .env-shell-root, env-shell-container, body, html"
            )
        ) {
            break;
        }
        /*
         * WHY: sample the surface (Settings / window / app menu), not a small
         * light tile icon that happens to sit under the toggle on that surface.
         */
        const surface = node.closest<HTMLElement>(SURFACE_SELECTOR);
        if (!surface) continue;
        for (let cur: HTMLElement | null = surface; cur; cur = cur.parentElement) {
            let color: Rgba | null = null;
            try {
                color = parseCssColor(getComputedStyle(cur).backgroundColor);
            } catch {
                color = null;
            }
            if (color && color.a >= 0.08) return compositeOver(color, underlying);
        }
        break;
    }
    return underlying ? compositeOver(underlying, null) : null;
};

const syncRailToggleContrast = (rail: HTMLElement, toggle: HTMLElement): void => {
    if (!rail.isConnected || !toggle.isConnected) return;
    let rect: DOMRect;
    try {
        rect = toggle.getBoundingClientRect();
    } catch {
        return;
    }
    if (rect.width < 1 || rect.height < 1) return;
    const sampled = backdropAt(rect.left + rect.width / 2, rect.top + rect.height / 2, rail);
    const fallback = wallpaperColors(rail).contrast || "#f7f7f8";
    const ink = sampled ? inkForBackground(sampled) : fallback;
    if (toggle.style.getPropertyValue("--sd-rail-toggle-ink") !== ink) {
        toggle.style.setProperty("--sd-rail-toggle-ink", ink);
    }
};

/**
 * Keep a transparent rail toggle icon readable as wallpaper / windows / app menu
 * change underneath it. Returns a disposer for listeners + observer.
 */
export const bindRailToggleContrast = (rail: HTMLElement, toggle: HTMLElement): (() => void) => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sync = (): void => {
        if (disposed) return;
        syncRailToggleContrast(rail, toggle);
    };
    const schedule = (): void => {
        if (disposed || timer != null) return;
        timer = setTimeout(() => {
            timer = null;
            sync();
        }, 60);
    };

    sync();
    try {
        toggle.addEventListener("click", schedule, { passive: true });
        window.addEventListener("resize", schedule, { passive: true });
        window.addEventListener("orientationchange", schedule);
        document.addEventListener("env-chrome-surface", schedule);
        document.addEventListener("u2-theme-change", schedule);
        document.addEventListener("pointerdown", schedule, true);
        document.addEventListener("click", schedule, true);
        document.addEventListener("transitionend", schedule, true);
    } catch {
        /* ignore */
    }
    const observer = new MutationObserver((records) => {
        for (const rec of records) {
            if (rec.target instanceof Node && isRailNode(rec.target, rail)) continue;
            schedule();
            return;
        }
    });
    try {
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["style", "class", "hidden", "data-open", "data-page", "data-minimized", "data-focused", "aria-hidden"]
        });
    } catch {
        /* ignore */
    }

    return () => {
        disposed = true;
        if (timer != null) clearTimeout(timer);
        timer = null;
        try {
            observer.disconnect();
            toggle.removeEventListener("click", schedule);
            window.removeEventListener("resize", schedule);
            window.removeEventListener("orientationchange", schedule);
            document.removeEventListener("env-chrome-surface", schedule);
            document.removeEventListener("u2-theme-change", schedule);
            document.removeEventListener("pointerdown", schedule, true);
            document.removeEventListener("click", schedule, true);
            document.removeEventListener("transitionend", schedule, true);
        } catch {
            /* ignore */
        }
    };
};
