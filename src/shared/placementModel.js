import {
    RULE_MATCH_TYPES,
    RULE_TARGETS,
} from './constants.js';

let _ruleSeq = 0;

function isValidMatchType(matchType) {
    return RULE_MATCH_TYPES.includes(matchType);
}

function isValidRuleTarget(target) {
    if (RULE_TARGETS.includes(target))
        return true;

    return typeof target === 'string' && target.startsWith('connector:') && target.length > 'connector:'.length;
}

function stripDesktopSuffix(value) {
    return String(value ?? '').replace(/\.desktop$/i, '');
}

function makeRuleId(matchType, pattern) {
    const slug = String(pattern ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32);

    _ruleSeq += 1;
    return `${matchType}:${slug || 'rule'}-${Date.now().toString(36)}-${_ruleSeq.toString(36)}`;
}

function normalizeRule(raw) {
    if (!raw || typeof raw !== 'object')
        return null;

    const pattern = typeof raw.pattern === 'string' ? raw.pattern.trim() : '';
    if (!pattern)
        return null;

    const matchType = isValidMatchType(raw.matchType) ? raw.matchType : 'any';
    const target = isValidRuleTarget(raw.target) ? raw.target : 'primary';
    const label = typeof raw.label === 'string' && raw.label.trim()
        ? raw.label.trim()
        : pattern;
    const enabled = raw.enabled !== false;
    const enforceMs = Number.isFinite(raw.enforceMs)
        ? Math.max(0, Math.min(5000, Math.round(raw.enforceMs)))
        : 1200;
    const id = typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : makeRuleId(matchType, pattern);

    return {
        id,
        enabled,
        label,
        matchType,
        pattern,
        target,
        enforceMs,
    };
}

/**
 * Parses and normalizes placement rules from GSettings JSON string.
 *
 * @param {string} jsonStr
 * @returns {Array<object>}
 */
export function parsePlacementRulesJson(jsonStr) {
    if (!jsonStr || typeof jsonStr !== 'string')
        return [];

    try {
        const parsed = JSON.parse(jsonStr);
        if (!Array.isArray(parsed))
            return [];

        const seenIds = new Set();
        const result = [];

        parsed.forEach((raw, idx) => {
            const rule = normalizeRule(raw);
            if (!rule)
                return;

            let uniqueId = rule.id;
            if (seenIds.has(uniqueId))
                uniqueId = `${rule.id}-${idx}`;

            seenIds.add(uniqueId);
            result.push({ ...rule, id: uniqueId });
        });

        return result;
    } catch (_e) {
        return [];
    }
}

/**
 * Serializes placement rules deterministically.
 *
 * @param {Array<object>} rules
 * @returns {string}
 */
export function serializePlacementRules(rules) {
    const normalized = [];
    const seenIds = new Set();

    for (const raw of Array.isArray(rules) ? rules : []) {
        const rule = normalizeRule(raw);
        if (!rule || seenIds.has(rule.id))
            continue;

        seenIds.add(rule.id);
        normalized.push(rule);
    }

    return JSON.stringify(normalized);
}

/**
 * Creates a normalized placement rule object.
 *
 * @param {object} params
 * @returns {object|null}
 */
export function createRule({
    label = '',
    matchType = 'any',
    pattern = '',
    target = 'primary',
    enabled = true,
    enforceMs = 1200,
    id = null,
} = {}) {
    return normalizeRule({
        id,
        label,
        matchType,
        pattern,
        target,
        enabled,
        enforceMs,
    });
}

/**
 * Inserts a new rule or replaces an existing rule matching by `id`.
 *
 * @param {Array<object>} rules
 * @param {object} rule
 * @returns {Array<object>}
 */
export function upsertRule(rules, rule) {
    const normalized = normalizeRule(rule);
    const list = Array.isArray(rules) ? rules.map(r => ({ ...r })) : [];
    if (!normalized)
        return list;

    const index = list.findIndex(r => r.id === normalized.id);
    if (index >= 0)
        list[index] = normalized;
    else
        list.push(normalized);

    return list;
}

/**
 * Deletes a rule by ID.
 *
 * @param {Array<object>} rules
 * @param {string} ruleId
 * @returns {Array<object>}
 */
export function deleteRule(rules, ruleId) {
    return (Array.isArray(rules) ? rules : [])
        .filter(r => r.id !== ruleId)
        .map(r => ({ ...r }));
}

/**
 * Enables or disables a rule by ID.
 *
 * @param {Array<object>} rules
 * @param {string} ruleId
 * @param {boolean} enabled
 * @returns {Array<object>}
 */
