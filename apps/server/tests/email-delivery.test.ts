import { describe, expect, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins";

import { EMAIL_SEND_FAILED, emailDeliveryPlugin, markEmailSendFailed } from "@/lib/auth/email-delivery";

/** An auth instance shaped like ours whose email callback succeeds or fails on demand. */
function createAuth() {
    const sender = { fails: false, sent: 0 };
    const auth = betterAuth({
        secret: "email-delivery-test-secret-0123456789",
        baseURL: "http://localhost:9400",
        database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
        emailAndPassword: { enabled: true, requireEmailVerification: true },
        emailVerification: { sendOnSignUp: true },
        plugins: [
            emailOTP({
                overrideDefaultEmailVerification: true,
                sendVerificationOTP: async () => {
                    if (sender.fails) {
                        await markEmailSendFailed();
                        return;
                    }
                    sender.sent++;
                },
            }),
            emailDeliveryPlugin(),
        ],
    });
    const post = (path: string, body: object) =>
        auth.handler(
            new Request(`http://localhost:9400/api/auth${path}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Origin: "http://localhost:9400" },
                body: JSON.stringify(body),
            }),
        );
    const signUp = (email: string) => post("/sign-up/email", { email, password: "password123", name: "dana" });
    return { sender, post, signUp };
}

const expectSendFailed = async (res: Response) => {
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: EMAIL_SEND_FAILED.code });
};

describe("emailDeliveryPlugin", () => {
    test("sign-up answers 503 when the verification email fails", async () => {
        const { sender, signUp } = createAuth();
        sender.fails = true;
        await expectSendFailed(await signUp("dana@example.com"));
    });

    test("sign-up answers 200 when the verification email goes out", async () => {
        const { sender, signUp } = createAuth();
        expect((await signUp("dana@example.com")).status).toBe(200);
        expect(sender.sent).toBe(1);
    });

    test("a code request answers 503 when its email fails", async () => {
        const { sender, post, signUp } = createAuth();
        await signUp("dana@example.com");
        sender.fails = true;
        await expectSendFailed(await post("/email-otp/send-verification-otp", { email: "dana@example.com", type: "email-verification" }));
        await expectSendFailed(await post("/email-otp/request-password-reset", { email: "dana@example.com" }));
    });

    test("a failure does not carry over to the next request", async () => {
        const { sender, post, signUp } = createAuth();
        await signUp("dana@example.com");
        sender.fails = true;
        await expectSendFailed(await post("/email-otp/request-password-reset", { email: "dana@example.com" }));
        sender.fails = false;
        expect((await post("/email-otp/request-password-reset", { email: "dana@example.com" })).status).toBe(200);
    });
});
