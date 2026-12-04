import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {
    KEY_DEFAULT_NEW_TARGET,
    KEY_DISCOVERED_STATE_JSON,
    KEY_INDICATOR_LAYOUT_JSON,
    KEY_LAYOUT_RESET_NONCE,
    KEY_MANAGE_PRIMARY_LAYOUT,
    TARGETS,
    ZONES,
} from '../shared/constants.js';
import { getFriendlyDisplayName } from '../shared/indicatorId.js';
import {
    createEmptyLayout,
    moveItemBefore,
    moveItemToZone,
    moveItemWithinZone,
    parseLayoutJson,
    pruneInactiveItems,
    removeItem,
    serializeLayout,
    setItemTarget,
} from '../shared/layoutModel.js';

const ZONE_META = {
    left: {
        title: 'Left Zone',
        description: 'Activities, window title, and left-aligned indicators',
    },
    center: {
        title: 'Center Zone',
        description: 'Date &amp; clock and centered indicators',
    },
    right: {
        title: 'Right Zone',
        description: 'System tray, status icons, and Quick Settings',
    },
};

function parseDiscoveredState(jsonStr) {
    if (!jsonStr || typeof jsonStr !== 'string')
        return { monitors: [], indicators: {} };

    try {
        const parsed = JSON.parse(jsonStr);
        return {
            monitors: Array.isArray(parsed?.monitors) ? parsed.monitors : [],
            indicators: parsed?.indicators && typeof parsed.indicators === 'object'
                ? parsed.indicators
                : {},
        };
    } catch (_e) {
        return { monitors: [], indicators: {} };
    }
}

function buildTargetLabels(monitors) {
    const primary = monitors.find(m => m.isPrimary);
    const secondaries = monitors.filter(m => !m.isPrimary);

    const primaryLabel = primary?.connector
        ? `Primary (${primary.connector})`
        : 'Primary monitor';

    let secondaryLabel = 'Secondary monitor';
    if (secondaries.length === 1 && secondaries[0]?.connector)
        secondaryLabel = `Secondary (${secondaries[0].connector})`;
    else if (secondaries.length > 1)
        secondaryLabel = 'Secondary monitors';

    return [primaryLabel, secondaryLabel, 'Both monitors', 'Hidden'];
}

function clearGroupRows(group, trackedRows) {
    for (const row of trackedRows) {
        try {
            group.remove(row);
        } catch (_e) {
        }
    }
    trackedRows.length = 0;
}

/**
 * Builds the Panel Layout page with 3 visual zone groups, drag-and-drop,
 * one-click L/C/R & Up/Down controls, and per-indicator monitor targets.
 *
 * @param {Gio.Settings} settings
 * @param {Adw.PreferencesWindow} window
 * @returns {Adw.PreferencesPage}
 */
