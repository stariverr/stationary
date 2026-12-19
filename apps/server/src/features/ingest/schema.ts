import * as v from "valibot";

import { MediaType, ORIGINAL_KINDS, PostFormat, PostKind, PostRefKind, PostSource } from "@/db/schema";
import { INLINE_IMAGE_EID } from "@stationary/markdown";
import { compositionError } from "@/lib/validation/media-composition";

const isHttpUrl = (value: string) => {
    try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
};

const OptionalHttpUrlSchema = v.optional(
    v.nullable(
        v.pipe(
            v.string(),
            v.trim(),
            v.check((value) => value === "" || isHttpUrl(value), "url must be a valid http or https URL"),
        ),
    ),
);

export const AuthorSchema = v.object({
    name: v.optional(v.string(), ""),
    short_id: v.optional(v.string()),
    external_id: v.optional(v.string()),
    avatar_file_url: OptionalHttpUrlSchema,
    signature: v.optional(v.nullable(v.string())),
});

export const TimestampSchema = v.pipe(
    v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === null || val === "" ? undefined : val)),
            v.optional(v.string()),
        ),
    ),
    v.transform((val) => {
        if (val === undefined) return undefined;
        if (typeof val === "string" && /^\d+$/.test(val)) {
            const num = Number.parseInt(val, 10);
            if (val.length === 10) return Temporal.Instant.fromEpochMilliseconds(num * 1000);
            if (val.length === 13) return Temporal.Instant.fromEpochMilliseconds(num);
            return Temporal.Instant.fromEpochMilliseconds(num);
        }
        return Temporal.Instant.from(val as string);
    }),
);

const SourceUrlSchema = v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, "url is required"),
    v.check(isHttpUrl, "url must be a valid http or https URL"),
);
/**
 * Where a source can be downloaded from: one URL, or several in order of preference, which the download tries in turn
 * when one cannot be fetched (platforms often offer mirrors of the same file). Read as the list, without duplicates.
 */
const SourceUrlsSchema = v.pipe(
    v.union([
        v.pipe(
            SourceUrlSchema,
            v.transform((url) => [url]),
        ),
        v.array(SourceUrlSchema),
    ]),
    v.minLength(1, "url is required"),
    v.transform((urls) => [...new Set(urls)]),
);
/** An imported source as read: its `url` given as the list `urls`. */
const withUrls = <T extends { url: string[] }>({ url, ...rest }: T) => ({ ...rest, urls: url });
/** Names a source within its media, stable across syncs (e.g. `video`, `audio:ja`, `caption:zh-CN`). */
const SourceKeySchema = v.pipe(v.string(), v.trim(), v.minLength(1, "source_key is required"), v.maxLength(200));
const DeclaredTextSchema = v.pipe(
    v.optional(v.nullable(v.pipe(v.string(), v.trim()))),
    v.transform((value) => value || null),
);

/**
 * A file of the media as published: its video, separate audio or image. Its streams are probed after download.
 * When a platform offers one audio track in several formats, send the fMP4 / M4A one (docs/media.md "Probing"): manifests reference it directly or package it at request time, while WebM, MP3, FLAC, ADTS AAC or Ogg audio
 * cannot go into a manifest and stays unavailable there (16). Send every language's audio track, each with its
 * `language`, and mark the platform's original audio `is_default`.
 */
export const ImportOriginalSchema = v.pipe(
    v.object({
        url: SourceUrlsSchema,
        source_key: SourceKeySchema,
        /** What the file holds: VIDEO for a stream with video, AUDIO for a separate audio track. Checked on download. */
        kind: v.picklist(ORIGINAL_KINDS),
        language: DeclaredTextSchema,
        label: DeclaredTextSchema,
        is_default: v.optional(v.boolean(), false),
    }),
    v.transform(withUrls),
);

export const ImportCoverSchema = v.pipe(
    v.object({
        url: SourceUrlsSchema,
        source_key: SourceKeySchema,
    }),
    v.transform(withUrls),
);

