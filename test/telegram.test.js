'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const messages = require('../public/i18n-catalog');
const { SERVICES } = require('../src/services');
const { CENT, classifyLookup, depositStatus, formatUnits, nowSeconds, parseBatch, parseDepositBase, validateSettings } = require('../src/telegram/domain');
const { createChainClient, createTelegramClient, TRANSFER_TOPIC } = require('../src/telegram/clients');
const { getNetwork } = require('../src/telegram/networks');
const { createBot } = require('../src/telegram/bot');
const { createWorker } = require('../src/telegram/worker');
const { registerCommands } = require('../src/telegram/commands');

const target = { chain_id: 56, token_decimals: 18, recipient: '0x' + '1'.repeat(40), token_contract: '0x' + '2'.repeat(40) };

function transferLog(overrides = {}) {
    return {
        address: target.token_contract,
        topics: [TRANSFER_TOPIC, '0x' + '0'.repeat(64), '0x' + target.recipient.slice(2).padStart(64, '0')],
        transactionHash: '0x' + 'a'.repeat(64),
        blockNumber: '0x64', logIndex: '0x2', timeStamp: '0x1234',
        data: '0x' + (1037n * CENT).toString(16).padStart(64, '0'),
        ...overrides,
    };
}

test('preserves money precision and normalizes a multiline service request', () => {
    assert.equal(formatUnits(1037n * CENT), '10.37');
    assert.equal(formatUnits(1n), '0.000000000000000001');
    assert.equal(parseDepositBase('100'), 100);
    assert.throws(() => parseDepositBase('9.99'), /Nhập số/);
    assert.throws(() => parseDepositBase('10.20'), /Nhập số/);
    const lines = parseBatch('ssn_dob_5', 'Demo|User|Sample street|Sample city| ca |00123\n\nDemo|Two|Sample 2|Test|NY|00124');
    assert.deepEqual(lines.map((row) => [row.line, row.input.state, row.input.zipcode]), [[1, 'CA', '00123'], [3, 'NY', '00124']]);
    assert.throws(() => parseBatch('ssn_dob_3', 'Demo|User|Address|01234\nOops'), /Dòng 2/);
    assert.throws(() => parseBatch('phone_to_ssn', '2025550144\n'.repeat(21)), /Tối đa 20/);
    assert.throws(() => parseBatch('constructor', 'anything'), /không hợp lệ/);
    assert.deepEqual(validateSettings({
        networks: [{ chainId: 56, enabled: true, recipient: target.recipient }, { chainId: 1, enabled: false }],
        prices: { ein: '1.90' },
    }).prices, { ein: 190 });
});

test('charges only for a recognized result from the matching task', () => {
    const response = (result) => ({ task: { status: 'done', task_id: 'a', result } });
    assert.equal(classifyLookup(response({ ssn: '000-00-0000' }), 'a', 'phone_to_ssn').status, 'matched');
    assert.equal(classifyLookup(response({ ssn: '000-00-0000' }), 'b', 'phone_to_ssn').status, 'polling');
    assert.equal(classifyLookup(response({ message: 'No results found', ssn: '000-00-0000' }), 'a', 'phone_to_ssn').status, 'no_match');
    assert.equal(classifyLookup(response({ message: 'ok' }), 'a', 'phone_to_ssn').status, 'review');
    assert.equal(classifyLookup(response(null), 'a', 'phone_to_ssn').status, 'no_match');
    assert.equal(classifyLookup(response('Credit Score: 720'), 'a', 'credit_score').status, 'matched');
});

test('reads confirmed logs on chain 56 and filters wrong token, recipient, and block', async () => {
    const client = createChainClient({
        chainId: 56,
        apiKey: 'fixture',
        fetchImpl: async (url) => {
            assert.equal(url.searchParams.get('chainid'), '56');
            if (url.searchParams.get('action') === 'eth_blockNumber') return Response.json({ result: '0x78' });
            assert.equal(url.searchParams.get('action'), 'getLogs');
            return Response.json({ status: '1', result: [
                transferLog(),
                transferLog({ address: '0x' + 'c'.repeat(40) }),
                transferLog({ topics: [TRANSFER_TOPIC, '', '0x0'] }),
                transferLog({ blockNumber: '0x71' }),
            ] });
        },
    });
    assert.equal(await client.latestBlock(), 120);
    const [event, ...extra] = await client.transfers(target, 95, 105);
    assert.equal(extra.length, 0);
    assert.equal(event.units, String(1037n * CENT));
    assert.equal(event.log_index, 2);
    assert.equal(event.chain_id, 56);
});

