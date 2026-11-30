import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {
    matchesWindowMode,
    removeFencedCssBlock,
    upsertFencedCssBlock,
} from '../shared/titlebarModel.js';

const CSS_BEGIN = '/* MULTIMONITOR-SUITE-BEGIN titlebar */';
const CSS_END = '/* MULTIMONITOR-SUITE-END titlebar */';

const MOTIF_HINTS = '_MOTIF_WM_HINTS';
const SHOW_FLAGS = '0x2, 0x0, 0x1, 0x0, 0x0';
const HIDE_FLAGS = '0x2, 0x0, 0x2, 0x0, 0x0';

const VALID_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
]);

function readFileTextSync(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return '';

    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return '';
        return new TextDecoder().decode(bytes);
    } catch (_e) {
        return '';
    }
}

function writeFileTextSync(path, contents) {
    try {
        const dir = GLib.path_get_dirname(path);
        GLib.mkdir_with_parents(dir, 0o700);
        GLib.file_set_contents(path, contents);
    } catch (e) {
        console.debug(`Multi-Monitor Suite: failed writing ${path}: ${e.message}`);
    }
}

function readFileTextAsync(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (_obj, res) => {
            try {
                const [ok, bytes] = file.load_contents_finish(res);
                if (!ok) {
                    resolve('');
                    return;
                }
                resolve(new TextDecoder().decode(bytes));
            } catch (e) {
                if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    resolve('');
                    return;
                }
                reject(e);
            }
        });
    });
}

