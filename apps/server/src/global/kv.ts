import { RedisClient } from "bun";
import { env } from "./env";

/** The process's one Redis connection. Bun's RedisClient reconnects on its own; call `connect` once at startup. */
const client = new RedisClient(env.REDIS_URL);
let closing = false;
client.onclose = (err) => {
    if (!closing && err) console.error("[Redis] Client error:", err);
};

// Any counter found without an expiry gets the window's: one that lost it would otherwise deny every hit forever.
const FIXED_WINDOW_SCRIPT = `local count = redis.call('incr', KEYS[1])
if redis.call('pttl', KEYS[1]) < 0 then
    redis.call('expire', KEYS[1], ARGV[2])
end
if count > tonumber(ARGV[1]) then
    return {0, math.ceil(redis.call('pttl', KEYS[1]) / 1000)}
end
return {1, 0}`;

export const kv = {
    async connect(): Promise<void> {
        closing = false;
        await client.connect();
    },

    async close(): Promise<void> {
        closing = true;
        if (client.connected) client.close();
    },

    get(key: string): Promise<string | null> {
        return client.get(key);
    },

    async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
        if (options?.expirationTtl) {
            await client.set(key, value, "EX", options.expirationTtl);
        } else {
            await client.set(key, value);
        }
    },

    /** Counts one hit against a fixed window of `ttl` seconds that allows `limit` hits. */
    async consumeFixedWindow(key: string, limit: number, ttl: number): Promise<{ allowed: boolean; retryAfter: number }> {
        const [allowed, retryAfter] = (await client.eval(FIXED_WINDOW_SCRIPT, 1, key, String(limit), String(ttl))) as [number, number];
        return { allowed: allowed === 1, retryAfter };
    },

    /** Runs a Lua script atomically; used by coordination primitives that need several keys at once. */
    evalScript(script: string, keys: string[], args: string[]): Promise<unknown> {
        return client.eval(script, keys.length, ...keys, ...args);
    },

    async ping(): Promise<boolean> {
        return (await client.ping()) === "PONG";
    },
};
