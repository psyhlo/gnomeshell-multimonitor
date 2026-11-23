import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as CtrlAltTab from 'resource:///org/gnome/shell/ui/ctrlAltTab.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { computePanelBoxAllocation } from '../shared/panelAllocation.js';

/**
 * Allocates left, center, and right boxes of a GNOME Shell top panel with optional
 * adaptive space sharing when either side overflows half the panel width.
 *
 * @param {St.Widget} panel
 * @param {Clutter.ActorBox} box
 * @param {boolean} [adaptive=true]
 */
export function allocatePanelChildren(panel, box, adaptive = true) {
    panel.set_allocation(box);

    const allocWidth = box.x2 - box.x1;
    const allocHeight = box.y2 - box.y1;

    const [, leftNaturalWidth] = panel._leftBox.get_preferred_width(-1);
    const [, centerNaturalWidth] = panel._centerBox.get_preferred_width(-1);
    const [, rightNaturalWidth] = panel._rightBox.get_preferred_width(-1);

    const monitor = Main.layoutManager.findMonitorForActor(panel);
    let centerOffset = 0;
    if (monitor && monitor.index >= 0) {
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        if (workArea)
            centerOffset = 2 * (workArea.x - monitor.x) + workArea.width - monitor.width;
    }

    const isRtl = panel.get_text_direction() === Clutter.TextDirection.RTL;
    const { left, center, right } = computePanelBoxAllocation({
        allocWidth,
        leftNaturalWidth,
        centerNaturalWidth,
        rightNaturalWidth,
        centerOffset,
        isRtl,
        adaptive,
    });

    const childBox = new Clutter.ActorBox();
    childBox.y1 = 0;
    childBox.y2 = allocHeight;

    childBox.x1 = left.x1;
    childBox.x2 = left.x2;
    panel._leftBox.allocate(childBox);

    childBox.x1 = center.x1;
    childBox.x2 = center.x2;
    panel._centerBox.allocate(childBox);

    childBox.x1 = right.x1;
    childBox.x2 = right.x2;
    panel._rightBox.allocate(childBox);
}

/**
 * Native secondary top panel placed inside a Chrome-tracked `panelBox` wrapper
 * matching GNOME Shell's primary Panel structure for theme and Blur my Shell compatibility.
 */
