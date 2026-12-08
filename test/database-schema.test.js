'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { SCHEMA_STATEMENTS } = require('../src/database');

test('defines an InnoDB MySQL schema with native JSON response columns', () => {
    const schema = SCHEMA_STATEMENTS.join('\n');
    assert.match(schema, /ENGINE=InnoDB/);
    assert.match(schema, /create_response JSON/i);
    assert.match(schema, /check_response JSON/i);
    assert.match(schema, /stop_response JSON/i);
    assert.doesNotMatch(schema, /sqlite|AUTOINCREMENT|PRAGMA/i);
});
