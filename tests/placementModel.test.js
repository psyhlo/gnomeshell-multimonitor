import {
    computeCenteredFramePosition,
    createRule,
    deleteRule,
    getStableAppKey,
    matchWindowRule,
    parsePlacementRulesJson,
    parseRememberedMonitorsJson,
    resolveTargetMonitorIndex,
    serializePlacementRules,
    setRuleTarget,
    shouldRecenterCornerDialog,
    toggleRule,
    updateRememberedMonitor,
    upsertRule,
} from '../src/shared/placementModel.js';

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

function testRuleCrudAndSerialization() {
    const r1 = createRule({
        id: 'yamagi-rule',
        label: 'Yamagi Quake II',
        matchType: 'any',
        pattern: 'yamagi-quake2',
        target: 'connector:HDMI-1',
        enforceMs: 1500,
    });

    assert(r1 !== null && r1.id === 'yamagi-rule', 'creates rule cleanly');

    let rules = upsertRule([], r1);
    assertEqual(rules.length, 1, 'upsert appends new rule');

    rules = upsertRule(rules, { ...r1, label: 'Quake II Updated', enforceMs: 99999 });
    assertEqual(rules.length, 1, 'upsert replaces existing rule by id');
    assertEqual(rules[0].label, 'Quake II Updated', 'updated label saved');
    assertEqual(rules[0].enforceMs, 5000, 'enforceMs clamped to 5000');

    rules = toggleRule(rules, 'yamagi-rule', false);
    assertEqual(rules[0].enabled, false, 'toggleRule disables rule');

    rules = setRuleTarget(rules, 'yamagi-rule', 'primary');
    assertEqual(rules[0].target, 'primary', 'setRuleTarget updates target');

    const roundTrip = parsePlacementRulesJson(serializePlacementRules(rules));
    assertEqual(roundTrip, rules, 'JSON round-trip preserves rule');

    assertEqual(parsePlacementRulesJson('bad-json['), [], 'invalid JSON returns empty array');
    assertEqual(
        parsePlacementRulesJson(JSON.stringify([{ id: 'x', pattern: '' }, { id: 'dup', pattern: 'a' }, { id: 'dup', pattern: 'b' }])).map(r => r.id),
        ['dup', 'dup-2'],
        'drops empty pattern and deduplicates IDs'
    );

    rules = deleteRule(rules, 'yamagi-rule');
    assertEqual(rules, [], 'deleteRule removes rule');
}

function testMatchWindowRuleYamagiQuake() {
    const yamagiWindow = {
        appId: 'yamagi-quake2.desktop',
        gtkAppId: '',
        sandboxedAppId: '',
        wmClass: 'Yamagi Quake II',
        wmClassInstance: 'quake2',
        title: 'Yamagi Quake II',
    };

    const disabledRule = createRule({
        id: 'disabled',
        enabled: false,
        matchType: 'any',
        pattern: 'yamagi-quake2',
        target: 'cursor',
    });
    const appIdRule = createRule({
        id: 'appid-rule',
        matchType: 'appId',
        pattern: 'yamagi-quake2',
        target: 'connector:HDMI-1',
    });
    const wmClassRule = createRule({
        id: 'wmclass-rule',
        matchType: 'wmClass',
        pattern: 'quake2',
        target: 'primary',
    });
    const titleRule = createRule({
        id: 'title-rule',
        matchType: 'title',
        pattern: 'Quake II',
        target: 'primary',
    });

    assertEqual(matchWindowRule(yamagiWindow, [disabledRule]), null, 'disabled rules are skipped');
    assertEqual(
        matchWindowRule(yamagiWindow, [disabledRule, appIdRule, wmClassRule])?.id,
        'appid-rule',
        'matches appId without .desktop suffix and returns first enabled match'
    );
    assertEqual(
        matchWindowRule(yamagiWindow, [wmClassRule])?.id,
        'wmclass-rule',
        'matches wmClassInstance case-insensitively'
    );
    assertEqual(
        matchWindowRule(yamagiWindow, [titleRule])?.id,
        'title-rule',
        'matches window title substring'
    );

    const anyQuakeRule = createRule({
        id: 'any-rule',
        matchType: 'any',
        pattern: 'quake2',
        target: 'primary',
    });
    assertEqual(matchWindowRule(yamagiWindow, [anyQuakeRule])?.id, 'any-rule', 'any matches across all fields');

    assertEqual(getStableAppKey(yamagiWindow), 'yamagi-quake2', 'getStableAppKey strips .desktop and lowercases');
}

