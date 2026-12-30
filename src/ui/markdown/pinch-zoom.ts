/**
 * Two-finger pinch + ctrl/meta wheel font zoom for editor surfaces.
 * WHY: custom pinch keeps zoom scoped to editor text instead of browser page zoom.
 */
export type PinchZoomOptions = {
    min?: number;
    max?: number;
    getScale: () => number;
    setScale: (scale: number) => void;
    onStart?: () => void;
    onEnd?: () => void;
};

export type PinchZoomHandle = {
    attach: (el: HTMLElement) => void;
    destroy: () => void;
};

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
const distanceBetween = (a: Touch, b: Touch): number => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

export function createPinchZoom(opts: PinchZoomOptions): PinchZoomHandle {
    const min = opts.min ?? 0.55;
    const max = opts.max ?? 2.5;
    let startDist = 0;
    let startScale = 1;
    let active = false;
    const attached: HTMLElement[] = [];

    const onTouchStart = (e: TouchEvent): void => {
        if (e.touches.length === 2) {
            startDist = distanceBetween(e.touches[0], e.touches[1]) || 1;
            startScale = opts.getScale();
            active = true;
            opts.onStart?.();
        } else if (e.touches.length < 2 && active) {
            active = false;
            opts.onEnd?.();
        }
    };
    const onTouchMove = (e: TouchEvent): void => {
        if (!active || e.touches.length < 2) return;
        if (e.cancelable) e.preventDefault();
        const dist = distanceBetween(e.touches[0], e.touches[1]);
        if (!(dist > 0) || !(startDist > 0)) return;
        opts.setScale(clamp(startScale * (dist / startDist), min, max));
    };
    const onTouchEnd = (e: TouchEvent): void => {
        if (e.touches.length < 2 && active) {
            active = false;
            opts.onEnd?.();
        }
    };
    const onWheel = (e: WheelEvent): void => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0025);
        opts.setScale(clamp(opts.getScale() * factor, min, max));
        opts.onEnd?.();
    };

    const attach = (el: HTMLElement): void => {
        if (attached.includes(el)) return;
        attached.push(el);
        el.addEventListener("touchstart", onTouchStart, { passive: true });
        el.addEventListener("touchmove", onTouchMove, { passive: false });
        el.addEventListener("touchend", onTouchEnd, { passive: true });
        el.addEventListener("touchcancel", onTouchEnd, { passive: true });
        el.addEventListener("wheel", onWheel, { passive: false });
    };

    const destroy = (): void => {
        for (const el of attached) {
            el.removeEventListener("touchstart", onTouchStart);
            el.removeEventListener("touchmove", onTouchMove);
            el.removeEventListener("touchend", onTouchEnd);
            el.removeEventListener("touchcancel", onTouchEnd);
            el.removeEventListener("wheel", onWheel);
        }
        attached.length = 0;
        active = false;
    };

    return { attach, destroy };
}

export const clampZoom = (raw: unknown, fallback: number, min = 0.55, max = 2.5): number => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return clamp(n, min, max);
};

export const readStoredZoom = (key: string, fallback = 1, min = 0.55, max = 2.5): number => {
    try {
        const raw = globalThis.localStorage?.getItem?.(key);
        if (raw != null) return clampZoom(raw, fallback, min, max);
    } catch {
        /* private mode */
    }
    return fallback;
};

export const storeZoom = (key: string, value: number): void => {
    try {
        globalThis.localStorage?.setItem?.(key, String(value));
    } catch {
        /* private mode */
    }
};
