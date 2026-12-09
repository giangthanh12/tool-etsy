'use strict';

const { LEGACY_BSC_ID, NETWORKS } = require('./networks');

const CUSTOMER_COLUMNS = {
    status: "ENUM('active','inactive') NOT NULL DEFAULT 'active'",
    telegram_username: 'VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL',
    telegram_language: "ENUM('vi','en') NOT NULL DEFAULT 'vi'",
    display_name: 'VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL',
    last_seen_at: 'BIGINT UNSIGNED NULL',
};
const LEDGER_KIND = "ENUM('deposit','lookup','manual_credit') NOT NULL";
const LEDGER_COLUMNS = {
    actor_user_id: 'BIGINT UNSIGNED NULL',
    reason: 'VARCHAR(240) CHARACTER SET utf8mb4 NULL',
};

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS tg_settings (
        id TINYINT UNSIGNED PRIMARY KEY,
        enabled TINYINT NOT NULL DEFAULT 0,
        recipient CHAR(42) CHARACTER SET ascii NULL,
        token_contract CHAR(42) CHARACTER SET ascii NULL,
        prices JSON NOT NULL
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_customers (
        id BIGINT UNSIGNED PRIMARY KEY,
        chat_id BIGINT NOT NULL,
        balance DECIMAL(55,0) NOT NULL DEFAULT 0,
        held DECIMAL(55,0) NOT NULL DEFAULT 0,
        action VARCHAR(64) NULL,
        ${Object.entries(CUSTOMER_COLUMNS).map(([name, type]) => name + ' ' + type).join(', ')},
        CHECK (balance >= held AND held >= 0)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS tg_payment_networks (
        chain_id BIGINT UNSIGNED PRIMARY KEY,
        enabled TINYINT NOT NULL DEFAULT 0,
        recipient CHAR(42) CHARACTER SET ascii NULL
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_runtime (
        name VARCHAR(110) CHARACTER SET ascii PRIMARY KEY,
        cursor_value BIGINT UNSIGNED NOT NULL
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_deposits (
        id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
        customer_id BIGINT UNSIGNED NOT NULL,
        chain_id BIGINT UNSIGNED NOT NULL DEFAULT 56,
        token_decimals TINYINT UNSIGNED NOT NULL DEFAULT 18,
        recipient CHAR(42) CHARACTER SET ascii NOT NULL,
        token_contract CHAR(42) CHARACTER SET ascii NOT NULL,
        expected_units DECIMAL(55,0) NOT NULL,
        paid_units DECIMAL(55,0) NULL,
        first_block BIGINT UNSIGNED NOT NULL,
        created_at BIGINT UNSIGNED NOT NULL,
        expires_at BIGINT UNSIGNED NOT NULL,
        claim_hash CHAR(66) CHARACTER SET ascii NULL,
        claim_checked_at BIGINT UNSIGNED NULL,
        paid_at BIGINT UNSIGNED NULL,
        notified_at BIGINT UNSIGNED NULL,
        CONSTRAINT tg_deposit_customer FOREIGN KEY (customer_id) REFERENCES tg_customers(id),
        KEY tg_order_chain_match (chain_id, recipient, token_contract, expected_units, expires_at),
        KEY tg_customer_deposits (customer_id, created_at),
        KEY tg_claim (claim_hash),
        KEY tg_deposit_paid_at (paid_at)
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_transfers (
        chain_id BIGINT UNSIGNED NOT NULL DEFAULT 56,
        tx_hash CHAR(66) CHARACTER SET ascii NOT NULL,
        log_index INT UNSIGNED NOT NULL,
        recipient CHAR(42) CHARACTER SET ascii NOT NULL,
        token_contract CHAR(42) CHARACTER SET ascii NOT NULL,
        units DECIMAL(55,0) NOT NULL,
        block_number BIGINT UNSIGNED NOT NULL,
        block_time BIGINT UNSIGNED NOT NULL,
        deposit_id CHAR(36) CHARACTER SET ascii NULL UNIQUE,
        reviewed_by BIGINT UNSIGNED NULL,
        PRIMARY KEY (chain_id, tx_hash, log_index),
        CONSTRAINT tg_transfer_deposit FOREIGN KEY (deposit_id) REFERENCES tg_deposits(id)
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_deposit_emails (
        deposit_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
        attempts INT UNSIGNED NOT NULL,
        next_attempt_at BIGINT UNSIGNED NOT NULL,
        sent_at BIGINT UNSIGNED NULL,
        CONSTRAINT tg_deposit_email_order FOREIGN KEY (deposit_id) REFERENCES tg_deposits(id)
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_batches (
        id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
        customer_id BIGINT UNSIGNED NOT NULL,
        source_message BIGINT UNSIGNED NOT NULL,
        service VARCHAR(32) NOT NULL,
        price_units DECIMAL(55,0) NOT NULL,
        row_count SMALLINT UNSIGNED NOT NULL,
        status ENUM('draft','queued','done','discarded') NOT NULL DEFAULT 'draft',
        progress_message BIGINT UNSIGNED NULL,
        last_progress VARCHAR(140) NULL,
        created_at BIGINT UNSIGNED NOT NULL,
        confirmed_at BIGINT UNSIGNED NULL,
        delivered_at BIGINT UNSIGNED NULL,
        UNIQUE KEY tg_source_message (customer_id, source_message),
        KEY tg_batch_delivery (status, delivered_at),
        CONSTRAINT tg_batch_customer FOREIGN KEY (customer_id) REFERENCES tg_customers(id)
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_rows (
        batch_id CHAR(36) CHARACTER SET ascii NOT NULL,
        line_number SMALLINT UNSIGNED NOT NULL,
        status ENUM('draft','queued','submitting','polling','matched','no_match','failed','review') NOT NULL DEFAULT 'draft',
        input_data JSON NULL,
        result_data JSON NULL,
        task_id VARCHAR(200) NULL,
        next_at BIGINT UNSIGNED NOT NULL,
        deadline BIGINT UNSIGNED NULL,
        PRIMARY KEY (batch_id, line_number),
        KEY tg_row_due (status, next_at),
        CONSTRAINT tg_row_batch FOREIGN KEY (batch_id) REFERENCES tg_batches(id)
    ) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS tg_ledger (
        event_key VARCHAR(96) CHARACTER SET ascii PRIMARY KEY,
        customer_id BIGINT UNSIGNED NOT NULL,
        kind ${LEDGER_KIND},
        delta_units DECIMAL(55,0) NOT NULL,
        created_at BIGINT UNSIGNED NOT NULL,
        ${Object.entries(LEDGER_COLUMNS).map(([name, type]) => name + ' ' + type).join(', ')},
        KEY tg_ledger_customer (customer_id, created_at),
        CONSTRAINT tg_ledger_owner FOREIGN KEY (customer_id) REFERENCES tg_customers(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

async function initializeSchema(pool) {
    const db = await pool.getConnection();
    const key = "CONCAT('etsy-tg-schema:', LEFT(SHA2(DATABASE(), 256), 48))";
    let acquired = false;
    try {
        const [[lock]] = await db.query('SELECT GET_LOCK(' + key + ', 20) AS acquired');
        acquired = lock.acquired === 1;
        if (!acquired) throw new Error('Could not lock the Telegram schema.');
        for (const sql of SCHEMA) await db.query(sql);
        await db.execute('INSERT IGNORE INTO tg_settings (id, prices) VALUES (1, JSON_OBJECT())');
        const [columns] = await db.query(`
            SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type
            FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME IN ('tg_deposits', 'tg_transfers', 'tg_customers', 'tg_ledger')
        `);
        const existing = new Map(columns.map((column) => [column.table_name + '.' + column.column_name, column.column_type]));
        if (!existing.has('tg_deposits.chain_id')) {
            await db.query(`
                ALTER TABLE tg_deposits ADD COLUMN chain_id BIGINT UNSIGNED NOT NULL DEFAULT 56,
                    ADD KEY tg_order_chain_match (chain_id, recipient, token_contract, expected_units, expires_at)
            `);
        }
        if (!existing.has('tg_deposits.token_decimals')) {
            await db.query('ALTER TABLE tg_deposits ADD COLUMN token_decimals TINYINT UNSIGNED NOT NULL DEFAULT 18');
        }
        const [emailIndexes] = await db.query("SHOW INDEX FROM tg_deposits WHERE Key_name = 'tg_deposit_paid_at'");
        if (!emailIndexes.length) await db.query('ALTER TABLE tg_deposits ADD KEY tg_deposit_paid_at (paid_at)');
        if (!existing.has('tg_transfers.chain_id')) {
            await db.query(`
                ALTER TABLE tg_transfers ADD COLUMN chain_id BIGINT UNSIGNED NOT NULL DEFAULT 56,
                    DROP PRIMARY KEY, ADD PRIMARY KEY (chain_id, tx_hash, log_index)
            `);
        }
        for (const [table, definitions] of [['tg_customers', CUSTOMER_COLUMNS], ['tg_ledger', LEDGER_COLUMNS]]) {
            const additions = Object.entries(definitions)
                .filter(([name]) => !existing.has(table + '.' + name))
                .map(([name, type]) => 'ADD COLUMN ' + name + ' ' + type);
            if (table === 'tg_ledger' && !existing.get('tg_ledger.kind').includes("'manual_credit'")) {
                additions.push('MODIFY COLUMN kind ' + LEDGER_KIND);
            }
            if (additions.length) await db.query('ALTER TABLE ' + table + ' ' + additions.join(', '));
        }
        for (const network of NETWORKS) {
            if (network.chainId === LEGACY_BSC_ID) {
                await db.execute(`
                    INSERT IGNORE INTO tg_payment_networks (chain_id, enabled, recipient)
                    SELECT ?, IF(enabled = 1 AND recipient IS NOT NULL AND token_contract = ?, 1, 0), recipient
                    FROM tg_settings WHERE id = 1
                `, [network.chainId, network.tokenContract]);
            } else {
                await db.execute('INSERT IGNORE INTO tg_payment_networks (chain_id) VALUES (?)', [network.chainId]);
            }
        }
    } finally {
        if (acquired) await db.query('SELECT RELEASE_LOCK(' + key + ')').catch(() => {});
        db.release();
    }
}

module.exports = { initializeSchema };
