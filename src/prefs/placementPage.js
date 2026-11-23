import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {
    KEY_AUTOFOCUS_WINDOWS,
    KEY_DEFAULT_WINDOW_POLICY,
    KEY_DISCOVERED_STATE_JSON,
    KEY_ENABLE_MOVE_WINDOW_SHORTCUT,
    KEY_ENABLE_WINDOW_PLACEMENT,
    KEY_KEEP_DIALOGS_ON_PARENT,
    KEY_MOVE_WINDOW_OTHER_MONITOR,
    KEY_WINDOW_PLACEMENT_RULES_JSON,
    PLACEMENT_POLICIES,
    RULE_MATCH_TYPES,
} from '../shared/constants.js';
import { formatMonitorLabel } from '../shared/monitorUtils.js';
import {
    createRule,
    deleteRule,
    parsePlacementRulesJson,
    serializePlacementRules,
    setRuleTarget,
    toggleRule,
    upsertRule,
} from '../shared/placementModel.js';

const MATCH_TYPE_LABELS = {
    any: 'Any (App ID, WM_CLASS, or Title)',
    appId: 'App ID (.desktop)',
    wmClass: 'WM_CLASS',
    title: 'Window Title',
};

function parseDiscoveredState(jsonStr) {
    if (!jsonStr || typeof jsonStr !== 'string')
        return { monitors: [], openWindows: [] };

    try {
        const parsed = JSON.parse(jsonStr);
        return {
            monitors: Array.isArray(parsed?.monitors) ? parsed.monitors : [],
            openWindows: Array.isArray(parsed?.openWindows) ? parsed.openWindows : [],
        };
    } catch (_e) {
        return { monitors: [], openWindows: [] };
    }
}