test('Ethereum USDT transfer with six decimals matches the same wallet units as BSC', async () => {
    const eth = { ...target, chain_id: 1, token_contract: getNetwork(1).tokenContract, token_decimals: 6 };
    const client = createChainClient({
        chainId: 1, apiKey: 'fixture', fetchImpl: async (url) => {
            assert.equal(url.searchParams.get('chainid'), '1');
            if (url.searchParams.get('action') === 'eth_call') return Response.json({ result: '0x6' });
            return Response.json({ status: '1', result: [
                transferLog({ address: eth.token_contract, data: '0x' + (10_370_000n).toString(16).padStart(64, '0') }),
            ] });
        },
    });
    assert.equal(await client.tokenIsSupported(), true);
    const [event] = await client.transfers(eth, 95, 105);
    assert.equal(event.chain_id, 1);
    assert.equal(event.units, String(1037n * CENT));
    await assert.rejects(client.transfers(target, 95, 105), /Invalid scan destination/);
});

test('sends QR and exact amount to the customer chat only', async () => {
    const sent = [];
    const repository = {
        customer: async (id) => ({ id }), setAction: async () => {},
        settings: async () => ({ networks: [{ ...getNetwork(1), enabled: true }, { ...getNetwork(56), enabled: true }] }),
        createDeposit: async (customerId, chainId, base, firstBlock) => {
            assert.equal(customerId, 4000000001);
            assert.equal(chainId, 1);
            assert.equal(base, 10);
            assert.equal(firstBlock, 101);
            return { id: '11111111-1111-1111-1111-111111111111', chain_id: 1, expected_units: String(1037n * CENT), recipient: target.recipient, expires_at: 2000000000 };
        },
    };
    const bot = createBot({
        repository, allowCustomer: () => true, chainFor: (chainId) => {
            assert.equal(chainId, 1);
            return { latestBlock: async () => 100 };
        },
        telegram: {
            send: async (...args) => { sent.push(args); },
            acknowledge: async () => {},
            photo: async (id, buffer, body) => {
                assert.ok(Buffer.isBuffer(buffer));
                sent.push([id, body.caption]);
            },
        },
    });
    const from = { id: 4000000001 };
    await bot.handleUpdate({ message: { chat: { id: 4000000001, type: 'private' }, from, text: '/start' } });
    assert.deepEqual(sent[0][2].reply_markup.keyboard.map((row) => row.map((item) => item.text)), [
        ['🔎 Dịch vụ'], ['💳 Nạp USDT', '💰 Số dư'], ['📋 Giao dịch', '❔ FAQ'], ['🌐 Ngôn ngữ'],
    ]);
    assert.equal(sent[0][2].reply_markup.is_persistent, true);
    const click = (data) => bot.handleUpdate({ callback_query: {
        id: 'callback', from, message: { chat: { id: 4000000001, type: 'private' } }, data,
    } });
    await bot.handleUpdate({ message: { chat: { id: 4000000001, type: 'private' }, from, text: '💳 Nạp USDT' } });
    assert.deepEqual(sent[1][2].reply_markup.inline_keyboard.slice(0, 2).flat().map((entry) => entry.callback_data), [
        'network:1', 'network:56',
    ]);
    await click('network:1');
    await click('fund:1:10');
    assert.equal(sent[3][0], 4000000001);
    assert.match(sent[3][1], /Ethereum Mainnet.*ERC-20/);
    assert.match(sent[3][1], /10\.37 USDT/);
    await bot.handleUpdate({ message: { chat: { id: -4000000001, type: 'group' }, from, text: '/start' } });
    assert.equal(sent.length, 4);
});

