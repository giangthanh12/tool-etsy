'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { loadConfig } = require('../src/config');

test('loads MySQL settings', () => {
    const config = loadConfig({
        environment: 'test',
        mysqlDatabase: 'tool-etsy',
        mysqlHost: 'mysql.internal',
        mysqlPassword: 'db-secret',
        mysqlPort: 3307,
        mysqlSsl: true,
        mysqlUser: 'etsy_user',
    });
    assert.equal(config.mysql.database, 'tool-etsy');
    assert.equal(config.mysql.host, 'mysql.internal');
    assert.equal(config.mysql.port, 3307);
    assert.equal(config.mysql.user, 'etsy_user');
    assert.deepEqual(config.mysql.ssl, { rejectUnauthorized: true });
    assert.equal(Object.hasOwn(config, 'databasePath'), false);
});

test('starts with production settings and rejects invalid database names', () => {
    const config = loadConfig({
        cookieSecure: true,
        environment: 'production',
        host: '127.0.0.1',
        sslookupBaseUrl: 'https://sslookup.online',
    });
    assert.equal(config.environment, 'production');
    assert.throws(() => loadConfig({
        environment: 'test', mysqlDatabase: 'invalid.name',
    }), /MYSQL_DATABASE/);
});

test('production bridge binding requires opt-in and still enforces HTTPS cookies and upstream', () => {
    const options = {
        environment: 'production',
        host: '0.0.0.0',
        cookieSecure: true,
        sslookupBaseUrl: 'https://sslookup.online',
    };

    assert.throws(() => loadConfig({ ...options, allowDockerBind: false }), /bind to localhost/);
    assert.equal(loadConfig({ ...options, allowDockerBind: true }).host, '0.0.0.0');
    assert.throws(() => loadConfig({ ...options, allowDockerBind: true, host: '192.0.2.10' }), /bind to localhost/);
    assert.throws(() => loadConfig({ ...options, allowDockerBind: true, cookieSecure: false }), /COOKIE_SECURE/);
    assert.throws(() => loadConfig({ ...options, allowDockerBind: true, sslookupBaseUrl: 'http://localhost' }), /HTTPS/);
});
