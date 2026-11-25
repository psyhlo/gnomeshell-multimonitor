const VALID_CONTROL_ACTIONS = ['minimize', 'maximize', 'close'];

function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseControlSide(rawSide) {
    const seen = new Set();
    const result = [];

    for (const token of String(rawSide || '').split(',')) {
        const clean = token.trim().toLowerCase();
        if (!VALID_CONTROL_ACTIONS.includes(clean) || seen.has(clean))
            continue;

        seen.add(clean);
        result.push(clean);
    }

    return result;
}

/**
 * Parses GNOME's `button-layout` preference string (e.g. 'icon:minimize,maximize,close')
 * into side ('left' | 'right') and ordered window control actions.
 *
 * @param {string} layoutStr
 * @returns {{side: 'left'|'right', buttons: string[]}}
 */
export function parseButtonLayout(layoutStr) {
    const [rawLeft = '', rawRight = ''] = String(layoutStr || '').split(':');
    const left = parseControlSide(rawLeft);
    const right = parseControlSide(rawRight);

    if (right.includes('close'))
        return { side: 'right', buttons: right };

    if (left.includes('close'))
        return { side: 'left', buttons: left };

    if (right.length > 0)
        return { side: 'right', buttons: right };

    if (left.length > 0)
        return { side: 'left', buttons: left };

    return {
        side: 'right',
        buttons: ['minimize', 'maximize', 'close'],
    };
}

/**
 * Returns whether a window's maximize/tile state satisfies a configured display or hide mode.
 *
 * @param {{maximizedHorizontally?: boolean, maximizedVertically?: boolean}} winState
 * @param {string} mode
 * @returns {boolean}
 */
export function matchesWindowMode(winState, mode) {
    const maxH = Boolean(winState?.maximizedHorizontally);
    const maxV = Boolean(winState?.maximizedVertically);

    switch (mode) {
    case 'never':
        return false;
    case 'always':
        return true;
    case 'maximized':
        return maxH && maxV;
    case 'tiled':
        return (maxH || maxV) && !(maxH && maxV);
    case 'both':
        return maxH || maxV;
    default:
        return false;
    }
}

function normalizeSingleLineText(value) {
    return String(value ?? '')
        .replace(/\r?\n|\r/g, ' ')
        .trim();
}

/**
 * Formats the display string for a window title indicator given the application name,
 * window title, and configured format ('title' | 'app-title' | 'app').
 *
 * @param {string} appName
 * @param {string} windowTitle
 * @param {string} [format='title']
 * @returns {string}
 */
export function formatWindowTitleText(appName, windowTitle, format = 'title') {
    const cleanApp = normalizeSingleLineText(appName);
    const cleanTitle = normalizeSingleLineText(windowTitle);

    if (format === 'app')
        return cleanApp || cleanTitle;

    if (format === 'app-title') {
        if (cleanApp && cleanTitle && cleanApp.toLowerCase() !== cleanTitle.toLowerCase())
            return `${cleanApp} — ${cleanTitle}`;
        return cleanTitle || cleanApp;
    }

    return cleanTitle || cleanApp;
}

/**
 * Resolves the label shown when a monitor has no active matching window.
 *
 * @param {string} customText
 * @param {string} workspaceName
 * @returns {string}
 */
export function resolveDesktopLabel(customText, workspaceName) {
    const cleanCustom = normalizeSingleLineText(customText);
    if (cleanCustom)
        return cleanCustom;

    const cleanWorkspace = normalizeSingleLineText(workspaceName);
    if (cleanWorkspace)
        return cleanWorkspace;

    return 'Desktop';
}

/**
 * Determines whether the Activities button on a given monitor should be hidden.
 *
 * @param {object} params
 * @param {string} [params.mode='never']
 * @param {boolean} [params.inOverview=false]
 * @param {boolean} [params.hasMaximizedWindowOnMonitor=false]
 * @returns {boolean}
 */
