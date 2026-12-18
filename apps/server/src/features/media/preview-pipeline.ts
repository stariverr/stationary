/**
 * `preview` (docs/job_queue.md "Subject kinds"): renders the previews of one subject per run from its preview source,
 * for every kind (preview-kinds.ts). The pipeline owns opening the source, rendering each size by the kind's profile,
 * writing the preview rows and the failure rows tied to `source_file_id` and `recipe_version`, scans and failure
 * lists; a kind supplies only its sources, sizes, recipe, table and owners.
 */
import { and, eq, inArray } from "drizzle-orm";
import { File as DbFile, FileStatus } from "@/db/schema";
import { db, type DbClient, type Transaction } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { kindsOf, type SubjectKind } from "@/infra/queue/pipelines";
import { newestFirst, sumByLibrary } from "@/infra/queue/kinds";
import type { ReconcileResult, SubjectPipelineHandler } from "@/infra/queue/types";
import { openPreviewSource, UndecodableSourceError, type PreparedPreviewSource } from "@/lib/utils/preview_renderer";
import { previewKind, type PreviewKind, type PreviewSource } from "./preview-kinds";
import { activateFile, softDeleteFiles, uploadNewFile } from "./storage";

export interface PreviewRow {
    size: string;
    source_file_id: string;
    recipe_version: number;
    file_id: string | null;
}

/** What the pipeline knows of one subject: where its previews come from and what it has. */
export interface PreviewState {
    subjectId: string;
    source: PreviewSource | null;
    previews: PreviewRow[];
    /** Files of `previews` that are still active. */
    activePreviewFileIds: Set<string>;
}

/** Loads the state of each subject among `ids` whose owners are live; the others are left out. */
export async function loadPreviewStates(client: DbClient, kind: PreviewKind, ids: readonly string[]): Promise<PreviewState[]> {
    const sources = await kind.sources(client, ids);
    const liveIds = [...sources.keys()];
    if (liveIds.length === 0) return [];
    const rows = await client
        .select({
            subjectId: kind.subject,
            size: kind.table.size,
            source_file_id: kind.table.source_file_id,
            recipe_version: kind.table.recipe_version,
            file_id: kind.table.file_id,
        })
        .from(kind.table)
        .where(inArray(kind.subject, liveIds));
    const fileIds = rows.flatMap((row) => (row.file_id ? [row.file_id] : []));
    const active =
        fileIds.length > 0
            ? await client
                  .select({ id: DbFile.id })
                  .from(DbFile)
                  .where(and(inArray(DbFile.id, fileIds), eq(DbFile.status, FileStatus.ACTIVE)))
            : [];
    const activeIds = new Set(active.map((file) => file.id));
    const bySubject = new Map<string, PreviewRow[]>();
    for (const { subjectId, ...row } of rows) bySubject.set(subjectId, [...(bySubject.get(subjectId) ?? []), row]);
    return liveIds.map((subjectId) => {
        const previews = bySubject.get(subjectId) ?? [];
        return {
            subjectId,
            source: sources.get(subjectId) ?? null,
            previews,
            activePreviewFileIds: new Set(previews.flatMap((row) => (row.file_id && activeIds.has(row.file_id) ? [row.file_id] : []))),
        };
    });
}

/**
 * The sizes to render. A size is current when its row was made from the current source with the current recipe and
 * still has its file. A failure on the current source and recipe is retried by a change or an explicit requeue, but
 * left out with `skipFailed` (library scans), so a scan does not keep retrying it.
 */
export function planPreviews(kind: PreviewKind, state: PreviewState, skipFailed: boolean): string[] {
    const source = state.source;
    if (!source) return [];
    return Object.keys(kind.profiles).filter((size) => {
        const row = state.previews.find((preview) => preview.size === size);
        if (!row || row.source_file_id !== source.fileId || row.recipe_version !== kind.recipeVersion) return true;
        if (row.file_id) return !state.activePreviewFileIds.has(row.file_id);
        return !skipFailed;
    });
}

/** Whether the pipeline has anything to do: sizes to render, or previews of a subject that no longer has a source. */
export function previewsNeedWork(kind: PreviewKind, state: PreviewState, skipFailed: boolean): boolean {
    return state.source ? planPreviews(kind, state, skipFailed).length > 0 : state.previews.length > 0;
}

