'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

const { createServer } = require('../server');
const { loadConfig } = require('../src/config');
const { hashPassword, hashToken } = require('../src/security');
const { createSslookupClient } = require('../src/sslookup-client');
const { createMemoryDatabase } = require('./helpers/memory-database');

function httpRequest(server, pathname, options = {}) {
    const address = server.address();
    const payload = options.body === undefined ? null : JSON.stringify(options.body);
    const headers = { ...(options.headers || {}) };
    if (payload) headers['Content-Type'] = 'application/json';
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.csrf) headers['X-CSRF-Token'] = options.csrf;

    return new Promise((resolve, reject) => {
        const request = http.request({
            headers,
            host: '127.0.0.1',
            method: options.method || 'GET',
            path: pathname,
            port: address.port,
        }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({
                    body: text,
                    data: response.headers['content-type']?.includes('application/json') ? JSON.parse(text || '{}') : null,
                    headers: response.headers,
                    statusCode: response.statusCode,
                });
            });
        });
        request.on('error', reject);
        if (payload) request.write(payload);
        request.end();
    });
}

test('customer management requires admin and CSRF and normalizes credit requests', async (context) => {
    const { database, server } = await setup(context);
    const password = 'Correct horse battery staple!';
    const passwordHash = await hashPassword(password);
    const admin = await database.createUser({ username: 'customer-admin', role: 'admin', passwordHash });
    await database.createUser({ username: 'customer-operator', role: 'operator', passwordHash });
    const session = await login(server, admin.username, password);
    const operator = await login(server, 'customer-operator', password);
    const base = '/api/admin/telegram/customers';
    const id = '4000000001';
    const target = base + '/' + id;
    const customer = { id, status: 'active', availableBalance: '10.00' };
    database.telegram = {
        listCustomers: async ({ limit, offset, query, status }) => {
            assert.deepEqual({ limit, offset, query, status }, { limit: 25, offset: 0, query: 'demo', status: 'active' });
            return { items: [customer], total: 1 };
        },
        customerDetails: async (selected) => {
            assert.equal(selected, id);
            return { customer, history: [] };
        },
        addCustomerCredit: async (selected, credit, actor) => {
            assert.equal(selected, id);
            assert.deepEqual(credit, { units: '10000000000000000000', reason: 'Số dư thử', requestId: '11111111-1111-4111-8111-111111111111' });
            assert.equal(actor.actorUserId, admin.id);
            return { customer, replayed: false };
        },
        setCustomerStatus: async (selected, status, actor) => {
            assert.equal(selected, id);
            assert.equal(status, 'inactive');
            assert.equal(actor.actorUserId, admin.id);
            return { ...customer, status };
        },
    };
    assert.equal((await httpRequest(server, base)).statusCode, 401);
    assert.equal((await httpRequest(server, '/customers', { cookie: operator.cookie })).statusCode, 403);
    assert.equal((await httpRequest(server, target, { cookie: operator.cookie })).statusCode, 403);
    assert.equal((await httpRequest(server, '/customers', { cookie: session.cookie })).statusCode, 200);
    const list = await httpRequest(server, base + '?q=%40demo&status=active', { cookie: session.cookie });
    assert.equal(list.headers['cache-control'], 'no-store');
    assert.deepEqual(list.data, { items: [customer], total: 1, page: 1, limit: 25 });
    assert.deepEqual((await httpRequest(server, target, { cookie: session.cookie })).data, { customer, history: [] });
    assert.equal((await httpRequest(server, base + '?status=hidden', { cookie: session.cookie })).statusCode, 422);
    const post = (body, csrf, cookie = session.cookie) => httpRequest(server, target + '/credits', { body, cookie, csrf, method: 'POST' });
    const body = { amount: '10', reason: 'Số dư thử', requestId: '11111111-1111-4111-8111-111111111111' };
    assert.equal((await post(body, '', operator.cookie)).statusCode, 403);
    assert.equal((await post(body)).statusCode, 403);
    for (const amount of ['0', '-1', '10.001', '1e1', 10]) {
        const invalid = await post({ ...body, amount }, session.csrf);
        assert.equal(invalid.statusCode, 422);
        assert.equal(invalid.data.error.message_key, 'errors.creditAmount');
    }
    assert.equal((await post({ ...body, reason: '' }, session.csrf)).statusCode, 422);
    assert.equal((await post({ ...body, requestId: 'bad-id' }, session.csrf)).statusCode, 422);
    assert.equal((await post(body, session.csrf)).statusCode, 201);
    const patch = (status, csrf) => httpRequest(server, target + '/status', {
        body: { status }, csrf, cookie: session.cookie, method: 'PATCH',
    });
    assert.equal((await patch('inactive')).statusCode, 403);
    assert.equal((await patch('paused', session.csrf)).statusCode, 422);
    assert.equal((await patch('inactive', session.csrf)).data.customer.status, 'inactive');
});

