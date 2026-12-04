import {
    BUILTIN_BOTH_DEFAULT_ROLES,
    ROLE_WINDOW_CONTROLS,
    TARGETS,
    ZONES,
} from './constants.js';
import {
    isDynamicAppIndicator,
    isTransientIndicatorId,
} from './indicatorId.js';

const RIGHT_EDGE_ANCHORS = new Set([
    'quickSettings',
    ROLE_WINDOW_CONTROLS,
    'uniteWindowControls',
]);

const TRAY_ANCHORS = new Set([
    'TrayIconsReloaded',
    'uniteTrayIndicator',
]);

function computeNewIndicatorInsertIndex(zoneList, canonicalId, zone) {
    if (zone !== 'right' || zoneList.length === 0 || RIGHT_EDGE_ANCHORS.has(canonicalId))
        return zoneList.length;

    let rightEdgeIndex = zoneList.length;
    for (let i = 0; i < zoneList.length; i++) {
        if (RIGHT_EDGE_ANCHORS.has(zoneList[i])) {
            rightEdgeIndex = i;
            break;
        }
    }

    if (isDynamicAppIndicator(canonicalId)) {
        let lastTrayIndex = -1;
        for (let i = 0; i < rightEdgeIndex; i++) {
            const id = zoneList[i];
            if (TRAY_ANCHORS.has(id) || isDynamicAppIndicator(id))
                lastTrayIndex = i;
        }
        return lastTrayIndex >= 0 ? lastTrayIndex + 1 : 0;
    }

    return rightEdgeIndex;
}

/**
 * Creates an empty canonical layout state.
 *
 * @returns {object}
 */
export function createEmptyLayout() {
    return {
        version: 1,
        zones: {
            left: [],
            center: [],
            right: [],
        },
        items: {},
    };
}

function isValidZone(zone) {
    return ZONES.includes(zone);
}

function isValidTarget(target) {
    return TARGETS.includes(target);
}

/**
 * Produces a clean, deduplicated deep copy of a layout structure.
 *
 * @param {object|null} rawLayout
 * @returns {object}
 */
export function normalizeLayout(rawLayout) {
    const clean = createEmptyLayout();
    if (!rawLayout || typeof rawLayout !== 'object')
        return clean;

    const rawZones = rawLayout.zones && typeof rawLayout.zones === 'object'
        ? rawLayout.zones
        : {};
    const rawItems = rawLayout.items && typeof rawLayout.items === 'object'
        ? rawLayout.items
        : {};

    const seen = new Set();

    for (const zone of ZONES) {
        const list = Array.isArray(rawZones[zone]) ? rawZones[zone] : [];
        for (const entry of list) {
            if (typeof entry !== 'string' || !entry || seen.has(entry))
                continue;

            seen.add(entry);
            clean.zones[zone].push(entry);

            const itemMeta = rawItems[entry];
            const target = isValidTarget(itemMeta?.target) ? itemMeta.target : 'primary';
            clean.items[entry] = { zone, target };
        }
    }

    for (const [id, meta] of Object.entries(rawItems)) {
        if (typeof id !== 'string' || !id || seen.has(id))
            continue;

        const zone = isValidZone(meta?.zone) ? meta.zone : 'right';
        const target = isValidTarget(meta?.target) ? meta.target : 'primary';
        seen.add(id);
        clean.zones[zone].push(id);
        clean.items[id] = { zone, target };
    }

    return clean;
}

/**
 * Safely parses serialized layout JSON into a normalized layout object.
 *
 * @param {string} jsonStr
 * @returns {object}
 */
export function parseLayoutJson(jsonStr) {
    if (!jsonStr || typeof jsonStr !== 'string')
        return createEmptyLayout();

    try {
        return normalizeLayout(JSON.parse(jsonStr));
    } catch (_e) {
        return createEmptyLayout();
    }
}

