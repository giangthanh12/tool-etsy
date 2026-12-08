'use strict';

const { NETWORKS } = require('./telegram/networks');

function positiveInteger(value, fallback) {
    const parsed = Number.parseInt(value || '', 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function booleanValue(value, fallback = false) {
    if (value === undefined || value === '') return fallback;
    return String(value).toLowerCase() === 'true';
}

function loadConfig(overrides = {}) {
    const environment = overrides.environment || process.env.NODE_ENV || 'development';
    const baseUrl = overrides.sslookupBaseUrl || process.env.SSLOOKUP_BASE_URL || 'https://sslookup.online';

    let parsedBaseUrl;
    try {
        parsedBaseUrl = new URL(baseUrl);
    } catch (error) {
        throw new Error('SSLOOKUP_BASE_URL must be a valid URL.');
    }
    if (environment === 'production' && parsedBaseUrl.protocol !== 'https:') {
        throw new Error('SSLOOKUP_BASE_URL must use HTTPS in production.');
    }

    const host = overrides.host || process.env.HOST || '127.0.0.1';
    const cookieSecure = overrides.cookieSecure ?? booleanValue(process.env.COOKIE_SECURE, environment === 'production');
    const allowDockerBind = overrides.allowDockerBind ?? booleanValue(process.env.ALLOW_DOCKER_BIND);
    const dockerBind = allowDockerBind && host === '0.0.0.0';
    if (environment === 'production' && !dockerBind && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
        throw new Error('Production must bind to localhost behind an HTTPS reverse proxy.');
    }
    if (environment === 'production' && !cookieSecure) {
        throw new Error('COOKIE_SECURE cannot be disabled in production.');
    }

    const mysqlDatabase = overrides.mysqlDatabase || process.env.MYSQL_DATABASE || 'tool_etsy';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(mysqlDatabase)) {
        throw new Error('MYSQL_DATABASE may only contain letters, numbers, underscores, and hyphens.');
    }
    const mysqlSsl = overrides.mysqlSsl ?? booleanValue(process.env.MYSQL_SSL, false);

    return {
        auditRetentionDays: positiveInteger(overrides.auditRetentionDays ?? process.env.AUDIT_RETENTION_DAYS, 90),
        cookieSecure,
        environment,
        host,
        lookupDailyLimit: positiveInteger(overrides.lookupDailyLimit ?? process.env.LOOKUP_RATE_PER_DAY, 100),
        lookupMinuteLimit: positiveInteger(overrides.lookupMinuteLimit ?? process.env.LOOKUP_RATE_PER_MINUTE, 5),
        mysql: {
            charset: 'utf8mb4',
            connectionLimit: positiveInteger(overrides.mysqlConnectionLimit ?? process.env.MYSQL_CONNECTION_LIMIT, 10),
            database: mysqlDatabase,
            host: overrides.mysqlHost || process.env.MYSQL_HOST || '127.0.0.1',
            password: overrides.mysqlPassword ?? process.env.MYSQL_PASSWORD ?? '',
            port: positiveInteger(overrides.mysqlPort ?? process.env.MYSQL_PORT, 3306),
            ssl: mysqlSsl ? {
                rejectUnauthorized: overrides.mysqlSslRejectUnauthorized
                    ?? booleanValue(process.env.MYSQL_SSL_REJECT_UNAUTHORIZED, true),
            } : undefined,
            timezone: 'Z',
            user: overrides.mysqlUser || process.env.MYSQL_USER || 'tool_etsy',
        },
        port: positiveInteger(overrides.port ?? process.env.PORT, 3000),
        sessionAbsoluteMs: positiveInteger(overrides.sessionAbsoluteHours ?? process.env.SESSION_ABSOLUTE_HOURS, 8) * 60 * 60 * 1000,
        sessionIdleMs: positiveInteger(overrides.sessionIdleMinutes ?? process.env.SESSION_IDLE_MINUTES, 15) * 60 * 1000,
        sslookupApiKey: overrides.sslookupApiKey ?? process.env.SSLOOKUP_API_KEY ?? '',
        sslookupBaseUrl: parsedBaseUrl.origin,
        telegram: {
            token: process.env.TELEGRAM_BOT_TOKEN || '',
            etherscanKey: process.env.ETHERSCAN_API_KEY || '',
            confirmations: Object.fromEntries(NETWORKS.map((network) => [
                network.chainId, positiveInteger(process.env[network.confirmationsEnv], network.confirmations),
            ])),
            allowedIds: new Set((process.env.TELEGRAM_ALLOWED_USER_IDS || '').split(',').map((id) => id.trim()).filter(Boolean)),
            allowPublic: booleanValue(process.env.TELEGRAM_ALLOW_PUBLIC, false),
        },
        trustProxy: overrides.trustProxy ?? booleanValue(process.env.TRUST_PROXY, false),
        upstreamTimeoutMs: positiveInteger(overrides.upstreamTimeoutMs, 20_000),
    };
}

module.exports = { loadConfig };
