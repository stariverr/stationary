import type { PipelineName } from "@/types/pipeline";

/**
 * Query keys of all server data, one factory per resource. Every key starts with the resource name,
 * then the kind of query (`list`, `detail`, ...), then its parameters, so invalidating a prefix
 * (`postKeys.all`, `postKeys.lists()`) reaches every query below it.
 */

export const userKeys = {
    all: ["user"] as const,
    profile: () => [...userKeys.all, "profile"] as const,
};

export const libraryKeys = {
    all: ["libraries"] as const,
    list: () => [...libraryKeys.all, "list"] as const,
};

export const tagKeys = {
    all: ["tags"] as const,
    list: (libraryId: string | null) => [...tagKeys.all, "list", libraryId] as const,
};

export const postKeys = {
    all: ["posts"] as const,
    lists: () => [...postKeys.all, "list"] as const,
    list: (params: object) => [...postKeys.lists(), params] as const,
    detail: (id: string | null) => [...postKeys.all, "detail", id] as const,
    context: (id: string | null) => [...postKeys.all, "context", id] as const,
    answers: (id: string | null) => [...postKeys.all, "answers", id] as const,
    conversationReplies: (id: string | null) => [...postKeys.all, "conversation-replies", id] as const,
    conversation: (id: string | null) => [...postKeys.all, "conversation", id] as const,
    authors: (params: object) => [...postKeys.all, "authors", params] as const,
    media: (id: string | null) => [...postKeys.all, "media", id] as const,
    mediaPage: (id: string | null, params: object) => [...postKeys.media(id), params] as const,
};

export const mediaKeys = {
    all: ["media"] as const,
    lists: () => [...mediaKeys.all, "list"] as const,
    list: (params: object) => [...mediaKeys.lists(), params] as const,
    detail: (id: string | null) => [...mediaKeys.all, "detail", id] as const,
};

/** Notes of one post or media item (docs/content_model.zh-Hans.md "5.5 备注"). */
export const noteKeys = {
    all: ["notes"] as const,
    list: (type: "post" | "media", id: string | null) => [...noteKeys.all, type, id] as const,
};

export const trashKeys = {
    all: ["trash"] as const,
    list: (params: object) => [...trashKeys.all, "list", params] as const,
};

export const draftKeys = {
    all: ["drafts"] as const,
    files: (libraryId: string | null) => [...draftKeys.all, "files", libraryId] as const,
};

export const pipelineKeys = {
    all: ["pipelines"] as const,
    status: (libraryId: string | null) => [...pipelineKeys.all, "status", libraryId] as const,
    failures: (libraryId: string | null) => [...pipelineKeys.all, "failures", libraryId] as const,
    pipelineFailures: (libraryId: string | null, pipeline: PipelineName | null) => [...pipelineKeys.failures(libraryId), pipeline] as const,
    pipelineFailuresForCount: (libraryId: string | null, pipeline: PipelineName | null, failedCount: number) =>
        [...pipelineKeys.pipelineFailures(libraryId, pipeline), failedCount] as const,
};
