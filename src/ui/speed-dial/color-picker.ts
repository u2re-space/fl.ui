/*
 * Filename: color-picker.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/color-picker.ts
 * Change date and time: 14.20.00_29.12.2026
 * Reason for changes: Shared color normalization + EyeDropper API helper for tile/figure colors.
 * FIND:color-picker
 * TAG:speed-dial,color,eyedropper
 */

import { startDialogEnter } from "fl-ui/containers/motion";

export const COLOR_AUTO = "auto";

/** Normalize #rgb/#rrggbb (or auto/default/empty) for persisted meta values. */
export function normalizeColorSetting(raw: unknown): string {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!value || value === "auto" || value === "default" || value === "inherit" || value === "none") {
        return COLOR_AUTO;
    }
    const hex = value.startsWith("#") ? value : `#${value}`;
    if (/^#[0-9a-f]{6}$/.test(hex)) return hex;
    if (/^#[0-9a-f]{3}$/.test(hex)) {
        return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    }
    return COLOR_AUTO;
}

/** Concrete CSS color, or "" when auto/default. */
export function resolveColorCss(raw: unknown): string {
    const value = normalizeColorSetting(raw);
    return value === COLOR_AUTO ? "" : value;
}

type CwsBridgePluginLike = {
    invoke?: (options: { channel: string; payload?: Record<string, unknown> }) => Promise<unknown>;
};

type CwsBridgeGlobal = typeof globalThis & {
    __CWS_BRIDGE_PLUGIN__?: CwsBridgePluginLike;
    Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: { CwsBridge?: CwsBridgePluginLike };
    };
};

const getCapacitorBridgePlugin = (): CwsBridgePluginLike | null => {
    try {
        const g = globalThis as CwsBridgeGlobal;
        if (!g.Capacitor?.isNativePlatform?.()) return null;
        const plugin = g.__CWS_BRIDGE_PLUGIN__ || g.Capacitor?.Plugins?.CwsBridge;
        return typeof plugin?.invoke === "function" ? plugin : null;
    } catch {
        return null;
    }
};

/**
 * WHY: Android WebView's native EyeDropper launches com.android.eyedropper with
 * Activity.startActivityForResult, but Capacitor's BridgeActivity never forwards
 * that result to WebView.onActivityResult. The promise never settles and the
 * WebView EyeDropper instance stays "already open" forever. Capacitor uses our
 * CwsBridge activity-result channel instead; browser/PWA keeps native API.
 */
const supportsNativeBridgeEyeDropper = (): boolean => Boolean(getCapacitorBridgePlugin());

/** Feature-detect the EyeDropper API (native CwsBridge on Capacitor, browser API elsewhere). */
export function supportsEyeDropper(): boolean {
    if (supportsNativeBridgeEyeDropper()) return true;
    try {
        return typeof (globalThis as { EyeDropper?: unknown }).EyeDropper === "function";
    } catch {
        return false;
    }
}

const waitForNativePickPaint = (): Promise<void> =>
    new Promise((resolve) => {
        let settled = false;
        const finish = (): void => {
            if (settled) return;
            settled = true;
            resolve();
        };
        try {
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => {
                    try {
                        if (typeof requestAnimationFrame === "function") {
                            requestAnimationFrame(finish);
                            return;
                        }
                    } catch {
                        /* fall through */
                    }
                    finish();
                });
            }
        } catch {
            /* ignore */
        }
        /* WHY: rAF can stall in WebView; never block starting the native picker. */
        setTimeout(finish, 80);
    });

const pickColorWithNativeBridge = async (): Promise<string | null> => {
    const plugin = getCapacitorBridgePlugin();
    if (!plugin?.invoke) return null;
    try {
        const raw = await plugin.invoke({ channel: "eyedropper:pick", payload: {} });
        const result = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const wrapped =
            result.value && typeof result.value === "object"
                ? (result.value as Record<string, unknown>)
                : result;
        const echo =
            wrapped.echo && typeof wrapped.echo === "object"
                ? (wrapped.echo as Record<string, unknown>)
                : wrapped;
        const value = echo.color ?? echo.sRGBHex ?? wrapped.color ?? result.color ?? "";
        const hex = normalizeColorSetting(value);
        return hex === COLOR_AUTO ? null : hex;
    } catch {
        return null;
    }
};

