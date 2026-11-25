import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    KEY_DESKTOP_LABEL_TEXT,
    KEY_ENABLE_TITLEBAR_MERGE,
    KEY_HIDE_ACTIVITIES_BUTTON,
    KEY_HIDE_WINDOW_TITLEBARS_MODE,
    KEY_PANEL_DOUBLE_CLICK_ACTION,
    KEY_PANEL_MIDDLE_CLICK_ACTION,
    KEY_PANEL_RIGHT_CLICK_ACTION,
    KEY_SHOW_DESKTOP_LABEL,
    KEY_SHOW_WINDOW_CONTROLS_MODE,
    KEY_SHOW_WINDOW_TITLE_MODE,
    KEY_WINDOW_CONTROLS_STYLE,
    KEY_WINDOW_TITLE_COLORED_ICON,
    KEY_WINDOW_TITLE_ELLIPSIZE_MODE,
    KEY_WINDOW_TITLE_FORMAT,
    KEY_WINDOW_TITLE_ICON_SIZE,
    KEY_WINDOW_TITLE_MAX_WIDTH,
    KEY_WINDOW_TITLE_SHOW_ICON,
    ROLE_WINDOW_CONTROLS,
    ROLE_WINDOW_TITLE,
} from '../shared/constants.js';
import {
    isOverviewActive,
    parseButtonLayout,
    selectTargetWindowForMonitor,
    shouldHideActivitiesButton,
} from '../shared/titlebarModel.js';
import { DecorationManager } from './decorationManager.js';
import { PerMonitorWindowControlsButton } from './windowControlsButton.js';
import { PerMonitorWindowTitleButton } from './windowTitleButton.js';

const VALID_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
]);

const DOUBLE_CLICK_MAX_MS = 400;
const DOUBLE_CLICK_MAX_DIST_PX = 10;

/**
 * Coordinates per-monitor window titles, window controls, native titlebar hiding,
 * and empty-panel mouse actions across primary and secondary top bars.
 */
export class TitlebarManager {
    constructor(extensionPath, settings, panelManager, layoutManager, placementManager) {
        this._extensionPath = extensionPath;
        this._settings = settings;
        this._panelManager = panelManager;
        this._layoutManager = layoutManager;
        this._placementManager = placementManager;

        this._wmSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.wm.preferences' });
        this._decorationManager = new DecorationManager(extensionPath);

        this._enabled = false;
        this._active = false;
        this._deferInitialLayoutReconcile = false;
        this._refreshIdleId = 0;
        this._decorationsIdleId = 0;

        this._controlsWidgets = new Set();
        this._titleWidgets = new Set();
        this._primaryControls = null;
        this._primaryTitle = null;

        this._trackedWindows = new Map();
        this._panelPressHandlers = new Map();
        this._hiddenActivitiesContainers = new Set();
        this._onPanelsChanged = () => {
            this._syncPanelClickHandlers();
            this._scheduleRefresh();
        };
        this._parsedLayout = parseButtonLayout(this._wmSettings.get_string('button-layout'));
        this._controlsMode = this._settings.get_string(KEY_SHOW_WINDOW_CONTROLS_MODE);
        this._titleMode = this._settings.get_string(KEY_SHOW_WINDOW_TITLE_MODE);
        this._hideTitlebarsMode = this._settings.get_string(KEY_HIDE_WINDOW_TITLEBARS_MODE);
        this._hideActivitiesMode = this._settings.get_string(KEY_HIDE_ACTIVITIES_BUTTON);
        this._showDesktopLabel = this._settings.get_boolean(KEY_SHOW_DESKTOP_LABEL);
        this._doubleClickAction = this._settings.get_string(KEY_PANEL_DOUBLE_CLICK_ACTION);
        this._middleClickAction = this._settings.get_string(KEY_PANEL_MIDDLE_CLICK_ACTION);
        this._rightClickAction = this._settings.get_string(KEY_PANEL_RIGHT_CLICK_ACTION);
    }