/**
 * Deletes the previews of `ids` and soft deletes their files; returns whether any were deleted. Used when a subject
 * has no preview source any more, and by an explicit regenerate.
 */
export async function clearPreviews(client: DbClient, subjectKind: SubjectKind, ids: readonly string[]): Promise<boolean> {
    if (ids.length === 0) return false;
    const kind = previewKind(subjectKind);
    const deleted = await client
        .delete(kind.table)
        .where(inArray(kind.subject, [...ids]))
        .returning({ fileId: kind.table.file_id });
    await softDeleteFiles(
        client,
        deleted.map((row) => row.fileId),
    );
    return deleted.length > 0;
}

/** Removes every preview of every kind in a library, so a scan renders them all again. */
export async function clearLibraryPreviews(client: DbClient, libraryId: string): Promise<void> {
    for (const subjectKind of kindsOf("preview")) {
        const kind = previewKind(subjectKind);
        const deleted = await client
            .delete(kind.table)
            .where(inArray(kind.subject, kind.inLibrary(client, libraryId)))
            .returning({ fileId: kind.table.file_id });
        await softDeleteFiles(
            client,
            deleted.map((row) => row.fileId),
        );
    }
}

/** Writes one preview row for `size`, rendered or failed, and soft deletes the file it replaces. */
async function upsertPreview(
    tx: Transaction,
    kind: PreviewKind,
    subjectId: string,
    size: string,
    values: { source_file_id: string; file_id: string | null; width: number | null; height: number | null; last_error: string | null },
): Promise<void> {
    const [existing] = await tx
        .select({ fileId: kind.table.file_id })
        .from(kind.table)
        .where(and(eq(kind.subject, subjectId), eq(kind.table.size, size as never)))
        .for("update");
    const row = { ...values, recipe_version: kind.recipeVersion, update_time: Temporal.Now.instant() };
    // The kinds' preview tables share every column but the subject's, and the size enum; written as one statement.
    await tx
        .insert(kind.table)
        .values({ [kind.subject.name]: subjectId, size, ...row } as never)
        .onConflictDoUpdate({ target: [kind.subject, kind.table.size], set: row });
    if (existing?.fileId && existing.fileId !== values.file_id) await softDeleteFiles(tx, [existing.fileId]);
}

export interface RenderPreviewParams {
    kind: PreviewKind;
    state: PreviewState & { source: PreviewSource };
    size: string;
    preparedSource: PreparedPreviewSource;
    signal?: AbortSignal;
    /** Runs last in the transaction that stores the preview (the queue's fence goes here). */
    afterPersist?: (tx: Transaction) => Promise<void>;
}

/**
 * Renders one size from the state's source, uploads it, and stores it. Returns false without storing anything when the
 * subject's owners were deleted or put in the trash, or its preview source changed, meanwhile; the uploaded file then
 * stays UPLOADED for orphan cleanup. Throws UndecodableSourceError when the source cannot be decoded.
 */
export async function renderAndStorePreview({
    kind,
    state,
    size,
    preparedSource,
    signal,
    afterPersist,
}: RenderPreviewParams): Promise<boolean> {
    const rendered = await preparedSource.render(kind.profiles[size]!);
    signal?.throwIfAborted();

    const uploaded = await uploadNewFile({
        data: rendered.buffer,
        bucket: env.S3_BUCKET,
        mimeType: "image/avif",
        extension: "avif",
        size: rendered.size,
        signal,
    });
    signal?.throwIfAborted();

    return db.transaction(async (tx) => {
        const [current] = await loadPreviewStates(tx, kind, [state.subjectId]);
        if (current?.source?.fileId !== state.source.fileId) return false;

        await activateFile(tx, uploaded.id);
        await upsertPreview(tx, kind, state.subjectId, size, {
            source_file_id: state.source.fileId,
            file_id: uploaded.id,
            width: rendered.width,
            height: rendered.height,
            last_error: null,
        });
        await afterPersist?.(tx);
        return true;
    });
}

/** Records `error` on every size still to render, for the current source and recipe. */
export async function storePreviewFailure(tx: Transaction, kind: PreviewKind, state: PreviewState, error: string): Promise<void> {
    const source = state.source;
    if (!source) return;
    for (const size of planPreviews(kind, state, false)) {
        await upsertPreview(tx, kind, state.subjectId, size, {
            source_file_id: source.fileId,
            file_id: null,
            width: null,
            height: null,
            last_error: error,
        });
    }
}

