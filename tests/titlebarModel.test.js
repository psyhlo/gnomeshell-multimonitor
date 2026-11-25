import {
    formatWindowTitleText,
    isOverviewActive,
    matchesWindowMode,
    parseButtonLayout,
    removeFencedCssBlock,
    resolveDesktopLabel,
    selectTargetWindowForMonitor,
    shouldHideActivitiesButton,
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
    assert(!matchesWindowMode(floating, 'tiled'), 'tiled rejects floating');
    assert(!matchesWindowMode(maximized, 'tiled'), 'tiled rejects full maximized');
    assert(matchesWindowMode(tiled, 'tiled'), 'tiled accepts tiled window');
    assert(matchesWindowMode({ maximizedHorizontally: true, maximizedVertically: false }, 'tiled'), 'tiled accepts horizontal-only maximized');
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
        selectTargetWindowForMonitor(stacked, 0, 'tiled')?.id,
        'dp3-tiled',
        'DP-3 in tiled mode skips floating and full maximized and picks dp3-tiled'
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
    const existingWithNewline = [
        '/* UNITE windowDecorations */',
        "@import url('/usr/share/gnome-shell/extensions/unite@hardpixel.eu/styles/gtk4/buttons-right/maximized.css');",
        '/* windowDecorations UNITE */',
        "@import 'colors.css';",
        '.background { color: #eff1f5; }',
        '',
    ].join('\n');

    const withBlock = upsertFencedCssBlock(
        existingWithNewline,
        BEGIN,
        END,
        'window.maximized .titlebar.default-decoration { min-height: 0; }'
    );
    assert(withBlock.endsWith(`${END}\n`), 'appends fenced block at bottom by default');
    assert(withBlock.indexOf(BEGIN) > withBlock.indexOf('.background'), 'places rules after user theme CSS');
    assert(withBlock.includes('/* UNITE windowDecorations */'), 'preserves Unite CSS untouched');
    assert(withBlock.includes('.background { color: #eff1f5; }'), 'preserves user theme CSS untouched');

    // Migrating an old top-of-file fenced block moves it to the bottom without duplication
    const legacyTopBlock = `${BEGIN}\n@import url('/ext/old.css');\n${END}\n` + existingWithNewline;
    const migrated = upsertFencedCssBlock(
        legacyTopBlock,
        BEGIN,
        END,
        'window.maximized headerbar windowcontrols.end { opacity: 0; }'
    );
    assertEqual(migrated.split(BEGIN).length - 1, 1, 'upsert migrates legacy top block without duplication');
    assert(!migrated.startsWith(BEGIN), 'migrated block is no longer at top');
    assert(migrated.endsWith(`${END}\n`), 'migrated block sits at bottom');

    const removedWithNewline = removeFencedCssBlock(migrated, BEGIN, END);
    assertEqual(
        removedWithNewline,
        existingWithNewline,
        'removing fenced block restores trailing-newline CSS byte-for-byte'
    );

    // Existing CSS without a trailing newline (e.g. ending with `@import 'colors.css';`)
    const existingNoNewline = "window.csd { border-radius: 12px; }\n@import 'colors.css';";
    const appendedNoNewline = upsertFencedCssBlock(
        existingNoNewline,
        BEGIN,
        END,
        'window.csd.maximized { border-radius: 0; }'
    );
    assert(appendedNoNewline.startsWith(existingNoNewline + BEGIN), 'inserts cleanly after non-newline EOF');
    assertEqual(
        removeFencedCssBlock(appendedNoNewline, BEGIN, END),
        existingNoNewline,
        'removing fenced block restores no-trailing-newline CSS byte-for-byte'
    );

    // Explicit position: 'start' keeps @charset-aware top placement
    const withCharset = "@charset \"UTF-8\";\n.background { color: #fff; }\n";
    const topInserted = upsertFencedCssBlock(
        withCharset,
        BEGIN,
        END,
        "@import url('/ext/always.css');",
        { position: 'start' }
    );
    assert(
        topInserted.startsWith(`@charset "UTF-8";\n${BEGIN}`),
        'position start inserts immediately after @charset'
    );
    assertEqual(
        removeFencedCssBlock(topInserted, BEGIN, END),
        withCharset,
        'removing start-positioned block restores CSS byte-for-byte'
    );

    assertEqual(removeFencedCssBlock(existingWithNewline, BEGIN, END), existingWithNewline, 'remove when absent is a no-op');
}

