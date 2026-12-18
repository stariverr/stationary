import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, inArray } from "drizzle-orm";
import {
    Author,
    InlineImage,
    LibraryEmbeddingSpace,
    LibraryEmbeddingSpaceStatus,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    PostCover,
} from "@/db/schema";
import { isAnyOf, type DbClient } from "@/global/db";
import { Priority } from "@/infra/queue/policy";
import { enqueue, type EnqueueMode, type EnqueueRow } from "@/infra/queue/store";
import {
    isLibraryAspect,
    kindOfAspect,
    kindsOf,
    queueName,
    readersOf,
    scanQueueName,
    spaceRoleOf,
    type Aspect,
    type PipelineName,
    type SubjectKind,
} from "@/infra/queue/pipelines";
import type { Change } from "@/infra/queue/types";

/** Set while the worker runs a pipeline's code for one row: its reconcile, scan page or failure record. */
const runScope = new AsyncLocalStorage<true>();

/** For the queue worker: runs `fn` as part of a run, where markChanged throws. */
export function insideRun<T>(fn: () => T): T {
    return runScope.run(true, fn);
}

/**
 * Where each kind's subjects find their library: a table with its own `library_id`, or a media's source table, whose
 * rows are in the library of their media. Every kind has an entry, so a new kind cannot be queued without one.
 */
const LIBRARY_OF: Record<
    SubjectKind,
    | { own: typeof Media | typeof Author | typeof InlineImage | typeof PostCover }
    | { ofMedia: typeof MediaOriginal | typeof MediaCaption | typeof MediaCover }
> = {
    media: { own: Media },
    author: { own: Author },
    inline_image: { own: InlineImage },
    post_cover: { own: PostCover },
    media_original: { ofMedia: MediaOriginal },
    media_caption: { ofMedia: MediaCaption },
    media_cover: { ofMedia: MediaCover },
};

/** The library of each subject of a kind. */
async function librariesOf(client: DbClient, kind: SubjectKind, ids: readonly string[]): Promise<Map<string, string>> {
    const source = LIBRARY_OF[kind];
    if ("own" in source) {
        const table = source.own;
        const rows = await client.select({ id: table.id, libraryId: table.library_id }).from(table).where(isAnyOf(table.id, ids));
        return new Map(rows.map((row) => [row.id, row.libraryId]));
    }
    const table = source.ofMedia;
    const rows = await client
        .select({ id: table.id, libraryId: Media.library_id })
        .from(table)
        .innerJoin(Media, eq(Media.id, table.media_id))
        .where(isAnyOf(table.id, ids));
    return new Map(rows.map((row) => [row.id, row.libraryId]));
}

/**
 * The spaces `pipeline` runs in for each library: null for a pipeline that is not per space, otherwise every space of
 * its role the library writes (none when it writes no space of that role).
 */
async function spacesIn(
    client: DbClient,
    pipeline: PipelineName,
    libraryIds: readonly string[],
): Promise<Map<string, Array<string | null>>> {
    const role = spaceRoleOf(pipeline);
    if (!role) return new Map(libraryIds.map((libraryId) => [libraryId, [null]]));

    const spaces =
        libraryIds.length === 0
            ? []
            : await client
                  .select({ id: LibraryEmbeddingSpace.id, libraryId: LibraryEmbeddingSpace.library_id, role: LibraryEmbeddingSpace.role })
                  .from(LibraryEmbeddingSpace)
                  .where(
                      and(
                          inArray(LibraryEmbeddingSpace.library_id, [...libraryIds]),
                          inArray(LibraryEmbeddingSpace.status, [LibraryEmbeddingSpaceStatus.ACTIVE, LibraryEmbeddingSpaceStatus.BUILDING]),
                      ),
                  );
    const result = new Map<string, Array<string | null>>();
    for (const space of spaces) {
        if (space.role === role) result.set(space.libraryId, [...(result.get(space.libraryId) ?? []), space.id]);
    }
    return result;
}

