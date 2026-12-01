import { Hono } from "hono";
import { validate } from "@/lib/validation/validator";

import { IngestPipeline } from "@/features/ingest/pipeline";
import { LibraryNotFoundError } from "@/features/library/errors";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { AuthEnv, ownedLibrary, requireAuth } from "@/lib/auth/middleware";

import {
    CreateTaskSchema,
    type AuthorData,
    type MediaItemData,
    type PostItemData,
    type CreateTaskPayload,
    type WorkflowPayload,
} from "@/features/ingest/schema";
import { RetrySyncError } from "@/features/sync/errors";
import { RetrySyncSchema } from "@/features/sync/schema";
import { retrySync } from "@/features/sync/retry-sync";

export { CreateTaskSchema };
export type { AuthorData, MediaItemData, PostItemData, CreateTaskPayload, WorkflowPayload };

const taskApp = new Hono<AuthEnv>();

// Endpoint to create a task
taskApp.post("/create", requireAuth, validate("json", CreateTaskSchema), async (c) => {
    const user = c.get("user");

    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    const payload = c.req.valid("json");

    const library = await ownedLibrary(c, user.id, payload.library_id);
    if (!library) {
        return c.json(error(Code.NOT_FOUND, "Library not found"), 404);
    }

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

    return c.json(
        success(Code.SUCCESS, {
            message: "Tasks received and metadata processed",
            count: payload.posts.length,
        }),
    );
});

// Endpoint to retry sync for failed items
taskApp.post("/retry-sync", requireAuth, validate("json", RetrySyncSchema), async (c) => {
    const user = c.get("user");
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    try {
        const result = await retrySync(c.req.valid("json"), {
            ownerId: user.id,
            scopedLibraryId: c.get("apiToken")?.library_id,
        });

        return c.json(success(Code.SUCCESS, result));
    } catch (cause) {
        if (cause instanceof RetrySyncError) {
            return c.json(error(Code.NOT_FOUND, cause.message), 404);
        }

        const message = cause instanceof Error ? cause.message : String(cause);
        return c.json(error(Code.INTERNAL_SERVER_ERROR, message), 500);
    }
});

export default taskApp;