export async function pickColorWithEyeDropper(): Promise<string | null> {
    if (supportsNativeBridgeEyeDropper()) {
        /* Hide surface synchronously, then let WebView paint it before native launch. */
        await waitForNativePickPaint();
        return pickColorWithNativeBridge();
    }
    const Ctor = (globalThis as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex?: string }> } })
        .EyeDropper;
    if (typeof Ctor !== "function") return null;
    try {
        const result = await new Ctor().open();
        const hex = normalizeColorSetting(result?.sRGBHex || "");
        return hex === COLOR_AUTO ? null : hex;
    } catch {
        return null;
    }
}

export type ColorFieldController = {
    get: () => string;
    set: (value: unknown) => void;
};

const hideDisplayTemporarily = (el: HTMLElement): (() => void) => {
    const prevDisplay = el.style.getPropertyValue("display");
    const prevPriority = el.style.getPropertyPriority("display");
    el.style.setProperty("display", "none", "important");
    void el.offsetHeight;
    return () => {
        if (!el.isConnected) return;
        if (prevDisplay) el.style.setProperty("display", prevDisplay, prevPriority);
        else el.style.removeProperty("display");
    };
};

/**
 * Hide an arbitrary surface (e.g. Settings view/window) while EyeDropper samples
 * the screen, then restore it. Browser EyeDropper.open() MUST be invoked
 * synchronously in the click task because it consumes transient user activation.
 */
export function pickColorWithHiddenSurface(
    surface: HTMLElement | null
): Promise<string | null> {
    const restore = surface ? hideDisplayTemporarily(surface) : () => {};
    let pending: Promise<string | null>;
    try {
        // Invoke first, before any await/microtask.
        pending = pickColorWithEyeDropper();
    } catch {
        pending = Promise.resolve(null);
    }
    /*
     * WHY: restore/return synchronously when the picker promise settles — rAF
     * waits hang in Capacitor WebView after native picker return, leaving the
     * surface hidden and the chosen color unapplied.
     */
    return pending.then(
        (hex) => {
            restore();
            return hex;
        },
        () => {
            restore();
            return null;
        }
    );
}

/**
 * Temporarily hide the editor dialog + backdrop while EyeDropper samples the
 * screen. Author `.speed-dial-editor { display: grid }` overrides the UA
 * `dialog:not([open]) { display: none }`, so `close()` alone left the form
 * visible (especially in Capacitor WebView). Hide explicitly and restore.
 */
function suspendModalForEyeDropper(
    trigger: HTMLElement
): (() => Promise<void>) | null {
    const hideModal = (el: HTMLElement): (() => void) => {
        const wasHidden = el.hidden;
        el.hidden = true;
        const restoreDisplay = hideDisplayTemporarily(el);
        return () => {
            if (!el.isConnected) return;
            el.hidden = wasHidden;
            restoreDisplay();
        };
    };
    const dialog = trigger.closest<HTMLDialogElement>("dialog");
    if (dialog?.open) {
        const restoreFocus = trigger;
        try {
            dialog.close();
        } catch {
            /* non-modal fallback */
        }
        const restoreVisibility = hideModal(dialog);
        return () => {
            /* Restore synchronously: Capacitor WebView can stall rAF after native picker return. */
            restoreVisibility();
            if (!dialog.isConnected) return;
            try {
                if (!dialog.open) dialog.showModal();
            } catch {
                dialog.setAttribute("open", "");
                dialog.style.setProperty("position", "fixed", "important");
                dialog.style.setProperty("inset", "0", "important");
                dialog.style.setProperty("z-index", "2147483646", "important");
            }
            startDialogEnter(dialog);
            try {
                restoreFocus.focus({ preventScroll: true });
            } catch {
                /* ignore */
            }
        };
    }
    const modal = trigger.closest<HTMLElement>(
        ".speed-dial-editor, [role='dialog'], .modal, .modal-form"
    );
    if (!modal) return null;
    const restoreVisibility = hideModal(modal);
    return () => {
        restoreVisibility();
        try {
            trigger.focus({ preventScroll: true });
        } catch {
            /* ignore */
        }
    };
}