/**
 * Reports that `aspect` changed for `ids`: rows of the kind the aspect belongs to (`media_original.source` takes
 * original ids, `media.content` media ids), or library ids for `library.*` aspects. Call it inside the
 * transaction that made the change, so the follow-up work is queued exactly when the change commits.
 *
 * `priority` is what the subject rows are queued at: `Priority.CHANGE` for a change the user made, and the run's own
 * priority (`ctx.priority`) for a change a run reports, so a backfill stays a backfill down the chain. Library aspects
 * queue scans, which always go at `Priority.CHANGE`; the subjects a scan finds are backfill.
 */
export async function markChanged(client: DbClient, aspect: Aspect, ids: readonly string[], priority: number): Promise<void> {
    // A run's own queue row has to be locked before the rows of the work that follows, or two transactions can each
    // hold what the other waits for. Only the worker knows when the run holds it, so it does the reporting.
    if (runScope.getStore()) {
        throw new Error(`markChanged(${aspect}) inside a run: report through ctx.fence, recordFailure's result or the run's result`);
    }
    await report(client, aspect, ids, priority);
}

/**
 * For the queue worker: reports what a run changed, once the run's transaction holds its queue row (after fence, or
 * after giveUp or finish deleted it).
 */
export async function reportRunChanges(client: DbClient, changes: readonly Change[], priority: number): Promise<void> {
    for (const change of changes) await report(client, change.aspect, change.ids, priority);
}

async function report(client: DbClient, aspect: Aspect, ids: readonly string[], priority: number): Promise<void> {
    const uniqueIds = [...new Set(ids)];
    const readers = readersOf(aspect);
    if (uniqueIds.length === 0 || readers.length === 0) return;

    if (isLibraryAspect(aspect)) {
        for (const { pipeline, subjectKind } of readers) await requestScan(client, pipeline, uniqueIds, "change", [subjectKind]);
        return;
    }

    await enqueueSubjects(
        client,
        readers.map((reader) => reader.pipeline),
        kindOfAspect(aspect) as SubjectKind,
        uniqueIds,
        priority,
    );
}

/**
 * Queues subjects of one kind for specific pipelines without reporting a change, for when the user asks to redo or retry
 * a pipeline's own results (regenerate previews, retry failures). A user action, so it goes at `Priority.CHANGE`.
 */
export function requeue(
    client: DbClient,
    pipelines: readonly PipelineName[],
    subjectKind: SubjectKind,
    subjectIds: readonly string[],
): Promise<void> {
    return enqueueSubjects(client, pipelines, subjectKind, subjectIds, Priority.CHANGE);
}

async function enqueueSubjects(
    client: DbClient,
    pipelines: readonly PipelineName[],
    subjectKind: SubjectKind,
    subjectIds: readonly string[],
    priority: number,
): Promise<void> {
    if (subjectIds.length === 0 || pipelines.length === 0) return;
    const byId = await librariesOf(client, subjectKind, subjectIds);
    const rows: EnqueueRow[] = [];
    for (const pipeline of pipelines) {
        const spaces = await spacesIn(client, pipeline, [...new Set(byId.values())]);
        for (const subjectId of subjectIds) {
            const libraryId = byId.get(subjectId);
            if (!libraryId) continue;
            for (const space of spaces.get(libraryId) ?? []) {
                rows.push({ pipeline: queueName(pipeline, { subjectKind, space }), subjectId, libraryId, priority });
            }
        }
    }
    await enqueue(client, rows);
}

/**
 * Queues a scan of each library for a pipeline: for each of `kinds` (all of them by default), in every space it writes
 * for a per-space pipeline.
 */
export async function requestScan(
    client: DbClient,
    pipeline: PipelineName,
    libraryIds: readonly string[],
    mode: EnqueueMode = "change",
    kinds: readonly SubjectKind[] = kindsOf(pipeline),
) {
    const spaces = await spacesIn(client, pipeline, libraryIds);
    await enqueue(
        client,
        libraryIds.flatMap((libraryId) =>
            (spaces.get(libraryId) ?? []).flatMap((space) =>
                kinds.map((subjectKind) => ({
                    pipeline: scanQueueName(pipeline, { subjectKind, space }),
                    subjectId: libraryId,
                    libraryId,
                    priority: Priority.CHANGE,
                })),
            ),
        ),
        mode,
    );
}
