import {
    findMonitorIndexAtPoint,
    resolveAppGridTargetMonitor,
} from '../src/shared/overviewModel.js';

let passed = 0;

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`Assertion failed (${message}): expected ${expected}, got ${actual}`);
    passed++;
}

function testFindMonitorIndexAtPoint() {
    const monitors = [
        { x: 0, y: 0, width: 1920, height: 1080 },
        { x: 1920, y: 0, width: 2560, height: 1440 },
    ];

    assertEqual(findMonitorIndexAtPoint(monitors, 0, 0), 0, 'top-left of primary monitor');
    assertEqual(findMonitorIndexAtPoint(monitors, 1919, 1079), 0, 'bottom-right inside primary monitor');
    assertEqual(findMonitorIndexAtPoint(monitors, 1920, 0), 1, 'left edge of secondary monitor');
    assertEqual(findMonitorIndexAtPoint(monitors, 3000, 1400), 1, 'inside secondary monitor');
    assertEqual(findMonitorIndexAtPoint(monitors, -1, 100), -1, 'outside left edge');
    assertEqual(findMonitorIndexAtPoint(monitors, 4480, 100), -1, 'outside right edge');
    assertEqual(findMonitorIndexAtPoint(monitors, 500, 1080), -1, 'below primary height');
    assertEqual(findMonitorIndexAtPoint([], 100, 100), -1, 'empty monitors array');

    const stacked = [
        { x: 0, y: 1080, width: 1920, height: 1080 },
        { x: 0, y: 0, width: 1920, height: 1080 },
    ];
    assertEqual(findMonitorIndexAtPoint(stacked, 500, 200), 1, 'vertical arrangement top monitor');
    assertEqual(findMonitorIndexAtPoint(stacked, 500, 1500), 0, 'vertical arrangement bottom monitor');
}

function testResolveAppGridTargetMonitor() {
    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: false,
            primaryIndex: 0,
            monitorCount: 2,
            triggerType: 'pointer',
            triggerMonitorIndex: 1,
            triggerAgeMs: 10,
        }),
        0,
        'disabled feature always returns primary'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 0,
            monitorCount: 1,
            triggerType: 'pointer',
            triggerMonitorIndex: 0,
            triggerAgeMs: 10,
        }),
        0,
        'single monitor returns primary'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 0,
            monitorCount: 2,
            triggerType: 'keyboard',
            triggerMonitorIndex: 1,
            triggerAgeMs: 5,
        }),
        0,
        'keyboard / Super key trigger stays on primary even with secondary index'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 0,
            monitorCount: 2,
            triggerType: 'pointer',
            triggerMonitorIndex: 1,
            triggerAgeMs: 450,
        }),
        0,
        'stale pointer trigger falls back to primary'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 0,
            monitorCount: 2,
            triggerType: 'pointer',
            triggerMonitorIndex: 1,
            triggerAgeMs: 25,
        }),
        1,
        'fresh pointer trigger on secondary monitor targets secondary'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 1,
            monitorCount: 2,
            triggerType: 'pointer',
            triggerMonitorIndex: 1,
            triggerAgeMs: 25,
        }),
        1,
        'fresh pointer trigger on primary returns primary'
    );

    assertEqual(
        resolveAppGridTargetMonitor({
            enabled: true,
            primaryIndex: 0,
            monitorCount: 2,
            triggerType: 'pointer',
            triggerMonitorIndex: 3,
            triggerAgeMs: 25,
        }),
        0,
        'out-of-range monitor index falls back to primary'
    );
}

testFindMonitorIndexAtPoint();
testResolveAppGridTargetMonitor();

print(`ALL ${passed} OVERVIEW ASSERTIONS PASSED`);
