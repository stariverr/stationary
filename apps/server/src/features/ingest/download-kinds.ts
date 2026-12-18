/**
 * The subject kinds of `download` (docs/job_queue.md "Subject kinds"): what each kind supplies to the pipeline, which
 * owns fetching, the source row states, failure recording, retries, scans and failure lists (download-pipeline.ts).
 */
import type { SQL } from "drizzle-orm";
import type { File as DbFile } from "@/db/schema";
import type { Owners } from "@/features/media/composition";
import { mediaDownloadKinds } from "@/features/media/download-kinds";
import type { SourceTable } from "@/features/media/source-rows";
import { inlineImageDownloadKind } from "@/features/post/inline-image-kinds";
import { postCoverDownloadKind } from "@/features/post/post-cover-kinds";
import type { DbClient, Transaction } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { kindsOf, type Aspect, type SubjectKind } from "@/infra/queue/pipelines";
import type { Change, PipelineFailure, ReconcileContext, ScanPage, SubjectRef } from "@/infra/queue/types";

/** The columns of a source row a run works from. */
export interface SourceRow {
    readonly id: string;
    readonly source_urls: string[] | null;
    readonly copy_file_id: string | null;
}

/** A fetched file, stored and UPLOADED until the transaction that completes its row activates it. */
export type FetchedFile = typeof DbFile.$inferSelect;

export interface DownloadKind<Row extends SourceRow = SourceRow, Prepared = unknown> {
    readonly table: SourceTable;
    /** `<kind>.source`, reported by every writer of the kind's sources. */
    readonly sourceAspect: Aspect;
    /** The row while it waits for its download and its owners are live (not deleted, not in the trash); null otherwise. */
    load(id: string): Promise<Row | null>;
    /**
     * Holds while the row is still the source the run fetched, so a fetched file is never written to a row that now
     * stands for another: the import replaced it, or deleted it and made a new one. Its URLs may have been refreshed
     * meanwhile, which leaves it the same source.
     */
    sameSource(row: Row): SQL | undefined;
    /** The owners a transaction writing the row locks first and refreshes after. */
    owners(row: Row): Owners;
    /** The owners of the rows `ids`. */
    ownersOf(client: DbClient, ids: readonly string[]): Promise<Owners>;
    /**
     * Everything slow about the fetched file, outside any transaction and with the run's abort signal: probing an
     * original, converting a caption, uploading derived files.
     */
    prepare(ctx: ReconcileContext, row: Row, file: FetchedFile): Promise<Prepared>;
    /**
     * Completes the row with its file in the transaction, after lockOwners, together with what belongs to the whole
     * owner. Returns what changed, for the pipeline to pass to the fence; it never reports anything itself.
     */
    commit(tx: Transaction, row: Row, fileId: string, prepared: Prepared): Promise<readonly Change[]>;
    /** What a row of `owners` that failed for good changes, as `commit` does for one that completed. */
    failed(tx: Transaction, owners: Owners): Promise<readonly Change[]>;
    /** The kind's rows of `owners`: all of them, or only those waiting for a download. */
    subjectsOf(client: DbClient, owners: Owners, which: "all" | "pending"): Promise<string[]>;
    /** One page of a library scan: rows of live owners waiting for a download, by id after `cursor`. */
    scanPage(libraryId: string, cursor: string | null, limit: number): Promise<ScanPage>;
    /** Rows of live owners that failed for good, per library. */
    countFailures(libraryIds: readonly string[]): Promise<Map<string, number>>;
    /** Those rows of one library, named by their owner for the jobs page, most recent first. */
    listFailures(libraryId: string, limit?: number): Promise<PipelineFailure[]>;
}

export type DownloadKindName = "media_original" | "media_caption" | "media_cover" | "inline_image" | "post_cover";

export const DOWNLOAD_KINDS: Record<DownloadKindName, DownloadKind> = {
    ...mediaDownloadKinds,
    inline_image: inlineImageDownloadKind,
    post_cover: postCoverDownloadKind,
};

/** The kinds in the order they are declared, the order their queues are locked in. */
const ORDER = kindsOf("download") as DownloadKindName[];

export function downloadKind(subjectKind: SubjectKind): DownloadKind {
    const kind = DOWNLOAD_KINDS[subjectKind as DownloadKindName];
    if (!kind) throw new Error(`download has no subject kind ${subjectKind}`);
    return kind;
}

/**
 * The rows of every kind that `owners` own (docs/job_queue.md "Owners and sync status"): all of them, or only those
 * waiting for a download. Every path that acts on an owner reaches its rows through this rather than passing owner ids on.
 */
export async function subjectsOf(client: DbClient, owners: Owners, which: "all" | "pending"): Promise<SubjectRef[]> {
    const subjects: SubjectRef[] = [];
    for (const subjectKind of ORDER) {
        const ids = await DOWNLOAD_KINDS[subjectKind].subjectsOf(client, owners, which);
        subjects.push(...ids.map((subjectId) => ({ subjectKind, subjectId })));
    }
    return subjects;
}

/** The owners of `subjects` of every kind together, so one lockOwners takes them all in the one order. */
export async function ownersOfSubjects(client: DbClient, subjects: readonly SubjectRef[]): Promise<Owners> {
    const postIds = new Set<string>();
    const mediaIds = new Set<string>();
    for (const subjectKind of ORDER) {
        const ids = subjects.filter((subject) => subject.subjectKind === subjectKind).map((subject) => subject.subjectId);
        if (ids.length === 0) continue;
        const owners = await DOWNLOAD_KINDS[subjectKind].ownersOf(client, ids);
        for (const id of owners.postIds ?? []) postIds.add(id);
        for (const id of owners.mediaIds ?? []) mediaIds.add(id);
    }
    return { postIds: [...postIds], mediaIds: [...mediaIds] };
}

/** Reports `<kind>.source` for `subjects`, kind by kind in lock order, so `download` fetches them. */
export async function reportSubjects(client: DbClient, subjects: readonly SubjectRef[], priority: number): Promise<void> {
    for (const subjectKind of ORDER) {
        const ids = subjects.filter((subject) => subject.subjectKind === subjectKind).map((subject) => subject.subjectId);
        await markChanged(client, DOWNLOAD_KINDS[subjectKind].sourceAspect, ids, priority);
    }
}

/**
 * Reports `<kind>.source` for the rows of `owners` that wait for a download, kind by kind in lock order, so `download`
 * fetches them: after an import, a retry, a restore from the trash or a copy.
 */
export async function reportSources(client: DbClient, owners: Owners, priority: number): Promise<void> {
    for (const subjectKind of ORDER) {
        const kind = DOWNLOAD_KINDS[subjectKind];
        await markChanged(client, kind.sourceAspect, await kind.subjectsOf(client, owners, "pending"), priority);
    }
}
