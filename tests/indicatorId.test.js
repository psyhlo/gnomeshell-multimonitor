import {
    getFriendlyDisplayName,
    isDynamicAppIndicator,
    isTransientIndicatorId,
    normalizeIndicatorId,
} from '../src/shared/indicatorId.js';

let passed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(`Assertion failed: ${message}`);
    passed++;
}

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`Assertion failed (${message}): expected ${expected}, got ${actual}`);
    passed++;
}

function testNormalizeIndicatorId() {
    assertEqual(normalizeIndicatorId(''), '', 'empty role returns empty string');
    assertEqual(normalizeIndicatorId(null), '', 'null role returns empty string');
    assertEqual(normalizeIndicatorId('dateMenu'), 'dateMenu', 'standard role unchanged');
    assertEqual(normalizeIndicatorId('quickSettings'), 'quickSettings', 'quickSettings unchanged');
    assertEqual(normalizeIndicatorId('activities'), 'activities', 'activities unchanged');

    assertEqual(
        normalizeIndicatorId('appindicator-:1.99/org/ayatana/NotificationItem/foo', {
            _indicator: { id: 'telegram-desktop' },
        }),
        'appindicator:telegram-desktop',
        'uses stable _indicator.id when present'
    );

    assertEqual(
        normalizeIndicatorId('appindicator-discord', {
            _indicator: { id: ':1.42/org/ayatana/NotificationItem/menu' },
        }),
        'appindicator:discord',
        'ignores transient _indicator.id and falls back to role suffix'
    );

    assertEqual(normalizeIndicatorId('appindicator-steam'), 'appindicator:steam', 'stable appindicator role');
    assertEqual(normalizeIndicatorId('appindicator-   '), 'appindicator:generic', 'empty appindicator suffix');
    assertEqual(
        normalizeIndicatorId('appindicator-:1.123/StatusNotifierItem'),
        'appindicator:generic',
        'D-Bus bus address falls back to generic'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org.kde.StatusNotifierItem-1234-1'),
        'appindicator:generic',
        'PID-based SNI falls back to generic'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org/ayatana/NotificationItem/TelegramDesktop/Menu'),
        'appindicator:TelegramDesktop',
        'extracts app suffix from NotificationItem path'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org/ayatana/NotificationItem/menu'),
        'appindicator:generic',
        'ignores generic menu suffix in NotificationItem path'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-legacy:flameshot:160380'),
        'appindicator:flameshot',
        'strips PID from legacy:<app>:<pid> role'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-x', {
            _indicator: { id: 'legacy:flameshot:160380' },
        }),
        'appindicator:flameshot',
        'strips PID from legacy:<app>:<pid> _indicator.id'
    );
}

function testDynamicAndTransientHelpers() {
    assert(isDynamicAppIndicator('appindicator:steam'), 'appindicator:steam is dynamic');
    assert(!isDynamicAppIndicator('dateMenu'), 'dateMenu is not dynamic');
    assert(!isDynamicAppIndicator(null), 'null is not dynamic');

    assert(!isTransientIndicatorId('dateMenu'), 'non-appindicator is not transient');
    assert(!isTransientIndicatorId('appindicator:generic'), 'generic is not transient');
    assert(!isTransientIndicatorId('appindicator:steam'), 'stable appindicator is not transient');
    assert(isTransientIndicatorId('appindicator::1.55'), 'D-Bus address suffix is transient');
    assert(isTransientIndicatorId('appindicator:org.kde.StatusNotifierItem-99-1'), 'PID SNI suffix is transient');
    assert(isTransientIndicatorId('appindicator:legacy:flameshot:160380'), 'legacy PID suffix is transient');
}

function testGetFriendlyDisplayName() {
    assertEqual(getFriendlyDisplayName('dateMenu'), 'Date & Clock', 'known dateMenu name');
    assertEqual(getFriendlyDisplayName('quickSettings'), 'Quick Settings', 'known quickSettings name');
    assertEqual(getFriendlyDisplayName('appindicator:generic'), 'AppIndicator (System Tray)', 'generic appindicator label');

    assertEqual(
        getFriendlyDisplayName('appindicator:customApp', 'appindicator-customApp', {
            _indicator: { title: 'My Custom App' },
        }),
        'My Custom App',
        'prefers non-transient _indicator.title'
    );

    assertEqual(
        getFriendlyDisplayName('appindicator:telegramDesktop', 'appindicator-telegramDesktop', {
            _indicator: { title: ':1.88/StatusNotifierItem' },
        }),
        'Telegram Desktop',
        'ignores transient title and formats camelCase identifier'
    );

    assertEqual(
        getFriendlyDisplayName('my-custom_applet@example.com'),
        'My Custom Applet',
        'strips domain and formats words'
    );
}

testNormalizeIndicatorId();
testDynamicAndTransientHelpers();
testGetFriendlyDisplayName();

print(`ALL ${passed} INDICATOR ID ASSERTIONS PASSED`);