export function toggleRule(rules, ruleId, enabled) {
    return (Array.isArray(rules) ? rules : []).map(r =>
        r.id === ruleId ? { ...r, enabled: Boolean(enabled) } : { ...r }
    );
}

/**
 * Updates the target monitor of a rule by ID.
 *
 * @param {Array<object>} rules
 * @param {string} ruleId
 * @param {string} target
 * @returns {Array<object>}
 */
export function setRuleTarget(rules, ruleId, target) {
    if (!isValidRuleTarget(target))
        return Array.isArray(rules) ? rules.map(r => ({ ...r })) : [];

    return (Array.isArray(rules) ? rules : []).map(r =>
        r.id === ruleId ? { ...r, target } : { ...r }
    );
}

/**
 * Derives a stable lowercase application key for remembering last monitor per app.
 *
 * @param {object} windowInfo
 * @returns {string}
 */
export function getStableAppKey(windowInfo) {
    if (!windowInfo || typeof windowInfo !== 'object')
        return '';

    const candidates = [
        stripDesktopSuffix(windowInfo.appId),
        stripDesktopSuffix(windowInfo.gtkAppId),
        windowInfo.sandboxedAppId,
        windowInfo.wmClass,
        windowInfo.wmClassInstance,
    ];

    for (const candidate of candidates) {
        const clean = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
        if (clean)
            return clean;
    }

    return '';
}

function matchesAppIdValue(fieldValue, needle, needleNoDesktop) {
    if (!fieldValue || typeof fieldValue !== 'string')
        return false;

    const clean = fieldValue.trim().toLowerCase();
    if (!clean)
        return false;

    const cleanNoDesktop = stripDesktopSuffix(clean);
    return (
        clean === needle ||
        cleanNoDesktop === needleNoDesktop ||
        clean.includes(needle) ||
        cleanNoDesktop.includes(needleNoDesktop)
    );
}

function matchesSubstringValue(fieldValue, needle) {
    if (!fieldValue || typeof fieldValue !== 'string')
        return false;

    return fieldValue.toLowerCase().includes(needle);
}

/**
 * Returns the first enabled rule matching `windowInfo`, or `null`.
 *
 * @param {object} windowInfo
 * @param {Array<object>} rules
 * @returns {object|null}
 */
export function matchWindowRule(windowInfo, rules) {
    if (!windowInfo || !Array.isArray(rules))
        return null;

    for (const rule of rules) {
        if (!rule || rule.enabled === false)
            continue;

        const pattern = typeof rule.pattern === 'string' ? rule.pattern.trim() : '';
        if (!pattern)
            continue;

        const needle = pattern.toLowerCase();
        const needleNoDesktop = stripDesktopSuffix(needle);

        let matched = false;
        switch (rule.matchType) {
        case 'appId':
            matched =
                matchesAppIdValue(windowInfo.appId, needle, needleNoDesktop) ||
                matchesAppIdValue(windowInfo.gtkAppId, needle, needleNoDesktop) ||
                matchesAppIdValue(windowInfo.sandboxedAppId, needle, needleNoDesktop);
            break;

        case 'wmClass':
            matched =
                matchesSubstringValue(windowInfo.wmClass, needle) ||
                matchesSubstringValue(windowInfo.wmClassInstance, needle);
            break;

        case 'title':
            matched = matchesSubstringValue(windowInfo.title, needle);
            break;

        case 'any':
        default:
            matched =
                matchesAppIdValue(windowInfo.appId, needle, needleNoDesktop) ||
                matchesAppIdValue(windowInfo.gtkAppId, needle, needleNoDesktop) ||
                matchesAppIdValue(windowInfo.sandboxedAppId, needle, needleNoDesktop) ||
                matchesSubstringValue(windowInfo.wmClass, needle) ||
                matchesSubstringValue(windowInfo.wmClassInstance, needle) ||
                matchesSubstringValue(windowInfo.title, needle);
            break;
        }

        if (matched)
            return rule;
    }

    return null;
}

/**
 * Resolves a rule target or global policy into a concrete monitor index, or -1 if no move should occur.
 *
 * @param {object} params
 * @returns {number}
 */
