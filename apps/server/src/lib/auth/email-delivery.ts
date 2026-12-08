import { defineRequestState } from "@better-auth/core/context";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

/** Whether an email that the current auth request had to send failed to go out. */
const emailSendFailed = defineRequestState(() => false);

/** Records that the current auth request could not send its email. Call it from an email callback. */
export const markEmailSendFailed = () => emailSendFailed.set(true);

export const EMAIL_SEND_FAILED = {
    code: "EMAIL_SEND_FAILED",
    message: "The email could not be sent. Try again later.",
};

/**
 * Better Auth awaits its email callbacks but swallows what they throw, so a sign-up or code request
 * whose email never went out would still answer 200. This answers such a request with a 503 instead.
 */
export const emailDeliveryPlugin = (): BetterAuthPlugin => ({
    id: "email-delivery",
    hooks: {
        after: [
            {
                matcher: () => true,
                handler: createAuthMiddleware(async () => {
                    if (await emailSendFailed.get()) {
                        throw APIError.from("SERVICE_UNAVAILABLE", EMAIL_SEND_FAILED);
                    }
                }),
            },
        ],
    },
});
