'use strict';

const { randomInt, randomUUID } = require('node:crypto');
const {
    CENT, ORDER_LIFETIME, TelegramDomainError, depositStatus, formatUnits, nowSeconds, telegramError,
} = require('./domain');
const { NETWORKS, getNetwork, networkDetails } = require('./networks');

function customerProfile(row) {
    return {
        id: String(row.id),
        username: row.telegram_username,
        displayName: row.display_name,
        status: row.status,
        balance: formatUnits(row.balance),
        held: formatUnits(row.held),
        availableBalance: formatUnits(BigInt(row.balance) - BigInt(row.held)),
        lastSeenAt: row.last_seen_at,
    };
}

function profileText(value, limit) {
    if (typeof value !== 'string') return null;
    return Array.from(value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, limit).join('') || null;
}

function createTelegramRepository(pool, addAudit) {
    async function rows(db, sql, values = []) {
        const [result] = await db.execute(sql, values);
        return result;
    }

    async function first(db, sql, values) {
        return (await rows(db, sql, values))[0] ?? null;
    }

    async function transaction(action) {
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const result = await action(conn);
            await conn.commit();
            return result;
        } catch (error) {
            await conn.rollback().catch(() => {});
            throw error;
        } finally {
            conn.release();
        }
    }

    async function settings() {
        const config = await first(pool, 'SELECT prices FROM tg_settings WHERE id = 1');
        const saved = await rows(pool, 'SELECT chain_id, enabled, recipient FROM tg_payment_networks');
        const destinations = new Map(saved.map((item) => [Number(item.chain_id), item]));
        return {
            prices: config.prices,
            networks: NETWORKS.map((network) => {
                const destination = destinations.get(network.chainId);
                return { ...network, enabled: Boolean(destination?.enabled), recipient: destination?.recipient ?? null };
            }),
        };
    }

    async function updateSettings(config) {
        await transaction(async (db) => {
            await db.execute('UPDATE tg_settings SET prices = ? WHERE id = 1', [JSON.stringify(config.prices)]);
            for (const network of config.networks) {
                await db.execute('UPDATE tg_payment_networks SET enabled = ?, recipient = ? WHERE chain_id = ?', [
                    Number(network.enabled), network.recipient, network.chainId,
                ]);
            }
        });
        return settings();
    }

    async function customer(id, chatId, profile) {
        const username = profileText(profile?.username, 64);
        const name = [profile?.first_name, profile?.last_name].filter((part) => typeof part === 'string').join(' ');
        const displayName = profileText(name, 160);
        const now = nowSeconds();
        await pool.execute(`
            INSERT INTO tg_customers (id, chat_id, telegram_username, display_name, last_seen_at)
            VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE chat_id = ?, last_seen_at = GREATEST(COALESCE(last_seen_at, 0), ?),
                telegram_username = IF(?, ?, telegram_username), display_name = IF(?, ?, display_name)
        `, [
            id, chatId, username, displayName, now, chatId, now,
            Boolean(profile), username, Boolean(profile), displayName,
        ]);
        return first(pool, 'SELECT * FROM tg_customers WHERE id = ?', [id]);
    }

    async function lockCustomer(db, id) {
        const account = await first(db, 'SELECT * FROM tg_customers WHERE id = ? FOR UPDATE', [id]);
        if (!account) throw telegramError('errors.customerNotFound', 404);
        return account;
    }

    async function requireActiveCustomer(db, id) {
        const account = await lockCustomer(db, id);
        if (account.status === 'inactive') throw telegramError('inactive', 403);
        return account;
    }

    async function listCustomers({ query, status, limit, offset }) {
        const predicates = [];
        const params = [];
        if (status !== 'all') {
            predicates.push('status = ?');
            params.push(status);
        }
        if (query) {
            predicates.push('(LOCATE(?, CAST(id AS CHAR)) > 0 OR LOCATE(?, telegram_username) > 0 OR LOCATE(?, display_name) > 0)');
            params.push(query, query, query);
        }
        const where = predicates.length ? 'WHERE ' + predicates.join(' AND ') : '';
        const items = await rows(pool, `
            SELECT * FROM tg_customers ${where} ORDER BY last_seen_at DESC, id DESC LIMIT ? OFFSET ?
        `, [...params, limit, offset]);
        const count = await first(pool, 'SELECT COUNT(*) AS total FROM tg_customers ' + where, params);
        return { items: items.map(customerProfile), total: Number(count.total) };
    }

    async function customerDetails(id) {
        return transaction(async (db) => {
            const account = await first(db, 'SELECT * FROM tg_customers WHERE id = ?', [id]);
            if (!account) throw telegramError('errors.customerNotFound', 404);
            const history = await rows(db, `
                SELECT l.kind, l.delta_units, l.created_at, l.reason, u.username AS actor
                FROM tg_ledger l LEFT JOIN users u ON u.id = l.actor_user_id
                WHERE l.customer_id = ? ORDER BY l.created_at DESC, l.event_key DESC LIMIT 25
            `, [id]);
            return {
                customer: customerProfile(account),
                history: history.map(({ delta_units, created_at, ...entry }) => ({
                    ...entry, amount: formatUnits(delta_units), createdAt: created_at,
                })),
            };
        });
    }

    async function setCustomerStatus(id, status, actor) {
        return transaction(async (db) => {
            const account = await lockCustomer(db, id);
            if (account.status !== status) {
                await db.execute('UPDATE tg_customers SET status = ?, action = NULL WHERE id = ?', [status, id]);
                await addAudit({
                    ...actor, action: 'telegram_customer_status_changed', outcome: 'success',
                    details: { customerId: String(id), previousStatus: account.status, status },
                }, db);
            }
            return customerProfile({ ...account, status });
        });
    }

    async function addCustomerCredit(id, { units, reason, requestId }, actor) {
        const eventKey = 'manual_credit:' + requestId;
        return transaction(async (db) => {
            const account = await lockCustomer(db, id);
            try {
                await db.execute(`
                    INSERT INTO tg_ledger (event_key, customer_id, kind, delta_units, created_at, actor_user_id, reason)
                    VALUES (?, ?, 'manual_credit', ?, ?, ?, ?)
                `, [eventKey, id, units, nowSeconds(), actor.actorUserId, reason]);
            } catch (error) {
                if (error.code !== 'ER_DUP_ENTRY') throw error;
                const existing = await first(db, 'SELECT * FROM tg_ledger WHERE event_key = ?', [eventKey]);
                if (String(existing?.customer_id) !== String(id) || existing.delta_units !== units
                    || String(existing.actor_user_id) !== String(actor.actorUserId) || existing.reason !== reason) {
                    throw new TelegramDomainError('Mã yêu cầu đã được dùng cho lần cộng khác.', 409, 'errors.creditConflict');
                }
                return { customer: customerProfile(account), replayed: true };
            }
            const balance = (BigInt(account.balance) + BigInt(units)).toString();
            if (balance.length > 55) throw new TelegramDomainError('Số dư vượt giới hạn lưu trữ.', 422, 'errors.creditOverflow');
            await db.execute('UPDATE tg_customers SET balance = ? WHERE id = ?', [balance, id]);
            await addAudit({
                ...actor, action: 'telegram_customer_credited', outcome: 'success', amount: formatUnits(units),
                details: { customerId: String(id), requestId, reason, balance: formatUnits(balance) },
            }, db);
            return { customer: customerProfile({ ...account, balance }), replayed: false };
        });
    }

    async function setAction(customerId, action) {
        await pool.execute("UPDATE tg_customers SET action = ? WHERE id = ? AND (? IS NULL OR status = 'active')", [
            action, customerId, action,
        ]);
    }

    async function setLanguage(customerId, language) {
        await pool.execute('UPDATE tg_customers SET telegram_language = ? WHERE id = ?', [language, customerId]);
    }

    async function getCursor(name) {
        const value = await first(pool, 'SELECT cursor_value FROM tg_runtime WHERE name = ?', [name]);
        return value == null ? null : Number(value.cursor_value);
    }

    async function saveCursor(name, value) {
        await pool.execute(`
            INSERT INTO tg_runtime (name, cursor_value) VALUES (?, ?)
            ON DUPLICATE KEY UPDATE cursor_value = GREATEST(cursor_value, ?)
        `, [name, value, value]);
    }

    async function createDeposit(customerId, chainId, base, firstBlock) {
        const network = getNetwork(chainId);
        if (!network) throw telegramError('wrongNetwork');
        return transaction(async (db) => {
            // The customer lock protects the shared active-order limit across all networks.
            await requireActiveCustomer(db, customerId);
            const config = await first(db, 'SELECT * FROM tg_payment_networks WHERE chain_id = ? FOR UPDATE', [network.chainId]);
            if (!config?.enabled || !config.recipient) {
                throw telegramError('networkDisabled', 409);
            }
            const now = nowSeconds();
            const lower = BigInt(base * 100 + 1) * CENT;
            const upper = BigInt(base * 100 + 99) * CENT;
            const pending = await first(db, `
                SELECT * FROM tg_deposits WHERE customer_id = ? AND chain_id = ? AND expires_at > ? AND expected_units BETWEEN ? AND ?
                    AND paid_at IS NULL ORDER BY created_at DESC LIMIT 1
            `, [customerId, network.chainId, now, lower.toString(), upper.toString()]);
            if (pending) return pending;
            const active = await first(db, `
                SELECT COUNT(*) AS total FROM tg_deposits WHERE customer_id = ? AND paid_at IS NULL AND expires_at > ?
            `, [customerId, now]);
            if (active.total >= 3) throw telegramError('orderLimit', 409);
            const recent = await rows(db, `
                SELECT expected_units FROM tg_deposits
                WHERE chain_id = ? AND recipient = ? AND token_contract = ? AND expected_units BETWEEN ? AND ?
                    AND expires_at >= ?
            `, [network.chainId, config.recipient, network.tokenContract, lower.toString(), upper.toString(), now - 86400]);
            const used = new Set(recent.map((item) => String(item.expected_units)));
            const free = [];
            for (let slot = 0; slot < 99; slot += 1) {
                const amount = (lower + BigInt(slot) * CENT).toString();
                if (!used.has(amount)) free.push(amount);
            }
            if (!free.length) throw telegramError('amountBusy', 409);
            const id = randomUUID();
            const amount = free[randomInt(free.length)];
            await db.execute(`
                INSERT INTO tg_deposits (id, customer_id, chain_id, recipient, token_contract, token_decimals,
                    expected_units, first_block, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [id, customerId, network.chainId, config.recipient, network.tokenContract, network.tokenDecimals,
                amount, firstBlock, now, now + ORDER_LIFETIME]);
            return first(db, 'SELECT * FROM tg_deposits WHERE id = ?', [id]);
        });
    }

    async function depositClaim(customerId, id, txHash) {
        await transaction(async (db) => {
            const order = await first(db, 'SELECT * FROM tg_deposits WHERE customer_id = ? AND id = ? FOR UPDATE', [customerId, id]);
            if (!order) throw telegramError('orderNotFound', 404);
            await requireActiveCustomer(db, customerId);
            const state = depositStatus(order);
            if (state === 'expired') throw telegramError('orderExpired', 409);
            if (state === 'paid') throw telegramError('claimClosed', 409);
            if (order.claim_hash !== txHash) {
                const [result] = await db.execute(`
                    UPDATE tg_deposits SET claim_hash = ?, claim_checked_at = NULL
                    WHERE id = ? AND expires_at > UNIX_TIMESTAMP()
                `, [txHash, id]);
                if (!result.affectedRows) throw telegramError('orderExpired', 409);
            }
        });
    }

    async function pendingClaims() {
        return rows(pool, `
            SELECT id, claim_hash, chain_id, recipient, token_contract, token_decimals, expires_at
            FROM (
                SELECT id, claim_hash, chain_id, recipient, token_contract, token_decimals, expires_at,
                    ROW_NUMBER() OVER (PARTITION BY chain_id ORDER BY claim_checked_at, created_at, id) AS queue_position
                FROM tg_deposits
                WHERE claim_hash IS NOT NULL AND paid_at IS NULL AND expires_at > UNIX_TIMESTAMP()
                    AND (claim_checked_at IS NULL OR claim_checked_at <= ?)
            ) AS pending
            WHERE queue_position <= 5
            ORDER BY queue_position, chain_id
        `, [nowSeconds() - 300]);
    }

    async function markClaimChecked(id, hash) {
        await pool.execute('UPDATE tg_deposits SET claim_checked_at = ? WHERE id = ? AND claim_hash = ?', [nowSeconds(), id, hash]);
    }

    async function recentDeposits(customerId) {
        return rows(pool, `
            SELECT id, chain_id, expected_units, paid_units, expires_at, paid_at, claim_hash
            FROM tg_deposits WHERE customer_id = ? ORDER BY created_at DESC LIMIT 4
        `, [customerId]);
    }

    async function customerDeposit(customerId, id) {
        return first(pool, 'SELECT * FROM tg_deposits WHERE customer_id = ? AND id = ?', [customerId, id]);
    }

    async function listDeposits({ limit, offset, status, chainId }) {
        const now = nowSeconds();
        const filters = {
            all: { clause: '', params: [] },
            paid: { clause: 'd.paid_at IS NOT NULL', params: [] },
            pending: { clause: 'd.paid_at IS NULL AND d.expires_at > ?', params: [now] },
            expired: { clause: 'd.paid_at IS NULL AND d.expires_at <= ?', params: [now] },
        };
        const filter = Object.hasOwn(filters, status) ? filters[status] : filters.all;
        const clauses = [filter.clause, chainId ? 'd.chain_id = ?' : ''].filter(Boolean);
        const params = chainId ? [...filter.params, chainId] : filter.params;
        const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
        const items = await rows(pool, `
            SELECT d.id, d.customer_id, d.chain_id, d.expected_units, d.paid_units, d.created_at, d.expires_at,
                d.paid_at, d.claim_hash, t.tx_hash
            FROM tg_deposits d LEFT JOIN tg_transfers t ON t.deposit_id = d.id
            ${where} ORDER BY d.created_at DESC, d.id DESC LIMIT ? OFFSET ?
        `, [...params, limit, offset]);
        const count = await first(pool, 'SELECT COUNT(*) AS total FROM tg_deposits d ' + where, params);
        return { items: items.map((order) => networkDetails({ ...order, status: depositStatus(order, now) })), total: Number(count.total) };
    }

    async function scanWindows() {
        return rows(pool, `
            SELECT chain_id, recipient, token_contract, token_decimals, MIN(first_block) AS first_block, MAX(expires_at) AS last_expiry
            FROM tg_deposits WHERE paid_at IS NULL AND expires_at > UNIX_TIMESTAMP()
            GROUP BY chain_id, recipient, token_contract, token_decimals ORDER BY first_block
        `);
    }

    async function credit(db, order, transfer, adminId = null) {
        const [claimed] = await db.execute(`
            UPDATE tg_deposits SET paid_units = ?, paid_at = UNIX_TIMESTAMP()
            WHERE id = ? AND paid_at IS NULL AND (? IS NOT NULL OR expires_at > UNIX_TIMESTAMP())
        `, [transfer.units, order.id, adminId]);
        if (!claimed.affectedRows) return;
        await db.execute('UPDATE tg_customers SET balance = balance + ? WHERE id = ?', [transfer.units, order.customer_id]);
        const now = nowSeconds();
        await db.execute(`
            UPDATE tg_transfers SET deposit_id = ?, reviewed_by = ? WHERE chain_id = ? AND tx_hash = ? AND log_index = ?
        `, [order.id, adminId, transfer.chain_id, transfer.tx_hash, transfer.log_index]);
        await db.execute(`
            INSERT INTO tg_ledger (event_key, customer_id, kind, delta_units, created_at) VALUES (?, ?, 'deposit', ?, ?)
        `, ['deposit:' + order.id, order.customer_id, transfer.units, now]);
    }

    async function recordTransfer(transfer, autoCredit = true) {
        return transaction(async (db) => {
            await db.execute(`
                INSERT INTO tg_transfers (chain_id, tx_hash, log_index, recipient, token_contract, units, block_number, block_time)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE tx_hash = tx_hash
            `, [transfer.chain_id, transfer.tx_hash, transfer.log_index, transfer.recipient, transfer.token_contract,
                transfer.units, transfer.block_number, transfer.block_time]);
            if (!autoCredit) return;
            const observed = await first(db, 'SELECT * FROM tg_transfers WHERE chain_id = ? AND tx_hash = ? AND log_index = ? FOR UPDATE', [
                transfer.chain_id, transfer.tx_hash, transfer.log_index,
            ]);
            if (observed.deposit_id) return;
            const candidates = await rows(db, `
                SELECT * FROM tg_deposits
                WHERE paid_at IS NULL AND chain_id = ? AND recipient = ? AND token_contract = ? AND expected_units = ?
                    AND first_block <= ? AND expires_at > ? AND created_at <= ?
                    AND expires_at > UNIX_TIMESTAMP()
                ORDER BY id FOR UPDATE
            `, [observed.chain_id, observed.recipient, observed.token_contract, observed.units, observed.block_number,
                observed.block_time, observed.block_time]);
            if (candidates.length !== 1) return;
            const candidate = candidates[0];
            const conflictingClaim = await first(db, 'SELECT id FROM tg_deposits WHERE chain_id = ? AND claim_hash = ? AND id <> ? LIMIT 1', [
                observed.chain_id, observed.tx_hash, candidate.id,
            ]);
            if (conflictingClaim || (candidate.claim_hash && candidate.claim_hash !== observed.tx_hash)) return;
            await credit(db, candidate, observed);
        });
    }

    async function reconcile(depositId, chainId, txHash, logIndex, adminId) {
        return transaction(async (db) => {
            const transfer = await first(db, 'SELECT * FROM tg_transfers WHERE chain_id = ? AND tx_hash = ? AND log_index = ? FOR UPDATE', [
                chainId, txHash, logIndex,
            ]);
            const order = await first(db, 'SELECT * FROM tg_deposits WHERE id = ? FOR UPDATE', [depositId]);
            if (!order || !transfer) throw new TelegramDomainError('Không tìm thấy đơn hoặc giao dịch đã xác nhận.', 404, 'errors.transferNotFound');
            if (order.paid_at || transfer.deposit_id) throw new TelegramDomainError('Đơn hoặc giao dịch đã được ghi có.', 409, 'errors.transferCredited');
            if (Number(order.chain_id) !== Number(transfer.chain_id)
                || order.recipient !== transfer.recipient || order.token_contract !== transfer.token_contract
                || transfer.block_number < order.first_block || BigInt(transfer.units) < BigInt(order.expected_units)) {
                throw new TelegramDomainError('Giao dịch không khớp địa chỉ, token, thời điểm hoặc số tiền tối thiểu của đơn.', 422, 'errors.transferMismatch');
            }
            await credit(db, order, transfer, adminId);
        });
    }

    async function listReconciliation() {
        const deposits = await rows(pool, `
            SELECT id, customer_id, chain_id, expected_units, expires_at, claim_hash
            FROM tg_deposits WHERE paid_at IS NULL AND (claim_hash IS NOT NULL OR expires_at > ?)
            ORDER BY (claim_hash IS NOT NULL) DESC, created_at DESC LIMIT 50
        `, [nowSeconds()]);
        const transfers = await rows(pool, `
            SELECT chain_id, tx_hash, log_index, recipient, units, block_time
            FROM tg_transfers WHERE deposit_id IS NULL ORDER BY block_time DESC, chain_id, log_index DESC LIMIT 50
        `);
        return { deposits: deposits.map(networkDetails), transfers: transfers.map(networkDetails) };
    }

    async function pendingNotifications() {
        return rows(pool, `
            SELECT d.id, d.chain_id, d.paid_units, c.chat_id, c.telegram_language, t.tx_hash FROM tg_deposits d
            JOIN tg_customers c ON c.id = d.customer_id JOIN tg_transfers t ON t.deposit_id = d.id
            WHERE d.paid_at IS NOT NULL AND d.notified_at IS NULL
            ORDER BY d.paid_at LIMIT 25
        `);
    }

    async function markNotified(id) {
        await pool.execute('UPDATE tg_deposits SET notified_at = ? WHERE id = ?', [nowSeconds(), id]);
    }

    async function startDepositEmails() {
        const key = 'deposit-email:start';
        // Exclude the activation second because paid_at has whole-second precision.
        await pool.execute(`
            INSERT INTO tg_runtime (name, cursor_value) VALUES (?, UNIX_TIMESTAMP() + 1)
            ON DUPLICATE KEY UPDATE cursor_value = cursor_value
        `, [key]);
        return getCursor(key);
    }

    async function pendingDepositEmails(startAt) {
        return rows(pool, `
            SELECT d.id, d.chain_id, d.paid_units, d.paid_at, t.tx_hash, COALESCE(e.attempts, 0) AS attempts
            FROM tg_deposits d
            JOIN tg_transfers t ON t.deposit_id = d.id AND t.reviewed_by IS NULL
            LEFT JOIN tg_deposit_emails e ON e.deposit_id = d.id
            WHERE d.paid_at >= ? AND d.paid_units > 0 AND e.sent_at IS NULL
                AND (e.deposit_id IS NULL OR e.next_attempt_at <= UNIX_TIMESTAMP())
            ORDER BY d.paid_at, d.id LIMIT 10
        `, [startAt]);
    }

    async function claimDepositEmail(id, attempts, retrySeconds) {
        // Reserve the retry time before SMTP so a crashed worker leaves a recoverable attempt.
        if (attempts === 0) {
            try {
                await pool.execute(`
                    INSERT INTO tg_deposit_emails (deposit_id, attempts, next_attempt_at)
                    VALUES (?, 1, UNIX_TIMESTAMP() + ?)
                `, [id, retrySeconds]);
                return true;
            } catch (error) {
                if (error.code === 'ER_DUP_ENTRY') return false;
                throw error;
            }
        }
        const [updated] = await pool.execute(`
            UPDATE tg_deposit_emails SET attempts = attempts + 1, next_attempt_at = UNIX_TIMESTAMP() + ?
            WHERE deposit_id = ? AND attempts = ? AND sent_at IS NULL AND next_attempt_at <= UNIX_TIMESTAMP()
        `, [retrySeconds, id, attempts]);
        return updated.affectedRows === 1;
    }

    async function markDepositEmailSent(id) {
        await pool.execute('UPDATE tg_deposit_emails SET sent_at = UNIX_TIMESTAMP() WHERE deposit_id = ? AND sent_at IS NULL', [id]);
    }

    async function createDraft(customerId, messageId, serviceId, contents) {
        return transaction(async (db) => {
            await requireActiveCustomer(db, customerId);
            const prior = await first(db, 'SELECT * FROM tg_batches WHERE customer_id = ? AND source_message = ?', [customerId, messageId]);
            if (prior) return prior;
            const config = await first(db, 'SELECT prices FROM tg_settings WHERE id = 1');
            const cents = config.prices[serviceId];
            if (!cents) throw telegramError('noPrice', 409);
            const now = nowSeconds();
            const id = randomUUID();
            const price = (BigInt(cents) * CENT).toString();
            await db.execute(`
                INSERT INTO tg_batches (id, customer_id, source_message, service, price_units, row_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `, [id, customerId, messageId, serviceId, price, contents.length, now]);
            for (const row of contents) {
                await db.execute('INSERT INTO tg_rows (batch_id, line_number, input_data, next_at) VALUES (?, ?, ?, ?)', [
                    id, row.line, JSON.stringify(row.input), now,
                ]);
            }
            return first(db, 'SELECT * FROM tg_batches WHERE id = ?', [id]);
        });
    }

    async function confirmBatch(customerId, id, progressMessage = null) {
        return transaction(async (db) => {
            const account = await requireActiveCustomer(db, customerId);
            const batch = await first(db, 'SELECT * FROM tg_batches WHERE id = ? AND customer_id = ? FOR UPDATE', [id, customerId]);
            const now = nowSeconds();
            if (!batch || batch.status === 'discarded' || (batch.status === 'draft' && batch.created_at < now - 600)) {
                throw telegramError('batchExpired', 404);
            }
            if (batch.status !== 'draft') return batch;
            const queued = await first(db, "SELECT COUNT(*) AS total FROM tg_batches WHERE customer_id = ? AND status = 'queued'", [customerId]);
            if (queued.total > 0) throw telegramError('batchBusy', 409);
            const hold = BigInt(batch.price_units) * BigInt(batch.row_count);
            if (BigInt(account.balance) - BigInt(account.held) < hold) {
                throw telegramError('batchFunds', 409);
            }
            await db.execute('UPDATE tg_customers SET held = held + ?, action = NULL WHERE id = ?', [hold.toString(), customerId]);
            await db.execute("UPDATE tg_batches SET status = 'queued', confirmed_at = ?, progress_message = ? WHERE id = ?", [
                now, progressMessage, id,
            ]);
            await db.execute("UPDATE tg_rows SET status = 'queued', next_at = ?, deadline = ? WHERE batch_id = ?", [now, now + 600, id]);
            return { ...batch, status: 'queued' };
        });
    }

    async function dueRows() {
        return rows(pool, `
            SELECT r.*, b.customer_id, b.service, b.price_units FROM tg_rows r
            JOIN tg_batches b ON b.id = r.batch_id
            WHERE r.status IN ('queued','submitting','polling') AND r.next_at <= ?
            ORDER BY r.next_at, r.batch_id, r.line_number LIMIT 12
        `, [nowSeconds()]);
    }

    async function markSubmitting(row) {
        const [result] = await pool.execute(`
            UPDATE tg_rows SET status = 'submitting', next_at = ?
            WHERE batch_id = ? AND line_number = ? AND status = 'queued'
        `, [nowSeconds() + 45, row.batch_id, row.line_number]);
        return result.affectedRows === 1;
    }

    async function markPolling(row, taskId) {
        await pool.execute(`
            UPDATE tg_rows SET status = 'polling', task_id = ?, input_data = NULL, next_at = ?, deadline = ?
            WHERE batch_id = ? AND line_number = ? AND status = 'submitting'
        `, [taskId, nowSeconds() + 5, nowSeconds() + 120, row.batch_id, row.line_number]);
    }

    async function deferPolling(row, seconds) {
        await pool.execute(`
            UPDATE tg_rows SET next_at = ? WHERE batch_id = ? AND line_number = ? AND status = 'polling'
        `, [nowSeconds() + seconds, row.batch_id, row.line_number]);
    }

    async function settle(row, status, result = null) {
        await transaction(async (db) => {
            await first(db, 'SELECT id FROM tg_customers WHERE id = ? FOR UPDATE', [row.customer_id]);
            const current = await first(db, 'SELECT status FROM tg_rows WHERE batch_id = ? AND line_number = ? FOR UPDATE', [
                row.batch_id, row.line_number,
            ]);
            if (!current || !['queued', 'submitting', 'polling'].includes(current.status)) return;
            const charge = status === 'matched' ? row.price_units : '0';
            await db.execute('UPDATE tg_customers SET balance = balance - ?, held = held - ? WHERE id = ?', [
                charge, row.price_units, row.customer_id,
            ]);
            if (status === 'matched') {
                await db.execute(`
                    INSERT INTO tg_ledger (event_key, customer_id, kind, delta_units, created_at) VALUES (?, ?, 'lookup', ?, ?)
                `, ['lookup:' + row.batch_id + ':' + row.line_number, row.customer_id, '-' + charge, nowSeconds()]);
            }
            await db.execute(`
                UPDATE tg_rows SET status = ?, result_data = ?, input_data = NULL WHERE batch_id = ? AND line_number = ?
            `, [status, result == null ? null : JSON.stringify(result), row.batch_id, row.line_number]);
            const pending = await first(db, `
                SELECT COUNT(*) AS total FROM tg_rows WHERE batch_id = ? AND status IN ('queued','submitting','polling')
            `, [row.batch_id]);
            if (!pending.total) await db.execute("UPDATE tg_batches SET status = 'done' WHERE id = ?", [row.batch_id]);
        });
    }

    async function pendingDeliveries() {
        return rows(pool, `
            SELECT b.*, c.chat_id, c.telegram_language FROM tg_batches b JOIN tg_customers c ON c.id = b.customer_id
            WHERE b.status IN ('queued','done') AND b.delivered_at IS NULL
            ORDER BY b.confirmed_at LIMIT 30
        `);
    }

    async function batchRows(id) {
        return rows(pool, 'SELECT line_number, status, result_data FROM tg_rows WHERE batch_id = ? ORDER BY line_number', [id]);
    }

    async function saveProgress(id, messageId, summary) {
        await pool.execute('UPDATE tg_batches SET progress_message = ?, last_progress = ? WHERE id = ?', [messageId, summary, id]);
    }

    async function markDelivered(id) {
        await transaction(async (db) => {
            await db.execute('UPDATE tg_batches SET delivered_at = ? WHERE id = ?', [nowSeconds(), id]);
            await db.execute('UPDATE tg_rows SET result_data = NULL WHERE batch_id = ?', [id]);
        });
    }

    async function purgePayloads() {
        const now = nowSeconds();
        await pool.execute(`
            UPDATE tg_batches b JOIN tg_rows r ON r.batch_id = b.id
            SET b.status = 'discarded', r.input_data = NULL
            WHERE b.status = 'draft' AND b.created_at < ?
        `, [now - 600]);
        await pool.execute(`
            UPDATE tg_batches b JOIN tg_rows r ON r.batch_id = b.id
            SET b.delivered_at = ?, r.result_data = NULL
            WHERE b.status = 'done' AND b.delivered_at IS NULL AND b.confirmed_at < ?
        `, [now, now - 86400]);
    }

    async function walletHistory(customerId) {
        return rows(pool, 'SELECT kind, delta_units, created_at FROM tg_ledger WHERE customer_id = ? ORDER BY created_at DESC, event_key DESC LIMIT 5', [
            customerId,
        ]);
    }

    return {
        addCustomerCredit, batchRows, confirmBatch, createDeposit, createDraft, customer, customerDeposit, customerDetails,
        claimDepositEmail, deferPolling, depositClaim, dueRows, getCursor, listCustomers, listDeposits, listReconciliation,
        markClaimChecked, markDelivered, markDepositEmailSent, markNotified, markPolling, markSubmitting, pendingClaims,
        pendingDeliveries, pendingDepositEmails, pendingNotifications, startDepositEmails,
        purgePayloads, recentDeposits, reconcile, recordTransfer, saveCursor, saveProgress, scanWindows, setAction, settings,
        setCustomerStatus, setLanguage, settle, updateSettings, walletHistory,
    };
}

module.exports = { createTelegramRepository };
