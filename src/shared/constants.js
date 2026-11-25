export const KEY_ENABLE_SECONDARY_PANELS = 'enable-secondary-panels';
export const KEY_DISABLED_MONITOR_CONNECTORS = 'disabled-monitor-connectors';
export const KEY_PANEL_HEIGHT = 'panel-height';
export const KEY_APPLY_HEIGHT_TO_PRIMARY = 'apply-height-to-primary';
export const KEY_HOT_CORNERS_ALL = 'enable-hot-corners-all-monitors';
export const KEY_APP_GRID_ON_ACTIVE_MONITOR = 'app-grid-on-active-monitor';
export const KEY_ADAPTIVE_PANEL_ALLOCATION = 'adaptive-panel-allocation';
export const KEY_REDUCE_PANEL_SPACING = 'reduce-panel-spacing';
export const KEY_NOTIFICATIONS_POSITION = 'notifications-position';
export const KEY_MANAGE_PRIMARY_LAYOUT = 'manage-primary-panel-layout';
export const KEY_DEFAULT_NEW_TARGET = 'default-new-indicator-target';
export const KEY_INDICATOR_LAYOUT_JSON = 'indicator-layout-json';
export const KEY_DISCOVERED_STATE_JSON = 'discovered-state-json';
export const KEY_LAYOUT_RESET_NONCE = 'layout-reset-nonce';

export const KEY_ENABLE_WINDOW_PLACEMENT = 'enable-window-placement';
export const KEY_DEFAULT_WINDOW_POLICY = 'default-window-monitor-policy';
export const KEY_KEEP_DIALOGS_ON_PARENT = 'keep-dialogs-on-parent-monitor';
export const KEY_AUTOFOCUS_WINDOWS = 'autofocus-windows';
export const KEY_WINDOW_PLACEMENT_RULES_JSON = 'window-placement-rules-json';
export const KEY_REMEMBERED_WINDOW_MONITORS_JSON = 'remembered-window-monitors-json';
export const KEY_ENABLE_MOVE_WINDOW_SHORTCUT = 'enable-move-window-shortcut';
export const KEY_MOVE_WINDOW_OTHER_MONITOR = 'move-window-other-monitor';

export const KEY_ENABLE_TITLEBAR_MERGE = 'enable-titlebar-merge';
export const KEY_SHOW_WINDOW_CONTROLS_MODE = 'show-window-controls-mode';
export const KEY_WINDOW_CONTROLS_STYLE = 'window-controls-style';
export const KEY_SHOW_WINDOW_TITLE_MODE = 'show-window-title-mode';
export const KEY_WINDOW_TITLE_FORMAT = 'window-title-format';
export const KEY_WINDOW_TITLE_SHOW_ICON = 'window-title-show-icon';
export const KEY_WINDOW_TITLE_COLORED_ICON = 'window-title-colored-icon';
export const KEY_WINDOW_TITLE_ICON_SIZE = 'window-title-icon-size';
export const KEY_WINDOW_TITLE_ELLIPSIZE_MODE = 'window-title-ellipsize-mode';
export const KEY_WINDOW_TITLE_MAX_WIDTH = 'window-title-max-width';
export const KEY_SHOW_DESKTOP_LABEL = 'show-desktop-label';
export const KEY_DESKTOP_LABEL_TEXT = 'desktop-label-text';
export const KEY_HIDE_ACTIVITIES_BUTTON = 'hide-activities-button';
export const KEY_HIDE_WINDOW_TITLEBARS_MODE = 'hide-window-titlebars-mode';
export const KEY_PANEL_DOUBLE_CLICK_ACTION = 'panel-double-click-action';
export const KEY_PANEL_MIDDLE_CLICK_ACTION = 'panel-middle-click-action';
export const KEY_PANEL_RIGHT_CLICK_ACTION = 'panel-right-click-action';

export const ROLE_WINDOW_CONTROLS = 'mmsWindowControls';
export const ROLE_WINDOW_TITLE = 'mmsWindowTitle';

export const ZONES = ['left', 'center', 'right'];
export const TARGETS = ['primary', 'secondary', 'both', 'hidden'];
export const NOTIFICATION_POSITIONS = ['center', 'left', 'right'];

export const PLACEMENT_POLICIES = ['system', 'cursor', 'primary', 'focused', 'remember'];
export const RULE_MATCH_TYPES = ['any', 'appId', 'wmClass', 'title'];
export const RULE_TARGETS = ['primary', 'cursor', 'focused', 'remember'];

export const TITLEBAR_MODES = ['always', 'maximized', 'tiled', 'both', 'never'];
export const HIDE_TITLEBAR_MODES = ['never', 'maximized', 'tiled', 'both', 'always'];
export const WINDOW_CONTROLS_STYLES = ['nordic', 'catppuccin', 'macos', 'yaru', 'symbolic', 'colored-symbolic'];
export const WINDOW_TITLE_FORMATS = ['title', 'app-title', 'app'];
export const WINDOW_TITLE_ELLIPSIZE_MODES = ['end', 'middle', 'start'];
export const HIDE_ACTIVITIES_MODES = ['never', 'auto', 'always'];
export const PANEL_DOUBLE_CLICK_ACTIONS = ['none', 'toggle-maximize'];
export const PANEL_MIDDLE_CLICK_ACTIONS = ['none', 'minimize', 'lower'];
export const PANEL_RIGHT_CLICK_ACTIONS = ['none', 'menu', 'minimize', 'lower'];

export const BUILTIN_ROLES = new Set([
    'activities',
    'dateMenu',
    'quickSettings',
    'keyboard',
    'a11y',
    'dwellClick',
    'screenRecording',
    'screenSharing',
]);

export const BUILTIN_BOTH_DEFAULT_ROLES = new Set([
    'activities',
    'dateMenu',
    'quickSettings',
    ROLE_WINDOW_CONTROLS,
    ROLE_WINDOW_TITLE,
]);

export const KNOWN_DISPLAY_NAMES = {
    activities: 'Activities',
    dateMenu: 'Date & Clock',
    quickSettings: 'Quick Settings',
    mmsWindowControls: 'Window Controls (Per-Monitor)',
    mmsWindowTitle: 'Window Title (Per-Monitor)',
    keyboard: 'Keyboard / Input Source',
    a11y: 'Accessibility',
    dwellClick: 'Dwell Click',
    screenRecording: 'Screen Recording',
    screenSharing: 'Screen Sharing',
    vitalsMenu: 'Vitals System Monitor',
    'Clipboard History Indicator': 'Clipboard History',
    TrayIconsReloaded: 'Tray Icons Reloaded',
    'focused-window-indicator': 'Focused Window Title',
    uniteAppMenu: 'Unite App Menu',
    uniteWindowControls: 'Unite Window Controls',
    uniteDesktopLabel: 'Unite Desktop Label',
    'workspace-indicator': 'Workspace Indicator',
    'hass-extension': 'Home Assistant',
    BingWallpaperIndicator: 'Bing Wallpaper',
    lockkeys: 'Lock Keys',
    caffeine: 'Caffeine',
    'simple-weather@romanlefler.com': 'Simple Weather',
    'docker@stickman_0x00.com': 'Docker',
    'bluetooth-battery@michalw.github.com': 'Bluetooth Battery',
    'gamemodeshellextension@trsnaqe.com': 'GameMode',
    'nowplaying@epogonii.github.io': 'Now Playing',
    'ds4battery@slie.ru': 'DualShock Battery',
};