    enable({ deferLayoutReconcile = false } = {}) {
        if (this._enabled)
            return;

        this._enabled = true;
        this._deferInitialLayoutReconcile = Boolean(deferLayoutReconcile);
        this._controlsMode = this._settings.get_string(KEY_SHOW_WINDOW_CONTROLS_MODE);
        this._titleMode = this._settings.get_string(KEY_SHOW_WINDOW_TITLE_MODE);
        this._hideTitlebarsMode = this._settings.get_string(KEY_HIDE_WINDOW_TITLEBARS_MODE);
        this._hideActivitiesMode = this._settings.get_string(KEY_HIDE_ACTIVITIES_BUTTON);
        this._showDesktopLabel = this._settings.get_boolean(KEY_SHOW_DESKTOP_LABEL);
        this._doubleClickAction = this._settings.get_string(KEY_PANEL_DOUBLE_CLICK_ACTION);
        this._middleClickAction = this._settings.get_string(KEY_PANEL_MIDDLE_CLICK_ACTION);
        this._rightClickAction = this._settings.get_string(KEY_PANEL_RIGHT_CLICK_ACTION);

        this._settings.connectObject(
            `changed::${KEY_ENABLE_TITLEBAR_MERGE}`, () => this._syncActivation(),
            `changed::${KEY_SHOW_WINDOW_CONTROLS_MODE}`, () => {
                this._controlsMode = this._settings.get_string(KEY_SHOW_WINDOW_CONTROLS_MODE);
                this._scheduleRefresh();
            },
            `changed::${KEY_WINDOW_CONTROLS_STYLE}`, () => this._syncControlsAppearance(),
            `changed::${KEY_SHOW_WINDOW_TITLE_MODE}`, () => {
                this._titleMode = this._settings.get_string(KEY_SHOW_WINDOW_TITLE_MODE);
                this._scheduleRefresh();
            },
            `changed::${KEY_WINDOW_TITLE_FORMAT}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_WINDOW_TITLE_SHOW_ICON}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_WINDOW_TITLE_COLORED_ICON}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_WINDOW_TITLE_ICON_SIZE}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_WINDOW_TITLE_ELLIPSIZE_MODE}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_WINDOW_TITLE_MAX_WIDTH}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_SHOW_DESKTOP_LABEL}`, () => {
                this._showDesktopLabel = this._settings.get_boolean(KEY_SHOW_DESKTOP_LABEL);
                this._syncTitlesAppearance();
                this._scheduleRefresh();
            },
            `changed::${KEY_DESKTOP_LABEL_TEXT}`, () => this._syncTitlesAppearance(),
            `changed::${KEY_HIDE_ACTIVITIES_BUTTON}`, () => {
                this._hideActivitiesMode = this._settings.get_string(KEY_HIDE_ACTIVITIES_BUTTON);
                this._scheduleRefresh();
            },
            `changed::${KEY_HIDE_WINDOW_TITLEBARS_MODE}`, () => {
                this._hideTitlebarsMode = this._settings.get_string(KEY_HIDE_WINDOW_TITLEBARS_MODE);
                this._syncDecorations();
            },
            `changed::${KEY_PANEL_DOUBLE_CLICK_ACTION}`, () => {
                this._doubleClickAction = this._settings.get_string(KEY_PANEL_DOUBLE_CLICK_ACTION);
            },
            `changed::${KEY_PANEL_MIDDLE_CLICK_ACTION}`, () => {
                this._middleClickAction = this._settings.get_string(KEY_PANEL_MIDDLE_CLICK_ACTION);
            },
            `changed::${KEY_PANEL_RIGHT_CLICK_ACTION}`, () => {
                this._rightClickAction = this._settings.get_string(KEY_PANEL_RIGHT_CLICK_ACTION);
            },
            this
        );

        this._wmSettings.connectObject(
            'changed::button-layout', () => {
                this._parsedLayout = parseButtonLayout(this._wmSettings.get_string('button-layout'));
                this._syncControlsAppearance();
                this._syncDecorations();
            },
            this
        );

        try {
            this._syncActivation();
        } finally {
            this._deferInitialLayoutReconcile = false;
        }
    }

