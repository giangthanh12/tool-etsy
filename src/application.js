'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createRateLimiter } = require('./rate-limit');
const {
    hashPassword,
    hashToken,
    randomToken,
    safeAuditText,
    timingSafeEqualText,
    verifyPassword,
} = require('./security');
const { publicServices, ValidationError, validateLookupRequest } = require('./services');
const { UpstreamError } = require('./sslookup-client');
const QRCode = require('qrcode');
const { createChainClient } = require('./telegram/clients');
const { TX_HASH, TelegramDomainError, parseCreditAmount, validateSettings } = require('./telegram/domain');
const { getNetwork } = require('./telegram/networks');

const CONTENT_TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
};
const TERMINAL_STATUSES = new Set(['done', 'failed', 'canceled']);
const BALANCE_NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 21, useGrouping: false });
const LOOKUP_DETAIL_PATH = /^\/api\/lookups\/([0-9a-f-]+)$/i;
const LOOKUP_CANCEL_PATH = /^\/api\/lookups\/([0-9a-f-]+)\/cancel$/i;
const CUSTOMERS_PATH = '/api/admin/telegram/customers';
const CUSTOMER_PATH = /^\/api\/admin\/telegram\/customers\/([1-9]\d{0,19})(?:\/(status|credits))?$/;
const CREDIT_REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

class HttpError extends Error {
    constructor(statusCode, message, code = 'REQUEST_ERROR', options = {}) {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
        this.code = code;
        this.field = options.field || null;
        this.retryAfterSeconds = options.retryAfterSeconds || null;
    }
}

function parseCookies(request) {
    return String(request.headers.cookie || '').split(';').reduce((cookies, part) => {
        const separator = part.indexOf('=');
        if (separator < 0) return cookies;
        const key = part.slice(0, separator).trim();
        const value = part.slice(separator + 1).trim();
        if (key) cookies[key] = decodeURIComponent(value);
        return cookies;
    }, {});
}

function securityHeaders(contentType) {
    return {
        'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        'Content-Type': contentType,
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
    };
}

function sendJson(response, statusCode, body, extraHeaders = {}) {
    const payload = Buffer.from(JSON.stringify(body));
    response.writeHead(statusCode, {
        ...securityHeaders('application/json; charset=utf-8'),
        'Cache-Control': 'no-store',
        'Content-Length': payload.length,
        ...extraHeaders,
    });
    response.end(payload);
}

function sendText(response, statusCode, body, extraHeaders = {}) {
    const payload = Buffer.from(body);
    response.writeHead(statusCode, {
        ...securityHeaders('text/plain; charset=utf-8'),
        'Content-Length': payload.length,
        ...extraHeaders,
    });
    response.end(payload);
}

function redirect(response, location) {
    response.writeHead(302, {
        ...securityHeaders('text/plain; charset=utf-8'),
        'Cache-Control': 'no-store',
        Location: location,
    });
    response.end();
}

