import { db } from "@/global/db";
import { requeue } from "@/infra/queue/changes";
import { pipelineHandlers } from "@/infra/queue/handlers";
import { PIPELINE_NAMES, parseQueueName, type PipelineName } from "@/infra/queue/pipelines";
import { countQueue } from "@/infra/queue/store";
import type { PipelineFailure } from "@/infra/queue/types";

export interface PipelineStatus {
    readonly pipeline: PipelineName;
    /** Subjects waiting or running. */
    readonly queued: number;
    readonly running: number;
    /** Subjects waiting to retry after a failed attempt. */
    readonly retrying: number;
    /** Subjects whose failure was recorded and still applies. */
    readonly failed: number;
    /** A library scan is queued or running, so `queued` may still grow. */
    readonly scanning: boolean;
    /** How long the oldest row, scans included, has been in the queue. A number that keeps growing means work is stuck. */
    readonly oldestSeconds: number;
    /** How long the pipeline's provider stays out of reach; 0 when it can be called or nothing is waiting for it. */
    readonly blockedSeconds: number;
}

/** A status page must not fail with the provider configuration it reports on. */
async function blockedSeconds(pipeline: PipelineName, libraryId: string): Promise<number> {
    const blockedMs = await pipelineHandlers[pipeline].blockedMs?.(libraryId).catch(() => 0);
    return Math.ceil((blockedMs ?? 0) / 1000);
}

/** The state of every pipeline in each library: queue counts plus the failures recorded on result rows. */
export async function pipelineStatus(libraryIds: readonly string[]): Promise<Map<string, PipelineStatus[]>> {
    const [queueRows, ...failures] = await Promise.all([
        countQueue(libraryIds),
        ...PIPELINE_NAMES.map((pipeline) => pipelineHandlers[pipeline].countFailures(libraryIds)),
    ]);
    const failuresByPipeline = new Map(PIPELINE_NAMES.map((pipeline, index) => [pipeline, failures[index]!]));

    const result = new Map<string, PipelineStatus[]>();
    for (const libraryId of libraryIds) {
        const statuses = PIPELINE_NAMES.map(async (pipeline) => {
            let queued = 0;
            let running = 0;
            let retrying = 0;
            let scanning = false;
            let oldestSeconds = 0;
            for (const row of queueRows) {
                const name = parseQueueName(row.pipeline);
                if (row.libraryId !== libraryId || name?.pipeline !== pipeline) continue;
                oldestSeconds = Math.max(oldestSeconds, row.oldestSeconds);
                if (name.scan) {
                    scanning = true;
                    continue;
                }
                queued += row.queued;
                running += row.running;
                retrying += row.retrying;
            }
            return {
                pipeline,
                queued,
                running,
                retrying,
                failed: failuresByPipeline.get(pipeline)!.get(libraryId) ?? 0,
                scanning,
                oldestSeconds,
                blockedSeconds: queued > 0 ? await blockedSeconds(pipeline, libraryId) : 0,
            };
        });
        result.set(libraryId, await Promise.all(statuses));
    }
    return result;
}

export interface FailureGroup {
    /** The kind its failures share; null for a pipeline that does not classify its failures. */
    readonly kind: string | null;
    readonly count: number;
    /** Whether retrying the whole group, or all failures, gets past them. */
    readonly retryable: boolean;
    /** Whether a retry aimed at one of its failures may get past it. */
    readonly itemRetryable: boolean;
    /** The failures of the group from `offset`, most recent first, at most the limit asked for. */
    readonly failures: readonly PipelineFailure[];
}

/**
 * The current failures of a pipeline in a library, grouped by kind, the largest group first, so the page can tell what
 * most failures are and act on each kind (docs/failure_handling.zh-Hans.md, 9.2). With `kind`, only that group, so the
 * page can load more of it from `offset`.
 */
export async function listFailureGroups(
    libraryId: string,
    pipeline: PipelineName,
    limit: number,
    options: { kind?: string | null; offset?: number } = {},
): Promise<FailureGroup[]> {
    const handler = pipelineHandlers[pipeline];
    const groups = new Map<string | null, PipelineFailure[]>();
    for (const failure of await handler.listFailures(libraryId)) {
        const kind = failure.kind ?? null;
        groups.set(kind, [...(groups.get(kind) ?? []), failure]);
    }
    const offset = options.offset ?? 0;
    return [...groups]
        .filter(([kind]) => options.kind === undefined || kind === options.kind)
        .map(([kind, failures]) => ({
            kind,
            count: failures.length,
            retryable: handler.retryable?.(kind, false) ?? true,
            itemRetryable: handler.retryable?.(kind, true) ?? true,
            failures: failures.slice(offset, offset + limit),
        }))
        .sort((a, b) => b.count - a.count);
}

/**
 * Queues current failures of a pipeline in a library again, the ones a retry may get past: all of them, those of one
 * `kind`, or the `subjectIds` the user chose, which a pipeline may retry more of (`retryable`). Returns how many.
 */
export async function retryFailures(
    libraryId: string,
    pipeline: PipelineName,
    options: { kind?: string | null; subjectIds?: readonly string[] } = {},
): Promise<number> {
    const handler = pipelineHandlers[pipeline];
    const targeted = options.subjectIds !== undefined;
    const chosen = new Set(options.subjectIds);
    const subjectIds = (await handler.listFailures(libraryId))
        .filter((failure) => options.kind === undefined || (failure.kind ?? null) === options.kind)
        .filter((failure) => !targeted || chosen.has(failure.subjectId))
        .filter((failure) => handler.retryable?.(failure.kind ?? null, targeted) ?? true)
        .map((failure) => failure.subjectId);
    if (subjectIds.length === 0) return 0;
    return db.transaction(async (tx) => {
        const retried = handler.resetFailures ? await handler.resetFailures(tx, subjectIds, targeted) : subjectIds;
        await requeue(tx, [pipeline], retried);
        return retried.length;
    });
}
