'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { hashPassword, safeAuditText, verifyPassword } = require('../src/security');

test('redacts SSN, DOB, phone, and control characters from audit text', () => {
    const safe = safeAuditText('Reason 123-45-6789 1990-01-02 (202) 555-0123\nnext');
    assert.equal(safe, 'Reason ***-**-6789 [REDACTED-DATE] [REDACTED-PHONE] next');
});

test('uses scrypt password hashes and rejects wrong passwords', async () => {
    const hash = await hashPassword('A sufficiently long password!');
    assert.match(hash, /^scrypt\$/);
    assert.equal(await verifyPassword('A sufficiently long password!', hash), true);
    assert.equal(await verifyPassword('wrong password', hash), false);
});
