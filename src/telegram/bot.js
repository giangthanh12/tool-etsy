'use strict';

const QRCode = require('qrcode');
const {
    CENT, MAX_LINES, TX_HASH, TelegramDomainError, depositStatus, formatUnits, nowSeconds,
    parseBatch, parseDepositBase, telegramError,
} = require('./domain');
const { SERVICES } = require('../services');
const { LANGUAGES, errorText, telegramLanguage, translate } = require('./i18n');
const { getNetwork } = require('./networks');

const UUID_PATTERN = '[a-f0-9-]{36}';
const ORDER_ACTION = new RegExp('^(order|qr|claim):(' + UUID_PATTERN + ')$');
const CONFIRM_ACTION = new RegExp('^confirm:(' + UUID_PATTERN + ')$');
const PRESETS = [10, 20, 50, 100];
const PRIVATE = { protect_content: true };
const NAVIGATION = new Map([
    ['Về menu', 'menu'], ['Về menu chính', 'menu'], ['Back to Main Menu', 'menu'],
    ['Dịch vụ', 'services'], ['Services', 'services'], ['Nạp tiền', 'deposit'], ['Nạp USDT', 'deposit'], ['Add funds', 'deposit'],
    ['Số dư', 'wallet'], ['Thông tin số dư', 'wallet'], ['Balance', 'wallet'],
    ['Giao dịch', 'orders'], ['Transaction', 'orders'], ['Transactions', 'orders'],
    ['FAQ', 'faq'], ['Ngôn ngữ', 'language'], ['Language', 'language'],
].map(([label, action]) => [label.toLowerCase(), action]));

for (const language of Object.keys(LANGUAGES)) {
    for (const action of ['services', 'deposit', 'wallet', 'orders', 'faq', 'language', 'back']) {
        NAVIGATION.set(translate(language, action).toLowerCase(), action === 'back' ? 'menu' : action);
    }
}

const COMMANDS = { start: 'menu', menu: 'menu', transaction: 'orders', transactions: 'orders', id: 'id', language: 'language' };
const callback = (text, data) => ({ text, callback_data: data });
const inline = (...rows) => ({ reply_markup: { inline_keyboard: rows } });
const reply = (rows, persistent) => ({
    reply_markup: { keyboard: rows.map((row) => row.map((text) => ({ text }))), resize_keyboard: true, is_persistent: persistent },
});
const networkLabel = (network) => network.name + ' (' + network.standard + ')';
const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const boldHtml = (text) => '<b>' + escapeHtml(text) + '</b>';
const lookupHtml = (text) => escapeHtml(text).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

