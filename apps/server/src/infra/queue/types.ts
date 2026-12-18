import type { Transaction } from "@/global/db";
import type { Aspect, PipelineName, QueueScope, SubjectKind } from "@/infra/queue/pipelines";

/** What a run reports: `aspect` changed for `ids`. */
export interface Change {
    readonly aspect: Aspect;
    readonly ids: readonly string[];
}

/** A subject of a pipeline: a row of a subject kind's table. */
export interface SubjectRef {
    readonly subjectKind: SubjectKind;
    readonly subjectId: string;
}

export interface ReconcileContext {
    readonly subjectKind: SubjectKind;
    readonly subjectId: string;
    readonly libraryId: string;
    /** Space row id of a per-space pipeline; null otherwise. */
    readonly space: string | null;
    /** Priority of this run's queue row. What the run reports is queued at it, so a backfill stays a backfill down the chain. */
    readonly priority: number;
    /**
     * Aborted when the lease is lost, the run is past its deadline or the worker shuts down. A run that does not return
     * soon after keeps running with nothing waiting for it, so everything it awaits has to take this signal.
     */
    readonly signal: AbortSignal;
    /**
     * Call in every transaction that writes results, after those writes, with what they changed. Throws LeaseLostError
     * if the lease is gone, which rolls them back; otherwise reports `changes` at the run's priority. Everyone locks in
     * this order, result rows, then the run's own queue row, then the queue rows of the work that follows, so a run never
     * calls markChanged itself (it throws inside a run): only the fence reports, and only once it holds its row.
     */
    readonly fence: (tx: Transaction, changes?: readonly Change[]) => Promise<void>;
}

export type ReconcileResult =
    /**
     * The subject matches its desired state (or nothing could be done yet). `changed` is reported in the transaction
     * that deletes the queue row, for a run that wrote nothing but may have been waited for.
     */
    | { readonly kind: "done"; readonly changed?: Aspect }
    /** The input itself cannot be processed: recorded at once. */
    | { readonly kind: "rejected"; readonly error: string; readonly errorKind?: string }
    /** May work later (an outage, an unknown error): retried after a backoff, and recorded once the attempts run out. Same as throwing. */
    | { readonly kind: "retry"; readonly error: string; readonly errorKind?: string }
    /** Could not start yet (a provider at its rate limit): runs again after `delaySeconds`, without using an attempt. */
    | { readonly kind: "deferred"; readonly delaySeconds: number };

/**
 * A failure to store on a subject's result rows, together with the input it failed on, so scans skip the subject until
 * the input changes or its failures are retried. Retrying on every patrol would spend a provider's quota on a subject
 * that keeps failing.
 */
export interface FailureRecord {
    readonly subjectKind: SubjectKind;
    readonly subjectId: string;
    readonly space: string | null;
    /** As ReconcileContext.priority: a failure that reports a change queues it at this priority. */
    readonly priority: number;
    readonly error: string;
    /** Classified kind of the error, when the pipeline classifies its errors. */
    readonly errorKind: string | null;
}

export interface ScanPage {
    /** Subjects of this page that need the pipeline; enqueued at backfill priority. */
    readonly subjectIds: readonly string[];
    /** Id of the last subject paged through, or null when the library is done. */
    readonly nextCursor: string | null;
}

/** A failure recorded on a subject's result rows that still applies to its current input. */
export interface PipelineFailure extends SubjectRef {
    /** What the subject is called in the UI (media title, author nickname). */
    readonly label: string | null;
    readonly error: string;
    readonly time: Temporal.Instant | null;
    /** Why it failed, for pipelines that classify their failures; the failures page groups by it. */
    readonly kind?: string | null;
    /**
     * The media that owns the subject (the subject itself for a media), with its type and 1-based place in its post,
     * which name it when it has no title. The jobs page opens its editor.
     */
    readonly media?: { readonly id: string; readonly type: string; readonly position: number } | null;
    /**
     * The inline image the subject is, with its 1-based place among the images its post's description shows, which
     * names it; null when the description no longer shows it.
     */
    readonly inlineImage?: { readonly id: string; readonly position: number | null } | null;
    /** The post the subject belongs to, through its media or directly. */
    readonly post?: { readonly id: string; readonly url: string | null; readonly title: string | null } | null;
}