export const ImportCaptionSchema = v.pipe(
    v.object({
        url: SourceUrlsSchema,
        source_key: SourceKeySchema,
        language: DeclaredTextSchema,
        label: DeclaredTextSchema,
        is_default: v.optional(v.boolean(), false),
    }),
    v.transform(withUrls),
);

const uniqueKeys = <T extends { source_key: string }>(message: string) =>
    v.check<T[], string>((items) => new Set(items.map((item) => item.source_key)).size === items.length, message);

export const MediaItemSchema = v.pipe(
    v.object({
        external_id: v.pipe(v.string(), v.trim(), v.minLength(1, "external_id is required")),
        title: v.pipe(
            v.optional(v.nullable(v.string())),
            v.transform((v) => v ?? ""),
        ),
        description: v.pipe(
            v.optional(v.nullable(v.string())),
            v.transform((v) => v ?? ""),
        ),
        type: v.enum(MediaType),
        originals: v.pipe(
            v.array(ImportOriginalSchema),
            v.minLength(1, "Each media must have at least one original"),
            uniqueKeys("Original source_key must be unique within a media"),
        ),
        cover: v.optional(v.nullable(ImportCoverSchema), null),
        captions: v.pipe(
            v.optional(v.array(ImportCaptionSchema), []),
            uniqueKeys("Caption source_key must be unique within a media"),
            v.check((captions) => captions.filter((caption) => caption.is_default).length <= 1, "Only one caption can be the default"),
        ),
        tags: v.optional(v.array(v.string()), []),
        create_time: v.optional(TimestampSchema),
        published_time: v.optional(TimestampSchema),
    }),
    v.transform((data) => ({
        ...data,
        published_time: data.published_time ?? data.create_time,
    })),
);

/** A reference to another post, named by its platform and external id (docs/external_api.contract.md "Context posts and references"). */
export const PostRefSchema = v.object({
    kind: v.enum(PostRefKind),
    platform: v.enum(PostSource),
    external_id: v.pipe(v.string(), v.trim(), v.minLength(1, "refs[].external_id is required")),
    url: OptionalHttpUrlSchema,
});

/**
 * An image a Markdown description shows as `inline:<external_id>` (docs/external_api.contract.md "Rich-text bodies and
 * inline images"). The id travels inside a link destination, so it is checked as sent, never trimmed.
 */
export const InlineImageSchema = v.pipe(
    v.object({
        external_id: v.pipe(
            v.string(),
            v.regex(INLINE_IMAGE_EID, "inline_images[].external_id may only use A-Z, a-z, 0-9, '-', '.', '_' and '~'"),
        ),
        url: SourceUrlsSchema,
    }),
    v.transform(withUrls),
);

/**
 * The image the platform names as the face of the post (docs/external_api.contract.md "Post covers"); its id uses the
 * characters of an inline image's and is checked as sent.
 */
export const PostCoverSchema = v.pipe(
    v.object({
        external_id: v.pipe(v.string(), v.regex(INLINE_IMAGE_EID, "cover.external_id may only use A-Z, a-z, 0-9, '-', '.', '_' and '~'")),
        url: SourceUrlsSchema,
    }),
    v.transform(withUrls),
);

/** A post has one parent, one conversation root and one question at most; quotes may be several. */
const SINGLE_REF_KINDS = new Set<PostRefKind>([PostRefKind.REPLY, PostRefKind.REPLY_ROOT, PostRefKind.ANSWER_OF]);

