function toArray(maybeList) {
    if (!maybeList)
        return [];

    if (Array.isArray(maybeList))
        return maybeList;

    try {
        return Array.from(maybeList);
    } catch (_e) {
        return [];
    }
}

/**
 * Builds stable monitor descriptors mapped by connector name (e.g. HDMI-1, DP-3).
 *
 * @param {object} layoutManager
 * @param {object|null} backend
 * @returns {Array<{index: number, connector: string, displayName: string, isPrimary: boolean, x: number, y: number, width: number, height: number}>}
 */
export function getMonitorDescriptors(layoutManager, backend = null) {
    const monitors = layoutManager?.monitors ?? [];
    const primaryIndex = layoutManager?.primaryIndex ?? -1;

    const byIndex = new Map();
    try {
        const monitorManager = backend?.get_monitor_manager?.() ?? null;
        const logicalMonitors = toArray(monitorManager?.get_logical_monitors?.());

        for (const logical of logicalMonitors) {
            const index = logical?.get_number?.();
            if (!Number.isInteger(index) || index < 0)
                continue;

            const physicals = toArray(logical?.get_monitors?.());
            const firstPhysical = physicals[0] ?? null;
            const connector = firstPhysical?.get_connector?.() ?? null;
            const displayName = firstPhysical?.get_display_name?.() ?? null;
            const isPrimary = physicals.some(m => m?.is_primary?.()) || index === primaryIndex;

            byIndex.set(index, { connector, displayName, isPrimary });
        }
    } catch (_e) {
    }

    return monitors.map((monitor, index) => {
        const logicalInfo = byIndex.get(index);
        const connector = logicalInfo?.connector || `monitor-${index}`;
        const displayName = logicalInfo?.displayName || `Monitor ${index + 1}`;
        const isPrimary = logicalInfo?.isPrimary ?? (index === primaryIndex);

        return {
            index,
            connector,
            displayName,
            isPrimary,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        };
    });
}

/**
 * Formats a concise human-readable monitor label for preferences UI.
 *
 * @param {{connector: string, displayName?: string, width?: number, height?: number}} desc
 * @returns {string}
 */
export function formatMonitorLabel(desc) {
    if (!desc)
        return 'Unknown Monitor';

    if (desc.displayName && desc.displayName !== desc.connector && !desc.displayName.startsWith('Monitor '))
        return `${desc.connector} — ${desc.displayName}`;

    if (Number.isInteger(desc.width) && Number.isInteger(desc.height))
        return `${desc.connector} (${desc.width}×${desc.height})`;

    return desc.connector;
}
