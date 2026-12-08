'use strict';

function createMemoryDatabase() {
    const state = {
        auditEvents: [],
        lookups: new Map(),
        sessions: new Map(),
        users: new Map(),
    };
    let userSequence = 0;
    let auditSequence = 0;
    const nowIso = () => new Date().toISOString();

    async function createUser({ username, passwordHash, role = 'operator' }) {
        userSequence += 1;
        const createdAt = nowIso();
        const user = { active: 1, created_at: createdAt, id: userSequence, password_hash: passwordHash, role, updated_at: createdAt, username };
        state.users.set(user.id, user);
        return { ...user };
    }

    async function getUserById(id) {
        return state.users.has(Number(id)) ? { ...state.users.get(Number(id)) } : null;
    }

    async function getUserByUsername(username) {
        const normalized = String(username).toLowerCase();
        const user = [...state.users.values()].find((item) => item.username.toLowerCase() === normalized);
        return user ? { ...user } : null;
    }

    async function listUsers({ limit, offset }) {
        const items = [...state.users.values()].sort((a, b) => a.username.localeCompare(b.username));
        return { items: items.slice(offset, offset + limit).map((item) => ({ ...item, password_hash: undefined })), total: items.length };
    }

    async function updateUser(id, changes) {
        const current = state.users.get(Number(id));
        if (!current) return null;
        Object.assign(current, {
            active: changes.active === undefined ? current.active : Number(Boolean(changes.active)),
            password_hash: changes.passwordHash || current.password_hash,
            role: changes.role || current.role,
            updated_at: nowIso(),
        });
        return { ...current };
    }

    async function createSession(session) {
        state.sessions.set(session.tokenHash, {
            absolute_expires_at: session.absoluteExpiresAt,
            created_at: session.createdAt,
            csrf_hash: session.csrfHash,
            idle_expires_at: session.idleExpiresAt,
            ip: session.ip,
            last_activity_at: session.createdAt,
            token_hash: session.tokenHash,
            user_agent: session.userAgent,
            user_id: session.userId,
        });
    }

    async function getSession(tokenHash) {
        const session = state.sessions.get(tokenHash);
        if (!session) return null;
        const user = state.users.get(Number(session.user_id));
        return user ? { ...session, active: user.active, role: user.role, username: user.username } : null;
    }

    async function touchSession(tokenHash, lastActivityAt, idleExpiresAt) {
        const session = state.sessions.get(tokenHash);
        if (session) Object.assign(session, { idle_expires_at: idleExpiresAt, last_activity_at: lastActivityAt });
    }

    async function updateSessionCsrf(tokenHash, csrfHash) {
        const session = state.sessions.get(tokenHash);
        if (session) session.csrf_hash = csrfHash;
    }

    async function deleteSession(tokenHash) { state.sessions.delete(tokenHash); }
    async function deleteUserSessions(userId) {
        for (const [key, session] of state.sessions) if (Number(session.user_id) === Number(userId)) state.sessions.delete(key);
    }

    async function createLookup(lookup) {
        const createdAt = nowIso();
        const row = {
            charged_amount: null,
            check_response: null,
            create_response: lookup.createResponse ?? null,
            created_at: createdAt,
            error_code: null,
            id: lookup.id,
            purpose: lookup.purpose,
            case_reference: lookup.caseReference,
            reserved_amount: lookup.reservedAmount || null,
            response_received_at: lookup.createResponse == null ? null : createdAt,
            service: lookup.service,
            status: lookup.status,
            stop_response: null,
            terminal_audited: 0,
            updated_at: createdAt,
            upstream_batch_id: lookup.upstreamBatchId || null,
            upstream_order_id: lookup.upstreamOrderId || null,
            upstream_task_id: lookup.upstreamTaskId || null,
            user_id: lookup.userId,
        };
        state.lookups.set(row.id, row);
        return { ...row };
    }

    async function getLookupById(id) {
        return state.lookups.has(id) ? { ...state.lookups.get(id) } : null;
    }

    async function getAuthorizedLookup(id, user) {
        const lookup = await getLookupById(id);
        if (!lookup || (user.role !== 'admin' && Number(lookup.user_id) !== Number(user.id))) return null;
        return lookup;
    }

    async function updateLookup(id, changes) {
        const row = state.lookups.get(id);
        if (!row) return null;
        const responseChanged = changes.checkResponse !== undefined || changes.stopResponse !== undefined;
        Object.assign(row, {
            charged_amount: changes.chargedAmount ?? row.charged_amount,
            check_response: changes.checkResponse === undefined ? row.check_response : changes.checkResponse,
            error_code: changes.errorCode === undefined ? row.error_code : changes.errorCode,
            response_received_at: responseChanged ? nowIso() : row.response_received_at,
            status: changes.status ?? row.status,
            stop_response: changes.stopResponse === undefined ? row.stop_response : changes.stopResponse,
            terminal_audited: changes.terminalAudited === undefined ? row.terminal_audited : Number(Boolean(changes.terminalAudited)),
            updated_at: nowIso(),
        });
        return { ...row };
    }

    async function listLookups(user, { limit, offset }) {
        const rows = [...state.lookups.values()]
            .filter((item) => user.role === 'admin' || Number(item.user_id) === Number(user.id))
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
        const items = rows.slice(offset, offset + limit).map(({ create_response, check_response, stop_response, ...item }) => ({
            ...item,
            username: state.users.get(item.user_id)?.username,
        }));
        return { items, total: rows.length };
    }

    async function countUserLookupsSince(userId, since) {
        return [...state.lookups.values()].filter((item) => Number(item.user_id) === Number(userId) && item.created_at >= since).length;
    }

    async function addAudit(event) {
        auditSequence += 1;
        state.auditEvents.push({
            action: event.action,
            actor_user_id: event.actorUserId || null,
            amount: event.amount || null,
            case_reference: event.caseReference || null,
            created_at: nowIso(),
            details_json: event.details ? JSON.stringify(event.details) : null,
            id: auditSequence,
            ip: event.ip || 'unknown',
            lookup_id: event.lookupId || null,
            outcome: event.outcome,
            purpose: event.purpose || null,
            service: event.service || null,
            user_agent: event.userAgent || 'unknown',
            username: event.actorUserId ? state.users.get(Number(event.actorUserId))?.username : null,
        });
    }

    async function listAudit({ limit, offset }) {
        const items = [...state.auditEvents].sort((a, b) => b.id - a.id);
        return { items: items.slice(offset, offset + limit).map((item) => ({ ...item })), total: items.length };
    }

    async function cleanup({ auditBefore, sessionNow }) {
        for (const [key, session] of state.sessions) {
            if (session.idle_expires_at <= sessionNow || session.absolute_expires_at <= sessionNow) state.sessions.delete(key);
        }
        state.auditEvents = state.auditEvents.filter((item) => item.created_at >= auditBefore);
    }

    return {
        addAudit, cleanup, close: async () => {}, countUserLookupsSince, createLookup, createSession,
        createUser, deleteSession, deleteUserSessions, getAuthorizedLookup, getLookupById, getSession,
        getUserById, getUserByUsername, listAudit, listLookups, listUsers, state, touchSession,
        updateLookup, updateSessionCsrf, updateUser,
    };
}

module.exports = { createMemoryDatabase };
