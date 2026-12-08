'use strict';

const fs = require('node:fs');
const path = require('node:path');

const publicDirectory = path.join(__dirname, '../public');
const publicAssets = path.join(publicDirectory, 'assets');
const icons = path.dirname(require.resolve('lucide-static/package.json'));
const fonts = path.dirname(require.resolve('@fontsource/be-vietnam-pro/package.json'));
const names = [
    'arrow-down-to-line', 'arrow-right', 'camera', 'check', 'chevron-left', 'chevron-right',
    'circle-alert', 'circle-check', 'circle-help', 'clipboard-list', 'clock-3', 'external-link',
    'folder-open', 'image', 'images', 'loader-circle', 'log-in', 'log-out',
    'menu', 'pause', 'play', 'refresh-cw', 'save', 'search', 'send', 'settings', 'shield-check',
    'square-x', 'trash-2', 'upload', 'user-round-plus', 'users-round', 'wallet', 'x',
];
const weights = [400, 500, 600, 700];

fs.mkdirSync(publicAssets, { recursive: true });
const symbols = names.map((name) => {
    const source = fs.readFileSync(path.join(icons, 'icons', name + '.svg'), 'utf8');
    const match = source.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/);
    if (!match) throw new Error('Missing icon markup: ' + name);
    return '<symbol id="' + name + '" viewBox="0 0 24 24">' + match[1].trim() + '</symbol>';
});
fs.writeFileSync(path.join(publicAssets, 'icons.svg'), '<svg xmlns="http://www.w3.org/2000/svg">\n' + symbols.join('\n') + '\n</svg>\n');
fs.copyFileSync(path.join(icons, 'LICENSE'), path.join(publicAssets, 'lucide-license.txt'));
fs.copyFileSync(path.join(fonts, 'LICENSE'), path.join(publicAssets, 'be-vietnam-pro-license.txt'));

const faces = [];
for (const weight of weights) {
    const source = fs.readFileSync(path.join(fonts, weight + '.css'), 'utf8');
    for (const subset of ['latin', 'vietnamese']) {
        const filename = 'be-vietnam-pro-' + subset + '-' + weight + '-normal.woff2';
        const definition = source.split('@font-face').find((block) => block.includes(filename));
        const unicodeRange = definition?.match(/unicode-range:\s*([^;]+);/);
        if (!unicodeRange) throw new Error('Missing font subset: ' + filename);
        fs.copyFileSync(path.join(fonts, 'files', filename), path.join(publicAssets, filename));
        faces.push([
            '@font-face {',
            "    font-family: 'Be Vietnam Pro';",
            '    font-style: normal;',
            '    font-weight: ' + weight + ';',
            '    font-display: swap;',
            '    src: url("./' + filename + '") format("woff2");',
            '    unicode-range: ' + unicodeRange[1].trim() + ';',
            '}',
        ].join('\n'));
    }
}
fs.writeFileSync(path.join(publicAssets, 'fonts.css'), faces.join('\n') + '\n');

const sidebar = fs.readFileSync(path.join(publicDirectory, 'sidebar.html'), 'utf8').trimEnd();
const sidebarMarker = /<!-- workspace-sidebar:start -->[\s\S]*?<!-- workspace-sidebar:end -->|<!-- workspace-sidebar -->/;
for (const [filename, route] of [
    ['index.html', '/'], ['ssn-lookup.html', '/ssn-lookup'], ['customers.html', '/customers'],
    ['transactions.html', '/transactions'], ['admin.html', '/admin'],
]) {
    const target = path.join(publicDirectory, filename);
    const page = fs.readFileSync(target, 'utf8');
    const active = '<a class="nav-item" href="' + route + '"';
    if (!sidebar.includes(active) || !sidebarMarker.test(page)) throw new Error('Cannot update sidebar in ' + filename);
    const navigation = sidebar.replace(active, active + ' aria-current="page"');
    fs.writeFileSync(target, page.replace(sidebarMarker, () => (
        '<!-- workspace-sidebar:start -->\n' + navigation + '\n        <!-- workspace-sidebar:end -->'
    )));
}
