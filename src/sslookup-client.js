'use strict';

class UpstreamError extends Error {
    constructor(message, options = {}) {
        super(message);
        this.name = 'UpstreamError';
        this.statusCode = options.statusCode || 502;
        this.upstreamStatus = options.upstreamStatus || null;
        this.code = options.code || 'UPSTREAM_ERROR';
    }
}

function safeUpstreamMessage(status) {
    if (status === 401 || status === 403) return 'Thông tin xác thực ssLOOKUP không hợp lệ.';
    if (status === 402) return 'Tài khoản ssLOOKUP không đủ số dư.';
    if (status === 422) return 'ssLOOKUP từ chối dữ liệu tra cứu.';
    if (status === 429) return 'ssLOOKUP đang giới hạn tần suất. Vui lòng thử lại sau.';
    if (status >= 500) return 'ssLOOKUP đang tạm thời gián đoạn.';
    return 'Không thể xử lý yêu cầu với ssLOOKUP.';
}

function createSslookupClient(config, fetchImpl = globalThis.fetch) {
    if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');

    async function request(pathname, options = {}) {
        if (!config.sslookupApiKey) {
            throw new UpstreamError('SSLOOKUP_API_KEY chưa được cấu hình.', {
                code: 'UPSTREAM_NOT_CONFIGURED',
                statusCode: 503,
            });
        }

        const attempts = options.retry ? 2 : 1;
        let lastError;

        for (let attempt = 0; attempt < attempts; attempt += 1) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), config.upstreamTimeoutMs);

            try {
                const response = await fetchImpl(`${config.sslookupBaseUrl}${pathname}`, {
                    body: options.body === undefined ? undefined : JSON.stringify(options.body),
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'x-api-key': config.sslookupApiKey,
                    },
                    method: options.method || 'GET',
                    redirect: 'error',
                    signal: controller.signal,
                });

                const text = await response.text();
                let data = {};
                if (text) {
                    try { data = JSON.parse(text); } catch (error) {
                        if (response.ok) throw new UpstreamError('ssLOOKUP trả về dữ liệu không hợp lệ.', { code: 'UPSTREAM_INVALID_RESPONSE' });
                    }
                }

                if (!response.ok) {
                    const upstreamError = new UpstreamError(safeUpstreamMessage(response.status), {
                        code: `UPSTREAM_${response.status}`,
                        statusCode: response.status === 401 || response.status === 403 ? 502 : response.status,
                        upstreamStatus: response.status,
                    });
                    if (response.status >= 500 && attempt + 1 < attempts) {
                        lastError = upstreamError;
                        continue;
                    }
                    throw upstreamError;
                }

                return data;
            } catch (error) {
                if (error instanceof UpstreamError) throw error;
                lastError = new UpstreamError(
                    error && error.name === 'AbortError'
                        ? 'ssLOOKUP không phản hồi trong thời gian cho phép.'
                        : 'Không thể kết nối tới ssLOOKUP.',
                    { code: error && error.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NETWORK' },
                );
                if (attempt + 1 >= attempts) throw lastError;
            } finally {
                clearTimeout(timer);
            }
        }

        throw lastError;
    }

    return {
        balance: () => request('/v1/balance', { retry: true }),
        checkTask: (taskId) => request(`/v1/check_task?task_id=${encodeURIComponent(taskId)}`, { retry: true }),
        createTask: (taskType, input) => request('/v1/create_task', {
            body: { input, task_type: taskType },
            method: 'POST',
            retry: false,
        }),
        stopTask: (taskId) => request('/v1/stop_task', {
            body: { task_id: taskId },
            method: 'POST',
            retry: false,
        }),
    };
}

module.exports = { UpstreamError, createSslookupClient };
