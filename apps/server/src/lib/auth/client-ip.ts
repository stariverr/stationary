import type { BetterAuthOptions } from "better-auth";

type IpAddressOptions = NonNullable<NonNullable<BetterAuthOptions["advanced"]>["ipAddress"]>;

/**
 * better-auth's client IP settings. Only `header`, which the edge proxy overwrites with the real client IP,
 * is trusted. Without one no IP is tracked: better-auth would otherwise read the client-controlled
 * x-forwarded-for, or put every caller into one shared rate-limit bucket, so the per-IP limits are off instead.
 */
export function clientIpOptions(header: string | undefined): IpAddressOptions {
    return header ? { ipAddressHeaders: [header] } : { ipAddressHeaders: [], disableIpTracking: true };
}
