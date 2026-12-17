import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { PipelineFailureGroupSchema } from "@/types/pipeline";
import { MediaType } from "@/types/post";
import { failedFileRole, failureEditMediaId, subjectKey } from "./pipelines";

/** A failure group as GET /jobs/pipelines/:library_id/:pipeline/failures returns it for `download`. */
const group = v.parse(PipelineFailureGroupSchema, {
    kind: "SOURCE_UNAVAILABLE",
    count: 3,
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
            post: { id: "post-1", url: null, title: "A post" },
        },
        {
            subject_kind: "media_cover",
            subject_id: "cover-1",
            label: null,
            error: "404",
            time: null,
            media: { id: "media-1", type: "VIDEO", position: 1 },
            post: { id: "post-1", url: null, title: "A post" },
        },
        {
            subject_kind: "media_caption",
            subject_id: "caption-2",
            label: "Clip",
            error: "404",
            time: null,
            media: { id: "media-2", type: "VIDEO", position: 2 },
            post: { id: "post-1", url: null, title: "A post" },
        },
    ],
});

describe("failures listed on the jobs page", () => {
    test("are listed per file: two files of one media are two items, each naming its file", () => {
        expect(group.items.map(subjectKey)).toEqual(["media_original:original-1", "media_cover:cover-1", "media_caption:caption-2"]);
        expect(new Set(group.items.map(subjectKey)).size).toBe(group.items.length);
        expect(group.items.map(failedFileRole)).toEqual(["original", "cover", "caption"]);
    });

    test("open the editor of the media the failed file belongs to", () => {
        expect(group.items.map(failureEditMediaId)).toEqual(["media-1", "media-1", "media-2"]);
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
        expect(inspector).toContain("const role = failedFileRole(failure);");
        expect(inspector).toContain('v-if="failureEditMediaId(failure)"');
        expect(inspector).toContain("@click=\"emit('edit', failureEditMediaId(failure)!)\"");
        expect(page).toContain('@edit="editingMediaId = $event"');
        expect(page).toContain(':initial-media-id="editingMediaId"');
        expect(page).toContain(':media-list="editingMediaId ? [{ id: editingMediaId }] : []"');
    });
});
