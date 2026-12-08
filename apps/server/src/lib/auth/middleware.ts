import { Context, Next } from "hono";
import { auth } from "./index";
import { db } from "@/global/db";
import { User, ExternalApiToken } from "@/db/schema";
import { eq } from "drizzle-orm";
import { Code } from "@/lib/code";
import { error } from "@/lib/response";
import { ApiTokenService } from "@/features/auth/api-token";
import { ensureBusinessUser } from "@/features/auth/business-user";
import { findOwnedLibrary } from "@/features/library/access";

export type AuthEnv = {
    Variables: {
        user: typeof User.$inferSelect | null;
        authUser: typeof auth.$Infer.Session.user | null;
        session: typeof auth.$Infer.Session.session | null;
        apiToken: typeof ExternalApiToken.$inferSelect | null;
    };
};

/** Resolves a library the caller owns and its API token may reach; a miss stays a 404 so it never reveals that the library exists. */
export function ownedLibrary(c: Context<AuthEnv>, userId: string, libraryId: string) {
    return findOwnedLibrary(libraryId, {
        ownerId: userId,
        scopedLibraryId: c.get("apiToken")?.library_id,
    });
}

/**
 * Internal routes (`/api/internal`) take a better-auth session only: the web app's cookie, or the session token the
 * mobile apps send as `Authorization: Bearer <token>` (better-auth's bearer plugin). API tokens never reach them.
 */
export const requireAuth = async (c: Context<AuthEnv>, next: Next) => {
    const authHeader = c.req.header("Authorization");
    if (authHeader && !authHeader.startsWith("Bearer ")) {
        return c.json(error(Code.UNAUTHORIZED, "Invalid authorization format"), 401);
    }

    const sessionResult = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!sessionResult) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    const user = await ensureBusinessUser(sessionResult.user);
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "User profile not found"), 401);
    }

    c.set("user", user);
    c.set("authUser", sessionResult.user);
    c.set("session", sessionResult.session);
    c.set("apiToken", null);
    return next();
};

/** The public API (`/api/v1`) is reached with an API token only, so a browser session can never call it. */
export const requireApiToken = async (c: Context<AuthEnv>, next: Next) => {
    const authHeader = c.req.header("Authorization");
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : null;
    const apiToken = bearerToken ? await ApiTokenService.verifyToken(bearerToken) : null;
    if (!apiToken) {
        return c.json(error(Code.UNAUTHORIZED, "A valid API token is required"), 401);
    }

    const [user] = await db.select().from(User).where(eq(User.id, apiToken.owner_id)).limit(1);
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "User profile not found"), 401);
    }

    c.set("user", user);
    c.set("authUser", null);
    c.set("session", null);
    c.set("apiToken", apiToken);
    return next();
};
