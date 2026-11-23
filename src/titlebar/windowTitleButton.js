import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const WINDOW_TRACKER = Shell.WindowTracker.get_default();

/**
 * Per-monitor window title indicator with app icon and context menu
 * operating exclusively on the active/topmost window of its own monitor.
 */
export const PerMonitorWindowTitleButton = GObject.registerClass(
class PerMonitorWindowTitleButton extends PanelMenu.Button {
    _init(getMonitorIndexFn, settings, placementManager = null, menuManager = null) {
        super._init(0.0, 'Window Title', false);

        this._getMonitorIndex = getMonitorIndexFn;
        this._settings = settings;
        this._placementManager = placementManager;
        this._menuManager = menuManager;
        this._targetWindow = null;
        this._titleSignalId = 0;
        this._destroyed = false;
        this._lastVisible = null;
        this._lastFocused = null;
        this._lastTitleText = null;

        this.add_style_class_name('mms-window-title');

        this._box = new St.BoxLayout({
            style_class: 'mms-window-title-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._icon = new St.Icon({
            icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._icon.set_fallback_gicon(null);
        this._box.add_child(this._icon);

        this._label = new St.Label({
            style_class: 'mms-window-title-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._box.add_child(this._label);

        this.add_child(this._box);

        if (this._menuManager && this.menu)
            this._menuManager.addMenu(this.menu);

        this.menu?.connectObject('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this._populateMenu();
        }, this);

        this.applyAppearance({ showIcon: true, maxWidth: 320 });
        this.setTargetWindow(null);
    }

    get monitorIndex() {
        return this._getMonitorIndex?.() ?? -1;
    }

    applyAppearance({ showIcon = true, maxWidth = 320 } = {}) {
        if (this._destroyed)
            return;

        this._icon.visible = Boolean(showIcon);
        const clampedWidth = Number.isFinite(maxWidth)
            ? Math.max(100, Math.min(900, Math.round(maxWidth)))
            : 320;
        this._label.set_style(`max-width: ${clampedWidth}px;`);
    }

    _disconnectWindowTitleSignal() {
        if (this._targetWindow && this._titleSignalId) {
            try {
                this._targetWindow.disconnect(this._titleSignalId);
            } catch (_e) {
            }
        }
        this._titleSignalId = 0;
    }

    _syncTitleText() {
        if (this._destroyed || !this._targetWindow)
            return;

        const app = WINDOW_TRACKER.get_window_app(this._targetWindow);
        const rawTitle = this._targetWindow.get_title?.() || app?.get_name?.() || '';
        const nextText = rawTitle.replace(/\r?\n|\r/g, ' ');
        if (nextText !== this._lastTitleText) {
            this._lastTitleText = nextText;
            this._label.text = nextText;
        }
    }

    setTargetWindow(metaWindow, { isFocused = true, inOverview = false } = {}) {
        if (this._destroyed)
            return;

        const windowChanged = metaWindow !== this._targetWindow;
        if (windowChanged) {
            this._disconnectWindowTitleSignal();
            this._targetWindow = metaWindow ?? null;

            if (this._targetWindow) {
                this._titleSignalId = this._targetWindow.connect('notify::title', () => {
                    this._syncTitleText();
                });
            }
        }

        const visible = Boolean(metaWindow) && !inOverview;
        if (visible !== this._lastVisible) {
            this._lastVisible = visible;
            this.visible = visible;
            if (this.container)
                this.container.visible = visible;
        }

        if (!metaWindow) {
            if (this.menu?.isOpen)
                this.menu.close();
            return;
        }

        if (windowChanged) {
            const app = WINDOW_TRACKER.get_window_app(metaWindow);
            this._icon.gicon = app?.get_icon?.() ?? null;
            this._syncTitleText();
        }

        const focused = Boolean(isFocused);
        if (focused !== this._lastFocused) {
            this._lastFocused = focused;
            if (focused) {
                this.remove_style_class_name('mms-unfocused');
                this.opacity = 255;
            } else {
                this.add_style_class_name('mms-unfocused');
                this.opacity = 190;
            }
        }
    }

    _populateMenu() {
        if (!this.menu)
            return;

        this.menu.removeAll();
        const win = this._targetWindow;
        if (!win)
            return;

        const focusItem = new PopupMenu.PopupMenuItem('Focus Window');
        focusItem.connect('activate', () => {
            try {
                win.activate(global.get_current_time());
            } catch (_e) {
            }
        });
        this.menu.addMenuItem(focusItem);

        const isMaximized = Boolean(win.maximized_horizontally && win.maximized_vertically);
        const maxItem = new PopupMenu.PopupMenuItem(isMaximized ? 'Restore' : 'Maximize');
        maxItem.connect('activate', () => {
            try {
                const both = Meta.MaximizeFlags.BOTH;
                if (win.maximized_horizontally && win.maximized_vertically) {
                    if (typeof win.set_unmaximize_flags === 'function')
                        win.set_unmaximize_flags(both);
                    else
                        win.unmaximize(both);
                } else if (typeof win.set_maximize_flags === 'function') {
                    win.set_maximize_flags(both);
                } else {
                    win.maximize(both);
                }
            } catch (_e) {
            }
        });
        this.menu.addMenuItem(maxItem);

        const minItem = new PopupMenu.PopupMenuItem('Minimize');
        minItem.connect('activate', () => {
            try {
                win.minimize();
            } catch (_e) {
            }
        });
        this.menu.addMenuItem(minItem);

        const aboveItem = new PopupMenu.PopupMenuItem('Always on Top');
        aboveItem.setOrnament(win.is_above?.() ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        aboveItem.connect('activate', () => {
            try {
                if (win.is_above?.())
                    win.unmake_above();
                else
                    win.make_above();
            } catch (_e) {
            }
        });
        this.menu.addMenuItem(aboveItem);

        const monitors = Main.layoutManager.monitors ?? [];
        if (monitors.length > 1 && this._placementManager) {
            const moveItem = new PopupMenu.PopupMenuItem('Move to Other Monitor');
            moveItem.connect('activate', () => {
                const curIdx = win.get_monitor?.() ?? 0;
                const nextIdx = (curIdx + 1) % monitors.length;
                this._placementManager.moveWindowToMonitor(win, nextIdx);
            });
            this.menu.addMenuItem(moveItem);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const closeItem = new PopupMenu.PopupMenuItem('Close');
        closeItem.connect('activate', () => {
            try {
                win.delete(global.get_current_time());
            } catch (_e) {
            }
        });
        this.menu.addMenuItem(closeItem);
    }

    _onDestroy() {
        this._destroyed = true;
        this._disconnectWindowTitleSignal();
        this.menu?.disconnectObject(this);
        if (this._menuManager && this.menu) {
            try {
                this._menuManager.removeMenu(this.menu);
            } catch (_e) {
            }
        }
        this._targetWindow = null;
        this._placementManager = null;
        this._menuManager = null;
        this._getMonitorIndex = null;
        this._settings = null;
        super._onDestroy();
    }
});
