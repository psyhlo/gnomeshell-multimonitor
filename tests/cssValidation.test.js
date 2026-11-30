import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();

let passed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(`Assertion failed: ${message}`);
    passed++;
}

const SIDES = ['buttons-left', 'buttons-right'];
const MODES = ['always', 'both', 'maximized', 'tiled'];

for (const side of SIDES) {
    for (const mode of MODES) {
        const gtk4Path = GLib.build_filenamev(['styles', 'gtk4', side, `${mode}.css`]);
        assert(GLib.file_test(gtk4Path, GLib.FileTest.EXISTS), `${gtk4Path} exists`);

        const [ok4, bytes4] = GLib.file_get_contents(gtk4Path);
        assert(ok4, `${gtk4Path} readable`);
        const text4 = new TextDecoder().decode(bytes4);
        assert(text4.trim().length > 0, `${gtk4Path} is non-empty`);

        const provider = new Gtk.CssProvider();
        let parseErrors = 0;
        provider.connect('parsing-error', (_p, _sec, err) => {
            parseErrors++;
            printerr(`GTK4 CSS parse error in ${gtk4Path}: ${err.message}`);
        });
        provider.load_from_string(text4);
        assert(parseErrors === 0, `${gtk4Path} parses with 0 errors`);

        const gtk3Path = GLib.build_filenamev(['styles', 'gtk3', side, `${mode}.css`]);
        assert(GLib.file_test(gtk3Path, GLib.FileTest.EXISTS), `${gtk3Path} exists`);

        const [ok3, bytes3] = GLib.file_get_contents(gtk3Path);
        assert(ok3, `${gtk3Path} readable`);
        const text3 = new TextDecoder().decode(bytes3);
        assert(text3.trim().length > 0, `${gtk3Path} is non-empty`);

        const opens = (text3.match(/\{/g) || []).length;
        const closes = (text3.match(/\}/g) || []).length;
        assert(opens > 0 && opens === closes, `${gtk3Path} has balanced braces (${opens}/${closes})`);
    }
}

print(`ALL ${passed} CSS ASSERTIONS PASSED`);
