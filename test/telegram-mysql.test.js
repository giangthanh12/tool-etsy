'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const test = require('node:test');
const mysql = require('mysql2/promise');

const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/database');
const { CENT, nowSeconds, parseCreditAmount } = require('../src/telegram/domain');
const { getNetwork } = require('../src/telegram/networks');

const socketPath = process.env.TELEGRAM_TEST_MYSQL_SOCKET;

test('MySQL: deposit emails select only new automatic credits and persist retry and delivery state', {
    skip: !socketPath,
}, async (context) => {
    const config = loadConfig({ environment: 'test', mysqlUser: 'root', mysqlPassword: '', mysqlDatabase: 'tool_etsy_telegram_test' });
    config.mysql.socketPath = socketPath;
    const database = await openDatabase(config);
    context.after(() => database.close());
    const clock = await mysql.createConnection(config.mysql);
    context.after(() => clock.end());
    const repo = database.telegram;
    const recipient = '0x' + randomBytes(20).toString('hex');
    const customer = randomInt(2000000000, 3000000000);
    const admin = await database.createUser({ username: 'mail-test-' + randomBytes(5).toString('hex'), passwordHash: 'fixture', role: 'admin' });
    await repo.updateSettings({ networks: [{ chainId: 56, enabled: true, recipient }], prices: {} });
    await repo.customer(customer, customer);

    async function deposit(base, automatic) {
        const order = await repo.createDeposit(customer, 56, base, 100);
        const transfer = {
            chain_id: 56, tx_hash: '0x' + randomBytes(32).toString('hex'), log_index: 1,
            recipient, token_contract: getNetwork(56).tokenContract, units: order.expected_units,
            block_number: 100, block_time: nowSeconds(),
        };
        await repo.recordTransfer(transfer, automatic);
        return { order, transfer };
    }

    const old = await deposit(10, true);
    const startAt = await repo.startDepositEmails();
    await clock.execute('UPDATE tg_deposits SET paid_at = ? WHERE id = ?', [startAt - 1, old.order.id]);
    const paid = await deposit(11, true);
    await repo.recordTransfer(paid.transfer);
    await repo.markNotified(paid.order.id);
    const manual = await deposit(12, false);
    await repo.reconcile(manual.order.id, 56, manual.transfer.tx_hash, 1, admin.id);
    const uncredited = await deposit(13, false);
    await clock.execute('UPDATE tg_deposits SET paid_at = ? WHERE id IN (?, ?)', [startAt, paid.order.id, manual.order.id]);
    const fixtureIds = new Set([old.order.id, paid.order.id, manual.order.id, uncredited.order.id]);
    const pending = async (repository) => (await repository.pendingDepositEmails(startAt)).filter((row) => fixtureIds.has(row.id));
    assert.deepEqual((await pending(repo)).map(({ id, attempts }) => [id, attempts]), [[paid.order.id, 0]]);

    const claims = await Promise.all([repo.claimDepositEmail(paid.order.id, 0, 60), repo.claimDepositEmail(paid.order.id, 0, 60)]);
    assert.deepEqual(claims.sort(), [false, true]);
    assert.deepEqual(await pending(repo), []);

    const restarted = await openDatabase(config);
    context.after(() => restarted.close());
    assert.equal(await restarted.telegram.startDepositEmails(), startAt);
    assert.deepEqual(await pending(restarted.telegram), []);
    await clock.execute('UPDATE tg_deposit_emails SET next_attempt_at = 0 WHERE deposit_id = ?', [paid.order.id]);
    assert.deepEqual((await pending(restarted.telegram)).map(({ id, attempts }) => [id, attempts]), [[paid.order.id, 1]]);
    assert.equal(await restarted.telegram.claimDepositEmail(paid.order.id, 1, 300), true);
    await restarted.telegram.markDepositEmailSent(paid.order.id);
    assert.deepEqual(await pending(repo), []);
    const [ledger] = await clock.execute('SELECT event_key FROM tg_ledger WHERE event_key = ?', ['deposit:' + paid.order.id]);
    assert.equal(ledger.length, 1);
});

