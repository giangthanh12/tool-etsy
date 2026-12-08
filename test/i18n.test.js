'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const messages = require('../public/i18n-catalog');

test('all localized web views declare a picker and their translation keys exist', () => {
    for (const page of ['login', 'index', 'ssn-lookup', 'customers', 'transactions', 'admin', 'forbidden']) {
        const html = fs.readFileSync(path.join(__dirname, '../public', page + '.html'), 'utf8');
        assert.match(html, /data-language-slot/);
        for (const match of html.matchAll(/data-l10n(?:-[a-z-]+)?="([^"]+)"/g)) {
            assert.ok(Object.hasOwn(messages, match[1]), page + ' uses missing key ' + match[1]);
        }
    }
    for (const [key, pair] of Object.entries(messages)) {
        assert.equal(pair.length, 2, key);
        assert.ok(pair.every((label) => typeof label === 'string' && label.trim()), key);
        const placeholders = (label) => [...label.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort();
        assert.deepEqual(placeholders(pair[0]), placeholders(pair[1]), key);
    }
});
