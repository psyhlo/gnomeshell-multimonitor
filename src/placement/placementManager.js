import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    KEY_AUTOFOCUS_WINDOWS,
    KEY_DEFAULT_WINDOW_POLICY,
    KEY_ENABLE_MOVE_WINDOW_SHORTCUT,
    KEY_ENABLE_WINDOW_PLACEMENT,
    KEY_KEEP_DIALOGS_ON_PARENT,
    KEY_MOVE_WINDOW_OTHER_MONITOR,
    KEY_REMEMBERED_WINDOW_MONITORS_JSON,
    KEY_WINDOW_PLACEMENT_RULES_JSON,
} from '../shared/constants.js';
import {
    computeCenteredFramePosition,
    getStableAppKey,
    matchWindowRule,
    parsePlacementRulesJson,
    parseRememberedMonitorsJson,
    resolveTargetMonitorIndex,
    shouldRecenterCornerDialog,
    updateRememberedMonitor,
} from '../shared/placementModel.js';

const MAX_ENFORCEMENT_ATTEMPTS = 3;
const FULLSCREEN_SETTLE_DELAY_MS = 60;
const REMEMBER_SAVE_DEBOUNCE_MS = 500;
const OPEN_WINDOWS_DEBOUNCE_MS = 500;

/**
 * Manages smart monitor placement for newly launched windows (including fullscreen
 * SDL/XWayland games), per-app rules, remembered monitors, and a move-window shortcut.
 */
export class PlacementManager {
    constructor(settings, panelManager, statePublisher) {
        this._settings = settings;
        this._panelManager = panelManager;
        this._statePublisher = statePublisher;

        this._enabled = false;
        this._windowTrackers = new Map();
        this._adHocTimeouts = new Set();
        this._userGrabWindow = null;
        this._lastFocusedMonitorIndex = -1;
        this._rules = [];
        this._rememberedMonitors = {};
        this._placementEnabled = true;
        this._defaultPolicy = 'system';
        this._keepDialogsOnParent = true;
        this._autofocusWindows = false;
        this._mutterSettings = null;
        this._centerNewWindows = true;
        this._ignoreRememberedChange = false;
        this._mutterSettings = null;
        this._centerNewWindows = true;
        this._rememberSaveTimeoutId = 0;
        this._publishWindowsTimeoutId = 0;
        this._keybindingRegistered = false;
    }

