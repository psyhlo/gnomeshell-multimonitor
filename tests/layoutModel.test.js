import { KEY_DISCOVERED_STATE_JSON } from '../src/shared/constants.js';
import {
    getFriendlyDisplayName,
    isDynamicAppIndicator,
    isTransientIndicatorId,
    normalizeIndicatorId,
} from '../src/shared/indicatorId.js';
import {
    createEmptyLayout,
    getOrderedItemsForZone,
    moveItemBefore,
    moveItemToZone,
    moveItemWithinZone,
    parseLayoutJson,
    pruneInactiveItems,
    reconcileLayout,
    removeItem,
    serializeLayout,
    setItemTarget,
} from '../src/shared/layoutModel.js';
import {
    formatMonitorLabel,
    getMonitorDescriptors,
} from '../src/shared/monitorUtils.js';
import { computePanelBoxAllocation } from '../src/shared/panelAllocation.js';
import { RuntimeStatePublisher } from '../src/shared/runtimeStatePublisher.js';

let passed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(`Assertion failed: ${message}`);
    passed++;
}

function assertEqual(actual, expected, message) {
    const actualJson = JSON.stringify(actual);
    const expectedJson = JSON.stringify(expected);
    if (actualJson !== expectedJson)
        throw new Error(`Assertion failed (${message}): expected ${expectedJson}, got ${actualJson}`);
    passed++;
}

function testNormalizeIndicatorId() {
    assertEqual(normalizeIndicatorId('activities'), 'activities', 'builtin activities');
    assertEqual(normalizeIndicatorId('dateMenu'), 'dateMenu', 'builtin dateMenu');
    assertEqual(normalizeIndicatorId('quickSettings'), 'quickSettings', 'builtin quickSettings');
    assertEqual(normalizeIndicatorId('keyboard'), 'keyboard', 'builtin keyboard');
    assertEqual(normalizeIndicatorId('vitalsMenu'), 'vitalsMenu', '3rd party vitalsMenu');
    assertEqual(
        normalizeIndicatorId('simple-weather@romanlefler.com'),
        'simple-weather@romanlefler.com',
        '3rd party uuid role'
    );

    assertEqual(
        normalizeIndicatorId('appindicator-org.kde.StatusNotifierItem-5704-1'),
        'appindicator:generic',
        'PID-bearing SNI collapses to generic'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-:1.42/org/ayatana/NotificationItem/discord'),
        'appindicator:discord',
        'ayatana path extracts stable app suffix'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-:1.42/org/ayatana/NotificationItem'),
        'appindicator:generic',
        'ayatana path without app suffix collapses to generic'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org.kde.StatusNotifierItem-5704-1', {
            _indicator: { id: 'steam' },
        }),
        'appindicator:steam',
        'stable _indicator.id overrides transient role'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org.kde.StatusNotifierItem-5704-1', {
            _indicator: { id: 'org.kde.StatusNotifierItem-5704-1' },
        }),
        'appindicator:generic',
        'PID-bearing _indicator.id falls back to generic'
    );

    assertEqual(
        normalizeIndicatorId('appindicator-org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem'),
        'appindicator:generic',
        'freedesktop PID-bearing SNI collapses to generic'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-org.freedesktop.StatusNotifierItem-123933-1@/StatusNotifierItem', {
            _indicator: { id: 'Antigravity_status_icon_1' },
        }),
        'appindicator:Antigravity_status_icon_1',
        'stable _indicator.id overrides freedesktop transient role'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-:1.63@/org/ayatana/NotificationItem/attack_shark_battery'),
        'appindicator:attack_shark_battery',
        'at-separated ayatana bus path extracts app suffix'
    );
    assertEqual(
        normalizeIndicatorId('appindicator-:1.86@/StatusNotifierItem'),
        'appindicator:generic',
        'at-separated bare bus path collapses to generic'
    );

    assert(isDynamicAppIndicator('appindicator:steam'), 'isDynamicAppIndicator true');
    assert(!isDynamicAppIndicator('vitalsMenu'), 'isDynamicAppIndicator false');

    assert(
        isTransientIndicatorId('appindicator:org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem'),
        'freedesktop transient id detected'
    );
    assert(
        isTransientIndicatorId('appindicator:org.kde.StatusNotifierItem-5704-1'),
        'kde transient id detected'
    );
    assert(
        isTransientIndicatorId('appindicator::1.63@/StatusNotifierItem'),
        'dbus bus transient id detected'
    );
    assert(!isTransientIndicatorId('appindicator:generic'), 'generic appindicator is not transient');
    assert(!isTransientIndicatorId('appindicator:steam'), 'stable appindicator is not transient');
    assert(!isTransientIndicatorId('vitalsMenu'), 'non-appindicator is not transient');
}

