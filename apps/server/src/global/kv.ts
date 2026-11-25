import { createClient } from "redis";
import { env } from "./env";

/** The process's one Redis connection. node-redis reconnects on its own; call `connect` once at startup. */
const client = createClient({ url: env.REDIS_URL, pingInterval: 50_000 });
client.on("error", (err) => console.error("[Redis] Client error:", err));

const FIXED_WINDOW_SCRIPT = `local current = redis.call('get', KEYS[1])
if current and tonumber(current) >= tonumber(ARGV[1]) then
    local retryAfter = math.ceil(redis.call('pttl', KEYS[1]) / 1000)
    if retryAfter < 0 then retryAfter = 0 end
    return {0, retryAfter}
end
if current then
    redis.call('incr', KEYS[1])
else
    redis.call('set', KEYS[1], 1, 'EX', ARGV[2])
end
return {1, 0}`;

export const kv = {
    async connect(): Promise<void> {
        await client.connect();
    },

    async close(): Promise<void> {
        if (client.isOpen) await client.close();
    },

    get(key: string): Promise<string | null> {
        return client.get(key);
    },

    async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
        await client.set(key, value, options?.expirationTtl ? { expiration: { type: "EX", value: options.expirationTtl } } : undefined);
    },

    /** Counts one hit against a fixed window of `ttl` seconds that allows `limit` hits. */
    async consumeFixedWindow(key: string, limit: number, ttl: number): Promise<{ allowed: boolean; retryAfter: number }> {
        const [allowed, retryAfter] = (await client.eval(FIXED_WINDOW_SCRIPT, {
            keys: [key],
            arguments: [String(limit), String(ttl)],
        })) as [number, number];
        return { allowed: allowed === 1, retryAfter };
    },

    /** Runs a Lua script atomically; used by coordination primitives that need several keys at once. */
    evalScript(script: string, keys: string[], args: string[]): Promise<unknown> {
        return client.eval(script, { keys, arguments: args });
    },

    async ping(): Promise<boolean> {
        return (await client.ping()) === "PONG";
    },
};