function readJson(request, maximumBytes = 32 * 1024) {
    return new Promise((resolve, reject) => {
        const contentType = String(request.headers['content-type'] || '').split(';')[0].trim();
        if (contentType !== 'application/json') {
            reject(new HttpError(415, 'Content-Type phải là application/json.', 'UNSUPPORTED_MEDIA_TYPE'));
            return;
        }

        let size = 0;
        const chunks = [];
        request.on('data', (chunk) => {
            size += chunk.length;
            if (size > maximumBytes) {
                reject(new HttpError(413, 'Nội dung yêu cầu quá lớn.', 'PAYLOAD_TOO_LARGE'));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (error) {
                reject(new HttpError(400, 'JSON không hợp lệ.', 'INVALID_JSON'));
            }
        });
        request.on('error', reject);
    });
}

function pagination(url) {
    const page = Math.max(Number.parseInt(url.searchParams.get('page') || '1', 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25, 1), 100);
    return { limit, offset: (page - 1) * limit, page };
}

function publicUser(user) {
    return { id: user.id, username: user.username, role: user.role };
}

function getClientIp(request, trustProxy) {
    if (trustProxy && request.headers['x-forwarded-for']) {
        return String(request.headers['x-forwarded-for']).split(',')[0].trim().slice(0, 64);
    }
    return String(request.socket.remoteAddress || 'unknown').slice(0, 64);
}

function getUserAgent(request) {
    return safeAuditText(request.headers['user-agent'] || 'unknown', 240);
}

function normalizeBalanceResponse(response) {
    const data = response?.data ?? response;
    const balance = Number.isFinite(data?.balance) ? BALANCE_NUMBER_FORMAT.format(data.balance) : data?.balance;
    if (response?.ok === false || data?.ok === false || typeof data?.active !== 'boolean'
        || typeof balance !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(balance)) {
        throw new UpstreamError('ssLOOKUP trả về số dư không hợp lệ.', { code: 'UPSTREAM_INVALID_RESPONSE' });
    }
    return { active: data.active, balance, checked_at: new Date().toISOString() };
}

function normalizeTask(data, expectedTaskId) {
    const payload = data?.data ?? data ?? {};
    const candidates = [
        payload && payload.task,
        ...(Array.isArray(payload && payload.tasks) ? payload.tasks : []),
        payload && (payload.task_id || payload.status) ? payload : null,
    ].filter(Boolean);
    const task = candidates.find((item) => item.task_id === expectedTaskId) || candidates[0] || payload || {};
    const status = String(task.status || payload.status || 'processing').toLowerCase();

    return {
        chargedAmount: task.charged_amount == null ? null : String(task.charged_amount),
        status: ['queued', 'processing', 'done', 'failed', 'canceled'].includes(status) ? status : 'processing',
    };
}

function normalizeCreateResponse(data) {
    data = data?.data ?? data ?? {};
    const firstTask = (Array.isArray(data.tasks) ? data.tasks[0] : data.task) ?? {};
    const taskId = firstTask.task_id || data.task_id;
    if (!taskId || typeof taskId !== 'string') {
        throw new UpstreamError('ssLOOKUP trả về dữ liệu tác vụ không hợp lệ.', { code: 'UPSTREAM_INVALID_RESPONSE' });
    }
    return {
        batchId: data.batch_id || null,
        orderId: data.order_id || null,
        reservedAmount: data.reserved_amount == null ? null : String(data.reserved_amount),
        status: String(firstTask.status || data.status || 'queued').toLowerCase(),
        taskId,
    };
}

function createApplication({ config, database, publicDirectory, sslookupClient, rateLimiter = createRateLimiter() }) {
    const lookupOperations = new Map();

    async function serializeLookupOperation(id, operation) {
        const previous = lookupOperations.get(id) || Promise.resolve();
        const current = previous.catch(() => {}).then(operation);
        lookupOperations.set(id, current);
        try {
            return await current;
        } finally {
            if (lookupOperations.get(id) === current) lookupOperations.delete(id);
        }
    }

    function auditContext(request) {
        return {
            ip: getClientIp(request, config.trustProxy),
            userAgent: getUserAgent(request),
        };
    }

    async function audit(request, event) {
        await database.addAudit({ ...event, ...auditContext(request) });
    }

    function setSessionCookie(response, token, expiresAt) {
        const cookie = [
            `tool_session=${encodeURIComponent(token)}`,
            'Path=/',
            'HttpOnly',
            'SameSite=Strict',
            `Expires=${new Date(expiresAt).toUTCString()}`,
        ];
        if (config.cookieSecure) cookie.push('Secure');
        response.setHeader('Set-Cookie', cookie.join('; '));
    }

    function clearSessionCookie(response) {
        const cookie = ['tool_session=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
        if (config.cookieSecure) cookie.push('Secure');
        response.setHeader('Set-Cookie', cookie.join('; '));
    }

    async function authenticate(request) {
        const rawToken = parseCookies(request).tool_session;
        if (!rawToken) return null;
        const tokenHash = hashToken(rawToken);
        const session = await database.getSession(tokenHash);
        if (!session || !session.active) return null;

        const now = Date.now();
        if (Date.parse(session.idle_expires_at) <= now || Date.parse(session.absolute_expires_at) <= now) {
            await database.deleteSession(tokenHash);
            return null;
        }

        const lastActivity = new Date(now).toISOString();
        const idleExpiresAt = new Date(Math.min(now + config.sessionIdleMs, Date.parse(session.absolute_expires_at))).toISOString();
        await database.touchSession(tokenHash, lastActivity, idleExpiresAt);
        return {
            csrfHash: session.csrf_hash,
            sessionTokenHash: tokenHash,
            user: { id: session.user_id, username: session.username, role: session.role },
        };
    }

    function requireAuth(auth) {
        if (!auth) throw new HttpError(401, 'Bạn cần đăng nhập.', 'AUTH_REQUIRED');
        return auth;
    }

    function requireAdmin(auth) {
        requireAuth(auth);
        if (auth.user.role !== 'admin') throw new HttpError(403, 'Bạn không có quyền thực hiện thao tác này.', 'FORBIDDEN');
    }

    function requireCsrf(request, auth) {
        requireAuth(auth);
        const csrfToken = request.headers['x-csrf-token'];
        if (typeof csrfToken !== 'string' || !csrfToken || !timingSafeEqualText(hashToken(csrfToken), auth.csrfHash)) {
            throw new HttpError(403, 'CSRF token không hợp lệ.', 'CSRF_INVALID');
        }
    }

    function enforceRate(key, limit, windowMs) {
        const result = rateLimiter.consume(key, limit, windowMs);
        if (!result.allowed) {
            throw new HttpError(429, 'Bạn đã thực hiện quá nhiều yêu cầu. Vui lòng thử lại sau.', 'RATE_LIMITED', {
                retryAfterSeconds: result.retryAfterSeconds,
            });
        }
    }

    async function serveFile(request, response, fileName, statusCode = 200) {
        const absolutePath = path.resolve(publicDirectory, fileName);
        const relativePath = path.relative(publicDirectory, absolutePath);
        if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
            sendText(response, 400, 'Bad Request');
            return;
        }

        let stats;
        try { stats = await fs.promises.stat(absolutePath); } catch (error) { stats = null; }
        if (!stats || !stats.isFile()) {
            sendText(response, 404, 'Not Found');
            return;
        }

        const contentType = CONTENT_TYPES[path.extname(absolutePath).toLowerCase()] || 'application/octet-stream';
        response.writeHead(statusCode, {
            ...securityHeaders(contentType),
            'Cache-Control': 'no-cache',
            'Content-Length': stats.size,
        });
        if (request.method === 'HEAD') {
            response.end();
            return;
        }
        fs.createReadStream(absolutePath).pipe(response);
    }

    async function routeApi(request, response, url, auth) {
        const pathname = url.pathname;

        if (request.method === 'POST' && pathname === '/api/auth/login') {
            const ip = getClientIp(request, config.trustProxy);
            enforceRate(`login:${ip}`, 5, 15 * 60 * 1000);
            const body = await readJson(request);
            const username = typeof body.username === 'string' ? body.username.trim() : '';
            const password = typeof body.password === 'string' ? body.password : '';
            const user = username ? await database.getUserByUsername(username) : null;
            const valid = user && user.active && await verifyPassword(password, user.password_hash);

            if (!valid) {
                await audit(request, { action: 'login_failed', outcome: 'denied' });
                throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng.', 'LOGIN_FAILED');
            }

            const rawToken = randomToken();
            const csrfToken = randomToken();
            const createdAt = new Date();
            const absoluteExpiresAt = new Date(createdAt.getTime() + config.sessionAbsoluteMs);
            await database.createSession({
                absoluteExpiresAt: absoluteExpiresAt.toISOString(),
                createdAt: createdAt.toISOString(),
                csrfHash: hashToken(csrfToken),
                idleExpiresAt: new Date(createdAt.getTime() + config.sessionIdleMs).toISOString(),
                ip,
                tokenHash: hashToken(rawToken),
                userAgent: getUserAgent(request),
                userId: user.id,
            });
            setSessionCookie(response, rawToken, absoluteExpiresAt);
            await audit(request, { action: 'login_success', actorUserId: user.id, outcome: 'success' });
            sendJson(response, 200, { csrf_token: csrfToken, user: publicUser(user) });
            return;
        }

        if (request.method === 'GET' && pathname === '/api/auth/me') {
            requireAuth(auth);
            const csrfToken = randomToken();
            await database.updateSessionCsrf(auth.sessionTokenHash, hashToken(csrfToken));
            sendJson(response, 200, { csrf_token: csrfToken, user: auth.user });
            return;
        }

        if (request.method === 'POST' && pathname === '/api/auth/logout') {
            requireCsrf(request, auth);
            await database.deleteSession(auth.sessionTokenHash);
            clearSessionCookie(response);
            await audit(request, { action: 'logout', actorUserId: auth.user.id, outcome: 'success' });
            sendJson(response, 200, { ok: true });
            return;
        }

        requireAuth(auth);

        if (request.method === 'GET' && pathname === '/api/lookup/services') {
            sendJson(response, 200, { services: publicServices() });
            return;
        }

        if (request.method === 'GET' && pathname === '/api/lookup/balance') {
            requireAdmin(auth);
            try {
                sendJson(response, 200, normalizeBalanceResponse(await sslookupClient.balance()));
            } catch (error) {
                if (!(error instanceof UpstreamError) || error.upstreamStatus !== 404) throw error;
                throw new UpstreamError('API số dư của ssLOOKUP hiện không truy cập được.', {
                    code: 'UPSTREAM_BALANCE_UNAVAILABLE', upstreamStatus: 404,
                });
            }
            return;
        }

        if (request.method === 'GET' && pathname === '/api/lookups') {
            const page = pagination(url);
            const result = await database.listLookups(auth.user, page);
            sendJson(response, 200, { ...result, page: page.page, limit: page.limit });
            return;
        }

        if (request.method === 'POST' && pathname === '/api/lookups') {
            requireCsrf(request, auth);
            enforceRate(`lookup-minute:${auth.user.id}`, config.lookupMinuteLimit, 60 * 1000);
            const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            if (await database.countUserLookupsSince(auth.user.id, dayAgo) >= config.lookupDailyLimit) {
                throw new HttpError(429, 'Bạn đã đạt giới hạn tra cứu trong ngày.', 'DAILY_LIMIT_REACHED');
            }

            const body = await readJson(request);
            const validated = validateLookupRequest(body);
            const auditBase = {
                actorUserId: auth.user.id,
                caseReference: validated.caseReference,
                purpose: validated.purpose,
                service: validated.service.id,
            };

            try {
                const balanceResponse = await sslookupClient.balance();
                const balance = balanceResponse && balanceResponse.data ? balanceResponse.data : balanceResponse;
                if (balance.active === false) throw new HttpError(503, 'Tài khoản ssLOOKUP đang bị vô hiệu hóa.', 'UPSTREAM_INACTIVE');
                if (Number.isFinite(Number(balance.balance)) && Number(balance.balance) < validated.service.estimatedCost) {
                    throw new HttpError(402, 'Số dư ssLOOKUP không đủ cho dịch vụ này.', 'INSUFFICIENT_BALANCE');
                }

                const createResponse = await sslookupClient.createTask(validated.service.id, validated.input);
                const upstream = normalizeCreateResponse(createResponse);
                const id = crypto.randomUUID();
                const lookup = await database.createLookup({
                    createResponse,
                    id,
                    purpose: validated.purpose,
                    caseReference: validated.caseReference,
                    reservedAmount: upstream.reservedAmount,
                    service: validated.service.id,
                    status: upstream.status,
                    upstreamBatchId: upstream.batchId,
                    upstreamOrderId: upstream.orderId,
                    upstreamTaskId: upstream.taskId,
                    userId: auth.user.id,
                });
                await audit(request, {
                    ...auditBase,
                    action: 'lookup_created',
                    amount: upstream.reservedAmount,
                    lookupId: lookup.id,
                    outcome: 'success',
                });
                sendJson(response, 201, {
                    lookup_id: lookup.id,
                    reserved_amount: lookup.reserved_amount,
                    status: lookup.status,
                });
            } catch (error) {
                await audit(request, {
                    ...auditBase,
                    action: 'lookup_create_failed',
                    outcome: error.code || 'failed',
                });
                throw error;
            }
            return;
        }

        const lookupMatch = pathname.match(LOOKUP_DETAIL_PATH);
        if (request.method === 'GET' && lookupMatch) {
            const lookup = await database.getAuthorizedLookup(lookupMatch[1], auth.user);
            if (!lookup) throw new HttpError(404, 'Không tìm thấy tác vụ.', 'LOOKUP_NOT_FOUND');
            let updated = lookup;
            if (!TERMINAL_STATUSES.has(lookup.status) || (lookup.status === 'done' && lookup.check_response == null)) {
                const checkResponse = await sslookupClient.checkTask(lookup.upstream_task_id);
                const task = normalizeTask(checkResponse, lookup.upstream_task_id);
                const becameTerminal = TERMINAL_STATUSES.has(task.status) && !lookup.terminal_audited;
                updated = await database.updateLookup(lookup.id, {
                    chargedAmount: task.chargedAmount,
                    checkResponse,
                    errorCode: task.status === 'failed' ? 'UPSTREAM_TASK_FAILED' : null,
                    status: task.status,
                    terminalAudited: becameTerminal ? true : undefined,
                });
                if (becameTerminal) {
                    await audit(request, {
                        action: 'lookup_completed',
                        actorUserId: auth.user.id,
                        amount: task.chargedAmount,
                        caseReference: lookup.case_reference,
                        lookupId: lookup.id,
                        outcome: task.status,
                        purpose: lookup.purpose,
                        service: lookup.service,
                    });
                }
            }
            const { create_response: createResponse, check_response: checkResponse, stop_response: stopResponse } = updated;
            if (TERMINAL_STATUSES.has(updated.status)) {
                await audit(request, {
                    action: 'lookup_result_viewed', actorUserId: auth.user.id, lookupId: lookup.id,
                    service: lookup.service, caseReference: lookup.case_reference, outcome: 'success',
                });
            }
            sendJson(response, 200, {
                charged_amount: updated.charged_amount,
                check_response: checkResponse,
                create_response: createResponse,
                created_at: updated.created_at,
                error: updated.status === 'failed' ? 'Tra cứu không thành công.' : null,
                lookup_id: updated.id,
                reserved_amount: updated.reserved_amount,
                result: stopResponse ?? checkResponse ?? createResponse,
                response_saved_at: updated.response_received_at,
                service: updated.service,
                status: updated.status,
                stop_response: stopResponse,
                updated_at: updated.updated_at,
            });
            return;
        }

        const cancelMatch = pathname.match(LOOKUP_CANCEL_PATH);
        if (request.method === 'POST' && cancelMatch) {
            requireCsrf(request, auth);
            const lookup = await database.getAuthorizedLookup(cancelMatch[1], auth.user);
            if (!lookup) throw new HttpError(404, 'Không tìm thấy tác vụ.', 'LOOKUP_NOT_FOUND');
            if (TERMINAL_STATUSES.has(lookup.status)) throw new HttpError(409, 'Tác vụ đã kết thúc.', 'LOOKUP_TERMINAL');
            const stopResponse = await sslookupClient.stopTask(lookup.upstream_task_id);
            await database.updateLookup(lookup.id, {
                status: 'canceled',
                stopResponse,
                terminalAudited: true,
            });
            await audit(request, {
                action: 'lookup_canceled', actorUserId: auth.user.id,
                caseReference: lookup.case_reference,
                lookupId: lookup.id, outcome: 'success', purpose: lookup.purpose, service: lookup.service,
            });
            sendJson(response, 200, { lookup_id: lookup.id, result: stopResponse, status: 'canceled' });
            return;
        }

        if (pathname === '/api/admin/users' && request.method === 'GET') {
            requireAdmin(auth);
            const page = pagination(url);
            const result = await database.listUsers(page);
            sendJson(response, 200, { ...result, page: page.page, limit: page.limit });
            return;
        }

        if (pathname.startsWith('/api/admin/telegram/')) {
            requireAdmin(auth);
            if (!database.telegram) throw new HttpError(503, 'Chưa có kho dữ liệu Telegram.', 'TELEGRAM_UNAVAILABLE');
            if (request.method === 'GET' && pathname === CUSTOMERS_PATH) {
                const query = (url.searchParams.get('q') ?? '').trim().replace(/^@/, '');
                const status = url.searchParams.get('status') ?? 'all';
                const page = pagination(url);
                if (query.length > 160 || !Number.isSafeInteger(page.offset) || !['all', 'active', 'inactive'].includes(status)) {
                    throw new TelegramDomainError('Bộ lọc khách hàng không hợp lệ.', 422, 'errors.customerFilter');
                }
                const result = await database.telegram.listCustomers({ ...page, query, status });
                sendJson(response, 200, { ...result, page: page.page, limit: page.limit });
                return;
            }
            const customerMatch = pathname.match(CUSTOMER_PATH);
            if (customerMatch && BigInt(customerMatch[1]) <= 18446744073709551615n) {
                const [, id, action] = customerMatch;
                if (request.method === 'GET' && !action) {
                    sendJson(response, 200, await database.telegram.customerDetails(id));
                    return;
                }
                const actor = { ...auditContext(request), actorUserId: auth.user.id };
                if (request.method === 'PATCH' && action === 'status') {
                    requireCsrf(request, auth);
                    const { status } = (await readJson(request)) ?? {};
                    if (!['active', 'inactive'].includes(status)) throw new TelegramDomainError('Trạng thái khách hàng không hợp lệ.', 422, 'errors.customerStatus');
                    const customer = await database.telegram.setCustomerStatus(id, status, actor);
                    sendJson(response, 200, { customer });
                    return;
                }
                if (request.method === 'POST' && action === 'credits') {
                    requireCsrf(request, auth);
                    const { amount, reason, requestId } = (await readJson(request)) ?? {};
                    const units = parseCreditAmount(amount);
                    const note = typeof reason === 'string' && reason.trim().length <= 240 ? safeAuditText(reason, 240) : '';
                    if (!note) throw new TelegramDomainError('Nhập lý do cộng số dư, tối đa 240 ký tự.', 422, 'errors.creditReason');
                    if (typeof requestId !== 'string' || !CREDIT_REQUEST_ID.test(requestId)) {
                        throw new TelegramDomainError('Mã yêu cầu cộng số dư không hợp lệ.', 422, 'errors.creditRequest');
                    }
                    const result = await database.telegram.addCustomerCredit(id, { units, reason: note, requestId: requestId.toLowerCase() }, actor);
                    sendJson(response, result.replayed ? 200 : 201, result);
                    return;
                }
            }
            if (request.method === 'GET' && pathname === '/api/admin/telegram/settings') {
                sendJson(response, 200, await database.telegram.settings());
                return;
            }
            const qrRoute = pathname.match(/^\/api\/admin\/telegram\/networks\/(\d+)\/qr$/);
            if (request.method === 'GET' && qrRoute) {
                const { networks } = await database.telegram.settings();
                const destination = networks.find((network) => network.chainId === Number(qrRoute[1]));
                if (!destination?.recipient) throw new HttpError(404, 'Chưa cấu hình địa chỉ nhận cho mạng này.', 'WALLET_NOT_CONFIGURED');
                const png = await QRCode.toBuffer(destination.recipient, { width: 240, margin: 3 });
                response.writeHead(200, { ...securityHeaders('image/png'), 'Content-Length': png.length, 'Cache-Control': 'no-store' });
                response.end(png);
                return;
            }
            if (request.method === 'PUT' && pathname === '/api/admin/telegram/settings') {
                requireCsrf(request, auth);
                const settings = validateSettings(await readJson(request));
                const previous = settings.networks.some((entry) => entry.enabled)
                    ? (await database.telegram.settings()).networks : [];
                for (const network of settings.networks) {
                    if (!network.enabled || previous.some((entry) => (
                        entry.chainId === network.chainId && entry.enabled && entry.recipient === network.recipient
                    ))) continue;
                    const apiKey = config.telegram?.etherscanKey;
                    if (!apiKey) throw new TelegramDomainError('Khai báo ETHERSCAN_API_KEY trước khi bật nạp.', 422, 'errors.networkKey');
                    const client = createChainClient({ chainId: network.chainId, apiKey });
                    let supported;
                    try { supported = await client.tokenIsSupported(); }
                    catch {
                        throw new HttpError(503, 'Không xác minh được USDT trên ' + network.name + '. Kiểm tra quyền truy cập của API key.', 'PAYMENT_NETWORK_UNAVAILABLE');
                    }
                    if (!supported) throw new TelegramDomainError('Hợp đồng USDT không khớp độ chính xác trên ' + network.name + '.', 422, 'errors.tokenPrecision', { network: network.name });
                }
                const saved = await database.telegram.updateSettings(settings);
                await audit(request, { action: 'telegram_settings_updated', actorUserId: auth.user.id, outcome: 'success' });
                sendJson(response, 200, saved);
                return;
            }
            if (request.method === 'GET' && pathname === '/api/admin/telegram/reconciliation') {
                sendJson(response, 200, await database.telegram.listReconciliation());
                return;
            }
            if (request.method === 'GET' && pathname === '/api/admin/telegram/deposits') {
                const page = pagination(url);
                const status = url.searchParams.get('status') || 'all';
                if (!['all', 'pending', 'paid', 'expired'].includes(status)) {
                    throw new TelegramDomainError('Trạng thái giao dịch không hợp lệ.', 422, 'errors.transactionStatus');
                }
                const selectedChain = url.searchParams.get('chain');
                const network = selectedChain ? getNetwork(selectedChain) : null;
                if (selectedChain && !network) throw new TelegramDomainError('Mạng nạp không hợp lệ.', 422, 'errors.invalidNetwork');
                const result = await database.telegram.listDeposits({ ...page, status, chainId: network?.chainId });
                sendJson(response, 200, { ...result, page: page.page, limit: page.limit });
                return;
            }
            const reconcile = pathname.match(/^\/api\/admin\/telegram\/deposits\/([a-f0-9-]{36})\/reconcile$/);
            if (request.method === 'POST' && reconcile) {
                requireCsrf(request, auth);
                const { chainId, txHash, logIndex } = (await readJson(request)) ?? {};
                if (!Number.isInteger(chainId) || !getNetwork(chainId) || typeof txHash !== 'string' || !TX_HASH.test(txHash)
                    || !Number.isInteger(logIndex) || logIndex < 0 || logIndex > 0xffffffff) {
                    throw new TelegramDomainError('Mạng nạp, TxID hoặc log index không hợp lệ.', 422, 'errors.invalidTransfer');
                }
                await database.telegram.reconcile(reconcile[1], chainId, txHash.toLowerCase(), logIndex, auth.user.id);
                await audit(request, {
                    action: 'telegram_deposit_reconciled', actorUserId: auth.user.id,
                    outcome: 'success', details: { depositId: reconcile[1], chainId, txHash, logIndex },
                });
                sendJson(response, 200, { ok: true });
                return;
            }
        }

        if (pathname === '/api/admin/users' && request.method === 'POST') {
            requireAdmin(auth);
            requireCsrf(request, auth);
            const body = await readJson(request);
            const username = typeof body.username === 'string' ? body.username.trim() : '';
            if (!/^[A-Za-z0-9._-]{3,64}$/.test(username)) throw new HttpError(422, 'Tên đăng nhập không hợp lệ.', 'INVALID_USERNAME');
            if (!['admin', 'operator'].includes(body.role)) throw new HttpError(422, 'Vai trò không hợp lệ.', 'INVALID_ROLE');
            if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 256) throw new HttpError(422, 'Mật khẩu cần từ 12 đến 256 ký tự.', 'INVALID_PASSWORD');
            if (await database.getUserByUsername(username)) throw new HttpError(409, 'Tên đăng nhập đã tồn tại.', 'USERNAME_EXISTS');
            const user = await database.createUser({ username, passwordHash: await hashPassword(body.password), role: body.role });
            await audit(request, { action: 'user_created', actorUserId: auth.user.id, outcome: 'success', details: { role: user.role, user_id: user.id } });
            sendJson(response, 201, { user: publicUser(user) });
            return;
        }

        const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
        if (request.method === 'PATCH' && userMatch) {
            requireAdmin(auth);
            requireCsrf(request, auth);
            const targetId = Number(userMatch[1]);
            const target = await database.getUserById(targetId);
            if (!target) throw new HttpError(404, 'Không tìm thấy người dùng.', 'USER_NOT_FOUND');
            const body = await readJson(request);
            if (body.role !== undefined && !['admin', 'operator'].includes(body.role)) throw new HttpError(422, 'Vai trò không hợp lệ.', 'INVALID_ROLE');
            if (body.active !== undefined && typeof body.active !== 'boolean') throw new HttpError(422, 'Trạng thái tài khoản không hợp lệ.', 'INVALID_ACTIVE');
            if (body.password !== undefined && (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 256)) throw new HttpError(422, 'Mật khẩu cần từ 12 đến 256 ký tự.', 'INVALID_PASSWORD');
            if (targetId === auth.user.id && body.active === false) throw new HttpError(409, 'Bạn không thể vô hiệu hóa chính mình.', 'SELF_DEACTIVATE');
            const changes = {
                active: body.active,
                passwordHash: body.password ? await hashPassword(body.password) : undefined,
                role: body.role,
            };
            const user = await database.updateUser(targetId, changes);
            if (body.active === false || body.password) await database.deleteUserSessions(targetId);
            await audit(request, { action: 'user_updated', actorUserId: auth.user.id, outcome: 'success', details: { role: user.role, active: Boolean(user.active), user_id: user.id } });
            sendJson(response, 200, { user: publicUser(user) });
            return;
        }

        if (pathname === '/api/admin/audit' && request.method === 'GET') {
            requireAdmin(auth);
            const page = pagination(url);
            const result = await database.listAudit(page);
            const items = result.items.map((item) => ({
                ...item,
                details: item.details_json ? JSON.parse(item.details_json) : null,
                details_json: undefined,
            }));
            sendJson(response, 200, { items, total: result.total, page: page.page, limit: page.limit });
            return;
        }

        throw new HttpError(404, 'Không tìm thấy API.', 'NOT_FOUND');
    }

    async function handler(request, response) {
        const url = new URL(request.url, 'http://localhost');

        try {
            const auth = await authenticate(request);
            if (url.pathname.startsWith('/api/')) {
                const lookupOperation = (request.method === 'GET' && url.pathname.match(LOOKUP_DETAIL_PATH))
                    || (request.method === 'POST' && url.pathname.match(LOOKUP_CANCEL_PATH));
                if (lookupOperation && auth) {
                    await serializeLookupOperation(lookupOperation[1].toLowerCase(), () => routeApi(request, response, url, auth));
                } else {
                    await routeApi(request, response, url, auth);
                }
                return;
            }

            if (!['GET', 'HEAD'].includes(request.method)) {
                sendText(response, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
                return;
            }

            if (url.pathname === '/login') {
                if (auth) redirect(response, '/');
                else await serveFile(request, response, 'login.html');
                return;
            }

            if (url.pathname.endsWith('.html')) {
                redirect(response, url.pathname === '/login.html' ? '/login' : '/');
                return;
            }

            const adminPage = ['/admin', '/transactions', '/customers'].includes(url.pathname);
            if (url.pathname === '/' || url.pathname === '/ssn-lookup' || adminPage) {
                if (!auth) {
                    redirect(response, '/login');
                    return;
                }
                if (adminPage && auth.user.role !== 'admin') {
                    await serveFile(request, response, 'forbidden.html', 403);
                    return;
                }
                const fileName = url.pathname === '/' ? 'index.html' : `${url.pathname.slice(1)}.html`;
                await serveFile(request, response, fileName);
                return;
            }

            const staticName = url.pathname.replace(/^\/+/, '');
            await serveFile(request, response, staticName);
        } catch (error) {
            if (response.headersSent) {
                response.destroy();
                return;
            }
            const statusCode = error.statusCode || 500;
            const safeMessage = statusCode >= 500 && !(error instanceof UpstreamError) && !(error instanceof HttpError)
                ? 'Đã xảy ra lỗi máy chủ.'
                : error.message;
            const headers = error.retryAfterSeconds ? { 'Retry-After': String(error.retryAfterSeconds) } : {};
            sendJson(response, statusCode, {
                error: {
                    code: error.code || 'INTERNAL_ERROR',
                    field: error.field || null,
                    message: safeMessage,
                    message_key: error.messageKey,
                    message_params: error.messageParams,
                },
            }, headers);
        }
    }

    const cleanupTimer = setInterval(() => {
        const auditBefore = new Date(Date.now() - config.auditRetentionDays * 24 * 60 * 60 * 1000).toISOString();
        database.cleanup({ auditBefore, sessionNow: new Date().toISOString() }).catch(() => {});
    }, 60 * 60 * 1000);
    cleanupTimer.unref();

    database.cleanup({
        auditBefore: new Date(Date.now() - config.auditRetentionDays * 24 * 60 * 60 * 1000).toISOString(),
        sessionNow: new Date().toISOString(),
    }).catch(() => {});

    return {
        dispose: () => clearInterval(cleanupTimer),
        handler,
    };
}

module.exports = {
    HttpError,
    createApplication,
    normalizeCreateResponse,
    normalizeTask,
    readJson,
};
