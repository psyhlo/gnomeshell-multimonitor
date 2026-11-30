import Meta from 'gi://Meta';

/**
 * Toggles full (horizontal + vertical) maximization on a Meta.Window,
 * supporting both GNOME 48+ (`set_maximize_flags`) and older APIs.
 *
 * @param {Meta.Window} metaWindow
 */
export function toggleWindowMaximize(metaWindow) {
    if (!metaWindow)
        return;

    const both = Meta.MaximizeFlags.BOTH;
    if (metaWindow.maximized_horizontally && metaWindow.maximized_vertically) {
        if (typeof metaWindow.set_unmaximize_flags === 'function')
            metaWindow.set_unmaximize_flags(both);
        else
            metaWindow.unmaximize(both);
    } else if (typeof metaWindow.set_maximize_flags === 'function') {
        metaWindow.set_maximize_flags(both);
    } else {
        metaWindow.maximize(both);
    }
}
