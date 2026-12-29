/*
 * Filename: motion.ts
 * FullPath: modules/projects/fl.ui/src/ui/containers/motion.ts
 * FIND:ui-motion
 * TAG:ui-motion,style-anim,exit-layer
 * WHY: Shared disappear motion for windows, menus, flyouts, modals and dialogs.
 * INVARIANT: 140ms opacity ease matches native widget fallback fade; reduced motion removes instantly.
 * INVARIANT: fill-forwards animation is cancelled in the same task as hide/remove, so the
 *            exiting surface never flashes back to opacity 1.
 * INVARIANT: in-place fade avoids computed-style cloning (which froze main thread ~1s);
 *            timeout guard prevents hangs even if an animation never settles.
 */
export const UI_EXIT_MS = 140;
export const UI_APPEAR_MS = 160;

/** Match `.sd-widget--android` fallback fade (`opacity 140ms ease`). */
export const UI_EXIT_MOTION = {
    properties: {
        opacity: [1, 0],
    },
    duration: UI_EXIT_MS,
    easing: "ease",
};

const closing = new WeakSet<Element>();
const exitTokens = new WeakMap<Element, number>();
const exitAnimations = new WeakMap<Element, Animation>();
const enterAnimations = new WeakMap<Element, Animation[]>();
const inertStates = new WeakMap<Element, boolean>();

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

const saveInert = (el: Element): void => {
    if (inertStates.has(el)) return;
    let inert = false;
    try {
        inert = Boolean((el as HTMLElement).inert);
    } catch {
        /* ignore */
    }
    inertStates.set(el, inert);
};

const releaseInert = (el: Element): void => {
    if (!inertStates.has(el)) return;
    const state = inertStates.get(el);
    inertStates.delete(el);
    try {
        if ("inert" in el) (el as HTMLElement).inert = state ?? false;
    } catch {
        /* non-HTMLElement */
    }
};

const lockInert = (el: Element): void => {
    saveInert(el);
    try {
        if ("inert" in el) (el as HTMLElement).inert = true;
    } catch {
        /* ignore */
    }
    /*
     * WHY: never stamp aria-hidden during fade — normalize sets
     * `[aria-hidden="true"] { opacity:0; visibility:collapse }`, which would
     * zero the starting opacity and make the disappear animation invisible.
     */
};

const cancelAnimationFor = (el: Element): void => {
    const animation = exitAnimations.get(el);
    exitAnimations.delete(el);
    if (!animation) return;
    try {
        animation.cancel();
    } catch {
        /* ignore */
    }
};

const cancelEnterFor = (el: Element): void => {
    const list = enterAnimations.get(el);
    enterAnimations.delete(el);
    if (!list?.length) return;
    for (const animation of list) {
        try {
            animation.cancel();
        } catch {
            /* ignore */
        }
    }
};

const rememberEnter = (el: Element, animations: Animation[]): void => {
    enterAnimations.set(el, animations);
    const clear = (): void => {
        if (enterAnimations.get(el) === animations) enterAnimations.delete(el);
    };
    void Promise.all(animations.map((a) => Promise.resolve(a.finished).catch(() => undefined))).then(clear, clear);
};

export type ElementEnterOptions = {
    duration?: number;
    /** Optional bottom-sheet slide start, e.g. "0px 100%". */
    translateFrom?: string;
};

/** Play the shared appear animation (opacity + subtle scale) for windows/menus/popups. */
export const startElementEnter = (
    el: Element,
    options: ElementEnterOptions = {}
): boolean => {
    if (!(el instanceof HTMLElement) || !el.isConnected || prefersReducedMotion(el)) return false;
    if (closing.has(el)) cancelElementExit(el);
    cancelEnterFor(el);
    if (el.hidden || el.hasAttribute("hidden") || el.hasAttribute("hidden-window")) return false;
    if (typeof el.animate !== "function") return false;
    const duration = Math.max(1, options.duration ?? UI_APPEAR_MS);
    const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
    const animations: Animation[] = [];
    const from: Keyframe = { opacity: 0, scale: "0.97" };
    const to: Keyframe = { opacity: 1, scale: "1" };
    if (options.translateFrom) {
        from.translate = options.translateFrom;
        to.translate = "0px 0px";
    }
    try {
        animations.push(el.animate([from, to], { duration, easing, fill: "none" }));
    } catch {
        try {
            animations.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing, fill: "none" }));
        } catch {
            /* no WAAPI */
        }
    }
    if (!animations.length) return false;
    rememberEnter(el, animations);
    return true;
};

/** Play the shared appear animation for a top-layer dialog and its backdrop. */
export const startDialogEnter = (dialog: HTMLDialogElement, options: ElementEnterOptions = {}): boolean => {
    if (!dialog.isConnected || prefersReducedMotion(dialog) || isElementClosing(dialog)) return false;
    cancelEnterFor(dialog);
    const duration = Math.max(1, options.duration ?? UI_APPEAR_MS);
    const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
    const animations: Animation[] = [];
    try {
        animations.push(
            dialog.animate(
                [
                    { opacity: 0, scale: "0.97" },
                    { opacity: 1, scale: "1" },
                ],
                { duration, easing, fill: "none" }
            )
        );
    } catch {
        try {
            animations.push(dialog.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing, fill: "none" }));
        } catch {
            /* no WAAPI */
        }
    }
    if (dialog.open) {
        try {
            animations.push(
                dialog.animate(
                    [{ opacity: 0 }, { opacity: 1 }],
                    { duration, easing, fill: "none", pseudoElement: "::backdrop" } as KeyframeAnimationOptions
                )
            );
        } catch {
            /* no pseudo animation */
        }
    }
    if (!animations.length) return false;
    rememberEnter(dialog, animations);
    return true;
};

