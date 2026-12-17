import type { PipelineFailure, PipelineName, PipelineStatus, SubjectRef } from "@/types/pipeline";

/** How the jobs page groups pipelines, each group in the order its work flows. */
export const PIPELINE_GROUPS: readonly { key: "media" | "ai"; pipelines: readonly PipelineName[] }[] = [
    { key: "media", pipelines: ["download", "preview", "avatar"] },
    { key: "ai", pipelines: ["ai.describe", "ai.index", "ai.text", "ai.image"] },
];

/** The one state a pipeline is shown in, most pressing first. */
export type PipelineState = "blocked" | "failed" | "paused" | "active" | "idle";

export function hasWork(status: PipelineStatus): boolean {
    return status.scanning || status.queued > 0;
}

export function pipelineState(status: PipelineStatus, paused: boolean): PipelineState {
    if (status.blocked_seconds > 0) return "blocked";
    if (status.failed > 0) return "failed";
    if (hasWork(status)) return paused ? "paused" : "active";
    return "idle";
}

export const PIPELINE_STATE_DOT: Record<PipelineState, string> = {
    blocked: "bg-warning",
    failed: "bg-destructive",
    paused: "bg-muted-foreground",
    active: "bg-info",
    idle: "bg-muted-foreground/40",
};

/** Waiting work as the table and inspector show it: the queue count includes subjects being processed. */
export function waitingCount(status: PipelineStatus): number {
    return Math.max(0, status.queued - status.running);
}

export function formatWait(seconds: number, locale: string): string {
    const hours = seconds / 3600;
    if (hours >= 1)
        return new Intl.NumberFormat(locale, { style: "unit", unit: "hour", unitDisplay: "long", maximumFractionDigits: 0 }).format(
            Math.floor(hours),
        );
    return new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "long" }).format(
        Math.max(1, Math.ceil(seconds / 60)),
    );
}

/** Identifies a subject across kinds: a pipeline with several kinds lists failures of each. */
export function subjectKey(subject: SubjectRef): string {
    return `${subject.subject_kind}:${subject.subject_id}`;
}

/** The file of a media a download failed on, named as the media editor names it (`media.roles.*`). */
const FILE_ROLES = { media_original: "original", media_caption: "caption", media_cover: "cover" } as const;
export type FailedFileRole = (typeof FILE_ROLES)[keyof typeof FILE_ROLES];

/**
 * Which file of its media a failure is about, for a pipeline that works on each file of a media; null for one whose
 * subject is the media itself or not a media at all.
 */
export function failedFileRole(failure: Pick<PipelineFailure, "subject_kind">): FailedFileRole | null {
    return failure.subject_kind in FILE_ROLES ? FILE_ROLES[failure.subject_kind as keyof typeof FILE_ROLES] : null;
}

/** The media whose editor fixes a failure: the media the failed subject is or belongs to; null when there is none. */
export function failureEditMediaId(failure: Pick<PipelineFailure, "media">): string | null {
    return failure.media?.id ?? null;
}
