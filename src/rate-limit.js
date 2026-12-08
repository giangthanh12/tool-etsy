'use strict';

function createRateLimiter() {
    const buckets = new Map();

    function consume(key, limit, windowMs, now = Date.now()) {
        const cutoff = now - windowMs;
        const entries = (buckets.get(key) || []).filter((timestamp) => timestamp > cutoff);

        if (entries.length >= limit) {
            const retryAfterMs = Math.max(entries[0] + windowMs - now, 1_000);
            buckets.set(key, entries);
            return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
        }

        entries.push(now);
        buckets.set(key, entries);
        return { allowed: true, remaining: limit - entries.length };
    }

    function reset(key) {
        buckets.delete(key);
    }

    return { consume, reset };
}

module.exports = { createRateLimiter };