test('MySQL: independent settlement by chain, wallet snapshots, expiry, and lookup holds', {
    skip: !socketPath,
}, async (context) => {
    const config = loadConfig({ environment: 'test', mysqlUser: 'root', mysqlPassword: '', mysqlDatabase: 'tool_etsy_telegram_test' });
    config.mysql.socketPath = socketPath;
    const database = await openDatabase(config);
    context.after(() => database.close());
    const repo = database.telegram;
    const recipient = '0x' + randomBytes(20).toString('hex');
    const tokenContract = getNetwork(56).tokenContract;
    const firstCustomer = randomInt(10000, 1000000000);
    const secondCustomer = firstCustomer + 1;
    await repo.updateSettings({
        networks: [56, 1].map((chainId) => ({ chainId, enabled: true, recipient })),
        prices: { ein: 200 },
    });
    await repo.customer(firstCustomer, firstCustomer);
    await repo.customer(secondCustomer, secondCustomer);
    assert.equal((await repo.customer(firstCustomer, firstCustomer)).telegram_language, 'vi');
    await repo.setLanguage(firstCustomer, 'en');
    assert.equal((await repo.customer(firstCustomer, firstCustomer)).telegram_language, 'en');
    assert.equal((await repo.customer(secondCustomer, secondCustomer)).telegram_language, 'vi');

    const [left, right] = await Promise.all([repo.createDeposit(firstCustomer, 56, 10, 100), repo.createDeposit(secondCustomer, 56, 10, 100)]);
    const eth = await repo.createDeposit(secondCustomer, 1, 10, 100);
    assert.equal(eth.chain_id, 1);
    assert.equal(eth.token_decimals, 6);
    assert.notEqual(left.expected_units, right.expected_units);
    const event = {
        chain_id: 56, tx_hash: '0x' + randomBytes(32).toString('hex'), log_index: 1, recipient, token_contract: tokenContract,
        units: left.expected_units, block_number: 100, block_time: nowSeconds(),
    };
    await Promise.all([repo.recordTransfer(event), repo.recordTransfer(event)]);
    assert.equal((await repo.customer(firstCustomer, firstCustomer)).balance, event.units);
    assert.equal((await repo.customer(secondCustomer, secondCustomer)).balance, '0');
    const ethEvent = { ...event, chain_id: 1, token_contract: eth.token_contract, units: eth.expected_units };
    await repo.recordTransfer(ethEvent);
    assert.equal((await repo.customerDeposit(secondCustomer, eth.id)).paid_units, eth.expected_units);
    const ethOrders = await repo.listDeposits({ limit: 50, offset: 0, status: 'paid', chainId: 1 });
    assert.ok(ethOrders.items.some((order) => order.id === eth.id && order.tx_hash === event.tx_hash));
    assert.ok(ethOrders.items.every((order) => order.chain_id === 1));
    await repo.markNotified(eth.id);
    const notice = (await repo.pendingNotifications()).find((item) => item.id === left.id);
    assert.equal(notice.id, left.id);
    assert.equal(notice.telegram_language, 'en');
    await repo.markNotified(notice.id);

    const overpay = { ...event, tx_hash: '0x' + randomBytes(32).toString('hex'), units: String(2000n * CENT) };
    await repo.recordTransfer(overpay);
    const review = await repo.listReconciliation();
    assert.ok(review.transfers.some((item) => item.tx_hash === overpay.tx_hash));
    await repo.depositClaim(secondCustomer, right.id, overpay.tx_hash);
    await assert.rejects(repo.reconcile(right.id, 1, overpay.tx_hash, 1, 1), /Không tìm thấy/);
    await repo.reconcile(right.id, 56, overpay.tx_hash, 1, 1);
    assert.equal((await repo.customer(secondCustomer, secondCustomer)).balance, String(BigInt(overpay.units) + BigInt(eth.expected_units)));
    await repo.markNotified(right.id);
    await assert.rejects(repo.reconcile(right.id, 56, overpay.tx_hash, 1, 1), /đã được ghi có/);

    const batch = await repo.createDraft(firstCustomer, 200, 'ein', [
        { line: 1, input: { company_name: 'Sample business' } },
        { line: 2, input: { company_name: 'Another sample' } },
    ]);
    await assert.rejects(repo.confirmBatch(secondCustomer, batch.id), /hết hạn/);
    await Promise.all([repo.confirmBatch(firstCustomer, batch.id), repo.confirmBatch(firstCustomer, batch.id)]);
    assert.equal((await repo.customer(firstCustomer, firstCustomer)).held, String(400n * CENT));
    const [successful, noMatch] = (await repo.dueRows()).filter((row) => row.batch_id === batch.id);
    assert.equal(await repo.markSubmitting(successful), true);
    await repo.markPolling(successful, 'mock-task');
    await Promise.all([repo.settle(successful, 'matched', { test: 'fixture' }), repo.settle(successful, 'matched', { test: 'fixture' })]);
    await repo.settle(noMatch, 'no_match');
    const customer = await repo.customer(firstCustomer, firstCustomer);
    assert.equal(customer.held, '0');
    assert.equal(customer.balance, String(BigInt(event.units) - 200n * CENT));
    const finalBatch = (await repo.pendingDeliveries()).find((item) => item.id === batch.id);
    assert.equal(finalBatch.status, 'done');
    assert.equal(finalBatch.telegram_language, 'en');
    assert.deepEqual((await repo.batchRows(batch.id))[0].result_data, { test: 'fixture' });
    await repo.markDelivered(batch.id);
    assert.equal((await repo.batchRows(batch.id))[0].result_data, null);

    const timedOut = await repo.createDeposit(firstCustomer, 56, 20, 100);
    assert.equal(timedOut.expires_at - timedOut.created_at, 30 * 60);
    const claimHash = '0x' + randomBytes(32).toString('hex');
    await repo.depositClaim(firstCustomer, timedOut.id, claimHash);
    const db = await mysql.createConnection(config.mysql);
    try {
        await db.execute('UPDATE tg_deposits SET created_at = UNIX_TIMESTAMP() - 1800, expires_at = UNIX_TIMESTAMP() WHERE id = ?', [timedOut.id]);
    } finally {
        await db.end();
    }
    assert.ok(!(await repo.scanWindows()).some((window) => window.recipient === recipient));
    assert.ok(!(await repo.pendingClaims()).some((claim) => claim.id === timedOut.id));
    await assert.rejects(repo.depositClaim(firstCustomer, timedOut.id, claimHash), /hết hạn/);
    await repo.recordTransfer({ ...event, tx_hash: claimHash, units: timedOut.expected_units, block_time: nowSeconds() - 1 });
    assert.equal((await repo.customer(firstCustomer, firstCustomer)).balance, customer.balance);
    assert.equal((await repo.customerDeposit(firstCustomer, timedOut.id)).paid_at, null);
    const { items } = await repo.listDeposits({ limit: 50, offset: 0, status: 'expired' });
    assert.equal(items.find((item) => item.id === timedOut.id).status, 'expired');

    const originalWalletOrder = await repo.createDeposit(firstCustomer, 1, 25, 100);
    const ethereumWallet = '0x' + randomBytes(20).toString('hex');
    await repo.updateSettings({
        networks: [{ chainId: 56, enabled: true, recipient }, { chainId: 1, enabled: true, recipient: ethereumWallet }],
        prices: { ein: 200 },
    });
    const newWalletOrder = await repo.createDeposit(secondCustomer, 1, 25, 100);
    assert.equal((await repo.customerDeposit(firstCustomer, originalWalletOrder.id)).recipient, recipient);
    assert.equal(newWalletOrder.recipient, ethereumWallet);
    await repo.depositClaim(firstCustomer, originalWalletOrder.id, claimHash);
    assert.ok((await repo.pendingClaims()).some((claim) => claim.id === originalWalletOrder.id && claim.chain_id === 1));
});

