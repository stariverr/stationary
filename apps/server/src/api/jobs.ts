import { Hono, type Context } from "hono";
import { AuthEnv, ownedLibrary, requireAuth } from "@/lib/auth/middleware";
import { success, error } from "@/lib/response";
import { Code } from "@/lib/code";
import * as v from "valibot";
import { validate } from "@/lib/validation/validator";
import { PIPELINE_NAMES, SUBJECT_KINDS, type PipelineName } from "@/infra/queue/pipelines";
import { listFailureGroups, pipelineStatus, retryFailures } from "@/infra/queue/status";
import { setLibraryPaused } from "@/infra/queue/store";

export const jobsApp = new Hono<AuthEnv>();

/** Resolves `:library_id/:pipeline` to an owned library and a known pipeline. */
async function resolvePipelineParams(c: Context<AuthEnv>, userId: string, libraryId: string, pipelineParam: string) {
    if (!PIPELINE_NAMES.includes(pipelineParam as PipelineName)) return null;
    const library = await ownedLibrary(c, userId, libraryId);
    return library ? { library, pipeline: pipelineParam as PipelineName } : null;
}

/** Every jobs listing is scoped to one library the user owns. */
const LibraryQuerySchema = v.object({
    library_id: v.pipe(v.string(), v.uuid("Invalid library ID format")),
});

const LibraryParamSchema = v.object({
    library_id: v.pipe(v.string(), v.uuid("Invalid library ID format")),
});

const PipelineParamSchema = v.object({
    library_id: v.pipe(v.string(), v.uuid("Invalid library ID format")),
    pipeline: v.string(),
});

const PausedBodySchema = v.strictObject({
    paused: v.boolean(),
});

/** A failure group's kind; `""` names the group of a pipeline that does not classify its failures. */
const GroupKindSchema = v.pipe(
    v.string(),
    v.transform((kind) => kind || null),
);

const FailuresQuerySchema = v.object({
    /** At most this many failures per group. */
    limit: v.optional(v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(1), v.maxValue(200)), "50"),
    /** Skip this many failures of each group, to load more of one. */
    offset: v.optional(v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(0)), "0"),
    /** Only this group. */
    kind: v.optional(GroupKindSchema),
});

const RetryFailedBodySchema = v.strictObject({
    /** Only the failures of this group; `""` or null for the group of a pipeline that does not classify its failures. */
    kind: v.optional(v.union([v.null(), GroupKindSchema])),
    /** Only these subjects, which the user chose; a pipeline may retry more kinds of failure for them. */
    subjects: v.optional(
        v.pipe(
            v.array(
                v.strictObject({
                    subject_kind: v.picklist(SUBJECT_KINDS),
                    subject_id: v.pipe(v.string(), v.uuid("Invalid subject ID format")),
                }),
            ),
            v.minLength(1),
        ),
    ),
});

// GET /api/internal/jobs/pipelines?library_id - Whether the library is paused and, per pipeline, its queued, running, retrying and failed subjects
jobsApp.get("/pipelines", requireAuth, validate("query", LibraryQuerySchema), async (c) => {
    const user = c.get("user");
    if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

    const library = await ownedLibrary(c, user.id, c.req.valid("query").library_id);
    if (!library) return c.json(error(Code.NOT_FOUND, "Library not found"), 404);

    const status = await pipelineStatus([library.id]);
    const pipelines = (status.get(library.id) ?? []).map(({ oldestSeconds, blockedSeconds, ...counts }) => ({
        ...counts,
        oldest_seconds: oldestSeconds,
        blocked_seconds: blockedSeconds,
    }));
    return c.json(success(Code.SUCCESS, { paused: library.jobs_paused, pipelines }));
});

// PUT /api/internal/jobs/pipelines/:library_id/paused - Put the library's background work on hold, or let it go on
jobsApp.put(
    "/pipelines/:library_id/paused",
    requireAuth,
    validate("param", LibraryParamSchema),
    validate("json", PausedBodySchema),
    async (c) => {
        const user = c.get("user");
        if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

        const library = await ownedLibrary(c, user.id, c.req.valid("param").library_id);
        if (!library) return c.json(error(Code.NOT_FOUND, "Library not found"), 404);

        const { paused } = c.req.valid("json");
        await setLibraryPaused(library.id, paused);
        return c.json(success(Code.SUCCESS, { paused }));
    },
);

// GET /api/internal/jobs/pipelines/:library_id/:pipeline/failures - Subjects whose failure still applies, grouped by kind
jobsApp.get(
    "/pipelines/:library_id/:pipeline/failures",
    requireAuth,
    validate("param", PipelineParamSchema),
    validate("query", FailuresQuerySchema),
    async (c) => {
        const user = c.get("user");
        if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

        const params = c.req.valid("param");
        const target = await resolvePipelineParams(c, user.id, params.library_id, params.pipeline);
        if (!target) return c.json(error(Code.NOT_FOUND, "Library or pipeline not found"), 404);

        const query = c.req.valid("query");
        const groups = await listFailureGroups(target.library.id, target.pipeline, Number(query.limit), {
            kind: query.kind,
            offset: Number(query.offset),
        });
        return c.json(
            success(Code.SUCCESS, {
                groups: groups.map((group) => ({
                    kind: group.kind,
                    count: group.count,
                    retryable: group.retryable,
                    item_retryable: group.itemRetryable,
                    items: group.failures.map((failure) => ({
                        subject_kind: failure.subjectKind,
                        subject_id: failure.subjectId,
                        label: failure.label,
                        error: failure.error,
                        time: failure.time?.toString() ?? null,
                        media: failure.media ?? null,
                        inline_image: failure.inlineImage ?? null,
                        post: failure.post ?? null,
                    })),
                })),
            }),
        );
    },
);

// POST /api/internal/jobs/pipelines/:library_id/:pipeline/retry-failed - Queue current failures again: all, one group, or chosen subjects
jobsApp.post(
    "/pipelines/:library_id/:pipeline/retry-failed",
    requireAuth,
    validate("param", PipelineParamSchema),
    validate("json", RetryFailedBodySchema),
    async (c) => {
        const user = c.get("user");
        if (!user) return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);

        const params = c.req.valid("param");
        const target = await resolvePipelineParams(c, user.id, params.library_id, params.pipeline);
        if (!target) return c.json(error(Code.NOT_FOUND, "Library or pipeline not found"), 404);

        const body = c.req.valid("json");
        const retried = await retryFailures(target.library.id, target.pipeline, {
            kind: body.kind,
            subjects: body.subjects?.map((subject) => ({ subjectKind: subject.subject_kind, subjectId: subject.subject_id })),
        });
        return c.json(success(Code.SUCCESS, { retried }));
    },
);
