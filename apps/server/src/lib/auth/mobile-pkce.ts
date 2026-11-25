import { createHash } from "node:crypto";
import { constantTimeEqual, generateRandomString } from "better-auth/crypto";
import * as v from "valibot";
import { auth } from "./index";

/**
 * PKCE handoff of a mobile social sign-in (RFC 7636, S256 only). The app sends a code challenge when it opens the
 * sign-in, the callback hands it a one-time code over the custom scheme, and only the holder of the matching code
 * verifier can exchange that code for the session token.
 */

/** base64url(SHA-256(verifier)): always 43 characters. */
export const CodeChallengeSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{43}$/, "Invalid code_challenge"));

/** 43–128 unreserved characters. */
export const CodeVerifierSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9._~-]{43,128}$/, "Invalid code_verifier"));

const CODE_TTL_MS = 60 * 1000;
const identifier = (code: string) => `mobile-auth-code:${code}`;

export function matchesCodeChallenge(verifier: string, challenge: string): boolean {
    return constantTimeEqual(createHash("sha256").update(verifier).digest("base64url"), challenge);
}

/** Stores the session token behind a new one-time code bound to the challenge, valid for 60 seconds. */
export async function issueMobileAuthCode(sessionToken: string, challenge: string): Promise<string> {
    const code = generateRandomString(43, "a-z", "A-Z", "0-9");
    const ctx = await auth.$context;
    await ctx.internalAdapter.createVerificationValue({
        identifier: identifier(code),
        value: JSON.stringify({ sessionToken, challenge }),
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
    });
    return code;
}

/** Consumes the code, whatever the outcome, and returns its session token if the verifier matches. */
export async function redeemMobileAuthCode(code: string, verifier: string): Promise<string | null> {
    const ctx = await auth.$context;
    // Deletes the record before checking anything; an expired record comes back as null.
    const record = await ctx.internalAdapter.consumeVerificationValue(identifier(code));
    if (!record) return null;
    const { sessionToken, challenge } = JSON.parse(record.value) as { sessionToken: string; challenge: string };
    return matchesCodeChallenge(verifier, challenge) ? sessionToken : null;
}
