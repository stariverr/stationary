/**
 * What a pipeline with several subject kinds does with its kinds' failures for the jobs page (docs/job_queue.md
 * "Subject kinds"): one count per library, and one list, most recent first.
 */
import type { PipelineFailure } from "@/infra/queue/types";

/** Adds up the failure counts of each kind per library. */
export function sumByLibrary(counts: readonly Map<string, number>[]): Map<string, number> {
    const total = new Map<string, number>();
    for (const count of counts) {
        for (const [libraryId, value] of count) total.set(libraryId, (total.get(libraryId) ?? 0) + value);
    }
    return total;
}

/** The failures of every kind, most recent first and then by subject id so paging is stable; at most `limit`. */
export function newestFirst(failures: PipelineFailure[], limit?: number): PipelineFailure[] {
    failures.sort((a, b) => (b.time && a.time ? Temporal.Instant.compare(b.time, a.time) : 0) || a.subjectId.localeCompare(b.subjectId));
    return limit === undefined ? failures : failures.slice(0, limit);
}
