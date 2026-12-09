'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
    createDepositEmailJob, createDepositEmailSender, depositEmailErrorCode, readDepositEmailConfig,
} = require('../src/telegram/deposit-email');
const { CENT } = require('../src/telegram/domain');
const { runTelegram } = require('../src/telegram/worker');

const payment = {
    id: '12345678-1111-1111-1111-111111111111', chain_id: 56, paid_units: String(2550n * CENT),
    paid_at: Date.parse('2026-12-01T00:00:00Z') / 1000, tx_hash: '0x' + 'a'.repeat(64), attempts: 0,
};

test('Gmail transport requires STARTTLS and sends a plain-text receipt with a stable Message-ID', async () => {
    assert.equal(readDepositEmailConfig({}).enabled, false);
    const config = readDepositEmailConfig({
        DEPOSIT_EMAIL_ENABLED: ' true ', DEPOSIT_EMAIL_TO: 'admin@example.com',
        GMAIL_SMTP_USER: 'sender@gmail.com ', GMAIL_SMTP_APP_PASSWORD: 'aaaa bbbb cccc dddd',
    });
    assert.equal(config.enabled, true);
    const messages = [];
    let verifies = 0;
    const sender = createDepositEmailSender(config, (options) => {
        assert.equal(options.host, 'smtp.gmail.com');
        assert.equal(options.port, 587);
        assert.equal(options.secure, false);
        assert.equal(options.requireTLS, true);
        assert.deepEqual(options.auth, { user: 'sender@gmail.com', pass: 'aaaabbbbccccdddd' });
        return {
            verify: async () => { verifies += 1; },
            sendMail: async (message) => { messages.push(message); return { accepted: [message.to] }; },
        };
    });
    await sender.verify();
    assert.equal(verifies, 1);
    assert.equal(messages.length, 0);
    await sender.sendTest();
    await sender.sendDeposit(payment);
    await sender.sendDeposit(payment);
    assert.match(messages[0].subject, /Kiểm tra SMTP Gmail/);
    const [, receipt, repeated] = messages;
    assert.equal(receipt.to, 'admin@example.com');
    assert.deepEqual(receipt.from, { name: 'Tool Etsy', address: 'sender@gmail.com' });
    assert.equal(receipt.subject, '[Tool Etsy] Đã nhận 25.50 USDT · BEP-20');
    assert.ok(receipt.text.includes(payment.id) && receipt.text.includes(payment.tx_hash));
    assert.match(receipt.text, /BNB Smart Chain Mainnet.*BEP-20/);
    assert.match(receipt.text, /7:00:00.*giờ Việt Nam/);
    assert.equal(receipt.messageId, repeated.messageId);
    assert.equal(receipt.html, undefined);
});

test('SMTP configuration and transport failures expose safe error codes', async () => {
    const config = { to: 'admin@example.com', user: 'sender@gmail.com', appPassword: 'aaaabbbbccccdddd' };
    for (const invalid of [{ appPassword: '' }, { to: 'first@example.org,second@example.org' }, { user: 'bad\n@example.org' }]) {
        assert.throws(() => createDepositEmailSender({ ...config, ...invalid }, () => assert.fail('unexpected SMTP transport')), {
            code: 'SMTP_CONFIG_INVALID',
        });
    }
    const sender = createDepositEmailSender(config, () => ({ sendMail: async () => ({ accepted: [] }) }));
    await assert.rejects(sender.sendDeposit(payment), { code: 'SMTP_NOT_ACCEPTED' });
    assert.equal(depositEmailErrorCode({ code: 'EAUTH', message: 'hidden SMTP credentials' }), 'EAUTH');
    assert.equal(depositEmailErrorCode({ code: 'unknown', responseCode: 421 }), 'SMTP_421');
    assert.equal(depositEmailErrorCode({ code: 'hidden SMTP credentials' }), 'SMTP_FAILED');
});

test('deposit email reserves retries before sending and resumes the same deposit after restart', async () => {
    let attempts = 0;
    let sent = false;
    let due = true;
    const actions = [];
    const repository = {
        startDepositEmails: async () => 100,
        pendingDepositEmails: async (since) => {
            assert.equal(since, 100);
            return due && !sent ? [{ ...payment, attempts }] : [];
        },
        claimDepositEmail: async (id, count, delay) => {
            assert.equal(count, attempts);
            actions.push(['claim', id, delay]);
            attempts += 1;
            due = false;
            return true;
        },
        markDepositEmailSent: async (id) => { actions.push(['sent', id]); sent = true; },
    };
    const retryJob = () => createDepositEmailJob({
        repository,
        sender: { sendDeposit: async () => {
            actions.push(['smtp']);
            if (attempts < 5) throw Object.assign(new Error('private SMTP details'), { code: 'ECONNECTION' });
        } },
        signal: new AbortController().signal,
        onError: (code, id) => actions.push(['error', code, id]),
    });

    const firstWorker = retryJob();
    await firstWorker();
    await firstWorker();
    assert.deepEqual(actions, [['claim', payment.id, 60], ['smtp'], ['error', 'ECONNECTION', payment.id]]);
    const restartedWorker = retryJob();
    for (const delay of [300, 900, 3600, 3600]) {
        due = true;
        const firstAction = actions.length;
        await restartedWorker();
        assert.deepEqual(actions[firstAction], ['claim', payment.id, delay]);
    }
    assert.deepEqual(actions.at(-1), ['sent', payment.id]);
    const actionCount = actions.length;
    due = true;
    await retryJob()();
    assert.equal(actions.length, actionCount);
});

test('SMTP failure leaves Telegram notifications and deposit scans running', async () => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]);
    const ran = new Set();
    const record = (name) => {
        ran.add(name);
        if (ran.size === 3) controller.abort();
    };
    const depositEmailJob = createDepositEmailJob({
        repository: {
            startDepositEmails: async () => 100,
            pendingDepositEmails: async () => [payment],
            claimDepositEmail: async () => true,
            markDepositEmailSent: async () => assert.fail('Failed email must not be marked sent'),
        },
        sender: { sendDeposit: async () => { throw new Error('SMTP offline'); } },
        signal,
        onError: () => record('email-error'),
    });
    await runTelegram({
        bot: {}, telegram: { getUpdates: async () => [] },
        repository: { getCursor: async () => 0, purgePayloads: async () => {} },
        worker: {
            processLookups: async () => {}, deliverProgress: async () => {}, scanClaims: async () => {},
            notifyDeposits: async () => record('telegram'), scanDeposits: async () => record('scan'),
        },
        onError: (label) => assert.fail(label), signal, scanEnabled: true, depositEmailJob,
    });
    assert.deepEqual(ran, new Set(['telegram', 'scan', 'email-error']));
});