async function login(server, username, password) {
    const response = await httpRequest(server, '/api/auth/login', {
        body: { password, username },
        method: 'POST',
    });
    return {
        ...response,
        cookie: String(response.headers['set-cookie']?.[0] || '').split(';')[0],
        csrf: response.data?.csrf_token,
    };
}

async function setup(context) {
    const config = loadConfig({
        environment: 'test',
        sslookupApiKey: 'server-secret-test-key',
        upstreamTimeoutMs: 100,
    });
    const database = createMemoryDatabase();
    const calls = [];
    let taskNumber = 0;
    const mockClient = {
        balance: async () => ({ active: true, balance: '50.00' }),
        checkTask: async (taskId) => {
            calls.push({ checked: taskId });
            return {
                task: {
                    charged_amount: '1.50',
                    result: { message: 'match', ssn: '123-45-6789' },
                    status: 'done',
                    task_id: taskId,
                },
            };
        },
        createTask: async (taskType, input) => {
            calls.push({ input, taskType });
            taskNumber += 1;
            return {
                batch_id: `batch-${taskNumber}`,
                order_id: `order-${taskNumber}`,
                reserved_amount: '1.50',
                tasks: [{ status: 'queued', task_id: `task-${taskNumber}` }],
            };
        },
        stopTask: async (taskId) => { calls.push({ stopped: taskId }); return { status: 'canceled' }; },
    };
    const server = await createServer({ config, database, sslookupClient: mockClient });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    context.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await database.close();
    });
    return { calls, database, server };
}

test('only admins can read the provider balance and its timestamp', async (context) => {
    const { database, server } = await setup(context);
    const password = 'Balance test password!';
    const passwordHash = await hashPassword(password);
    await database.createUser({ username: 'balance-admin', role: 'admin', passwordHash });
    await database.createUser({ username: 'balance-operator', role: 'operator', passwordHash });
    const admin = await login(server, 'balance-admin', password);
    const operator = await login(server, 'balance-operator', password);

    let calls = 0;
    let payload = { active: true, balance: 0, api_key: 'private-upstream-value' };
    server.context.sslookupClient.balance = async () => {
        calls += 1;
        return payload;
    };
    const route = '/api/lookup/balance';
    assert.equal((await httpRequest(server, route)).statusCode, 401);
    assert.equal((await httpRequest(server, route, { cookie: operator.cookie })).statusCode, 403);
    assert.equal(calls, 0);

    const adminRequest = () => httpRequest(server, route, { cookie: admin.cookie });
    const before = Date.now();
    const zero = await adminRequest();
    assert.equal(zero.statusCode, 200);
    assert.equal(zero.headers['cache-control'], 'no-store');
    assert.deepEqual(zero.data, { active: true, balance: '0', checked_at: zero.data.checked_at });
    const checkedAt = new Date(zero.data.checked_at);
    assert.equal(checkedAt.toISOString(), zero.data.checked_at);
    assert.ok(checkedAt.getTime() >= before && checkedAt.getTime() <= Date.now());

    payload = { data: { active: false, balance: '25.0500' } };
    const inactive = await adminRequest();
    assert.equal(inactive.statusCode, 200);
    assert.equal(inactive.data.active, false);
    assert.equal(inactive.data.balance, '25.0500');

    payload = { active: true, balance: 25.05 };
    assert.equal((await adminRequest()).data.balance, '25.05');
    assert.equal(calls, 3);
});

