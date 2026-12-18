import * as v from "valibot";
import { MediaTypeSchema } from "./post";

export const PipelineNameSchema = v.picklist(["download", "avatar", "preview", "ai.describe", "ai.index", "ai.text", "ai.image"]);
export type PipelineName = v.InferOutput<typeof PipelineNameSchema>;

/** One pipeline in one library, as returned by GET /jobs/pipelines. */
export const PipelineStatusSchema = v.object({
    pipeline: PipelineNameSchema,
    /** Subjects waiting or running. */
    queued: v.number(),
    running: v.number(),
    /** Subjects waiting to retry after a failed attempt. */
    retrying: v.number(),
    /** Subjects whose failure was recorded and still applies. */
    failed: v.number(),
    /** A library scan is under way, so `queued` may still grow. */
    scanning: v.boolean(),
    /** How long the oldest queued row has been waiting. */
    oldest_seconds: v.number(),
    /** How long the provider of this pipeline stays out of reach; 0 when it can be called. */
    blocked_seconds: v.number(),
});
export type PipelineStatus = v.InferOutput<typeof PipelineStatusSchema>;

/** GET /jobs/pipelines for one library. */
export const LibraryPipelinesSchema = v.object({
    /** The library's background work is on hold: nothing new starts until it is resumed. */
    paused: v.boolean(),
    pipelines: v.array(PipelineStatusSchema),
});
export type LibraryPipelines = v.InferOutput<typeof LibraryPipelinesSchema>;

/**
 * What a pipeline works on (docs/job_queue.md "Subject kinds"): a media, an author, one file of a media, or an inline
 * image or the cover of a post.
 */
export const SubjectKindSchema = v.picklist([
    "media",
    "author",
    "media_original",
    "media_caption",
    "media_cover",
    "inline_image",
    "post_cover",
]);
export type SubjectKind = v.InferOutput<typeof SubjectKindSchema>;

/** A subject named by its kind and id, as POST /jobs/pipelines/:library_id/:pipeline/retry-failed takes it. */
export interface SubjectRef {
    subject_kind: SubjectKind;
    subject_id: string;
}

export const PipelineFailureSchema = v.object({
    subject_kind: SubjectKindSchema,
    subject_id: v.string(),
    label: v.nullable(v.string()),
    error: v.string(),
    time: v.nullable(v.string()),
    /** The media a subject is or belongs to: its type and 1-based place in its post, to name one without a title. */
    media: v.nullable(v.object({ id: v.string(), type: MediaTypeSchema, position: v.number() })),
    /** The inline image a subject is: its 1-based place among the images of its post's description, to name it. */
    inline_image: v.nullable(v.object({ id: v.string(), position: v.nullable(v.number()) })),
    /** The post of that media, inline image or post cover. */
    post: v.nullable(v.object({ id: v.string(), url: v.nullable(v.string()), title: v.nullable(v.string()) })),
});
export type PipelineFailure = v.InferOutput<typeof PipelineFailureSchema>;

/** Failures of one kind, as GET /jobs/pipelines/:library_id/:pipeline/failures groups them, the largest first. */
export const PipelineFailureGroupSchema = v.object({
    /** A SourceErrorKind for `download`; null for a pipeline that does not classify its failures. */
    kind: v.nullable(v.string()),
    count: v.number(),
    /** Whether retrying the whole group may get past its failures. */
    retryable: v.boolean(),
    /** Whether retrying chosen ones may: a user can know that a source the platform dropped is back. */
    item_retryable: v.boolean(),
    /** The most recent ones. */
    items: v.array(PipelineFailureSchema),
});
export type PipelineFailureGroup = v.InferOutput<typeof PipelineFailureGroupSchema>;