type VisualState = { opacity: number; scale: number; translate: string };

const readVisualState = (el: HTMLElement): VisualState => {
    let opacity = 1;
    let scale = 1;
    let translate = "0px 0px";
    try {
        const cs = getComputedStyle(el);
        const o = Number.parseFloat(cs.opacity || "1");
        if (Number.isFinite(o)) opacity = Math.max(0, Math.min(1, o));
        const s = cs.scale;
        if (s && s !== "none") {
            const parsed = Number.parseFloat(s);
            if (Number.isFinite(parsed) && parsed > 0) scale = parsed;
        }
        if (cs.translate && cs.translate !== "none") translate = cs.translate;
    } catch {
        /* ignore */
    }
    return { opacity, scale, translate };
};

type FadeOptions = {
    duration?: number;
    translateTo?: string;
};

const playFade = (
    el: HTMLElement,
    initial: VisualState = readVisualState(el),
    options: FadeOptions = {}
): { animation: Animation | null; settled: Promise<void> } => {
    if (prefersReducedMotion(el) || typeof el.animate !== "function") {
        return { animation: null, settled: Promise.resolve() };
    }
    const from = initial.opacity;
    const fromScale = initial.scale;
    const duration = Math.max(1, options.duration ?? UI_EXIT_MS);
    let animation: Animation | null = null;
    const fromFrame: Keyframe = { opacity: from, scale: String(fromScale) };
    const toFrame: Keyframe = { opacity: 0, scale: "0.98" };
    if (options.translateTo) {
        fromFrame.translate = initial.translate || "0px 0px";
        toFrame.translate = options.translateTo;
    }
    try {
        animation = el.animate([fromFrame, toFrame], {
            duration,
            easing: "ease",
            fill: "forwards",
        });
        exitAnimations.set(el, animation);
    } catch {
        try {
            animation = el.animate([{ opacity: from }, { opacity: 0 }], {
                duration,
                easing: "ease",
                fill: "forwards",
            });
            exitAnimations.set(el, animation);
        } catch {
            animation = null;
        }
    }
    if (!animation) return { animation: null, settled: Promise.resolve() };
    let timer = 0;
    const watchdog = new Promise<void>((resolve) => {
        timer = globalThis.setTimeout(resolve, duration + 240) as unknown as number;
    });
    const settled = Promise.race([
        Promise.resolve(animation.finished).catch(() => undefined),
        watchdog,
    ]).then(() => {
        globalThis.clearTimeout(timer);
    });
    return { animation, settled };
};

/** Cancel an in-flight in-place exit (persistent singleton reopened before fade ends). */
export const cancelElementExit = (el: Element): void => {
    if (!closing.has(el)) {
        releaseInert(el);
        el.removeAttribute("data-ui-closing");
        cancelAnimationFor(el);
        return;
    }
    bumpToken(el);
    clearClosing(el);
    cancelAnimationFor(el);
    releaseInert(el);
};

export type ElementExitOptions = {
    motion?: unknown;
    duration?: number;
    /** Optional bottom-sheet slide end, e.g. "0px 100%". */
    translateTo?: string;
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
    const initial = readVisualState(el as HTMLElement);
    cancelEnterFor(el);
    const token = bumpToken(el);
    markClosing(el);
    const current = (): boolean => exitTokens.get(el) === token;
    if (prefersReducedMotion(el)) {
        clearClosing(el);
        options.onFinished?.();
        return true;
    }
    lockInert(el);
    const { settled } = playFade(el as HTMLElement, initial, {
        duration: options.duration,
        translateTo: options.translateTo,
    });
    await settled;
    if (!current()) return false;
    /*
     * Cancel fill-forwards before callback: callback hides/removes synchronously
     * in this task, so reverting opacity cannot paint a flash frame.
     */
    cancelAnimationFor(el);
    clearClosing(el);
    if (prefersReducedMotion(el)) releaseInert(el);
    options.onFinished?.();
    return true;
};

/** Restore a persistent singleton before reopening it (cancels exit if still fading). */
export const restoreElementInteractive = (el: Element): void => {
    if (closing.has(el)) {
        cancelElementExit(el);
        return;
    }
    releaseInert(el);
    el.removeAttribute("data-ui-closing");
    cancelAnimationFor(el);
};

export type LayerExitOptions = {
    motion?: unknown;
    onFinished?: () => void;
    onCancelled?: () => void;
};

/**
 * Fade a disposable element in place, then remove it. Absolute/fixed layers keep
 * their geometry without re-parenting; no computed-style clone or layout jump.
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
    const ok = await startElementExit(el, {
        onFinished: () => {
            try {
                el.remove();
            } catch {
                /* already detached */
            }
            options.onFinished?.();
        },
        onCancelled: () => options.onCancelled?.(),
    });
    return ok;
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
    const initial = readVisualState(dialog);
    cancelEnterFor(dialog);
    let backdropAnimation: Animation | null = null;
    if (dialog.open && typeof dialog.animate === "function") {
        try {
            backdropAnimation = dialog.animate(
                [{ opacity: 1 }, { opacity: 0 }],
                {
                    duration: UI_EXIT_MS,
                    easing: "ease",
                    fill: "forwards",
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
    const token = bumpToken(dialog);
    markClosing(dialog);
    lockInert(dialog);
    const { settled } = playFade(dialog, initial);
    await settled;
    if (exitTokens.get(dialog) !== token) {
        cancelBackdrop();
        return false;
    }
    cancelAnimationFor(dialog);
    cancelBackdrop();
    clearClosing(dialog);
    if (prefersReducedMotion(dialog)) releaseInert(dialog);
    options.onFinished?.();
    return true;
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
