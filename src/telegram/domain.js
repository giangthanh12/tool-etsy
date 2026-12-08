'use strict';

const { SERVICES, validateLookupRequest } = require('../services');
const { DEFAULT_LANGUAGE, errorText, translate } = require('./i18n');
const { NETWORKS, WALLET_DECIMALS, getNetwork } = require('./networks');

const CENT = 10n ** BigInt(WALLET_DECIMALS - 2);
const MAX_LINES = 20;
const ORDER_LIFETIME = 30 * 60;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const TX_HASH = /^0x[0-9a-f]{64}$/i;

class TelegramDomainError extends Error {
    constructor(message, statusCode = 422, messageKey, messageParams) {
        super(message);
        this.statusCode = statusCode;
        this.code = 'TELEGRAM_REQUEST_INVALID';
        this.messageKey = messageKey;
        this.messageParams = messageParams;
    }
}

function telegramError(key, statusCode, params) {
    return new TelegramDomainError(translate(DEFAULT_LANGUAGE, key, params), statusCode, key, params);
}

function nowSeconds() { return Math.floor(Date.now() / 1000); }

function depositStatus(order, now = nowSeconds()) {
    if (order.paid_at != null) return 'paid';
    if (Number(order.expires_at) <= now) return 'expired';
    return order.claim_hash ? 'review' : 'pending';
}

function normalizeAddress(value) {
    if (typeof value !== 'string' || !ADDRESS.test(value.trim()) || /^0x0{40}$/i.test(value.trim())) {
        throw new TelegramDomainError('Địa chỉ ví EVM không hợp lệ.', 422, 'errors.walletAddress');
    }
    return value.trim().toLowerCase();
}

function parsePrice(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(text)) throw new TelegramDomainError('Giá phải là số dương với tối đa hai chữ số lẻ.', 422, 'errors.priceFormat');
    const [whole, fractional = ''] = text.split('.');
    const cents = Number(whole) * 100 + Number(fractional.padEnd(2, '0'));
    if (cents === 0) throw new TelegramDomainError('Giá phải lớn hơn 0.', 422, 'errors.priceZero');
    return cents;
}

function formatUnits(value) {
    const amount = BigInt(value);
    const digits = (amount < 0n ? -amount : amount).toString().padStart(WALLET_DECIMALS + 1, '0');
    const tail = digits.slice(-WALLET_DECIMALS).replace(/0+$/, '').padEnd(2, '0');
    return (amount < 0n ? '-' : '') + digits.slice(0, -WALLET_DECIMALS) + '.' + tail;
}

