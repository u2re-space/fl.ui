/*
 * Filename: motion.ts
 * FullPath: modules/projects/fl.ui/src/ui/containers/motion.ts
 * FIND:ui-motion
 * TAG:ui-motion,style-anim,exit-layer
 * WHY: Shared disappear motion for windows, menus, flyouts, modals and dialogs.
 * INVARIANT: 140ms opacity ease matches native widget fallback fade; reduced motion removes instantly.
 * INVARIANT: disposable surfaces exit through Lure ExitLayer so reflow never moves the dying node.
 */
import { appear, disappear, type AnimationOptions } from "@fest-lib/style-lib";
import { runExitLayer } from "@fest-lib/lure";

export const UI_EXIT_MS = 140;

/** Match `.sd-widget--android` fallback fade (`opacity 140ms ease`). */
export const UI_EXIT_MOTION: AnimationOptions = {
    properties: {
        opacity: [1, 0],
    },
    duration: UI_EXIT_MS,
    easing: "ease",
};

const closing = new WeakSet<Element>();
const exitTokens = new WeakMap<Element, number>();

const bumpToken = (el: Element): number => {
    const next = (exitTokens.get(el) ?? 0) + 1;
    exitTokens.set(el, next);
    return next;
};

export const prefersReducedMotion = (el?: Element | null): boolean => {
    if (el?.hasAttribute?.("data-instant")) return true;
    try {
        return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
        return false;
    }
};

export const isElementClosing = (el: Element): boolean => closing.has(el);

const markClosing = (el: Element): void => {
    closing.add(el);
    el.setAttribute("data-ui-closing", "");
};

const clearClosing = (el: Element): void => {
    closing.delete(el);
    el.removeAttribute("data-ui-closing");
};

const releaseInert = (el: Element): void => {
    try {
        if ("inert" in el) (el as HTMLElement).inert = false;
    } catch {
        /* non-HTMLElement */
    }
    el.removeAttribute("aria-hidden");
};

/** Cancel an in-flight in-place exit (persistent singleton reopened before fade ends). */
export const cancelElementExit = (el: Element): void => {
    if (!closing.has(el)) {
        releaseInert(el);
        el.removeAttribute("data-ui-closing");
        return;
    }
    bumpToken(el);
    clearClosing(el);
    releaseInert(el);
    try {
        void appear(el, null)?.catch?.(() => undefined);
    } catch {
        /* non-Element host */
    }
};

export type ElementExitOptions = {
    motion?: AnimationOptions | null;
    onFinished?: () => void;
    onCancelled?: () => void;
};

/**
 * Play an in-place disappearance (keeps the element connected until finished).
 * Returns true when the exit completed; false when cancelled or superseded.
 */
export const startElementExit = async (
    el: Element,
    options: ElementExitOptions = {}
): Promise<boolean> => {
    if (closing.has(el)) return false;
    const token = bumpToken(el);
    markClosing(el);
    const current = (): boolean => exitTokens.get(el) === token;
    try {
        const ok = await disappear(el, options.motion === undefined ? UI_EXIT_MOTION : options.motion);
        if (!current()) return false;
        clearClosing(el);
        if (ok) {
            options.onFinished?.();
        } else {
            releaseInert(el);
            options.onCancelled?.();
        }
        return Boolean(ok);
    } catch (err) {
        if (current()) {
            clearClosing(el);
            releaseInert(el);
            options.onCancelled?.();
        }
        console.warn("[fl-ui/motion] exit failed", err);
        return false;
    }
};

/** Restore a persistent singleton before reopening it (cancels exit if still fading). */
export const restoreElementInteractive = (el: Element): void => {
    if (closing.has(el)) {
        cancelElementExit(el);
        return;
    }
    releaseInert(el);
    el.removeAttribute("data-ui-closing");
};

export type LayerExitOptions = {
    motion?: AnimationOptions | null;
    onFinished?: () => void;
    onCancelled?: () => void;
};

/**
 * Remove a disposable element through Lure ExitLayer so it fades above app chrome
 * in its last viewport rect without shifting layout. Native widgets sync treats
 * `[data-exit-ghost]` as a top-layer occluder.
 */
export const exitElementViaLayer = async (
    el: HTMLElement,
    options: LayerExitOptions = {}
): Promise<boolean> => {
    if (!el.isConnected) {
        options.onFinished?.();
        return true;
    }
    if (prefersReducedMotion(el)) {
        el.remove();
        options.onFinished?.();
        return true;
    }
    if (closing.has(el)) return false;
    const token = bumpToken(el);
    markClosing(el);
    const parent = el.parentNode;
    const motion = options.motion === undefined ? UI_EXIT_MOTION : options.motion;
    let result: "removed" | "kept" = "removed";
    try {
        result = await runExitLayer(el, parent, motion);
    } catch (err) {
        console.warn("[fl-ui/motion] exit layer failed", err);
        try {
            el.remove();
        } catch {
            /* already detached */
        }
    }
    if (exitTokens.get(el) !== token) return false;
    clearClosing(el);
    releaseInert(el);
    if (result === "removed") {
        options.onFinished?.();
        return true;
    }
    options.onCancelled?.();
    return false;
};

/**
 * Native top-layer dialog exit: fade the dialog and its `::backdrop` together
 * before the caller calls `dialog.close()`/`remove()`.
 */
export const startDialogExit = async (
    dialog: HTMLDialogElement,
    options: ElementExitOptions = {}
): Promise<boolean> => {
    if (!dialog.isConnected) {
        options.onFinished?.();
        return true;
    }
    if (prefersReducedMotion(dialog)) {
        options.onFinished?.();
        return true;
    }
    if (isElementClosing(dialog)) return false;
    let backdropAnimation: Animation | null = null;
    if (dialog.open && typeof dialog.animate === "function") {
        try {
            backdropAnimation = dialog.animate(
                [{ opacity: 1 }, { opacity: 0 }],
                {
                    duration: UI_EXIT_MS,
                    easing: "ease",
                    fill: "none",
                    pseudoElement: "::backdrop",
                } as KeyframeAnimationOptions
            );
        } catch {
            backdropAnimation = null;
        }
    }
    const cancelBackdrop = (): void => {
        try {
            backdropAnimation?.cancel();
        } catch {
            /* ignore */
        }
    };
    const ok = await startElementExit(dialog, {
        ...options,
        onFinished: () => {
            cancelBackdrop();
            options.onFinished?.();
        },
        onCancelled: () => {
            cancelBackdrop();
            options.onCancelled?.();
        },
    });
    if (!ok) cancelBackdrop();
    return ok;
};

/** Close/dispose a modal dialog with the shared disappear animation. */
export const closeDialogWithMotion = (
    dialog: HTMLDialogElement,
    dispose: () => void
): void => {
    if (!dialog.isConnected) {
        dispose();
        return;
    }
    if (isElementClosing(dialog)) return;
    void startDialogExit(dialog, {
        onFinished: dispose,
        onCancelled: dispose,
    });
};
