'use strict';

const { ADDRESS_PATTERN, TX_HASH, normalizeAddress } = require('./domain');
const { WALLET_DECIMALS, getNetwork } = require('./networks');
const { setTimeout: delay } = require('node:timers/promises');

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const NUMBER_HEX = /^0x[0-9a-f]+$/i;

function hexNumber(value) {
    const number = typeof value === 'string' && NUMBER_HEX.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid chain quantity.');
    return number;
}

function decodeTransfer(log, target, confirmedBlock, fallbackTimestamp) {
    if (!log || log.removed === true || log.address?.toLowerCase() !== target.token_contract
        || log.topics?.[0]?.toLowerCase() !== TRANSFER_TOPIC
        || log.topics?.[2]?.toLowerCase() !== '0x' + target.recipient.slice(2).padStart(64, '0')
        || !TX_HASH.test(log.transactionHash ?? '')
        || !/^0x[0-9a-f]{64}$/i.test(log.data ?? '')) return null;

    const block = hexNumber(log.blockNumber);
    const index = hexNumber(log.logIndex === '0x' ? '0x0' : log.logIndex);
    const decimals = Number(target.token_decimals);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > WALLET_DECIMALS) throw new Error('Invalid token precision.');
    const units = (BigInt(log.data) * 10n ** BigInt(WALLET_DECIMALS - decimals)).toString();
    if (block > confirmedBlock || index > 0xffffffff || units === '0' || units.length > 55) return null;
    return {
        chain_id: Number(target.chain_id), tx_hash: log.transactionHash.toLowerCase(), log_index: index,
        recipient: target.recipient, token_contract: target.token_contract, units,
        block_number: block, block_time: hexNumber(log.timeStamp ?? fallbackTimestamp),
    };
}

function createChainClient({ chainId, apiKey, confirmations, fetchImpl = fetch }) {
    const network = getNetwork(chainId);
    if (!network) throw new Error('Unsupported deposit network.');
    const minConfirmations = confirmations ?? network.confirmations;

    async function request(query) {
        if (!apiKey) throw new Error('Etherscan API key is missing.');
        const url = new URL('https://api.etherscan.io/v2/api');
        url.search = new URLSearchParams({ chainid: network.chainId, ...query, apikey: apiKey });
        const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error('Etherscan HTTP ' + res.status);
        const body = await res.json();
        if (body?.status === '0' && /^no records found$/i.test(body.message ?? '')) return [];
        if (body?.error || body?.status === '0') {
            throw new Error('Etherscan rejected the request on chain ' + network.chainId);
        }
        return body.result;
    }

    async function latestBlock() {
        return hexNumber(await request({ module: 'proxy', action: 'eth_blockNumber' }));
    }

    async function tokenIsSupported() {
        const decimals = await request({
            module: 'proxy', action: 'eth_call', to: network.tokenContract, data: '0x313ce567', tag: 'latest',
        });
        return hexNumber(decimals) === network.tokenDecimals;
    }

    function assertDestination(target) {
        if (Number(target.chain_id) !== network.chainId || !ADDRESS_PATTERN.test(target.recipient)
            || !ADDRESS_PATTERN.test(target.token_contract)) throw new Error('Invalid scan destination.');
    }

    async function transfers(target, from, to) {
        assertDestination(target);
        const all = [];
        for (let page = 1; page <= 20; page += 1) {
            const result = await request({
                module: 'logs', action: 'getLogs', fromBlock: from, toBlock: to,
                address: target.token_contract, topic0: TRANSFER_TOPIC,
                topic2: '0x' + target.recipient.slice(2).padStart(64, '0'),
                topic0_2_opr: 'and', page, offset: 100,
            });
            if (!Array.isArray(result)) throw new Error('Unexpected EVM log response.');
            for (const log of result) {
                const transfer = decodeTransfer(log, target, to);
                if (transfer && transfer.block_number >= from) all.push(transfer);
            }
            if (result.length < 100) return all;
        }
        throw new Error('EVM log window exceeds the page limit.');
    }

    async function transfersByHash(hash, target) {
        if (!TX_HASH.test(hash)) return [];
        assertDestination(target);
        const confirmed = (await latestBlock()) - minConfirmations + 1;
        const receipt = await request({ module: 'proxy', action: 'eth_getTransactionReceipt', txhash: hash });
        if (!receipt || receipt.transactionHash?.toLowerCase() !== hash.toLowerCase()
            || receipt.status !== '0x1' || hexNumber(receipt.blockNumber) > confirmed || !Array.isArray(receipt.logs)) return [];
        const block = await request({
            module: 'proxy', action: 'eth_getBlockByNumber', tag: receipt.blockNumber, boolean: 'false',
        });
        if (block?.hash !== receipt.blockHash) return [];
        return receipt.logs.map((log) => decodeTransfer(log, target, confirmed, block.timestamp)).filter(Boolean);
    }

    return { confirmations: minConfirmations, latestBlock, tokenIsSupported, transfers, transfersByHash };
}

