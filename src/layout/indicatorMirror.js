import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Event-driven proxy button that mirrors primary panel indicators using native
 * St.Icon / St.Label widgets (falling back to height-clamped Clutter.Clone for custom
 * drawing actors) and forwards clicks, PopupMenus, and scroll events natively.
 */
export const MirroredIndicatorButton = GObject.registerClass(
class MirroredIndicatorButton extends PanelMenu.Button {
    _init(sourceRole, sourceIndicator) {
        super._init(0.0, null, true);

        this._sourceRole = sourceRole;
        this._sourceIndicator = sourceIndicator;
        this._sourceContainer = sourceIndicator?.container ?? sourceIndicator;
        this._destroyed = false;
        this._childTrackers = [];
        this._cloneSyncCallbacks = [];
        this._idleSyncId = 0;
        this._rebuildIdleId = 0;
        this._activeMenu = null;
        this._menuOpenChangedId = 0;
        this._menuClosedId = 0;
        this._menuPointerVisibleId = 0;
        this._menuPointerActor = null;
        this._expectingMirrorOpen = false;

        this.reactive = true;
        this.can_focus = true;
        this.track_hover = true;

        this._box = new St.BoxLayout({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: false,
        });
        this.add_child(this._box);

        this._syncSourceStyleClasses();
        this._installInteraction();
        this._connectSourceSignals();
        this._rebuildClones();
        this._syncVisibility();
    }

    _installInteraction() {
        if (typeof Clutter.ClickGesture === 'function') {
            this._mmsClickGesture = new Clutter.ClickGesture({
                recognize_on_press: true,
            });
            this._mmsClickGesture.connect('recognize', () => {
                const event = this._mmsClickGesture.get_point_event?.(0) ?? Clutter.get_current_event?.() ?? null;
                this._activateSource(event);
            });
            this.add_action(this._mmsClickGesture);
        } else {
            this.connect('button-press-event', (_actor, event) => {
                this._activateSource(event);
                return Clutter.EVENT_STOP;
            });
        }
    }

    _syncSourceStyleClasses() {
        if (this._destroyed || !this._sourceIndicator)
            return;

        const raw = this._sourceIndicator.get_style_class_name?.() ?? '';
        const sourceClasses = raw.split(/\s+/).filter(Boolean);
        const combined = new Set(['panel-button', 'mms-mirrored-indicator', ...sourceClasses]);
        const nextClassName = Array.from(combined).join(' ');

        if (this.get_style_class_name?.() !== nextClassName)
            this.set_style_class_name(nextClassName);
    }

    _connectSourceSignals() {
        if (!this._sourceIndicator)
            return;

        this._sourceIndicator.connectObject(
            'child-added', () => this._scheduleRebuildClones(),
            'child-removed', () => this._scheduleRebuildClones(),
            'notify::style-class', () => this._syncSourceStyleClasses(),
            'notify::visible', () => this._syncVisibility(),
            'destroy', () => this.destroy(),
            this
        );

        if (this._sourceContainer && this._sourceContainer !== this._sourceIndicator) {
            this._sourceContainer.connectObject(
                'notify::visible', () => this._syncVisibility(),
                'destroy', () => this.destroy(),
                this
            );
        }
    }

    _trackChildSignal(actor, signalName, callback) {
        if (!actor?.connect)
            return;

        try {
            const signalId = actor.connect(signalName, callback);
            this._childTrackers.push({ actor, signalId });
        } catch (_e) {
        }
    }

    _isEffectivelyVisible(actor, stopActor = null) {
        let current = actor;
        while (current) {
            if (current.visible === false)
                return false;
            if (current === stopActor)
                return true;
            current = current.get_parent?.() ?? null;
        }
        return true;
    }

    _inspectSourceTree(root) {
        const containers = [];
        const leaves = [];
        const hiddenUnsupportedActors = [];
        const visited = new Set();
        let hasUnsupportedPaintedChild = false;

        const walk = actor => {
            if (!actor || visited.has(actor))
                return;
            visited.add(actor);

            if (actor instanceof St.Icon || actor instanceof St.Label) {
                leaves.push(actor);
                return;
            }

            const isUnsupportedType =
                actor instanceof St.DrawingArea ||
                actor instanceof St.ScrollView ||
                actor instanceof St.Entry ||
                actor instanceof Clutter.Clone ||
                (actor !== root && actor instanceof St.Button);

            if (isUnsupportedType) {
                if (this._isEffectivelyVisible(actor, root))
                    hasUnsupportedPaintedChild = true;
                else
                    hiddenUnsupportedActors.push(actor);
                return;
            }

            containers.push(actor);
            const children = actor.get_children?.() ?? [];
            for (const child of children)
                walk(child);
        };

        walk(root);

        return {
            containers,
            leaves,
            hiddenUnsupportedActors,
            hasUnsupportedPaintedChild,
        };
    }

    _scheduleRebuildClones() {
        if (this._destroyed || this._rebuildIdleId)
            return;

        this._rebuildIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildIdleId = 0;
            if (!this._destroyed)
                this._rebuildClones();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleCloneSync() {
        if (this._destroyed || this._idleSyncId || this._cloneSyncCallbacks.length === 0)
            return;

        this._idleSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleSyncId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;

            for (const syncFn of this._cloneSyncCallbacks)
                syncFn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearChildTrackers() {
        if (this._idleSyncId) {
            GLib.source_remove(this._idleSyncId);
            this._idleSyncId = 0;
        }
        this._cloneSyncCallbacks = [];

        for (const { actor, signalId } of this._childTrackers) {
            try {
                actor.disconnect(signalId);
            } catch (_e) {
            }
        }
        this._childTrackers = [];
    }

    _rebuildClones() {
        if (this._destroyed || !this._sourceIndicator)
            return;

        if (this._rebuildIdleId) {
            GLib.source_remove(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }

        this._clearChildTrackers();
        this._box.destroy_all_children();

        const inspection = this._inspectSourceTree(this._sourceIndicator);
        if (!inspection.hasUnsupportedPaintedChild && inspection.leaves.length > 0)
            this._buildNativeMirrors(inspection);
        else
            this._buildFallbackClones();
    }

    _buildNativeMirrors(inspection) {
        const rootChildren = this._sourceIndicator.get_children?.() ?? [];
        const primaryChildBox =
            rootChildren.length === 1 && rootChildren[0] instanceof St.BoxLayout
                ? rootChildren[0]
                : null;

        const initialBoxStyle = primaryChildBox?.get_style_class_name?.() ?? '';
        if (this._box.get_style_class_name?.() !== initialBoxStyle)
            this._box.set_style_class_name(initialBoxStyle);
        this._box.clip_to_allocation = false;

        if (primaryChildBox) {
            this._trackChildSignal(primaryChildBox, 'notify::style-class', () => {
                if (this._destroyed)
                    return;
                const nextStyle = primaryChildBox.get_style_class_name?.() ?? '';
                if (this._box.get_style_class_name?.() !== nextStyle)
                    this._box.set_style_class_name(nextStyle);
            });
        }

        const onTreeChanged = () => this._scheduleRebuildClones();
        const onLeafChanged = () => this._scheduleCloneSync();

        for (const container of inspection.containers) {
            if (container === this._sourceIndicator)
                continue;
            this._trackChildSignal(container, 'child-added', onTreeChanged);
            this._trackChildSignal(container, 'child-removed', onTreeChanged);
            this._trackChildSignal(container, 'notify::visible', onLeafChanged);
        }

        for (const actor of inspection.hiddenUnsupportedActors)
            this._trackChildSignal(actor, 'notify::visible', onTreeChanged);

        for (const widget of inspection.leaves) {
            if (widget instanceof St.Icon) {
                const iconCopy = new St.Icon({
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: false,
                    visible: false,
                });

                const syncIcon = () => {
                    if (this._destroyed || !widget || !iconCopy)
                        return;

                    try {
                        const nextStyleClass = widget.get_style_class_name?.() || 'system-status-icon';
                        if (iconCopy.get_style_class_name?.() !== nextStyleClass)
                            iconCopy.set_style_class_name(nextStyleClass);

                        const nextInlineStyle = widget.get_style?.() ?? null;
                        if (iconCopy.get_style?.() !== nextInlineStyle)
                            iconCopy.set_style(nextInlineStyle);

                        if (widget.gicon) {
                            if (iconCopy.gicon !== widget.gicon)
                                iconCopy.gicon = widget.gicon;
                        } else {
                            if (iconCopy.gicon)
                                iconCopy.gicon = null;
                            const nextIconName = widget.icon_name || '';
                            if (iconCopy.icon_name !== nextIconName)
                                iconCopy.icon_name = nextIconName;
                        }

                        const nextSize = widget.icon_size > 0 ? widget.icon_size : -1;
                        if (iconCopy.icon_size !== nextSize)
                            iconCopy.icon_size = nextSize;

                        const nextVisible = this._isEffectivelyVisible(widget, this._sourceIndicator);
                        if (iconCopy.visible !== nextVisible)
                            iconCopy.visible = nextVisible;
                    } catch (_e) {
                    }
                };

                this._trackChildSignal(widget, 'notify::gicon', onLeafChanged);
                this._trackChildSignal(widget, 'notify::icon-name', onLeafChanged);
                this._trackChildSignal(widget, 'notify::icon-size', onLeafChanged);
                this._trackChildSignal(widget, 'notify::style-class', onLeafChanged);
                this._trackChildSignal(widget, 'notify::style', onLeafChanged);
                this._trackChildSignal(widget, 'notify::visible', onLeafChanged);

                this._cloneSyncCallbacks.push(syncIcon);
                this._box.add_child(iconCopy);
                syncIcon();
            } else if (widget instanceof St.Label) {
                const labelCopy = new St.Label({
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: false,
                    visible: false,
                });
                if (labelCopy.clutter_text)
                    labelCopy.clutter_text.y_align = Clutter.ActorAlign.CENTER;

                const syncLabel = () => {
                    if (this._destroyed || !widget || !labelCopy)
                        return;

                    try {
                        const nextStyleClass = widget.get_style_class_name?.() || '';
                        if (labelCopy.get_style_class_name?.() !== nextStyleClass)
                            labelCopy.set_style_class_name(nextStyleClass);

                        const nextInlineStyle = widget.get_style?.() ?? null;
                        if (labelCopy.get_style?.() !== nextInlineStyle)
                            labelCopy.set_style(nextInlineStyle);

                        const nextText = widget.text ?? '';
                        if (labelCopy.text !== nextText)
                            labelCopy.text = nextText;

                        const nextEllipsize = widget.clutter_text?.ellipsize ?? Pango.EllipsizeMode.NONE;
                        if (labelCopy.clutter_text && labelCopy.clutter_text.ellipsize !== nextEllipsize)
                            labelCopy.clutter_text.ellipsize = nextEllipsize;

                        const nextVisible = this._isEffectivelyVisible(widget, this._sourceIndicator);
                        if (labelCopy.visible !== nextVisible)
                            labelCopy.visible = nextVisible;
                    } catch (_e) {
                    }
                };

                this._trackChildSignal(widget, 'notify::text', onLeafChanged);
                this._trackChildSignal(widget, 'notify::style-class', onLeafChanged);
                this._trackChildSignal(widget, 'notify::style', onLeafChanged);
                this._trackChildSignal(widget, 'notify::visible', onLeafChanged);

                this._cloneSyncCallbacks.push(syncLabel);
                this._box.add_child(labelCopy);
                syncLabel();
            }
        }

        this._scheduleCloneSync();
    }

    _buildFallbackClones() {
        this._box.set_style_class_name('');
        this._box.clip_to_allocation = true;

        const children = this._sourceIndicator.get_children?.() ?? [];
        const onChildChanged = () => this._scheduleCloneSync();

        for (const child of children) {
            if (!child)
                continue;

            const clone = new Clutter.Clone({
                source: child,
                reactive: false,
                visible: false,
                y_align: Clutter.ActorAlign.CENTER,
            });

            let lastW = -1;
            let lastH = -1;
            let lastVisible = false;

            const syncCloneGeometry = () => {
                if (this._destroyed || !child || !clone)
                    return;

                try {
                    const alloc = child.get_allocation_box?.();
                    const w = alloc ? Math.ceil(alloc.get_width()) : 0;
                    const rawH = alloc ? Math.ceil(alloc.get_height()) : 0;
                    const maxH = Math.round(Main.panel?.height || 32);
                    const h = maxH > 0 ? Math.min(rawH, maxH) : rawH;
                    const nextVisible = Boolean(child.visible && w > 0 && h > 0);

                    if (nextVisible && (w !== lastW || h !== lastH)) {
                        lastW = w;
                        lastH = h;
                        clone.set_size(w, h);
                    }

                    if (nextVisible !== lastVisible) {
                        lastVisible = nextVisible;
                        clone.visible = nextVisible;
                    }
                } catch (_e) {
                    if (lastVisible) {
                        lastVisible = false;
                        clone.visible = false;
                    }
                }
            };

            this._trackChildSignal(child, 'notify::allocation', onChildChanged);
            this._trackChildSignal(child, 'notify::visible', onChildChanged);

            this._cloneSyncCallbacks.push(syncCloneGeometry);
            syncCloneGeometry();
            this._box.add_child(clone);
        }

        this._scheduleCloneSync();
    }

    _syncVisibility() {
        if (this._destroyed || !this._sourceIndicator)
            return;

        const indicatorVisible = this._sourceIndicator.visible !== false;
        const containerVisible = this._sourceContainer
            ? this._sourceContainer.visible !== false
            : true;
        const visible = indicatorVisible && containerVisible;

        this.visible = visible;
        if (this.container)
            this.container.visible = visible;
    }

    _getOpenableMenu() {
        const menu = this._sourceIndicator?.menu ?? null;
        if (!menu || menu instanceof PopupMenu.PopupDummyMenu)
            return null;

        if (typeof menu.open !== 'function' && typeof menu.toggle !== 'function')
            return null;

        return menu;
    }

    _disconnectMenuListeners(menu) {
        if (this._menuClosedId && menu) {
            try {
                menu.disconnect(this._menuClosedId);
            } catch (_e) {
            }
        }
        this._menuClosedId = 0;

        if (this._menuPointerVisibleId && this._menuPointerActor) {
            try {
                this._menuPointerActor.disconnect(this._menuPointerVisibleId);
            } catch (_e) {
            }
        }
        this._menuPointerVisibleId = 0;
        this._menuPointerActor = null;

        if (this._menuOpenChangedId && menu) {
            try {
                menu.disconnect(this._menuOpenChangedId);
            } catch (_e) {
            }
        }
        this._menuOpenChangedId = 0;
    }

    _restoreMenuAnchor(menu, { reposition = true } = {}) {
        if (!menu)
            return;

        this._disconnectMenuListeners(menu);

        const original = menu._mmsOriginalSourceActor;
        if (original !== undefined) {
            try {
                menu.sourceActor = original;
                if (reposition && !menu._boxPointer?.visible)
                    menu._boxPointer?.setPosition?.(original, menu._arrowAlignment ?? 0.5);
            } catch (_e) {
            }
            delete menu._mmsOriginalSourceActor;
        }

        if (menu._mmsActiveMirror === this)
            delete menu._mmsActiveMirror;

        if (this._activeMenu === menu)
            this._activeMenu = null;

        if (!this._destroyed)
            this.remove_style_pseudo_class('active');
    }

    _scheduleRestoreAnchorAfterClose(menu) {
        if (!this._destroyed)
            this.remove_style_pseudo_class('active');

        const pointer = menu._boxPointer ?? null;
        if (!pointer || !pointer.visible) {
            this._restoreMenuAnchor(menu);
            return;
        }

        if (this._menuClosedId) {
            try {
                menu.disconnect(this._menuClosedId);
            } catch (_e) {
            }
            this._menuClosedId = 0;
        }
        if (this._menuPointerVisibleId && this._menuPointerActor) {
            try {
                this._menuPointerActor.disconnect(this._menuPointerVisibleId);
            } catch (_e) {
            }
            this._menuPointerVisibleId = 0;
            this._menuPointerActor = null;
        }

        this._menuClosedId = menu.connect('menu-closed', () => {
            if (!menu.isOpen)
                this._restoreMenuAnchor(menu);
        });

        this._menuPointerActor = pointer;
        this._menuPointerVisibleId = pointer.connect('notify::visible', () => {
            if (!menu.isOpen && !pointer.visible)
                this._restoreMenuAnchor(menu);
        });
    }

    _openReanchoredMenu(menu) {
        if (menu.isOpen && menu.sourceActor === this) {
            menu.close();
            return;
        }

        if (menu.isOpen) {
            try {
                menu.close({ animate: false });
            } catch (_e) {
            }
        }

        if (menu._mmsActiveMirror && menu._mmsActiveMirror !== this)
            menu._mmsActiveMirror._restoreMenuAnchor(menu, { reposition: false });

        this._disconnectMenuListeners(menu);

        if (menu._mmsOriginalSourceActor === undefined)
            menu._mmsOriginalSourceActor = menu.sourceActor;

        this._activeMenu = menu;
        menu._mmsActiveMirror = this;
        menu.sourceActor = this;
        try {
            menu._boxPointer?.setPosition?.(this, menu._arrowAlignment ?? 0.5);
        } catch (_e) {
        }

        this._menuOpenChangedId = menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen) {
                if (this._expectingMirrorOpen) {
                    if (!this._destroyed)
                        this.add_style_pseudo_class('active');
                    this._sourceIndicator?.remove_style_pseudo_class?.('active');
                } else {
                    // Primary button opened the menu while secondary close animation was finishing.
                    this._restoreMenuAnchor(menu, { reposition: false });
                }
            } else {
                this._scheduleRestoreAnchorAfterClose(menu);
            }
        });

        this._expectingMirrorOpen = true;
        try {
            if (typeof menu.open === 'function')
                menu.open();
            else
                menu.toggle();
        } catch (_e) {
            this._restoreMenuAnchor(menu);
        } finally {
            this._expectingMirrorOpen = false;
        }
    }

    _activateDirectly(event) {
        const src = this._sourceIndicator;
        if (!src)
            return;

        try {
            if (typeof src.activate === 'function') {
                src.activate(event);
                return;
            }
            if (typeof src.toggle === 'function') {
                src.toggle();
                return;
            }
            if (typeof src.clicked === 'function') {
                src.clicked();
                return;
            }
            if (event) {
                src.emit?.('button-press-event', event);
                src.emit?.('button-release-event', event);
                return;
            }
            src.emit?.('clicked');
        } catch (_e) {
        }
    }

    _activateSource(event = null) {
        if (this._destroyed || !this._sourceIndicator)
            return;

        const menu = this._getOpenableMenu();
        if (menu) {
            const isEmptyAppIndicator =
                menu.numMenuItems === 0 &&
                typeof this._sourceIndicator._indicator?.open === 'function';

            if (isEmptyAppIndicator) {
                try {
                    const coords = event?.get_coords?.() ?? global.get_pointer().slice(0, 2);
                    const time = event?.get_time?.() ?? global.get_current_time();
                    this._sourceIndicator._indicator.open(coords[0], coords[1], time);
                    return;
                } catch (_e) {
                }
            }

            this._openReanchoredMenu(menu);
            return;
        }

        this._activateDirectly(event);
    }

    vfunc_scroll_event(event) {
        if (this._destroyed || !this._sourceIndicator)
            return Clutter.EVENT_PROPAGATE;

        try {
            if (typeof this._sourceIndicator.vfunc_scroll_event === 'function')
                return this._sourceIndicator.vfunc_scroll_event(event);

            if (this._sourceIndicator.emit?.('scroll-event', event))
                return Clutter.EVENT_STOP;
        } catch (_e) {
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onDestroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;

        const menu = this._activeMenu;
        if (menu) {
            try {
                if (menu.isOpen)
                    menu.close({ animate: false });
            } catch (_e) {
            }
            this._restoreMenuAnchor(menu, { reposition: !menu._boxPointer?.visible });
        }

        if (this._rebuildIdleId) {
            GLib.source_remove(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }

        this._clearChildTrackers();
        this._sourceIndicator?.disconnectObject(this);
        if (this._sourceContainer && this._sourceContainer !== this._sourceIndicator)
            this._sourceContainer.disconnectObject(this);

        this._sourceIndicator = null;
        this._sourceContainer = null;

        super._onDestroy();
    }
});
