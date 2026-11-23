import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {
    formatWindowTitleText,
    resolveDesktopLabel,
} from '../shared/titlebarModel.js';

const WINDOW_TRACKER = Shell.WindowTracker.get_default();

function getPangoEllipsizeMode(mode) {
    switch (mode) {
    case 'start':
        return Pango.EllipsizeMode.START;
    case 'middle':
        return Pango.EllipsizeMode.MIDDLE;
    case 'end':
    default:
        return Pango.EllipsizeMode.END;
    }
}

/**
 * Per-monitor window title indicator with configurable text format, icon styling,
 * optional empty-monitor desktop label, lazy hover tooltip, and window/app context menu.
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
        this._lastMaxWidth = -1;

        this._showIcon = true;
        this._coloredIcon = true;
        this._iconSize = 16;
        this._titleFormat = 'title';
        this._ellipsizeMode = 'end';
        this._showDesktopLabel = false;
        this._desktopLabelText = '';
        this._inDesktopMode = false;
        this._desktopWorkspaceName = '';

        this._desaturateEffect = null;
        this._tooltip = null;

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

        this.connect('notify::hover', () => this._syncTooltip());

        this.menu?.connectObject('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._hideTooltip();
                this._populateMenu();
            }
        }, this);

        this.applyAppearance({ showIcon: true, maxWidth: 320 });
        this.setTargetWindow(null);
    }

    get monitorIndex() {
        return this._getMonitorIndex?.() ?? -1;
    }

    applyAppearance({
        showIcon = true,
        coloredIcon = true,
        iconSize = 16,
        maxWidth = 320,
        titleFormat = 'title',
        ellipsizeMode = 'end',
        showDesktopLabel = false,
        desktopLabelText = '',
    } = {}) {
        if (this._destroyed)
            return;

        this._showIcon = Boolean(showIcon);
        this._coloredIcon = Boolean(coloredIcon);
        this._iconSize = Number.isFinite(iconSize)
            ? Math.max(12, Math.min(28, Math.round(iconSize)))
            : 16;
        this._titleFormat = titleFormat === 'app' || titleFormat === 'app-title' ? titleFormat : 'title';
        this._ellipsizeMode = ellipsizeMode === 'start' || ellipsizeMode === 'middle' ? ellipsizeMode : 'end';
        this._showDesktopLabel = Boolean(showDesktopLabel);
        this._desktopLabelText = typeof desktopLabelText === 'string' ? desktopLabelText : '';

        this._icon.icon_size = this._iconSize;
        if (!this._coloredIcon) {
            if (!this._desaturateEffect)
                this._desaturateEffect = new Clutter.DesaturateEffect();
            if (!this._icon.get_effect('mms-desaturate'))
                this._icon.add_effect_with_name('mms-desaturate', this._desaturateEffect);
        } else if (this._icon.get_effect('mms-desaturate')) {
            this._icon.remove_effect_by_name('mms-desaturate');
        }

        this._label.clutter_text.ellipsize = getPangoEllipsizeMode(this._ellipsizeMode);

        const clampedWidth = Number.isFinite(maxWidth)
            ? Math.max(100, Math.min(900, Math.round(maxWidth)))
            : 320;
        if (clampedWidth !== this._lastMaxWidth) {
            this._lastMaxWidth = clampedWidth;
            this._label.set_style(`max-width: ${clampedWidth}px;`);
        }

        if (this._targetWindow) {
            this._icon.visible = this._showIcon && Boolean(this._icon.gicon);
            this._syncTitleText();
        } else if (this._inDesktopMode) {
            this._syncDesktopLabelText();
        }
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

    _setLabelText(nextText) {
        if (nextText === this._lastTitleText)
            return false;

        this._lastTitleText = nextText;
        this._label.text = nextText;
        return true;
    }

    _syncTitleText() {
        if (this._destroyed || !this._targetWindow)
            return;

        const app = WINDOW_TRACKER.get_window_app(this._targetWindow);
        const nextText = formatWindowTitleText(
            app?.get_name?.() ?? '',
            this._targetWindow.get_title?.() ?? '',
            this._titleFormat
        );
        if (this._setLabelText(nextText) && this.hover)
            this._syncTooltip();
    }

    _syncDesktopLabelText() {
        if (this._destroyed || !this._inDesktopMode)
            return;

        const nextText = resolveDesktopLabel(this._desktopLabelText, this._desktopWorkspaceName);
        this._setLabelText(nextText);
    }

    _setVisibleState(visible) {
        if (visible === this._lastVisible)
            return;

        this._lastVisible = visible;
        this.visible = visible;
        if (this.container)
            this.container.visible = visible;
    }

    setTargetWindow(metaWindow, {
        isFocused = true,
        inOverview = false,
        desktopWorkspaceName = '',
        allowDesktopLabel = true,
    } = {}) {
        if (this._destroyed)
            return;

        const windowChanged = metaWindow !== this._targetWindow;
        if (windowChanged) {
            this._disconnectWindowTitleSignal();
            this._targetWindow = metaWindow ?? null;
            this._lastTitleText = null;

            if (this._targetWindow) {
                this._titleSignalId = this._targetWindow.connect('notify::title', () => {
                    this._syncTitleText();
                });
            }
        }

        if (metaWindow && !inOverview) {
            if (this._inDesktopMode) {
                this._inDesktopMode = false;
                this.remove_style_class_name('mms-desktop-label');
            }

            this._setVisibleState(true);

            if (windowChanged) {
                const app = WINDOW_TRACKER.get_window_app(metaWindow);
                this._icon.gicon = app?.get_icon?.() ?? null;
                this._icon.visible = this._showIcon && Boolean(this._icon.gicon);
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

            if (this.hover)
                this._syncTooltip();
            return;
        }

        if (!metaWindow && !inOverview && allowDesktopLabel && this._showDesktopLabel) {
            if (!this._inDesktopMode) {
                this._inDesktopMode = true;
                this._lastTitleText = null;
                this.add_style_class_name('mms-desktop-label');
            }

            this._hideTooltip();
            this._desktopWorkspaceName = desktopWorkspaceName || '';
            this._icon.visible = false;
            this._syncDesktopLabelText();
            this._setVisibleState(true);

            if (this._lastFocused !== true) {
                this._lastFocused = true;
                this.remove_style_class_name('mms-unfocused');
                this.opacity = 255;
            }
            return;
        }

        if (this._inDesktopMode) {
            this._inDesktopMode = false;
            this.remove_style_class_name('mms-desktop-label');
        }

        this._hideTooltip();
        this._setVisibleState(false);

        if (!metaWindow && this.menu?.isOpen)
            this.menu.close();
    }

    _hideTooltip() {
        if (this._tooltip)
            this._tooltip.hide();
    }

    _syncTooltip() {
        if (this._destroyed || !this.hover || !this.visible || !this._targetWindow ||
            this.menu?.isOpen || !this._lastTitleText) {
            this._hideTooltip();
            return;
        }

        const isEllipsized = Boolean(this._label.clutter_text?.get_layout?.()?.is_ellipsized?.());
        if (!isEllipsized) {
            this._hideTooltip();
            return;
        }

        if (!this._tooltip) {
            this._tooltip = new St.Label({
                style_class: 'dash-label mms-title-tooltip',
                visible: false,
            });
            Main.uiGroup.add_child(this._tooltip);
        }

        this._tooltip.text = this._lastTitleText;
        this._tooltip.show();

        const [stageX, stageY] = this.get_transformed_position();
        const [, actorHeight] = this.get_size();
        const [, natTipWidth] = this._tooltip.get_preferred_width(-1);
        const monitorIdx = this.monitorIndex;
        const monitor = monitorIdx >= 0
            ? Main.layoutManager.monitors?.[monitorIdx]
            : Main.layoutManager.findMonitorForActor(this);

        let tipX = Math.round(stageX);
        const tipY = Math.round(stageY + actorHeight + 6);
        if (monitor) {
            const minX = monitor.x + 4;
            const maxX = Math.max(minX, monitor.x + monitor.width - Math.ceil(natTipWidth) - 4);
            tipX = Math.max(minX, Math.min(maxX, tipX));
        }

        this._tooltip.set_position(tipX, tipY);
    }

    _populateMenu() {
        if (!this.menu)
            return;

        this.menu.removeAll();
        const win = this._targetWindow;
        if (!win) {
            if (this._inDesktopMode) {
                const overviewItem = new PopupMenu.PopupMenuItem('Open Overview');
                overviewItem.connect('activate', () => {
                    try {
                        Main.overview.toggle();
                    } catch (_e) {
                    }
                });
                this.menu.addMenuItem(overviewItem);
            }
            return;
        }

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

        const app = WINDOW_TRACKER.get_window_app(win);
        if (app) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            if (app.can_open_new_window?.()) {
                const newWinItem = new PopupMenu.PopupMenuItem('New Window');
                newWinItem.connect('activate', () => {
                    try {
                        app.open_new_window(-1);
                    } catch (_e) {
                    }
                });
                this.menu.addMenuItem(newWinItem);
            }

            const appName = app.get_name?.() || 'Application';
            const quitItem = new PopupMenu.PopupMenuItem(`Quit ${appName}`);
            quitItem.connect('activate', () => {
                try {
                    app.request_quit();
                } catch (_e) {
                }
            });
            this.menu.addMenuItem(quitItem);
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

        if (this._tooltip) {
            try {
                this._tooltip.get_parent?.()?.remove_child(this._tooltip);
                this._tooltip.destroy();
            } catch (_e) {
            }
            this._tooltip = null;
        }

        if (this._menuManager && this.menu) {
            try {
                this._menuManager.removeMenu(this.menu);
            } catch (_e) {
            }
        }

        this._desaturateEffect = null;
        this._targetWindow = null;
        this._placementManager = null;
        this._menuManager = null;
        this._getMonitorIndex = null;
        this._settings = null;
        super._onDestroy();
    }
});