function testReconcilePreservesRealDefaultZones() {
    const discovered = [
        { canonicalId: 'uniteAppMenu', defaultZone: 'left', defaultIndex: 1 },
        { canonicalId: 'activities', defaultZone: 'left', defaultIndex: 0 },
        { canonicalId: 'dateMenu', defaultZone: 'center', defaultIndex: 0 },
        { canonicalId: 'quickSettings', defaultZone: 'right', defaultIndex: 1 },
        { canonicalId: 'vitalsMenu', defaultZone: 'right', defaultIndex: 0 },
    ];

    const { layout, changed } = reconcileLayout(createEmptyLayout(), discovered, 'primary');
    assert(changed === true, 'initial reconcile marks changed');

    assertEqual(
        layout.zones.left,
        ['activities', 'uniteAppMenu'],
        'left indicators keep real left zone and original index order'
    );
    assertEqual(
        layout.zones.center,
        ['dateMenu'],
        'center indicators keep real center zone'
    );
    assertEqual(
        layout.zones.right,
        ['vitalsMenu', 'quickSettings'],
        'right indicators keep real right zone and original index order'
    );

    assertEqual(layout.items.activities.target, 'both', 'activities defaults to both');
    assertEqual(layout.items.dateMenu.target, 'both', 'dateMenu defaults to both');
    assertEqual(layout.items.quickSettings.target, 'both', 'quickSettings defaults to both');
    assertEqual(layout.items.uniteAppMenu.target, 'primary', '3rd party defaults to primary');
    assertEqual(layout.items.vitalsMenu.target, 'primary', '3rd party defaults to primary');

    const second = reconcileLayout(layout, discovered, 'both');
    assert(second.changed === false, 'repeat reconcile is idempotent');

    // User customizes uniteAppMenu to center + both, and vitalsMenu temporarily disappears
    let customized = moveItemToZone(layout, 'uniteAppMenu', 'center');
    customized = setItemTarget(customized, 'uniteAppMenu', 'both');

    const partialDiscovered = discovered.filter(d => d.canonicalId !== 'vitalsMenu');
    partialDiscovered.push({ canonicalId: 'lockkeys', defaultZone: 'right', defaultIndex: 2 });

    const third = reconcileLayout(customized, partialDiscovered, 'both');
    assert(third.changed === true, 'new indicator marks changed');
    assertEqual(third.layout.items.uniteAppMenu, { zone: 'center', target: 'both' }, 'user override preserved');
    assert(
        third.layout.zones.right.includes('vitalsMenu'),
        'temporarily absent indicator retained without data loss'
    );
    assertEqual(third.layout.items.lockkeys, { zone: 'right', target: 'both' }, 'new indicator respects defaultNewTarget=both');
}