function buildTargetOptions(monitors) {
    const primary = monitors.find(m => m.isPrimary);
    const options = [
        {
            value: 'primary',
            label: primary?.connector ? `Primary (${primary.connector})` : 'Primary monitor',
        },
    ];

    for (const mon of monitors) {
        if (!mon?.connector)
            continue;
        options.push({
            value: `connector:${mon.connector}`,
            label: formatMonitorLabel(mon),
        });
    }

    options.push(
        { value: 'cursor', label: 'Monitor under cursor' },
        { value: 'focused', label: 'Monitor with focused window' },
        { value: 'remember', label: 'Remember last monitor' }
    );

    return options;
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
 * Builds the Window Placement preferences page for managing global monitor
 * policies and per-application placement rules.
 *
 * @param {Gio.Settings} settings
 * @param {Adw.PreferencesWindow} window
 * @returns {Adw.PreferencesPage}
 */
export function buildPlacementPage(settings, window) {
    const page = new Adw.PreferencesPage({
        title: 'Window Placement',
        icon_name: 'focus-windows-symbolic',
    });

    const getRules = () =>
        parsePlacementRulesJson(settings.get_string(KEY_WINDOW_PLACEMENT_RULES_JSON));

    const saveRules = nextRules => {
        settings.set_string(KEY_WINDOW_PLACEMENT_RULES_JSON, serializePlacementRules(nextRules));
    };

    const getDiscovered = () =>
        parseDiscoveredState(settings.get_string(KEY_DISCOVERED_STATE_JSON));

    // --- Global Policy Group ---
    const policyGroup = new Adw.PreferencesGroup({
        title: 'Global Window Placement',
    });

    const enableRow = new Adw.SwitchRow({
        title: 'Enable smart monitor window placement',
        subtitle: 'Place newly opened windows on their assigned or policy-selected monitor',
    });
    settings.bind(KEY_ENABLE_WINDOW_PLACEMENT, enableRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    policyGroup.add(enableRow);

    const buildPolicyLabels = monitors => {
        const primary = monitors.find(m => m.isPrimary);
        const primaryText = primary?.connector
            ? `Primary monitor (${primary.connector})`
            : 'Primary monitor';

        return [
            'System default (GNOME)',
            'Monitor under cursor',
            primaryText,
            'Monitor with focused window',
            'Remember last monitor per app',
        ];
    };

    const defaultPolicyRow = new Adw.ComboRow({
        title: 'Default monitor for new windows',
        subtitle: 'Applied when a new window does not match any application rule',
        model: Gtk.StringList.new(buildPolicyLabels(getDiscovered().monitors)),
    });
    let syncingPolicy = false;
    const syncDefaultPolicyRow = () => {
        syncingPolicy = true;
        try {
            const cur = settings.get_string(KEY_DEFAULT_WINDOW_POLICY);
            const idx = Math.max(0, PLACEMENT_POLICIES.indexOf(cur));
            if (defaultPolicyRow.selected !== idx)
                defaultPolicyRow.selected = idx;
        } finally {
            syncingPolicy = false;
        }
    };
    syncDefaultPolicyRow();
    defaultPolicyRow.connect('notify::selected', widget => {
        if (syncingPolicy)
            return;
        const nextVal = PLACEMENT_POLICIES[widget.selected] ?? 'system';
        if (settings.get_string(KEY_DEFAULT_WINDOW_POLICY) !== nextVal)
            settings.set_string(KEY_DEFAULT_WINDOW_POLICY, nextVal);
    });
    policyGroup.add(defaultPolicyRow);

    const transientRow = new Adw.SwitchRow({
        title: 'Keep child dialogs on parent monitor',
        subtitle: 'Leave transient popups and file dialogs on their parent window monitor',
    });
    settings.bind(KEY_KEEP_DIALOGS_ON_PARENT, transientRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    policyGroup.add(transientRow);

    const autofocusRow = new Adw.SwitchRow({
        title: 'Auto-focus windows demanding attention',
        subtitle: 'Focus newly requesting windows directly instead of showing Window is ready notifications',
    });
    settings.bind(KEY_AUTOFOCUS_WINDOWS, autofocusRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    policyGroup.add(autofocusRow);

    const shortcutRow = new Adw.SwitchRow({ use_markup: false });
    shortcutRow.title = 'Shortcut: Move active window to other monitor';
    const syncShortcutSubtitle = () => {
        const accels = settings.get_strv(KEY_MOVE_WINDOW_OTHER_MONITOR) || [];
        const accel = accels[0] || '<Super><Shift>m';
        shortcutRow.subtitle = `Press ${accel} to send the focused window to the next screen`;
    };
    syncShortcutSubtitle();
    settings.bind(KEY_ENABLE_MOVE_WINDOW_SHORTCUT, shortcutRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    policyGroup.add(shortcutRow);

    page.add(policyGroup);

    // --- Dialog Helpers ---
    const openRuleEditorDialog = (existingRule = null) => {
        const monitors = getDiscovered().monitors;
        const options = buildTargetOptions(monitors);
        const dialog = new Adw.Dialog({
            title: existingRule ? 'Edit Application Rule' : 'Add Custom Rule',
            content_width: 480,
            content_height: 440,
        });

        const toolbarView = new Adw.ToolbarView();
        const header = new Adw.HeaderBar({
            show_end_title_buttons: false,
            show_start_title_buttons: false,
        });

        const cancelBtn = new Gtk.Button({ label: 'Cancel' });
        cancelBtn.connect('clicked', () => dialog.close());
        header.pack_start(cancelBtn);

        const saveBtn = new Gtk.Button({
            label: 'Save',
            css_classes: ['suggested-action'],
        });
        header.pack_end(saveBtn);
        toolbarView.add_top_bar(header);

        const prefPage = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup();

        const labelEntry = new Adw.EntryRow({
            title: 'Rule Name',
            text: existingRule?.label ?? '',
        });
        group.add(labelEntry);

        const patternEntry = new Adw.EntryRow({
            title: 'Match Pattern (e.g. yamagi-quake2)',
            text: existingRule?.pattern ?? '',
        });
        group.add(patternEntry);

        const matchCombo = new Adw.ComboRow({
            title: 'Match Field',
            model: Gtk.StringList.new(RULE_MATCH_TYPES.map(t => MATCH_TYPE_LABELS[t])),
            selected: Math.max(0, RULE_MATCH_TYPES.indexOf(existingRule?.matchType ?? 'any')),
        });
        group.add(matchCombo);

        const ruleOptions = [...options];
        if (existingRule?.target && !ruleOptions.some(o => o.value === existingRule.target)) {
            ruleOptions.push({
                value: existingRule.target,
                label: `${existingRule.target} (disconnected)`,
            });
        }
        const targetCombo = new Adw.ComboRow({
            title: 'Target Monitor',
            model: Gtk.StringList.new(ruleOptions.map(o => o.label)),
            selected: Math.max(0, ruleOptions.findIndex(o => o.value === (existingRule?.target ?? 'primary'))),
        });
        group.add(targetCombo);

        const enforceRow = new Adw.SpinRow({
            title: 'Launch enforcement window (ms)',
            subtitle: 'Keeps fullscreen games on target monitor if they reposition right after start',
            numeric: true,
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 5000,
                step_increment: 100,
                page_increment: 500,
                value: existingRule?.enforceMs ?? 1200,
            }),
        });
        group.add(enforceRow);

        const updateSaveSensitivity = () => {
            saveBtn.sensitive = patternEntry.text.trim().length > 0;
        };
        patternEntry.connect('changed', updateSaveSensitivity);
        updateSaveSensitivity();

        saveBtn.connect('clicked', () => {
            const pattern = patternEntry.text.trim();
            if (!pattern)
                return;

            const matchType = RULE_MATCH_TYPES[matchCombo.selected] ?? 'any';
            const target = ruleOptions[targetCombo.selected]?.value ?? 'primary';
            const nextRule = createRule({
                id: existingRule?.id ?? null,
                enabled: existingRule ? existingRule.enabled : true,
                label: labelEntry.text.trim() || pattern,
                matchType,
                pattern,
                target,
                enforceMs: Math.round(enforceRow.value),
            });

            if (nextRule)
                saveRules(upsertRule(getRules(), nextRule));

            dialog.close();
        });

        prefPage.add(group);
        toolbarView.set_content(prefPage);
        dialog.set_child(toolbarView);
        dialog.present(window);
    };

    const openWindowPickerDialog = () => {
        const openWindows = getDiscovered().openWindows;
        const dialog = new Adw.Dialog({
            title: 'Pick from Open Windows',
            content_width: 520,
            content_height: 460,
        });

        const toolbarView = new Adw.ToolbarView();
        const header = new Adw.HeaderBar();
        toolbarView.add_top_bar(header);

        const scrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
        });
        const listBox = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });

        if (openWindows.length === 0) {
            listBox.append(new Adw.ActionRow({
                title: 'No open application windows detected',
                subtitle: 'Make sure Multi-Monitor Suite is enabled and at least one window is open',
                sensitive: false,
                use_markup: false,
            }));
        } else {
            for (const win of openWindows) {
                const rawPattern = win.appId
                    ? win.appId.replace(/\.desktop$/i, '')
                    : (win.wmClass || win.wmClassInstance || win.title);
                const displayTitle = win.appName || win.wmClass || win.title || rawPattern;
                const details = [
                    win.title && win.title !== displayTitle ? win.title : null,
                    `Monitor: ${win.monitorConnector}`,
                    win.wmClass ? `WM_CLASS: ${win.wmClass}` : null,
                    win.appId ? `App ID: ${win.appId}` : null,
                ].filter(Boolean).join(' • ');

                const row = new Adw.ActionRow({
                    activatable: true,
                    use_markup: false,
                });
                row.title = displayTitle;
                row.subtitle = details;
                row.add_suffix(new Gtk.Image({ icon_name: 'list-add-symbolic' }));
                row.connect('activated', () => {
                    if (rawPattern) {
                        const rule = createRule({
                            label: displayTitle,
                            matchType: 'any',
                            pattern: rawPattern,
                            target: 'primary',
                            enforceMs: win.isFullscreen ? 1500 : 1200,
                        });
                        if (rule)
                            saveRules(upsertRule(getRules(), rule));
                    }
                    dialog.close();
                });
                listBox.append(row);
            }
        }

        scrolled.set_child(listBox);
        toolbarView.set_content(scrolled);
        dialog.set_child(toolbarView);
        dialog.present(window);
    };

    const openAppBrowserDialog = () => {
        const apps = Gio.AppInfo.get_all()
            .filter(app => app.should_show())
            .sort((a, b) => (a.get_display_name() || '').localeCompare(b.get_display_name() || ''));

        const dialog = new Adw.Dialog({
            title: 'Pick Installed Application',
            content_width: 520,
            content_height: 520,
        });

        const toolbarView = new Adw.ToolbarView();
        const header = new Adw.HeaderBar();
        toolbarView.add_top_bar(header);

        const contentBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });

        const searchEntry = new Gtk.SearchEntry({
            placeholder_text: 'Search applications (e.g. Yamagi Quake II)...',
            hexpand: true,
        });
        contentBox.append(searchEntry);

        const scrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
        });
        const listBox = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
        });

        const populate = query => {
            let child = listBox.get_row_at_index(0);
            while (child) {
                listBox.remove(child);
                child = listBox.get_row_at_index(0);
            }

            const q = query.trim().toLowerCase();
            const matches = q
                ? apps.filter(app => {
                    const name = (app.get_display_name() || '').toLowerCase();
                    const id = (app.get_id() || '').toLowerCase();
                    return name.includes(q) || id.includes(q);
                })
                : apps;

            if (matches.length === 0) {
                listBox.append(new Adw.ActionRow({
                    title: 'No matching applications',
                    sensitive: false,
                    use_markup: false,
                }));
                return;
            }

            for (const app of matches.slice(0, 80)) {
                const appId = app.get_id() || '';
                const name = app.get_display_name() || appId;
                const row = new Adw.ActionRow({
                    activatable: true,
                    use_markup: false,
                });
                row.title = name;
                row.subtitle = appId;
                row.add_suffix(new Gtk.Image({ icon_name: 'list-add-symbolic' }));
                row.connect('activated', () => {
                    const pattern = appId.replace(/\.desktop$/i, '') || name;
                    const rule = createRule({
                        label: name,
                        matchType: 'any',
                        pattern,
                        target: 'primary',
                    });
                    if (rule)
                        saveRules(upsertRule(getRules(), rule));
                    dialog.close();
                });
                listBox.append(row);
            }
        };

        searchEntry.connect('search-changed', () => populate(searchEntry.text));
        populate('');

        scrolled.set_child(listBox);
        contentBox.append(scrolled);
        toolbarView.set_content(contentBox);
        dialog.set_child(toolbarView);
        dialog.present(window);
    };

    // --- Add Rule Actions Group ---
    const addGroup = new Adw.PreferencesGroup({
        title: 'Add Application Rule',
    });

    const pickWinRow = new Adw.ActionRow({
        title: 'Pick from currently open windows',
        subtitle: 'Create a rule from any running application window',
    });
    const pickWinBtn = new Gtk.Button({
        label: 'Pick Window',
        valign: Gtk.Align.CENTER,
    });
    pickWinBtn.connect('clicked', openWindowPickerDialog);
    pickWinRow.add_suffix(pickWinBtn);
    addGroup.add(pickWinRow);

    const pickAppRow = new Adw.ActionRow({
        title: 'Pick from installed applications',
        subtitle: 'Browse desktop apps such as Yamagi Quake II, Steam, or browsers',
    });
    const pickAppBtn = new Gtk.Button({
        label: 'Browse Apps',
        valign: Gtk.Align.CENTER,
    });
    pickAppBtn.connect('clicked', openAppBrowserDialog);
    pickAppRow.add_suffix(pickAppBtn);
    addGroup.add(pickAppRow);

    const customRuleRow = new Adw.ActionRow({
        title: 'Add custom rule',
        subtitle: 'Match by App ID, WM_CLASS, or window title pattern',
    });
    const customRuleBtn = new Gtk.Button({
        label: 'Add Custom',
        valign: Gtk.Align.CENTER,
    });
    customRuleBtn.connect('clicked', () => openRuleEditorDialog(null));
    customRuleRow.add_suffix(customRuleBtn);
    addGroup.add(customRuleRow);

    page.add(addGroup);

    // --- Rules List Group ---
    const rulesGroup = new Adw.PreferencesGroup({
        title: 'Application Rules',
        description: 'Rules are checked top to bottom. Matching applications launch onto their assigned monitor.',
    });
    const trackedRuleRows = [];
    page.add(rulesGroup);

    const rebuildRules = () => {
        clearGroupRows(rulesGroup, trackedRuleRows);

        const { monitors } = getDiscovered();
        const rules = getRules();
        const baseOptions = buildTargetOptions(monitors);

        if (rules.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No application rules configured yet',
                subtitle: 'Use Browse Apps, Pick Window, or Add Custom above to pin an app to a monitor',
                sensitive: false,
                use_markup: false,
            });
            rulesGroup.add(emptyRow);
            trackedRuleRows.push(emptyRow);
            return;
        }

        for (const rule of rules) {
            const row = new Adw.ActionRow({ use_markup: false });
            row.title = rule.label;
            row.subtitle = `${MATCH_TYPE_LABELS[rule.matchType] ?? rule.matchType}: ${rule.pattern}`;

            const options = [...baseOptions];
            if (!options.some(o => o.value === rule.target)) {
                const labelSuffix = rule.target.startsWith('connector:')
                    ? `${rule.target.slice('connector:'.length)} (disconnected)`
                    : rule.target;
                options.push({ value: rule.target, label: labelSuffix });
            }

            const suffixBox = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 6,
                valign: Gtk.Align.CENTER,
            });

            const selectedIdx = Math.max(0, options.findIndex(o => o.value === rule.target));
            const targetDropdown = new Gtk.DropDown({
                model: Gtk.StringList.new(options.map(o => o.label)),
                selected: selectedIdx,
                valign: Gtk.Align.CENTER,
            });
            let initializing = true;
            targetDropdown.connect('notify::selected', widget => {
                if (initializing)
                    return;
                const nextTarget = options[widget.selected]?.value;
                if (nextTarget && nextTarget !== rule.target)
                    saveRules(setRuleTarget(getRules(), rule.id, nextTarget));
            });
            initializing = false;
            suffixBox.append(targetDropdown);

            const enableSwitch = new Gtk.Switch({
                active: rule.enabled,
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Enable or disable this rule',
            });
            enableSwitch.connect('notify::active', widget => {
                if (widget.active !== rule.enabled)
                    saveRules(toggleRule(getRules(), rule.id, widget.active));
            });
            suffixBox.append(enableSwitch);

            const editBtn = new Gtk.Button({
                icon_name: 'document-edit-symbolic',
                css_classes: ['flat'],
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Edit rule',
            });
            editBtn.connect('clicked', () => openRuleEditorDialog(rule));
            suffixBox.append(editBtn);

            const delBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                css_classes: ['flat'],
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Delete rule',
            });
            delBtn.connect('clicked', () => saveRules(deleteRule(getRules(), rule.id)));
            suffixBox.append(delBtn);

            row.add_suffix(suffixBox);
            rulesGroup.add(row);
            trackedRuleRows.push(row);
        }
    };

    const refreshFromDiscovered = () => {
        syncingPolicy = true;
        try {
            defaultPolicyRow.model = Gtk.StringList.new(buildPolicyLabels(getDiscovered().monitors));
        } finally {
            syncingPolicy = false;
        }
        syncDefaultPolicyRow();
        rebuildRules();
    };

    const signalIds = [
        settings.connect(`changed::${KEY_WINDOW_PLACEMENT_RULES_JSON}`, rebuildRules),
        settings.connect(`changed::${KEY_DISCOVERED_STATE_JSON}`, refreshFromDiscovered),
        settings.connect(`changed::${KEY_DEFAULT_WINDOW_POLICY}`, syncDefaultPolicyRow),
        settings.connect(`changed::${KEY_MOVE_WINDOW_OTHER_MONITOR}`, syncShortcutSubtitle),
    ];

    page.connect('destroy', () => {
        for (const id of signalIds)
            settings.disconnect(id);
    });

    rebuildRules();
    return page;
}
