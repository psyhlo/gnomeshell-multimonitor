import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    BUILTIN_ROLES,
    KEY_DEFAULT_NEW_TARGET,
    KEY_DISCOVERED_STATE_JSON,
    KEY_INDICATOR_LAYOUT_JSON,
    KEY_LAYOUT_RESET_NONCE,
    KEY_MANAGE_PRIMARY_LAYOUT,
    ZONES,
} from '../shared/constants.js';
import {
    getFriendlyDisplayName,
    isDynamicAppIndicator,
    normalizeIndicatorId,
} from '../shared/indicatorId.js';
import {
    createEmptyLayout,
    parseLayoutJson,
    reconcileLayout,
    serializeLayout,
} from '../shared/layoutModel.js';
import { SecondaryActivitiesButton } from '../panels/activitiesButton.js';
import { MirroredIndicatorButton } from './indicatorMirror.js';

const RECONCILE_DEBOUNCE_MS = 150;
const STARTUP_FALLBACK_MS = 3000;

function getBoxNameForPanelZone(zone) {
    switch (zone) {
    case 'center':
        return '_centerBox';
    case 'right':
        return '_rightBox';
    case 'left':
    default:
        return '_leftBox';
    }
}

function getIndicatorContainer(indicator) {
    if (!indicator)
        return null;

    return indicator.container ?? indicator;
}

/**
 * Non-destructive, event-driven layout manager across primary and secondary panels.
 * Snapshots exact original indicator locations on startup and restores them on disable().
 */
export class LayoutManager {
    constructor(settings, panelManager, statePublisher = null) {
        this._settings = settings;
        this._panelManager = panelManager;
        this._statePublisher = statePublisher;

        this._originalSnapshots = new Map();
        this._transferred = new Map();
        this._mirrors = new Map();
        this._roleToCanonical = new Map();
        this._perMonitorFactories = new Map();

        this._enabled = false;
        this._isReconciling = false;
        this._ignoreLayoutSettingChange = false;
        this._reconcileTimeoutId = 0;
        this._waitingForStartup = false;
        this._startupFallbackId = 0;
        this._postReorderIdleId = 0;
        this._managePrimary = true;
        this._defaultNewTarget = 'primary';
        this._cachedLayoutJson = null;
        this._cachedLayout = null;
        this._lastResetNonce = 0;
    }

    _getSavedLayout() {
        const rawJson = this._settings.get_string(KEY_INDICATOR_LAYOUT_JSON);
        if (this._cachedLayout && rawJson === this._cachedLayoutJson)
            return this._cachedLayout;

        this._cachedLayoutJson = rawJson;
        this._cachedLayout = parseLayoutJson(rawJson);
        return this._cachedLayout;
    }

    _invalidateLayoutCache() {
        this._cachedLayoutJson = null;
        this._cachedLayout = null;
    }