/**
 * Serializes a normalized layout object deterministically.
 *
 * @param {object} layout
 * @returns {string}
 */
export function serializeLayout(layout) {
    return JSON.stringify(normalizeLayout(layout));
}

/**
 * Reconciles saved user layout with currently discovered panel indicators.
 * Existing indicators preserve their saved zone, order, and target.
 * Newly discovered indicators are placed in their actual GNOME panel zone.
 *
 * @param {object} savedLayout
 * @param {Array<{canonicalId: string, defaultZone: string, defaultIndex?: number}>} discoveredIndicators
 * @param {string} defaultNewTarget
 * @returns {{layout: object, changed: boolean}}
 */
export function reconcileLayout(savedLayout, discoveredIndicators, defaultNewTarget = 'primary') {
    const next = normalizeLayout(savedLayout);
    const safeDefaultTarget = isValidTarget(defaultNewTarget) && defaultNewTarget !== 'hidden'
        ? defaultNewTarget
        : 'primary';

    let changed = false;

    const activeIds = new Set(
        (discoveredIndicators || [])
            .map(entry => entry?.canonicalId)
            .filter(id => typeof id === 'string' && id.length > 0)
    );

    for (const id of Object.keys(next.items)) {
        if (isTransientIndicatorId(id) && !activeIds.has(id)) {
            for (const zone of ZONES)
                next.zones[zone] = next.zones[zone].filter(entry => entry !== id);
            delete next.items[id];
            changed = true;
        }
    }

    const sorted = [...(discoveredIndicators || [])].sort((a, b) =>
        (a.defaultIndex ?? Number.MAX_SAFE_INTEGER) - (b.defaultIndex ?? Number.MAX_SAFE_INTEGER));

    for (const entry of sorted) {
        const canonicalId = entry?.canonicalId;
        if (typeof canonicalId !== 'string' || !canonicalId)
            continue;

        if (Object.prototype.hasOwnProperty.call(next.items, canonicalId))
            continue;

        const zone = isValidZone(entry.defaultZone) ? entry.defaultZone : 'right';
        const target = BUILTIN_BOTH_DEFAULT_ROLES.has(canonicalId)
            ? 'both'
            : safeDefaultTarget;

        const insertIdx = computeNewIndicatorInsertIndex(next.zones[zone], canonicalId, zone);
        next.zones[zone].splice(insertIdx, 0, canonicalId);
        next.items[canonicalId] = { zone, target };
        changed = true;
    }

    return { layout: next, changed };
}

/**
 * Moves an indicator to a target zone at an optional index (defaults to end).
 *
 * @param {object} layout
 * @param {string} canonicalId
 * @param {string} targetZone
 * @param {number} targetIndex
 * @returns {object}
 */
export function moveItemToZone(layout, canonicalId, targetZone, targetIndex = -1) {
    const next = normalizeLayout(layout);
    if (!canonicalId || !isValidZone(targetZone))
        return next;

    const existingTarget = next.items[canonicalId]?.target;

    for (const zone of ZONES)
        next.zones[zone] = next.zones[zone].filter(id => id !== canonicalId);

    const dest = next.zones[targetZone];
    if (targetIndex < 0 || targetIndex >= dest.length)
        dest.push(canonicalId);
    else
        dest.splice(targetIndex, 0, canonicalId);

    next.items[canonicalId] = {
        zone: targetZone,
        target: isValidTarget(existingTarget) ? existingTarget : 'primary',
    };

    return next;
}

/**
 * Shifts an indicator up (-1) or down (+1) within its current zone.
 *
 * @param {object} layout
 * @param {string} canonicalId
 * @param {number} delta
 * @returns {object}
 */