test('lookup prompts emphasize the localized service requirements and retain the input order', async () => {
    const sent = [];
    const account = { id: 30, status: 'active', action: null };
    const prices = Object.fromEntries(Object.keys(SERVICES).map((id) => [id, 125]));
    const bot = createBot({
        repository: {
            customer: async () => account,
            settings: async () => ({ prices }),
            setAction: async (_, action) => { account.action = action; },
        },
        telegram: { send: async (_, text, options) => sent.push({ text, options }), acknowledge: async () => {} },
        allowCustomer: () => true,
    });
    const clickService = (service) => bot.handleUpdate({ callback_query: {
        id: 'choose-service', data: 'service:' + service, from: { id: account.id },
        message: { chat: { id: account.id, type: 'private' } },
    } });

    for (const [index, language] of ['vi', 'en'].entries()) {
        account.telegram_language = language;
        for (const service of Object.values(SERVICES)) {
            await clickService(service.id);
            const { text, options } = sent.at(-1);
            const description = messages[`services.${service.id}.description`][index];
            const emphasis = [...description.matchAll(/\*\*([^*\n]+)\*\*/g)].map((match) => match[1]);
            assert.ok(emphasis.length > 0, service.id);
            for (const phrase of emphasis) assert.ok(text.includes(`<b>${phrase}</b>`), service.id);
            assert.equal(options.parse_mode, 'HTML');
            assert.ok(text.includes(`<pre>${service.fields.join('|')}</pre>`), service.id);
            assert.ok(text.includes(index === 0 ? '<b>1.25 USDT/lượt</b>' : '<b>1.25 USDT per lookup</b>'), service.id);
            assert.ok(text.includes(index === 0 ? '<b>Mỗi dòng là một lượt, tối đa 20 dòng.</b>' : '<b>One lookup per line, up to 20 lines.</b>'), service.id);
            assert.equal(text.includes('<b>YYYY-MM-DD</b>'), service.fields.includes('dob'), service.id);
            assert.equal(text.includes(index === 0 ? 'Dùng dấu |' : 'Separate fields with |'), service.fields.length > 1, service.id);
            assert.equal(account.action, 'lookup:' + service.id);
        }
    }
    delete prices.ein;
    await clickService('ein');
    assert.equal(account.action, null);
    assert.match(sent.at(-1).text, /<b>This service is not available\.<\/b>/);
});

