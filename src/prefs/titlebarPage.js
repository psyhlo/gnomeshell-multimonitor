import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {
    HIDE_ACTIVITIES_MODES,
    HIDE_TITLEBAR_MODES,
    KEY_DESKTOP_LABEL_TEXT,
    KEY_DISCOVERED_STATE_JSON,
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
    PANEL_DOUBLE_CLICK_ACTIONS,
    PANEL_MIDDLE_CLICK_ACTIONS,
    PANEL_RIGHT_CLICK_ACTIONS,
    TITLEBAR_MODES,
    WINDOW_CONTROLS_STYLES,
    WINDOW_TITLE_ELLIPSIZE_MODES,
    WINDOW_TITLE_FORMATS,
} from '../shared/constants.js';

const CONFLICT_ROLES = [
    'uniteWindowControls',
    'uniteAppMenu',
    'focused-window-indicator',
];

function detectConflictingIndicators(settings) {
    try {
        const parsed = JSON.parse(settings.get_string(KEY_DISCOVERED_STATE_JSON) || '{}');
        const indicators = parsed?.indicators ?? {};
        return CONFLICT_ROLES.some(role => Boolean(indicators[role]));
    } catch (_e) {
        return false;
    }
}

function bindComboSetting(settings, key, comboRow, values) {
    let syncing = false;
    const syncFromSetting = () => {
        syncing = true;
        try {
            const cur = settings.get_string(key);
            const idx = Math.max(0, values.indexOf(cur));
            if (comboRow.selected !== idx)
                comboRow.selected = idx;
        } finally {
            syncing = false;
        }
    };

    syncFromSetting();
    comboRow.connect('notify::selected', widget => {
        if (syncing)
            return;
        const next = values[widget.selected];
        if (next && settings.get_string(key) !== next)
            settings.set_string(key, next);
    });

    return settings.connect(`changed::${key}`, syncFromSetting);
}

/**
 * Builds the Titlebar & Controls preferences page for per-monitor window controls,
 * per-monitor window titles, native titlebar hiding, and panel mouse actions.
 *
 * @param {Gio.Settings} settings
 * @returns {Adw.PreferencesPage}
 */