export const SecondaryPanel = GObject.registerClass(
class SecondaryPanel extends St.Widget {
    _init(monitorDescriptor, settings, customHeight = 0, adaptiveAllocation = true, compactSpacing = false) {
        super._init({
            name: 'panel',
            reactive: true,
            x_expand: true,
            y_expand: true,
        });

        this._settings = settings;
        this._monitor = monitorDescriptor;
        this.monitorIndex = monitorDescriptor.index;
        this.connector = monitorDescriptor.connector;
        this._customHeight = customHeight;
        this._adaptiveAllocation = Boolean(adaptiveAllocation);
        this._compactSpacing = false;
        this._lastResolvedHeight = 0;
        this._destroyed = false;
        this._sessionStyle = null;
        this._blurIdleId = 0;
        this._heightSyncIdleId = 0;

        this.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);

        this.statusArea = {};
        this.menuManager = new PopupMenu.PopupMenuManager(this);

        this._leftBox = new St.BoxLayout({ name: 'panelLeft' });
        this.add_child(this._leftBox);
        this._centerBox = new St.BoxLayout({ name: 'panelCenter' });
        this.add_child(this._centerBox);
        this._rightBox = new St.BoxLayout({ name: 'panelRight' });
        this.add_child(this._rightBox);

        this.panelBox = new St.BoxLayout({
            name: 'panelBox',
            orientation: Clutter.Orientation.VERTICAL,
        });
        Main.layoutManager.addChrome(this.panelBox, {
            affectsStruts: true,
            trackFullscreen: true,
        });

        const primaryPanelBox = Main.layoutManager.panelBox;
        if (primaryPanelBox?.get_parent() === Main.uiGroup && this.panelBox.get_parent() === Main.uiGroup)
            Main.uiGroup.set_child_below_sibling(this.panelBox, primaryPanelBox);

        this.panelBox.add_child(this);
        this._applyBoxGeometry();

        Main.ctrlAltTabManager.addGroup(
            this,
            _('Top Bar'),
            'shell-focus-top-bar-symbolic',
            { sortGroup: CtrlAltTab.SortGroup.TOP }
        );

        this._installWindowDragAction();
        this._connectShellSignals();
        this._syncSessionStyle();
        this._syncSolidStyle();
        this.setCompactSpacing(compactSpacing);
        if (Main.overview.visible)
            this.add_style_pseudo_class('overview');
    }

    _installWindowDragAction() {
        if (typeof Clutter.ClickGesture !== 'function')
            return;

        this._clickGesture = new Clutter.ClickGesture({
            recognize_on_press: true,
        });
        this._clickGesture.connect('recognize', () => this._onWindowDragGestureRecognize());
        this.add_action_full('window-drag', Clutter.EventPhase.TARGET, this._clickGesture);
    }

    _connectShellSignals() {
        Main.overview.connectObject(
            'showing', () => this.add_style_pseudo_class('overview'),
            'hiding', () => this.remove_style_pseudo_class('overview'),
            this
        );

        const onHeightMaybeChanged = () => this._scheduleHeightSync();

        Main.layoutManager.panelBox?.connectObject(
            'notify::height', onHeightMaybeChanged,
            this
        );

        Main.panel?.connectObject(
            'notify::allocation', onHeightMaybeChanged,
            'notify::height', onHeightMaybeChanged,
            'notify::style-class', () => this._syncSolidStyle(),
            this
        );

        global.display.connectObject(
            'workareas-changed', () => {
                if (!this._destroyed)
                    this.queue_relayout();
            },
            this
        );
    }

    _resolveHeight() {
        if (this._customHeight > 0)
            return this._customHeight;

        const boxHeight = Math.round(Main.layoutManager.panelBox?.get_allocation_box?.()?.get_height?.() ?? 0);
        const panelHeight = Math.round(Main.panel?.get_allocation_box?.()?.get_height?.() ?? 0);
        const mainHeight = Math.max(boxHeight, panelHeight, Math.round(Main.layoutManager.panelBox?.height ?? 0));
        if (mainHeight > 0)
            return mainHeight;

        const [, natHeight] = super.vfunc_get_preferred_height(-1);
        return natHeight > 0 ? natHeight : 32;
    }

    _applyBoxGeometry() {
        if (this._destroyed || !this.panelBox || !this._monitor)
            return;

        const height = this._resolveHeight();
        this._lastResolvedHeight = height;
        this.panelBox.set_position(this._monitor.x, this._monitor.y);
        this.panelBox.set_size(this._monitor.width, height);
        this.set_height(this._customHeight > 0 ? this._customHeight : -1);
    }

    get isDestroyed() {
        return this._destroyed;
    }

    _scheduleHeightSync() {
        if (this._destroyed || this._customHeight > 0 || this._heightSyncIdleId)
            return;

        this._heightSyncIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._heightSyncIdleId = 0;
            if (!this._destroyed && this._resolveHeight() !== this._lastResolvedHeight)
                this._syncHeight();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncHeight() {
        this._applyBoxGeometry();
        if (!this._destroyed)
            this.queue_relayout();
    }

    _syncSessionStyle() {
        if (this._destroyed)
            return;

        if (this._sessionStyle) {
            this.remove_style_class_name(this._sessionStyle);
            this._sessionStyle = null;
        }

        this._sessionStyle = Main.sessionMode.panelStyle ?? null;
        if (this._sessionStyle)
            this.add_style_class_name(this._sessionStyle);
    }

    _isBlurMyShellManagingThisPanel() {
        const panelBlur = global.blur_my_shell?._panel_blur;
        if (!panelBlur?.enabled)
            return false;

        return panelBlur.actors_list?.some(entry => entry?.widgets?.panel === this) ?? false;
    }

    _syncSolidStyle() {
        if (this._destroyed || this._isBlurMyShellManagingThisPanel())
            return;

        if (Main.panel?.has_style_class_name?.('solid'))
            this.add_style_class_name('solid');
        else
            this.remove_style_class_name('solid');
    }

    _scheduleBlurMyShellDiscovery() {
        if (this._destroyed || this._blurIdleId)
            return;

        this._blurIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._blurIdleId = 0;
            if (this._destroyed || !this.mapped)
                return GLib.SOURCE_REMOVE;

            try {
                const panelBlur = global.blur_my_shell?._panel_blur;
                if (panelBlur?.enabled && typeof panelBlur.maybe_blur_panel === 'function')
                    panelBlur.maybe_blur_panel(this);
            } catch (_e) {
            }

            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_map() {
        super.vfunc_map();
        this._applyBoxGeometry();
        this._scheduleBlurMyShellDiscovery();
    }

    vfunc_get_preferred_width(_forHeight) {
        const width = this._monitor?.width ?? 0;
        return [0, width];
    }

    vfunc_get_preferred_height(forWidth) {
        if (this._customHeight > 0)
            return [this._customHeight, this._customHeight];

        const boxHeight = Math.round(Main.layoutManager.panelBox?.get_allocation_box?.()?.get_height?.() ?? 0);
        const panelHeight = Math.round(Main.panel?.get_allocation_box?.()?.get_height?.() ?? 0);
        const mainHeight = Math.max(boxHeight, panelHeight, Math.round(Main.layoutManager.panelBox?.height ?? 0));
        if (mainHeight > 0)
            return [mainHeight, mainHeight];

        return super.vfunc_get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        allocatePanelChildren(this, box, this._adaptiveAllocation);
    }

    /**
     * Enables or disables adaptive space sharing for this panel's zone boxes.
     *
     * @param {boolean} enabled
     */
    setAdaptiveAllocation(enabled) {
        if (this._destroyed)
            return;

        const next = Boolean(enabled);
        if (this._adaptiveAllocation === next)
            return;

        this._adaptiveAllocation = next;
        this.queue_relayout();
    }

    /**
     * Toggles compact horizontal padding and spacing on this secondary panel.
     *
     * @param {boolean} enabled
     */
    setCompactSpacing(enabled) {
        if (this._destroyed)
            return;

        const next = Boolean(enabled);
        if (this._compactSpacing === next)
            return;

        this._compactSpacing = next;
        if (next)
            this.add_style_class_name('mms-compact-panel');
        else
            this.remove_style_class_name('mms-compact-panel');
        this.queue_relayout();
    }

    _getDraggableWindowForPosition(stageX) {
        const workspace = global.workspace_manager.get_active_workspace();
        const windows = workspace.list_windows();
        const stacked = global.display.sort_windows_by_stacking(windows).reverse();

        return stacked.find(metaWindow => {
            if (metaWindow.get_monitor() !== this.monitorIndex)
                return false;
            if (!metaWindow.showing_on_its_workspace())
                return false;
            if (metaWindow.get_window_type() === Meta.WindowType.DESKTOP)
                return false;
            if (!metaWindow.maximized_vertically)
                return false;

            const rect = metaWindow.get_frame_rect();
            return stageX > rect.x && stageX < rect.x + rect.width;
        }) ?? null;
    }

    _beginWindowDrag(dragWindow, event, coords) {
        try {
            const backend = global.stage.get_context?.().get_backend?.();
            const sprite = backend?.get_sprite?.(global.stage, event) ?? null;
            if (sprite) {
                dragWindow.begin_grab_op(
                    Meta.GrabOp.MOVING,
                    sprite,
                    event?.get_time?.() ?? global.get_current_time(),
                    coords
                );
                return true;
            }
        } catch (_e) {
        }

        try {
            dragWindow.begin_grab_op(
                Meta.GrabOp.MOVING,
                event?.get_device?.() ?? null,
                event?.get_event_sequence?.() ?? null,
                event?.get_time?.() ?? global.get_current_time(),
                coords
            );
            return true;
        } catch (_e) {
            return false;
        }
    }

    _onWindowDragGestureRecognize() {
        if (Main.modalCount > 0 || !this._clickGesture)
            return;

        const event = this._clickGesture.get_point_event(0);
        if (typeof event?.get_button === 'function' && event.get_button() !== 1)
            return;

        const coords = this._clickGesture.get_coords_abs();
        const dragWindow = this._getDraggableWindowForPosition(coords.x);
        if (!dragWindow)
            return;

        this._beginWindowDrag(dragWindow, event, coords);
    }

    vfunc_button_press_event(event) {
        if (this._clickGesture || Main.modalCount > 0 || event.get_button() !== 1)
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const dragWindow = this._getDraggableWindowForPosition(x);
        if (!dragWindow)
            return Clutter.EVENT_PROPAGATE;

        const coords = new Graphene.Point({ x, y });
        return this._beginWindowDrag(dragWindow, event, coords)
            ? Clutter.EVENT_STOP
            : Clutter.EVENT_PROPAGATE;
    }

    /**
     * Returns the left, center, or right box container of this panel.
     *
     * @param {string} zone
     * @returns {St.BoxLayout}
     */
    getBox(zone) {
        switch (zone) {
        case 'center':
            return this._centerBox;
        case 'right':
            return this._rightBox;
        case 'left':
        default:
            return this._leftBox;
        }
    }

    /**
     * Updates monitor geometry and custom height after monitor changes or settings edits.
     *
     * @param {object} monitorDescriptor
     * @param {number} customHeight
     */
    updateGeometry(monitorDescriptor, customHeight = 0) {
        if (this._destroyed)
            return;

        this._monitor = monitorDescriptor;
        this.monitorIndex = monitorDescriptor.index;
        this.connector = monitorDescriptor.connector;
        this._customHeight = customHeight;

        this._applyBoxGeometry();
        this.queue_relayout();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;

        if (this._blurIdleId) {
            GLib.source_remove(this._blurIdleId);
            this._blurIdleId = 0;
        }

        if (this._heightSyncIdleId) {
            GLib.source_remove(this._heightSyncIdleId);
            this._heightSyncIdleId = 0;
        }

        Main.overview?.disconnectObject(this);
        Main.layoutManager.panelBox?.disconnectObject(this);
        Main.sessionMode?.disconnectObject(this);
        Main.panel?.disconnectObject(this);
        global.display?.disconnectObject(this);

        try {
            Main.ctrlAltTabManager.removeGroup(this);
        } catch (_e) {
        }

        const box = this.panelBox;
        this.panelBox = null;

        if (box) {
            try {
                Main.layoutManager.removeChrome(box);
            } catch (_e) {
            }
            if (box.contains(this))
                box.remove_child(this);
            box.destroy();
        }

        super.destroy();
    }
});
