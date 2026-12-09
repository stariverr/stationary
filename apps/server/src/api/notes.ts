import { Hono, type Context } from "hono";
import * as v from "valibot";
import type { EntityType } from "@/db/schema";
import {
    createNote,
    deleteNote,
    listNotes,
    NoteBodySchema,
    NoteNotFoundError,
    NoteTargetNotFoundError,
    updateNote,
} from "@/features/note/note-service";
import { AuthEnv, requireAuth } from "@/lib/auth/middleware";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { validate } from "@/lib/validation/validator";

const TargetParamSchema = v.object({ id: v.pipe(v.string(), v.uuid()) });
const NoteParamSchema = v.object({ id: v.pipe(v.string(), v.uuid()), noteId: v.pipe(v.string(), v.uuid()) });
const NoteBodyRequestSchema = v.object({ body: NoteBodySchema });

/**
 * Checks that the caller can reach the item, the same check that guards editing its description and tags, and returns
 * the error response when they cannot. Notes add no permission check of their own (docs/content_model.zh-Hans.md "5.5 备注").
 */
type CheckTarget = (c: Context<AuthEnv>, id: string) => Promise<Response | null>;

/** The notes routes of posts or media, mounted at `/:id/notes`. */
export function noteRoutes(targetType: EntityType, checkTarget: CheckTarget) {
    const router = new Hono<AuthEnv>();

    const handleMissing = (c: Context<AuthEnv>, cause: unknown) => {
        if (cause instanceof NoteTargetNotFoundError || cause instanceof NoteNotFoundError) {
            return c.json(error(Code.NOT_FOUND, cause.message), 404);
        }
        throw cause;
    };

    router.get("/", requireAuth, validate("param", TargetParamSchema), async (c) => {
        const { id } = c.req.valid("param");
        const denied = await checkTarget(c, id);
        if (denied) return denied;
        return c.json(success(Code.SUCCESS, { list: await listNotes(targetType, id) }));
    });

    router.post("/", requireAuth, validate("param", TargetParamSchema), validate("json", NoteBodyRequestSchema), async (c) => {
        const { id } = c.req.valid("param");
        const denied = await checkTarget(c, id);
        if (denied) return denied;
        try {
            const note = await createNote(c.get("user")!.id, targetType, id, c.req.valid("json").body);
            return c.json(success(Code.SUCCESS, note));
        } catch (cause) {
            return handleMissing(c, cause);
        }
    });

    router.post("/:noteId", requireAuth, validate("param", NoteParamSchema), validate("json", NoteBodyRequestSchema), async (c) => {
        const { id, noteId } = c.req.valid("param");
        const denied = await checkTarget(c, id);
        if (denied) return denied;
        try {
            const note = await updateNote(c.get("user")!.id, targetType, id, noteId, c.req.valid("json").body);
            return c.json(success(Code.SUCCESS, note));
        } catch (cause) {
            return handleMissing(c, cause);
        }
    });

    router.post("/:noteId/delete", requireAuth, validate("param", NoteParamSchema), async (c) => {
        const { id, noteId } = c.req.valid("param");
        const denied = await checkTarget(c, id);
        if (denied) return denied;
        try {
            await deleteNote(targetType, id, noteId);
            return c.json(success(Code.SUCCESS, null));
        } catch (cause) {
            return handleMissing(c, cause);
        }
    });

    return router;
}
