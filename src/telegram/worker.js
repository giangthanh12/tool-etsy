'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { normalizeCreateResponse } = require('../application');
const { classifyLookup, formatUnits, nowSeconds } = require('./domain');
const { translate } = require('./i18n');
const { LEGACY_BSC_ID, getNetwork } = require('./networks');

function progressSummary(rows, language) {
    const counts = { matched: 0, no_match: 0, failed: 0, review: 0 };
    for (const { status } of rows) if (Object.hasOwn(counts, status)) counts[status] += 1;
    const other = counts.failed + counts.review;
    return translate(language, 'progress', {
        processed: counts.matched + counts.no_match + other, total: rows.length,
        matched: counts.matched, missing: counts.no_match, other,
    });
}

function resultText(rows, language) {
    return rows.map((row) => {
        const value = row.result_data;
        const result = row.status === 'matched'
            ? typeof value === 'string' ? value : JSON.stringify(value, null, 2)
            : translate(language, 'result.' + row.status);
        return translate(language, 'resultRow', { line: row.line_number }) + '\n' + result;
    }).join('\n\n');
}

function createWorker({ repository, chainFor, telegram, lookup, onError = () => {} }) {
    async function scanDeposits() {
        const windows = (await repository.scanWindows()).filter((target) => Number(target.last_expiry) > nowSeconds());
        if (!windows.length) return;
        const heads = new Map();
        const unavailable = new Set();
        for (const target of windows) {
            if (Number(target.last_expiry) <= nowSeconds()) continue;
            const id = Number(target.chain_id);
            if (unavailable.has(id)) continue;
            try {
                const client = chainFor(id);
                if (!heads.has(id)) heads.set(id, (await client.latestBlock()) - client.confirmations + 1);
                const confirmed = heads.get(id);
                const key = (id === LEGACY_BSC_ID ? 'bsc:' : 'evm:' + id + ':') + target.recipient + ':' + target.token_contract;
                const watermark = await repository.getCursor(key);
                const firstBlock = Number(target.first_block);
                const next = Math.max(firstBlock, (watermark ?? firstBlock - 1) + 1);
                if (next > confirmed) continue;
                // Re-read a small overlap for explorer indexing lag. Credits are idempotent.
                const from = Math.max(firstBlock, next - 120);
                const to = Math.min(confirmed, next + 1999);
                for (const transfer of await client.transfers(target, from, to)) {
                    if (Number(target.last_expiry) <= nowSeconds()) break;
                    await repository.recordTransfer(transfer);
                }
                if (Number(target.last_expiry) > nowSeconds()) await repository.saveCursor(key, to);
            } catch {
                unavailable.add(id);
                onError('deposit scan chain ' + id);
            }
        }
    }

    async function scanClaims() {
        const claims = await repository.pendingClaims();
        const unavailable = new Set();
        for (const claim of claims) {
            if (Number(claim.expires_at) <= nowSeconds()) continue;
            const id = Number(claim.chain_id);
            if (unavailable.has(id)) continue;
            try {
                for (const transfer of await chainFor(id).transfersByHash(claim.claim_hash, claim)) {
                    if (Number(claim.expires_at) <= nowSeconds()) break;
                    await repository.recordTransfer(transfer, false);
                }
                await repository.markClaimChecked(claim.id, claim.claim_hash);
            } catch {
                unavailable.add(id);
                onError('deposit claim chain ' + id);
            }
        }
    }

    async function notifyDeposits() {
        for (const payment of await repository.pendingNotifications()) {
            try {
                const network = getNetwork(payment.chain_id);
                const language = payment.telegram_language;
                await telegram.send(payment.chat_id, [
                    translate(language, 'paymentNotice', { amount: formatUnits(payment.paid_units) }),
                    ...(network ? [
                        translate(language, 'transferNetwork', { network: network.name }),
                        translate(language, 'paymentLink', { url: network.explorer + '/tx/' + payment.tx_hash }),
                    ] : []),
                ].join('\n'), { link_preview_options: { is_disabled: true } });
                await repository.markNotified(payment.id);
            } catch (error) {
                if (error.status === 403) await repository.markNotified(payment.id);
                else {
                    onError('Telegram deposit notification');
                    if (error.status === 429) throw error;
                }
            }
        }
    }

    async function handleRow(row) {
        if (row.status === 'submitting') {
            // A previous worker may have submitted the task before losing its response.
            await repository.settle(row, 'review');
            return;
        }
        if (row.deadline <= nowSeconds()) {
            await repository.settle(row, 'failed');
            return;
        }
        if (row.status === 'queued') {
            if (!await repository.markSubmitting(row)) return;
            try {
                const response = await lookup.createTask(row.service, row.input_data);
                const { taskId } = normalizeCreateResponse(response);
                if (taskId.length > 200) throw new Error('Unexpected upstream identifier.');
                await repository.markPolling(row, taskId);
            } catch (error) {
                // Do not retry an ambiguous create: the upstream may already have charged.
                if ([402, 422, 429].includes(error.statusCode)) await repository.settle(row, 'failed');
                else await repository.settle(row, 'review');
            }
            return;
        }
        let response;
        try { response = await lookup.checkTask(row.task_id); }
        catch (error) {
            await repository.deferPolling(row, error.statusCode === 429 ? 15 : 5);
            return;
        }
        const outcome = classifyLookup(response, row.task_id, row.service);
        if (outcome.status === 'polling') await repository.deferPolling(row, 5);
        else await repository.settle(row, outcome.status, outcome.result);
    }

    async function processLookups() {
        const due = await repository.dueRows();
        for (let cursor = 0; cursor < due.length; cursor += 3) {
            const results = await Promise.allSettled(due.slice(cursor, cursor + 3).map(handleRow));
            if (results.some((result) => result.status === 'rejected')) onError('lookup worker storage');
        }
    }

    async function deliverProgress() {
        for (const batch of await repository.pendingDeliveries()) {
            const rows = await repository.batchRows(batch.id);
            const language = batch.telegram_language;
            const summary = progressSummary(rows, language);
            try {
                if (summary !== batch.last_progress || !batch.progress_message) {
                    let messageId = batch.progress_message;
                    if (messageId) {
                        try {
                            await telegram.edit(batch.chat_id, messageId, summary);
                        } catch (error) {
                            if (!error.notModified) {
                                if (error.status !== 400) throw error;
                                messageId = null;
                            }
                        }
                    }
                    if (!messageId) messageId = (await telegram.send(batch.chat_id, summary)).message_id;
                    await repository.saveProgress(batch.id, messageId, summary);
                }
                if (batch.status === 'done') {
                    const text = summary + '\n\n' + resultText(rows, language);
                    if (rows.length > 2 || text.length > 3800) {
                        await telegram.document(batch.chat_id, text, { caption: summary });
                    } else {
                        await telegram.send(batch.chat_id, text, { protect_content: true });
                    }
                    await repository.markDelivered(batch.id);
                }
            } catch (error) {
                if (error.status === 403 && batch.status === 'done') await repository.markDelivered(batch.id);
                else onError('Telegram lookup delivery');
                if (error.status === 429) throw error;
            }
        }
    }

    return { scanClaims, scanDeposits, notifyDeposits, processLookups, deliverProgress };
}