    _syncActivation() {
        const shouldBeActive = this._enabled && this._settings.get_boolean(KEY_ENABLE_TITLEBAR_MERGE);
        if (shouldBeActive && !this._active)
            this._activate();
        else if (!shouldBeActive && this._active)
            this._deactivate();
    }

    _activate() {
        if (this._active)
            return;

        this._active = true;
        this._parsedLayout = parseButtonLayout(this._wmSettings.get_string('button-layout'));

        this._layoutManager.registerPerMonitorFactory(
            ROLE_WINDOW_CONTROLS,
            panel => this._createControlsWidget(() => panel.monitorIndex)
        );
        this._layoutManager.registerPerMonitorFactory(
            ROLE_WINDOW_TITLE,
            panel => this._createTitleWidget(() => panel.monitorIndex, panel.menuManager ?? null)
        );

        this._primaryTitle = this._createTitleWidget(() => Main.layoutManager.primaryIndex, null);
        this._primaryControls = this._createControlsWidget(() => Main.layoutManager.primaryIndex);

        if (!Main.panel.statusArea[ROLE_WINDOW_TITLE])
            Main.panel.addToStatusArea(ROLE_WINDOW_TITLE, this._primaryTitle, 1, 'left');

        if (!Main.panel.statusArea[ROLE_WINDOW_CONTROLS]) {
            const posIndex = this._parsedLayout.side === 'left' ? 0 : -1;
            Main.panel.addToStatusArea(ROLE_WINDOW_CONTROLS, this._primaryControls, posIndex, this._parsedLayout.side);
        }

        for (const actor of global.get_window_actors()) {
            const win = actor?.meta_window ?? null;
            if (win)
                this._trackWindow(win);
        }

        global.display.connectObject(
            'notify::focus-window', () => this._scheduleRefresh(),
            'window-created', (_display, win) => {
                if (win)
                    this._trackWindow(win);
                this._scheduleRefresh();
            },
            'window-entered-monitor', () => this._scheduleRefresh(),
            'window-left-monitor', () => this._scheduleRefresh(),
            'restacked', () => this._scheduleRefresh(),
            this
        );

        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._scheduleRefresh(),
            this
        );