test('the provider balance API returns safe errors for invalid data and upstream failures', async (context) => {
    const { database, server } = await setup(context);
    const password = 'Balance test password!';
    await database.createUser({ username: 'balance-admin', role: 'admin', passwordHash: await hashPassword(password) });
    const admin = await login(server, 'balance-admin', password);
    const config = server.context.config;
    const requestBalance = async (fetchImpl, sslookupApiKey = config.sslookupApiKey) => {
        server.context.sslookupClient.balance = createSslookupClient({ ...config, sslookupApiKey }, fetchImpl).balance;
        const response = await httpRequest(server, '/api/lookup/balance', { cookie: admin.cookie });
        assert.doesNotMatch(response.body, /private-upstream-value|server-secret-test-key/);
        assert.equal(Object.hasOwn(response.data, 'balance'), false);
        return [response.statusCode, response.data.error.code];
    };

    for (const payload of [null, {}, { balance: 0 }, { active: true },
        { active: true, balance: 'private-upstream-value' }, { active: false, balance: null },
        { active: 'true', balance: '1.00' }, { ok: false, active: true, balance: '1.00' }]) {
        assert.deepEqual(await requestBalance(async () => Response.json(payload)), [502, 'UPSTREAM_INVALID_RESPONSE']);
    }
    for (const status of [401, 403, 429]) {
        const fetchImpl = async () => new Response('private-upstream-value', { status });
        assert.deepEqual(await requestBalance(fetchImpl), [status === 429 ? 429 : 502, `UPSTREAM_${status}`]);
    }
    assert.deepEqual(await requestBalance(async () => new Response('<h1>Not found</h1>', { status: 404 })), [502, 'UPSTREAM_BALANCE_UNAVAILABLE']);
    assert.deepEqual(await requestBalance(async () => { throw new DOMException('abort', 'AbortError'); }), [502, 'UPSTREAM_TIMEOUT']);
    assert.deepEqual(await requestBalance(() => assert.fail('must not fetch without a key'), ''), [503, 'UPSTREAM_NOT_CONFIGURED']);
});

test('protects pages, authenticates, and preserves the image capture regression', async (context) => {
    const fixture = await setup(context);
    await fixture.database.createUser({
        passwordHash: await hashPassword('Correct horse battery staple!'),
        role: 'admin',
        username: 'admin',
    });

    const anonymous = await httpRequest(fixture.server, '/');
    assert.equal(anonymous.statusCode, 302);
    assert.equal(anonymous.headers.location, '/login');
    const anonymousAdmin = await httpRequest(fixture.server, '/admin');
    assert.equal(anonymousAdmin.statusCode, 302);
    assert.equal(anonymousAdmin.headers.location, '/login');

    const session = await login(fixture.server, 'admin', 'Correct horse battery staple!');
    assert.equal(session.statusCode, 200);
    assert.match(session.cookie, /^tool_session=/);
    assert.ok(session.csrf);

    const imagePage = await httpRequest(fixture.server, '/', { cookie: session.cookie });
    const lookupPage = await httpRequest(fixture.server, '/ssn-lookup', { cookie: session.cookie });
    const adminPage = await httpRequest(fixture.server, '/admin', { cookie: session.cookie });
    const imageScript = await httpRequest(fixture.server, '/app.js');
    assert.match(imagePage.body, /Chụp và xuất ảnh/);
    assert.match(imagePage.body, /Tra cứu SSN/);
    assert.match(lookupPage.body, /<h1 data-l10n="nav.lookup">Tra cứu SSN<\/h1>/);
    assert.match(lookupPage.body, /href="\/admin" data-admin-only hidden/);
    assert.match(lookupPage.body, /id="lookupBalance" data-admin-only hidden/);
    assert.doesNotMatch(lookupPage.body, /createUserForm|auditRows/);
    assert.equal(adminPage.statusCode, 200);
    assert.match(adminPage.body, /href="\/admin" aria-current="page"/);
    assert.match(adminPage.body, /id="createUserForm"/);
    assert.match(adminPage.body, /id="auditRows"/);
    assert.match(adminPage.body, /id="telegramSettings"/);
    assert.doesNotMatch(adminPage.body, /id="telegramReconcile"/);
    const transactionsPage = await httpRequest(fixture.server, '/transactions', { cookie: session.cookie });
    assert.equal(transactionsPage.statusCode, 200);
    assert.match(transactionsPage.body, /id="transactionRows"/);
    assert.match(transactionsPage.body, /id="telegramReconcile"/);
    assert.match(imageScript.body, /MAX_FILES = 10/);
    assert.match(lookupPage.headers['content-security-policy'], /connect-src 'self'/);
    assert.equal((await httpRequest(fixture.server, '/assets/icons.svg')).headers['content-type'], 'image/svg+xml');
    assert.equal((await httpRequest(fixture.server, '/assets/be-vietnam-pro-vietnamese-400-normal.woff2')).headers['content-type'], 'font/woff2');

    const createdUser = await httpRequest(fixture.server, '/api/admin/users', {
        body: { username: 'new-operator', password: 'Initial test password!', role: 'operator' },
        cookie: session.cookie, csrf: session.csrf, method: 'POST',
    });
    assert.equal(createdUser.statusCode, 201);
    assert.equal(createdUser.data.user.username, 'new-operator');
    const audit = await httpRequest(fixture.server, '/api/admin/audit', { cookie: session.cookie });
    assert.equal(audit.statusCode, 200);
    assert.ok(audit.data.items.some((event) => event.action === 'user_created'));

    fixture.database.telegram = {
        updateSettings: async (settings) => settings,
        listDeposits: async ({ status }) => ({ items: [{ status }], total: 1 }),
        settings: async () => ({ networks: [{ chainId: 1, recipient: '0x' + '1'.repeat(40) }] }),
    };
    const botSettings = await httpRequest(fixture.server, '/api/admin/telegram/settings', {
        body: { networks: [{ chainId: 1, enabled: false }, { chainId: 56, enabled: false }], prices: { ein: '4.25' } },
        cookie: session.cookie, csrf: session.csrf, method: 'PUT',
    });
    assert.equal(botSettings.statusCode, 200);
    assert.deepEqual(botSettings.data.prices, { ein: 425 });
    const savedQr = await httpRequest(fixture.server, '/api/admin/telegram/networks/1/qr', { cookie: session.cookie });
    assert.equal(savedQr.statusCode, 200);
    assert.equal(savedQr.headers['content-type'], 'image/png');
    const deposits = await httpRequest(fixture.server, '/api/admin/telegram/deposits?status=expired', { cookie: session.cookie });
    assert.equal(deposits.statusCode, 200);
    assert.deepEqual(deposits.data.items, [{ status: 'expired' }]);
});

