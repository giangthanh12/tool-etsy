'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createSslookupClient, UpstreamError } = require('../src/sslookup-client');

function config(overrides = {}) {
    return {
        sslookupApiKey: 'top-secret',
        sslookupBaseUrl: 'https://sslookup.example',
        upstreamTimeoutMs: 50,
        ...overrides,
    };
}

test('uses the documented methods, paths, body, and server-side API key', async () => {
    const requests = [];
    const fetchImpl = async (url, options) => {
        requests.push({ options, url });
        if (url.endsWith('/v1/create_task')) return new Response(JSON.stringify({ tasks: [{ task_id: 'task-1' }] }), { status: 200 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const client = createSslookupClient(config(), fetchImpl);
    await client.balance();
    await client.createTask('ein', { company_name: 'Example' });
    await client.checkTask('task 1');
    await client.stopTask('task-1');

    assert.equal(requests[0].url, 'https://sslookup.example/v1/balance');
    assert.equal(requests[1].url, 'https://sslookup.example/v1/create_task');
    assert.equal(requests[1].options.method, 'POST');
    assert.deepEqual(JSON.parse(requests[1].options.body), { input: { company_name: 'Example' }, task_type: 'ein' });
    assert.equal(requests[2].url, 'https://sslookup.example/v1/check_task?task_id=task%201');
    assert.deepEqual(JSON.parse(requests[3].options.body), { task_id: 'task-1' });
    assert.equal(requests.every((request) => request.options.headers['x-api-key'] === 'top-secret'), true);
});

test('retries balance/check once on transient errors but never retries create', async () => {
    let attempts = 0;
    const retrying = createSslookupClient(config(), async () => {
        attempts += 1;
        if (attempts === 1) return new Response('{}', { status: 503 });
        return new Response('{"balance":10}', { status: 200 });
    });
    assert.equal((await retrying.balance()).balance, 10);
    assert.equal(attempts, 2);

    attempts = 0;
    const noRetry = createSslookupClient(config(), async () => {
        attempts += 1;
        return new Response('{}', { status: 503 });
    });
    await assert.rejects(noRetry.createTask('ein', {}), UpstreamError);
    assert.equal(attempts, 1);
});

test('maps 401, 422, 429, timeout and 5xx to safe errors', async () => {
    for (const status of [401, 422, 429, 500]) {
        const client = createSslookupClient(config(), async () => new Response('private upstream details', { status }));
        await assert.rejects(client.createTask('ein', {}), (error) => {
            assert.equal(error instanceof UpstreamError, true);
            assert.doesNotMatch(error.message, /private upstream details/);
            return true;
        });
    }

    const timedOut = createSslookupClient(config(), async () => {
        throw new DOMException('aborted', 'AbortError');
    });
    await assert.rejects(timedOut.checkTask('task-1'), (error) => error.code === 'UPSTREAM_TIMEOUT');
});
