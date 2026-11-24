import { APIError } from "better-auth/api";
import { createHmac } from "crypto";
import { env } from "@/global/env";
import { kv } from "@/global/kv";

function tooManyRequests(message: string, code: string, retryAfter: number): APIError {
    const err = new APIError("TOO_MANY_REQUESTS", { message, code });
    err.headers = {
        "Retry-After": String(retryAfter),
        "X-Retry-After": String(retryAfter),
    };
    return err;
}

/**
 * Limits how often one email address, and one client IP when it is known, may request a verification code.
 * An unknown IP skips the per-IP limit rather than sharing one bucket with every other unknown caller.
 */
export async function enforceOtpRateLimits(email: string, ip: string | null): Promise<void> {
    const emailHash = createHmac("sha256", env.AUTH_SECRET).update(email.trim().toLowerCase()).digest("hex");

    // 1. Email 60s cooldown (1 / 60s)
    const cooldownRes = await kv.consumeFixedWindow(`rate-limit:email:cooldown:${emailHash}`, 1, 60);
    if (!cooldownRes.allowed) {
        throw tooManyRequests("Verification code requested too frequently. Please wait.", "OTP_COOLDOWN", cooldownRes.retryAfter);
    }

    // 2. Email daily limit (15 / 24h)
    const dailyRes = await kv.consumeFixedWindow(`rate-limit:email:daily:${emailHash}`, 15, 86400);
    if (!dailyRes.allowed) {
        throw tooManyRequests("Daily verification code limit exceeded. Please try again later.", "OTP_DAILY_LIMIT", dailyRes.retryAfter);
    }

    // 3. IP hourly limit (30 / 1h)
    if (!ip) return;
    const ipRes = await kv.consumeFixedWindow(`rate-limit:ip:hourly:${ip}`, 30, 3600);
    if (!ipRes.allowed) {
        throw tooManyRequests("IP address hourly limit exceeded. Please try again later.", "IP_HOURLY_LIMIT", ipRes.retryAfter);
    }
}