function testLayoutMutationsAndRoundTrip() {
    let layout = createEmptyLayout();
    layout = reconcileLayout(layout, [
        { canonicalId: 'activities', defaultZone: 'left', defaultIndex: 0 },
        { canonicalId: 'uniteAppMenu', defaultZone: 'left', defaultIndex: 1 },
        { canonicalId: 'dateMenu', defaultZone: 'center', defaultIndex: 0 },
        { canonicalId: 'vitalsMenu', defaultZone: 'right', defaultIndex: 0 },
        { canonicalId: 'quickSettings', defaultZone: 'right', defaultIndex: 1 },
    ]).layout;

    // Move within zone with clamping
    layout = moveItemWithinZone(layout, 'activities', -1);
    assertEqual(layout.zones.left, ['activities', 'uniteAppMenu'], 'clamped at start');
    layout = moveItemWithinZone(layout, 'activities', 1);
    assertEqual(layout.zones.left, ['uniteAppMenu', 'activities'], 'moved down within zone');
    layout = moveItemWithinZone(layout, 'activities', 1);
    assertEqual(layout.zones.left, ['uniteAppMenu', 'activities'], 'clamped at end');

    // Move across zones via moveItemBefore
    layout = moveItemBefore(layout, 'vitalsMenu', 'activities', 'left');
    assertEqual(layout.zones.left, ['uniteAppMenu', 'vitalsMenu', 'activities'], 'moved vitals before activities in left');
    assertEqual(layout.zones.right, ['quickSettings'], 'removed from right without duplicates');
    assertEqual(layout.items.vitalsMenu.zone, 'left', 'item zone metadata updated');

    // Drop at end of empty or populated zone
    layout = moveItemBefore(layout, 'dateMenu', null, 'right');
    assertEqual(layout.zones.center, [], 'center emptied cleanly');
    assertEqual(layout.zones.right, ['quickSettings', 'dateMenu'], 'appended at end of right');

    // Target updates & filtering
    layout = setItemTarget(layout, 'vitalsMenu', 'hidden');
    assertEqual(layout.items.vitalsMenu.target, 'hidden', 'target updated to hidden');
    assertEqual(
        getOrderedItemsForZone(layout, 'left', new Set(['activities', 'vitalsMenu'])),
        ['vitalsMenu', 'activities'],
        'getOrderedItemsForZone respects activeSet'
    );

    // JSON round-trip & malformed deduplication
    const roundTripped = parseLayoutJson(serializeLayout(layout));
    assertEqual(roundTripped, layout, 'JSON round-trip preserves exact layout');

    const malformed = parseLayoutJson(JSON.stringify({
        zones: { left: ['a', 'a', 'b'], center: ['a'], right: [] },
        items: { a: { zone: 'center', target: 'invalid' }, c: { zone: 'right', target: 'secondary' } },
    }));
    assertEqual(malformed.zones.left, ['a', 'b'], 'duplicate ids stripped across zones');
    assertEqual(malformed.zones.center, [], 'duplicate removed from center');
    assertEqual(malformed.zones.right, ['c'], 'orphan item in items placed in its zone');
    assertEqual(malformed.items.a, { zone: 'left', target: 'primary' }, 'invalid target sanitized to primary');
    assertEqual(parseLayoutJson('not-json{'), createEmptyLayout(), 'invalid JSON falls back cleanly');

    const removed = removeItem(layout, 'vitalsMenu');
    assert(!removed.zones.left.includes('vitalsMenu') && !removed.items.vitalsMenu, 'removeItem cleans zones and items');
}

function testFriendlyNames() {
    assertEqual(getFriendlyDisplayName('activities'), 'Activities', 'known builtin name');
    assertEqual(getFriendlyDisplayName('vitalsMenu'), 'Vitals System Monitor', 'known extension name');
    assertEqual(getFriendlyDisplayName('appindicator:generic'), 'AppIndicator (System Tray)', 'generic appindicator');
    assertEqual(
        getFriendlyDisplayName('appindicator:discord'),
        'Discord',
        'named appindicator formatted'
    );
    assertEqual(
        getFriendlyDisplayName('appindicator:telegram', 'appindicator-telegram', {
            _indicator: { title: 'Telegram Desktop' },
        }),
        'Telegram Desktop',
        'uses indicator title when valid'
    );
    assertEqual(
        getFriendlyDisplayName('my-cool-extension@author.dev'),
        'My Cool Extension',
        'generic uuid formatted cleanly'
    );
}

