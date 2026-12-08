import { eq, inArray } from "drizzle-orm";
import { BetterSession, BetterUser, User } from "@/db/schema";
import { db } from "@/global/db";

/**
 * Signs a test's business user in: creates the better-auth account its `auth_id` names and a session, and returns the
 * session token to send as `Authorization: Bearer <token>`, the way the mobile apps reach `/api/internal`.
 * better-auth's columns are `Date`, so this is one of the places `Date` stays.
 */
export async function sessionToken(userId: string) {
    const [user] = await db.select({ authId: User.auth_id, name: User.name }).from(User).where(eq(User.id, userId));
    if (!user) throw new Error(`User ${userId} does not exist`);

    const now = new Date();
    await db
        .insert(BetterUser)
        .values({
            id: user.authId,
            name: user.name,
            email: `${user.authId}@example.com`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
        })
        .onConflictDoNothing();
    const token = crypto.randomUUID();
    await db.insert(BetterSession).values({
        id: crypto.randomUUID(),
        token,
        userId: user.authId,
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
    });
    return token;
}

/** Removes the accounts and sessions `sessionToken` made for these business users; call it before deleting the users. */
export async function deleteSessions(userIds: string[]) {
    if (userIds.length === 0) return;
    const authIds = (await db.select({ authId: User.auth_id }).from(User).where(inArray(User.id, userIds))).map((user) => user.authId);
    if (authIds.length === 0) return;
    await db.delete(BetterSession).where(inArray(BetterSession.userId, authIds));
    await db.delete(BetterUser).where(inArray(BetterUser.id, authIds));
}