export function buildLayoutPage(settings, window) {
    const page = new Adw.PreferencesPage({
        title: 'Panel Layout',
        icon_name: 'view-list-symbolic',
    });

    const controlsGroup = new Adw.PreferencesGroup({
        title: 'Layout Behavior',
    });

    const managePrimaryRow = new Adw.SwitchRow({
        title: 'Manage primary panel layout',
        subtitle: 'Apply zone and order changes to the primary top bar as well',
    });
    settings.bind(KEY_MANAGE_PRIMARY_LAYOUT, managePrimaryRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    controlsGroup.add(managePrimaryRow);

    const defaultTargetValues = ['primary', 'both'];
    const defaultTargetRow = new Adw.ComboRow({
        title: 'Default monitor for new indicators',
        subtitle: 'Where newly discovered third-party indicators appear initially',
        model: Gtk.StringList.new(['Primary monitor only', 'Both monitors']),
    });
    const syncDefaultTargetRow = () => {
        const cur = settings.get_string(KEY_DEFAULT_NEW_TARGET);
        const idx = Math.max(0, defaultTargetValues.indexOf(cur));
        if (defaultTargetRow.selected !== idx)
            defaultTargetRow.selected = idx;
    };
    syncDefaultTargetRow();
    defaultTargetRow.connect('notify::selected', widget => {
        const nextVal = defaultTargetValues[widget.selected] ?? 'primary';
        if (settings.get_string(KEY_DEFAULT_NEW_TARGET) !== nextVal)
            settings.set_string(KEY_DEFAULT_NEW_TARGET, nextVal);
    });
    controlsGroup.add(defaultTargetRow);

    const cleanRow = new Adw.ActionRow({
        title: 'Remove inactive indicators',
        subtitle: 'All saved indicators are currently active',
    });
    const cleanBtn = new Gtk.Button({
        label: 'Clean',
        valign: Gtk.Align.CENTER,
        sensitive: false,
    });
    cleanBtn.connect('clicked', () => {
        const discovered = parseDiscoveredState(settings.get_string(KEY_DISCOVERED_STATE_JSON));
        const activeIds = Object.keys(discovered.indicators);
        if (activeIds.length === 0)
            return;

        const { layout: pruned, removedCount } = pruneInactiveItems(getCurrentLayout(), activeIds);
        if (removedCount > 0)
            saveLayout(pruned);
    });
    cleanRow.add_suffix(cleanBtn);
    controlsGroup.add(cleanRow);

    const pruneRow = new Adw.ActionRow({
        title: 'Clean inactive indicators',
        subtitle: 'All saved indicators are currently active',
    });
    const pruneBtn = new Gtk.Button({
        label: 'Clean',
        valign: Gtk.Align.CENTER,
        sensitive: false,
    });
    pruneBtn.connect('clicked', () => {
        const discovered = parseDiscoveredState(settings.get_string(KEY_DISCOVERED_STATE_JSON));
        const { layout: pruned, removedCount } = pruneInactiveItems(
            getCurrentLayout(),
            Object.keys(discovered.indicators)
        );
        if (removedCount > 0)
            saveLayout(pruned);
    });
    pruneRow.add_suffix(pruneBtn);
    controlsGroup.add(pruneRow);

    const restoreRow = new Adw.ActionRow({
        title: 'Restore original panel layout',
        subtitle: 'Revert all custom zone moves, ordering, and hidden indicators',
    });
    const restoreBtn = new Gtk.Button({
        label: 'Restore',
        valign: Gtk.Align.CENTER,
        css_classes: ['destructive-action'],
    });
    restoreBtn.connect('clicked', () => {
        const dialog = new Adw.AlertDialog({
            heading: 'Restore Original Panel Layout?',
            body: 'This will clear your custom zone assignments and restore every indicator to its original GNOME Shell position.',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('restore', 'Restore');
        dialog.set_response_appearance('restore', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_default_response('cancel');
        dialog.set_close_response('cancel');
        dialog.connect('response', (_dlg, responseId) => {
            if (responseId !== 'restore')
                return;
            settings.set_string(KEY_INDICATOR_LAYOUT_JSON, serializeLayout(createEmptyLayout()));
            settings.set_int(KEY_LAYOUT_RESET_NONCE, settings.get_int(KEY_LAYOUT_RESET_NONCE) + 1);
        });
        dialog.present(window);
    });
    restoreRow.add_suffix(restoreBtn);
    controlsGroup.add(restoreRow);
    page.add(controlsGroup);

    const infoGroup = new Adw.PreferencesGroup();
    const infoRow = new Adw.ActionRow({
        title: 'Waiting for live panel discovery',
        subtitle: 'Enable Multi-Monitor Suite to discover active top bar indicators and monitors automatically.',
        use_markup: false,
    });
    infoRow.add_prefix(new Gtk.Image({ icon_name: 'dialog-information-symbolic' }));
    infoGroup.add(infoRow);
    page.add(infoGroup);

    const zoneGroups = new Map();
    const zoneRows = new Map();

    const saveLayout = nextLayout => {
        settings.set_string(KEY_INDICATOR_LAYOUT_JSON, serializeLayout(nextLayout));
    };

    const getCurrentLayout = () =>
        parseLayoutJson(settings.get_string(KEY_INDICATOR_LAYOUT_JSON));

    const attachDropToZone = (widget, targetId, zone) => {
        const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
        dropTarget.connect('enter', () => {
            widget.add_css_class('suggested-action');
            return Gdk.DragAction.MOVE;
        });
        dropTarget.connect('leave', () => {
            widget.remove_css_class('suggested-action');
        });
        dropTarget.connect('drop', (_target, value) => {
            widget.remove_css_class('suggested-action');
            const sourceId = String(value);
            if (!sourceId || sourceId === targetId)
                return false;
            saveLayout(moveItemBefore(getCurrentLayout(), sourceId, targetId, zone));
            return true;
        });
        widget.add_controller(dropTarget);
    };

    for (const zone of ZONES) {
        const meta = ZONE_META[zone];
        const group = new Adw.PreferencesGroup({
            title: meta.title,
            description: meta.description,
        });
        attachDropToZone(group, null, zone);
        zoneGroups.set(zone, group);
        zoneRows.set(zone, []);
        page.add(group);
    }

    const createIndicatorRow = (canonicalId, zone, index, totalCount, discoveredIndicators, targetLabels, layout) => {
        const disc = discoveredIndicators[canonicalId] ?? null;
        const isActive = Boolean(disc);
        const displayName = disc?.displayName ?? getFriendlyDisplayName(canonicalId);
        const subtitle = isActive ? canonicalId : `${canonicalId} (inactive)`;

        const row = new Adw.ActionRow({ use_markup: false });
        row.title = displayName;
        row.subtitle = subtitle;

        const handle = new Gtk.Image({
            icon_name: 'list-drag-handle-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['dim-label'],
        });
        row.add_prefix(handle);

        const suffixBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const zoneBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            css_classes: ['linked'],
            valign: Gtk.Align.CENTER,
        });
        for (const [z, label] of [['left', 'L'], ['center', 'C'], ['right', 'R']]) {
            const btn = new Gtk.Button({
                label,
                tooltip_text: `Move to ${ZONE_META[z].title}`,
                css_classes: z === zone ? ['suggested-action'] : [],
            });
            btn.connect('clicked', () => {
                if (z !== zone)
                    saveLayout(moveItemToZone(getCurrentLayout(), canonicalId, z));
            });
            zoneBox.append(btn);
        }
        suffixBox.append(zoneBox);

        const orderBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            css_classes: ['linked'],
            valign: Gtk.Align.CENTER,
        });
        const upBtn = new Gtk.Button({
            icon_name: 'go-up-symbolic',
            sensitive: index > 0,
            tooltip_text: 'Move earlier in zone',
        });
        upBtn.connect('clicked', () => {
            saveLayout(moveItemWithinZone(getCurrentLayout(), canonicalId, -1));
        });
        const downBtn = new Gtk.Button({
            icon_name: 'go-down-symbolic',
            sensitive: index < totalCount - 1,
            tooltip_text: 'Move later in zone',
        });
        downBtn.connect('clicked', () => {
            saveLayout(moveItemWithinZone(getCurrentLayout(), canonicalId, 1));
        });
        orderBox.append(upBtn);
        orderBox.append(downBtn);
        suffixBox.append(orderBox);

        const currentTarget = layout.items[canonicalId]?.target ?? 'primary';
        const targetIndex = Math.max(0, TARGETS.indexOf(currentTarget));
        const targetDropdown = new Gtk.DropDown({
            model: Gtk.StringList.new(targetLabels),
            selected: targetIndex,
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Select which monitor(s) show this indicator',
        });
        let initializing = true;
        targetDropdown.connect('notify::selected', widget => {
            if (initializing)
                return;
            const nextTarget = TARGETS[widget.selected] ?? 'primary';
            if (nextTarget !== currentTarget)
                saveLayout(setItemTarget(getCurrentLayout(), canonicalId, nextTarget));
        });
        initializing = false;
        suffixBox.append(targetDropdown);

        if (!isActive) {
            const removeBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                css_classes: ['flat'],
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Remove inactive indicator from saved layout',
            });
            removeBtn.connect('clicked', () => {
                saveLayout(removeItem(getCurrentLayout(), canonicalId));
            });
            suffixBox.append(removeBtn);
        }

        row.add_suffix(suffixBox);

        const dragSource = new Gtk.DragSource({
            actions: Gdk.DragAction.MOVE,
        });
        dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(canonicalId));
        dragSource.connect('drag-begin', () => row.add_css_class('accent'));
        dragSource.connect('drag-end', () => row.remove_css_class('accent'));
        row.add_controller(dragSource);

        attachDropToZone(row, canonicalId, zone);

        return row;
    };

    const rebuild = () => {
        const discovered = parseDiscoveredState(settings.get_string(KEY_DISCOVERED_STATE_JSON));
        const layout = getCurrentLayout();
        const hasDiscovered = Object.keys(discovered.indicators).length > 0;

        infoGroup.visible = !hasDiscovered;

        const inactiveCount = hasDiscovered
            ? Object.keys(layout.items).filter(id => !discovered.indicators[id]).length
            : 0;
        cleanRow.subtitle = hasDiscovered && inactiveCount > 0
            ? `Remove ${inactiveCount} inactive saved indicator(s)`
            : 'All saved indicators are currently active';
        cleanBtn.sensitive = hasDiscovered && inactiveCount > 0;

        const targetLabels = buildTargetLabels(discovered.monitors);

        for (const zone of ZONES) {
            const group = zoneGroups.get(zone);
            const tracked = zoneRows.get(zone);
            clearGroupRows(group, tracked);

            const items = layout.zones[zone] ?? [];
            if (items.length === 0) {
                const emptyRow = new Adw.ActionRow({
                    title: 'No indicators in this zone',
                    subtitle: 'Drag an indicator here or use L / C / R buttons to move one here',
                    sensitive: false,
                    use_markup: false,
                });
                attachDropToZone(emptyRow, null, zone);
                group.add(emptyRow);
                tracked.push(emptyRow);
                continue;
            }

            items.forEach((canonicalId, idx) => {
                const row = createIndicatorRow(
                    canonicalId,
                    zone,
                    idx,
                    items.length,
                    discovered.indicators,
                    targetLabels,
                    layout
                );
                group.add(row);
                tracked.push(row);
            });
        }
    };

    const signalIds = [
        settings.connect(`changed::${KEY_INDICATOR_LAYOUT_JSON}`, rebuild),
        settings.connect(`changed::${KEY_DISCOVERED_STATE_JSON}`, rebuild),
        settings.connect(`changed::${KEY_DEFAULT_NEW_TARGET}`, syncDefaultTargetRow),
    ];

    page.connect('destroy', () => {
        for (const id of signalIds)
            settings.disconnect(id);
    });

    rebuild();
    return page;
}