function testMonitorDescriptors() {
    const fakeLayoutManager = {
        primaryIndex: 1,
        monitors: [
            { x: 0, y: 0, width: 2560, height: 1440 },
            { x: 2560, y: 0, width: 2560, height: 1440 },
        ],
    };
    const fakeBackend = {
        get_monitor_manager() {
            return {
                get_logical_monitors() {
                    return [
                        {
                            get_number: () => 0,
                            get_monitors: () => [{
                                get_connector: () => 'DP-3',
                                get_display_name: () => 'Dell 27',
                                is_primary: () => false,
                            }],
                        },
                        {
                            get_number: () => 1,
                            get_monitors: () => [{
                                get_connector: () => 'HDMI-1',
                                get_display_name: () => 'LG UltraGear',
                                is_primary: () => true,
                            }],
                        },
                    ];
                },
            };
        },
    };

    const descs = getMonitorDescriptors(fakeLayoutManager, fakeBackend);
    assertEqual(descs.length, 2, 'returns 2 monitors');
    assertEqual(descs[0].connector, 'DP-3', 'secondary connector');
    assertEqual(descs[0].isPrimary, false, 'secondary flag');
    assertEqual(descs[1].connector, 'HDMI-1', 'primary connector');
    assertEqual(descs[1].isPrimary, true, 'primary flag');
    assertEqual(formatMonitorLabel(descs[1]), 'HDMI-1 — LG UltraGear', 'formats connector with display name');
}

function testReconcilePrunesStaleTransientIds() {
    const saved = {
        version: 1,
        zones: {
            left: ['activities', 'uniteAppMenu'],
            center: ['dateMenu'],
            right: [
                'appindicator:org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem',
                'quickSettings',
            ],
        },
        items: {
            activities: { zone: 'left', target: 'both' },
            uniteAppMenu: { zone: 'left', target: 'primary' },
            dateMenu: { zone: 'center', target: 'both' },
            'appindicator:org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem': {
                zone: 'right',
                target: 'primary',
            },
            quickSettings: { zone: 'right', target: 'both' },
        },
    };

    const active = [
        { canonicalId: 'activities', defaultZone: 'left', defaultIndex: 0 },
        { canonicalId: 'dateMenu', defaultZone: 'center', defaultIndex: 0 },
        { canonicalId: 'quickSettings', defaultZone: 'right', defaultIndex: 0 },
    ];

    const res = reconcileLayout(saved, active, 'primary');
    assert(res.changed === true, 'pruning stale transient PID entry marks layout changed');
    assert(
        !res.layout.zones.right.includes('appindicator:org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem') &&
        !res.layout.items['appindicator:org.freedesktop.StatusNotifierItem-77970-1@/StatusNotifierItem'],
        'stale transient PID entry removed from zones and items'
    );
    assert(
        res.layout.zones.left.includes('uniteAppMenu') && res.layout.items.uniteAppMenu,
        'non-transient inactive entry remains preserved'
    );
}

function testRuntimeStatePublisherAtomicAndDedup() {
    let writes = 0;
    let stored = '';
    const fakeSettings = {
        get_string: key => (key === KEY_DISCOVERED_STATE_JSON ? stored : ''),
        set_string: (key, val) => {
            if (key === KEY_DISCOVERED_STATE_JSON) {
                stored = val;
                writes++;
            }
        },
    };

    const publisher = new RuntimeStatePublisher(fakeSettings, { debounceMs: 0 });
    publisher.setMonitorsAndIndicators([{ connector: 'HDMI-1', isPrimary: true }], {
        activities: { canonicalId: 'activities', visible: true },
    });
    publisher.setOpenWindows([{ id: '1', appId: 'org.gnome.Terminal' }]);

    const parsed = JSON.parse(stored);
    assertEqual(parsed.monitors.length, 1, 'monitors published atomically');
    assert(Boolean(parsed.indicators.activities), 'indicators published atomically');
    assertEqual(parsed.openWindows.length, 1, 'openWindows preserved atomically');

    const prevWrites = writes;
    publisher.setOpenWindows([{ id: '1', appId: 'org.gnome.Terminal' }]);
    publisher.flush();
    assertEqual(writes, prevWrites, 'identical payload does not write again to GSettings');

    publisher.destroy();
}

