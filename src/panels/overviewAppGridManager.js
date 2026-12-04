import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as WorkspacesView from 'resource:///org/gnome/shell/ui/workspacesView.js';

import { KEY_APP_GRID_ON_ACTIVE_MONITOR } from '../shared/constants.js';
import {
    findMonitorIndexAtPoint,
    resolveAppGridTargetMonitor,
} from '../shared/overviewModel.js';

const POINTER_TRIGGER_EVENTS = new Set([
    Clutter.EventType.BUTTON_PRESS,
    Clutter.EventType.BUTTON_RELEASE,
    Clutter.EventType.TOUCH_BEGIN,
    Clutter.EventType.TOUCH_END,
]);

const KEYBOARD_TRIGGER_EVENTS = new Set([
    Clutter.EventType.KEY_PRESS,
    Clutter.EventType.KEY_RELEASE,
]);

function nowMonotonicMs() {
    return GLib.get_monotonic_time() / 1000;
}

/**
 * Temporarily relocates GNOME Shell's Overview host (`Main.overview._overview`)
 * to the clicked monitor when the Applications grid is opened via pointer/touch
 * (such as Dash to Dock's Show Apps button on a secondary monitor), while
 * keeping Super-key / keyboard Overview triggers on the primary monitor.
 */
export class OverviewAppGridManager {
    constructor(settings) {
        this._settings = settings;
        this._enabled = false;
        this._featureEnabled = true;
        this._hostMonitorIndex = null;

        this._lastInput = {
            type: 'none',
            monitorIndex: -1,
            timeMs: 0,
        };

        this._capturedEventId = 0;
        this._injectionManager = null;
        this._folderDialogs = new Set();
    }

    enable() {
        if (this._enabled)
            return;

        if (!Main.overview || Main.overview.isDummy || !Main.overview._overview)
            return;

        this._enabled = true;
        this._featureEnabled = this._settings.get_boolean(KEY_APP_GRID_ON_ACTIVE_MONITOR);

        this._settings.connectObject(
            `changed::${KEY_APP_GRID_ON_ACTIVE_MONITOR}`, () => {
                this._featureEnabled = this._settings.get_boolean(KEY_APP_GRID_ON_ACTIVE_MONITOR);
                this._syncInputCapture();
                this._syncHooks();
                if (!this._featureEnabled)
                    this._applyHostMonitor(null, { rebuildViewsIfVisible: true });
            },
            this
        );

        this._syncInputCapture();

        global.display.connectObject(
            'overlay-key', () => {
                this._lastInput = {
                    type: 'keyboard',
                    monitorIndex: -1,
                    timeMs: nowMonotonicMs(),
                };
            },
            this
        );

        Main.overview.connectObject(
            'hidden', () => this._applyHostMonitor(null, { rebuildViewsIfVisible: false }),
            this
        );

        Main.layoutManager.connectObject(
            'monitors-changed', () => this._applyHostMonitor(null, { rebuildViewsIfVisible: false }),
            this
        );

        this._syncHooks();
        this._scanExistingFolderDialogs();
    }

    _recordStageEvent(event) {
        if (!event)
            return;

        const type = event.type?.();
        if (KEYBOARD_TRIGGER_EVENTS.has(type)) {
            this._lastInput = {
                type: 'keyboard',
                monitorIndex: -1,
                timeMs: nowMonotonicMs(),
            };
            return;
        }

        if (POINTER_TRIGGER_EVENTS.has(type)) {
            const [x, y] = event.get_coords?.() ?? [NaN, NaN];
            const monitorIndex = findMonitorIndexAtPoint(Main.layoutManager.monitors, x, y);
            this._lastInput = {
                type: 'pointer',
                monitorIndex,
                timeMs: nowMonotonicMs(),
            };
        }
    }

    _resolveTargetMonitorForAppGrid() {
        const monitors = Main.layoutManager.monitors ?? [];
        const primaryIndex = Main.layoutManager.primaryIndex ?? 0;

        let triggerType = this._lastInput.type;
        let triggerMonitorIndex = this._lastInput.monitorIndex;
        let triggerAgeMs = nowMonotonicMs() - this._lastInput.timeMs;

        const currentEvent = Clutter.get_current_event?.() ?? null;
        if (currentEvent) {
            const evType = currentEvent.type?.();
            if (KEYBOARD_TRIGGER_EVENTS.has(evType)) {
                triggerType = 'keyboard';
                triggerMonitorIndex = -1;
                triggerAgeMs = 0;
            } else if (POINTER_TRIGGER_EVENTS.has(evType)) {
                const [x, y] = currentEvent.get_coords?.() ?? [NaN, NaN];
                triggerType = 'pointer';
                triggerMonitorIndex = findMonitorIndexAtPoint(monitors, x, y);
                triggerAgeMs = 0;
            }
        }

        return resolveAppGridTargetMonitor({
            enabled: this._featureEnabled,
            primaryIndex,
            monitorCount: monitors.length,
            triggerType,
            triggerMonitorIndex,
            triggerAgeMs,
        });
    }

