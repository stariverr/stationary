import { eq } from "drizzle-orm";
import { User } from "@/db/schema";
import { db } from "@/global/db";

type AuthAccount = { id: string; name: string; image?: string | null };

/**
 * Returns the business user of a better-auth account, creating it on first use.
 * This is the only place business users are created; a concurrent first request loses the insert and reads the winner's row.
 */
export async function ensureBusinessUser(account: AuthAccount): Promise<typeof User.$inferSelect> {
    const existing = await findBusinessUser(account.id);
    if (existing) return existing;

    await db
        .insert(User)
        .values({ auth_id: account.id, name: account.name, image: account.image || null })
        .onConflictDoNothing({ target: User.auth_id });
    const user = await findBusinessUser(account.id);
    if (!user) throw new Error(`Business user for auth account ${account.id} is missing after insert`);
    return user;
}

async function findBusinessUser(authId: string) {
    const [user] = await db.select().from(User).where(eq(User.auth_id, authId)).limit(1);
    return user;
}