    enable() {
        if (this._enabled)
            return;

        this._enabled = true;
        this._placementEnabled = this._settings.get_boolean(KEY_ENABLE_WINDOW_PLACEMENT);
        this._defaultPolicy = this._settings.get_string(KEY_DEFAULT_WINDOW_POLICY);
        this._keepDialogsOnParent = this._settings.get_boolean(KEY_KEEP_DIALOGS_ON_PARENT);
        this._autofocusWindows = this._settings.get_boolean(KEY_AUTOFOCUS_WINDOWS);
        this._mutterSettings = new Gio.Settings({ schema_id: 'org.gnome.mutter' });
        this._centerNewWindows = this._mutterSettings.get_boolean('center-new-windows');
        this._mutterSettings.connectObject(
            'changed::center-new-windows', () => {
                this._centerNewWindows = this._mutterSettings.get_boolean('center-new-windows');
            },
            this
        );
        this._rules = parsePlacementRulesJson(
            this._settings.get_string(KEY_WINDOW_PLACEMENT_RULES_JSON)
        );
        this._rememberedMonitors = parseRememberedMonitorsJson(
            this._settings.get_string(KEY_REMEMBERED_WINDOW_MONITORS_JSON)
        );
        this._updateLastFocusedMonitor();

        for (const actor of global.get_window_actors()) {
            const metaWindow = actor?.meta_window ?? null;
            if (metaWindow)
                this._trackWindow(metaWindow, { applyPlacement: false });
        }

        global.display.connectObject(
            'window-created', (_display, metaWindow) => this._onWindowCreated(metaWindow),
            'window-demands-attention', (_display, metaWindow) => this._onWindowDemandsAttention(metaWindow),
            'window-marked-urgent', (_display, metaWindow) => this._onWindowDemandsAttention(metaWindow),
            'window-entered-monitor', (_display, _monitorIdx, metaWindow) => {
                this._onWindowEnteredMonitor(metaWindow);
            },
            'grab-op-begin', (_display, metaWindow) => {
                this._userGrabWindow = metaWindow ?? null;
            },
            'grab-op-end', (_display, metaWindow) => {
                if (this._userGrabWindow === metaWindow && metaWindow) {
                    this._userGrabWindow = null;
                    this._stopEnforcement(metaWindow);
                    this._recordWindowMonitor(metaWindow);
                    this._schedulePublishOpenWindows();
                } else {
                    this._userGrabWindow = null;
                }
            },
            'notify::focus-window', () => this._updateLastFocusedMonitor(),
            this
        );

        Main.layoutManager.connectObject(
            'monitors-changed', () => this._schedulePublishOpenWindows(),
            this
        );

        this._settings.connectObject(
            `changed::${KEY_ENABLE_WINDOW_PLACEMENT}`, () => {
                this._placementEnabled = this._settings.get_boolean(KEY_ENABLE_WINDOW_PLACEMENT);
            },
            `changed::${KEY_DEFAULT_WINDOW_POLICY}`, () => {
                this._defaultPolicy = this._settings.get_string(KEY_DEFAULT_WINDOW_POLICY);
            },
            `changed::${KEY_KEEP_DIALOGS_ON_PARENT}`, () => {
                this._keepDialogsOnParent = this._settings.get_boolean(KEY_KEEP_DIALOGS_ON_PARENT);
            },
            `changed::${KEY_AUTOFOCUS_WINDOWS}`, () => {
                this._autofocusWindows = this._settings.get_boolean(KEY_AUTOFOCUS_WINDOWS);
            },
            `changed::${KEY_WINDOW_PLACEMENT_RULES_JSON}`, () => {
                this._rules = parsePlacementRulesJson(
                    this._settings.get_string(KEY_WINDOW_PLACEMENT_RULES_JSON)
                );
            },
            `changed::${KEY_REMEMBERED_WINDOW_MONITORS_JSON}`, () => {
                if (!this._ignoreRememberedChange) {
                    this._rememberedMonitors = parseRememberedMonitorsJson(
                        this._settings.get_string(KEY_REMEMBERED_WINDOW_MONITORS_JSON)
                    );
                }
            },
            `changed::${KEY_ENABLE_MOVE_WINDOW_SHORTCUT}`, () => this._syncKeybinding(),
            `changed::${KEY_MOVE_WINDOW_OTHER_MONITOR}`, () => this._syncKeybinding(),
            this
        );

        this._syncKeybinding();
        this._schedulePublishOpenWindows();
    }

    _onWindowDemandsAttention(metaWindow) {
        if (!this._enabled || !this._autofocusWindows || !metaWindow)
            return;

        if (Main.sessionMode?.isLocked || metaWindow.skip_taskbar)
            return;

        try {
            Main.activateWindow(metaWindow, global.get_current_time());
        } catch (_e) {
        }
    }

    _updateLastFocusedMonitor() {
        const focusWin = global.display.focus_window;
        if (focusWin && !focusWin.is_override_redirect?.()) {
            const idx = focusWin.get_monitor?.() ?? -1;
            if (idx >= 0)
                this._lastFocusedMonitorIndex = idx;
        }
    }

    _hasActiveGrabOp() {
        try {
            const grabOp = global.display.get_grab_op?.();
            return grabOp !== undefined && grabOp !== Meta.GrabOp.NONE;
        } catch (_e) {
            return false;
        }
    }