function writeFileTextAsync(file, contents, cancellable) {
    return new Promise((resolve, reject) => {
        try {
            const path = file.get_path();
            if (path) {
                const dir = GLib.path_get_dirname(path);
                GLib.mkdir_with_parents(dir, 0o700);
            }

            const bytes = new GLib.Bytes(new TextEncoder().encode(contents));
            file.replace_contents_bytes_async(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.NONE,
                cancellable,
                (_obj, res) => {
                    try {
                        file.replace_contents_finish(res);
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        } catch (e) {
            reject(e);
        }
    });
}

function getGtkCssPath(version) {
    return GLib.build_filenamev([GLib.get_user_config_dir(), `gtk-${version}.0`, 'gtk.css']);
}

function extractWindowXid(metaWindow) {
    const desc = metaWindow?.get_description?.() ?? '';
    const match = desc.match(/0x[0-9a-f]+/);
    return match ? match[0] : null;
}

function isWindowClientDecorated(metaWindow) {
    if (typeof metaWindow.is_client_decorated === 'function')
        return metaWindow.is_client_decorated();

    return metaWindow.get_client_type?.() === Meta.WindowClientType.WAYLAND;
}

function spawnXprop(args) {
    try {
        Gio.Subprocess.new(['xprop', ...args], Gio.SubprocessFlags.NONE);
    } catch (e) {
        console.debug(`Multi-Monitor Suite: failed spawning xprop: ${e.message}`);
    }
}

/**
 * Hides native window titlebars on Wayland CSD apps (via fenced GTK3/GTK4 CSS)
 * and XWayland SSD windows (via `_MOTIF_WM_HINTS`), restoring cleanly on disable.
 */
export class DecorationManager {
    constructor(extensionPath) {
        this._extensionPath = extensionPath;
        this._hasXprop = Boolean(GLib.find_program_in_path('xprop'));
        this._hiddenXids = new Map();
        this._appliedGtkSignature = null;
        this._gtkCancellable = null;
        this._destroyed = false;
    }

    _cancelPendingGtkOps() {
        if (this._gtkCancellable) {
            this._gtkCancellable.cancel();
            this._gtkCancellable = null;
        }
    }

    applyGtkStyles(mode, buttonSide = 'right') {
        if (this._destroyed)
            return;

        const safeSide = buttonSide === 'left' ? 'left' : 'right';
        const signature = `${mode}:${safeSide}`;
        if (signature === this._appliedGtkSignature)
            return;

        this._appliedGtkSignature = signature;
        this._cancelPendingGtkOps();

        const cancellable = new Gio.Cancellable();
        this._gtkCancellable = cancellable;

        this._applyGtkStylesAsync(mode, safeSide, cancellable).catch(() => {});
    }

    async _applyGtkStylesAsync(mode, safeSide, cancellable) {
        try {
            for (const version of [3, 4]) {
                if (this._destroyed || cancellable.is_cancelled())
                    return;

                const targetPath = getGtkCssPath(version);
                const file = Gio.File.new_for_path(targetPath);
                const existing = await readFileTextAsync(file, cancellable);

                if (this._destroyed || cancellable.is_cancelled())
                    return;

                if (!mode || mode === 'never') {
                    if (!existing.includes(CSS_BEGIN))
                        continue;

                    const cleaned = removeFencedCssBlock(existing, CSS_BEGIN, CSS_END);
                    if (cleaned !== existing)
                        await writeFileTextAsync(file, cleaned, cancellable);
                    continue;
                }

                const cssFile = GLib.build_filenamev([
                    this._extensionPath,
                    'styles',
                    `gtk${version}`,
                    `buttons-${safeSide}`,
                    `${mode}.css`,
                ]);

                if (!GLib.file_test(cssFile, GLib.FileTest.EXISTS))
                    continue;

                const cssText = await readFileTextAsync(Gio.File.new_for_path(cssFile), cancellable);
                if (this._destroyed || cancellable.is_cancelled())
                    return;

                const next = upsertFencedCssBlock(existing, CSS_BEGIN, CSS_END, cssText, {
                    position: 'end',
                });
                if (next !== existing)
                    await writeFileTextAsync(file, next, cancellable);
            }
        } finally {
            if (this._gtkCancellable === cancellable)
                this._gtkCancellable = null;
        }
    }

    /**
     * Synchronously removes the managed CSS block on disable() so GTK3/GTK4
     * user stylesheets are guaranteed to be clean before extension unload.
     */
    clearGtkStyles() {
        this._appliedGtkSignature = null;
        this._cancelPendingGtkOps();

        for (const version of [3, 4]) {
            const targetPath = getGtkCssPath(version);
            const existing = readFileTextSync(targetPath);
            if (!existing || !existing.includes(CSS_BEGIN))
                continue;

            const cleaned = removeFencedCssBlock(existing, CSS_BEGIN, CSS_END);
            if (cleaned !== existing)
                writeFileTextSync(targetPath, cleaned);
        }
    }

    syncWindowDecoration(metaWindow, mode) {
        if (!this._hasXprop || !metaWindow)
            return;

        if (!VALID_WINDOW_TYPES.has(metaWindow.get_window_type?.()))
            return;

        if (isWindowClientDecorated(metaWindow))
            return;

        const xid = extractWindowXid(metaWindow);
        if (!xid)
            return;

        const winId = metaWindow.get_id?.() ?? xid;
        if (!metaWindow.decorated && !this._hiddenXids.has(winId))
            return;

        const shouldHide = matchesWindowMode({
            maximizedHorizontally: metaWindow.maximized_horizontally,
            maximizedVertically: metaWindow.maximized_vertically,
        }, mode);

        const currentlyDecorated = metaWindow.get_frame_type?.() !== Meta.FrameType.BORDER;

        if (shouldHide && currentlyDecorated) {
            this._hiddenXids.set(winId, { metaWindow, xid });
            spawnXprop(['-id', xid, '-f', MOTIF_HINTS, '32c', '-set', MOTIF_HINTS, HIDE_FLAGS]);
        } else if (!shouldHide && !currentlyDecorated && this._hiddenXids.has(winId)) {
            this._hiddenXids.delete(winId);
            spawnXprop(['-id', xid, '-f', MOTIF_HINTS, '32c', '-set', MOTIF_HINTS, SHOW_FLAGS]);
        }
    }

    forgetWindow(metaWindow) {
        if (!metaWindow)
            return;

        const winId = metaWindow.get_id?.();
        if (winId !== undefined)
            this._hiddenXids.delete(winId);
    }

    restoreAllXWaylandDecorations() {
        if (!this._hasXprop) {
            this._hiddenXids.clear();
            return;
        }

        for (const { xid } of this._hiddenXids.values())
            spawnXprop(['-id', xid, '-f', MOTIF_HINTS, '32c', '-set', MOTIF_HINTS, SHOW_FLAGS]);
        this._hiddenXids.clear();
    }

    destroy({ preserveDecorations = false } = {}) {
        this._destroyed = true;
        this._cancelPendingGtkOps();

        if (preserveDecorations) {
            this._hiddenXids.clear();
            return;
        }

        this.restoreAllXWaylandDecorations();
        this.clearGtkStyles();
    }
}
