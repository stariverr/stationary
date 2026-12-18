import * as v from "valibot";

export enum Platform {
    XHS = "XHS",
    X = "X",
    DOUYIN = "DOUYIN",
    YOUTUBE = "YOUTUBE",
    TIKTOK = "TIKTOK",
    INSTAGRAM = "INSTAGRAM",
    INTERNAL = "INTERNAL",
    BILIBILI = "BILIBILI",
    ZHIHU = "ZHIHU",
    UNKNOWN = "UNKNOWN",
}
export enum MediaType {
    IMAGE = "IMAGE",
    VIDEO = "VIDEO",
    LIVE_PHOTO = "LIVE_PHOTO",
    AUDIO = "AUDIO",
    PDF = "PDF",
}

/** What a file can be, judged from its name and MIME type before the server probes it. */
export enum FileCategory {
    IMAGE = "IMAGE",
    VIDEO = "VIDEO",
    AUDIO = "AUDIO",
    SUBTITLE = "SUBTITLE",
    PDF = "PDF",
}

export const PlatformSchema = v.enum(Platform);
export const MediaTypeSchema = v.enum(MediaType);
export const SyncStatusSchema = v.picklist(["PENDING", "IN_PROGRESS", "COMPLETED", "FAILED"]);
export type SyncStatus = v.InferOutput<typeof SyncStatusSchema>;

/** Why an imported source failed on its current URL (docs/ingest.md "Error kinds"); only NETWORK and INTERNAL can be retried. */
export const SourceErrorKindSchema = v.picklist(["NETWORK", "SOURCE_UNAVAILABLE", "KIND_MISMATCH", "UNREADABLE", "INTERNAL"]);
export type SourceErrorKind = v.InferOutput<typeof SourceErrorKindSchema>;

/** The caller's own rating of a post or media item, 1–5 stars, or null when unrated (docs/content_model.zh-Hans.md "5.4 评分"). */
export const RatingSchema = v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(5)));
export type Rating = v.InferOutput<typeof RatingSchema>;
export const RATING_VALUES = [1, 2, 3, 4, 5] as const;

export const PlaybackVideoSchema = v.object({
    id: v.string(),
    codec: v.string(),
    codec_string: v.nullable(v.string()),
    width: v.number(),
    height: v.number(),
    rotation: v.number(),
    frame_rate: v.nullable(v.number()),
});
export type PlaybackVideo = v.InferOutput<typeof PlaybackVideoSchema>;

export const PlaybackAudioTrackSchema = v.object({
    id: v.string(),
    codec: v.string(),
    codec_string: v.nullable(v.string()),
    language: v.nullable(v.string()),
    label: v.nullable(v.string()),
    is_default: v.boolean(),
    channels: v.number(),
    /** Whether `direct_url` carries this track. */
    in_direct: v.boolean(),
    /** Whether the HLS and DASH manifests carry this track. */
    in_manifest: v.boolean(),
});
export type PlaybackAudioTrack = v.InferOutput<typeof PlaybackAudioTrackSchema>;

export const PlaybackCaptionSchema = v.object({
    id: v.string(),
    language: v.nullable(v.string()),
    label: v.nullable(v.string()),
    is_default: v.boolean(),
    vtt_url: v.string(),
});
export type PlaybackCaption = v.InferOutput<typeof PlaybackCaptionSchema>;

/** Lyrics as LRC; `NONE` timing is plain lines without timestamps. */
export const PlaybackLyricsSchema = v.object({
    id: v.string(),
    language: v.nullable(v.string()),
    label: v.nullable(v.string()),
    is_default: v.boolean(),
    timing: v.picklist(["NONE", "LINE", "WORD"]),
    lrc_url: v.string(),
});
export type PlaybackLyrics = v.InferOutput<typeof PlaybackLyricsSchema>;

/** How a VIDEO, AUDIO or LIVE_PHOTO media plays. The manifest URLs are relative signed API paths. */
export const MediaPlaybackSchema = v.object({
    direct_url: v.string(),
    direct_mime_type: v.string(),
    hls_url: v.nullable(v.string()),
    dash_url: v.nullable(v.string()),
    duration: v.nullable(v.number()),
    video: v.nullable(PlaybackVideoSchema),
    audio_tracks: v.array(PlaybackAudioTrackSchema),
    captions: v.array(PlaybackCaptionSchema),
    lyrics: v.array(PlaybackLyricsSchema),
});
export type MediaPlayback = v.InferOutput<typeof MediaPlaybackSchema>;

