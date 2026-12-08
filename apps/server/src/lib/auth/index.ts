import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin, type HookEndpointContext } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, emailOTP, captcha } from "better-auth/plugins";
import { createAuthMiddleware, getIP } from "better-auth/api";
import { db } from "@/global/db";
import * as schema from "@/db/schema";
import { env } from "@/global/env";
import { kv } from "@/global/kv";
import { Resend } from "resend";
import { clientIpOptions } from "./client-ip";
import { enforceOtpRateLimits } from "./otp-rate-limit";
import { emailDeliveryPlugin, markEmailSendFailed } from "./email-delivery";

const resend = new Resend(env.RESEND_API_KEY);

const captchaSecretKey = env.TURNSTILE_ENABLED ? env.TURNSTILE_SECRET_KEY : undefined;
if (!captchaSecretKey) {
    console.warn("[Auth] Turnstile captcha is off: TURNSTILE_SECRET_KEY is unset or TURNSTILE_ENABLED=false");
}

/** Social sign-in providers whose credentials are both configured; the others are not registered at all. */
const socialProviders = {
    ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
        ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }
        : {}),
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {}),
};

export function isSocialProviderConfigured(provider: string): boolean {
    return Object.hasOwn(socialProviders, provider);
}

export const configuredSocialProviders = Object.keys(socialProviders);

const emailRateLimitPlugin = (): BetterAuthPlugin => ({
    id: "email-rate-limit",
    hooks: {
        before: [
            {
                matcher(context: HookEndpointContext) {
                    return context.path === "/email-otp/send-verification-otp" || context.path === "/email-otp/request-password-reset";
                },
                handler: createAuthMiddleware(async (ctx) => {
                    const email = ctx.body?.email;
                    if (typeof email !== "string" || !email) {
                        return; // Let Better Auth validate email presence/format
                    }
                    await enforceOtpRateLimits(email, ctx.request ? getIP(ctx.request, ctx.context.options) : null);
                }),
            },
        ],
    },
});

export const auth: ReturnType<typeof betterAuth<BetterAuthOptions>> = betterAuth<BetterAuthOptions>({
    secret: env.AUTH_SECRET,
    database: drizzleAdapter(db, {
        provider: "pg",
        schema: {
            user: schema.BetterUser,
            session: schema.BetterSession,
            account: schema.BetterAccount,
            verification: schema.BetterVerification,
        },
    }),
    advanced: {
        ipAddress: clientIpOptions(env.CLIENT_IP_HEADER),
    },
    rateLimit: {
        customStorage: {
            consume: async (key, rule) => {
                const res = await kv.consumeFixedWindow(`auth:rate-limit:${key}`, rule.max, rule.window);
                return {
                    allowed: res.allowed,
                    retryAfter: res.allowed ? null : res.retryAfter,
                };
            },
        },
    },
    emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
        minPasswordLength: 8,
        maxPasswordLength: 20,
    },
    emailVerification: {
        sendOnSignUp: true,
        autoSignInAfterVerification: true,
    },
    plugins: [
        bearer(),
        emailOTP({
            overrideDefaultEmailVerification: true,
            sendVerificationOTP: async ({ email, otp, type }, request) => {
                let subject = "Stationary - Verification Code";
                let html = `
                    <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #e5e7eb; rounded: 12px;">
                        <h2 style="color: #10b981; font-weight: bold; margin-bottom: 16px;">Stationary</h2>
                        <p style="font-size: 16px; color: #374151;">Hello,</p>
                        <p style="font-size: 16px; color: #374151; line-height: 1.5;">
                            ${
                                type === "forget-password"
                                    ? "You requested to reset your password. Please use the following code to reset it:"
                                    : "Thank you for registering. Please use the following verification code to verify your email address:"
                            }
                        </p>
                        <div style="font-size: 24px; font-weight: bold; letter-spacing: 4px; text-align: center; margin: 24px 0; color: #111827; padding: 12px; background: #f9fafb; border-radius: 8px;">
                            ${otp}
                        </div>
                        <p style="font-size: 14px; color: #6b7280;">This code is valid for 5 minutes. If you did not make this request, you can safely ignore this email.</p>
                    </div>
                `;

                if (type === "forget-password") {
                    subject = "Stationary - Reset Password Code";
                } else if (type === "email-verification") {
                    subject = "Stationary - Email Verification Code";
                }

                // Better Auth swallows what this callback throws, so a failure is recorded for emailDeliveryPlugin to report.
                try {
                    const { data, error } = await resend.emails.send({
                        from: `Stationary <${env.RESEND_EMAIL_SENDER}>`,
                        to: email,
                        subject: subject,
                        html: html,
                    });
                    if (error) {
                        console.error(`[Resend] Failed to send OTP (${type}) to ${email}:`, error);
                        await markEmailSendFailed();
                        return;
                    }
                    console.log(`[Resend] Successfully sent OTP (${type}) to ${email}, id: ${data?.id}`);
                } catch (error) {
                    console.error(`[Resend] Failed to send OTP (${type}) to ${email}:`, error);
                    await markEmailSendFailed();
                }
            },
        }),
        ...(captchaSecretKey
            ? [
                  captcha({
                      provider: "cloudflare-turnstile",
                      secretKey: captchaSecretKey,
                      endpoints: ["/sign-up/email", "/sign-in/email", "/email-otp/request-password-reset"],
                  }),
              ]
            : []),
        emailRateLimitPlugin(),
        emailDeliveryPlugin(),
    ],
    trustedOrigins: env.TRUSTED_ORIGINS,
    socialProviders,
    user: {
        additionalFields: {
            externalId: {
                type: "string",
                required: false,
            },
        },
    },
});