function testResolveTargetMonitorIndex() {
    const monitors = [
        { index: 0, connector: 'DP-3', isPrimary: false, x: 0, y: 0, width: 2560, height: 1440 },
        { index: 1, connector: 'HDMI-1', isPrimary: true, x: 2560, y: 0, width: 2560, height: 1440 },
    ];

    assertEqual(
        resolveTargetMonitorIndex({ target: 'primary', monitors, cursorMonitorIndex: 0, focusedMonitorIndex: 0 }),
        1,
        'primary resolves to HDMI-1 index 1'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'connector:HDMI-1', monitors }),
        1,
        'explicit HDMI-1 resolves to index 1'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'connector:DP-3', monitors }),
        0,
        'explicit DP-3 resolves to index 0'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'connector:DP-9', monitors }),
        1,
        'disconnected connector falls back to primary monitor'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'cursor', monitors, cursorMonitorIndex: 0 }),
        0,
        'cursor resolves to cursor monitor'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'focused', monitors, focusedMonitorIndex: 1 }),
        1,
        'focused resolves to focused monitor'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'remember', monitors, rememberedConnector: 'DP-3' }),
        0,
        'remember resolves known connector'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'remember', monitors, rememberedConnector: null }),
        -1,
        'unresolved remember returns -1'
    );
    assertEqual(
        resolveTargetMonitorIndex({ target: 'system', monitors }),
        -1,
        'system policy returns -1'
    );
}

function testRememberedMapAndCentering() {
    let map = parseRememberedMonitorsJson('{"yamagi-quake2":"HDMI-1"}');
    map = updateRememberedMonitor(map, 'app1', 'DP-3', 2);
    map = updateRememberedMonitor(map, 'app2', 'HDMI-1', 2);
    assertEqual(map, { app1: 'DP-3', app2: 'HDMI-1' }, 'evicts oldest entry past maxEntries');

    const centered = computeCenteredFramePosition(
        { x: 0, y: 0, width: 800, height: 600 },
        { x: 2560, y: 32, width: 2560, height: 1408 }
    );
    assertEqual(centered, { x: 3440, y: 436 }, 'centers frame cleanly on HDMI-1 workArea');

    const clamped = computeCenteredFramePosition(
        { x: 0, y: 0, width: 3000, height: 1600 },
        { x: 2560, y: 32, width: 2560, height: 1408 }
    );
    assertEqual(clamped, { x: 2560, y: 32 }, 'clamps oversized window top-left to workArea origin');
}

function testShouldCenterCornerDialog() {
    const workArea = { x: 2560, y: 32, width: 2560, height: 1408 };

    assertEqual(
        shouldRecenterCornerDialog({
            frameRect: { x: 2560, y: 32, width: 520, height: 180 },
            workArea,
            isDialogOrTransient: true,
        }),
        true,
        'small dialog stuck at workArea origin should be centered'
    );
    assertEqual(
        shouldRecenterCornerDialog({
            frameRect: { x: 3580, y: 646, width: 520, height: 180 },
            workArea,
            isDialogOrTransient: true,
        }),
        false,
        'already centered dialog is not moved'
    );
    assertEqual(
        shouldRecenterCornerDialog({
            frameRect: { x: 2560, y: 32, width: 520, height: 180 },
            workArea,
            isDialogOrTransient: false,
        }),
        false,
        'non-dialog primary window is not treated as corner dialog'
    );
    assertEqual(
        shouldRecenterCornerDialog({
            frameRect: { x: 2560, y: 32, width: 2100, height: 1200 },
            workArea,
            isDialogOrTransient: true,
        }),
        false,
        'large window >75% of monitor is not recentered'
    );
    assertEqual(
        shouldRecenterCornerDialog({
            frameRect: { x: 2560, y: 32, width: 520, height: 180 },
            workArea,
            isDialogOrTransient: true,
            isMaximized: true,
        }),
        false,
        'maximized window is never recentered'
    );
}

testRuleCrudAndSerialization();
testMatchWindowRuleYamagiQuake();
testResolveTargetMonitorIndex();
testRememberedMapAndCentering();
testShouldCenterCornerDialog();

print(`ALL ${passed} PLACEMENT ASSERTIONS PASSED`);