function createPaymentClients({ apiKey, confirmations, fetchImpl = fetch }) {
    const clients = new Map();
    let nextSlot = 0;
    async function throttledFetch(...args) {
        const slot = Math.max(Date.now(), nextSlot);
        nextSlot = slot + 375;
        if (slot > Date.now()) await delay(slot - Date.now());
        return fetchImpl(...args);
    }
    return (chainId) => {
        const id = Number(chainId);
        if (!clients.has(id)) {
            clients.set(id, createChainClient({ chainId: id, apiKey, confirmations: confirmations?.[id], fetchImpl: throttledFetch }));
        }
        return clients.get(id);
    };
}

function createTelegramClient(token, { fetchImpl = fetch } = {}) {
    if (typeof token !== 'string' || !/^\d+:[a-z0-9_-]+$/i.test(token)) throw new Error('TELEGRAM_BOT_TOKEN is missing or invalid.');

    async function call(method, body, timeout = 12_000) {
        const multipart = body instanceof FormData;
        let res;
        try {
            res = await fetchImpl('https://api.telegram.org/bot' + token + '/' + method, {
                method: 'POST', body: multipart ? body : JSON.stringify(body),
                headers: multipart ? undefined : { 'Content-Type': 'application/json' },
                redirect: 'error', signal: AbortSignal.timeout(timeout),
            });
        } catch {
            throw new Error('Kết nối Telegram bị gián đoạn.');
        }

        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.ok) {
            const error = new Error('Telegram không xử lý được yêu cầu.');
            error.status = payload?.error_code ?? res.status;
            error.retryAfter = payload?.parameters?.retry_after;
            error.notModified = method === 'editMessageText' && /message is not modified/i.test(payload?.description ?? '');
            throw error;
        }
        return payload.result;
    }

    function attach(method, field, buffer, filename, chatId, options) {
        const body = new FormData();
        body.set('chat_id', String(chatId));
        body.set(field, new Blob([buffer]), filename);
        for (const [key, value] of Object.entries(options)) {
            body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
        }
        return call(method, body);
    }

    return {
        getUpdates: (offset) => call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35_000),
        setCommands: (commands, options) => call('setMyCommands', { commands, ...options }),
        acknowledge: (id) => call('answerCallbackQuery', { callback_query_id: id }),
        send: (chatId, text, options = {}) => call('sendMessage', { chat_id: chatId, text, ...options }),
        edit: (chatId, messageId, text) => call('editMessageText', { chat_id: chatId, message_id: messageId, text }),
        photo: (chatId, buffer, options) => attach('sendPhoto', 'photo', buffer, 'usdt-qr.png', chatId, options),
        document: (chatId, text, options) => attach('sendDocument', 'document', Buffer.from(text), 'ket-qua.txt', chatId, options),
    };
}

module.exports = { TRANSFER_TOPIC, createChainClient, createPaymentClients, createTelegramClient, decodeTransfer };
