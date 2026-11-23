import type { Ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import type { ApiResponse } from "@/types/api";
import type { LibraryPipelines, PipelineFailureGroup, PipelineName } from "@/types/pipeline";

const STATUS_POLL_MS = 5000;

const statusKey = (libraryId: string | null) => ["pipelines", libraryId];

export interface RetryFailuresOptions {
    subjectIds?: string[];
    kind?: string | null;
}

/** Pipeline status of a library, polled while the tab is visible, with the actions the jobs page offers on it. */
export function useLibraryPipelines(libraryId: Ref<string | null>) {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: computed(() => statusKey(libraryId.value)),
        enabled: computed(() => libraryId.value !== null),
        refetchInterval: STATUS_POLL_MS,
        queryFn: async () => {
            const res = await useApi<ApiResponse<LibraryPipelines>>("/jobs/pipelines", { query: { library_id: libraryId.value } });
            if (!res?.data) throw new Error(res?.message);
            return res.data;
        },
    });

    const refresh = async () => {
        await queryClient.invalidateQueries({ queryKey: statusKey(libraryId.value) });
        await queryClient.invalidateQueries({ queryKey: ["pipeline-failures", libraryId.value] });
    };

    const setPaused = async (paused: boolean) => {
        await useApi(`/jobs/pipelines/${libraryId.value}/paused`, { method: "PUT", body: { paused } });
        await refresh();
    };

    /** Queues failures of a pipeline again (all retryable failures, one group, or specific subjects); resolves to how many were queued. */
    const retryFailed = async (pipeline: PipelineName, options?: RetryFailuresOptions) => {
        const body: Record<string, unknown> = {};
        if (options?.subjectIds?.length) body.subject_ids = options.subjectIds;
        if (options?.kind !== undefined) body.kind = options.kind;
        const res = await useApi<ApiResponse<{ retried: number }>>(`/jobs/pipelines/${libraryId.value}/${pipeline}/retry-failed`, {
            method: "POST",
            body,
        });
        await refresh();
        return res?.data?.retried ?? 0;
    };

    return { query, setPaused, retryFailed };
}

export const PIPELINE_FAILURE_PAGE_SIZE = 50;

/** Recent failures of one pipeline grouped by kind; refetched whenever the failure count it was loaded for changes. */
export function usePipelineFailures(libraryId: Ref<string | null>, pipeline: Ref<PipelineName | null>, failedCount: Ref<number>) {
    return useQuery({
        queryKey: computed(() => ["pipeline-failures", libraryId.value, pipeline.value, failedCount.value]),
        enabled: computed(() => libraryId.value !== null && pipeline.value !== null && failedCount.value > 0),
        // Keeps the list in place while a changed count reloads it, but not across pipelines.
        placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === pipeline.value ? previous : undefined),
        queryFn: async () => {
            const res = await useApi<ApiResponse<{ groups: PipelineFailureGroup[] }>>(
                `/jobs/pipelines/${libraryId.value}/${pipeline.value}/failures`,
                { query: { limit: PIPELINE_FAILURE_PAGE_SIZE } },
            );
            return res?.data?.groups ?? [];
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
    const res = await useApi<ApiResponse<{ groups: PipelineFailureGroup[] }>>(`/jobs/pipelines/${libraryId}/${pipeline}/failures`, {
        query: {
            limit,
            offset,
            kind: kind ?? "",
        },
    });
    return res?.data?.groups[0] ?? null;
}