async function runTelegram({ bot, repository, telegram, worker, signal, onError, scanEnabled, depositEmailJob }) {
    async function loop(label, interval, action) {
        while (!signal.aborted) {
            let wait = interval;
            try { await action(); } catch (error) {
                onError(label);
                wait = Math.max(interval, (error.retryAfter || 5) * 1000);
            }
            await delay(wait, undefined, { signal }).catch(() => {});
        }
    }

    let offset = (await repository.getCursor('telegram:offset')) ?? 0;
    await Promise.all([
        loop('Telegram updates', 20, async () => {
            for (const update of await telegram.getUpdates(offset)) {
                if (signal.aborted) break;
                if (update.update_id < offset) continue;
                try { await bot.handleUpdate(update); }
                catch (error) {
                    if (![400, 403].includes(error.status)) throw error;
                }
                offset = update.update_id + 1;
                await repository.saveCursor('telegram:offset', offset);
            }
        }),
        loop('Lookups', 1000, worker.processLookups),
        loop('Lookup progress', 5000, worker.deliverProgress),
        loop('Deposit notifications', 5000, worker.notifyDeposits),
        loop('Expired payloads', 60000, repository.purgePayloads),
        ...(depositEmailJob ? [loop('Deposit email job', 15000, depositEmailJob)] : []),
        ...(scanEnabled ? [loop('Deposit scans', 15000, worker.scanDeposits), loop('Deposit claims', 30000, worker.scanClaims)] : []),
    ]);
}

module.exports = { createWorker, progressSummary, resultText, runTelegram };