function assertBoxInvariants(allocation, allocWidth, isRtl, label) {
    const start = isRtl ? allocation.right : allocation.left;
    const end = isRtl ? allocation.left : allocation.right;
    const { center } = allocation;
    assert(
        start.x1 >= 0 &&
        start.x1 <= start.x2 &&
        start.x2 <= center.x1 &&
        center.x1 <= center.x2 &&
        center.x2 <= end.x1 &&
        end.x1 <= end.x2 &&
        end.x2 <= allocWidth,
        `${label}: non-overlapping ordered bounds (${JSON.stringify(allocation)})`
    );
}

function testComputePanelBoxAllocation() {
    // 1. Both sides fit within half-panel width -> identical to stock centered clock
    const normalFit = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 180,
    });
    assertEqual(normalFit, {
        left: { x1: 0, x2: 244 },
        center: { x1: 1211, x2: 1350 },
        right: { x1: 2380, x2: 2560 },
    }, 'normal fit keeps clock centered on 2560px panel');
    assertBoxInvariants(normalFit, 2560, false, 'normal fit');

    // 2. User primary panel overflow on right -> right gets full 1453px, center shifts left
    const primaryOverflow = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 1453,
    });
    assertEqual(primaryOverflow, {
        left: { x1: 0, x2: 244 },
        center: { x1: 968, x2: 1107 },
        right: { x1: 1107, x2: 2560 },
    }, 'primary right overflow shifts center left cleanly');
    assertBoxInvariants(primaryOverflow, 2560, false, 'primary right overflow');

    // 3. Primary panel with max-width window title + window controls -> all 3 zones fit uncramped
    const withTitleAndControls = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 564,
        centerNaturalWidth: 139,
        rightNaturalWidth: 1521,
    });
    assertEqual(withTitleAndControls, {
        left: { x1: 0, x2: 564 },
        center: { x1: 900, x2: 1039 },
        right: { x1: 1039, x2: 2560 },
    }, 'title + controls + overflowing right indicators fit uncramped');
    assertBoxInvariants(withTitleAndControls, 2560, false, 'title + controls');

    // 4. Left-box overflow borrows unused right space
    const leftOverflow = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 1500,
        centerNaturalWidth: 140,
        rightNaturalWidth: 200,
    });
    assertEqual(leftOverflow, {
        left: { x1: 0, x2: 1500 },
        center: { x1: 1500, x2: 1640 },
        right: { x1: 2360, x2: 2560 },
    }, 'left overflow shifts center right cleanly');
    assertBoxInvariants(leftOverflow, 2560, false, 'left overflow');

    // 5. Total overflow with one small side gives surplus to larger side
    const totalOverflowRightHeavy = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 200,
        centerNaturalWidth: 140,
        rightNaturalWidth: 2400,
    });
    assertEqual(totalOverflowRightHeavy, {
        left: { x1: 0, x2: 200 },
        center: { x1: 200, x2: 340 },
        right: { x1: 340, x2: 2560 },
    }, 'total overflow right-heavy keeps small left side intact');
    assertBoxInvariants(totalOverflowRightHeavy, 2560, false, 'total overflow right-heavy');

    const totalOverflowLeftHeavy = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 2400,
        centerNaturalWidth: 140,
        rightNaturalWidth: 200,
    });
    assertEqual(totalOverflowLeftHeavy, {
        left: { x1: 0, x2: 2220 },
        center: { x1: 2220, x2: 2360 },
        right: { x1: 2360, x2: 2560 },
    }, 'total overflow left-heavy keeps small right side intact');
    assertBoxInvariants(totalOverflowLeftHeavy, 2560, false, 'total overflow left-heavy');

    // 6. Total overflow with both sides large splits remaining space evenly
    const totalOverflowBothLarge = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 1600,
        centerNaturalWidth: 140,
        rightNaturalWidth: 1600,
    });
    assertEqual(totalOverflowBothLarge, {
        left: { x1: 0, x2: 1210 },
        center: { x1: 1210, x2: 1350 },
        right: { x1: 1350, x2: 2560 },
    }, 'total overflow on both sides splits space symmetrically');
    assertBoxInvariants(totalOverflowBothLarge, 2560, false, 'total overflow both large');

    // 7. RTL mirroring
    const rtlNormal = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 180,
        isRtl: true,
    });
    assertEqual(rtlNormal, {
        left: { x1: 2316, x2: 2560 },
        center: { x1: 1211, x2: 1350 },
        right: { x1: 0, x2: 180 },
    }, 'RTL normal fit anchors right at start and left at end');
    assertBoxInvariants(rtlNormal, 2560, true, 'RTL normal');

    const rtlRightOverflow = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 1453,
        isRtl: true,
    });
    assertEqual(rtlRightOverflow, {
        left: { x1: 2316, x2: 2560 },
        center: { x1: 1453, x2: 1592 },
        right: { x1: 0, x2: 1453 },
    }, 'RTL right overflow pushes center right');
    assertBoxInvariants(rtlRightOverflow, 2560, true, 'RTL right overflow');

    const rtlLeftOverflow = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 1500,
        centerNaturalWidth: 140,
        rightNaturalWidth: 200,
        isRtl: true,
    });
    assertEqual(rtlLeftOverflow, {
        left: { x1: 1060, x2: 2560 },
        center: { x1: 920, x2: 1060 },
        right: { x1: 0, x2: 200 },
    }, 'RTL left overflow pulls center left');
    assertBoxInvariants(rtlLeftOverflow, 2560, true, 'RTL left overflow');

    // 8. adaptive: false reproduces exact stock GNOME Shell half-width cap
    const stockCap = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 1453,
        adaptive: false,
    });
    assertEqual(stockCap, {
        left: { x1: 0, x2: 244 },
        center: { x1: 1211, x2: 1350 },
        right: { x1: 1350, x2: 2560 },
    }, 'adaptive=false matches stock sideWidth cap');

    // 9. centerOffset & edge cases
    const withOffset = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 200,
        centerNaturalWidth: 140,
        rightNaturalWidth: 200,
        centerOffset: 60,
    });
    assertEqual(withOffset, {
        left: { x1: 0, x2: 200 },
        center: { x1: 1240, x2: 1380 },
        right: { x1: 2360, x2: 2560 },
    }, 'centerOffset shifts ideal center position');
    assertBoxInvariants(withOffset, 2560, false, 'centerOffset');

    const fractionalRight = computePanelBoxAllocation({
        allocWidth: 2560,
        leftNaturalWidth: 244,
        centerNaturalWidth: 139,
        rightNaturalWidth: 1452.3,
    });
    assertEqual(fractionalRight.right, { x1: 1107, x2: 2560 }, 'fractional widths round up to avoid ellipsis');
    assertBoxInvariants(fractionalRight, 2560, false, 'fractional width');

    const zeroWidth = computePanelBoxAllocation({
        allocWidth: 0,
        leftNaturalWidth: 200,
        centerNaturalWidth: 140,
        rightNaturalWidth: 200,
    });
    assertEqual(zeroWidth, {
        left: { x1: 0, x2: 0 },
        center: { x1: 0, x2: 0 },
        right: { x1: 0, x2: 0 },
    }, 'zero allocWidth returns zero bounds');

    const invalidInputs = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: NaN,
        centerNaturalWidth: -20,
        rightNaturalWidth: Infinity,
    });
    assertEqual(invalidInputs, {
        left: { x1: 0, x2: 0 },
        center: { x1: 500, x2: 500 },
        right: { x1: 1000, x2: 1000 },
    }, 'non-finite or negative natural widths sanitize safely');
}