export function buildTitlebarPage(settings) {
    const page = new Adw.PreferencesPage({
        title: 'Titlebar & Controls',
        icon_name: 'window-maximize-symbolic',
    });

    const signalIds = [];

    // --- Conflict Notice Banner ---
    const conflictGroup = new Adw.PreferencesGroup();
    const conflictRow = new Adw.ActionRow({
        title: 'Unite or Window Title Is Back detected',
        subtitle: 'Disable Unite or Window Title Is Back once you use Multi-Monitor Suite controls so buttons and titles do not duplicate on your primary panel.',
        use_markup: false,
    });
    conflictRow.add_prefix(new Gtk.Image({ icon_name: 'dialog-warning-symbolic' }));
    conflictGroup.add(conflictRow);
    page.add(conflictGroup);

    const syncConflictVisibility = () => {
        conflictGroup.visible = detectConflictingIndicators(settings);
    };
    syncConflictVisibility();
    signalIds.push(settings.connect(`changed::${KEY_DISCOVERED_STATE_JSON}`, syncConflictVisibility));

    // --- Window Controls Group ---
    const controlsGroup = new Adw.PreferencesGroup({
        title: 'Window Controls',
        description: 'Control buttons in each panel manage only the windows on that monitor.',
    });

    const enableRow = new Adw.SwitchRow({ use_markup: false });
    enableRow.title = 'Enable per-monitor titlebar merge & controls';
    enableRow.subtitle = 'Show independent titlebars and window buttons on every monitor top bar';
    settings.bind(KEY_ENABLE_TITLEBAR_MERGE, enableRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    controlsGroup.add(enableRow);

    const controlsModeRow = new Adw.ComboRow({
        title: 'Show window controls',
        model: Gtk.StringList.new([
            'Always for active/top window',
            'Maximized windows only',
            'Tiled windows only',
            'Maximized and tiled windows',
            'Never',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_SHOW_WINDOW_CONTROLS_MODE, controlsModeRow, TITLEBAR_MODES));
    controlsGroup.add(controlsModeRow);

    const styleRow = new Adw.ComboRow({
        title: 'Button style',
        model: Gtk.StringList.new([
            'Nordic (Colored dots)',
            'Catppuccin (Pastel dots)',
            'macOS (Traffic lights)',
            'Yaru (Ubuntu orange)',
            'Symbolic (GNOME)',
            'Colored Symbolic',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_WINDOW_CONTROLS_STYLE, styleRow, WINDOW_CONTROLS_STYLES));
    controlsGroup.add(styleRow);

    page.add(controlsGroup);

    // --- Window Title Group ---
    const titleGroup = new Adw.PreferencesGroup({
        title: 'Window Title',
    });

    const titleModeRow = new Adw.ComboRow({
        title: 'Show window title in each panel',
        model: Gtk.StringList.new([
            'Always for active/top window',
            'Maximized windows only',
            'Tiled windows only',
            'Maximized and tiled windows',
            'Never',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_SHOW_WINDOW_TITLE_MODE, titleModeRow, TITLEBAR_MODES));
    titleGroup.add(titleModeRow);

    const titleFormatRow = new Adw.ComboRow({
        title: 'Title format',
        model: Gtk.StringList.new([
            'Window title',
            'App name — Window title',
            'App name only',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_WINDOW_TITLE_FORMAT, titleFormatRow, WINDOW_TITLE_FORMATS));
    titleGroup.add(titleFormatRow);

    const showIconRow = new Adw.SwitchRow({
        title: 'Show application icon',
        subtitle: 'Display the application icon next to the per-monitor window title',
    });
    settings.bind(KEY_WINDOW_TITLE_SHOW_ICON, showIconRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(showIconRow);

    const coloredIconRow = new Adw.SwitchRow({
        title: 'Colored application icon',
        subtitle: 'Keep full color instead of monochrome icon desaturation',
    });
    settings.bind(KEY_WINDOW_TITLE_COLORED_ICON, coloredIconRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(coloredIconRow);

    const iconSizeRow = new Adw.SpinRow({
        title: 'Application icon size (px)',
        numeric: true,
        adjustment: new Gtk.Adjustment({
            lower: 12,
            upper: 28,
            step_increment: 1,
            page_increment: 4,
        }),
    });
    settings.bind(KEY_WINDOW_TITLE_ICON_SIZE, iconSizeRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(iconSizeRow);

    const ellipsizeRow = new Adw.ComboRow({
        title: 'Title truncation position',
        model: Gtk.StringList.new([
            'End',
            'Middle',
            'Start',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_WINDOW_TITLE_ELLIPSIZE_MODE, ellipsizeRow, WINDOW_TITLE_ELLIPSIZE_MODES));
    titleGroup.add(ellipsizeRow);

    const maxWidthRow = new Adw.SpinRow({
        title: 'Maximum title width (px)',
        numeric: true,
        adjustment: new Gtk.Adjustment({
            lower: 100,
            upper: 900,
            step_increment: 20,
            page_increment: 60,
        }),
    });
    settings.bind(KEY_WINDOW_TITLE_MAX_WIDTH, maxWidthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(maxWidthRow);

    const showDesktopLabelRow = new Adw.SwitchRow({
        title: 'Show desktop label when empty',
        subtitle: 'Display a workspace or custom label when a monitor has no matching window',
    });
    settings.bind(KEY_SHOW_DESKTOP_LABEL, showDesktopLabelRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(showDesktopLabelRow);

    const desktopTextRow = new Adw.EntryRow({
        title: 'Custom desktop label (empty = workspace name)',
    });
    settings.bind(KEY_DESKTOP_LABEL_TEXT, desktopTextRow, 'text', Gio.SettingsBindFlags.DEFAULT);
    titleGroup.add(desktopTextRow);

    page.add(titleGroup);

    // --- Titlebar Hiding & Panel Mouse Actions Group ---
    const actionsGroup = new Adw.PreferencesGroup({
        title: 'Titlebar Hiding &amp; Panel Actions',
    });

    const hideActivitiesRow = new Adw.ComboRow({
        title: 'Hide Activities button',
        subtitle: 'Optionally hide the Activities button per monitor when maximized or always',
        model: Gtk.StringList.new([
            'Never',
            'Auto (maximized window)',
            'Always',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_HIDE_ACTIVITIES_BUTTON, hideActivitiesRow, HIDE_ACTIVITIES_MODES));
    actionsGroup.add(hideActivitiesRow);

    const hideTitlebarRow = new Adw.ComboRow({
        title: 'Hide native window titlebars',
        subtitle: 'Hide redundant window titlebars on Wayland GTK and XWayland apps',
        model: Gtk.StringList.new([
            'Never',
            'Maximized windows',
            'Tiled windows',
            'Maximized and tiled windows',
            'Always',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_HIDE_WINDOW_TITLEBARS_MODE, hideTitlebarRow, HIDE_TITLEBAR_MODES));
    actionsGroup.add(hideTitlebarRow);

    const doubleClickRow = new Adw.ComboRow({
        title: 'Double-click empty panel space',
        model: Gtk.StringList.new([
            'None',
            'Toggle maximize / restore',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_PANEL_DOUBLE_CLICK_ACTION, doubleClickRow, PANEL_DOUBLE_CLICK_ACTIONS));
    actionsGroup.add(doubleClickRow);

    const middleClickRow = new Adw.ComboRow({
        title: 'Middle-click empty panel space',
        model: Gtk.StringList.new([
            'None',
            'Minimize window',
            'Lower window',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_PANEL_MIDDLE_CLICK_ACTION, middleClickRow, PANEL_MIDDLE_CLICK_ACTIONS));
    actionsGroup.add(middleClickRow);

    const rightClickRow = new Adw.ComboRow({
        title: 'Right-click empty panel space',
        model: Gtk.StringList.new([
            'None',
            'Open window menu',
            'Minimize window',
            'Lower window',
        ]),
    });
    signalIds.push(bindComboSetting(settings, KEY_PANEL_RIGHT_CLICK_ACTION, rightClickRow, PANEL_RIGHT_CLICK_ACTIONS));
    actionsGroup.add(rightClickRow);

    page.add(actionsGroup);

    page.connect('destroy', () => {
        for (const id of signalIds)
            settings.disconnect(id);
    });

    return page;
}
