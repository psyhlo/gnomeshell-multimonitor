/**
 * Pure helper functions for deciding which monitor should host the GNOME
 * Applications overview (app grid) when triggered by pointer vs keyboard.
 */

/**
 * Returns the monitor index containing `(x, y)`, or `-1` if no monitor contains the point.
 *
 * @param {Array<{ x: number, y: number, width: number, height: number }>} monitors
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
export function findMonitorIndexAtPoint(monitors, x, y) {
    if (!Array.isArray(monitors) || !Number.isFinite(x) || !Number.isFinite(y))
        return -1;

    for (let i = 0; i < monitors.length; i++) {
        const mon = monitors[i];
        if (!mon)
            continue;

        const mx = Number(mon.x);
        const my = Number(mon.y);
        const mw = Number(mon.width);
        const mh = Number(mon.height);
        if (!Number.isFinite(mx) || !Number.isFinite(my) || !Number.isFinite(mw) || !Number.isFinite(mh))
            continue;
        if (mw <= 0 || mh <= 0)
            continue;

        if (x >= mx && x < mx + mw && y >= my && y < my + mh)
            return i;
    }

    return -1;
}

/**
 * Resolves which monitor should host the App Grid based on how it was triggered.
 * Keyboard triggers (e.g. Super, Super+A) always keep the App Grid on `primaryIndex`.
 * Recent pointer/touch triggers on a valid monitor move it to that monitor.
 *
 * @param {object} params
 * @param {boolean} [params.enabled=true]
 * @param {number} [params.primaryIndex=0]
 * @param {number} [params.monitorCount=1]
 * @param {string} [params.triggerType='none']
 * @param {number} [params.triggerMonitorIndex=-1]
 * @param {number} [params.triggerAgeMs=0]
 * @param {number} [params.maxPointerAgeMs=400]
 * @returns {number}
 */
export function resolveAppGridTargetMonitor({
    enabled = true,
    primaryIndex = 0,
    monitorCount = 1,
    triggerType = 'none',
    triggerMonitorIndex = -1,
    triggerAgeMs = 0,
    maxPointerAgeMs = 400,
} = {}) {
    const safePrimary = Number.isInteger(primaryIndex) && primaryIndex >= 0 ? primaryIndex : 0;

    if (!enabled || !Number.isInteger(monitorCount) || monitorCount <= 1)
        return safePrimary;

    if (triggerType !== 'pointer')
        return safePrimary;

    if (!Number.isFinite(triggerAgeMs) || triggerAgeMs < 0 || triggerAgeMs > maxPointerAgeMs)
        return safePrimary;

    if (!Number.isInteger(triggerMonitorIndex) || triggerMonitorIndex < 0 || triggerMonitorIndex >= monitorCount)
        return safePrimary;

    return triggerMonitorIndex;
}
