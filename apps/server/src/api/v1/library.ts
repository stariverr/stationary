import { Hono } from "hono";
import { asc } from "drizzle-orm";
import { Library } from "@/db/schema";
import { db } from "@/global/db";
import { AuthEnv } from "@/lib/auth/middleware";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { reachableLibraryFilter } from "@/features/library/access";

const router = new Hono<AuthEnv>();

// GET /api/v1/library/list - The libraries the token reaches: all of its owner's, or the one it is scoped to
router.get("/list", async (c) => {
    const user = c.get("user");
    if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

    const list = await db
        .select({
            id: Library.id,
            name: Library.name,
            description: Library.description,
            create_time: Library.create_time,
        })
        .from(Library)
        .where(
            reachableLibraryFilter({
                ownerId: user.id,
                scopedLibraryId: c.get("apiToken")?.library_id,
            }),
        )
        .orderBy(asc(Library.create_time), asc(Library.id));

    return c.json(success(Code.SUCCESS, { list, total: list.length }));
});

export default router;
