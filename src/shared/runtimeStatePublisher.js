import GLib from 'gi://GLib';

import { KEY_DISCOVERED_STATE_JSON } from './constants.js';

/**
 * Coordinates debounced atomic updates to `discovered-state-json` across managers
 * so neither overwrites the other's published state and burst signals coalesce.
 */
export class RuntimeStatePublisher {
    constructor(settings, { debounceMs = 600 } = {}) {
        this._settings = settings;
        this._debounceMs = Math.max(0, Number(debounceMs) || 0);
        this._monitors = [];
        this._indicators = {};
        this._openWindows = [];
        this._lastPublished = null;
        this._flushTimeoutId = 0;
    }

    setMonitorsAndIndicators(monitors, indicators) {
        this._monitors = Array.isArray(monitors) ? monitors : [];
        this._indicators = indicators && typeof indicators === 'object' ? indicators : {};
        this._scheduleFlush();
    }

    setOpenWindows(openWindows) {
        this._openWindows = Array.isArray(openWindows) ? openWindows : [];
        this._scheduleFlush();
    }

    _scheduleFlush() {
        if (!this._settings)
            return;

        if (this._debounceMs <= 0) {
            this.flush();
            return;
        }

        if (this._flushTimeoutId)
            return;

        this._flushTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE,
            this._debounceMs,
            () => {
                this._flushTimeoutId = 0;
                this.flush();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    flush() {
        if (this._flushTimeoutId) {
            GLib.source_remove(this._flushTimeoutId);
            this._flushTimeoutId = 0;
        }

        if (!this._settings)
            return;

        const payload = JSON.stringify({
            monitors: this._monitors,
            indicators: this._indicators,
            openWindows: this._openWindows,
        });

        if (payload === this._lastPublished)
            return;

        this._lastPublished = payload;
        if (this._settings.get_string(KEY_DISCOVERED_STATE_JSON) !== payload)
            this._settings.set_string(KEY_DISCOVERED_STATE_JSON, payload);
    }

    destroy() {
        if (this._flushTimeoutId) {
            GLib.source_remove(this._flushTimeoutId);
            this._flushTimeoutId = 0;
        }

        this._settings = null;
        this._monitors = [];
        this._indicators = {};
        this._openWindows = [];
        this._lastPublished = null;
    }
}
