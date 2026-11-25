import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { LayoutManager } from './src/layout/layoutManager.js';
import { OverviewAppGridManager } from './src/panels/overviewAppGridManager.js';
import { PanelManager } from './src/panels/panelManager.js';
import { PlacementManager } from './src/placement/placementManager.js';
import { RuntimeStatePublisher } from './src/shared/runtimeStatePublisher.js';
import { TitlebarManager } from './src/titlebar/titlebarManager.js';

export default class MultiMonitorSuiteExtension extends Extension {
    constructor(metadata) {
        super(metadata);
        this._settings = null;
        this._statePublisher = null;
        this._panelManager = null;
        this._overviewAppGridManager = null;
        this._layoutManager = null;
        this._placementManager = null;
        this._titlebarManager = null;
    }

    enable() {
        this._settings = this.getSettings();
        this._statePublisher = new RuntimeStatePublisher(this._settings);
        this._panelManager = new PanelManager(this._settings);
        this._overviewAppGridManager = new OverviewAppGridManager(this._settings);
        this._layoutManager = new LayoutManager(this._settings, this._panelManager, this._statePublisher);
        this._placementManager = new PlacementManager(this._settings, this._panelManager, this._statePublisher);
        this._titlebarManager = new TitlebarManager(
            this.path,
            this._settings,
            this._panelManager,
            this._layoutManager,
            this._placementManager
        );

        this._panelManager.enable();
        this._overviewAppGridManager.enable();
        this._placementManager.enable();
        this._layoutManager.enable({ deferInitialReconcile: true });
        this._titlebarManager.enable({ deferLayoutReconcile: true });
        this._layoutManager.startInitialReconcile();
    }

    disable() {
        const isLocked = Boolean(Main.sessionMode?.isLocked);

        if (this._titlebarManager) {
            this._titlebarManager.destroy({ preserveDecorations: isLocked });
            this._titlebarManager = null;
        }

        if (this._placementManager) {
            this._placementManager.destroy();
            this._placementManager = null;
        }

        if (this._layoutManager) {
            this._layoutManager.destroy();
            this._layoutManager = null;
        }

        if (this._overviewAppGridManager) {
            this._overviewAppGridManager.destroy();
            this._overviewAppGridManager = null;
        }

        if (this._panelManager) {
            this._panelManager.destroy();
            this._panelManager = null;
        }

        if (this._statePublisher) {
            this._statePublisher.destroy();
            this._statePublisher = null;
        }

        this._settings = null;
    }
}