interface PipelineHandlerBase {
    readonly maxAttempts?: number;
    /** How long a run may take. Past it the run is aborted and counts as a failed attempt. */
    readonly timeoutMs?: number;
    /**
     * Stores the failure on the result rows and returns what that changed, which is reported once the queue row is gone,
     * in the same transaction. That transaction is restartable: this may throw RestartTransaction, and then runs again.
     */
    recordFailure(tx: Transaction, failure: FailureRecord): Promise<readonly Change[] | void>;
    /**
     * One page of a library scan, in subject id order after `cursor`. Leaves out subjects with a failure recorded on
     * their current input.
     */
    scanPage(libraryId: string, cursor: string | null, limit: number, scope: QueueScope): Promise<ScanPage>;
    /** Number of current failures per library id, over all the pipeline's kinds (libraries without failures may be missing). */
    countFailures(libraryIds: readonly string[]): Promise<Map<string, number>>;
    /** Current failures of one library, of all the pipeline's kinds, most recent first; all of them when `limit` is omitted. */
    listFailures(libraryId: string, limit?: number): Promise<PipelineFailure[]>;
    /**
     * Whether a retry may get a failure of `kind` past; `targeted` when the user aims it at chosen subjects rather than
     * all of them. Without it, every failure may be retried.
     */
    retryable?(kind: string | null, targeted: boolean): boolean;
    /**
     * Clears the failures of `subjects` that a retry may get past (as `retryable` tells), and returns those subjects to
     * run again. Without it, every failure is retried by running its subject on unchanged input. Its transaction is
     * restartable, as for `recordFailure`.
     */
    resetFailures?(tx: Transaction, subjects: readonly SubjectRef[], targeted: boolean): Promise<readonly SubjectRef[]>;
    /** How long the provider this pipeline calls in a library stays out of reach, in milliseconds; 0 when it can be called. */
    blockedMs?(libraryId: string): Promise<number>;
    /** Called after a run or a finished scan of a per-space pipeline, to act on the space once its queue drains. */
    settled?(libraryId: string, space: string): Promise<void>;
    /** Periodic upkeep, run by every process each time it checks whether the patrol is due. */
    patrol?(): Promise<void>;
}

/**
 * Implementation of a declared pipeline that reconciles one subject at a time. `reconcile` reads the current state
 * and does only the difference, so it can run any number of times. A thrown error is retried with backoff until
 * `maxAttempts`, then `recordFailure` stores it on the result rows.
 */
export interface SubjectPipelineHandler extends PipelineHandlerBase {
    /**
     * At most this many runs of the pipeline at once in one worker, for runs that need a lot of memory. The rest stay in
     * the queue rather than take a slot of the worker while they wait. Unlimited when omitted.
     */
    readonly concurrency?: number;
    reconcile(ctx: ReconcileContext): Promise<ReconcileResult>;
}

export interface BatchContext {
    readonly subjectKind: SubjectKind;
    readonly libraryId: string;
    readonly space: string | null;
    /** The claimed subject the batch starts from. */
    readonly head: string;
    readonly signal: AbortSignal;
    /**
     * Leases up to `limit` more due subjects of the same queue, without waiting for any. A subject whose previous run
     * was interrupted is not batched, as head or as one of these, since running it may take the worker down.
     */
    readonly claimMore: (limit: number) => Promise<string[]>;
    /** As ReconcileContext.fence, for one subject of the batch. */
    readonly fence: (tx: Transaction, subjectId: string, changes?: readonly Change[]) => Promise<void>;
}

/**
 * A pipeline that reconciles several subjects with one provider request. Returns a result per subject of the batch;
 * a thrown error retries all of them. An input error must not be returned for a whole batch: the handler has to find
 * the subject at fault, since rows that fail and retry stay batched.
 */
export interface BatchPipelineHandler extends PipelineHandlerBase {
    reconcileBatch(ctx: BatchContext): Promise<Map<string, ReconcileResult>>;
}

export type PipelineHandler = SubjectPipelineHandler | BatchPipelineHandler;

export type PipelineHandlers = Record<PipelineName, PipelineHandler>;
