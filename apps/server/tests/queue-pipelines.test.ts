import { describe, expect, test } from "bun:test";
import { avatarOrigin } from "@/features/author/avatar-pipeline";
import {
    Aspect,
    PIPELINES,
    PIPELINE_NAMES,
    assertDeclarations,
    parseQueueName,
    pipelinesReading,
    queueLockOrder,
    queueName,
    readersOf,
    scanQueueName,
} from "@/infra/queue/pipelines";

describe("pipeline declarations", () => {
    test("the declared pipelines are consistent", () => {
        expect(() => assertDeclarations(PIPELINES)).not.toThrow();
    });

    test("a cycle through outputs and inputs is rejected", () => {
        expect(() =>
            assertDeclarations({
                a: { kinds: { media: [Aspect.MEDIA_COVER] }, outputs: [Aspect.MEDIA_CONTENT] },
                b: { kinds: { media: [Aspect.MEDIA_CONTENT] }, outputs: [Aspect.MEDIA_COVER] },
            }),
        ).toThrow("cycle");
    });

    test("a kind reads only its own aspects and the library's", () => {
        expect(() => assertDeclarations({ a: { kinds: { media_original: [Aspect.MEDIA_CONTENT] }, outputs: [] } })).toThrow(
            "queues its media_original rows on media.content",
        );
        expect(() => assertDeclarations({ a: { kinds: { media: [Aspect.LIBRARY_SPACES] }, outputs: [] } })).not.toThrow();
    });

    test("a pipeline has a queue per kind or per space, not both", () => {
        expect(() =>
            assertDeclarations({ a: { kinds: { media: [] }, queuePerKind: true, perSpace: "textEmbedding", outputs: [] } }),
        ).toThrow("per kind and per space");
    });

    test("aspects route to the kinds that read them", () => {
        expect(readersOf(Aspect.MEDIA_ORIGINAL_SOURCE)).toEqual([{ pipeline: "download", subjectKind: "media_original" }]);
        expect(readersOf(Aspect.MEDIA_CAPTION_SOURCE)).toEqual([{ pipeline: "download", subjectKind: "media_caption" }]);
        expect(readersOf(Aspect.MEDIA_COVER_SOURCE)).toEqual([{ pipeline: "download", subjectKind: "media_cover" }]);
        expect(readersOf(Aspect.INLINE_IMAGE_SOURCE)).toEqual([{ pipeline: "download", subjectKind: "inline_image" }]);
        // An inline image's original is rendered by its own kind, and its preview read by no pipeline.
        expect(readersOf(Aspect.INLINE_IMAGE_CONTENT)).toEqual([{ pipeline: "preview", subjectKind: "inline_image" }]);
        // So is a post cover's, kept apart from inline images.
        expect(readersOf(Aspect.POST_COVER_SOURCE)).toEqual([{ pipeline: "download", subjectKind: "post_cover" }]);
        expect(readersOf(Aspect.POST_COVER_CONTENT)).toEqual([{ pipeline: "preview", subjectKind: "post_cover" }]);
        expect(pipelinesReading(Aspect.MEDIA_CONTENT)).toEqual(["preview"]);
        expect(pipelinesReading(Aspect.MEDIA_COVER)).toEqual(["preview"]);
        expect(pipelinesReading(Aspect.MEDIA_PREVIEW)).toEqual(["ai.describe", "ai.image"]);
        expect(pipelinesReading(Aspect.MEDIA_DESCRIPTION)).toEqual(["ai.index"]);
        expect(pipelinesReading(Aspect.MEDIA_SEARCH_DOC)).toEqual(["ai.text"]);
        expect(pipelinesReading(Aspect.LIBRARY_SPACES)).toEqual(["ai.text", "ai.image"]);
    });

    test("pipelines are declared in dependency order, which the queue's lock order relies on", () => {
        PIPELINE_NAMES.forEach((pipeline, index) => {
            for (const output of PIPELINES[pipeline].outputs) {
                for (const reader of pipelinesReading(output)) expect(PIPELINE_NAMES.indexOf(reader)).toBeGreaterThan(index);
            }
        });
    });

    test("a scan locks before its queue, a kind's queue in declaration order, and a pipeline before its readers", () => {
        const order = [
            scanQueueName("download", { subjectKind: "media_original" }),
            queueName("download", { subjectKind: "media_original" }),
            scanQueueName("download", { subjectKind: "media_caption" }),
            queueName("download", { subjectKind: "media_caption" }),
            queueName("download", { subjectKind: "media_cover" }),
            scanQueueName("download", { subjectKind: "inline_image" }),
            queueName("download", { subjectKind: "inline_image" }),
            scanQueueName("download", { subjectKind: "post_cover" }),
            queueName("download", { subjectKind: "post_cover" }),
            scanQueueName("preview", { subjectKind: "media" }),
            queueName("preview", { subjectKind: "media" }),
            scanQueueName("preview", { subjectKind: "inline_image" }),
            queueName("preview", { subjectKind: "inline_image" }),
            scanQueueName("preview", { subjectKind: "post_cover" }),
            queueName("preview", { subjectKind: "post_cover" }),
            scanQueueName("ai.text", { space: "s" }),
            queueName("ai.text", { space: "s" }),
        ];
        expect(order.map(queueLockOrder)).toEqual(order.map(queueLockOrder).toSorted((a, b) => a - b));
        expect(new Set(order.map(queueLockOrder)).size).toBe(order.length);
    });

    test("queue names round-trip", () => {
        expect(queueName("preview", { subjectKind: "media" })).toBe("preview:media");
        expect(queueName("preview", { subjectKind: "inline_image" })).toBe("preview:inline_image");
        expect(queueName("download", { subjectKind: "post_cover" })).toBe("download:post_cover");
        expect(parseQueueName("scan:preview:post_cover")).toEqual({
            pipeline: "preview",
            subjectKind: "post_cover",
            scan: true,
            space: null,
        });
        expect(parseQueueName("scan:download:inline_image")).toEqual({
            pipeline: "download",
            subjectKind: "inline_image",
            scan: true,
            space: null,
        });
        expect(queueName("download", { subjectKind: "media_cover" })).toBe("download:media_cover");
        expect(queueName("avatar")).toBe("avatar");
        expect(parseQueueName("preview:media")).toEqual({ pipeline: "preview", subjectKind: "media", scan: false, space: null });
        expect(parseQueueName("scan:download:media_caption")).toEqual({
            pipeline: "download",
            subjectKind: "media_caption",
            scan: true,
            space: null,
        });
        expect(parseQueueName(scanQueueName("avatar"))).toEqual({ pipeline: "avatar", subjectKind: "author", scan: true, space: null });
        expect(parseQueueName(queueName("ai.text", { space: "s1" }))).toEqual({
            pipeline: "ai.text",
            subjectKind: "media",
            scan: false,
            space: "s1",
        });
        expect(parseQueueName(scanQueueName("ai.image", { space: "s2" }))).toEqual({
            pipeline: "ai.image",
            subjectKind: "media",
            scan: true,
            space: "s2",
        });
        expect(parseQueueName("scan:unknown")).toBeNull();
        // A per-space pipeline always names its space, and only those do.
        expect(parseQueueName("ai.text")).toBeNull();
        expect(parseQueueName("avatar:s1")).toBeNull();
        // A pipeline with a queue per kind always names a kind it has; the names before kinds are not queues any more.
        expect(parseQueueName("download")).toBeNull();
        expect(parseQueueName("preview")).toBeNull();
        expect(parseQueueName("preview:media_cover")).toBeNull();
        expect(parseQueueName("cover")).toBeNull();
    });

    test("a kind the pipeline does not have has no queue", () => {
        expect(() => queueName("download")).toThrow("no subject kind");
        expect(() => queueName("preview")).toThrow("no subject kind");
        expect(() => queueName("preview", { subjectKind: "author" })).toThrow("no subject kind");
    });
});

describe("avatarOrigin", () => {
    test("a file to copy takes precedence over a URL", () => {
        expect(avatarOrigin({ avatar_source_file_id: "f1", avatar_source_url: "https://a" })).toBe("file:f1");
        expect(avatarOrigin({ avatar_source_file_id: null, avatar_source_url: "https://a" })).toBe("url:https://a");
        expect(avatarOrigin({ avatar_source_file_id: null, avatar_source_url: null })).toBeNull();
    });
});
