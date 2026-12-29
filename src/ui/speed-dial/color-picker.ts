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

/** Feature-detect the EyeDropper API (Chrome desktop/Android 17+ WebView). */
export function supportsEyeDropper(): boolean {
    try {
        return typeof (globalThis as { EyeDropper?: unknown }).EyeDropper === "function";
    } catch {
        return false;
    }
}

export async function pickColorWithEyeDropper(): Promise<string | null> {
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

/**
 * Temporarily remove the editor dialog + backdrop while EyeDropper samples the
 * screen. Returns a restore callback that reopens with the shared enter motion.
 */
function suspendModalForEyeDropper(
    trigger: HTMLElement
): (() => Promise<void>) | null {
    const dialog = trigger.closest<HTMLDialogElement>("dialog");
    if (dialog?.open) {
        const restoreFocus = trigger;
        try {
            dialog.close();
        } catch {
            /* non-modal fallback */
        }
        return async () => {
            // Let the EyeDropper overlay finish closing before the dialog's enter motion.
            await new Promise<void>((resolve) => {
                if (typeof requestAnimationFrame === "function") {
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
                } else {
                    setTimeout(resolve, 32);
                }
            });
            if (!dialog.isConnected) return;
            try {
                dialog.showModal();
            } catch {
                dialog.setAttribute("open", "");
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
    const wasHidden = modal.hidden;
    modal.hidden = true;
    return async () => {
        await new Promise<void>((resolve) => {
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            } else {
                setTimeout(resolve, 32);
            }
        });
        if (!modal.isConnected) return;
        modal.hidden = wasHidden;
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
                void pickColorWithEyeDropper()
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