export function shouldHideActivitiesButton({
    mode = 'never',
    inOverview = false,
    hasMaximizedWindowOnMonitor = false,
} = {}) {
    if (mode === 'always')
        return true;

    if (mode === 'auto')
        return !inOverview && Boolean(hasMaximizedWindowOnMonitor);

    return false;
}

/**
 * Determines whether GNOME Shell's overview should be treated as active for
 * top-bar titlebar widgets. During the hide animation `visible` stays true
 * while `visibleTarget` is already false, so `visibleTarget` is authoritative
 * whenever present.
 *
 * @param {{ visibleTarget?: boolean, visible?: boolean }|null|undefined} overview
 * @returns {boolean}
 */
export function isOverviewActive(overview) {
    if (!overview)
        return false;

    if (typeof overview.visibleTarget === 'boolean')
        return overview.visibleTarget;

    return Boolean(overview.visible);
}

/**
 * Selects the active/topmost window belonging strictly to `monitorIndex` that matches `mode`.
 * Expects `stackedWindows` sorted topmost-first.
 *
 * @param {Array<object>} stackedWindows
 * @param {number} monitorIndex
 * @param {string} mode
 * @returns {object|null}
 */
export function selectTargetWindowForMonitor(stackedWindows, monitorIndex, mode) {
    if (mode === 'never' || !Array.isArray(stackedWindows) || !Number.isInteger(monitorIndex) || monitorIndex < 0)
        return null;

    let firstMatch = null;

    for (const win of stackedWindows) {
        if (!win)
            continue;
        if (win.monitorIndex !== monitorIndex)
            continue;
        if (win.showingOnWorkspace === false)
            continue;
        if (win.minimized)
            continue;
        if (win.overrideRedirect)
            continue;
        if (win.skipTaskbar)
            continue;
        if (win.isValidType === false)
            continue;
        if (!matchesWindowMode(win, mode))
            continue;

        if (win.hasFocus === true)
            return win;

        if (!firstMatch)
            firstMatch = win;
    }

    return firstMatch;
}

/**
 * Removes a fenced CSS comment block cleanly while leaving surrounding CSS byte-for-byte intact.
 *
 * @param {string} content
 * @param {string} beginMarker
 * @param {string} endMarker
 * @returns {string}
 */
export function removeFencedCssBlock(content, beginMarker, endMarker) {
    const source = typeof content === 'string' ? content : '';
    if (!source || !beginMarker || !endMarker || !source.includes(beginMarker))
        return source;

    const pattern = new RegExp(
        `${escapeRegExp(beginMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}\\r?\\n?`,
        'g'
    );
    return source.replace(pattern, '');
}

/**
 * Inserts or updates a fenced CSS block in a GTK stylesheet without modifying user themes
 * or third-party extension blocks. Defaults to appending at the bottom so rules win CSS
 * cascade order over user theme styles, while also supporting top insertion after `@charset`.
 *
 * @param {string} content
 * @param {string} beginMarker
 * @param {string} endMarker
 * @param {string} blockBody
 * @param {{position?: 'end'|'start'}} [options]
 * @returns {string}
 */
export function upsertFencedCssBlock(
    content,
    beginMarker,
    endMarker,
    blockBody,
    { position = 'end' } = {}
) {
    const cleaned = removeFencedCssBlock(content, beginMarker, endMarker);
    const trimmedBody = String(blockBody || '').trim();
    if (!trimmedBody)
        return cleaned;

    const fencedBlock = `${beginMarker}\n${trimmedBody}\n${endMarker}`;

    if (position === 'start') {
        const startBlock = `${fencedBlock}\n`;
        const charsetMatch = cleaned.match(/^(\s*@charset\s+[^;]+;\s*\r?\n)/i);

        if (charsetMatch) {
            const prefix = charsetMatch[1];
            const rest = cleaned.slice(prefix.length);
            return `${prefix}${startBlock}${rest}`;
        }

        return `${startBlock}${cleaned}`;
    }

    if (!cleaned)
        return `${fencedBlock}\n`;

    if (cleaned.endsWith('\n'))
        return `${cleaned}${fencedBlock}\n`;

    return `${cleaned}${fencedBlock}`;
}