    _findMonitorConstraint(actor) {
        if (!actor?.get_constraints)
            return null;

        return actor.get_constraints().find(c => c instanceof Layout.MonitorConstraint) ?? null;
    }

    _syncConstraintToMonitor(actor, hostMonitorIndex) {
        const constraint = this._findMonitorConstraint(actor);
        if (!constraint)
            return;

        if (hostMonitorIndex === null) {
            if (!constraint.primary)
                constraint.primary = true;
            return;
        }

        if (constraint.primary || constraint.index !== hostMonitorIndex)
            constraint.index = hostMonitorIndex;
    }

    _syncDialogConstraints() {
        for (const dialog of Array.from(this._folderDialogs)) {
            try {
                this._syncConstraintToMonitor(dialog, this._hostMonitorIndex);
            } catch (_e) {
            }
        }
    }

    _trackFolderDialog(dialog) {
        if (!dialog || this._folderDialogs.has(dialog))
            return;

        this._folderDialogs.add(dialog);
        dialog.connectObject(
            'destroy', () => this._folderDialogs.delete(dialog),
            this
        );
        this._syncConstraintToMonitor(dialog, this._hostMonitorIndex);
    }

    _scanExistingFolderDialogs() {
        const appDisplay = Main.overview?._overview?.controls?._appDisplay;
        const folderIcons = appDisplay?._folderIcons;
        if (!Array.isArray(folderIcons))
            return;

        for (const folderIcon of folderIcons) {
            if (folderIcon?._dialog)
                this._trackFolderDialog(folderIcon._dialog);
        }
    }

    _applyHostMonitor(monitorIndex, { rebuildViewsIfVisible = false } = {}) {
        const overview = Main.overview;
        const overviewActor = overview?._overview;
        const controls = overviewActor?.controls;
        if (!overview || !overviewActor || !controls)
            return;

        const monitors = Main.layoutManager.monitors ?? [];
        const primaryIndex = Main.layoutManager.primaryIndex ?? 0;

        let nextHost = null;
        if (Number.isInteger(monitorIndex) &&
            monitorIndex >= 0 &&
            monitorIndex < monitors.length &&
            monitorIndex !== primaryIndex) {
            nextHost = monitorIndex;
        }

        const changed = nextHost !== this._hostMonitorIndex;
        this._hostMonitorIndex = nextHost;

        const targetIndex = nextHost ?? primaryIndex;
        const targetMonitor = monitors[targetIndex] ?? null;

        this._syncConstraintToMonitor(overviewActor, nextHost);
        if (targetMonitor)
            overviewActor.set_position(targetMonitor.x, targetMonitor.y);

        this._syncDialogConstraints();

        try {
            controls.layout_manager?._updateWorkAreaBox?.();
        } catch (_e) {
        }

        if (changed && rebuildViewsIfVisible && overview.visible) {
            try {
                controls._workspacesDisplay?._updateWorkspacesViews?.();
                overview._onRestacked?.();
            } catch (_e) {
            }
        }

        overviewActor.queue_relayout();
    }

    _syncInputCapture() {
        const shouldCapture = this._enabled && this._featureEnabled;
        if (shouldCapture && !this._capturedEventId) {
            this._capturedEventId = global.stage.connect('captured-event', (_stage, event) => {
                const type = event?.type?.();
                if (type === Clutter.EventType.MOTION ||
                    type === Clutter.EventType.SCROLL ||
                    type === Clutter.EventType.ENTER ||
                    type === Clutter.EventType.LEAVE)
                    return Clutter.EVENT_PROPAGATE;

                this._recordStageEvent(event);
                return Clutter.EVENT_PROPAGATE;
            });
        } else if (!shouldCapture && this._capturedEventId) {
            try {
                global.stage?.disconnect(this._capturedEventId);
            } catch (_e) {
            }
            this._capturedEventId = 0;
        }
    }

    _syncHooks() {
        const shouldInstall = this._enabled && this._featureEnabled;
        if (shouldInstall && !this._injectionManager) {
            this._installHooks();
        } else if (!shouldInstall && this._injectionManager) {
            this._applyHostMonitor(null, { rebuildViewsIfVisible: this._enabled });
            this._injectionManager.clear();
            this._injectionManager = null;
        }
    }

