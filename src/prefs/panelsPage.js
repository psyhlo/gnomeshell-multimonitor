import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {
    KEY_ADAPTIVE_PANEL_ALLOCATION,
    KEY_APP_GRID_ON_ACTIVE_MONITOR,
    KEY_APPLY_HEIGHT_TO_PRIMARY,
    KEY_DISABLED_MONITOR_CONNECTORS,
    KEY_DISCOVERED_STATE_JSON,
    KEY_ENABLE_SECONDARY_PANELS,
    KEY_HOT_CORNERS_ALL,
    KEY_NOTIFICATIONS_POSITION,
    KEY_PANEL_HEIGHT,
    KEY_REDUCE_PANEL_SPACING,
    NOTIFICATION_POSITIONS,
} from '../shared/constants.js';
import { formatMonitorLabel } from '../shared/monitorUtils.js';

function getMonitorsFromDiscoveredOrGdk(settings) {
    try {
        const parsed = JSON.parse(settings.get_string(KEY_DISCOVERED_STATE_JSON) || '{}');
        if (Array.isArray(parsed?.monitors) && parsed.monitors.length > 0)
            return parsed.monitors;
    } catch (_e) {
    }

    const display = Gdk.Display.get_default();
    const listModel = display?.get_monitors?.();
    if (!listModel)
        return [];

    const monitors = [];
    const n = listModel.get_n_items();
    for (let i = 0; i < n; i++) {
        const mon = listModel.get_item(i);
        const geo = mon?.get_geometry?.() ?? { x: 0, y: 0, width: 0, height: 0 };
        const connector = mon?.get_connector?.() || `monitor-${i}`;
        const model = mon?.get_model?.() || `Monitor ${i + 1}`;
        monitors.push({
            index: i,
            connector,
            displayName: model,
            isPrimary: i === 0 && geo.x === 0 && geo.y === 0,
            x: geo.x,
            y: geo.y,
            width: geo.width,
            height: geo.height,
        });
    }
    return monitors;
}

/**
 * Builds the Panels & Monitors preferences page.
 *
 * @param {Gio.Settings} settings
 * @returns {Adw.PreferencesPage}
 */
