import { computePanelBoxAllocation } from '../src/shared/panelAllocation.js';

let passed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(`Assertion failed: ${message}`);
    passed++;
}

function assertEqual(actual, expected, message) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e)
        throw new Error(`Assertion failed (${message}): expected ${e}, got ${a}`);
    passed++;
}

function testInvalidWidths() {
    const zero = {
        left: { x1: 0, x2: 0 },
        center: { x1: 0, x2: 0 },
        right: { x1: 0, x2: 0 },
    };
    assertEqual(computePanelBoxAllocation({ allocWidth: 0, leftNaturalWidth: 100, centerNaturalWidth: 50, rightNaturalWidth: 100 }), zero, 'zero width');
    assertEqual(computePanelBoxAllocation({ allocWidth: -200, leftNaturalWidth: 100, centerNaturalWidth: 50, rightNaturalWidth: 100 }), zero, 'negative width');
    assertEqual(computePanelBoxAllocation({ allocWidth: Number.NaN, leftNaturalWidth: 100, centerNaturalWidth: 50, rightNaturalWidth: 100 }), zero, 'NaN width');
}

function testNonAdaptive() {
    const ltr = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 200,
        centerNaturalWidth: 100,
        rightNaturalWidth: 150,
        adaptive: false,
    });
    assertEqual(ltr.left, { x1: 0, x2: 200 }, 'non-adaptive LTR left');
    assertEqual(ltr.center, { x1: 450, x2: 550 }, 'non-adaptive LTR center');
    assertEqual(ltr.right, { x1: 850, x2: 1000 }, 'non-adaptive LTR right');

    const rtl = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 200,
        centerNaturalWidth: 100,
        rightNaturalWidth: 150,
        isRtl: true,
        adaptive: false,
    });
    assertEqual(rtl.left, { x1: 800, x2: 1000 }, 'non-adaptive RTL left');
    assertEqual(rtl.center, { x1: 450, x2: 550 }, 'non-adaptive RTL center');
    assertEqual(rtl.right, { x1: 0, x2: 150 }, 'non-adaptive RTL right');
}

function testAdaptiveCenteredAndShifting() {
    const centered = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 180,
        centerNaturalWidth: 100,
        rightNaturalWidth: 180,
        adaptive: true,
    });
    assertEqual(centered.center, { x1: 450, x2: 550 }, 'adaptive centered when both sides fit');
    assert(centered.left.x2 <= centered.center.x1 && centered.center.x2 <= centered.right.x1, 'centered non-overlapping');

    const leftOverflow = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 600,
        centerNaturalWidth: 100,
        rightNaturalWidth: 150,
        adaptive: true,
    });
    assertEqual(leftOverflow.left, { x1: 0, x2: 600 }, 'left overflow preserves left');
    assertEqual(leftOverflow.center, { x1: 600, x2: 700 }, 'left overflow shifts center right');
    assertEqual(leftOverflow.right, { x1: 850, x2: 1000 }, 'left overflow keeps right anchored');

    const rightOverflow = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 150,
        centerNaturalWidth: 100,
        rightNaturalWidth: 600,
        adaptive: true,
    });
    assertEqual(rightOverflow.left, { x1: 0, x2: 150 }, 'right overflow preserves left');
    assertEqual(rightOverflow.center, { x1: 300, x2: 400 }, 'right overflow shifts center left');
    assertEqual(rightOverflow.right, { x1: 400, x2: 1000 }, 'right overflow keeps right anchored');
}

function testAdaptiveTotalOverflowAndRtl() {
    const totalOverflow = computePanelBoxAllocation({
        allocWidth: 500,
        leftNaturalWidth: 300,
        centerNaturalWidth: 100,
        rightNaturalWidth: 300,
        adaptive: true,
    });
    assertEqual(totalOverflow.left, { x1: 0, x2: 200 }, 'total overflow clamps left');
    assertEqual(totalOverflow.center, { x1: 200, x2: 300 }, 'total overflow centers remaining');
    assertEqual(totalOverflow.right, { x1: 300, x2: 500 }, 'total overflow clamps right');

    const rtl = computePanelBoxAllocation({
        allocWidth: 1000,
        leftNaturalWidth: 120,
        centerNaturalWidth: 100,
        rightNaturalWidth: 550,
        isRtl: true,
        adaptive: true,
    });
    assertEqual(rtl.right.x1, 0, 'adaptive RTL right starts at 0');
    assertEqual(rtl.left.x2, 1000, 'adaptive RTL left ends at allocWidth');
    assert(rtl.right.x2 <= rtl.center.x1 && rtl.center.x2 <= rtl.left.x1, 'adaptive RTL non-overlapping');
}

testInvalidWidths();
testNonAdaptive();
testAdaptiveCenteredAndShifting();
testAdaptiveTotalOverflowAndRtl();

print(`ALL ${passed} PANEL ALLOCATION ASSERTIONS PASSED`);