/** A file of a media as uploaded or imported; `kind` is probed once it completed, declared by the import until then. */
export const MediaOriginalSchema = v.object({
    id: v.string(),
    kind: v.nullable(v.picklist(["IMAGE", "PDF", "VIDEO", "AUDIO"])),
    url: v.nullable(v.string()),
    mime_type: v.nullable(v.string()),
    size: v.nullable(v.number()),
    status: SyncStatusSchema,
    last_error: v.nullable(v.string()),
    error_kind: v.nullable(SourceErrorKindSchema),
});
export type MediaOriginal = v.InferOutput<typeof MediaOriginalSchema>;

export const MediaCaptionSchema = v.object({
    id: v.string(),
    origin: v.picklist(["FILE", "EMBEDDED"]),
    language: v.nullable(v.string()),
    label: v.nullable(v.string()),
    is_default: v.boolean(),
    status: SyncStatusSchema,
    last_error: v.nullable(v.string()),
    error_kind: v.nullable(SourceErrorKindSchema),
    vtt_url: v.nullable(v.string()),
});
export type MediaCaption = v.InferOutput<typeof MediaCaptionSchema>;

/** One system-generated preview image. */
export const PreviewImageSchema = v.object({
    url: v.string(),
    width: v.number(),
    height: v.number(),
});
export type PreviewImage = v.InferOutput<typeof PreviewImageSchema>;

/** The three preview sizes of a media item; a size is null until generated, after a failure, or when the media has no preview source. */
export const MediaPreviewsSchema = v.object({
    small: v.nullable(PreviewImageSchema),
    medium: v.nullable(PreviewImageSchema),
    large: v.nullable(PreviewImageSchema),
});
export type MediaPreviews = v.InferOutput<typeof MediaPreviewsSchema>;

/** The original cover of a VIDEO, AUDIO or PDF item: uploaded by the user or imported from the platform. */
export const MediaCoverSchema = v.object({
    url: v.string(),
});
export type MediaCover = v.InferOutput<typeof MediaCoverSchema>;

/** The download state of an imported cover. */
export const MediaCoverSourceSchema = v.object({
    status: SyncStatusSchema,
    last_error: v.nullable(v.string()),
    error_kind: v.nullable(SourceErrorKindSchema),
});
export type MediaCoverSource = v.InferOutput<typeof MediaCoverSourceSchema>;

/** A media with its originals, captions and playback: the items of `/post/:id/media` and `/media/detail/:id`. */
export const MediaDetailSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
    eid: v.optional(v.string()),
    post_id: v.nullable(v.pipe(v.string(), v.uuid())),
    post_url: v.nullable(v.string()),
    source: v.optional(v.string()),
    title: v.nullish(v.string()),
    description: v.nullish(v.string()),
    type: v.enum(MediaType),
    sort_order: v.number(),
    create_time: v.optional(v.string()),
    published_time: v.optional(v.nullable(v.string())),
    sync_status: v.optional(v.nullable(v.string())),
    /** The kind that sums up the errors on its imported sources, failed or being retried. */
    error_kind: v.nullable(SourceErrorKindSchema),
    /** The main original: the image of an IMAGE or LIVE_PHOTO, the video, audio or PDF of the others. */
    url: v.nullable(v.string()),
    /** Displayed size, rotation applied. */
    width: v.nullable(v.number()),
    height: v.nullable(v.number()),
    duration: v.nullable(v.number()),
    previews: MediaPreviewsSchema,
    cover: v.nullable(MediaCoverSchema),
    /** Null for an uploaded cover or none. */
    cover_source: v.nullable(MediaCoverSourceSchema),
    playback: v.nullable(MediaPlaybackSchema),
    originals: v.array(MediaOriginalSchema),
    captions: v.array(MediaCaptionSchema),
    position: v.number(),
    rating: RatingSchema,
});
export type MediaDetail = v.InferOutput<typeof MediaDetailSchema>;

/** What the media viewers need to show one item. */
export interface MediaViewerItem {
    id: string;
    type: MediaType;
    title?: string | null;
    url?: string | null;
    /** True when the original URL is fetched on demand (e.g. inline images) rather than included in `url`. */
    hasDeferredOriginal?: boolean;
    mime_type?: string | null;
    originals?: MediaOriginal[];
    previews?: MediaPreviews;
    playback?: MediaPlayback | null;
    width?: number | null;
    height?: number | null;
}

export const ApiPostListItemMediaSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
    type: v.enum(MediaType),
    sort_order: v.number(),
    previews: MediaPreviewsSchema,
    url: v.nullable(v.string()),
});
export type ApiPostListItemMedia = v.InferOutput<typeof ApiPostListItemMediaSchema>;

/** What a reply replies to: the parent's author and the conversation's root, each when saved (docs/content_model.zh-Hans.md "4.4"). */
export const PostReplyToSchema = v.object({
    author_name: v.nullable(v.string()),
    root_title: v.nullable(v.string()),
});
export type PostReplyTo = v.InferOutput<typeof PostReplyToSchema>;

