import type { Ref } from "vue";
import { partialMatchKey, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { pipelineKeys } from "@/queries/keys";
import {
    LibraryPipelinesSchema,
    PipelineFailureGroupSchema,
    type LibraryPipelines,
    type PipelineFailureGroup,
    type PipelineName,
    type SubjectRef,
} from "@/types/pipeline";
import { apiResponseSchema, ApiSuccessResponseSchema, ensureData, ensureSuccess, useApi, useApiClient } from "./useApi";

const STATUS_POLL_MS = 5000;

const LibraryPipelinesResponseSchema = apiResponseSchema(LibraryPipelinesSchema);
const PipelineFailureGroupsResponseSchema = apiResponseSchema(v.object({ groups: v.array(PipelineFailureGroupSchema) }));
const RetryFailedResponseSchema = apiResponseSchema(v.object({ retried: v.number() }));

/**
 * Pipeline status of a library, polled every `refetchInterval` while the tab is visible. The jobs page and the
 * provider notice share it, each polling at its own pace.
 */
export function usePipelineStatusQuery<T = LibraryPipelines>(
    libraryId: Ref<string | null>,
    options: { enabled?: Ref<boolean>; refetchInterval: number; retry?: boolean; select?: (data: LibraryPipelines) => T },
) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => pipelineKeys.status(libraryId.value)),
        enabled: computed(() => libraryId.value !== null && (options.enabled?.value ?? true)),
        refetchInterval: options.refetchInterval,
        retry: options.retry,
        select: options.select,
        queryFn: async () => {
            const res = await api("/jobs/pipelines", {
                query: { library_id: libraryId.value },
                schema: LibraryPipelinesResponseSchema,
            });
            return ensureData(res, "Failed to load pipeline status");
        },
    });
}

export interface RetryFailuresOptions {
    subjects?: SubjectRef[];
    kind?: string | null;
}

/** Pipeline status of a library, polled while the tab is visible, with the actions the jobs page offers on it. */
export function useLibraryPipelines(libraryId: Ref<string | null>) {
    const queryClient = useQueryClient();

    const query = usePipelineStatusQuery(libraryId, { refetchInterval: STATUS_POLL_MS });

    const refresh = async () => {
        await queryClient.invalidateQueries({ queryKey: pipelineKeys.status(libraryId.value) });
        await queryClient.invalidateQueries({ queryKey: pipelineKeys.failures(libraryId.value) });
    };

    const setPaused = async (paused: boolean) => {
        const res = await useApi(`/jobs/pipelines/${libraryId.value}/paused`, {
            method: "PUT",
            body: { paused },
            schema: ApiSuccessResponseSchema,
        });
        ensureSuccess(res, "Failed to update library pause state");
        await refresh();
    };

    /** Queues failures of a pipeline again (all retryable failures, one group, or specific subjects); resolves to how many were queued. */
    const retryFailed = async (pipeline: PipelineName, options?: RetryFailuresOptions) => {
        const body: Record<string, unknown> = {};
        if (options?.subjects?.length) body.subjects = options.subjects;
        if (options?.kind !== undefined) body.kind = options.kind;
        const res = await useApi(`/jobs/pipelines/${libraryId.value}/${pipeline}/retry-failed`, {
            method: "POST",
            body,
            schema: RetryFailedResponseSchema,
        });
        const data = ensureData(res, "Failed to retry pipeline failures");
        await refresh();
        return data.retried;
    };

    return { query, setPaused, retryFailed };
}

export const PIPELINE_FAILURE_PAGE_SIZE = 50;

/** Recent failures of one pipeline grouped by kind; refetched whenever the failure count it was loaded for changes. */
export function usePipelineFailures(libraryId: Ref<string | null>, pipeline: Ref<PipelineName | null>, failedCount: Ref<number>) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => pipelineKeys.pipelineFailuresForCount(libraryId.value, pipeline.value, failedCount.value)),
        enabled: computed(() => libraryId.value !== null && pipeline.value !== null && failedCount.value > 0),
        // Keeps the list in place while a changed count reloads it, but not across pipelines.
        placeholderData: (previous, previousQuery) =>
            previousQuery && partialMatchKey(previousQuery.queryKey, pipelineKeys.pipelineFailures(libraryId.value, pipeline.value))
                ? previous
                : undefined,
        queryFn: async () => {
            const res = await api(`/jobs/pipelines/${libraryId.value}/${pipeline.value}/failures`, {
                query: { limit: PIPELINE_FAILURE_PAGE_SIZE },
                schema: PipelineFailureGroupsResponseSchema,
            });
            return ensureData(res, "Failed to load pipeline failures").groups;
        },
    });
}

/** Loads the next page of failures for a specific kind group (`null` means the unclassified group). */
export async function fetchPipelineFailureGroupPage(
    libraryId: string,
    pipeline: PipelineName,
    kind: string | null,
    offset: number,
    limit = PIPELINE_FAILURE_PAGE_SIZE,
): Promise<PipelineFailureGroup | null> {
    const res = await useApi(`/jobs/pipelines/${libraryId}/${pipeline}/failures`, {
        query: {
            limit,
            offset,
            kind: kind ?? "",
        },
        schema: PipelineFailureGroupsResponseSchema,
    });
    return ensureData(res, "Failed to load pipeline failures").groups[0] ?? null;
}