export function resolveTargetMonitorIndex({
    target,
    monitors,
    cursorMonitorIndex = -1,
    focusedMonitorIndex = -1,
    rememberedConnector = null,
}) {
    if (!Array.isArray(monitors) || monitors.length === 0 || !target || target === 'system')
        return -1;

    const primaryIndex = monitors.findIndex(m => m.isPrimary);
    const fallbackPrimary = primaryIndex >= 0 ? primaryIndex : 0;
    const isValidIndex = idx => Number.isInteger(idx) && idx >= 0 && idx < monitors.length;

    if (target === 'primary')
        return fallbackPrimary;

    if (target === 'cursor')
        return isValidIndex(cursorMonitorIndex) ? cursorMonitorIndex : -1;

    if (target === 'focused')
        return isValidIndex(focusedMonitorIndex) ? focusedMonitorIndex : -1;

    if (target === 'remember') {
        if (!rememberedConnector)
            return -1;

        const idx = monitors.findIndex(m => m.connector === rememberedConnector);
        return idx >= 0 ? idx : -1;
    }

    if (typeof target === 'string' && target.startsWith('connector:')) {
        const connector = target.slice('connector:'.length);
        const idx = monitors.findIndex(m => m.connector === connector);
        return idx >= 0 ? idx : fallbackPrimary;
    }

    return -1;
}

/**
 * Parses remembered `{ appKey: connector }` JSON safely.
 *
 * @param {string} jsonStr
 * @returns {Record<string, string>}
 */
export function parseRememberedMonitorsJson(jsonStr) {
    if (!jsonStr || typeof jsonStr !== 'string')
        return {};

    try {
        const parsed = JSON.parse(jsonStr);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return {};

        const clean = {};
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof k === 'string' && k && typeof v === 'string' && v)
                clean[k] = v;
        }
        return clean;
    } catch (_e) {
        return {};
    }
}

/**
 * Updates the remembered monitor map with LRU eviction capped at `maxEntries`.
 *
 * @param {Record<string, string>} map
 * @param {string} appKey
 * @param {string} connector
 * @param {number} maxEntries
 * @returns {Record<string, string>}
 */
export function updateRememberedMonitor(map, appKey, connector, maxEntries = 100) {
    const next = { ...(map && typeof map === 'object' ? map : {}) };
    if (!appKey || !connector)
        return next;

    if (Object.prototype.hasOwnProperty.call(next, appKey))
        delete next[appKey];

    next[appKey] = connector;

    const keys = Object.keys(next);
    const limit = Math.max(1, maxEntries);
    while (keys.length > limit) {
        const oldest = keys.shift();
        delete next[oldest];
    }

    return next;
}

/**
 * Computes a centered frame position inside `workArea`, clamping so the top-left
 * titlebar never falls outside the target monitor's work area.
 *
 * @param {{x: number, y: number, width: number, height: number}} frameRect
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @returns {{x: number, y: number}}
 */
export function computeCenteredFramePosition(frameRect, workArea) {
    if (!frameRect || !workArea)
        return { x: 0, y: 0 };

    const rawX = workArea.x + Math.round((workArea.width - frameRect.width) / 2);
    const rawY = workArea.y + Math.round((workArea.height - frameRect.height) / 2);

    const maxX = frameRect.width <= workArea.width
        ? workArea.x + workArea.width - frameRect.width
        : workArea.x;
    const maxY = frameRect.height <= workArea.height
        ? workArea.y + workArea.height - frameRect.height
        : workArea.y;

    return {
        x: Math.max(workArea.x, Math.min(maxX, rawX)),
        y: Math.max(workArea.y, Math.min(maxY, rawY)),
    };
}

/**
 * Returns whether a dialog, transient popup, or small secondary window opened
 * stuck at the top-left corner of `workArea` and should be recentered.
 *
 * @param {object} params
 * @param {{x: number, y: number, width: number, height: number}} params.frameRect
 * @param {{x: number, y: number, width: number, height: number}} params.workArea
 * @param {boolean} [params.isMaximized=false]
 * @param {boolean} [params.isFullscreen=false]
 * @param {boolean} [params.isDialogOrTransient=false]
 * @param {boolean} [params.isSmallSecondaryWindow=false]
 * @param {number} [params.cornerTolerancePx=8]
 * @returns {boolean}
 */
export function shouldRecenterCornerDialog({
    frameRect,
    workArea,
    isMaximized = false,
    isFullscreen = false,
    isDialogOrTransient = false,
    isSmallSecondaryWindow = false,
    cornerTolerancePx = 8,
} = {}) {
    if (!frameRect || !workArea || isMaximized || isFullscreen)
        return false;

    if (!isDialogOrTransient && !isSmallSecondaryWindow)
        return false;

    if (frameRect.width <= 0 || frameRect.height <= 0 || workArea.width <= 0 || workArea.height <= 0)
        return false;

    if (frameRect.width > workArea.width * 0.75 || frameRect.height > workArea.height * 0.75)
        return false;

    return Math.abs(frameRect.x - workArea.x) <= cornerTolerancePx &&
        Math.abs(frameRect.y - workArea.y) <= cornerTolerancePx;
}