/**
 * `preview`: renders the sizes of one subject that are not current from its preview source, and removes the previews
 * of a subject that has nothing to render them from.
 *
 * A kind whose previews another pipeline reads (`output`, `media.preview` for the AI work) has it reported whenever a
 * run ends, even with nothing to do or for good on a failure: its readers wait while the subject is queued here, and
 * would otherwise never be queued again.
 */
export const previewPipeline: SubjectPipelineHandler = {
    // With FFmpeg's threads capped, a render peaks at about 700 MiB (an 8K HEVC frame) and most stay under 400 MiB, so two
    // fit beside the server in the 2 GiB, 2-CPU container. Three 8K frames took 2 GiB, and a third run adds no throughput
    // on 2 CPUs (docs/media.md "Previews"). It covers every kind: they all render in the same memory.
    concurrency: 2,
    // Keep head-of-line blocking bounded for this low-concurrency pipeline; each step also has its own timeout.
    timeoutMs: 3 * 60_000,

    async reconcile(ctx) {
        const kind = previewKind(ctx.subjectKind);
        // Reported as the queue row goes, so the last report comes once the subject is no longer queued here.
        const finished: ReconcileResult = kind.output ? { kind: "done", changed: kind.output } : { kind: "done" };
        // Missing when its owners were deleted or put in the trash: restoring them reports it again.
        const [state] = await loadPreviewStates(db, kind, [ctx.subjectId]);
        if (!state) return finished;

        if (!state.source) {
            if (state.previews.length > 0) {
                await db.transaction(async (tx) => {
                    await clearPreviews(tx, ctx.subjectKind, [state.subjectId]);
                    await ctx.fence(tx);
                });
            }
            return finished;
        }

        const sizes = planPreviews(kind, state, false);
        if (sizes.length === 0) return finished;

        let preparedSource: PreparedPreviewSource | undefined;
        try {
            const sourceUrl = await s3.getPresignedUrl(state.source.path, { bucket: state.source.bucket, expiresInSeconds: 900 });
            preparedSource = await openPreviewSource(sourceUrl, state.source.renderAs, ctx.signal);
            for (const size of sizes) {
                const stored = await renderAndStorePreview({
                    kind,
                    state: { ...state, source: state.source },
                    size,
                    preparedSource,
                    signal: ctx.signal,
                    afterPersist: ctx.fence,
                });
                // The owners or the source changed meanwhile; that change queues this subject again.
                if (!stored) return finished;
            }
        } catch (error) {
            if (error instanceof UndecodableSourceError) return { kind: "rejected", error: error.message };
            throw error;
        } finally {
            await preparedSource?.dispose();
        }
        return finished;
    },

    /** Records the failure on every size still missing, for the source it failed on. Readers go on without previews. */
    async recordFailure(tx, { subjectKind, subjectId, error }) {
        const kind = previewKind(subjectKind);
        const [state] = await loadPreviewStates(tx, kind, [subjectId]);
        if (state) await storePreviewFailure(tx, kind, state, error);
        return kind.output ? [{ aspect: kind.output, ids: [subjectId] }] : [];
    },

    async scanPage(libraryId, cursor, limit, { subjectKind }) {
        const kind = previewKind(subjectKind);
        const page = await kind.page(libraryId, cursor, limit);
        const states = await loadPreviewStates(db, kind, page);
        return {
            subjectIds: states.filter((state) => previewsNeedWork(kind, state, true)).map((state) => state.subjectId),
            nextCursor: page.length === limit ? page[page.length - 1]! : null,
        };
    },

    async countFailures(libraryIds) {
        return sumByLibrary(await Promise.all(kindsOf("preview").map((subjectKind) => previewKind(subjectKind).countFailures(libraryIds))));
    },

    /** Every failed subject of every kind, most recent first. */
    async listFailures(libraryId, limit) {
        const lists = await Promise.all(kindsOf("preview").map((subjectKind) => previewKind(subjectKind).listFailures(libraryId, limit)));
        return newestFirst(lists.flat(), limit);
    },
};
