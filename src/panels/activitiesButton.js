import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

const INACTIVE_WORKSPACE_DOT_SCALE = 0.75;

const SecondaryWorkspaceDot = GObject.registerClass({
    Properties: {
        'expansion': GObject.ParamSpec.double(
            'expansion',
            null,
            null,
            GObject.ParamFlags.READWRITE,
            0.0,
            1.0,
            0.0
        ),
        'width-multiplier': GObject.ParamSpec.double(
            'width-multiplier',
            null,
            null,
            GObject.ParamFlags.READWRITE,
            1.0,
            10.0,
            1.0
        ),
    },
}, class SecondaryWorkspaceDot extends Clutter.Actor {
    _init(params = {}) {
        super._init({
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
            ...params,
        });

        this._dot = new St.Widget({
            style_class: 'workspace-dot',
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
            request_mode: Clutter.RequestMode.WIDTH_FOR_HEIGHT,
        });
        this.add_child(this._dot);

        this.connect('notify::width-multiplier', () => this.queue_relayout());
        this.connect('notify::expansion', () => {
            this._updateVisuals();
            this.queue_relayout();
        });

        this._destroying = false;
        this._updateVisuals();
    }

    _updateVisuals() {
        const { expansion } = this;

        this._dot.set({
            opacity: Util.lerp(0.50, 1.0, expansion) * 255,
            scale_x: Util.lerp(INACTIVE_WORKSPACE_DOT_SCALE, 1.0, expansion),
            scale_y: Util.lerp(INACTIVE_WORKSPACE_DOT_SCALE, 1.0, expansion),
        });
    }

    vfunc_get_preferred_width(forHeight) {
        const factor = Util.lerp(1.0, this.widthMultiplier, this.expansion);
        return this._dot.get_preferred_width(forHeight).map(v => Math.round(v * factor));
    }

    vfunc_get_preferred_height(forWidth) {
        return this._dot.get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        box.set_origin(0, 0);
        this._dot.allocate(box);
    }

    scaleIn() {
        this.set({
            scale_x: 0,
            scale_y: 0,
        });

        this.ease({
            duration: 500,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            scale_x: 1.0,
            scale_y: 1.0,
        });
    }

    scaleOutAndDestroy() {
        this._destroying = true;

        this.ease({
            duration: 500,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            scale_x: 0.0,
            scale_y: 0.0,
            onComplete: () => this.destroy(),
        });
    }

    get destroying() {
        return this._destroying;
    }
});

const SecondaryWorkspaceIndicators = GObject.registerClass(
class SecondaryWorkspaceIndicators extends St.BoxLayout {
    _init() {
        super._init();

        this._workspacesAdjustment = Main.createWorkspacesAdjustment(this);
        this._workspacesAdjustment.connectObject(
            'notify::value', () => this._updateExpansion(),
            'notify::upper', () => this._recalculateDots(),
            this
        );

        for (let i = 0; i < this._workspacesAdjustment.upper; i++)
            this.insert_child_at_index(new SecondaryWorkspaceDot(), i);

        this._updateExpansion();
    }

    _getActiveIndicators() {
        return this.get_children().filter(indicator => !indicator.destroying);
    }

    _recalculateDots() {
        const activeIndicators = this._getActiveIndicators();
        const nIndicators = activeIndicators.length;
        const targetIndicators = this._workspacesAdjustment.upper;

        let remaining = Math.abs(nIndicators - targetIndicators);
        while (remaining--) {
            if (nIndicators < targetIndicators) {
                const indicator = new SecondaryWorkspaceDot();
                this.add_child(indicator);
                indicator.scaleIn();
            } else {
                const indicator = activeIndicators[nIndicators - remaining - 1];
                indicator.scaleOutAndDestroy();
            }
        }

        this._updateExpansion();
    }

    _updateExpansion() {
        const nIndicators = this._getActiveIndicators().length;
        const activeWorkspace = this._workspacesAdjustment.value;

        let widthMultiplier;
        if (nIndicators <= 2)
            widthMultiplier = 3.625;
        else if (nIndicators <= 5)
            widthMultiplier = 3.25;
        else
            widthMultiplier = 2.75;

        this.get_children().forEach((indicator, index) => {
            const distance = Math.abs(index - activeWorkspace);
            const nextExpansion = Math.clamp(1 - distance, 0, 1);
            if (indicator.expansion !== nextExpansion)
                indicator.expansion = nextExpansion;
            if (indicator.widthMultiplier !== widthMultiplier)
                indicator.widthMultiplier = widthMultiplier;
        });
    }
});

/**
 * Native workspace-dot Activities button for secondary top panels.
 */
export const SecondaryActivitiesButton = GObject.registerClass(
class SecondaryActivitiesButton extends PanelMenu.Button {
    _init() {
        super._init(0.0, null, true);

        this.set({
            name: 'panelActivities',
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            accessible_name: _('Activities'),
        });
        this.add_style_class_name('mms-activities-button');

        this.add_child(new SecondaryWorkspaceIndicators());

        if (Main.overview.visible)
            this.add_style_pseudo_class('checked');

        Main.overview.connectObject(
            'showing', () => this.add_style_pseudo_class('checked'),
            'hiding', () => this.remove_style_pseudo_class('checked'),
            this
        );

        if (typeof Clutter.ClickGesture === 'function') {
            this._clickGesture = new Clutter.ClickGesture();
            this._clickGesture.connect('recognize', () => this._toggleOverview());
            this.add_action(this._clickGesture);
        } else {
            this.connect('button-press-event', () => {
                this._toggleOverview();
                return Clutter.EVENT_STOP;
            });
        }
    }

    _toggleOverview() {
        if (Main.overview.shouldToggleByCornerOrButton())
            Main.overview.toggle();
    }

    vfunc_scroll_event(event) {
        return Main.wm.handleWorkspaceScroll(event);
    }

    _onDestroy() {
        Main.overview?.disconnectObject(this);
        super._onDestroy();
    }
});
