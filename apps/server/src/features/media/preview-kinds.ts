/**
 * The subject kinds of `preview` (docs/job_queue.md "Subject kinds"): what each kind supplies to the pipeline, which
 * owns opening a source, rendering, writing preview and failure rows, scans and failure lists (preview-pipeline.ts).
 */
import type { SQL } from "drizzle-orm";
import type { InlineImagePreview, MediaPreview, MediaType, PostCoverPreview } from "@/db/schema";
import { postImageKindsOf } from "@/features/post/post-images";
import type { DbClient } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { kindsOf, type Aspect, type SubjectKind } from "@/infra/queue/pipelines";
import type { PipelineFailure, SubjectRef } from "@/infra/queue/types";
import type { PreviewProfile } from "@/lib/utils/preview_profiles";
import type { Owners } from "./composition";
import { mediaPreviewKind } from "./preview";

/** The file a subject's previews are rendered from, and whether it is decoded as an image or as a video frame. */
export interface PreviewSource {
    fileId: string;
    path: string;
    bucket: string;
    renderAs: MediaType.IMAGE | MediaType.VIDEO;
}

/**
 * A table of previews: one row per subject and size, holding a rendered file or the final failure to render it, both
 * for `source_file_id` at `recipe_version` (docs/job_queue.md "Adding a subject kind").
 */
export type PreviewTable = typeof MediaPreview | typeof InlineImagePreview | typeof PostCoverPreview;

export interface PreviewKind<Size extends string = string> {
    readonly table: PreviewTable;
    /** The column of `table` that names the subject. */
    readonly subject: typeof MediaPreview.media_id | typeof InlineImagePreview.inline_image_id | typeof PostCoverPreview.post_cover_id;
    /** Its sizes, in the order they are rendered, each with its profile. */
    readonly profiles: Readonly<Record<Size, PreviewProfile>>;
    /** Bumped when its output changes; a preview made with another version is rendered again. */
    readonly recipeVersion: number;
    /** `<kind>.content`, what restoring its owners reports, so their previews are checked again. */
    readonly contentAspect: Aspect;
    /**
     * What its previews are to the pipelines that read them, or null when none does. Reported once a run ends, even
     * with nothing to do or after a final failure: a reader waits while the subject is queued here.
     */
    readonly output: Aspect | null;
    /**
     * The preview source of each subject among `ids` whose owners are live (not deleted, not in the trash): null when
     * it has nothing to render from. Subjects of other owners are missing.
     */
    sources(client: DbClient, ids: readonly string[]): Promise<Map<string, PreviewSource | null>>;
    /** Live subjects of a library by id after `cursor`, at most `limit`, for a scan. */
    page(libraryId: string, cursor: string | null, limit: number): Promise<string[]>;
    /** Every subject of a library, live or not, as a subquery of ids, to clear their previews. */
    inLibrary(client: DbClient, libraryId: string): SQL;
    /** The subjects of `owners`. */
    subjectsOf(client: DbClient, owners: Owners): Promise<string[]>;
    /** Live subjects with a failure recorded, per library. */
    countFailures(libraryIds: readonly string[]): Promise<Map<string, number>>;
    /** Those subjects of one library, named for the jobs page, most recent first. */
    listFailures(libraryId: string, limit?: number): Promise<PipelineFailure[]>;
}

export type PreviewKindName = "media" | "inline_image" | "post_cover";

export const PREVIEW_KINDS: Record<PreviewKindName, PreviewKind> = {
    media: mediaPreviewKind,
    ...postImageKindsOf("preview"),
};

/** The kinds in the order they are declared, the order their queues are locked in. */
const ORDER = kindsOf("preview") as PreviewKindName[];

export function previewKind(subjectKind: SubjectKind): PreviewKind {
    const kind = PREVIEW_KINDS[subjectKind as PreviewKindName];
    if (!kind) throw new Error(`preview has no subject kind ${subjectKind}`);
    return kind;
}

/**
 * Reports the content of every kind's subjects of `owners`, kind by kind in lock order, so `preview` checks them
 * against their current source: after a restore from the trash, which runs skipped meanwhile.
 */
export async function reportPreviews(client: DbClient, owners: Owners, priority: number): Promise<void> {
    for (const subjectKind of ORDER) {
        const kind = PREVIEW_KINDS[subjectKind];
        await markChanged(client, kind.contentAspect, await kind.subjectsOf(client, owners), priority);
    }
}

/** The subjects of every kind that `owners` own, kind by kind in lock order, as download's subjectsOf finds its own. */
export async function previewSubjectsOf(client: DbClient, owners: Owners): Promise<SubjectRef[]> {
    const subjects: SubjectRef[] = [];
    for (const subjectKind of ORDER) {
        const ids = await PREVIEW_KINDS[subjectKind].subjectsOf(client, owners);
        subjects.push(...ids.map((subjectId) => ({ subjectKind, subjectId })));
    }
    return subjects;
}
