import { Hono } from "hono";
import { validate } from "@/lib/validation/validator";

import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { AuthEnv, requireAuth } from "@/lib/auth/middleware";

import { RetrySyncError } from "@/features/sync/errors";
import { RetrySyncSchema } from "@/features/sync/schema";
import { retrySync } from "@/features/sync/retry-sync";

const taskApp = new Hono<AuthEnv>();

// Endpoint to retry sync for failed items
taskApp.post("/retry-sync", requireAuth, validate("json", RetrySyncSchema), async (c) => {
    const user = c.get("user");
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    try {
        const result = await retrySync(c.req.valid("json"), {
            ownerId: user.id,
        });

        return c.json(success(Code.SUCCESS, result));
    } catch (cause) {
        if (cause instanceof RetrySyncError) {
            return c.json(error(Code.NOT_FOUND, cause.message), 404);
        }
        throw cause;
    }
});

export default taskApp;
