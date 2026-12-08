'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scryptAsync = promisify(crypto.scrypt);
const SSN_PATTERN_SOURCE = '\\b(\\d{3})[- ]?(\\d{2})[- ]?(\\d{4})\\b';
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function randomToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeEqualText(left, right) {
    const leftBuffer = Buffer.from(String(left));
    const rightBuffer = Buffer.from(String(right));
    if (leftBuffer.length !== rightBuffer.length) return false;
    return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function hashPassword(password) {
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
        throw new Error('Password must contain between 12 and 256 characters.');
    }

    const salt = crypto.randomBytes(16);
    const derivedKey = await scryptAsync(password, salt, 64, SCRYPT_OPTIONS);
    return `scrypt$${salt.toString('base64url')}$${derivedKey.toString('base64url')}`;
}

async function verifyPassword(password, encodedHash) {
    try {
        const [algorithm, encodedSalt, encodedKey] = String(encodedHash).split('$');
        if (algorithm !== 'scrypt' || !encodedSalt || !encodedKey || typeof password !== 'string') return false;

        const salt = Buffer.from(encodedSalt, 'base64url');
        const expected = Buffer.from(encodedKey, 'base64url');
        const actual = await scryptAsync(password, salt, expected.length, SCRYPT_OPTIONS);
        return crypto.timingSafeEqual(expected, actual);
    } catch (error) {
        return false;
    }
}

function maskText(value) {
    return String(value).replace(new RegExp(SSN_PATTERN_SOURCE, 'g'), (match, area, group, serial) => `***-**-${serial}`);
}

function safeAuditText(value, maximumLength = 200) {
    return maskText(String(value || ''))
        .replace(/\b\d{4}-\d{2}-\d{2}\b/g, '[REDACTED-DATE]')
        .replace(/(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[REDACTED-PHONE]')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maximumLength);
}

module.exports = {
    hashPassword,
    hashToken,
    maskText,
    randomToken,
    safeAuditText,
    timingSafeEqualText,
    verifyPassword,
};