    _getCursorMonitorIndex() {
        const [x, y] = global.get_pointer();
        const monitors = Main.layoutManager.monitors ?? [];
        const found = monitors.findIndex(m =>
            x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);

        return found >= 0 ? found : Main.layoutManager.primaryIndex;
    }

    _extractWindowInfo(metaWindow) {
        const app = Shell.WindowTracker.get_default().get_window_app(metaWindow);
        return {
            appId: app?.get_id?.() ?? '',
            appName: app?.get_name?.() ?? '',
            gtkAppId: metaWindow.get_gtk_application_id?.() ?? '',
            sandboxedAppId: metaWindow.get_sandboxed_app_id?.() ?? '',
            wmClass: metaWindow.get_wm_class?.() ?? '',
            wmClassInstance: metaWindow.get_wm_class_instance?.() ?? '',
            title: metaWindow.get_title?.() ?? '',
        };
    }

    _isManageableWindow(metaWindow, { checkTransient = true } = {}) {
        if (!metaWindow)
            return false;
        if (metaWindow.is_override_redirect?.())
            return false;
        if (metaWindow.get_window_type?.() !== Meta.WindowType.NORMAL)
            return false;

        if (checkTransient &&
            this._keepDialogsOnParent &&
            metaWindow.get_transient_for?.() !== null)
            return false;

        return true;
    }

    _isDialogOrTransient(metaWindow) {
        if (!metaWindow || metaWindow.is_override_redirect?.())
            return false;

        const winType = metaWindow.get_window_type?.();
        if (winType === Meta.WindowType.DIALOG || winType === Meta.WindowType.MODAL_DIALOG)
            return true;

        return metaWindow.get_transient_for?.() !== null;
    }

    _maybeCenterCornerDialog(metaWindow, { allowSmallSecondary = false } = {}) {
        if (!this._centerNewWindows || !metaWindow ||
            this._userGrabWindow === metaWindow || this._hasActiveGrabOp())
            return false;

        const monitorIdx = metaWindow.get_monitor?.() ?? -1;
        if (monitorIdx < 0)
            return false;

        const frameRect = metaWindow.get_frame_rect?.();
        const workArea =
            metaWindow.get_work_area_for_monitor?.(monitorIdx) ??
            Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
        if (!frameRect || !workArea)
            return false;

        const isDialogOrTransient =
            this._isDialogOrTransient(metaWindow) ||
            (allowSmallSecondary && (!metaWindow.can_maximize?.() ||
                (frameRect.width <= workArea.width * 0.6 && frameRect.height <= workArea.height * 0.6)));

        const shouldCenter = shouldRecenterCornerDialog({
            frameRect,
            workArea,
            isDialogOrTransient,
            isMaximized: Boolean(metaWindow.maximized_horizontally || metaWindow.maximized_vertically),
            isFullscreen: Boolean(metaWindow.is_fullscreen?.()),
        });
        if (!shouldCenter)
            return false;

        const transientFor = metaWindow.get_transient_for?.() ?? null;
        const parentRect = transientFor && transientFor.get_monitor?.() === monitorIdx
            ? transientFor.get_frame_rect?.()
            : null;
        const rawPos = computeCenteredFramePosition(frameRect, parentRect ?? workArea);
        const clampedX = Math.max(
            workArea.x,
            Math.min(workArea.x + Math.max(0, workArea.width - frameRect.width), rawPos.x)
        );
        const clampedY = Math.max(
            workArea.y,
            Math.min(workArea.y + Math.max(0, workArea.height - frameRect.height), rawPos.y)
        );
        metaWindow.move_frame(false, clampedX, clampedY);
        return true;
    }

    _getWindowId(metaWindow) {
        return metaWindow?.get_id?.() ?? metaWindow;
    }

