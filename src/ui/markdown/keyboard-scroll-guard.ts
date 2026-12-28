/*
 * Filename: keyboard-scroll-guard.ts
 * FullPath: modules/projects/fl.ui/src/ui/markdown/keyboard-scroll-guard.ts
 * FIND:raw-editor
 * WHY: Android/Capacitor IME appearance resizes visualViewport and WebView may
 * scroll the focused editor / scrollport to the caret. Preserve the user's
 * scrollLeft/scrollTop across focus + keyboard transitions.
 * INVARIANT: snapshot includes scrollWidth/scrollHeight; restore clamps to the
 * current scroll range so content changes / rotation never push past bounds.
 */
export type KeyboardScrollSnapshot = {
    left: number;
    top: number;
    width: number;
    height: number;
    clientWidth: number;
    clientHeight: number;
};

export type KeyboardScrollGuardOptions = {
    /** Scroll containers owned by the editor (raw scrollport, hex/latin1 panes). */
    getElements: () => HTMLElement[];
    /** Only arm while the editor actually owns focus. */
    isActive: () => boolean;
};

export type KeyboardScrollGuard = {
    capture: () => void;
    arm: () => void;
    cancel: () => void;
    bind: () => void;
    unbind: () => void;
    dispose: () => void;
};

const RESTORE_DELAYS_MS = [0, 40, 120, 280, 520];
const GUARD_RELEASE_MS = 760;
const NAV_KEYS = new Set([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "PageUp",
    "PageDown",
    "Home",
    "End",
    " "
]);

const readSnapshot = (el: HTMLElement): KeyboardScrollSnapshot => ({
    left: el.scrollLeft,
    top: el.scrollTop,
    width: el.scrollWidth,
    height: el.scrollHeight,
    clientWidth: el.clientWidth,
    clientHeight: el.clientHeight
});

export function createKeyboardScrollGuard(options: KeyboardScrollGuardOptions): KeyboardScrollGuard {
    const snapshots = new Map<HTMLElement, KeyboardScrollSnapshot>();
    let bound = false;
    let guardActive = false;
    let restoreRaf = 0;
    let timers: Array<ReturnType<typeof setTimeout>> = [];
    const cleanups: Array<() => void> = [];

    const capture = (): void => {
        for (const el of options.getElements()) {
            snapshots.set(el, readSnapshot(el));
        }
    };

    const clearRestoreSchedule = (): void => {
        if (restoreRaf) {
            cancelAnimationFrame(restoreRaf);
            restoreRaf = 0;
        }
        for (const timer of timers) clearTimeout(timer);
        timers = [];
    };

    const restore = (): void => {
        if (!guardActive) return;
        for (const el of options.getElements()) {
            const snap = snapshots.get(el);
            if (!snap) continue;
            const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
            const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
            const left = Math.min(Math.max(0, snap.left), maxLeft);
            const top = Math.min(Math.max(0, snap.top), maxTop);
            if (Math.abs(el.scrollLeft - left) > 0.5) el.scrollLeft = left;
            if (Math.abs(el.scrollTop - top) > 0.5) el.scrollTop = top;
        }
    };

    const scheduleRestore = (): void => {
        clearRestoreSchedule();
        restore();
        if (typeof requestAnimationFrame === "function") {
            restoreRaf = requestAnimationFrame(() => {
                restoreRaf = 0;
                restore();
            });
        }
        for (const delay of RESTORE_DELAYS_MS) {
            timers.push(setTimeout(restore, delay));
        }
        timers.push(
            setTimeout(() => {
                if (!guardActive) return;
                restore();
                guardActive = false;
                timers = [];
                capture();
            }, GUARD_RELEASE_MS)
        );
    };

    const arm = (): void => {
        if (!options.isActive()) return;
        if (!guardActive) capture();
        guardActive = true;
        scheduleRestore();
    };

    const cancel = (): void => {
        if (!guardActive) return;
        clearRestoreSchedule();
        guardActive = false;
        capture();
    };

    const addListener = (
        target: EventTarget | null | undefined,
        type: string,
        listener: EventListener,
        opts?: AddEventListenerOptions | boolean
    ): void => {
        if (!target?.addEventListener) return;
        target.addEventListener(type, listener, opts);
        cleanups.push(() => target.removeEventListener?.(type, listener, opts));
    };

    const bind = (): void => {
        if (bound) return;
        bound = true;
        const onFocus = (): void => arm();
        const onBlur = (): void => {
            if (guardActive && !options.isActive()) cancel();
        };
        const onScroll = (ev: Event): void => {
            if (guardActive) {
                restore();
                return;
            }
            const target = ev.currentTarget;
            if (target instanceof HTMLElement) {
                snapshots.set(target, readSnapshot(target));
                return;
            }
            capture();
        };
        const onUserScroll = (): void => cancel();
        const onKeyDown = (ev: Event): void => {
            const key = (ev as KeyboardEvent).key || "";
            if (NAV_KEYS.has(key)) cancel();
        };
        addListener(window, "keyboardWillShow", arm as EventListener);
        addListener(window, "keyboardDidShow", arm as EventListener);
        addListener(window, "keyboardWillHide", arm as EventListener);
        addListener(window, "keyboardDidHide", arm as EventListener);
        addListener(window, "resize", arm as EventListener, { passive: true });
        addListener(window.visualViewport, "resize", arm as EventListener, { passive: true });
        addListener(document, "focusin", onFocus, true);
        addListener(document, "focusout", onBlur, true);
        for (const el of options.getElements()) {
            addListener(el, "scroll", onScroll, { passive: true });
            addListener(el, "wheel", onUserScroll, { passive: true });
            addListener(el, "touchstart", onUserScroll, { passive: true });
            addListener(el, "touchmove", onUserScroll, { passive: true });
            addListener(el, "pointerdown", onUserScroll, { passive: true });
            addListener(el, "keydown", onKeyDown);
        }
        capture();
    };

    const unbind = (): void => {
        if (!bound) return;
        bound = false;
        clearRestoreSchedule();
        guardActive = false;
        while (cleanups.length) {
            try {
                cleanups.pop()?.();
            } catch {
                /* ignore */
            }
        }
    };

    return {
        capture,
        arm,
        cancel,
        bind,
        unbind,
        dispose: () => {
            unbind();
            snapshots.clear();
        }
    };
}
