import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Event-driven proxy button that visually clones a primary panel indicator via
 * Clutter.Clone and forwards clicks, PopupMenus, and scroll events natively.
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

        this.reactive = true;
        this.can_focus = true;
        this.track_hover = true;

        this._box = new St.BoxLayout({
            y_align: Clutter.ActorAlign.FILL,
            y_expand: true,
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
                    const h = alloc ? Math.ceil(alloc.get_height()) : 0;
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

            try {
                this._childTrackers.push({
                    actor: child,
                    signalId: child.connect('notify::allocation', onChildChanged),
                });
                this._childTrackers.push({
                    actor: child,
                    signalId: child.connect('notify::visible', onChildChanged),
                });
            } catch (_e) {
            }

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

    _restoreMenuAnchor(menu) {
        if (!menu)
            return;

        if (this._menuOpenChangedId) {
            try {
                menu.disconnect(this._menuOpenChangedId);
            } catch (_e) {
            }
            this._menuOpenChangedId = 0;
        }

        const original = menu._mmsOriginalSourceActor;
        if (original !== undefined) {
            try {
                menu.sourceActor = original;
                menu._boxPointer?.setPosition?.(original, menu._arrowAlignment ?? 0.5);
            } catch (_e) {
            }
            delete menu._mmsOriginalSourceActor;
        }

        if (this._activeMenu === menu)
            this._activeMenu = null;

        if (!this._destroyed)
            this.remove_style_pseudo_class('active');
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

        if (menu._mmsOriginalSourceActor === undefined)
            menu._mmsOriginalSourceActor = menu.sourceActor;

        this._activeMenu = menu;
        menu.sourceActor = this;
        try {
            menu._boxPointer?.setPosition?.(this, menu._arrowAlignment ?? 0.5);
        } catch (_e) {
        }

        if (this._menuOpenChangedId) {
            try {
                menu.disconnect(this._menuOpenChangedId);
            } catch (_e) {
            }
            this._menuOpenChangedId = 0;
        }

        this._menuOpenChangedId = menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen) {
                if (!this._destroyed)
                    this.add_style_pseudo_class('active');
                this._sourceIndicator?.remove_style_pseudo_class?.('active');
            } else {
                this._restoreMenuAnchor(menu);
            }
        });

        try {
            if (typeof menu.open === 'function')
                menu.open();
            else
                menu.toggle();
        } catch (_e) {
            this._restoreMenuAnchor(menu);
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
        if (menu && menu.sourceActor === this) {
            try {
                if (menu.isOpen)
                    menu.close({ animate: false });
            } catch (_e) {
            }
            this._restoreMenuAnchor(menu);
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