function createBot({ telegram, repository, chainFor, allowCustomer, qr = QRCode }) {
    function conversation(chatId, account) {
        const language = telegramLanguage(account.telegram_language);
        const t = (key, params) => translate(language, key, params);
        return {
            chatId, account, id: account.id, language, t,
            allowed: allowCustomer(String(account.id)),
            inactive: account.status === 'inactive',
            button: (key, data = key) => callback(t(key), data),
            send: (text, options) => telegram.send(chatId, text, options),
        };
    }

    function menuMarkup(ctx) {
        const t = ctx.t;
        const rows = [];
        if (ctx.allowed && !ctx.inactive) {
            rows.push([t('services')], [t('deposit'), t('wallet')], [t('orders'), t('faq')]);
        } else if (ctx.allowed) {
            rows.push([t('wallet'), t('orders')], [t('faq')]);
        } else {
            rows.push([t('faq')]);
        }
        rows.push([t('language')]);
        return reply(rows, true);
    }

    const inputMarkup = (ctx) => reply([[ctx.t('back')]], false);
    const back = (ctx) => ctx.button('back', 'menu');

    async function showMenu(ctx, clearAction = true) {
        if (clearAction) await repository.setAction(ctx.id, null);
        const message = !ctx.allowed ? 'notAllowed' : ctx.inactive ? 'inactive' : 'menu';
        return ctx.send(ctx.t(message), menuMarkup(ctx));
    }

    async function showServices(ctx) {
        await repository.setAction(ctx.id, null);
        return ctx.send(ctx.t('pickService'), inline(
            ...Object.values(SERVICES).map((entry) => [callback(entry.name, 'service:' + entry.id)]), [back(ctx)],
        ));
    }

    async function showServicePrompt(ctx, id, storeAction) {
        if (!Object.hasOwn(SERVICES, id)) return;
        const service = SERVICES[id];
        const { prices } = await repository.settings();
        const cents = prices[id];
        if (storeAction) await repository.setAction(ctx.id, cents ? 'lookup:' + id : null);
        const price = cents ? ctx.t('servicePrice', { amount: formatUnits(BigInt(cents) * CENT) }) : ctx.t('noPrice');
        const lines = [
            boldHtml(service.name),
            lookupHtml(translate(ctx.language, 'services.' + id + '.description', {}, service.description)),
            boldHtml(price),
            '', escapeHtml(ctx.t('perLineFormat')), '<pre>' + escapeHtml(service.fields.join('|')) + '</pre>',
            boldHtml(ctx.t('perLineHelp', { max: MAX_LINES })),
        ];
        if (service.fields.length > 1) lines.push(escapeHtml(ctx.t('fieldSeparator')));
        if (service.fields.includes('dob')) lines.push(lookupHtml(ctx.t('dobInputFormat')));
        const markup = cents ? inputMarkup(ctx) : menuMarkup(ctx);
        return ctx.send(lines.join('\n'), { ...markup, parse_mode: 'HTML' });
    }

    async function showDepositMenu(ctx) {
        await repository.setAction(ctx.id, null);
        const config = await repository.settings();
        const enabled = config.networks.filter((network) => network.enabled);
        if (!enabled.length) return ctx.send(ctx.t('noNetworks'), menuMarkup(ctx));
        return ctx.send(ctx.t('pickNetwork'), inline(
            ...enabled.map((network) => [callback(networkLabel(network), 'network:' + network.chainId)]),
            [ctx.button('orders'), back(ctx)],
        ));
    }

    async function requireNetwork(chainId) {
        const network = getNetwork(chainId);
        const config = await repository.settings();
        if (!network || !config.networks.some((item) => item.chainId === network.chainId && item.enabled)) {
            throw telegramError('networkDisabled');
        }
        return network;
    }

    async function showAmounts(ctx, chainId) {
        const network = await requireNetwork(chainId);
        await repository.setAction(ctx.id, null);
        return ctx.send(ctx.t('pickAmount', { network: networkLabel(network) }), inline(
            PRESETS.map((amount) => callback(String(amount), 'fund:' + network.chainId + ':' + amount)),
            [ctx.button('otherAmount', 'custom:' + network.chainId), ctx.button('changeNetwork', 'deposit')], [back(ctx)],
        ));
    }

    function showCustomPrompt(ctx, network) {
        return ctx.send(ctx.t('customAmount', { network: network.name }), inputMarkup(ctx));
    }

    async function newDeposit(ctx, chainId, nominal) {
        const network = await requireNetwork(chainId);
        let newestBlock;
        try { newestBlock = await chainFor(network.chainId).latestBlock(); }
        catch { throw telegramError('chainUnavailable', 422, { network: network.name }); }
        const order = await repository.createDeposit(ctx.id, network.chainId, nominal, newestBlock + 1);
        await repository.setAction(ctx.id, null);
        await sendDepositQr(ctx, order);
    }

    function deadline(ctx, order) {
        const time = new Date(order.expires_at * 1000).toLocaleString(ctx.language === 'en' ? 'en-US' : 'vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        return ctx.t('deadline', { time: time + ' ' + ctx.t('vietnamTime') });
    }

    async function sendDepositQr(ctx, order) {
        const network = getNetwork(order.chain_id);
        if (!network) throw telegramError('unsupportedNetwork');
        const image = await qr.toBuffer(order.recipient, { width: 340, margin: 3 });
        if (depositStatus(order) === 'expired') throw telegramError('orderExpired', 409);
        const caption = [
            ctx.t('qrTitle', { network: networkLabel(network) }),
            ctx.t('orderId', { id: order.id.slice(0, 8) }),
            ctx.t('exactAmount', { amount: formatUnits(order.expected_units) }),
            ctx.t('recipient', { address: order.recipient }),
            deadline(ctx, order), ctx.t('qrHint'),
        ].join('\n');
        await telegram.photo(ctx.chatId, image, { caption, ...inline(
            [{ text: ctx.t('copyAddress'), copy_text: { text: order.recipient } }],
            [ctx.button('checkOrder', 'order:' + order.id), ctx.button('orders')], [back(ctx)],
        ) });
    }

    async function showOrders(ctx) {
        await repository.setAction(ctx.id, null);
        const orders = await repository.recentDeposits(ctx.id);
        const now = nowSeconds();
        return ctx.send(ctx.t(orders.length ? 'orderHistory' : 'noOrders'), inline(
            ...orders.map((order) => [callback([
                order.id.slice(0, 8), formatUnits(order.paid_units ?? order.expected_units) + ' USDT',
                getNetwork(order.chain_id)?.standard ?? order.chain_id,
                ctx.t('depositStatus.' + depositStatus(order, now)),
            ].join(' · '), 'order:' + order.id)]),
            ctx.inactive ? [back(ctx)] : [ctx.button('deposit'), back(ctx)],
        ));
    }

    async function findOrder(ctx, id) {
        const order = await repository.customerDeposit(ctx.id, id);
        if (!order) throw telegramError('orderNotFound', 404);
        return order;
    }

    function showOrder(ctx, order) {
        const status = depositStatus(order);
        const lines = [
            ctx.t('orderId', { id: order.id.slice(0, 8) }),
            ctx.t('transferNetwork', { network: getNetwork(order.chain_id)?.name ?? order.chain_id }),
            ctx.t('orderAmount', { amount: formatUnits(order.expected_units) }),
            ctx.t('orderStatus', { status: ctx.t('depositStatus.' + status) }),
        ];
        const actions = [];
        if (status === 'expired') {
            lines.push(ctx.t('expiredHelp'));
            if (!ctx.inactive) actions.push([ctx.button('newOrder', 'deposit')]);
        } else if (status === 'paid') {
            lines.push(ctx.t('paidAmount', { amount: formatUnits(order.paid_units) }));
        } else {
            lines.push(deadline(ctx, order));
            const refresh = ctx.button('checkOrder', 'order:' + order.id);
            if (ctx.inactive) actions.push([refresh]);
            else {
                actions.push([refresh, ctx.button('openQr', 'qr:' + order.id)]);
                actions.push([ctx.button('claimOrder', 'claim:' + order.id)]);
            }
        }
        return ctx.send(lines.join('\n'), inline(...actions, [ctx.button('orders'), back(ctx)]));
    }

    async function showBalance(ctx) {
        await repository.setAction(ctx.id, null);
        const details = (await repository.walletHistory(ctx.id)).map((entry) =>
            ctx.t('walletEntry.' + entry.kind, { amount: formatUnits(entry.delta_units) }));
        const available = BigInt(ctx.account.balance) - BigInt(ctx.account.held);
        return ctx.send([
            ctx.t('balance', { amount: formatUnits(available) }),
            ctx.t('held', { amount: formatUnits(ctx.account.held) }),
            ...(details.length ? ['', ctx.t('walletHistory'), ...details] : []),
        ].join('\n'), menuMarkup(ctx));
    }

    async function changeLanguage(ctx, language) {
        if (!Object.hasOwn(LANGUAGES, language)) return;
        await repository.setLanguage(ctx.id, language);
        const translated = conversation(ctx.chatId, { ...ctx.account, telegram_language: language });
        const action = ctx.account.action;
        if (ctx.allowed && !ctx.inactive && action) {
            if (action.startsWith('lookup:')) return showServicePrompt(translated, action.slice(7), false);
            const network = action.startsWith('custom:') ? getNetwork(action.slice(7)) : null;
            if (network) return showCustomPrompt(translated, network);
            if (action.startsWith('claim:')) return translated.send(translated.t('claimPrompt'), inputMarkup(translated));
        }
        return showMenu(translated, false);
    }

    async function handleAction(ctx, action, messageId) {
        if (action === 'menu') return showMenu(ctx);
        if (action === 'id') return ctx.send(ctx.t('chatId', { id: ctx.id }));
        if (action === 'faq') {
            await repository.setAction(ctx.id, null);
            return ctx.send(ctx.t('faqPending'), menuMarkup(ctx));
        }
        if (action === 'language') {
            return ctx.send(ctx.t('pickLanguage'), inline(Object.entries(LANGUAGES).map(
                ([code, label]) => callback(label, 'language:' + code),
            )));
        }
        if (action.startsWith('language:')) return changeLanguage(ctx, action.slice(9));
        if (!ctx.allowed) throw telegramError('notAllowed', 403);
        if (action === 'wallet') return showBalance(ctx);
        if (action === 'orders') return showOrders(ctx);
        const orderAction = action.match(ORDER_ACTION);
        if (orderAction && orderAction[1] !== 'claim') {
            await repository.setAction(ctx.id, null);
            const order = await findOrder(ctx, orderAction[2]);
            if (!ctx.inactive && orderAction[1] === 'qr' && ['pending', 'review'].includes(depositStatus(order))) {
                return sendDepositQr(ctx, order);
            }
            return showOrder(ctx, order);
        }
        if (ctx.inactive) throw telegramError('inactive', 403);
        if (action === 'services') return showServices(ctx);
        if (action === 'deposit') return showDepositMenu(ctx);
        const network = action.match(/^network:(\d+)$/);
        if (network) return showAmounts(ctx, Number(network[1]));
        const custom = action.match(/^custom:(\d+)$/);
        if (custom) {
            const selected = await requireNetwork(Number(custom[1]));
            await repository.setAction(ctx.id, 'custom:' + selected.chainId);
            return showCustomPrompt(ctx, selected);
        }
        if (action.startsWith('service:')) return showServicePrompt(ctx, action.slice(8), true);
        const preset = action.match(/^fund:(\d+):(\d+)$/);
        if (preset && PRESETS.includes(Number(preset[2]))) return newDeposit(ctx, Number(preset[1]), Number(preset[2]));
        // Old amount buttons without a network must return to the network selection.
        if (action === 'custom' || action.startsWith('fund:')) return showDepositMenu(ctx);
        if (orderAction?.[1] === 'claim') {
            const order = await findOrder(ctx, orderAction[2]);
            if (['paid', 'expired'].includes(depositStatus(order))) {
                await repository.setAction(ctx.id, null);
                return showOrder(ctx, order);
            }
            await repository.setAction(ctx.id, 'claim:' + orderAction[2]);
            return ctx.send(ctx.t('claimPrompt'), inputMarkup(ctx));
        }
        const confirm = action.match(CONFIRM_ACTION);
        if (confirm) {
            const batch = await repository.confirmBatch(ctx.id, confirm[1], messageId);
            if (batch.status === 'done') return ctx.send(ctx.t('batchDone'));
        }
    }

    async function handleText(ctx, message) {
        const text = message.text?.trim() ?? '';
        if (!text) return;
        const command = text.match(/^\/([a-z]+)(?:@\w+)?(?:\s|$)/i)?.[1]?.toLowerCase();
        const menuAction = command && Object.hasOwn(COMMANDS, command)
            ? COMMANDS[command] : NAVIGATION.get(text.toLowerCase());
        if (menuAction) return handleAction(ctx, menuAction, message.message_id);
        if (!ctx.allowed) throw telegramError('notAllowed', 403);
        if (ctx.inactive) throw telegramError('inactive', 403);

        const action = ctx.account.action;
        if (action === 'custom') return showDepositMenu(ctx);
        if (action?.startsWith('custom:')) {
            return newDeposit(ctx, Number(action.slice(7)), parseDepositBase(text));
        }
        if (action?.startsWith('claim:')) {
            if (!TX_HASH.test(text)) throw telegramError('invalidHash');
            await repository.depositClaim(ctx.id, action.slice(6), text.toLowerCase());
            await repository.setAction(ctx.id, null);
            return ctx.send(ctx.t('claimReceived'), menuMarkup(ctx));
        }
        if (action?.startsWith('lookup:')) {
            const id = action.slice(7);
            const batch = await repository.createDraft(ctx.id, message.message_id, id, parseBatch(id, text, ctx.language));
            if (batch.status !== 'draft') return;
            const total = formatUnits(BigInt(batch.price_units) * BigInt(batch.row_count));
            return ctx.send([
                escapeHtml(ctx.t('batchCount', { service: SERVICES[id].name, count: batch.row_count })),
                boldHtml(ctx.t('batchMaximum', { amount: total })),
                escapeHtml(ctx.t('batchFeeRule')), escapeHtml(ctx.t('consent')),
            ].join('\n'), { ...inline([ctx.button('confirmBatch', 'confirm:' + batch.id)], [back(ctx)]), parse_mode: 'HTML' });
        }
        return showMenu(ctx);
    }

    async function handleUpdate(update) {
        const query = update.callback_query;
        if (query?.id) await telegram.acknowledge(query.id).catch(() => {});
        const message = query?.message ?? update.message;
        const user = query?.from ?? message?.from;
        if (message?.chat?.type !== 'private' || !user?.id || user.is_bot) return;

        const account = await repository.customer(user.id, message.chat.id, user);
        const ctx = conversation(message.chat.id, account);
        try {
            if (query) await handleAction(ctx, query.data ?? '', message.message_id);
            else await handleText(ctx, message);
        } catch (error) {
            if (!(error instanceof TelegramDomainError)) throw error;
            await ctx.send(errorText(error, ctx.language), PRIVATE);
        }
    }

    return { handleUpdate };
}

module.exports = { createBot };
