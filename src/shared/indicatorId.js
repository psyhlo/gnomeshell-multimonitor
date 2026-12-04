import { KNOWN_DISPLAY_NAMES } from './constants.js';

const TRANSIENT_SNI_PATTERNS = [
    /^:\d+\.\d+(?:[@/]|$)/i,
    /^org\.(?:kde|freedesktop)\.StatusNotifierItem-\d+-\d+(?:[@/]|$)/i,
    /^org\/ayatana\/NotificationItem(?:[@/]|$)/i,
];

const PID_SNI_PATTERN = /^org\.(?:kde|freedesktop)\.StatusNotifierItem-\d+-\d+/i;
const LEGACY_PID_PATTERN = /^legacy:([^:]+):\d+$/i;

function hasTransientPattern(value) {
    return TRANSIENT_SNI_PATTERNS.some(pattern => pattern.test(value));
}

function extractNotificationItemSuffix(value) {
    const match = value.match(/NotificationItem\/([^/]+)(?:\/|$)/i);
    if (!match || !match[1])
        return null;

    const candidate = match[1].trim();
    if (!candidate || /^\d+$/.test(candidate) || /^menu$/i.test(candidate))
        return null;

    return candidate;
}

function formatIdentifierWords(raw) {
    if (!raw)
        return '';

    const withoutDomain = raw.includes('@') ? raw.split('@')[0] : raw;
    const spaced = withoutDomain
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[-_./]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!spaced)
        return raw;

    return spaced
        .split(' ')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

/**
 * Normalizes a runtime statusArea role into a stable canonical ID so transient
 * PIDs or D-Bus addresses never pollute persisted indicator layout config.
 *
 * @param {string} runtimeRole
 * @param {object|null} indicator
 * @returns {string}
 */
export function normalizeIndicatorId(runtimeRole, indicator = null) {
    const role = typeof runtimeRole === 'string' ? runtimeRole.trim() : '';
    if (!role)
        return '';

    const propId = typeof indicator?._indicator?.id === 'string'
        ? indicator._indicator.id.trim()
        : '';

    const legacyPropMatch = propId.match(LEGACY_PID_PATTERN);
    if (legacyPropMatch)
        return `appindicator:${legacyPropMatch[1].trim()}`;

    if (propId && !PID_SNI_PATTERN.test(propId) && !hasTransientPattern(propId))
        return `appindicator:${propId}`;

    if (role.startsWith('appindicator-')) {
        const stripped = role.slice('appindicator-'.length).trim();
        if (!stripped)
            return 'appindicator:generic';

        const legacyRoleMatch = stripped.match(LEGACY_PID_PATTERN);
        if (legacyRoleMatch)
            return `appindicator:${legacyRoleMatch[1].trim()}`;

        if (hasTransientPattern(stripped)) {
            const suffix = extractNotificationItemSuffix(stripped);
            return suffix ? `appindicator:${suffix}` : 'appindicator:generic';
        }

        return `appindicator:${stripped}`;
    }

    return role;
}

/**
 * Returns whether a canonical indicator ID represents a dynamic AppIndicator item.
 *
 * @param {string} canonicalId
 * @returns {boolean}
 */
export function isDynamicAppIndicator(canonicalId) {
    return typeof canonicalId === 'string' && canonicalId.startsWith('appindicator:');
}

/**
 * Returns whether a canonical indicator ID still contains transient PID or D-Bus bus data.
 *
 * @param {string} canonicalId
 * @returns {boolean}
 */
export function isTransientIndicatorId(canonicalId) {
    if (!isDynamicAppIndicator(canonicalId))
        return false;

    const suffix = canonicalId.slice('appindicator:'.length).trim();
    if (!suffix || suffix === 'generic')
        return false;

    return PID_SNI_PATTERN.test(suffix) || LEGACY_PID_PATTERN.test(suffix) || hasTransientPattern(suffix);
}

/**
 * Produces a clean human-readable display name for an indicator row.
 *
 * @param {string} canonicalId
 * @param {string} runtimeRole
 * @param {object|null} indicator
 * @returns {string}
 */
export function getFriendlyDisplayName(canonicalId, runtimeRole = canonicalId, indicator = null) {
    if (KNOWN_DISPLAY_NAMES[canonicalId])
        return KNOWN_DISPLAY_NAMES[canonicalId];

    if (KNOWN_DISPLAY_NAMES[runtimeRole])
        return KNOWN_DISPLAY_NAMES[runtimeRole];

    if (canonicalId === 'appindicator:generic')
        return 'AppIndicator (System Tray)';

    if (isDynamicAppIndicator(canonicalId)) {
        const title = typeof indicator?._indicator?.title === 'string'
            ? indicator._indicator.title.trim()
            : '';

        if (title && !hasTransientPattern(title))
            return title;

        const namePart = canonicalId.slice('appindicator:'.length);
        return formatIdentifierWords(namePart) || 'AppIndicator';
    }

    return formatIdentifierWords(canonicalId || runtimeRole);
}
