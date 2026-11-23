import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { buildLayoutPage } from './src/prefs/layoutPage.js';
import { buildPanelsPage } from './src/prefs/panelsPage.js';
import { buildPlacementPage } from './src/prefs/placementPage.js';
import { buildTitlebarPage } from './src/prefs/titlebarPage.js';

export default class MultiMonitorSuitePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        window.set_default_size(840, 760);
        window.add(buildLayoutPage(settings, window));
        window.add(buildPanelsPage(settings));
        window.add(buildPlacementPage(settings, window));
        window.add(buildTitlebarPage(settings));
    }
}