function testReconcileNewTrayAndRightZonePlacement() {
    const savedWithTrayCluster = {
        version: 1,
        zones: {
            left: ['activities'],
            center: ['dateMenu'],
            right: ['TrayIconsReloaded', 'appindicator:TelegramDesktop', 'vitalsMenu', 'quickSettings', 'mmsWindowControls'],
        },
        items: {
            activities: { zone: 'left', target: 'both' },
            dateMenu: { zone: 'center', target: 'both' },
            TrayIconsReloaded: { zone: 'right', target: 'primary' },
            'appindicator:TelegramDesktop': { zone: 'right', target: 'primary' },
            vitalsMenu: { zone: 'right', target: 'both' },
            quickSettings: { zone: 'right', target: 'both' },
            mmsWindowControls: { zone: 'right', target: 'both' },
        },
    };

    const res1 = reconcileLayout(savedWithTrayCluster, [
        { canonicalId: 'appindicator:steam', defaultZone: 'right', defaultIndex: 10 },
    ], 'primary');
    assert(res1.changed === true, 'new tray icon marks layout changed');
    assertEqual(
        res1.layout.zones.right,
        ['TrayIconsReloaded', 'appindicator:TelegramDesktop', 'appindicator:steam', 'vitalsMenu', 'quickSettings', 'mmsWindowControls'],
        'new appindicator inserts right after existing tray cluster before quickSettings/windowControls'
    );

    const savedNoTrayAnchor = {
        version: 1,
        zones: {
            left: [],
            center: [],
            right: ['vitalsMenu', 'quickSettings', 'mmsWindowControls'],
        },
        items: {
            vitalsMenu: { zone: 'right', target: 'both' },
            quickSettings: { zone: 'right', target: 'both' },
            mmsWindowControls: { zone: 'right', target: 'both' },
        },
    };

    const res2 = reconcileLayout(savedNoTrayAnchor, [
        { canonicalId: 'appindicator:discord', defaultZone: 'right', defaultIndex: 10 },
        { canonicalId: 'caffeine', defaultZone: 'right', defaultIndex: 11 },
    ], 'primary');
    assertEqual(
        res2.layout.zones.right,
        ['appindicator:discord', 'vitalsMenu', 'caffeine', 'quickSettings', 'mmsWindowControls'],
        'new appindicator without tray anchor goes to start of right zone; other right-zone items insert before quickSettings'
    );

    const pruned = pruneInactiveItems(res2.layout, new Set(['appindicator:discord', 'quickSettings', 'mmsWindowControls']));
    assertEqual(pruned.removedCount, 2, 'pruneInactiveItems reports exact removed count');
    assertEqual(
        pruned.layout.zones.right,
        ['appindicator:discord', 'quickSettings', 'mmsWindowControls'],
        'pruneInactiveItems preserves active order and removes inactive items'
    );
}

