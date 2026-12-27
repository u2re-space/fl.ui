/**
 * FIND:paint-yield
 * WHY: HEX/raw encode+DOM write of a whole image freezes Capacitor.
 * PERF: yield after each chunk so the first screen can paint.
 */

type IdleDeadline = { didTimeout: boolean; timeRemaining: () => number };

/**
 * Race requestIdleCallback against a timer so paint yields on whichever comes
 * first, and cancel/clear the loser to avoid retaining work.
 */
export const yieldToMain = (): Promise<void> => {
    const g = globalThis as unknown as {
        requestIdleCallback?: (cb: (d: IdleDeadline) => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
        setTimeout: typeof setTimeout;
        clearTimeout: typeof clearTimeout;
    };
    const ric = g.requestIdleCallback;
    if (typeof ric !== "function") {
        return new Promise((resolve) => {
            g.setTimeout(resolve, 0);
        });
    }
    let idleId: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const cleanup = (): void => {
        if (idleId !== null) {
            try {
                g.cancelIdleCallback?.(idleId);
            } catch {
                /* already ran */
            }
            idleId = null;
        }
        if (timer !== null) {
            g.clearTimeout(timer);
            timer = null;
        }
    };
    const finish = (resolve: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
    };
    return new Promise<void>((resolve) => {
        const idle = new Promise<void>((done) => {
            idleId = ric(() => done(), { timeout: 24 });
        });
        const timerPromise = new Promise<void>((done) => {
            timer = g.setTimeout(done, 24);
        });
        void Promise.race([idle, timerPromise]).then(() => finish(resolve));
    });
};