test('MySQL: customer status and admin credit preserve accounting and audit', {
    skip: !socketPath,
}, async (context) => {
    const config = loadConfig({ environment: 'test', mysqlUser: 'root', mysqlPassword: '', mysqlDatabase: 'tool_etsy_telegram_test' });
    config.mysql.socketPath = socketPath;
    const database = await openDatabase(config);
    context.after(() => database.close());
    const repo = database.telegram;
    const id = randomInt(1000000000, 2000000000);
    const recipient = '0x' + randomBytes(20).toString('hex');
    const suffix = randomBytes(4).toString('hex');
    const admin = await database.createUser({ username: 'customer-test-' + suffix, passwordHash: 'fixture', role: 'admin' });
    const actor = { actorUserId: admin.id };
    const profile = { first_name: 'Khách', last_name: 'Thử ' + suffix, username: 'demo_' + suffix };
    assert.equal((await repo.customer(id, id, profile)).status, 'active');
    await repo.customer(id + 1, id + 1);

    const credit = { units: parseCreditAmount('10'), reason: 'Số dư thử', requestId: randomUUID() };
    const responses = await Promise.all([repo.addCustomerCredit(id, credit, actor), repo.addCustomerCredit(id, credit, actor)]);
    assert.deepEqual(responses.map(({ replayed }) => replayed).sort(), [false, true]);
    assert.ok(responses.every(({ customer }) => customer.availableBalance === '10.00'));
    await assert.rejects(repo.addCustomerCredit(id, { ...credit, units: parseCreditAmount('20') }, actor), /lần cộng khác/);
    await assert.rejects(repo.addCustomerCredit(id + 1, credit, actor), /lần cộng khác/);
    const failed = { ...credit, requestId: randomUUID() };
    await assert.rejects(repo.addCustomerCredit(id, failed, { actorUserId: 999999999 }));
    let details = await repo.customerDetails(id);
    assert.equal(details.customer.balance, '10.00');
    assert.deepEqual(details.history.map(({ kind, amount, actor, reason }) => [kind, amount, actor, reason]), [
        ['manual_credit', '10.00', admin.username, 'Số dư thử'],
    ]);

    await repo.updateSettings({
        networks: [56, 1].map((chainId) => ({ chainId, enabled: true, recipient })), prices: { ein: 200 },
    });
    await repo.setAction(id, 'lookup:ein');
    const contents = [{ line: 1, input: { company_name: 'Sample company' } }];
    const confirmed = await repo.createDraft(id, 201, 'ein', contents);
    await repo.confirmBatch(id, confirmed.id);
    const draft = await repo.createDraft(id, 202, 'ein', contents);
    const order = await repo.createDeposit(id, 56, 10, 100);
    assert.equal((await repo.setCustomerStatus(id, 'inactive', actor)).availableBalance, '8.00');
    await repo.setAction(id, 'claim:' + order.id);
    const refreshed = await repo.customer(id, id, { ...profile, username: undefined });
    assert.equal(refreshed.action, null);
    assert.equal(refreshed.status, 'inactive');
    assert.equal(refreshed.telegram_username, null);
    const listed = await repo.listCustomers({ query: 'thử ' + suffix, status: 'inactive', limit: 25, offset: 0 });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, String(id));
    assert.equal(listed.items[0].held, '2.00');
    await assert.rejects(repo.createDeposit(id, 56, 20, 100), /tạm ngưng/);
    await assert.rejects(repo.createDraft(id, 203, 'ein', contents), /tạm ngưng/);
    await assert.rejects(repo.confirmBatch(id, draft.id), /tạm ngưng/);
    const txHash = '0x' + randomBytes(32).toString('hex');
    await assert.rejects(repo.depositClaim(id, order.id, txHash), /tạm ngưng/);

    const due = (await repo.dueRows()).find((row) => row.batch_id === confirmed.id);
    const laterCredit = { units: parseCreditAmount('1.25'), reason: 'Điều chỉnh thử', requestId: randomUUID() };
    await Promise.all([
        repo.addCustomerCredit(id, laterCredit, actor),
        repo.settle(due, 'matched', { test: 'fixture' }),
        repo.recordTransfer({
            chain_id: 56, tx_hash: txHash, log_index: 1, recipient, token_contract: getNetwork(56).tokenContract,
            units: order.expected_units, block_number: 100, block_time: nowSeconds(),
        }),
    ]);
    const account = await repo.customer(id, id);
    assert.equal(account.balance, (925n * CENT + BigInt(order.expected_units)).toString());
    assert.equal(account.held, '0');
    details = await repo.customerDetails(id);
    assert.equal(details.customer.status, 'inactive');
    assert.deepEqual(details.history.map((row) => row.kind).sort(), ['deposit', 'lookup', 'manual_credit', 'manual_credit']);
    await repo.setCustomerStatus(id, 'active', actor);
    assert.equal((await repo.confirmBatch(id, draft.id)).status, 'queued');
    const { items } = await database.listAudit({ limit: 100, offset: 0 });
    const events = items.filter((item) => String(item.actor_user_id) === String(admin.id));
    assert.equal(events.filter((item) => item.action === 'telegram_customer_credited').length, 2);
    assert.equal(events.filter((item) => item.action === 'telegram_customer_status_changed').length, 2);
});