export function moveItemWithinZone(layout, canonicalId, delta) {
    const next = normalizeLayout(layout);
    const meta = next.items[canonicalId];
    if (!meta || !delta)
        return next;

    const list = next.zones[meta.zone];
    const currentIndex = list.indexOf(canonicalId);
    if (currentIndex < 0)
        return next;

    const targetIndex = Math.max(0, Math.min(list.length - 1, currentIndex + delta));
    if (targetIndex === currentIndex)
        return next;

    list.splice(currentIndex, 1);
    list.splice(targetIndex, 0, canonicalId);
    return next;
}

/**
 * Moves sourceId before targetId (or to the end of targetZone if targetId is omitted).
 *
 * @param {object} layout
 * @param {string} sourceId
 * @param {string|null} targetId
 * @param {string|null} targetZone
 * @returns {object}
 */
export function moveItemBefore(layout, sourceId, targetId = null, targetZone = null) {
    const next = normalizeLayout(layout);
    if (!sourceId || sourceId === targetId)
        return next;

    const previousMeta = next.items[sourceId] ?? { zone: 'right', target: 'primary' };

    let destZone = isValidZone(targetZone) ? targetZone : null;
    if (!destZone && targetId && next.items[targetId])
        destZone = next.items[targetId].zone;
    if (!destZone)
        destZone = previousMeta.zone;

    for (const zone of ZONES)
        next.zones[zone] = next.zones[zone].filter(id => id !== sourceId);

    const destList = next.zones[destZone];
    const targetIndex = targetId ? destList.indexOf(targetId) : -1;

    if (targetIndex >= 0)
        destList.splice(targetIndex, 0, sourceId);
    else
        destList.push(sourceId);

    next.items[sourceId] = {
        zone: destZone,
        target: previousMeta.target,
    };

    return next;
}

/**
 * Updates the monitor placement target for an indicator.
 *
 * @param {object} layout
 * @param {string} canonicalId
 * @param {string} target
 * @returns {object}
 */
export function setItemTarget(layout, canonicalId, target) {
    const next = normalizeLayout(layout);
    if (!canonicalId || !isValidTarget(target))
        return next;

    if (!next.items[canonicalId]) {
        next.zones.right.push(canonicalId);
        next.items[canonicalId] = { zone: 'right', target };
    } else {
        next.items[canonicalId].target = target;
    }

    return next;
}

/**
 * Removes an indicator completely from the layout state (used for cleaning up stale entries).
 *
 * @param {object} layout
 * @param {string} canonicalId
 * @returns {object}
 */
export function removeItem(layout, canonicalId) {
    const next = normalizeLayout(layout);
    if (!canonicalId)
        return next;

    for (const zone of ZONES)
        next.zones[zone] = next.zones[zone].filter(id => id !== canonicalId);

    delete next.items[canonicalId];
    return next;
}

/**
 * Removes all saved indicators whose canonical IDs are not present in `activeIds`.
 *
 * @param {object} layout
 * @param {Set<string>|string[]} activeIds
 * @returns {{layout: object, removedCount: number}}
 */
export function pruneInactiveItems(layout, activeIds) {
    const next = normalizeLayout(layout);
    const activeSet = activeIds instanceof Set ? activeIds : new Set(activeIds || []);

    let removedCount = 0;
    for (const id of Object.keys(next.items)) {
        if (!activeSet.has(id)) {
            delete next.items[id];
            removedCount++;
        }
    }

    if (removedCount > 0) {
        for (const zone of ZONES)
            next.zones[zone] = next.zones[zone].filter(id => activeSet.has(id));
    }

    return { layout: next, removedCount };
}

/**
 * Returns the ordered canonical IDs for a zone, optionally filtered by activeSet.
 *
 * @param {object} layout
 * @param {string} zone
 * @param {Set<string>|null} activeSet
 * @returns {string[]}
 */
export function getOrderedItemsForZone(layout, zone, activeSet = null) {
    if (!isValidZone(zone))
        return [];

    const list = Array.isArray(layout?.zones?.[zone]) ? layout.zones[zone] : [];
    if (!activeSet)
        return [...list];

    return list.filter(id => activeSet.has(id));
}