function testTitleFormattingDesktopAndActivities() {
    assertEqual(
        formatWindowTitleText('Firefox', 'Release Notes\nLine 2', 'title'),
        'Release Notes Line 2',
        'title format strips newlines and keeps window title'
    );
    assertEqual(
        formatWindowTitleText('Firefox', 'Release Notes', 'app-title'),
        'Firefox — Release Notes',
        'app-title format joins app name and title cleanly'
    );
    assertEqual(
        formatWindowTitleText('Calculator', 'Calculator', 'app-title'),
        'Calculator',
        'app-title avoids duplicate when app name equals title'
    );
    assertEqual(
        formatWindowTitleText('Alacritty', 'zsh - ~/Projects', 'app'),
        'Alacritty',
        'app format returns app name only'
    );
    assertEqual(
        formatWindowTitleText('', 'Untitled', 'app'),
        'Untitled',
        'app format falls back to title when app name missing'
    );
    assertEqual(
        formatWindowTitleText('Nautilus', '', 'title'),
        'Nautilus',
        'title format falls back to app name when title empty'
    );

    assertEqual(
        resolveDesktopLabel('  My Workstation  ', 'Workspace 1'),
        'My Workstation',
        'resolveDesktopLabel prefers trimmed custom text'
    );
    assertEqual(
        resolveDesktopLabel('   ', 'Dev Workspace'),
        'Dev Workspace',
        'resolveDesktopLabel uses workspace name when custom empty'
    );
    assertEqual(
        resolveDesktopLabel('', ''),
        'Desktop',
        'resolveDesktopLabel defaults to Desktop when both empty'
    );

    assert(!shouldHideActivitiesButton({ mode: 'never', inOverview: false, hasMaximizedWindowOnMonitor: true }), 'never stays visible');
    assert(shouldHideActivitiesButton({ mode: 'always', inOverview: true, hasMaximizedWindowOnMonitor: false }), 'always hides even in overview');
    assert(!shouldHideActivitiesButton({ mode: 'auto', inOverview: false, hasMaximizedWindowOnMonitor: false }), 'auto stays visible without maximized window');
    assert(shouldHideActivitiesButton({ mode: 'auto', inOverview: false, hasMaximizedWindowOnMonitor: true }), 'auto hides when monitor has maximized window');
    assert(!shouldHideActivitiesButton({ mode: 'auto', inOverview: true, hasMaximizedWindowOnMonitor: true }), 'auto reveals Activities inside overview');
}

function testIsOverviewActive() {
    assertEqual(isOverviewActive(null), false, 'null overview is inactive');
    assertEqual(
        isOverviewActive({ visibleTarget: false, visible: false }),
        false,
        'overview with both false is inactive'
    );
    assertEqual(
        isOverviewActive({ visibleTarget: true, visible: true }),
        true,
        'overview with both true is active'
    );
    assertEqual(
        isOverviewActive({ visibleTarget: false, visible: true }),
        false,
        'overview closing animation treats visibleTarget=false as inactive'
    );
    assertEqual(
        isOverviewActive({ visible: true }),
        true,
        'fallback visible=true without visibleTarget'
    );
    assertEqual(
        isOverviewActive({ visible: false }),
        false,
        'fallback visible=false without visibleTarget'
    );
}

testParseButtonLayout();
testMatchesWindowMode();
testSelectTargetWindowForMonitor();
testFencedCssUpsertAndRemove();
testTitleFormattingDesktopAndActivities();
testIsOverviewActive();

print(`ALL ${passed} TITLEBAR ASSERTIONS PASSED`);
