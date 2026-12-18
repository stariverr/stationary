import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { PipelineFailureGroupSchema } from "@/types/pipeline";
import { MediaType } from "@/types/post";
import { failedFileRole, failureEditMediaId, failureTitle, subjectKey } from "./pipelines";

/** A failure group as GET /jobs/pipelines/:library_id/:pipeline/failures returns it for `download`. */
const group = v.parse(PipelineFailureGroupSchema, {
    kind: "SOURCE_UNAVAILABLE",
    count: 5,
    retryable: false,
    item_retryable: true,
    items: [
        {
            subject_kind: "media_original",
            subject_id: "original-1",
            label: null,
            error: "404",
            time: null,
            media: { id: "media-1", type: "VIDEO", position: 1 },
            inline_image: null,
            post: { id: "post-1", url: null, title: "A post" },
        },
        {
            subject_kind: "media_cover",
            subject_id: "cover-1",
            label: null,
            error: "404",
            time: null,
            media: { id: "media-1", type: "VIDEO", position: 1 },
            inline_image: null,
            post: { id: "post-1", url: null, title: "A post" },
        },
        {
            subject_kind: "media_caption",
            subject_id: "caption-2",
            label: "Clip",
            error: "404",
            time: null,
            media: { id: "media-2", type: "VIDEO", position: 2 },
            inline_image: null,
            post: { id: "post-1", url: null, title: "A post" },
        },
        {
            subject_kind: "inline_image",
            subject_id: "image-3",
            label: null,
            error: "404",
            time: null,
            media: null,
            inline_image: { id: "image-3", position: 3 },
            post: { id: "post-2", url: null, title: "An answer" },
        },
        {
            subject_kind: "post_cover",
            subject_id: "post-cover-4",
            label: null,
            error: "404",
            time: null,
            media: null,
            inline_image: null,
            post: { id: "post-3", url: null, title: "A column" },
        },
    ],
});

/** Returns the key itself, so names can be checked without the locale files. */
const t = (key: string) => key;

describe("failures listed on the jobs page", () => {
    test("are listed per file: two files of one media are two items, each naming its file", () => {
        expect(group.items.map(subjectKey)).toEqual([
            "media_original:original-1",
            "media_cover:cover-1",
            "media_caption:caption-2",
            "inline_image:image-3",
            "post_cover:post-cover-4",
        ]);
        expect(new Set(group.items.map(subjectKey)).size).toBe(group.items.length);
        expect(group.items.map(failedFileRole)).toEqual(["original", "cover", "caption", null, null]);
    });

    test("open the editor of the media the failed file belongs to; an inline image and a post cover have none", () => {
        expect(group.items.map(failureEditMediaId)).toEqual(["media-1", "media-1", "media-2", null, null]);
    });

    test("name a failed inline image by its post and its place in the post's description, and a post cover by its post", () => {
        expect(group.items.map((failure) => failureTitle(failure, t))).toEqual([
            "A post · #1 common.media_type_video · media.roles.original",
            "A post · #1 common.media_type_video · media.roles.cover",
            "Clip · media.roles.caption",
            "An answer · #3 jobs.inspector.inline_image",
            "A column · jobs.inspector.post_cover",
        ]);
        const image = group.items[3]!;
        expect(failureTitle({ ...image, inline_image: { id: "image-3", position: null }, post: null }, t)).toBe(
            "jobs.inspector.inline_image",
        );
        expect(failureTitle({ ...group.items[4]!, post: null }, t)).toBe("jobs.inspector.post_cover");
    });

    test("of a subject that is no file or no media name no file, and only a media opens an editor", () => {
        expect(failedFileRole({ subject_kind: "media" })).toBeNull();
        expect(failureEditMediaId({ media: { id: "media-3", type: MediaType.IMAGE, position: 1 } })).toBe("media-3");
        expect(failedFileRole({ subject_kind: "author" })).toBeNull();
        expect(failureEditMediaId({ media: null })).toBeNull();
    });

    test("the inspector lists each file and hands its media to the editor the jobs page opens", async () => {
        const inspector = await Bun.file("app/components/jobs/PipelineInspector.vue").text();
        const page = await Bun.file("app/pages/jobs.vue").text();

        expect(inspector).toContain(':key="subjectKey(failure)"');
        expect(inspector).toContain("nameFailure(failure, t)");
        // An inline image's or a post cover's failure links to its post, which shows the image.
        expect(inspector).toContain(':to="`/posts/${failure.post.id}`"');
        expect(inspector).toContain('v-if="failureEditMediaId(failure)"');
        expect(inspector).toContain("@click=\"emit('edit', failureEditMediaId(failure)!)\"");
        expect(page).toContain('@edit="editingMediaId = $event"');
        expect(page).toContain(':initial-media-id="editingMediaId"');
        expect(page).toContain(':media-list="editingMediaId ? [{ id: editingMediaId }] : []"');
    });
});
