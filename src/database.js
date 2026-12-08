'use strict';

const mysql = require('mysql2/promise');
const { createTelegramRepository } = require('./telegram/repository');
const { initializeSchema: initializeTelegramSchema } = require('./telegram/schema');

function nowIso() {
    return new Date().toISOString();
}

function serializeResponse(response) {
    return response == null ? null : JSON.stringify(response);
}

const SCHEMA_STATEMENTS = [
    `CREATE TABLE IF NOT EXISTS users (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        username VARCHAR(64) COLLATE utf8mb4_unicode_ci NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('admin', 'operator') NOT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        created_at VARCHAR(30) NOT NULL,
        updated_at VARCHAR(30) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_users_username (username)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS sessions (
        token_hash CHAR(64) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        csrf_hash CHAR(64) NOT NULL,
        created_at VARCHAR(30) NOT NULL,
        last_activity_at VARCHAR(30) NOT NULL,
        idle_expires_at VARCHAR(30) NOT NULL,
        absolute_expires_at VARCHAR(30) NOT NULL,
        ip VARCHAR(64) NOT NULL,
        user_agent VARCHAR(240) NOT NULL,
        PRIMARY KEY (token_hash),
        KEY idx_sessions_user (user_id),
        KEY idx_sessions_expiry (idle_expires_at, absolute_expires_at),
        CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS lookups (
        id CHAR(36) NOT NULL,
        user_id BIGINT UNSIGNED NOT NULL,
        service VARCHAR(40) NOT NULL,
        purpose VARCHAR(200) NOT NULL,
        case_reference VARCHAR(100) NOT NULL,
        upstream_task_id VARCHAR(255) NULL,
        upstream_order_id VARCHAR(255) NULL,
        upstream_batch_id VARCHAR(255) NULL,
        status VARCHAR(24) NOT NULL,
        reserved_amount VARCHAR(64) NULL,
        charged_amount VARCHAR(64) NULL,
        error_code VARCHAR(80) NULL,
        create_response JSON NULL,
        check_response JSON NULL,
        stop_response JSON NULL,
        response_received_at VARCHAR(30) NULL,
        terminal_audited TINYINT(1) NOT NULL DEFAULT 0,
        created_at VARCHAR(30) NOT NULL,
        updated_at VARCHAR(30) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_lookups_user_created (user_id, created_at),
        CONSTRAINT fk_lookups_user FOREIGN KEY (user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS audit_events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        actor_user_id BIGINT UNSIGNED NULL,
        action VARCHAR(80) NOT NULL,
        lookup_id CHAR(36) NULL,
        service VARCHAR(40) NULL,
        purpose VARCHAR(200) NULL,
        case_reference VARCHAR(100) NULL,
        outcome VARCHAR(80) NOT NULL,
        amount VARCHAR(64) NULL,
        ip VARCHAR(64) NOT NULL,
        user_agent VARCHAR(240) NOT NULL,
        details_json LONGTEXT NULL,
        created_at VARCHAR(30) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_audit_created (created_at),
        KEY idx_audit_actor (actor_user_id),
        CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

function createDatabase(pool) {
    async function one(sql, parameters = []) {
        const [rows] = await pool.execute(sql, parameters);
        return rows[0] || null;
    }

    async function createUser({ username, passwordHash, role = 'operator' }) {
        const createdAt = nowIso();
        const [result] = await pool.execute(`
            INSERT INTO users (username, password_hash, role, active, created_at, updated_at)
            VALUES (?, ?, ?, 1, ?, ?)
        `, [username, passwordHash, role, createdAt, createdAt]);
        return getUserById(Number(result.insertId));
    }

    async function getUserById(id) {
        return one('SELECT * FROM users WHERE id = ?', [id]);
    }

    async function getUserByUsername(username) {
        return one('SELECT * FROM users WHERE username = ? LIMIT 1', [username]);
    }

    async function listUsers({ limit, offset }) {
        const [items] = await pool.execute(`
            SELECT id, username, role, active, created_at, updated_at
            FROM users ORDER BY username LIMIT ? OFFSET ?
        `, [limit, offset]);
        const count = await one('SELECT COUNT(*) AS total FROM users');
        return { items, total: Number(count.total) };
    }

    async function updateUser(id, changes) {
        const current = await getUserById(id);
        if (!current) return null;
        await pool.execute(`
            UPDATE users SET password_hash = ?, role = ?, active = ?, updated_at = ? WHERE id = ?
        `, [
            changes.passwordHash || current.password_hash,
            changes.role || current.role,
            changes.active === undefined ? current.active : Number(Boolean(changes.active)),
            nowIso(),
            id,
        ]);
        return getUserById(id);
    }

    async function createSession(session) {
        await pool.execute(`
            INSERT INTO sessions (
                token_hash, user_id, csrf_hash, created_at, last_activity_at,
                idle_expires_at, absolute_expires_at, ip, user_agent
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            session.tokenHash, session.userId, session.csrfHash, session.createdAt,
            session.createdAt, session.idleExpiresAt, session.absoluteExpiresAt,
            session.ip, session.userAgent,
        ]);
    }

    async function getSession(tokenHash) {
        return one(`
            SELECT s.*, u.username, u.role, u.active
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
        `, [tokenHash]);
    }

    async function touchSession(tokenHash, lastActivityAt, idleExpiresAt) {
        await pool.execute(`
            UPDATE sessions SET last_activity_at = ?, idle_expires_at = ? WHERE token_hash = ?
        `, [lastActivityAt, idleExpiresAt, tokenHash]);
    }

    async function updateSessionCsrf(tokenHash, csrfHash) {
        await pool.execute('UPDATE sessions SET csrf_hash = ? WHERE token_hash = ?', [csrfHash, tokenHash]);
    }

    async function deleteSession(tokenHash) {
        await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    }

    async function deleteUserSessions(userId) {
        await pool.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    }

    async function createLookup(lookup) {
        const createdAt = nowIso();
        await pool.execute(`
            INSERT INTO lookups (
                id, user_id, service, purpose, case_reference,
                upstream_task_id, upstream_order_id, upstream_batch_id, status,
                reserved_amount, create_response, response_received_at,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            lookup.id, lookup.userId, lookup.service,
            lookup.purpose, lookup.caseReference, lookup.upstreamTaskId || null,
            lookup.upstreamOrderId || null, lookup.upstreamBatchId || null,
            lookup.status, lookup.reservedAmount || null, serializeResponse(lookup.createResponse),
            lookup.createResponse == null ? null : createdAt, createdAt, createdAt,
        ]);
        return getLookupById(lookup.id);
    }

    async function getLookupById(id) {
        return one('SELECT * FROM lookups WHERE id = ?', [id]);
    }

    async function getAuthorizedLookup(id, user) {
        const lookup = await getLookupById(id);
        if (!lookup) return null;
        if (user.role !== 'admin' && Number(lookup.user_id) !== Number(user.id)) return null;
        return lookup;
    }

    async function updateLookup(id, changes) {
        const current = await getLookupById(id);
        if (!current) return null;
        const responseChanged = changes.checkResponse !== undefined || changes.stopResponse !== undefined;
        await pool.execute(`
            UPDATE lookups SET status = ?, charged_amount = ?, error_code = ?,
                check_response = ?, stop_response = ?, response_received_at = ?,
                terminal_audited = ?, updated_at = ? WHERE id = ?
        `, [
            changes.status ?? current.status,
            changes.chargedAmount ?? current.charged_amount,
            changes.errorCode === undefined ? current.error_code : changes.errorCode,
            serializeResponse(changes.checkResponse === undefined ? current.check_response : changes.checkResponse),
            serializeResponse(changes.stopResponse === undefined ? current.stop_response : changes.stopResponse),
            responseChanged ? nowIso() : current.response_received_at,
            changes.terminalAudited === undefined ? current.terminal_audited : Number(Boolean(changes.terminalAudited)),
            nowIso(),
            id,
        ]);
        return getLookupById(id);
    }

    async function listLookups(user, { limit, offset }) {
        const isAdmin = user.role === 'admin';
        const scope = isAdmin ? '' : 'WHERE l.user_id = ?';
        const params = isAdmin ? [limit, offset] : [user.id, limit, offset];
        const countParams = isAdmin ? [] : [user.id];
        const [items] = await pool.execute(`
            SELECT l.id, l.user_id, u.username, l.service, l.purpose, l.case_reference,
                   l.status, l.reserved_amount, l.charged_amount, l.error_code,
                   l.response_received_at, l.created_at, l.updated_at
            FROM lookups l JOIN users u ON u.id = l.user_id
            ${scope} ORDER BY l.created_at DESC LIMIT ? OFFSET ?
        `, params);
        const count = await one(`SELECT COUNT(*) AS total FROM lookups l ${scope}`, countParams);
        return { items, total: Number(count.total) };
    }

    async function countUserLookupsSince(userId, since) {
        const count = await one(`
            SELECT COUNT(*) AS total FROM lookups WHERE user_id = ? AND created_at >= ?
        `, [userId, since]);
        return Number(count.total);
    }

    async function addAudit(event, db = pool) {
        await db.execute(`
            INSERT INTO audit_events (
                actor_user_id, action, lookup_id, service, purpose, case_reference,
                outcome, amount, ip, user_agent, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            event.actorUserId || null, event.action, event.lookupId || null,
            event.service || null, event.purpose || null, event.caseReference || null,
            event.outcome, event.amount || null,
            event.ip || 'unknown', event.userAgent || 'unknown',
            event.details ? JSON.stringify(event.details) : null, nowIso(),
        ]);
    }

    async function listAudit({ limit, offset }) {
        const [items] = await pool.execute(`
            SELECT a.id, a.actor_user_id, u.username, a.action, a.lookup_id, a.service,
                   a.purpose, a.case_reference, a.outcome,
                   a.amount, a.ip, a.user_agent, a.details_json, a.created_at
            FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
            ORDER BY a.created_at DESC LIMIT ? OFFSET ?
        `, [limit, offset]);
        const count = await one('SELECT COUNT(*) AS total FROM audit_events');
        return { items, total: Number(count.total) };
    }

    async function cleanup({ auditBefore, sessionNow }) {
        await pool.execute('DELETE FROM sessions WHERE idle_expires_at <= ? OR absolute_expires_at <= ?', [sessionNow, sessionNow]);
        await pool.execute('DELETE FROM audit_events WHERE created_at < ?', [auditBefore]);
    }

    return {
        telegram: createTelegramRepository(pool, addAudit),
        addAudit,
        cleanup,
        close: () => pool.end(),
        countUserLookupsSince,
        createLookup,
        createSession,
        createUser,
        deleteSession,
        deleteUserSessions,
        getAuthorizedLookup,
        getLookupById,
        getSession,
        getUserById,
        getUserByUsername,
        listAudit,
        listLookups,
        listUsers,
        touchSession,
        updateLookup,
        updateSessionCsrf,
        updateUser,
    };
}

async function openDatabase(config, mysqlModule = mysql) {
    const pool = mysqlModule.createPool({
        ...config.mysql,
        bigNumberStrings: false,
        supportBigNumbers: true,
        waitForConnections: true,
    });
    try {
        for (const statement of SCHEMA_STATEMENTS) await pool.query(statement);
        await initializeTelegramSchema(pool);
        return createDatabase(pool);
    } catch (error) {
        await pool.end().catch(() => {});
        throw error;
    }
}

module.exports = { SCHEMA_STATEMENTS, createDatabase, openDatabase };
