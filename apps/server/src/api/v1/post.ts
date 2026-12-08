import { Hono } from "hono";
import { validate } from "@/lib/validation/validator";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { SyncPostsSchema } from "@/features/ingest/schema";
import { LibraryNotFoundError } from "@/features/library/errors";
import { AuthEnv, ownedLibrary } from "@/lib/auth/middleware";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";

const router = new Hono<AuthEnv>();

// POST /api/v1/post/sync - Create or update posts from an external platform, matched by their external_id
router.post("/sync", validate("json", SyncPostsSchema), async (c) => {
    const user = c.get("user");
    if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

    const payload = c.req.valid("json");
    const library = await ownedLibrary(c, user.id, payload.library_id);
    if (!library) return c.json(error(Code.NOT_FOUND, "Library not found"), 404);

    try {
        for (const postData of payload.posts) {
            await IngestPipeline.processPostIngest({ postData, targetLibraryId: payload.library_id });
        }
    } catch (cause) {
        if (cause instanceof LibraryNotFoundError) {
            return c.json(error(Code.NOT_FOUND, cause.message), 404);
        }
        throw cause;
    }

    return c.json(success(Code.SUCCESS, { count: payload.posts.length }));
});

export default router;