    _installHooks() {
        const self = this;
        const overview = Main.overview;
        const controls = overview._overview.controls;
        const layoutMgr = controls.layout_manager;
        const workspacesDisplay = controls._workspacesDisplay;
        const appDisplay = controls._appDisplay;

        this._injectionManager = new InjectionManager();

        this._injectionManager.overrideMethod(overview, 'show', original => function (state = OverviewControls.ControlsState.WINDOW_PICKER) {
            if (self._enabled && self._featureEnabled) {
                if (state === OverviewControls.ControlsState.APP_GRID) {
                    const targetMonitor = self._resolveTargetMonitorForAppGrid();
                    self._applyHostMonitor(targetMonitor, { rebuildViewsIfVisible: false });
                } else {
                    self._applyHostMonitor(null, { rebuildViewsIfVisible: false });
                }
            }
            return original.call(this, state);
        });

        this._injectionManager.overrideMethod(controls, '_onShowAppsButtonToggled', original => function (...args) {
            if (self._enabled &&
                self._featureEnabled &&
                !this._ignoreShowAppsButtonToggle &&
                this.dash?.showAppsButton?.checked) {
                const targetMonitor = self._resolveTargetMonitorForAppGrid();
                self._applyHostMonitor(targetMonitor, { rebuildViewsIfVisible: true });
            }
            return original.apply(this, args);
        });

        this._injectionManager.overrideMethod(layoutMgr, '_updateWorkAreaBox', original => function () {
            if (self._enabled && self._hostMonitorIndex !== null) {
                const monitor = Main.layoutManager.monitors?.[self._hostMonitorIndex] ?? null;
                if (monitor) {
                    const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
                    const startX = workArea.x - monitor.x;
                    const startY = workArea.y - monitor.y;
                    this._workAreaBox.set_origin(startX, startY);
                    this._workAreaBox.set_size(workArea.width, workArea.height);
                    return;
                }
            }
            return original.call(this);
        });

        this._injectionManager.overrideMethod(workspacesDisplay, '_updateWorkspacesViews', original => function () {
            if (!self._enabled || self._hostMonitorIndex === null)
                return original.call(this);

            for (let i = 0; i < this._workspacesViews.length; i++)
                this._workspacesViews[i].destroy();

            const monitors = Main.layoutManager.monitors ?? [];
            const hostIndex = self._hostMonitorIndex >= 0 && self._hostMonitorIndex < monitors.length
                ? self._hostMonitorIndex
                : Main.layoutManager.primaryIndex;

            this._primaryIndex = hostIndex;
            this._workspacesViews = [];

            for (let i = 0; i < monitors.length; i++) {
                let view;
                if (i === this._primaryIndex) {
                    view = new WorkspacesView.WorkspacesView(
                        i,
                        this._controls,
                        this._scrollAdjustment,
                        this._fitModeAdjustment,
                        this._overviewAdjustment
                    );
                    view.visible = this._primaryVisible;
                    this.bind_property('opacity', view, 'opacity', GObject.BindingFlags.SYNC_CREATE);
                    this.add_child(view);
                } else {
                    view = new WorkspacesView.SecondaryMonitorDisplay(
                        i,
                        this._controls,
                        this._scrollAdjustment,
                        this._fitModeAdjustment,
                        this._overviewAdjustment
                    );
                    Main.layoutManager.overviewGroup.add_child(view);
                }

                this._workspacesViews.push(view);
            }

            if (Main.overview?._overview?.get_parent?.() === Main.layoutManager.overviewGroup)
                Main.layoutManager.overviewGroup.set_child_above_sibling(Main.overview._overview, null);
        });

        this._injectionManager.overrideMethod(WorkspacesView.SecondaryMonitorDisplay.prototype, '_updateWorkspacesView', original => function () {
            if (self._enabled &&
                self._hostMonitorIndex !== null &&
                this._monitorIndex === Main.layoutManager.primaryIndex) {
                if (this._workspacesView)
                    this._workspacesView.destroy();

                this._workspacesView = new WorkspacesView.WorkspacesView(
                    this._monitorIndex,
                    this._controls,
                    this._scrollAdjustment,
                    this._fitModeAdjustment,
                    this._overviewAdjustment
                );
                this.add_child(this._workspacesView);
                return;
            }
            return original.call(this);
        });

        this._injectionManager.overrideMethod(appDisplay, 'addFolderDialog', original => function (dialog, ...args) {
            const result = original.call(this, dialog, ...args);
            self._trackFolderDialog(dialog);
            return result;
        });
    }

    destroy() {
        if (!this._enabled)
            return;

        this._enabled = false;
        this._settings?.disconnectObject(this);
        global.display?.disconnectObject(this);
        Main.overview?.disconnectObject(this);
        Main.layoutManager?.disconnectObject(this);

        this._syncInputCapture();

        this._applyHostMonitor(null, { rebuildViewsIfVisible: false });

        for (const dialog of Array.from(this._folderDialogs)) {
            try {
                dialog.disconnectObject(this);
                this._syncConstraintToMonitor(dialog, null);
            } catch (_e) {
            }
        }
        this._folderDialogs.clear();

        this._syncHooks();

        this._settings = null;
    }
}