test('reply-keyboard navigation and language changes preserve input state without creating orders or batches', async () => {
    const id = '12345678-1111-1111-1111-111111111111';
    const first = { id: 30, telegram_language: 'vi', status: 'active', action: null };
    const second = { id: 31, telegram_language: 'vi', status: 'active', action: null };
    const accounts = new Map([[30, first], [31, second]]);
    const network = { ...getNetwork(1), enabled: true };
    const order = { id, chain_id: 1, expected_units: String(1037n * CENT), expires_at: nowSeconds() + 1200, recipient: target.recipient };
    const sent = [];
    const effects = [];
    let messageId = 0;
    const repository = {
        customer: async (userId) => ({ ...accounts.get(userId) }),
        settings: async () => ({ networks: [network], prices: { ein: 100 } }),
        setAction: async (userId, action) => { accounts.get(userId).action = action; },
        setLanguage: async (userId, lang) => { accounts.get(userId).telegram_language = lang; },
        createDeposit: async (userId, chainId, amount, block) => { effects.push(['deposit', userId, chainId, amount, block]); return order; },
        customerDeposit: async (userId, orderId) => userId === first.id && orderId === id ? order : null,
        depositClaim: async (userId, orderId, hash) => { effects.push(['claim', userId, orderId, hash]); },
        createDraft: async (userId, sourceMessage, service, rows) => {
            effects.push(['draft', userId, sourceMessage, service, rows.length]);
            return { id, status: 'draft', price_units: String(100n * CENT), row_count: rows.length };
        },
        confirmBatch: async (userId, batchId) => { effects.push(['confirm', userId, batchId]); return { status: 'queued' }; },
    };
    const telegram = {
        send: async (userId, text, options) => { sent.push({ userId, text, options }); },
        photo: async (userId, file, options) => { sent.push({ userId, text: options.caption, options }); },
        acknowledge: async () => {},
    };
    const buildBot = (allowed = true) => createBot({
        repository, telegram, allowCustomer: () => allowed,
        chainFor: () => ({ latestBlock: async () => 100 }),
    });
    let bot = buildBot();
    const message = (text, userId = first.id) => bot.handleUpdate({
        message: { chat: { id: userId, type: 'private' }, from: { id: userId }, text, message_id: ++messageId },
    });
    const click = (data, userId = first.id) => bot.handleUpdate({
        callback_query: { id: 'demo', data, from: { id: userId }, message: { chat: { id: userId, type: 'private' }, message_id: ++messageId } },
    });
    const latest = () => sent.at(-1);
    const replyKeys = () => latest().options.reply_markup.keyboard.flat().map(({ text }) => text);
    await message('/start');
    await message('💳 Nạp USDT');
    await click('network:1');
    await click('custom:1');
    assert.deepEqual(replyKeys(), ['⬅️ Về menu chính']);
    await message('/language');
    assert.deepEqual(latest().options.reply_markup.inline_keyboard[0].map((button) => button.callback_data), ['language:vi', 'language:en']);
    await click('language:en');
    assert.equal(first.action, 'custom:1');
    assert.deepEqual(replyKeys(), ['⬅️ Back to Main Menu']);
    assert.match(latest().text, /Enter a whole USDT amount/);
    assert.deepEqual(effects, []);
    await message('11');
    assert.deepEqual(effects, [['deposit', first.id, 1, 11, 101]]);
    assert.match(latest().text, /Send exactly: 10\.37 USDT/);

    await click('claim:' + id, second.id);
    assert.equal(second.action, null);
    assert.match(latest().text, /Không tìm thấy/);
    await click('claim:' + id);
    await message('/language');
    await click('language:vi');
    assert.equal(first.action, 'claim:' + id);
    assert.deepEqual(replyKeys(), ['⬅️ Về menu chính']);
    const hash = '0x' + 'b'.repeat(64);
    await message(hash);
    assert.deepEqual(effects.at(-1), ['claim', first.id, id, hash]);
    assert.equal(first.action, null);

    await click('service:ein');
    await message('/language');
    await click('language:en');
    assert.equal(first.action, 'lookup:ein');
    assert.match(latest().text, /company_name\|address\|city\|state\|zipcode/);
    await message('Sample Company|10 Sample St|Austin|??|73301');
    assert.match(latest().text, /Line 1: Enter a two-letter state code/);
    assert.equal(effects.length, 2);
    const validLine = 'Sample Company|10 Sample St|Austin|TX|73301';
    await message(validLine);
    assert.deepEqual(effects.at(-1).slice(3), ['ein', 1]);
    assert.equal(latest().options.parse_mode, 'HTML');
    assert.match(latest().text, /<b>Maximum: 1\.00 USDT<\/b>/);
    assert.match(latest().text, /Only successful results are charged/);
    await click('confirm:' + id);
    await message('⬅️ Về menu chính'); // A button from the previous locale is still understood.
    assert.equal(first.action, null);
    assert.deepEqual(effects.map(([action]) => action), ['deposit', 'claim', 'draft', 'confirm']);
    bot = buildBot();
    await message('/menu');
    assert.equal(latest().text, 'Choose an option.');
    await message('/start', second.id);
    assert.equal(latest().text, 'Chọn chức năng.');
    bot = buildBot(false);
    await message('/start', second.id);
    assert.deepEqual(replyKeys(), ['❔ FAQ', '🌐 Ngôn ngữ']);
    await message('💳 Nạp USDT', second.id);
    assert.match(latest().text, /chưa được cấp quyền/);
    assert.equal(effects.length, 4);
});

test('Transaction checks the owner and never reopens an expired QR or claim', async () => {
    const expired = { id: '11111111-1111-1111-1111-111111111111', expires_at: nowSeconds(), expected_units: String(1037n * CENT) };
    assert.equal(depositStatus(expired, expired.expires_at), 'expired');
    assert.equal(depositStatus({ ...expired, paid_at: expired.expires_at - 1 }, expired.expires_at), 'paid');
    const sent = [];
    const bot = createBot({
        repository: {
            customer: async (id) => ({ id }),
            setAction: async (_, state) => assert.equal(state, null),
            customerDeposit: async (userId, id) => userId === 77 && id === expired.id ? expired : null,
        },
        allowCustomer: () => true,
        chainFor: () => assert.fail('Checking an order must not call the network'),
        qr: { toBuffer: () => assert.fail('Expired orders must not return a QR') },
        telegram: { acknowledge: async () => {}, send: async (...message) => sent.push(message) },
    });
    async function click(action, userId) {
        await bot.handleUpdate({ callback_query: {
            id: 'callback', data: action + ':' + expired.id, from: { id: userId },
            message: { chat: { id: userId, type: 'private' } },
        } });
    }
    await click('order', 77);
    await click('qr', 77);
    await click('claim', 77);
    await click('order', 78);
    assert.ok(sent.slice(0, 3).every((message) => message[1].includes('Hết hạn')));
    assert.ok(sent[0][2].reply_markup.inline_keyboard.flat().every((button) => !button.callback_data.startsWith('claim:')));
    assert.equal(sent[3][1], 'Không tìm thấy giao dịch.');
});