/** What a post is on its platform, which decides its layout. */
export const PostKindSchema = v.picklist(["POST", "QUESTION", "ANSWER", "ARTICLE"]);
export type PostKind = v.InferOutput<typeof PostKindSchema>;

/** How a post's description reads: plain text, or Markdown with `inline:<eid>` images (docs/content_model.zh-Hans.md "3.6"). */
export const PostFormatSchema = v.picklist(["TEXT", "MARKDOWN"]);
export type PostFormat = v.InferOutput<typeof PostFormatSchema>;

/**
 * A post's own cover, the same in its summary and its detail (docs/content_model.zh-Hans.md "3.7"): the download
 * state, the original's size once downloaded, and the previews. The original loads only on demand, from
 * `/post/:id/cover/original-url`.
 */
export const PostCoverSchema = v.object({
    status: SyncStatusSchema,
    width: v.nullable(v.number()),
    height: v.nullable(v.number()),
    previews: MediaPreviewsSchema,
});
export type PostCover = v.InferOutput<typeof PostCoverSchema>;

export const PostListItemSchema = v.object({
    id: v.string(),
    library_id: v.string(),
    kind: PostKindSchema,
    title: v.string(),
    /** The start of the description as plain text, never Markdown, which a text card shows; null when it has none. */
    excerpt: v.nullable(v.string()),
    source: v.string(),
    tags: v.nullish(v.array(v.string())),
    author_name: v.string(),
    author_avatar_url: v.optional(v.nullable(v.string())),
    create_time: v.nullish(v.string()),
    published_time: v.nullish(v.string()),
    media: v.array(ApiPostListItemMediaSchema),
    type: v.picklist(["TEXT", "MULTI_MEDIA"]),
    sync_status: v.optional(v.nullable(v.string())),
    /** The kind that sums up the errors of its media. */
    error_kind: v.nullable(SourceErrorKindSchema),
    rating: RatingSchema,
    /** The post's own cover, whose previews its card shows first; null when it has none (docs/content_model.zh-Hans.md "4.4"). */
    cover: v.nullable(PostCoverSchema),
    /** For a post with neither a cover nor media of its own, the previews of its first quoted post's first media (docs/content_model.zh-Hans.md "4.4"). */
    quote_cover: v.nullable(MediaPreviewsSchema),
    /** For a post that replies to another; null otherwise. */
    reply_to: v.nullable(PostReplyToSchema),
});
export type ApiPostListItem = v.InferOutput<typeof PostListItemSchema>;

/**
 * An image a Markdown description shows as `inline:<eid>`: the original's size once downloaded, and its reading preview
 * once rendered. The original loads only on demand, from `/post/:id/inline-image/:eid/original-url`.
 */
export const InlineImageSchema = v.object({
    status: SyncStatusSchema,
    width: v.nullable(v.number()),
    height: v.nullable(v.number()),
    preview: v.nullable(PreviewImageSchema),
});
export type InlineImage = v.InferOutput<typeof InlineImageSchema>;

/** A post's body: the full text, its format, and the inline images it references, by `eid`. */
export const PostBodySchema = v.object({
    description: v.string(),
    format: PostFormatSchema,
    inline_images: v.record(v.string(), InlineImageSchema),
});

/** A post of a context: its summary and its body, which the reading layout shows. */
export const PostContextPostSchema = v.object({ ...PostListItemSchema.entries, ...PostBodySchema.entries });
export type PostContextPost = v.InferOutput<typeof PostContextPostSchema>;

/** A post the context of another names: in the library (`post`), or known only by the reference (`post` null). */
export const PostContextNodeSchema = v.object({
    source: v.string(),
    eid: v.string(),
    url: v.nullable(v.string()),
    post: v.nullable(PostContextPostSchema),
});
export type PostContextNode = v.InferOutput<typeof PostContextNodeSchema>;

/** The posts a post depends on and its same-author thread (docs/content_model.zh-Hans.md "4.1"). */
export const PostContextSchema = v.object({
    quotes: v.array(PostContextNodeSchema),
    question: v.nullable(PostContextNodeSchema),
    root: v.nullable(PostContextNodeSchema),
    /** Nearest first, up to the first post not in the library or the first without a parent. */
    parents: v.array(PostContextNodeSchema),
    thread: v.array(PostContextPostSchema),
});
export type PostContext = v.InferOutput<typeof PostContextSchema>;

/**
 * A page of the other saved replies in a post's conversation (docs/content_model.zh-Hans.md "4.1"), oldest first. They
 * are summaries without the full text: the list points at them, and each opens on its own.
 */
export const PostConversationRepliesPageSchema = v.object({
    list: v.array(PostListItemSchema),
    total: v.number(),
    page: v.number(),
    page_size: v.number(),
});
export type PostConversationRepliesPage = v.InferOutput<typeof PostConversationRepliesPageSchema>;

