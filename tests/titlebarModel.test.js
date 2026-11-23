import {
    matchesWindowMode,
    parseButtonLayout,
    removeFencedCssBlock,
    selectTargetWindowForMonitor,
    upsertFencedCssBlock,
} from '../src/shared/titlebarModel.js';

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

function testParseButtonLayout() {
    assertEqual(
        parseButtonLayout('icon:minimize,maximize,close'),
        { side: 'right', buttons: ['minimize', 'maximize', 'close'] },
        'parses standard right layout'
    );
    assertEqual(
        parseButtonLayout('close,minimize,maximize:'),
        { side: 'left', buttons: ['close', 'minimize', 'maximize'] },
        'parses left macOS-like layout'
    );
    assertEqual(
        parseButtonLayout(':close'),
        { side: 'right', buttons: ['close'] },
        'parses close-only right layout'
    );
    assertEqual(
        parseButtonLayout('invalid-garbage'),
        { side: 'right', buttons: ['minimize', 'maximize', 'close'] },
        'invalid layout falls back cleanly'
    );
}

function testMatchesWindowMode() {
    const floating = { maximizedHorizontally: false, maximizedVertically: false };
    const tiled = { maximizedHorizontally: false, maximizedVertically: true };
    const maximized = { maximizedHorizontally: true, maximizedVertically: true };

    assert(!matchesWindowMode(maximized, 'never'), 'never matches nothing');
    assert(matchesWindowMode(floating, 'always'), 'always matches floating');
    assert(!matchesWindowMode(floating, 'maximized'), 'maximized rejects floating');
    assert(!matchesWindowMode(tiled, 'maximized'), 'maximized rejects tiled');
    assert(matchesWindowMode(maximized, 'maximized'), 'maximized accepts full maximized');
    assert(matchesWindowMode(tiled, 'both'), 'both accepts tiled');
    assert(matchesWindowMode(maximized, 'both'), 'both accepts maximized');
}

function testSelectTargetWindowForMonitor() {
    // Stacked topmost-first
    const stacked = [
        {
            id: 'hdmi-focused',
            monitorIndex: 1,
            showingOnWorkspace: true,
            minimized: false,
            overrideRedirect: false,
            skipTaskbar: false,
            isValidType: true,
            hasFocus: true,
            maximizedHorizontally: true,
            maximizedVertically: true,
        },
        {
            id: 'dp3-minimized',
            monitorIndex: 0,
            showingOnWorkspace: true,
            minimized: true,
            overrideRedirect: false,
            skipTaskbar: false,
            isValidType: true,
            hasFocus: false,
            maximizedHorizontally: true,
            maximizedVertically: true,
        },
        {
            id: 'dp3-floating',
            monitorIndex: 0,
            showingOnWorkspace: true,
            minimized: false,
            overrideRedirect: false,
            skipTaskbar: false,
            isValidType: true,
            hasFocus: false,
            maximizedHorizontally: false,
            maximizedVertically: false,
        },
        {
            id: 'dp3-tiled',
            monitorIndex: 0,
            showingOnWorkspace: true,
            minimized: false,
            overrideRedirect: false,
            skipTaskbar: false,
            isValidType: true,
            hasFocus: false,
            maximizedHorizontally: false,
            maximizedVertically: true,
        },
        {
            id: 'dp3-maximized',
            monitorIndex: 0,
            showingOnWorkspace: true,
            minimized: false,
            overrideRedirect: false,
            skipTaskbar: false,
            isValidType: true,
            hasFocus: false,
            maximizedHorizontally: true,
            maximizedVertically: true,
        },
    ];

    assertEqual(
        selectTargetWindowForMonitor(stacked, 1, 'always')?.id,
        'hdmi-focused',
        'HDMI-1 gets its focused window'
    );
    assertEqual(
        selectTargetWindowForMonitor(stacked, 0, 'always')?.id,
        'dp3-floating',
        'DP-3 skips minimized and picks its own topmost window, never HDMI-1'
    );
    assertEqual(
        selectTargetWindowForMonitor(stacked, 0, 'maximized')?.id,
        'dp3-maximized',
        'DP-3 in maximized mode skips floating & tiled and picks dp3-maximized'
    );
    assertEqual(
        selectTargetWindowForMonitor(stacked, 0, 'both')?.id,
        'dp3-tiled',
        'DP-3 in both mode picks topmost tiled/maximized window'
    );
    assertEqual(
        selectTargetWindowForMonitor(stacked, 0, 'never'),
        null,
        'never mode always returns null'
    );
    assertEqual(
        selectTargetWindowForMonitor([stacked[0]], 0, 'always'),
        null,
        'empty DP-3 returns null even when HDMI-1 has a focused maximized window'
    );
}

function testFencedCssUpsertAndRemove() {
    const BEGIN = '/* MULTIMONITOR-SUITE-BEGIN titlebar */';
    const END = '/* MULTIMONITOR-SUITE-END titlebar */';
    const existing = [
        '/* UNITE windowDecorations */',
        "@import url('/usr/share/gnome-shell/extensions/unite@hardpixel.eu/styles/gtk4/buttons-right/maximized.css');",
        '/* windowDecorations UNITE */',
        "@import 'colors.css';",
        '.background { color: #eff1f5; }',
    ].join('\n');

    const withBlock = upsertFencedCssBlock(
        existing,
        BEGIN,
        END,
        "@import url('/ext/styles/gtk4/buttons-right/maximized.css');"
    );
    assert(withBlock.startsWith(BEGIN), 'inserts import block at top of gtk.css');
    assert(withBlock.includes('/* UNITE windowDecorations */'), 'preserves Unite CSS untouched');
    assert(withBlock.includes(".background { color: #eff1f5; }"), 'preserves user theme CSS untouched');

    const updated = upsertFencedCssBlock(
        withBlock,
        BEGIN,
        END,
        "@import url('/ext/styles/gtk4/buttons-right/always.css');"
    );
    assertEqual(updated.split(BEGIN).length - 1, 1, 'upsert does not duplicate fenced block');
    assert(updated.includes('always.css'), 'updated CSS path written');

    const removed = removeFencedCssBlock(updated, BEGIN, END);
    assertEqual(removed, existing, 'removing fenced block restores original CSS byte-for-byte');
    assertEqual(removeFencedCssBlock(existing, BEGIN, END), existing, 'remove when absent is a no-op');
}

testParseButtonLayout();
testMatchesWindowMode();
testSelectTargetWindowForMonitor();
testFencedCssUpsertAndRemove();

print(`ALL ${passed} TITLEBAR ASSERTIONS PASSED`);