function testPruneInactiveItems() {
    const saved = {
        version: 1,
        zones: {
            left: ['activities', 'uniteAppMenu'],
            center: ['dateMenu'],
            right: ['TrayIconsReloaded', 'uniteTrayIndicator', 'quickSettings'],
        },
        items: {
            activities: { zone: 'left', target: 'both' },
            uniteAppMenu: { zone: 'left', target: 'primary' },
            dateMenu: { zone: 'center', target: 'both' },
            TrayIconsReloaded: { zone: 'right', target: 'primary' },
            uniteTrayIndicator: { zone: 'right', target: 'primary' },
            quickSettings: { zone: 'right', target: 'both' },
        },
    };

    const { layout: pruned, removedCount } = pruneInactiveItems(
        saved,
        ['activities', 'dateMenu', 'TrayIconsReloaded', 'quickSettings']
    );
    assertEqual(removedCount, 2, 'pruned 2 inactive indicators');
    assertEqual(pruned.zones.left, ['activities'], 'left zone keeps only active items');
    assertEqual(pruned.zones.right, ['TrayIconsReloaded', 'quickSettings'], 'right zone keeps active order');
    assert(!pruned.items.uniteAppMenu && !pruned.items.uniteTrayIndicator, 'inactive items removed from items map');
}

testNormalizeIndicatorId();
testReconcilePreservesRealDefaultZones();
testLayoutMutationsAndRoundTrip();
testFriendlyNames();
testMonitorDescriptors();
testReconcilePrunesStaleTransientIds();
testRuntimeStatePublisherAtomicAndDedup();
testComputePanelBoxAllocation();
testReconcileNewTrayAndRightZonePlacement();
testPruneInactiveItems();

print(`ALL ${passed} ASSERTIONS PASSED`);