/** A page of the saved answers pointing to a question (docs/content_model.zh-Hans.md "4.1"), oldest first. */
export const PostAnswersPageSchema = v.object({
    list: v.array(PostListItemSchema),
    total: v.number(),
    page: v.number(),
    page_size: v.number(),
});
export type PostAnswersPage = v.InferOutput<typeof PostAnswersPageSchema>;

/** A post of a conversation tree, read in place: its summary, full text, whether it is context, and where it hangs. */
export const ConversationPostSchema = v.object({
    ...PostContextPostSchema.entries,
    is_context: v.boolean(),
    /** The post it replies to; null for a branch's first posts, which hang below the root or its gap. */
    parent_id: v.nullable(v.string()),
});
export type ConversationPost = v.InferOutput<typeof ConversationPostSchema>;

/**
 * A page of the whole conversation below a root (docs/content_model.zh-Hans.md "4.1"): branches oldest first, each
 * behind a `gap` when its first posts reply to a post not saved, its posts each followed by its replies. Empty for a
 * post that is not a root.
 */
export const PostConversationPageSchema = v.object({
    list: v.array(v.object({ gap: v.nullable(v.object({ url: v.nullable(v.string()) })), posts: v.array(ConversationPostSchema) })),
    total: v.number(),
    page: v.number(),
    page_size: v.number(),
});
export type PostConversationPage = v.InferOutput<typeof PostConversationPageSchema>;

/** A post's detail: its summary as it is, its body, and what only the detail shows. */
export const PostDetailResponseBodySchema = v.object({
    ...PostContextPostSchema.entries,
    eid: v.string(),
    url: v.nullable(v.string()),
    author_external_id: v.nullable(v.string()),
    media_count: v.number(),
});
export type ApiPostDetail = v.InferOutput<typeof PostDetailResponseBodySchema>;

// --- UI / Frontend Schemas ---

export const PostMediaSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
    type: v.enum(MediaType),
    sort_order: v.number(),
    previews: MediaPreviewsSchema,
    title: v.nullish(v.string()),
    ai_status: v.optional(v.nullable(v.string())),
    ai_error: v.optional(v.nullable(v.string())),
    width: v.optional(v.number()),
    height: v.optional(v.number()),

    // Mapped fields for UI
    url: v.nullable(v.string()),
    thumbnail: v.nullable(v.string()),
    poster: v.nullable(v.string()),
    srcset: v.nullable(v.string()),
});
export type PostMedia = v.InferOutput<typeof PostMediaSchema>;

export const PostSchema = v.object({
    id: v.string(),
    library_id: v.string(),
    eid: v.string(),
    kind: v.optional(PostKindSchema),
    title: v.string(),
    excerpt: v.optional(v.nullable(v.string())),
    description: v.optional(v.nullable(v.string())),
    format: v.optional(PostFormatSchema),
    inline_images: v.optional(v.record(v.string(), InlineImageSchema)),
    source: v.string(),
    tags: v.optional(v.array(v.string())),
    author_name: v.optional(v.nullable(v.string())),
    author_avatar_url: v.optional(v.nullable(v.string())),
    author_external_id: v.optional(v.nullable(v.string())),
    create_time: v.optional(v.string()),
    published_time: v.optional(v.nullable(v.string())),
    media_count: v.optional(v.number()),
    url: v.optional(v.nullable(v.string())),
    media: v.optional(v.array(PostMediaSchema)),
    sync_status: v.optional(v.nullable(v.string())),
    /** The kind that sums up the errors of its media. */
    error_kind: v.optional(v.nullable(SourceErrorKindSchema)),
    rating: v.optional(RatingSchema),
    cover: v.optional(v.nullable(PostCoverSchema)),
    quote_cover: v.optional(v.nullable(MediaPreviewsSchema)),
    reply_to: v.optional(v.nullable(PostReplyToSchema)),

    // Mapped fields for UI / Legacy compatibility
    platform: v.enum(Platform),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    size: v.optional(v.string()),
    author: v.nullable(v.string()),
    type: v.picklist(["TEXT", "MULTI_MEDIA"]),
    originalUrl: v.optional(v.string()),
});
export type Post = v.InferOutput<typeof PostSchema>;

export const PostMediaPageSchema = v.object({
    list: v.array(MediaDetailSchema),
    page: v.number(),
    limit: v.number(),
    total: v.number(),
    total_pages: v.number(),
});
export type PostMediaPage = v.InferOutput<typeof PostMediaPageSchema>;

export interface AttachMediaResult {
    success: boolean;
    attached: number;
    total: number;
}

export interface ReorderMediaResult {
    success: boolean;
}

export interface UnbindMediaResult {
    success: boolean;
    remaining: number;
}

export interface TrashMediaResult {
    mediaUpdated: number;
}