/**
 * Wire a color input + Auto checkbox + EyeDropper button.
 * Markup contract:
 *   input[type=color][name=NAME], input[type=checkbox][name=NAMEAuto],
 *   button[data-eyedropper=NAME]
 */
export function bindColorField(root: ParentNode, name: string): ColorFieldController | null {
    const color = root.querySelector<HTMLInputElement>(`input[type="color"][name="${name}"]`);
    if (!color) return null;
    const auto = root.querySelector<HTMLInputElement>(`input[type="checkbox"][name="${name}Auto"]`);
    const dropper = root.querySelector<HTMLButtonElement>(`button[data-eyedropper="${name}"]`);
    const fallback = color.value || "#1a1a1e";
    const syncAutoVisual = (): void => {
        color.toggleAttribute("data-auto", Boolean(auto?.checked));
        color.setAttribute("aria-disabled", auto?.checked ? "true" : "false");
    };
    const set = (value: unknown): void => {
        const normalized = normalizeColorSetting(value);
        if (normalized === COLOR_AUTO) {
            if (auto) auto.checked = true;
            if (!color.value) color.value = fallback;
        } else {
            color.value = normalized;
            if (auto) auto.checked = false;
        }
        syncAutoVisual();
    };
    const get = (): string => (auto?.checked ? COLOR_AUTO : normalizeColorSetting(color.value || fallback));
    color.addEventListener("input", () => {
        if (auto) auto.checked = false;
        syncAutoVisual();
    });
    auto?.addEventListener("change", syncAutoVisual);
    if (dropper) {
        if (!supportsEyeDropper()) {
            dropper.disabled = true;
            dropper.setAttribute("title", "EyeDropper is available in Chrome / Android 17+");
            dropper.setAttribute("aria-disabled", "true");
        } else {
            dropper.addEventListener("click", (event) => {
                event.preventDefault();
                const restoreModal = suspendModalForEyeDropper(dropper);
                /*
                 * INVARIANT: call pick synchronously in the click task. Browser
                 * EyeDropper.open() consumes transient activation; Capacitor uses
                 * the native CwsBridge channel and hides the surface first.
                 */
                const pick = pickColorWithEyeDropper();
                void pick
                    .then((hex) => {
                        if (!hex) return;
                        color.value = hex;
                        if (auto) auto.checked = false;
                        color.dispatchEvent(new Event("input", { bubbles: true }));
                        syncAutoVisual();
                    })
                    .finally(() => {
                        if (restoreModal) void restoreModal();
                    });
            });
        }
    }
    return { get, set };
}

/** Shared color row HTML for shortcut/app-menu tile editors. */
export function colorFieldMarkup(opts: {
    id: string;
    name: string;
    label: string;
}): string {
    const { id, name, label } = opts;
    return `
                <div class="modal-field" data-field="${name}">
                    <label for="${id}">${label}</label>
                    <div class="sd-color-row">
                        <input id="${id}" name="${name}" type="color" value="#1a1a1e" />
                        <span class="sd-color-auto">
                            <input id="${id}-auto" name="${name}Auto" type="checkbox" checked />
                            <span>Auto / default</span>
                        </span>
                        <button type="button" class="btn secondary sd-color-pick" data-eyedropper="${name}" title="Pick color from screen" aria-label="Pick ${label.toLowerCase()} from screen">
                            <ui-icon icon="eyedropper" icon-style="duotone" aria-hidden="true"></ui-icon>
                        </button>
                    </div>
                </div>`;
}