function parseCreditAmount(value) {
    const amount = typeof value === 'string' ? value.trim() : '';
    const parts = /^(\d{1,37})(?:[.,](\d{1,2}))?$/.exec(amount);
    if (parts) {
        const units = (BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0'))) * CENT;
        if (units > 0n) return units.toString();
    }
    throw new TelegramDomainError('Nhập số USDT dương với tối đa hai chữ số lẻ.', 422, 'errors.creditAmount');
}

function parseDepositBase(value) {
    const text = String(value ?? '').trim();
    if (!/^\d{2,6}$/.test(text) || Number(text) < 10) {
        throw telegramError('invalidAmount');
    }
    return Number(text);
}

function validateSettings(body) {
    if (!body || !Array.isArray(body.networks) || body.networks.length !== NETWORKS.length) {
        throw new TelegramDomainError('Cấu hình mạng nạp Telegram không hợp lệ.', 422, 'errors.networkConfig');
    }
    const seen = new Set();
    const networks = body.networks.map((item) => {
        const network = Number.isInteger(item?.chainId) ? getNetwork(item.chainId) : null;
        if (!network || typeof item.enabled !== 'boolean' || seen.has(network.chainId)) {
            throw new TelegramDomainError('Mỗi mạng nạp phải được cấu hình đúng một lần.', 422, 'errors.networkUnique');
        }
        seen.add(network.chainId);
        const recipient = item.recipient ? normalizeAddress(item.recipient) : null;
        if (item.enabled && !recipient) throw new TelegramDomainError('Điền địa chỉ nhận cho ' + network.name + '.', 422, 'errors.networkAddress', { network: network.name });
        return { ...network, enabled: item.enabled, recipient };
    });
    const prices = {};
    for (const [id, service] of Object.entries(SERVICES)) {
        const value = body.prices?.[id];
        if (value == null || value === '') continue;
        try { prices[id] = parsePrice(value); }
        catch (error) { throw new TelegramDomainError(service.name + ': ' + error.message, 422, 'errors.servicePrice', { service: service.name, errorKey: error.messageKey }); }
    }
    return { networks, prices };
}

function parseBatch(serviceId, text, language = DEFAULT_LANGUAGE) {
    if (!Object.hasOwn(SERVICES, serviceId)) throw telegramError('errors.invalidService');
    const fields = SERVICES[serviceId].fields;
    const rows = [];
    const errors = [];
    for (const [index, line] of String(text).split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        if (rows.length + errors.length === MAX_LINES) throw telegramError('batchLimit', 422, { max: MAX_LINES });
        const values = line.split('|').map((value) => value.trim());
        if (values.length !== fields.length) {
            errors.push(translate(language, 'batchFields', { line: index + 1, count: fields.length }));
            continue;
        }
        try {
            const { input } = validateLookupRequest({
                service: serviceId, input: Object.fromEntries(fields.map((field, i) => [field, values[i]])),
                purpose: 'Telegram customer lookup', case_reference: 'TELEGRAM', consent_confirmed: true,
            });
            rows.push({ line: index + 1, input });
        } catch (error) {
            errors.push(translate(language, 'batchLineError', { line: index + 1, error: errorText(error, language) }));
        }
    }
    if (errors.length) throw new TelegramDomainError(errors.join('\n'));
    if (!rows.length) throw telegramError('batchEmpty');
    return rows;
}

const NO_MATCH = /^(?:no\s+(?:match(?:es)?|result(?:s)?|data|record(?:s)?)(?:\s+found)?|not\s+found|null|n\/a|empty|none)[.!]?$/i;
const RESULT_FIELDS = {
    ssn_dob_3: /ssn|social.?security|\bdob\b|date.?of.?birth/,
    ssn_dob_5: /ssn|social.?security|\bdob\b|date.?of.?birth/,
    phone_to_ssn: /ssn|social.?security/,
    license_number: /license|driver.?licen[cs]e|\bdl\b/,
    credit_score: /credit.?score|experian|equifax|transunion|\bscore\b/,
    ein: /\bein\b|employer.?id|tax.?id/,
};
const FIELD_VALUE = {
    ssn_dob_3: /(?:\b\d{3}-?\d{2}-?\d{4}\b|\b\d{4}[-/]\d{2}[-/]\d{2}\b|\b\d{2}[-/]\d{2}[-/]\d{4}\b)/,
    ssn_dob_5: /(?:\b\d{3}-?\d{2}-?\d{4}\b|\b\d{4}[-/]\d{2}[-/]\d{2}\b|\b\d{2}[-/]\d{2}[-/]\d{4}\b)/,
    phone_to_ssn: /\b\d{3}-?\d{2}-?\d{4}\b/,
    license_number: /^(?=[a-z0-9 -]{4,32}$)(?=.*\d)[a-z0-9 -]+$/i,
    credit_score: /\b(?:[3-7]\d{2}|8[0-4]\d|850)\b/,
    ein: /\b\d{2}-?\d{7}\b/,
};

function classifyLookup(response, taskId, service) {
    const payload = response?.data ?? response;
    const candidates = [payload?.task, ...(Array.isArray(payload?.tasks) ? payload.tasks : []), payload].filter(Boolean);
    const task = candidates.find((item) => item.task_id === taskId)
        ?? candidates.find((item) => !item.task_id && item.status && !Array.isArray(item.tasks));
    if (!task) return { status: 'polling' };
    const status = String(task.status).toLowerCase();
    if (['failed', 'canceled', 'cancelled'].includes(status)) return { status: 'failed' };
    if (status !== 'done') return { status: 'polling' };
    const value = task.result ?? task.result_text ?? payload?.result ?? payload?.result_text;
    const isNegative = (entry) => entry && typeof entry === 'object' && (
        entry.match === false || entry.matched === false || entry.found === false
        || ['message', 'status', 'error'].some((key) => typeof entry[key] === 'string' && NO_MATCH.test(entry[key].trim()))
    );
    if (isNegative(task) || isNegative(value)
        || (typeof value === 'string' && (!value.trim() || NO_MATCH.test(value.trim())))
        || (Array.isArray(value) && value.length === 0) || value == null) return { status: 'no_match' };
    const label = RESULT_FIELDS[service];
    const pattern = FIELD_VALUE[service];
    function hasMatch(entry, key = '') {
        if (Array.isArray(entry)) return entry.some((item) => hasMatch(item, key));
        if (entry && typeof entry === 'object') {
            return !isNegative(entry) && Object.entries(entry).some(([name, item]) => hasMatch(item, key + ' ' + name));
        }
        if (!['string', 'number'].includes(typeof entry)) return false;
        const text = String(entry).trim();
        if (typeof entry === 'string' && /^\s*[\[{]/.test(entry)) {
            try { return hasMatch(JSON.parse(entry), key); } catch { /* Provider text may not be JSON. */ }
        }
        const candidate = text.replace(/^[^:\r\n]+:\s*/, '');
        return label.test((key + ' ' + text).toLowerCase()) && pattern.test(candidate);
    }
    return label && pattern && hasMatch(value) ? { status: 'matched', result: value } : { status: 'review' };
}

module.exports = {
    ADDRESS_PATTERN: ADDRESS, CENT, MAX_LINES, ORDER_LIFETIME, TX_HASH, TelegramDomainError,
    classifyLookup, depositStatus, formatUnits, normalizeAddress, nowSeconds, parseBatch, parseCreditAmount,
    parseDepositBase, telegramError, validateSettings,
};