test('inactive Telegram customers can see the wallet and orders, with no write actions from old buttons', async () => {
    const id = '11111111-1111-1111-1111-111111111111';
    const order = { id, chain_id: 56, expected_units: String(1037n * CENT), expires_at: nowSeconds() + 300 };
    const sender = { id: 10, first_name: 'Khách', username: 'demo' };
    const chat = { id: 10, type: 'private' };
    const account = { id: 10, balance: String(1000n * CENT), held: '0', action: 'lookup:ein', status: 'inactive' };
    const sent = [];
    const bot = createBot({
        allowCustomer: () => true,
        repository: {
            customer: async (_, __, profile) => { assert.equal(profile, sender); return account; },
            setAction: async (_, action) => assert.equal(action, null),
            walletHistory: async () => [{ kind: 'manual_credit', delta_units: account.balance }],
            recentDeposits: async () => [order],
            customerDeposit: async () => order,
            createDraft: () => assert.fail('Inactive account must not create a lookup'),
            confirmBatch: () => assert.fail('Inactive account must not confirm a lookup'),
            createDeposit: () => assert.fail('Inactive account must not create a deposit'),
        },
        telegram: {
            acknowledge: async () => {},
            send: async (_, text, options) => sent.push({ text, options }),
            photo: () => assert.fail('Inactive account must not display a QR'),
        },
    });
    const click = (data) => bot.handleUpdate({ callback_query: { id: data, from: sender, message: { chat }, data } });
    const message = (text) => bot.handleUpdate({ message: { chat, from: sender, text } });
    await click('wallet');
    assert.match(sent.at(-1).text, /Quản trị viên cộng: \+10\.00 USDT/);
    await message('/transactions');
    assert.match(sent.at(-1).text, /Giao dịch nạp gần đây/);
    await click('qr:' + id);
    const buttons = sent.at(-1).options.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
    assert.deepEqual(buttons, ['order:' + id, 'orders', 'menu']);
    for (const callback of ['deposit', 'fund:56:10', 'claim:' + id, 'services', 'confirm:' + id]) {
        await click(callback);
        assert.match(sent.at(-1).text, /tạm ngưng/);
    }
    await message('Sample company');
    assert.match(sent.at(-1).text, /tạm ngưng/);
});

test('deposit worker skips stale scan windows and expired TxID claims', async () => {
    const worker = createWorker({
        repository: {
            scanWindows: async () => [{
                recipient: target.recipient, token_contract: target.token_contract, first_block: 100, last_expiry: nowSeconds(),
            }],
            pendingClaims: async () => [{ expires_at: nowSeconds(), claim_hash: 'fixture' }],
        },
        chainFor: () => assert.fail('No network query is needed for expired windows or claims'),
    });
    await worker.scanDeposits();
    await worker.scanClaims();
});

test('a restricted BSC plan does not stop Ethereum deposits', async () => {
    const deposits = [];
    const cursorKeys = [];
    const expiry = nowSeconds() + 90;
    const worker = createWorker({
        repository: {
            scanWindows: async () => [56, 1].map((chain_id) => ({ ...target, chain_id, first_block: 100, last_expiry: expiry })),
            getCursor: async () => null,
            recordTransfer: async (event) => deposits.push(event.chain_id),
            saveCursor: async (key) => cursorKeys.push(key),
        },
        chainFor: (id) => ({
            confirmations: 15,
            latestBlock: async () => {
                if (id === 56) throw new Error('Paid plan required');
                return 120;
            },
            transfers: async () => [{ chain_id: id }],
        }),
    });
    await worker.scanDeposits();
    assert.deepEqual(deposits, [1]);
    assert.match(cursorKeys[0], /^evm:1:/);
});

