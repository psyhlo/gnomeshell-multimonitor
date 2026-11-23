import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { WINDOW_CONTROLS_STYLES } from '../shared/constants.js';

const ICON_BY_ACTION = {
    minimize: 'window-minimize-symbolic',
    maximize: 'window-maximize-symbolic',
    close: 'window-close-symbolic',
};

/**
 * Per-monitor window control buttons (`minimize`, `maximize`, `close`).
 * Operates exclusively on the active/topmost window of its own monitor.
 */
export const PerMonitorWindowControlsButton = GObject.registerClass(
class PerMonitorWindowControlsButton extends PanelMenu.Button {
    _init(getMonitorIndexFn, settings, onActionCallback = null) {
        super._init(0.0, null, true);

        this._getMonitorIndex = getMonitorIndexFn;
        this._settings = settings;
        this._onActionCallback = onActionCallback;
        this._targetWindow = null;
        this._buttons = [];
        this._style = 'nordic';
        this._buttonOrder = ['minimize', 'maximize', 'close'];
        this._destroyed = false;
        this._lastVisible = null;
        this._lastFocused = null;
        this._lastMaximized = null;

        this.reactive = false;
        this.can_focus = false;
        this.track_hover = false;
        this.add_style_class_name('mms-window-controls');
        this.add_style_class_name(`mms-style-${this._style}`);

        this._box = new St.BoxLayout({
            style_class: 'mms-window-controls-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._box);

        this.setButtonOrder(this._buttonOrder);
        this.setTargetWindow(null);
    }

    get monitorIndex() {
        return this._getMonitorIndex?.() ?? -1;
    }

    setStyle(styleName) {
        const nextStyle = WINDOW_CONTROLS_STYLES.includes(styleName) ? styleName : 'nordic';
        if (nextStyle === this._style)
            return;

        this.remove_style_class_name(`mms-style-${this._style}`);
        this._style = nextStyle;
        this.add_style_class_name(`mms-style-${this._style}`);
    }

    setButtonOrder(actions) {
        const list = Array.isArray(actions) && actions.length > 0
            ? actions
            : ['minimize', 'maximize', 'close'];

        this._buttonOrder = [...list];
        this._box.destroy_all_children();
        this._buttons = [];

        for (const action of this._buttonOrder) {
            const iconName = ICON_BY_ACTION[action];
            if (!iconName)
                continue;

            const icon = new St.Icon({
                icon_name: iconName,
                style_class: 'mms-btn-icon',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const btn = new St.Button({
                child: icon,
                style_class: `mms-window-btn mms-btn-${action}`,
                track_hover: true,
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            btn.connect('clicked', () => this._performAction(action));

            this._box.add_child(btn);
            this._buttons.push({ action, btn, icon });
        }

        this._lastMaximized = null;
        this._syncMaximizeIcon();
    }

    setTargetWindow(metaWindow, { isFocused = true, inOverview = false } = {}) {
        if (this._destroyed)
            return;

        this._targetWindow = metaWindow ?? null;
        const visible = Boolean(metaWindow) && !inOverview;

        if (visible !== this._lastVisible) {
            this._lastVisible = visible;
            this.visible = visible;
            if (this.container)
                this.container.visible = visible;
        }

        if (!metaWindow)
            return;

        const focused = Boolean(isFocused);
        if (focused !== this._lastFocused) {
            this._lastFocused = focused;
            if (focused) {
                this.remove_style_class_name('mms-unfocused');
                this.opacity = 255;
            } else {
                this.add_style_class_name('mms-unfocused');
                this.opacity = 210;
            }
        }

        this._syncMaximizeIcon();
    }

    _syncMaximizeIcon() {
        const maxEntry = this._buttons.find(b => b.action === 'maximize');
        if (!maxEntry)
            return;

        const isMaximized = Boolean(
            this._targetWindow &&
            this._targetWindow.maximized_horizontally &&
            this._targetWindow.maximized_vertically
        );
        if (isMaximized === this._lastMaximized)
            return;

        this._lastMaximized = isMaximized;
        maxEntry.icon.icon_name = isMaximized
            ? 'window-restore-symbolic'
            : 'window-maximize-symbolic';
    }

    _performAction(action) {
        const win = this._targetWindow;
        if (!win || this._destroyed)
            return;

        try {
            if (action === 'minimize') {
                if (win.minimized)
                    win.unminimize();
                else
                    win.minimize();
            } else if (action === 'maximize') {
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
            } else if (action === 'close') {
                win.delete(global.get_current_time());
            }
        } catch (_e) {
        }

        this._onActionCallback?.();
    }

    _onDestroy() {
        this._destroyed = true;
        this._targetWindow = null;
        this._buttons = [];
        this._getMonitorIndex = null;
        this._onActionCallback = null;
        this._settings = null;
        super._onDestroy();
    }
});