        Main.overview.connectObject(
            'showing', () => this._scheduleRefresh(),
            'shown', () => this._scheduleRefresh(),
            'hiding', () => this._scheduleRefresh(),
            'hidden', () => this._scheduleRefresh(),
            this
        );

        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._syncPanelClickHandlers();
                this._scheduleRefresh();
            },
            this
        );

        this._panelManager.addPanelsChangedListener(this._onPanelsChanged);
        this._syncPanelClickHandlers();

        this._syncControlsAppearance();
        this._syncTitlesAppearance();
        this._scheduleSyncDecorations();
        if (!this._deferInitialLayoutReconcile)
            this._layoutManager.reconcile();
        this._scheduleRefresh();
    }

    _scheduleSyncDecorations() {
        if (!this._active || this._decorationsIdleId)
            return;

        this._decorationsIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._decorationsIdleId = 0;
            if (this._active)
                this._syncDecorations();
            return GLib.SOURCE_REMOVE;
        });
    }

    _deactivate({ preserveDecorations = false } = {}) {
        if (!this._active)
            return;

        this._active = false;

        if (this._decorationsIdleId) {
            GLib.source_remove(this._decorationsIdleId);
            this._decorationsIdleId = 0;
        }

        if (this._refreshIdleId) {
            GLib.source_remove(this._refreshIdleId);
            this._refreshIdleId = 0;
        }

        this._panelManager?.removePanelsChangedListener(this._onPanelsChanged);

        global.display?.disconnectObject(this);
        global.workspace_manager?.disconnectObject(this);
        Main.overview?.disconnectObject(this);
        Main.layoutManager?.disconnectObject(this);

        for (const win of Array.from(this._trackedWindows.keys()))
            this._untrackWindow(win);

        this._clearPanelClickHandlers();
        this._restoreActivitiesVisibility();

        this._layoutManager?.unregisterPerMonitorFactory(ROLE_WINDOW_CONTROLS);
        this._layoutManager?.unregisterPerMonitorFactory(ROLE_WINDOW_TITLE);

        if (!preserveDecorations) {
            this._decorationManager.restoreAllXWaylandDecorations();
            this._decorationManager.clearGtkStyles();
        }

        if (this._primaryControls) {
            try {
                this._primaryControls.destroy();
            } catch (_e) {
            }
            this._primaryControls = null;
        }

        if (this._primaryTitle) {
            try {
                this._primaryTitle.destroy();
            } catch (_e) {
            }
            this._primaryTitle = null;
        }

        for (const widget of Array.from(this._controlsWidgets)) {
            try {
                widget.destroy();
            } catch (_e) {
            }
        }
        this._controlsWidgets.clear();

        for (const widget of Array.from(this._titleWidgets)) {
            try {
                widget.destroy();
            } catch (_e) {
            }
        }
        this._titleWidgets.clear();
    }

    _createControlsWidget(getMonitorIndexFn) {
        const widget = new PerMonitorWindowControlsButton(
            getMonitorIndexFn,
            this._settings,
            () => this._scheduleRefresh()
        );
        widget.setStyle(this._settings.get_string(KEY_WINDOW_CONTROLS_STYLE));
        widget.setButtonOrder(this._parsedLayout.buttons);
        this._controlsWidgets.add(widget);
        widget.connect('destroy', () => {
            this._controlsWidgets.delete(widget);
        });
        this._scheduleRefresh();
        return widget;
    }

    _readTitleAppearanceConfig() {
        return {
            showIcon: this._settings.get_boolean(KEY_WINDOW_TITLE_SHOW_ICON),
            coloredIcon: this._settings.get_boolean(KEY_WINDOW_TITLE_COLORED_ICON),
            iconSize: this._settings.get_int(KEY_WINDOW_TITLE_ICON_SIZE),
            maxWidth: this._settings.get_int(KEY_WINDOW_TITLE_MAX_WIDTH),
            titleFormat: this._settings.get_string(KEY_WINDOW_TITLE_FORMAT),
            ellipsizeMode: this._settings.get_string(KEY_WINDOW_TITLE_ELLIPSIZE_MODE),
            showDesktopLabel: this._showDesktopLabel,
            desktopLabelText: this._settings.get_string(KEY_DESKTOP_LABEL_TEXT),
        };
    }

    _createTitleWidget(getMonitorIndexFn, menuManager) {
        const widget = new PerMonitorWindowTitleButton(
            getMonitorIndexFn,
            this._settings,
            this._placementManager,
            menuManager
        );
        widget.applyAppearance(this._readTitleAppearanceConfig());
        this._titleWidgets.add(widget);
        widget.connect('destroy', () => {
            this._titleWidgets.delete(widget);
        });
        this._scheduleRefresh();
        return widget;
    }

    _syncControlsAppearance() {
        if (!this._active)
            return;

        const style = this._settings.get_string(KEY_WINDOW_CONTROLS_STYLE);
        for (const widget of this._controlsWidgets) {
            widget.setStyle(style);
            widget.setButtonOrder(this._parsedLayout.buttons);
        }
    }

    _syncTitlesAppearance() {
        if (!this._active)
            return;

        const appearance = this._readTitleAppearanceConfig();
        for (const widget of this._titleWidgets)
            widget.applyAppearance(appearance);
    }

    _syncDecorations() {
        if (!this._active)
            return;

        const hideMode = this._hideTitlebarsMode;
        this._decorationManager.applyGtkStyles(hideMode, this._parsedLayout.side);

        for (const metaWindow of this._trackedWindows.keys())
            this._decorationManager.syncWindowDecoration(metaWindow, hideMode);
    }

    _trackWindow(metaWindow) {
        if (!metaWindow || this._trackedWindows.has(metaWindow))
            return;

        let lastMaxH = Boolean(metaWindow.maximized_horizontally);
        let lastMaxV = Boolean(metaWindow.maximized_vertically);

        const onMaximizeStateChanged = () => {
            const maxH = Boolean(metaWindow.maximized_horizontally);
            const maxV = Boolean(metaWindow.maximized_vertically);
            if (maxH === lastMaxH && maxV === lastMaxV)
                return;

            lastMaxH = maxH;
            lastMaxV = maxV;
            if (this._active)
                this._decorationManager.syncWindowDecoration(metaWindow, this._hideTitlebarsMode);
            this._scheduleRefresh();
        };

        const signalIds = [
            metaWindow.connect('size-changed', onMaximizeStateChanged),
            metaWindow.connect('notify::maximized-horizontally', onMaximizeStateChanged),
            metaWindow.connect('notify::maximized-vertically', onMaximizeStateChanged),
            metaWindow.connect('notify::minimized', () => this._scheduleRefresh()),
            metaWindow.connect('unmanaged', () => {
                this._decorationManager.forgetWindow(metaWindow);
                this._untrackWindow(metaWindow);
                this._scheduleRefresh();
            }),
        ];

        this._trackedWindows.set(metaWindow, signalIds);

        if (this._active)
            this._decorationManager.syncWindowDecoration(metaWindow, this._hideTitlebarsMode);
    }

    _untrackWindow(metaWindow) {
        const signalIds = this._trackedWindows.get(metaWindow);
        if (!signalIds)
            return;

        this._trackedWindows.delete(metaWindow);
        for (const id of signalIds) {
            try {
                metaWindow.disconnect(id);
            } catch (_e) {
            }
        }
    }

    _scheduleRefresh() {
        if (!this._active || this._refreshIdleId)
            return;

        this._refreshIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshIdleId = 0;
            if (this._active)
                this._refreshAllPanels();
            return GLib.SOURCE_REMOVE;
        });
    }

    _getStackedWindowDescriptors() {
        const workspace = global.workspace_manager.get_active_workspace();
        if (!workspace)
            return [];

        const windows = workspace.list_windows();
        const stacked = global.display.sort_windows_by_stacking(windows).reverse();

        return stacked.map(metaWindow => ({
            metaWindow,
            monitorIndex: metaWindow.get_monitor?.() ?? -1,
            showingOnWorkspace: Boolean(metaWindow.showing_on_its_workspace?.()),
            minimized: Boolean(metaWindow.minimized),
            overrideRedirect: Boolean(metaWindow.is_override_redirect?.()),
            skipTaskbar: Boolean(metaWindow.skip_taskbar),
            isValidType: VALID_WINDOW_TYPES.has(metaWindow.get_window_type?.()),
            hasFocus: Boolean(metaWindow.has_focus?.()),
            maximizedHorizontally: Boolean(metaWindow.maximized_horizontally),
            maximizedVertically: Boolean(metaWindow.maximized_vertically),
        }));
    }

    _setActivitiesContainerHidden(container, shouldHide) {
        if (!container)
            return;

        if (shouldHide) {
            this._hiddenActivitiesContainers.add(container);
            container.visible = false;
        } else if (this._hiddenActivitiesContainers.has(container)) {
            this._hiddenActivitiesContainers.delete(container);
            container.visible = true;
        }
    }

    _restoreActivitiesVisibility() {
        for (const container of Array.from(this._hiddenActivitiesContainers)) {
            try {
                container.visible = true;
            } catch (_e) {
            }
        }
        this._hiddenActivitiesContainers.clear();
    }

    _syncActivitiesVisibility(descriptors, inOverview) {
        if (this._layoutManager?.isCanonicalHidden?.('activities')) {
            this._restoreActivitiesVisibility();
            return;
        }

        const mode = this._hideActivitiesMode;
        const maximizedMonitors = new Set();

        if (mode === 'auto' && !inOverview) {
            for (const win of descriptors) {
                if (!win || !win.showingOnWorkspace || win.minimized ||
                    win.overrideRedirect || win.skipTaskbar || !win.isValidType)
                    continue;
                if (win.maximizedHorizontally && win.maximizedVertically && win.monitorIndex >= 0)
                    maximizedMonitors.add(win.monitorIndex);
            }
        }

        const activeContainers = new Set();
        const primaryContainer = Main.panel?.statusArea?.activities?.container ?? null;
        if (primaryContainer) {
            activeContainers.add(primaryContainer);
            const hidePrimary = shouldHideActivitiesButton({
                mode,
                inOverview,
                hasMaximizedWindowOnMonitor: maximizedMonitors.has(Main.layoutManager.primaryIndex),
            });
            this._setActivitiesContainerHidden(primaryContainer, hidePrimary);
        }

        for (const panel of this._panelManager?.getPanels?.() ?? []) {
            if (!panel || panel.isDestroyed)
                continue;

            const secContainer = this._layoutManager?.getSecondaryActorForRole?.(
                panel.connector,
                'activities'
            ) ?? null;
            if (!secContainer)
                continue;

            activeContainers.add(secContainer);
            const hideSecondary = shouldHideActivitiesButton({
                mode,
                inOverview,
                hasMaximizedWindowOnMonitor: maximizedMonitors.has(panel.monitorIndex),
            });
            this._setActivitiesContainerHidden(secContainer, hideSecondary);
        }

        for (const tracked of Array.from(this._hiddenActivitiesContainers)) {
            if (!activeContainers.has(tracked))
                this._hiddenActivitiesContainers.delete(tracked);
        }
    }

    _refreshAllPanels() {
        if (!this._active)
            return;

        const controlsMode = this._controlsMode;
        const titleMode = this._titleMode;
        const inOverview = isOverviewActive(Main.overview);
        const needDescriptors =
            controlsMode !== 'never' ||
            titleMode !== 'never' ||
            this._hideActivitiesMode === 'auto';

        const descriptors = needDescriptors ? this._getStackedWindowDescriptors() : [];
        try {
            this._syncActivitiesVisibility(descriptors, inOverview);
        } catch (_e) {
        }

        if (controlsMode === 'never' && titleMode === 'never') {
            for (const widget of this._controlsWidgets)
                widget.setTargetWindow(null);
            for (const widget of this._titleWidgets)
                widget.setTargetWindow(null, { allowDesktopLabel: false, inOverview });
            return;
        }

        const allowDesktopLabel = titleMode !== 'never';
        const desktopWorkspaceName = allowDesktopLabel && this._showDesktopLabel
            ? (Meta.prefs_get_workspace_name?.(
                global.workspace_manager.get_active_workspace_index()
            ) ?? '')
            : '';

        for (const widget of this._controlsWidgets) {
            const match = selectTargetWindowForMonitor(descriptors, widget.monitorIndex, controlsMode);
            widget.setTargetWindow(match?.metaWindow ?? null, {
                isFocused: Boolean(match?.hasFocus),
                inOverview,
            });
        }

        for (const widget of this._titleWidgets) {
            const match = selectTargetWindowForMonitor(descriptors, widget.monitorIndex, titleMode);
            widget.setTargetWindow(match?.metaWindow ?? null, {
                isFocused: Boolean(match?.hasFocus),
                inOverview,
                desktopWorkspaceName,
                allowDesktopLabel,
            });
        }
    }

    _getPanelMonitorIndex(panel) {
        if (panel === Main.panel)
            return Main.layoutManager.primaryIndex;

        return panel?.monitorIndex ?? -1;
    }

    _handleEmptyPanelPress(panel, event, state) {
        if (!this._active)
            return false;

        const source = event.get_source?.() ?? global.stage.get_event_actor?.(event);
        if (source !== panel)
            return false;

        const button = event.get_button?.() ?? 0;
        const monitorIndex = this._getPanelMonitorIndex(panel);
        if (monitorIndex < 0)
            return false;

        const descriptors = this._getStackedWindowDescriptors();
        const match = selectTargetWindowForMonitor(descriptors, monitorIndex, 'always');
        const targetWin = match?.metaWindow ?? null;
        if (!targetWin)
            return false;

        if (button === 3) {
            const action = this._rightClickAction;
            try {
                if (action === 'menu') {
                    const [x] = event.get_coords?.() ?? [0, 0];
                    const [, panelY] = panel.get_transformed_position?.() ?? [0, 0];
                    const panelHeight = Math.max(1, Math.round(panel.height || Main.panel?.height || 28));
                    const rect = {
                        x: Math.round(x - panelHeight / 2),
                        y: Math.round(panelY),
                        width: panelHeight,
                        height: panelHeight,
                    };
                    Main.wm._windowMenuManager?.showWindowMenuForWindow(
                        targetWin,
                        Meta.WindowMenuType.WM,
                        rect
                    );
                    return true;
                }
                if (action === 'minimize') {
                    targetWin.minimize();
                    return true;
                }
                if (action === 'lower') {
                    targetWin.lower();
                    return true;
                }
            } catch (_e) {
            }
            return false;
        }

        if (button === 2) {
            const action = this._middleClickAction;
            try {
                if (action === 'minimize')
                    targetWin.minimize();
                else if (action === 'lower')
                    targetWin.lower();
            } catch (_e) {
            }
            return false;
        }

        if (button === 1) {
            const now = event.get_time?.() ?? 0;
            const [x, y] = event.get_coords?.() ?? [0, 0];
            const dt = now - state.lastClickTime;
            const isDoubleClick =
                state.lastClickTime > 0 &&
                dt >= 0 &&
                dt <= DOUBLE_CLICK_MAX_MS &&
                Math.abs(x - state.lastX) <= DOUBLE_CLICK_MAX_DIST_PX &&
                Math.abs(y - state.lastY) <= DOUBLE_CLICK_MAX_DIST_PX;

            if (isDoubleClick) {
                state.lastClickTime = 0;
                if (this._doubleClickAction === 'toggle-maximize') {
                    try {
                        const both = Meta.MaximizeFlags.BOTH;
                        if (targetWin.maximized_horizontally && targetWin.maximized_vertically) {
                            if (typeof targetWin.set_unmaximize_flags === 'function')
                                targetWin.set_unmaximize_flags(both);
                            else
                                targetWin.unmaximize(both);
                        } else if (typeof targetWin.set_maximize_flags === 'function') {
                            targetWin.set_maximize_flags(both);
                        } else {
                            targetWin.maximize(both);
                        }
                    } catch (_e) {
                    }
                }
            } else {
                state.lastClickTime = now;
                state.lastX = x;
                state.lastY = y;
            }
        }

        return false;
    }

    _syncPanelClickHandlers() {
        if (!this._active)
            return;

        const desiredPanels = new Set(
            [Main.panel, ...this._panelManager.getPanels()].filter(panel => panel && !panel.isDestroyed)
        );

        for (const [panel, entry] of Array.from(this._panelPressHandlers.entries())) {
            if (!desiredPanels.has(panel)) {
                try {
                    panel.disconnect(entry.pressId);
                    if (entry.destroyId)
                        panel.disconnect(entry.destroyId);
                } catch (_e) {
                }
                this._panelPressHandlers.delete(panel);
            }
        }

        for (const panel of desiredPanels) {
            if (this._panelPressHandlers.has(panel) || panel.isDestroyed)
                continue;

            try {
                const state = { lastClickTime: 0, lastX: 0, lastY: 0 };
                const pressId = panel.connect('button-press-event', (_actor, event) => {
                    return this._handleEmptyPanelPress(panel, event, state)
                        ? Clutter.EVENT_STOP
                        : Clutter.EVENT_PROPAGATE;
                });
                const destroyId = panel !== Main.panel
                    ? panel.connect('destroy', () => this._panelPressHandlers.delete(panel))
                    : 0;

                this._panelPressHandlers.set(panel, { pressId, destroyId });
            } catch (_e) {
            }
        }
    }

    _clearPanelClickHandlers() {
        for (const [panel, entry] of this._panelPressHandlers.entries()) {
            try {
                panel.disconnect(entry.pressId);
                if (entry.destroyId)
                    panel.disconnect(entry.destroyId);
            } catch (_e) {
            }
        }
        this._panelPressHandlers.clear();
    }

    destroy({ preserveDecorations = false } = {}) {
        if (!this._enabled)
            return;

        this._enabled = false;
        this._settings?.disconnectObject(this);
        this._wmSettings?.disconnectObject(this);

        this._deactivate({ preserveDecorations });
        this._decorationManager.destroy({ preserveDecorations });

        this._decorationManager = null;
        this._wmSettings = null;
        this._placementManager = null;
        this._layoutManager = null;
        this._panelManager = null;
        this._settings = null;
    }
}