test('multipart TXT sends bytes directly to Telegram', async () => {
    const client = createTelegramClient('123:test_token', {
        fetchImpl: async (url, options) => {
            assert.match(url, /sendDocument$/);
            assert.equal(options.body.get('chat_id'), '4000000001');
            const file = options.body.get('document');
            assert.equal(file.name, 'ket-qua.txt');
            assert.equal(await file.text(), 'Kết quả mẫu');
            return Response.json({ ok: true, result: {} });
        },
    });
    await client.document(4000000001, 'Kết quả mẫu', { caption: '3/3' });
});

test('command registration sends Vietnamese and English descriptions in private chats', async () => {
    const calls = [];
    const client = createTelegramClient('123:test_token', {
        fetchImpl: async (url, options) => {
            assert.equal(new URL(url).pathname.split('/').pop(), 'setMyCommands');
            calls.push(JSON.parse(options.body));
            return Response.json({ ok: true, result: true });
        },
    });
    await registerCommands(client);
    assert.deepEqual(calls.map((call) => call.language_code), ['', 'vi', 'en']);
    for (const { scope, commands } of calls) {
        assert.equal(scope.type, 'all_private_chats');
        assert.deepEqual(commands.map(({ command }) => command), ['start', 'menu', 'transactions', 'id', 'language']);
    }
    assert.equal(calls[1].commands[0].description, 'Mở bot và menu chính');
    assert.equal(calls[2].commands[0].description, 'Start the bot and show the main menu');
});

test('worker edits progress and delivers batches over two rows as TXT', async () => {
    const messages = [];
    const data = [
        { line_number: 1, status: 'matched', result_data: { example: 'fixture' } },
        { line_number: 2, status: 'no_match' },
        { line_number: 3, status: 'failed' },
    ];
    const repository = {
        pendingDeliveries: async () => [{ id: 'batch', status: 'done', progress_message: 9, chat_id: 41 }],
        batchRows: async () => data,
        saveProgress: async () => {},
        markDelivered: async () => messages.push('delivered'),
    };
    const telegram = {
        edit: async (_, id, summary) => { assert.equal(id, 9); messages.push(summary); },
        document: async (_, contents) => messages.push(contents),
    };
    const worker = createWorker({ repository, telegram });
    await worker.deliverProgress();
    assert.match(messages[0], /3\/3 · Có kết quả 1/);
    assert.match(messages[1], /Dòng 2\nKhông tìm thấy/);
    assert.equal(messages[2], 'delivered');
});

test('worker uses the latest saved language for deposit notices and lookup results', async () => {
    const sent = [];
    const english = {
        id: 'deposit-en', chat_id: 41, chain_id: 1, paid_units: String(1037n * CENT),
        tx_hash: '0x' + '1'.repeat(64), telegram_language: 'en',
    };
    const worker = createWorker({
        repository: {
            pendingNotifications: async () => [english, { ...english, id: 'deposit-vi', telegram_language: 'vi' }],
            markNotified: async () => {},
            pendingDeliveries: async () => [{ id: 'batch-en', chat_id: 41, status: 'done', telegram_language: 'en' }],
            batchRows: async () => [
                { status: 'matched', line_number: 1, result_data: 'Giá trị mẫu chưa dịch' },
                { status: 'no_match', line_number: 2 },
            ],
            saveProgress: async () => {},
            markDelivered: async () => {},
        },
        telegram: { send: async (_, text, options) => { sent.push({ text, options }); return { message_id: 42 }; } },
    });
    await worker.notifyDeposits();
    await worker.deliverProgress();
    assert.match(sent[0].text, /^Credited 10\.37 USDT\./);
    assert.match(sent[1].text, /^Đã cộng 10\.37 USDT\./);
    assert.match(sent[2].text, /^Processed 2\/2/);
    assert.match(sent[3].text, /Line 1\nGiá trị mẫu chưa dịch\n\nLine 2\nNo match/);
    assert.deepEqual(sent[3].options, { protect_content: true });
});
