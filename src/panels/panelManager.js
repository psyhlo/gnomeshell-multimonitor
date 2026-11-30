import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    KEY_ADAPTIVE_PANEL_ALLOCATION,
    KEY_APPLY_HEIGHT_TO_PRIMARY,
    KEY_DISABLED_MONITOR_CONNECTORS,
    KEY_ENABLE_SECONDARY_PANELS,
    KEY_HOT_CORNERS_ALL,
    KEY_NOTIFICATIONS_POSITION,
    KEY_PANEL_HEIGHT,
    KEY_REDUCE_PANEL_SPACING,
} from '../shared/constants.js';
import { getMonitorDescriptors } from '../shared/monitorUtils.js';
import { SecondaryPanel, allocatePanelChildren } from './secondaryPanel.js';

function stripHeightRules(style) {
    if (!style)
        return '';

    return style
        .split(';')
        .map(part => part.trim())
        .filter(Boolean)
        .filter(part => !/^(?:min-|max-)?height\s*:/i.test(part))
        .join('; ');
}

/**
 * Manages SecondaryPanel lifecycle per physical monitor connector, optional primary
 * panel height synchronization, and multi-monitor hot corners.
 */
export class PanelManager {
    constructor(settings, callbacks = {}) {
        this._settings = settings;
        this._onBeforePanelDestroy = callbacks.onBeforePanelDestroy ?? null;
        this._onPanelsChanged = callbacks.onPanelsChanged ?? null;
        this._panels = new Map();
        this._panelsChangedListeners = new Set();
        this._cachedMonitorDescriptors = null;
        this._desktopSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._hotCornersInjectionManager = null;
        this._primaryHeightBackup = null;
        this._injectionManager = null;
        this._adaptiveAllocation = true;
        this._compactSpacing = false;
        this._origBannerAlignment = null;
        this._enabled = false;
    }

    setLifecycleCallbacks({ onBeforePanelDestroy = null, onPanelsChanged = null } = {}) {
        this._onBeforePanelDestroy = onBeforePanelDestroy;
        this._onPanelsChanged = onPanelsChanged;
    }

    addPanelsChangedListener(listener) {
        if (typeof listener === 'function')
            this._panelsChangedListeners.add(listener);
    }

    removePanelsChangedListener(listener) {
        this._panelsChangedListeners.delete(listener);
    }

    _notifyPanelsChanged() {
        this._onPanelsChanged?.();
        for (const listener of Array.from(this._panelsChangedListeners)) {
            try {
                listener();
            } catch (_e) {
            }
        }
    }