export function buildPanelsPage(settings) {
    const page = new Adw.PreferencesPage({
        title: 'Panels & Monitors',
        icon_name: 'preferences-desktop-display-symbolic',
    });

    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Secondary Top Bars',
    });

    const enablePanelsRow = new Adw.SwitchRow({
        title: 'Enable top bar on secondary monitors',
        subtitle: 'Display a native GNOME top bar on connected secondary screens',
    });
    settings.bind(KEY_ENABLE_SECONDARY_PANELS, enablePanelsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    behaviorGroup.add(enablePanelsRow);

    const hotCornersRow = new Adw.SwitchRow({
        title: 'Enable hot corners on all monitors',
        subtitle: 'Allow top-left overview hot corners on every monitor when GNOME hot corners are enabled',
    });
    settings.bind(KEY_HOT_CORNERS_ALL, hotCornersRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    behaviorGroup.add(hotCornersRow);

    const appGridMonitorRow = new Adw.SwitchRow({
        title: 'Open applications grid on clicked monitor',
        subtitle: 'Show the app grid on the monitor where Show Apps was clicked; Super key stays on primary',
    });
    settings.bind(KEY_APP_GRID_ON_ACTIVE_MONITOR, appGridMonitorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    behaviorGroup.add(appGridMonitorRow);

    page.add(behaviorGroup);

    const monitorsGroup = new Adw.PreferencesGroup({
        title: 'Detected Monitors',
        description: 'Choose which secondary monitors display an additional top bar',
    });
    const monitorRows = [];

    const rebuildMonitors = () => {
        for (const row of monitorRows) {
            try {
                monitorsGroup.remove(row);
            } catch (_e) {
            }
        }
        monitorRows.length = 0;

        const monitors = getMonitorsFromDiscoveredOrGdk(settings);
        const disabled = new Set(settings.get_strv(KEY_DISABLED_MONITOR_CONNECTORS) || []);

        if (monitors.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No monitors detected',
                sensitive: false,
            });
            monitorsGroup.add(emptyRow);
            monitorRows.push(emptyRow);
            return;
        }

        for (const desc of monitors) {
            const row = new Adw.ActionRow({ use_markup: false });
            row.title = formatMonitorLabel(desc);
            row.subtitle = `${desc.width}×${desc.height} at (${desc.x}, ${desc.y})`;

            if (desc.isPrimary) {
                const badge = new Gtk.Label({
                    label: 'Primary',
                    css_classes: ['dim-label'],
                    valign: Gtk.Align.CENTER,
                });
                row.add_suffix(badge);
            } else {
                const toggle = new Gtk.Switch({
                    valign: Gtk.Align.CENTER,
                    active: !disabled.has(desc.connector),
                });
                toggle.connect('notify::active', widget => {
                    const current = new Set(settings.get_strv(KEY_DISABLED_MONITOR_CONNECTORS) || []);
                    if (widget.active)
                        current.delete(desc.connector);
                    else
                        current.add(desc.connector);
                    settings.set_strv(KEY_DISABLED_MONITOR_CONNECTORS, Array.from(current));
                });
                row.add_suffix(toggle);
            }

            monitorsGroup.add(row);
            monitorRows.push(row);
        }
    };

    page.add(monitorsGroup);

    const geometryGroup = new Adw.PreferencesGroup({
        title: 'Panel Geometry',
    });

    const heightRow = new Adw.SpinRow({
        title: 'Panel height (px)',
        subtitle: 'Set to 0 to match the primary GNOME top bar height',
        numeric: true,
        adjustment: new Gtk.Adjustment({
            lower: 0,
            upper: 120,
            step_increment: 1,
            page_increment: 4,
        }),
    });
    settings.bind(KEY_PANEL_HEIGHT, heightRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    geometryGroup.add(heightRow);

    const applyPrimaryHeightRow = new Adw.SwitchRow({
        title: 'Apply custom height to primary panel',
        subtitle: 'Also resize the primary monitor top bar when a custom height is set',
    });
    settings.bind(KEY_APPLY_HEIGHT_TO_PRIMARY, applyPrimaryHeightRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    geometryGroup.add(applyPrimaryHeightRow);

    const adaptiveAllocationRow = new Adw.SwitchRow({
        title: 'Adaptive panel space sharing',
        subtitle: 'Shift the center zone into unused space when left or right indicators overflow half the top bar',
    });
    settings.bind(KEY_ADAPTIVE_PANEL_ALLOCATION, adaptiveAllocationRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    geometryGroup.add(adaptiveAllocationRow);

    const compactSpacingRow = new Adw.SwitchRow({
        title: 'Compact panel spacing',
        subtitle: 'Reduce horizontal padding and spacing between indicators in primary and secondary top bars',
    });
    settings.bind(KEY_REDUCE_PANEL_SPACING, compactSpacingRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    geometryGroup.add(compactSpacingRow);

    const notifPositionRow = new Adw.ComboRow({
        title: 'Notification banner position',
        subtitle: 'Horizontal alignment of popup notification banners on screen',
        model: Gtk.StringList.new(['Center', 'Left', 'Right']),
    });
    let syncingNotifPos = false;
    const syncNotifPos = () => {
        syncingNotifPos = true;
        try {
            const cur = settings.get_string(KEY_NOTIFICATIONS_POSITION);
            const idx = Math.max(0, NOTIFICATION_POSITIONS.indexOf(cur));
            if (notifPositionRow.selected !== idx)
                notifPositionRow.selected = idx;
        } finally {
            syncingNotifPos = false;
        }
    };
    syncNotifPos();
    notifPositionRow.connect('notify::selected', widget => {
        if (syncingNotifPos)
            return;
        const next = NOTIFICATION_POSITIONS[widget.selected] ?? 'center';
        if (settings.get_string(KEY_NOTIFICATIONS_POSITION) !== next)
            settings.set_string(KEY_NOTIFICATIONS_POSITION, next);
    });
    geometryGroup.add(notifPositionRow);

    page.add(geometryGroup);

    const signalIds = [
        settings.connect(`changed::${KEY_DISCOVERED_STATE_JSON}`, rebuildMonitors),
        settings.connect(`changed::${KEY_DISABLED_MONITOR_CONNECTORS}`, rebuildMonitors),
        settings.connect(`changed::${KEY_NOTIFICATIONS_POSITION}`, syncNotifPos),
    ];

    page.connect('destroy', () => {
        for (const id of signalIds)
            settings.disconnect(id);
    });

    rebuildMonitors();
    return page;
}