    enable({ deferInitialReconcile = false } = {}) {
        if (this._enabled)
            return;

        this._enabled = true;
        this._lastResetNonce = this._settings.get_int(KEY_LAYOUT_RESET_NONCE);
        this._managePrimary = this._settings.get_boolean(KEY_MANAGE_PRIMARY_LAYOUT);
        this._defaultNewTarget = this._settings.get_string(KEY_DEFAULT_NEW_TARGET);
        this._invalidateLayoutCache();

        this._panelManager.setLifecycleCallbacks({
            onBeforePanelDestroy: panel => this.evacuatePanel(panel),
            onPanelsChanged: () => this.scheduleReconcile(),
        });

        for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]) {
            box?.connectObject(
                'child-added', () => {
                    if (!this._isReconciling)
                        this.scheduleReconcile();
                },
                'child-removed', () => {
                    if (!this._isReconciling)
                        this.scheduleReconcile();
                },
                this
            );
        }

        Main.extensionManager.connectObject(
            'extension-state-changed', () => this.scheduleReconcile(),
            this
        );

        Main.sessionMode.connectObject(
            'updated', () => this.scheduleReconcile(),
            this
        );

        this._settings.connectObject(
            `changed::${KEY_INDICATOR_LAYOUT_JSON}`, () => {
                this._invalidateLayoutCache();
                if (!this._ignoreLayoutSettingChange)
                    this.reconcile();
            },
            `changed::${KEY_MANAGE_PRIMARY_LAYOUT}`, () => {
                this._managePrimary = this._settings.get_boolean(KEY_MANAGE_PRIMARY_LAYOUT);
                this.reconcile();
            },
            `changed::${KEY_DEFAULT_NEW_TARGET}`, () => {
                this._defaultNewTarget = this._settings.get_string(KEY_DEFAULT_NEW_TARGET);
                this.reconcile();
            },
            `changed::${KEY_LAYOUT_RESET_NONCE}`, () => {
                const nonce = this._settings.get_int(KEY_LAYOUT_RESET_NONCE);
                if (nonce !== this._lastResetNonce) {
                    this._lastResetNonce = nonce;
                    this.restoreOriginalLayout();
                }
            },
            this
        );

        if (!deferInitialReconcile)
            this.startInitialReconcile();
    }

    /**
     * Starts the initial panel reconciliation, deferring until GNOME Shell's startup
     * completes so all extensions finish mounting their indicators in a single pass.
     */
    startInitialReconcile() {
        if (!this._enabled)
            return;

        if (Main.layoutManager?._startingUp) {
            if (this._waitingForStartup)
                return;

            this._waitingForStartup = true;
            Main.layoutManager.connectObject(
                'startup-complete', () => this._onShellStartupComplete(),
                this
            );

            if (!this._startupFallbackId) {
                this._startupFallbackId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    STARTUP_FALLBACK_MS,
                    () => {
                        this._startupFallbackId = 0;
                        this._onShellStartupComplete();
                        return GLib.SOURCE_REMOVE;
                    }
                );
            }
            return;
        }

        this.reconcile();
    }

    _onShellStartupComplete() {
        if (this._startupFallbackId) {
            GLib.source_remove(this._startupFallbackId);
            this._startupFallbackId = 0;
        }

        Main.layoutManager?.disconnectObject(this);

        if (!this._waitingForStartup)
            return;

        this._waitingForStartup = false;
        if (this._enabled)
            this.scheduleReconcile();
    }

    scheduleReconcile() {
        if (!this._enabled || this._waitingForStartup || this._reconcileTimeoutId)
            return;

        this._reconcileTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            RECONCILE_DEBOUNCE_MS,
            () => {
                this._reconcileTimeoutId = 0;
                if (this._enabled)
                    this.reconcile();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _captureSnapshots() {
        const statusArea = Main.panel.statusArea || {};
        const containerToRole = new Map();
        for (const [role, indicator] of Object.entries(statusArea)) {
            if (!indicator)
                continue;
            const container = getIndicatorContainer(indicator);
            if (container)
                containerToRole.set(container, role);
        }

        const zoneBoxes = [
            ['left', Main.panel._leftBox],
            ['center', Main.panel._centerBox],
            ['right', Main.panel._rightBox],
        ];

        for (const [zone, box] of zoneBoxes) {
            if (!box)
                continue;

            const children = box.get_children?.() ?? [];
            children.forEach((child, index) => {
                const role = containerToRole.get(child);
                if (!role || this._transferred.has(role))
                    return;

                if (!this._originalSnapshots.has(role)) {
                    this._originalSnapshots.set(role, {
                        zone,
                        index,
                        hiddenByUs: false,
                    });
                }
            });
        }
    }

    _discoverIndicators() {
        const statusArea = Main.panel.statusArea || {};
        const discoveredMap = new Map();
        const canonicalToRoles = new Map();

        this._roleToCanonical.clear();

        for (const [role, indicator] of Object.entries(statusArea)) {
            if (!indicator)
                continue;

            const container = getIndicatorContainer(indicator);
            if (!container)
                continue;

            const snap = this._originalSnapshots.get(role);
            if (!snap && !this._transferred.has(role))
                continue;

            const canonicalId = normalizeIndicatorId(role, indicator);
            if (!canonicalId)
                continue;

            this._roleToCanonical.set(role, canonicalId);

            if (!canonicalToRoles.has(canonicalId))
                canonicalToRoles.set(canonicalId, []);
            canonicalToRoles.get(canonicalId).push(role);

            const existing = discoveredMap.get(canonicalId);
            const visible = indicator.visible !== false && container.visible !== false;

            if (!existing) {
                discoveredMap.set(canonicalId, {
                    canonicalId,
                    displayName: getFriendlyDisplayName(canonicalId, role, indicator),
                    runtimeRoles: [role],
                    defaultZone: snap?.zone ?? 'right',
                    defaultIndex: snap?.index ?? 0,
                    isBuiltin: BUILTIN_ROLES.has(role),
                    isDynamic: isDynamicAppIndicator(canonicalId),
                    visible,
                });
            } else {
                existing.runtimeRoles.push(role);
                existing.visible = existing.visible || visible;
            }
        }

        return {
            discoveredList: Array.from(discoveredMap.values()),
            canonicalToRoles,
        };
    }

    _publishDiscoveredState(discoveredList) {
        const indicatorsObj = {};
        for (const entry of discoveredList) {
            indicatorsObj[entry.canonicalId] = {
                canonicalId: entry.canonicalId,
                displayName: entry.displayName,
                runtimeRoles: entry.runtimeRoles,
                defaultZone: entry.defaultZone,
                isBuiltin: entry.isBuiltin,
                isDynamic: entry.isDynamic,
                visible: entry.visible,
            };
        }

        const monitors = this._panelManager.getMonitorDescriptors();
        if (this._statePublisher) {
            this._statePublisher.setMonitorsAndIndicators(monitors, indicatorsObj);
            return;
        }

        const payload = JSON.stringify({
            monitors,
            indicators: indicatorsObj,
        });

        if (this._settings.get_string(KEY_DISCOVERED_STATE_JSON) !== payload)
            this._settings.set_string(KEY_DISCOVERED_STATE_JSON, payload);
    }

    _returnTransferredRole(role) {
        const record = this._transferred.get(role);
        if (!record)
            return;

        this._transferred.delete(role);

        const indicator = Main.panel.statusArea?.[role];
        const container = getIndicatorContainer(indicator) ?? record.container;
        if (!container)
            return;

        const snap = this._originalSnapshots.get(role);
        const fallbackZone = snap?.zone ?? 'right';
        const targetBox = Main.panel[getBoxNameForPanelZone(fallbackZone)];

        try {
            const parent = container.get_parent?.();
            if (parent && parent !== targetBox)
                parent.remove_child(container);
            if (targetBox && !targetBox.contains(container))
                targetBox.add_child(container);
        } catch (_e) {
        }
    }

    _transferRoleToPanel(role, panel, zone) {
        const indicator = Main.panel.statusArea?.[role];
        const container = getIndicatorContainer(indicator);
        if (!indicator || !container || !panel)
            return;

        const targetBox = panel.getBox(zone);
        if (!targetBox)
            return;

        const snap = this._originalSnapshots.get(role);
        if (snap?.hiddenByUs) {
            snap.hiddenByUs = false;
            container.show();
        }

        const existing = this._transferred.get(role);
        if (existing && existing.panel === panel && existing.zone === zone && targetBox.contains(container))
            return;

        try {
            const parent = container.get_parent?.();
            if (parent && parent !== targetBox)
                parent.remove_child(container);
            if (!targetBox.contains(container))
                targetBox.add_child(container);

            this._transferred.set(role, { panel, zone, container });
        } catch (_e) {
        }
    }

    _reorderBoxChildren(box, desiredContainers) {
        if (!box || desiredContainers.length === 0)
            return false;

        const current = box.get_children?.() ?? [];
        const desiredSet = new Set(desiredContainers);
        const currentManaged = current.filter(child => desiredSet.has(child));

        const alreadyOrdered =
            currentManaged.length === desiredContainers.length &&
            currentManaged.every((child, idx) => child === desiredContainers[idx]);

        if (alreadyOrdered)
            return false;

        const unmanaged = current.filter(child => !desiredSet.has(child));
        const finalOrder = [...desiredContainers, ...unmanaged];
        let moved = false;

        for (let i = 0; i < finalOrder.length; i++) {
            const child = finalOrder[i];
            try {
                if (child.get_parent?.() !== box)
                    continue;

                const currentAtIndex = typeof box.get_child_at_index === 'function'
                    ? box.get_child_at_index(i)
                    : current[i];

                if (currentAtIndex !== child) {
                    box.set_child_at_index(child, i);
                    moved = true;
                }
            } catch (_e) {
            }
        }

        if (moved) {
            box.queue_relayout?.();
            box.get_parent?.()?.queue_relayout?.();
        }

        return moved;
    }

    _schedulePostReorderRelayout() {
        if (!this._enabled || this._postReorderIdleId)
            return;

        this._postReorderIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._postReorderIdleId = 0;
            if (!this._enabled)
                return GLib.SOURCE_REMOVE;

            try {
                Main.panel?._leftBox?.queue_relayout?.();
                Main.panel?._centerBox?.queue_relayout?.();
                Main.panel?._rightBox?.queue_relayout?.();
                Main.panel?.queue_relayout?.();
            } catch (_e) {
            }

            return GLib.SOURCE_REMOVE;
        });
    }

    _applyPrimaryPanel(layout, canonicalToRoles, secondaryPanels) {
        const managePrimary = this._managePrimary;
        const hasSecondary = secondaryPanels.length > 0;

        for (const role of Array.from(this._transferred.keys())) {
            if (!Main.panel.statusArea?.[role]) {
                this._transferred.delete(role);
                continue;
            }
            const canonicalId = this._roleToCanonical.get(role);
            const target = layout.items[canonicalId]?.target ?? 'primary';
            if (!hasSecondary || target !== 'secondary')
                this._returnTransferredRole(role);
        }

        for (const [role, snap] of this._originalSnapshots.entries()) {
            if (this._transferred.has(role))
                continue;

            const indicator = Main.panel.statusArea?.[role];
            const container = getIndicatorContainer(indicator);
            if (!indicator || !container)
                continue;

            const canonicalId = this._roleToCanonical.get(role) ?? normalizeIndicatorId(role, indicator);
            const item = layout.items[canonicalId];
            const target = item?.target ?? 'primary';

            if (target === 'hidden') {
                if (!snap.hiddenByUs) {
                    snap.hiddenByUs = true;
                    container.hide();
                }
            } else if (snap.hiddenByUs) {
                snap.hiddenByUs = false;
                container.show();
            }

            if (target === 'secondary' && hasSecondary)
                continue;

            const desiredZone = managePrimary ? (item?.zone ?? snap.zone) : snap.zone;
            const targetBox = Main.panel[getBoxNameForPanelZone(desiredZone)];
            if (!targetBox)
                continue;

            const parent = container.get_parent?.();
            if (parent !== targetBox) {
                parent?.remove_child(container);
                targetBox.add_child(container);
            }
        }

        let anyReordered = false;

        if (managePrimary) {
            for (const zone of ZONES) {
                const box = Main.panel[getBoxNameForPanelZone(zone)];
                const orderedContainers = [];
                for (const canonicalId of layout.zones[zone] ?? []) {
                    const target = layout.items[canonicalId]?.target ?? 'primary';
                    if (target === 'secondary' && hasSecondary)
                        continue;

                    for (const role of canonicalToRoles.get(canonicalId) ?? []) {
                        if (this._transferred.has(role))
                            continue;
                        const container = getIndicatorContainer(Main.panel.statusArea?.[role]);
                        if (container && container.get_parent?.() === box)
                            orderedContainers.push(container);
                    }
                }
                if (this._reorderBoxChildren(box, orderedContainers))
                    anyReordered = true;
            }
        } else {
            anyReordered = this._restorePrimaryOrderBySnapshots();
        }

        if (anyReordered)
            this._schedulePostReorderRelayout();
    }

    _restorePrimaryOrderBySnapshots() {
        let anyReordered = false;
        for (const zone of ZONES) {
            const box = Main.panel[getBoxNameForPanelZone(zone)];
            if (!box)
                continue;

            const entries = [];
            for (const [role, snap] of this._originalSnapshots.entries()) {
                if (snap.zone !== zone || this._transferred.has(role))
                    continue;
                const container = getIndicatorContainer(Main.panel.statusArea?.[role]);
                if (container && container.get_parent?.() === box)
                    entries.push({ container, index: snap.index });
            }

            entries.sort((a, b) => a.index - b.index);
            if (this._reorderBoxChildren(box, entries.map(e => e.container)))
                anyReordered = true;
        }
        return anyReordered;
    }

    registerPerMonitorFactory(role, factoryFn) {
        if (role && typeof factoryFn === 'function')
            this._perMonitorFactories.set(role, factoryFn);
    }

    /**
     * Returns whether a canonical indicator role is currently configured as hidden.
     *
     * @param {string} canonicalId
     * @returns {boolean}
     */
    isCanonicalHidden(canonicalId) {
        return this._getSavedLayout().items?.[canonicalId]?.target === 'hidden';
    }

    /**
     * Returns the mirrored/per-monitor container actor on a secondary panel for a role.
     *
     * @param {string} connector
     * @param {string} role
     * @returns {Clutter.Actor|null}
     */
    getSecondaryActorForRole(connector, role) {
        const actor = this._mirrors.get(`${connector}::${role}`) ?? null;
        return getIndicatorContainer(actor);
    }

    unregisterPerMonitorFactory(role) {
        if (!role)
            return;

        this._perMonitorFactories.delete(role);
        const suffix = `::${role}`;
        for (const key of Array.from(this._mirrors.keys())) {
            if (key.endsWith(suffix))
                this._destroyMirrorKey(key);
        }
    }

    _ensureMirror(panel, zone, runtimeRole, sourceIndicator) {
        const key = `${panel.connector}::${runtimeRole}`;
        let actor = this._mirrors.get(key) ?? null;

        if (!actor) {
            const customFactory = this._perMonitorFactories.get(runtimeRole);
            if (customFactory)
                actor = customFactory(panel);
            else if (runtimeRole === 'activities')
                actor = new SecondaryActivitiesButton();
            else
                actor = new MirroredIndicatorButton(runtimeRole, sourceIndicator);

            if (!actor)
                return null;

            actor.connect('destroy', () => {
                if (this._mirrors.get(key) === actor)
                    this._mirrors.delete(key);
            });
            this._mirrors.set(key, actor);
        }

        const container = getIndicatorContainer(actor);
        const targetBox = panel.getBox(zone);
        if (container && targetBox) {
            const parent = container.get_parent?.();
            if (parent !== targetBox) {
                parent?.remove_child(container);
                targetBox.add_child(container);
            }
        }

        return container;
    }

    _destroyMirrorKey(key) {
        const actor = this._mirrors.get(key);
        if (!actor)
            return;

        this._mirrors.delete(key);
        try {
            const container = getIndicatorContainer(actor);
            container?.get_parent?.()?.remove_child(container);
            actor.destroy();
        } catch (_e) {
        }
    }

    _applySecondaryPanels(layout, canonicalToRoles, secondaryPanels) {
        if (secondaryPanels.length === 0) {
            for (const key of Array.from(this._mirrors.keys()))
                this._destroyMirrorKey(key);
            return;
        }

        const desiredMirrorKeys = new Set();
        const boxOrders = new Map();

        for (const panel of secondaryPanels) {
            boxOrders.set(panel, { left: [], center: [], right: [] });
        }

        for (const zone of ZONES) {
            for (const canonicalId of layout.zones[zone] ?? []) {
                const target = layout.items[canonicalId]?.target ?? 'primary';
                if (target !== 'secondary' && target !== 'both')
                    continue;

                const roles = canonicalToRoles.get(canonicalId) ?? [];
                for (const role of roles) {
                    const sourceIndicator = Main.panel.statusArea?.[role];
                    const sourceContainer = getIndicatorContainer(sourceIndicator);
                    if (!sourceIndicator || !sourceContainer)
                        continue;

                    secondaryPanels.forEach((panel, panelIdx) => {
                        if (target === 'secondary' && panelIdx === 0) {
                            this._transferRoleToPanel(role, panel, zone);
                            boxOrders.get(panel)[zone].push(sourceContainer);
                        } else {
                            const mirrorKey = `${panel.connector}::${role}`;
                            desiredMirrorKeys.add(mirrorKey);
                            const mirrorContainer = this._ensureMirror(panel, zone, role, sourceIndicator);
                            if (mirrorContainer)
                                boxOrders.get(panel)[zone].push(mirrorContainer);
                        }
                    });
                }
            }
        }

        for (const key of Array.from(this._mirrors.keys())) {
            if (!desiredMirrorKeys.has(key))
                this._destroyMirrorKey(key);
        }

        for (const panel of secondaryPanels) {
            const perZone = boxOrders.get(panel);
            for (const zone of ZONES)
                this._reorderBoxChildren(panel.getBox(zone), perZone[zone]);
        }
    }

    reconcile() {
        if (!this._enabled || this._isReconciling)
            return;

        this._isReconciling = true;
        try {
            this._captureSnapshots();
            const { discoveredList, canonicalToRoles } = this._discoverIndicators();
            this._publishDiscoveredState(discoveredList);

            const savedLayout = this._getSavedLayout();
            const { layout, changed } = reconcileLayout(savedLayout, discoveredList, this._defaultNewTarget);

            if (changed) {
                const serialized = serializeLayout(layout);
                this._cachedLayoutJson = serialized;
                this._cachedLayout = layout;
                this._ignoreLayoutSettingChange = true;
                try {
                    this._settings.set_string(KEY_INDICATOR_LAYOUT_JSON, serialized);
                } finally {
                    this._ignoreLayoutSettingChange = false;
                }
            }

            const secondaryPanels = this._panelManager.getPanels();
            this._applyPrimaryPanel(layout, canonicalToRoles, secondaryPanels);
            this._applySecondaryPanels(layout, canonicalToRoles, secondaryPanels);
        } finally {
            this._isReconciling = false;
        }
    }

    /**
     * Evacuates transferred indicators and mirrors right before a secondary panel is destroyed.
     *
     * @param {object} panel
     */
    evacuatePanel(panel) {
        if (!panel)
            return;

        const wasReconciling = this._isReconciling;
        this._isReconciling = true;
        try {
            for (const [role, record] of Array.from(this._transferred.entries())) {
                if (record.panel === panel)
                    this._returnTransferredRole(role);
            }

            const prefix = `${panel.connector}::`;
            for (const key of Array.from(this._mirrors.keys())) {
                if (key.startsWith(prefix))
                    this._destroyMirrorKey(key);
            }
        } finally {
            this._isReconciling = wasReconciling;
        }
    }

    _restoreAllToSnapshots() {
        const wasReconciling = this._isReconciling;
        this._isReconciling = true;
        try {
            for (const key of Array.from(this._mirrors.keys()))
                this._destroyMirrorKey(key);

            for (const role of Array.from(this._transferred.keys()))
                this._returnTransferredRole(role);

            for (const [role, snap] of this._originalSnapshots.entries()) {
                const indicator = Main.panel.statusArea?.[role];
                const container = getIndicatorContainer(indicator);
                if (!container)
                    continue;

                if (snap.hiddenByUs) {
                    snap.hiddenByUs = false;
                    container.show();
                }

                const targetBox = Main.panel[getBoxNameForPanelZone(snap.zone)];
                const parent = container.get_parent?.();
                if (targetBox && parent !== targetBox) {
                    parent?.remove_child(container);
                    targetBox.add_child(container);
                }
            }

            this._restorePrimaryOrderBySnapshots();
        } finally {
            this._isReconciling = wasReconciling;
        }
    }

    /**
     * Clears user layout overrides and restores the exact original GNOME panel order.
     */
    restoreOriginalLayout() {
        this._restoreAllToSnapshots();
        this._invalidateLayoutCache();

        this._ignoreLayoutSettingChange = true;
        try {
            this._settings.set_string(
                KEY_INDICATOR_LAYOUT_JSON,
                serializeLayout(createEmptyLayout())
            );
        } finally {
            this._ignoreLayoutSettingChange = false;
        }

        this.reconcile();
    }

    destroy() {
        if (!this._enabled)
            return;

        this._enabled = false;
        this._waitingForStartup = false;

        if (this._startupFallbackId) {
            GLib.source_remove(this._startupFallbackId);
            this._startupFallbackId = 0;
        }

        if (this._postReorderIdleId) {
            GLib.source_remove(this._postReorderIdleId);
            this._postReorderIdleId = 0;
        }

        if (this._reconcileTimeoutId) {
            GLib.source_remove(this._reconcileTimeoutId);
            this._reconcileTimeoutId = 0;
        }

        for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            box?.disconnectObject(this);

        Main.layoutManager?.disconnectObject(this);
        Main.extensionManager?.disconnectObject(this);
        Main.sessionMode?.disconnectObject(this);
        this._settings?.disconnectObject(this);

        this._restoreAllToSnapshots();

        this._invalidateLayoutCache();
        this._originalSnapshots.clear();
        this._transferred.clear();
        this._mirrors.clear();
        this._roleToCanonical.clear();
        this._perMonitorFactories.clear();
        this._panelManager.setLifecycleCallbacks({});
        this._statePublisher = null;
        this._panelManager = null;
        this._settings = null;
    }
}