    _addTimeout(timeoutSet, delayMs, callback) {
        let id = 0;
        id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            timeoutSet.delete(id);
            return callback();
        });
        timeoutSet.add(id);
        return id;
    }

    _clearTrackerSignals(tracker) {
        for (const sigId of tracker.signalIds) {
            try {
                tracker.metaWindow.disconnect(sigId);
            } catch (_e) {
            }
        }
        tracker.signalIds = [];

        if (tracker.actor && tracker.actorSignalIds.length > 0) {
            for (const sigId of tracker.actorSignalIds) {
                try {
                    tracker.actor.disconnect(sigId);
                } catch (_e) {
                }
            }
        }
        tracker.actorSignalIds = [];
        tracker.actor = null;
    }

    _stopEnforcement(metaWindow) {
        const tracker = this._windowTrackers.get(this._getWindowId(metaWindow));
        if (!tracker)
            return;

        tracker.enforceUntil = 0;
        for (const sigId of tracker.enforceSignalIds) {
            try {
                tracker.metaWindow.disconnect(sigId);
            } catch (_e) {
            }
        }
        tracker.enforceSignalIds = [];
    }

    _cleanupTracker(winId) {
        const tracker = this._windowTrackers.get(winId);
        if (!tracker)
            return;

        tracker.unmanaged = true;
        this._stopEnforcement(tracker.metaWindow);
        this._clearTrackerSignals(tracker);

        if (tracker.evalIdleId) {
            GLib.source_remove(tracker.evalIdleId);
            tracker.evalIdleId = 0;
        }

        for (const tid of tracker.timeoutIds)
            GLib.source_remove(tid);
        tracker.timeoutIds.clear();

        this._windowTrackers.delete(winId);
    }

    _scheduleInitialPlacement(tracker) {
        if (!this._enabled || !tracker || tracker.unmanaged || !tracker.ready || tracker.evalIdleId)
            return;

        tracker.evalIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            tracker.evalIdleId = 0;
            if (this._enabled && !tracker.unmanaged && tracker.ready)
                this._evaluateInitialPlacement(tracker);
            return GLib.SOURCE_REMOVE;
        });
    }

    _trackWindow(metaWindow, { applyPlacement = false } = {}) {
        const winId = this._getWindowId(metaWindow);
        if (this._windowTrackers.has(winId))
            return this._windowTrackers.get(winId);

        const tracker = {
            metaWindow,
            actor: null,
            unmanaged: false,
            ready: false,
            evalIdleId: 0,
            signalIds: [],
            actorSignalIds: [],
            enforceSignalIds: [],
            timeoutIds: new Set(),
            cursorMonitorIndex: applyPlacement ? this._getCursorMonitorIndex() : -1,
            focusedMonitorIndex: applyPlacement ? this._lastFocusedMonitorIndex : -1,
            targetMonitorIndex: -1,
            enforceUntil: 0,
            attempts: 0,
            moveInFlight: false,
            evaluated: false,
        };

        this._windowTrackers.set(winId, tracker);

        tracker.signalIds.push(metaWindow.connect('unmanaged', () => {
            if (this._isManageableWindow(metaWindow, { checkTransient: true }))
                this._recordWindowMonitor(metaWindow);
            if (this._userGrabWindow === metaWindow)
                this._userGrabWindow = null;
            this._cleanupTracker(winId);
            this._schedulePublishOpenWindows();
        }));

        if (!applyPlacement)
            return tracker;

        const attachFirstFrame = actor => {
            if (!actor || tracker.actor)
                return;

            tracker.actor = actor;
            let firstFrameSig = 0;
            firstFrameSig = actor.connect('first-frame', () => {
                try {
                    actor.disconnect(firstFrameSig);
                } catch (_e) {
                }
                tracker.actorSignalIds = tracker.actorSignalIds.filter(id => id !== firstFrameSig);
                tracker.ready = true;
                this._scheduleInitialPlacement(tracker);
                this._schedulePublishOpenWindows();
            });
            tracker.actorSignalIds.push(firstFrameSig);
        };

        const initialActor = metaWindow.get_compositor_private?.() ?? null;
        if (initialActor)
            attachFirstFrame(initialActor);

        let shownSig = 0;
        shownSig = metaWindow.connect('shown', () => {
            try {
                metaWindow.disconnect(shownSig);
            } catch (_e) {
            }
            tracker.signalIds = tracker.signalIds.filter(id => id !== shownSig);

            if (!tracker.actor) {
                const lateActor = metaWindow.get_compositor_private?.() ?? null;
                if (lateActor && !tracker.ready) {
                    attachFirstFrame(lateActor);
                } else {
                    tracker.ready = true;
                    this._scheduleInitialPlacement(tracker);
                }
            } else if (!tracker.ready) {
                tracker.ready = true;
                this._scheduleInitialPlacement(tracker);
            }

            this._schedulePublishOpenWindows();
        });
        tracker.signalIds.push(shownSig);

        return tracker;
    }

    _onWindowCreated(metaWindow) {
        if (!metaWindow || metaWindow.is_override_redirect?.())
            return;

        const shouldPlace =
            this._placementEnabled &&
            (this._isManageableWindow(metaWindow, { checkTransient: true }) ||
                (this._centerNewWindows && this._isDialogOrTransient(metaWindow)));

        this._trackWindow(metaWindow, { applyPlacement: shouldPlace });
        this._schedulePublishOpenWindows();
    }

    _hasOtherOpenWindowForAppKey(appKey, excludeWindow) {
        if (!appKey)
            return false;

        for (const actor of global.get_window_actors()) {
            const win = actor?.meta_window ?? null;
            if (!win || win === excludeWindow)
                continue;
            if (!this._isManageableWindow(win, { checkTransient: true }))
                continue;

            const otherKey = getStableAppKey(this._extractWindowInfo(win));
            if (otherKey === appKey)
                return true;
        }

        return false;
    }

    _evaluateInitialPlacement(tracker) {
        if (!this._enabled || !tracker || tracker.unmanaged || !tracker.ready)
            return;

        const metaWindow = tracker.metaWindow;
        if (this._placementEnabled && this._isDialogOrTransient(metaWindow)) {
            this._maybeCenterCornerDialog(metaWindow);
            tracker.evaluated = true;
            return;
        }

        if (!this._placementEnabled ||
            !this._isManageableWindow(metaWindow, { checkTransient: true }))
            return;

        if (this._userGrabWindow === metaWindow || this._hasActiveGrabOp())
            return;

        const info = this._extractWindowInfo(metaWindow);
        const matchedRule = matchWindowRule(info, this._rules);

        const targetPolicy = matchedRule
            ? matchedRule.target
            : this._defaultPolicy;

        const monitors = this._panelManager.getMonitorDescriptors();
        const appKey = getStableAppKey(info);
        if (!matchedRule && targetPolicy === 'remember' && appKey &&
            this._hasOtherOpenWindowForAppKey(appKey, metaWindow)) {
            this._maybeCenterCornerDialog(metaWindow, { allowSmallSecondary: true });
            tracker.evaluated = true;
            return;
        }

        const rememberedConnector = appKey ? (this._rememberedMonitors[appKey] ?? null) : null;

        const targetMonitorIndex = resolveTargetMonitorIndex({
            target: targetPolicy,
            monitors,
            cursorMonitorIndex: tracker.cursorMonitorIndex,
            focusedMonitorIndex: tracker.focusedMonitorIndex,
            rememberedConnector,
        });

        if (targetMonitorIndex < 0)
            return;

        const enforceMs = matchedRule ? matchedRule.enforceMs : 0;
        const alreadySetTarget = tracker.targetMonitorIndex === targetMonitorIndex;
        tracker.targetMonitorIndex = targetMonitorIndex;

        if (!alreadySetTarget && enforceMs > 0)
            this._attachEnforcement(tracker, enforceMs);

        if (metaWindow.get_monitor?.() !== targetMonitorIndex &&
            tracker.attempts < MAX_ENFORCEMENT_ATTEMPTS &&
            !tracker.moveInFlight) {
            tracker.attempts += 1;
            this.moveWindowToMonitor(metaWindow, targetMonitorIndex, { tracker });
        }

        tracker.evaluated = true;
    }

    _attachEnforcement(tracker, enforceMs) {
        const metaWindow = tracker.metaWindow;
        tracker.enforceUntil = GLib.get_monotonic_time() + enforceMs * 1000;

        const checkEnforce = () => {
            if (!this._enabled || tracker.unmanaged || !tracker.ready)
                return;

            if (this._userGrabWindow === metaWindow ||
                this._hasActiveGrabOp() ||
                GLib.get_monotonic_time() > tracker.enforceUntil ||
                tracker.attempts >= MAX_ENFORCEMENT_ATTEMPTS) {
                this._stopEnforcement(metaWindow);
                return;
            }

            if (tracker.moveInFlight || tracker.targetMonitorIndex < 0)
                return;

            if (metaWindow.get_monitor?.() !== tracker.targetMonitorIndex) {
                tracker.attempts += 1;
                this.moveWindowToMonitor(metaWindow, tracker.targetMonitorIndex, { tracker });
            }
        };

        if (tracker.enforceSignalIds.length === 0) {
            tracker.enforceSignalIds.push(
                metaWindow.connect('size-changed', checkEnforce),
                metaWindow.connect('position-changed', checkEnforce)
            );
        }
    }

    _onWindowEnteredMonitor(metaWindow) {
        if (!this._enabled || !metaWindow)
            return;

        this._schedulePublishOpenWindows();

        const tracker = this._windowTrackers.get(this._getWindowId(metaWindow));
        if (!tracker || tracker.unmanaged || !tracker.ready || tracker.moveInFlight)
            return;

        if (this._userGrabWindow === metaWindow || this._hasActiveGrabOp())
            return;

        if (tracker.targetMonitorIndex >= 0 &&
            GLib.get_monotonic_time() <= tracker.enforceUntil &&
            tracker.attempts < MAX_ENFORCEMENT_ATTEMPTS &&
            metaWindow.get_monitor?.() !== tracker.targetMonitorIndex) {
            tracker.attempts += 1;
            this.moveWindowToMonitor(metaWindow, tracker.targetMonitorIndex, { tracker });
        }
    }

    /**
     * Moves `metaWindow` to `targetMonitorIndex`, preserving fullscreen and maximized states
     * and centering floating windows if XWayland/SDL left coordinates off-monitor.
     *
     * @param {Meta.Window} metaWindow
     * @param {number} targetMonitorIndex
     * @param {{centerIfUnchanged?: boolean, tracker?: object|null}} options
     * @returns {boolean}
     */
    moveWindowToMonitor(metaWindow, targetMonitorIndex, { centerIfUnchanged = true, tracker = null } = {}) {
        const monitors = Main.layoutManager.monitors ?? [];
        if (!metaWindow || targetMonitorIndex < 0 || targetMonitorIndex >= monitors.length)
            return false;

        if (metaWindow.get_monitor?.() === targetMonitorIndex)
            return false;

        const winId = this._getWindowId(metaWindow);
        const resolvedTracker = tracker ?? this._windowTrackers.get(winId) ?? null;

        const wasFullscreen = metaWindow.is_fullscreen?.() ?? false;
        const maxFlags = metaWindow.get_maximize_flags?.() ?? 0;
        const noneFlag = Meta.MaximizeFlags?.NONE ?? 0;
        const isWayland = metaWindow.get_client_type?.() === Meta.WindowClientType.WAYLAND;

        if (resolvedTracker)
            resolvedTracker.moveInFlight = true;

        try {
            if (wasFullscreen) {
                metaWindow.unmake_fullscreen();
                metaWindow.move_to_monitor(targetMonitorIndex);

                const timeoutSet = resolvedTracker ? resolvedTracker.timeoutIds : this._adHocTimeouts;
                this._addTimeout(timeoutSet, FULLSCREEN_SETTLE_DELAY_MS, () => {
                    if (!this._enabled || resolvedTracker?.unmanaged)
                        return GLib.SOURCE_REMOVE;

                    try {
                        if (metaWindow.get_monitor?.() !== targetMonitorIndex)
                            metaWindow.move_to_monitor(targetMonitorIndex);
                        metaWindow.make_fullscreen();
                    } catch (_e) {
                    } finally {
                        if (resolvedTracker)
                            resolvedTracker.moveInFlight = false;
                    }
                    return GLib.SOURCE_REMOVE;
                });

                this._schedulePublishOpenWindows();
                return true;
            }

            if (maxFlags && maxFlags !== noneFlag) {
                if (isWayland) {
                    metaWindow.move_to_monitor(targetMonitorIndex);
                } else {
                    if (typeof metaWindow.set_unmaximize_flags === 'function')
                        metaWindow.set_unmaximize_flags(maxFlags);
                    else
                        metaWindow.unmaximize(maxFlags);

                    metaWindow.move_to_monitor(targetMonitorIndex);

                    if (typeof metaWindow.set_maximize_flags === 'function')
                        metaWindow.set_maximize_flags(maxFlags);
                    else
                        metaWindow.maximize(maxFlags);
                }
            } else {
                metaWindow.move_to_monitor(targetMonitorIndex);

                if (centerIfUnchanged) {
                    const rect = metaWindow.get_frame_rect?.();
                    const workArea =
                        metaWindow.get_work_area_for_monitor?.(targetMonitorIndex) ??
                        Main.layoutManager.getWorkAreaForMonitor(targetMonitorIndex);

                    if (rect && workArea &&
                        (rect.x < workArea.x ||
                            rect.x >= workArea.x + workArea.width ||
                            rect.y < workArea.y ||
                            rect.y >= workArea.y + workArea.height)) {
                        const pos = computeCenteredFramePosition(rect, workArea);
                        metaWindow.move_frame(false, pos.x, pos.y);
                    }
                }
            }
        } catch (_e) {
        }

        if (resolvedTracker)
            resolvedTracker.moveInFlight = false;

        this._schedulePublishOpenWindows();
        return true;
    }

    _recordWindowMonitor(metaWindow) {
        if (!metaWindow || !this._enabled)
            return;

        const info = this._extractWindowInfo(metaWindow);
        const appKey = getStableAppKey(info);
        if (!appKey)
            return;

        const monitorIndex = metaWindow.get_monitor?.() ?? -1;
        const monitors = this._panelManager.getMonitorDescriptors();
        const desc = monitors.find(m => m.index === monitorIndex);
        if (!desc?.connector)
            return;

        if (this._rememberedMonitors[appKey] === desc.connector)
            return;

        this._rememberedMonitors = updateRememberedMonitor(
            this._rememberedMonitors,
            appKey,
            desc.connector
        );
        this._scheduleSaveRememberedMonitors();
    }

    _scheduleSaveRememberedMonitors() {
        if (this._rememberSaveTimeoutId)
            return;

        this._rememberSaveTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            REMEMBER_SAVE_DEBOUNCE_MS,
            () => {
                this._rememberSaveTimeoutId = 0;
                if (!this._enabled)
                    return GLib.SOURCE_REMOVE;

                this._ignoreRememberedChange = true;
                try {
                    const payload = JSON.stringify(this._rememberedMonitors);
                    if (this._settings.get_string(KEY_REMEMBERED_WINDOW_MONITORS_JSON) !== payload)
                        this._settings.set_string(KEY_REMEMBERED_WINDOW_MONITORS_JSON, payload);
                } finally {
                    this._ignoreRememberedChange = false;
                }

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _syncKeybinding() {
        const shouldRegister = this._settings.get_boolean(KEY_ENABLE_MOVE_WINDOW_SHORTCUT);

        if (this._keybindingRegistered) {
            try {
                Main.wm.removeKeybinding(KEY_MOVE_WINDOW_OTHER_MONITOR);
            } catch (_e) {
            }
            this._keybindingRegistered = false;
        }

        if (!shouldRegister || !this._enabled)
            return;

        try {
            Main.wm.addKeybinding(
                KEY_MOVE_WINDOW_OTHER_MONITOR,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL,
                () => this._moveFocusedWindowToNextMonitor()
            );
            this._keybindingRegistered = true;
        } catch (_e) {
        }
    }

    _moveFocusedWindowToNextMonitor() {
        const win = global.display.focus_window;
        if (!win || !this._isManageableWindow(win, { checkTransient: false }))
            return;

        const monitors = Main.layoutManager.monitors ?? [];
        if (monitors.length <= 1)
            return;

        const currentIndex = win.get_monitor?.() ?? 0;
        const nextIndex = (currentIndex + 1) % monitors.length;

        this._stopEnforcement(win);
        this.moveWindowToMonitor(win, nextIndex);
        this._recordWindowMonitor(win);
    }

    _schedulePublishOpenWindows() {
        if (!this._enabled || this._publishWindowsTimeoutId)
            return;

        this._publishWindowsTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            OPEN_WINDOWS_DEBOUNCE_MS,
            () => {
                this._publishWindowsTimeoutId = 0;
                if (this._enabled)
                    this._publishOpenWindows();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _publishOpenWindows() {
        if (!this._enabled || !this._statePublisher)
            return;

        const monitors = this._panelManager.getMonitorDescriptors();
        const connectorByIndex = new Map(monitors.map(m => [m.index, m.connector]));
        const openWindows = [];

        for (const actor of global.get_window_actors()) {
            const win = actor?.meta_window ?? null;
            if (!win || !this._isManageableWindow(win, { checkTransient: false }))
                continue;

            const info = this._extractWindowInfo(win);
            const monitorIdx = win.get_monitor?.() ?? -1;

            openWindows.push({
                id: String(win.get_id?.() ?? ''),
                title: info.title,
                appId: info.appId,
                appName: info.appName,
                wmClass: info.wmClass,
                wmClassInstance: info.wmClassInstance,
                monitorConnector: connectorByIndex.get(monitorIdx) ?? `monitor-${monitorIdx}`,
                isFullscreen: Boolean(win.is_fullscreen?.()),
            });
        }

        this._statePublisher.setOpenWindows(openWindows);
    }

    destroy() {
        if (!this._enabled)
            return;

        this._enabled = false;

        if (this._rememberSaveTimeoutId) {
            GLib.source_remove(this._rememberSaveTimeoutId);
            this._rememberSaveTimeoutId = 0;
        }

        if (this._publishWindowsTimeoutId) {
            GLib.source_remove(this._publishWindowsTimeoutId);
            this._publishWindowsTimeoutId = 0;
        }

        for (const tid of this._adHocTimeouts)
            GLib.source_remove(tid);
        this._adHocTimeouts.clear();

        if (this._keybindingRegistered) {
            try {
                Main.wm.removeKeybinding(KEY_MOVE_WINDOW_OTHER_MONITOR);
            } catch (_e) {
            }
            this._keybindingRegistered = false;
        }

        global.display?.disconnectObject(this);
        Main.layoutManager?.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._mutterSettings?.disconnectObject(this);
        this._mutterSettings = null;

        for (const winId of Array.from(this._windowTrackers.keys()))
            this._cleanupTracker(winId);

        this._userGrabWindow = null;
        this._statePublisher = null;
        this._panelManager = null;
        this._settings = null;
    }
}
