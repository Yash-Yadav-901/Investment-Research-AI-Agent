import { createClient } from 'redis';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

export class InMemoryCache {
    constructor(maxSize = 1000) {
        this.store = new Map();
        this.maxSize = maxSize;
    }

    _pruneIfNeeded() {
        if (this.store.size < this.maxSize) return;
        const now = Date.now();
        for (const [k, item] of this.store.entries()) {
            if (item.expiry && now > item.expiry) {
                this.store.delete(k);
            }
        }
        while (this.store.size >= this.maxSize) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey === undefined) break;
            this.store.delete(oldestKey);
        }
    }

    async get(key) {
        const item = this.store.get(key);
        if (!item) return null;
        if (item.expiry && Date.now() > item.expiry) {
            this.store.delete(key);
            return null;
        }
        return item.value;
    }

    async set(key, value, options = {}) {
        if (!this.store.has(key)) {
            this._pruneIfNeeded();
        }
        let expiry = null;
        if (options && options.EX) {
            expiry = Date.now() + options.EX * 1000;
        }
        this.store.set(key, { value: String(value), expiry });
        return 'OK';
    }

    async del(key) {
        return this.store.delete(key) ? 1 : 0;
    }

    async incrWithExpire(key, ttlSeconds) {
        const now = Date.now();
        const existing = this.store.get(key);
        if (!existing || (existing.expiry && now > existing.expiry)) {
            this._pruneIfNeeded();
            const expiry = now + ttlSeconds * 1000;
            this.store.set(key, { value: "1", expiry });
            return { count: 1, ttl: ttlSeconds };
        }
        const nextCount = Number(existing.value || 0) + 1;
        existing.value = String(nextCount);
        const remainingSec = existing.expiry
            ? Math.max(1, Math.ceil((existing.expiry - now) / 1000))
            : ttlSeconds;
        return { count: nextCount, ttl: remainingSec };
    }
}

const memoryCache = new InMemoryCache(1000);
let activeClient = null;
let rawClient = null;
let isConnected = false;
let hasLoggedFailure = false;

if (process.env.REDIS_URL) {
    try {
        const client = createClient({
            url: process.env.REDIS_URL,
            socket: {
                connectTimeout: 5000,
                reconnectStrategy: (retries) => {
                    if (!hasLoggedFailure && retries >= 3) {
                        hasLoggedFailure = true;
                        console.warn('[Redis] Connection delayed; continuing background reconnect attempts (in-memory fallback active).');
                    }
                    return Math.min(Math.max(retries, 1) * 1000, 30000);
                }
            }
        });

        client.on('error', (err) => {
            if (!hasLoggedFailure) {
                console.warn(`[Redis] Connection warning: ${err.message || err}. Using in-memory fallback.`);
                hasLoggedFailure = true;
            }
        });

        client.on('connect', () => {
            isConnected = true;
            hasLoggedFailure = false;
            console.log('[Redis] Connected successfully.');
        });

        client.on('end', () => {
            isConnected = false;
        });

        rawClient = client;
        client.connect()
            .then(() => {
                activeClient = client;
                isConnected = true;
            })
            .catch((err) => {
                if (!hasLoggedFailure) {
                    hasLoggedFailure = true;
                    console.warn(`[Redis] Could not connect to remote instance (${err.code || err.message}). In-memory cache enabled.`);
                }
            });
    } catch (err) {
        console.warn('[Redis] Client initialization error, using in-memory cache:', err.message);
    }
} else {
    console.log('[Redis] No REDIS_URL provided. Running with in-memory cache.');
}

// Resilient wrapper providing get, set, del, incrWithExpire, isConnected, getStrict
const redisClient = {
    async get(key) {
        if (activeClient && isConnected) {
            try {
                return await activeClient.get(key);
            } catch (err) {
                console.warn('[Redis] get error, reading from in-memory fallback:', err.message);
                return await memoryCache.get(key);
            }
        }
        return await memoryCache.get(key);
    },

    async set(key, value, options) {
        if (activeClient && isConnected) {
            try {
                return await activeClient.set(key, value, options);
            } catch (err) {
                console.warn('[Redis] set error, storing in in-memory fallback:', err.message);
                return await memoryCache.set(key, value, options);
            }
        }
        return await memoryCache.set(key, value, options);
    },

    async del(key) {
        if (activeClient && isConnected) {
            try {
                return await activeClient.del(key);
            } catch (err) {
                console.warn('[Redis] del error, deleting from in-memory fallback:', err.message);
                return await memoryCache.del(key);
            }
        }
        return await memoryCache.del(key);
    },

    async incrWithExpire(key, ttlSeconds) {
        if (activeClient && isConnected) {
            try {
                const count = await activeClient.incr(key);
                if (count === 1) {
                    await activeClient.expire(key, ttlSeconds);
                }
                let ttl = await activeClient.ttl(key);
                if (ttl < 0) {
                    await activeClient.expire(key, ttlSeconds);
                    ttl = ttlSeconds;
                }
                return { count, ttl };
            } catch (err) {
                console.warn('[Redis] incr error, using in-memory fallback:', err.message);
                return await memoryCache.incrWithExpire(key, ttlSeconds);
            }
        }
        return await memoryCache.incrWithExpire(key, ttlSeconds);
    },

    isConnected() {
        return Boolean(activeClient && isConnected);
    },

    async getStrict(key) {
        if (!activeClient || !isConnected) {
            throw new Error("Redis is not connected");
        }
        return await activeClient.get(key);
    },

    async close() {
        if (rawClient) {
            try {
                if (typeof rawClient.destroy === "function") {
                    rawClient.destroy();
                } else if (typeof rawClient.disconnect === "function") {
                    await rawClient.disconnect();
                }
            } catch {}
            activeClient = null;
            rawClient = null;
            isConnected = false;
        }
    }
};

export { redisClient };
