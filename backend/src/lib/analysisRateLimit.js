// Per-user hourly analysis limit helper (used on POST /company/create & PUT /company/update/:companyId).

export function getAnalysisLimitPerHour() {
    const parsed = Number(process.env.ANALYSIS_LIMIT_PER_HOUR);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 5;
}

export async function consumeAnalysisQuota({
    userId,
    limit = getAnalysisLimitPerHour(),
    windowSeconds = 3600,
    store,
}) {
    if (!store || typeof store.incrWithExpire !== "function") {
        throw new Error("A store implementing incrWithExpire(key, ttlSeconds) is required.");
    }
    const key = `ratelimit:analysis:1h:${userId}`;
    const { count, ttl } = await store.incrWithExpire(key, windowSeconds);
    const retryAfter = Math.max(1, Number(ttl) || windowSeconds);
    return {
        allowed: count <= limit,
        count,
        limit,
        remaining: Math.max(0, limit - count),
        retryAfter,
    };
}