test('stores the complete response as JSON and only exposes it on lookup detail', async (context) => {
    const fixture = await setup(context);
    await fixture.database.createUser({
        passwordHash: await hashPassword('Operator password 123!'),
        role: 'operator',
        username: 'operator',
    });
    const session = await login(fixture.server, 'operator', 'Operator password 123!');

    const noCsrf = await httpRequest(fixture.server, '/api/lookups', {
        body: {}, cookie: session.cookie, method: 'POST',
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(noCsrf.data.error.code, 'CSRF_INVALID');

    const phone = '2025550123';
    const created = await httpRequest(fixture.server, '/api/lookups', {
        body: {
            case_reference: 'CASE-ALPHA',
            consent_confirmed: true,
            input: { phone },
            purpose: 'Authorized identity review',
            service: 'phone_to_ssn',
        },
        cookie: session.cookie,
        csrf: session.csrf,
        method: 'POST',
    });
    assert.equal(created.statusCode, 201);
    assert.deepEqual(fixture.calls[0], { input: { phone }, taskType: 'phone_to_ssn' });
    assert.equal(Object.hasOwn(created.data, 'input'), false);

    const lookupId = created.data.lookup_id;
    const status = await httpRequest(fixture.server, `/api/lookups/${lookupId}`, { cookie: session.cookie });
    assert.equal(status.statusCode, 200);
    assert.equal(status.data.status, 'done');
    assert.equal(status.data.result.task.result.ssn, '123-45-6789');
    assert.equal(status.data.create_response.tasks[0].task_id, 'task-1');
    assert.match(status.headers['cache-control'], /no-store/);
    const reread = await httpRequest(fixture.server, `/api/lookups/${lookupId}`, { cookie: session.cookie });
    assert.deepEqual(reread.data.check_response, status.data.check_response);
    assert.equal(fixture.calls.filter((call) => call.checked === 'task-1').length, 1);

    const stored = await fixture.database.getLookupById(lookupId);
    assert.deepEqual(stored.create_response, status.data.create_response);
    assert.deepEqual(stored.check_response, status.data.check_response);
    const storedState = JSON.stringify({
        audit: fixture.database.state.auditEvents,
        lookups: [...fixture.database.state.lookups.values()],
        sessions: [...fixture.database.state.sessions.values()],
        users: [...fixture.database.state.users.values()],
    });
    assert.doesNotMatch(storedState, new RegExp(phone));
    assert.doesNotMatch(storedState, /Operator password 123!/);
    assert.doesNotMatch(JSON.stringify(fixture.database.state.auditEvents), /123-45-6789/);

    const history = await httpRequest(fixture.server, '/api/lookups', { cookie: session.cookie });
    assert.equal(history.data.items[0].id, lookupId);
    assert.equal(Object.hasOwn(history.data.items[0], 'check_response'), false);

    const removedReveal = await httpRequest(fixture.server, `/api/lookups/${lookupId}/reveal`, {
        body: {}, cookie: session.cookie, csrf: session.csrf, method: 'POST',
    });
    assert.equal(removedReveal.statusCode, 404);

    const audit = await fixture.database.listAudit({ limit: 20, offset: 0 });
    assert.ok(audit.items.some((item) => item.action === 'lookup_created'));
    assert.ok(audit.items.some((item) => item.action === 'lookup_completed'));
    assert.ok(audit.items.some((item) => item.action === 'lookup_result_viewed'));
});

test('enforces IDOR, RBAC, expired sessions, and login throttling', async (context) => {
    const fixture = await setup(context);
    await fixture.database.createUser({ passwordHash: await hashPassword('First operator password!'), role: 'operator', username: 'first' });
    const second = await fixture.database.createUser({ passwordHash: await hashPassword('Second operator password!'), role: 'operator', username: 'second' });
    const firstSession = await login(fixture.server, 'first', 'First operator password!');
    const secondSession = await login(fixture.server, 'second', 'Second operator password!');
    const created = await httpRequest(fixture.server, '/api/lookups', {
        body: {
            case_reference: 'CASE-BETA', consent_confirmed: true,
            input: { phone: '4155550198' }, purpose: 'Authorized account review', service: 'phone_to_ssn',
        }, cookie: firstSession.cookie, csrf: firstSession.csrf, method: 'POST',
    });

    const forbiddenLookup = await httpRequest(fixture.server, `/api/lookups/${created.data.lookup_id}`, { cookie: secondSession.cookie });
    const forbiddenAudit = await httpRequest(fixture.server, '/api/admin/audit', { cookie: firstSession.cookie });
    const forbiddenAdminPage = await httpRequest(fixture.server, '/admin', { cookie: firstSession.cookie });
    assert.equal(forbiddenLookup.statusCode, 404);
    assert.equal(forbiddenAudit.statusCode, 403);
    assert.equal(forbiddenAdminPage.statusCode, 403);
    const forbiddenBotSettings = await httpRequest(fixture.server, '/api/admin/telegram/settings', { cookie: firstSession.cookie });
    assert.equal(forbiddenBotSettings.statusCode, 403);
    const forbiddenQr = await httpRequest(fixture.server, '/api/admin/telegram/networks/1/qr', { cookie: firstSession.cookie });
    assert.equal(forbiddenQr.statusCode, 403);
    const forbiddenTransactions = await httpRequest(fixture.server, '/transactions', { cookie: firstSession.cookie });
    assert.equal(forbiddenTransactions.statusCode, 403);
    assert.doesNotMatch(forbiddenAdminPage.body, /createUserForm|auditRows/);

    const rawExpiredToken = 'expired-session-token';
    await fixture.database.createSession({
        absoluteExpiresAt: new Date(Date.now() - 1_000).toISOString(),
        createdAt: new Date(Date.now() - 10_000).toISOString(),
        csrfHash: hashToken('expired-csrf'),
        idleExpiresAt: new Date(Date.now() - 1_000).toISOString(),
        ip: '127.0.0.1',
        tokenHash: hashToken(rawExpiredToken),
        userAgent: 'test',
        userId: second.id,
    });
    const expired = await httpRequest(fixture.server, '/api/auth/me', { cookie: `tool_session=${rawExpiredToken}` });
    assert.equal(expired.statusCode, 401);

    for (let attempt = 0; attempt < 3; attempt += 1) {
        await httpRequest(fixture.server, '/api/auth/login', { body: { password: 'bad', username: 'missing' }, method: 'POST' });
    }
    const throttled = await httpRequest(fixture.server, '/api/auth/login', { body: { password: 'bad', username: 'missing' }, method: 'POST' });
    assert.equal(throttled.statusCode, 429);
    assert.ok(throttled.headers['retry-after']);
});

test('does not expose ssLOOKUP credentials in public assets', () => {
    const publicDirectory = path.join(__dirname, '..', 'public');
    const content = fs.readdirSync(publicDirectory)
        .filter((name) => fs.statSync(path.join(publicDirectory, name)).isFile())
        .map((name) => fs.readFileSync(path.join(publicDirectory, name), 'utf8'))
        .join('\n');
    assert.doesNotMatch(content, /SSLOOKUP_API_KEY|x-api-key|server-secret-test-key/i);
});