export const PostItemSchema = v.pipe(
    v.object({
        title: v.string(),
        url: v.optional(v.string()),
        description: v.optional(v.string(), ""),
        external_id: v.pipe(v.string(), v.trim(), v.minLength(1, "external_id is required")),
        tags: v.optional(v.array(v.string()), []),
        author: AuthorSchema,
        platform: v.enum(PostSource),
        kind: v.optional(v.enum(PostKind), PostKind.POST),
        format: v.optional(v.enum(PostFormat), PostFormat.TEXT),
        // Left out, the addresses of the post's inline images stay as they are; `null` is rejected.
        inline_images: v.optional(v.array(InlineImageSchema)),
        // Left out, the post's cover stays as it is; `null` removes it.
        cover: v.optional(v.nullable(PostCoverSchema)),
        media: v.array(MediaItemSchema),
        create_time: v.optional(TimestampSchema),
        published_time: v.optional(TimestampSchema),
        is_context: v.optional(v.boolean(), false),
        partial: v.optional(v.boolean(), false),
        // Left out, the post's references stay as they are; `[]` removes them (docs/external_api.contract.md).
        refs: v.optional(v.array(PostRefSchema)),
    }),
    v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        const post = dataset.value;
        const seen = new Set<string>();
        const single = new Set<PostRefKind>();
        for (const ref of post.refs ?? []) {
            const key = `${ref.kind}:${ref.platform}:${ref.external_id}`;
            if (seen.has(key)) addIssue({ message: `Post ${post.external_id}: duplicate ref ${key}` });
            seen.add(key);
            if (SINGLE_REF_KINDS.has(ref.kind)) {
                if (single.has(ref.kind)) addIssue({ message: `Post ${post.external_id}: more than one ${ref.kind} ref` });
                single.add(ref.kind);
            }
            if (ref.platform === post.platform && ref.external_id === post.external_id) {
                addIssue({ message: `Post ${post.external_id}: a post cannot refer to itself` });
            }
        }
    }),
    v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        const post = dataset.value;
        if (!post.inline_images) return;
        if (post.format !== PostFormat.MARKDOWN) {
            addIssue({ message: `Post ${post.external_id}: inline_images needs format MARKDOWN` });
        }
        const ids = post.inline_images.map((image) => image.external_id);
        if (new Set(ids).size !== ids.length) {
            addIssue({ message: `Post ${post.external_id}: inline_images[].external_id must be unique within the post` });
        }
    }),
    // The declared kinds have to make up each media (docs/media.md "Composition"); the download checks each
    // original against its kind.
    v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        for (const media of dataset.value.media) {
            const error = compositionError(
                media.type,
                media.originals.map((original) => original.kind),
            );
            if (error) addIssue({ message: `Post ${dataset.value.external_id}, media ${media.external_id}: ${error}` });
        }
    }),
    v.transform((data) => ({
        ...data,
        published_time: data.published_time ?? data.create_time,
    })),
);

/** Each post is saved synchronously inside the request, so a batch is capped to keep the request short. */
export const MAX_SYNC_POSTS = 100;

export const SyncPostsSchema = v.pipe(
    v.object({
        library_id: v.pipe(v.string(), v.uuid()),
        posts: v.pipe(v.array(PostItemSchema), v.maxLength(MAX_SYNC_POSTS, `A sync request carries at most ${MAX_SYNC_POSTS} posts`)),
    }),
    v.check(
        (data) =>
            data.posts.every((post) => {
                const ids = post.media.map((media) => media.external_id);
                return new Set(ids).size === ids.length;
            }),
        "Media external_id must be unique within each post",
    ),
);

export const WorkflowPayloadSchema = v.object({
    posts: v.array(
        v.object({
            data: PostItemSchema,
            id: v.string(),
            authorId: v.nullable(v.string()),
        }),
    ),
});

export type AuthorData = v.InferOutput<typeof AuthorSchema>;
export type MediaItemData = v.InferOutput<typeof MediaItemSchema>;
export type PostItemData = v.InferOutput<typeof PostItemSchema>;
export type PostRefData = v.InferOutput<typeof PostRefSchema>;
export type InlineImageData = v.InferOutput<typeof InlineImageSchema>;
export type PostCoverData = v.InferOutput<typeof PostCoverSchema>;
export type SyncPostsPayload = v.InferOutput<typeof SyncPostsSchema>;
export type WorkflowPayload = v.InferOutput<typeof WorkflowPayloadSchema>;
