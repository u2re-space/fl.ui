/*
 * Filename: modal-back.ts
 * FullPath: modules/projects/fl.ui/src/ui/containers/modal/modal-back.ts
 * Change date and time: 17.30.00_30.12.2026
 * Reason for changes: Native dialog modals need ordered topmost-first back navigation via their cancel lifecycle.
 */

import { registerTransientOverlay } from "@fest-lib/lure";

/**
 * Register a native `<dialog>` modal with the shared back stack.
 * Uses the same ordered priority sequence as openModal/registerTransientOverlay
 * so nested dialogs close last-in-first-out (topmost layer first).
 * Dispatch `cancel` so each dialog runs its own motion/cleanup/cancel callbacks.
 */
export const registerModalDialogBack = (dialog: HTMLDialogElement): (() => void) =>
    registerTransientOverlay({
        kind: "modal",
        element: dialog,
        isActive: () =>
            dialog.isConnected &&
            dialog.open &&
            !dialog.hasAttribute("data-ui-closing"),
        close: () => {
            if (!dialog.isConnected || !dialog.open) return false;
            dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
            return true;
        }
    });