    enable() {
        if (this._enabled)
            return;

        this._enabled = true;

        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._cachedMonitorDescriptors = null;
                this._syncPanels();
            },
            this
        );

        this._settings.connectObject(
            `changed::${KEY_ENABLE_SECONDARY_PANELS}`, () => this._syncPanels(),
            `changed::${KEY_DISABLED_MONITOR_CONNECTORS}`, () => this._syncPanels(),
            `changed::${KEY_PANEL_HEIGHT}`, () => {
                this._syncPrimaryHeight();
                this._syncPanels();
            },
            `changed::${KEY_APPLY_HEIGHT_TO_PRIMARY}`, () => this._syncPrimaryHeight(),
            `changed::${KEY_HOT_CORNERS_ALL}`, () => this._syncHotCorners(),
            `changed::${KEY_ADAPTIVE_PANEL_ALLOCATION}`, () => this._syncAdaptiveAllocation(),
            `changed::${KEY_REDUCE_PANEL_SPACING}`, () => this._syncCompactSpacing(),
            `changed::${KEY_NOTIFICATIONS_POSITION}`, () => this._syncNotificationPosition(),
            this
        );

        this._syncPrimaryHeight();
        this._syncHotCorners();
        this._syncAdaptiveAllocation();
        this._syncCompactSpacing();
        this._syncNotificationPosition();
        this._syncPanels();
    }

    getMonitorDescriptors() {
        if (!this._cachedMonitorDescriptors)
            this._cachedMonitorDescriptors = getMonitorDescriptors(Main.layoutManager, global.backend);

        return this._cachedMonitorDescriptors;
    }

    getPanels() {
        return Array.from(this._panels.values()).filter(panel => panel && !panel.isDestroyed);
    }

    _getCustomHeight() {
        const height = this._settings.get_int(KEY_PANEL_HEIGHT);
        return Number.isInteger(height) && height > 0 ? height : 0;
    }

    _syncPanels() {
        if (!this._enabled)
            return;

        const enabled = this._settings.get_boolean(KEY_ENABLE_SECONDARY_PANELS);
        const disabled = new Set(this._settings.get_strv(KEY_DISABLED_MONITOR_CONNECTORS) || []);
        const customHeight = this._getCustomHeight();
        const descriptors = this.getMonitorDescriptors();

        const desired = new Map();
        if (enabled) {
            for (const desc of descriptors) {
                if (!desc.isPrimary && !disabled.has(desc.connector))
                    desired.set(desc.connector, desc);
            }
        }

        let topologyChanged = false;

        for (const [connector, panel] of Array.from(this._panels.entries())) {
            if (!desired.has(connector)) {
                this._panels.delete(connector);
                this._onBeforePanelDestroy?.(panel);
                panel.destroy();
                topologyChanged = true;
            }
        }

        for (const [connector, desc] of desired.entries()) {
            const existing = this._panels.get(connector);
            if (existing) {
                existing.updateGeometry(desc, customHeight);
            } else {
                const panel = new SecondaryPanel(
                    desc,
                    this._settings,
                    customHeight,
                    this._adaptiveAllocation,
                    this._compactSpacing
                );
                this._panels.set(connector, panel);
                topologyChanged = true;
            }
        }

        if (this._origUpdateHotCorners)
            Main.layoutManager._updateHotCorners();

        if (topologyChanged || desired.size > 0)
            this._notifyPanelsChanged();
    }

    _syncPrimaryHeight() {
        const apply = this._settings.get_boolean(KEY_APPLY_HEIGHT_TO_PRIMARY);
        const height = this._getCustomHeight();

        if (!apply || height <= 0) {
            this._restorePrimaryHeight();
            return;
        }

        const panelBox = Main.layoutManager.panelBox;
        const mainPanel = Main.panel;
        if (!panelBox || !mainPanel)
            return;

        if (!this._primaryHeightBackup) {
            this._primaryHeightBackup = {
                panelBoxStyle: panelBox.get_style?.() ?? null,
                mainPanelStyle: mainPanel.get_style?.() ?? null,
            };
        }

        const heightCss = `height: ${height}px; min-height: ${height}px; max-height: ${height}px;`;
        const boxBase = stripHeightRules(panelBox.get_style?.());
        const panelBase = stripHeightRules(mainPanel.get_style?.());

        panelBox.set_style([boxBase, heightCss].filter(Boolean).join('; '));
        mainPanel.set_style([panelBase, heightCss].filter(Boolean).join('; '));
        panelBox.set_height(height);
        mainPanel.set_height(height);
        panelBox.queue_relayout();
        mainPanel.queue_relayout();
    }

    _restorePrimaryHeight() {
        if (!this._primaryHeightBackup)
            return;

        const panelBox = Main.layoutManager.panelBox;
        const mainPanel = Main.panel;

        if (panelBox) {
            panelBox.set_style(this._primaryHeightBackup.panelBoxStyle);
            panelBox.set_height(-1);
            panelBox.queue_relayout();
        }
        if (mainPanel) {
            mainPanel.set_style(this._primaryHeightBackup.mainPanelStyle);
            mainPanel.set_height(-1);
            mainPanel.queue_relayout();
        }

        this._primaryHeightBackup = null;
    }

    _syncHotCorners() {
        const allMonitors = this._settings.get_boolean(KEY_HOT_CORNERS_ALL);
        if (!allMonitors) {
            this._restoreHotCorners();
            return;
        }

        if (this._hotCornersInjectionManager)
            return;

        const desktopSettings = this._desktopSettings;
        this._hotCornersInjectionManager = new InjectionManager();
        this._hotCornersInjectionManager.overrideMethod(
            Main.layoutManager,
            '_updateHotCorners',
            () => function updateHotCornersAllMonitors() {
                this.hotCorners.forEach(corner => corner?.destroy());
                this.hotCorners = [];

                if (!desktopSettings.get_boolean('enable-hot-corners')) {
                    this.emit('hot-corners-changed');
                    return;
                }

                const size = this.panelBox.height;
                for (let i = 0; i < this.monitors.length; i++) {
                    const monitor = this.monitors[i];
                    const cornerX = this._rtl ? monitor.x + monitor.width : monitor.x;
                    const cornerY = monitor.y;
                    const corner = new Layout.HotCorner(this, monitor, cornerX, cornerY);
                    corner.setBarrierSize(size);
                    this.hotCorners.push(corner);
                }

                this.emit('hot-corners-changed');
            }
        );

        Main.layoutManager._updateHotCorners();
    }

    _restoreHotCorners() {
        if (!this._hotCornersInjectionManager)
            return;

        this._hotCornersInjectionManager.clear();
        this._hotCornersInjectionManager = null;
        Main.layoutManager?._updateHotCorners?.();
    }

    _syncAdaptiveAllocation() {
        const enabled = this._settings.get_boolean(KEY_ADAPTIVE_PANEL_ALLOCATION);
        this._adaptiveAllocation = enabled;

        for (const panel of this.getPanels())
            panel.setAdaptiveAllocation(enabled);

        if (!enabled) {
            this._restoreAdaptiveAllocation();
            return;
        }

        if (this._injectionManager)
            return;

        if (!Main.panel)
            return;

        const panelProto = Object.getPrototypeOf(Main.panel);
        this._injectionManager = new InjectionManager();
        this._injectionManager.overrideMethod(panelProto, 'vfunc_allocate', originalAllocate => {
            return function (box) {
                if (this !== Main.panel || !this._leftBox || !this._centerBox || !this._rightBox) {
                    originalAllocate?.call(this, box);
                    return;
                }
                allocatePanelChildren(this, box, true);
            };
        });
        Main.panel.queue_relayout();
    }

    _restoreAdaptiveAllocation() {
        if (!this._injectionManager)
            return;

        this._injectionManager.clear();
        this._injectionManager = null;
        Main.panel?.queue_relayout();
    }

    _syncCompactSpacing() {
        const enabled = this._settings.get_boolean(KEY_REDUCE_PANEL_SPACING);
        this._compactSpacing = enabled;

        if (Main.panel) {
            if (enabled)
                Main.panel.add_style_class_name('mms-compact-panel');
            else
                Main.panel.remove_style_class_name('mms-compact-panel');
            Main.panel.queue_relayout();
        }

        for (const panel of this.getPanels())
            panel.setCompactSpacing(enabled);
    }

    _restoreCompactSpacing() {
        this._compactSpacing = false;
        if (Main.panel) {
            Main.panel.remove_style_class_name('mms-compact-panel');
            Main.panel.queue_relayout();
        }
    }

    _syncNotificationPosition() {
        const tray = Main.messageTray;
        if (!tray)
            return;

        const pos = this._settings.get_string(KEY_NOTIFICATIONS_POSITION);
        if (pos === 'center') {
            this._restoreNotificationPosition();
            return;
        }

        if (this._origBannerAlignment === null)
            this._origBannerAlignment = tray.bannerAlignment;

        tray.bannerAlignment = pos === 'left'
            ? Clutter.ActorAlign.START
            : Clutter.ActorAlign.END;
    }

    _restoreNotificationPosition() {
        if (this._origBannerAlignment === null)
            return;

        if (Main.messageTray)
            Main.messageTray.bannerAlignment = this._origBannerAlignment;
        this._origBannerAlignment = null;
    }

    destroy() {
        if (!this._enabled)
            return;

        this._enabled = false;

        Main.layoutManager?.disconnectObject(this);
        this._settings?.disconnectObject(this);

        this._restoreNotificationPosition();
        this._restoreCompactSpacing();
        this._restoreAdaptiveAllocation();
        this._restoreHotCorners();
        this._restorePrimaryHeight();

        const panels = Array.from(this._panels.values());
        this._panels.clear();

        for (const panel of panels) {
            this._onBeforePanelDestroy?.(panel);
            panel.destroy();
        }

        this._panelsChangedListeners.clear();
        this._cachedMonitorDescriptors = null;
        this._desktopSettings = null;
        this._onBeforePanelDestroy = null;
        this._onPanelsChanged = null;
        this._settings = null;
    }
}
