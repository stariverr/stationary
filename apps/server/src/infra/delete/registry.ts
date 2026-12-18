/**
 * The dependency registry of the delete engine (docs/delete_engine.zh-Hans.md "2.1 集中式依赖注册表"): every table of
 * the schema, with what each of its relation columns (every column named `*_id`) means for deletion. The database
 * declares no foreign keys, so this is where a relation is written down; the contract test
 * (tests/delete-registry.test.ts) fails for a table or a relation column left out, so a new table states its policy
 * before it ships.
 *
 * It declares relations only. The deleting itself is still done by the lifecycles that own each table (post, media,
 * library, author, tag); the engine's guards, immediate steps and background steps are not built yet.
 */
import type { PgTable } from "drizzle-orm/pg-core";
import {
    AiModel,
    AiProvider,
    AssetAiMetadata,
    AssetEmbedding,
    AssetSearchDocument,
    Author,
    AvFile,
    AvStream,
    BetterAccount,
    BetterSession,
    BetterUser,
    BetterVerification,
    DraftFile,
    ExternalApiToken,
    File,
    InlineImage,
    InlineImagePreview,
    JobQueue,
    Library,
    LibraryEmbeddingSpace,
    LibraryGroupAccess,
    LibraryUserAccess,
    Media,
    MediaCaption,
    MediaCover,
    MediaLyrics,
    MediaOriginal,
    MediaPreview,
    MediaTag,
    Note,
    Post,
    PostCover,
    PostCoverPreview,
    PostRef,
    PostTag,
    QueuePatrol,
    Rating,
    Tag,
    User,
    UserGroup,
    UserGroupMember,
} from "@/db/schema";

export type Relation =
    /** The row is deleted when the row it names is: one table, or one of several named by a type column. */
    | { readonly kind: "cascade"; readonly parents: readonly PgTable[] }
    /** A copy of its owner's column, such as the `library_id` of a row a post owns: kept equal when the owner moves. */
    | { readonly kind: "follows"; readonly owner: PgTable }
    /** Set to null when the row it names is deleted; this row stays. */
    | { readonly kind: "nullify"; readonly parent: PgTable }
    /** A file this row owns: soft deleted when the row is deleted or stops using it. */
    | { readonly kind: "owns_file" }
    /** A file another row owns, which this row reads but never releases: a file to copy, an original rendered from. */
    | { readonly kind: "reads_file" }
    /** Facts about a file another row owns, keyed by it: deleted with that owner's file. */
    | { readonly kind: "describes_file" }
    /** Not a row of this database: an id from outside, a key of a built-in list, or a queue's subject key. */
    | { readonly kind: "external" };

const cascade = (...parents: PgTable[]): Relation => ({ kind: "cascade", parents });
const follows = (owner: PgTable): Relation => ({ kind: "follows", owner });
const nullify = (parent: PgTable): Relation => ({ kind: "nullify", parent });
const ownsFile: Relation = { kind: "owns_file" };
const readsFile: Relation = { kind: "reads_file" };
const describesFile: Relation = { kind: "describes_file" };
const external: Relation = { kind: "external" };

export interface RegistryEntry {
    readonly table: PgTable;
    /** Every column of the table named `*_id`, by its name. */
    readonly relations: Readonly<Record<string, Relation>>;
}

/** An entry whose relation keys are columns of its table, checked by the compiler. */
function entry<T extends PgTable>(table: T, relations: { readonly [K in keyof T["_"]["columns"]]?: Relation }): RegistryEntry {
    return { table, relations: relations as Record<string, Relation> };
}

export const DELETE_REGISTRY: readonly RegistryEntry[] = [
    // Accounts and access.
    entry(BetterUser, { externalId: external }),
    entry(BetterSession, { userId: cascade(BetterUser) }),
    entry(BetterAccount, { userId: cascade(BetterUser), accountId: external, providerId: external }),
    entry(BetterVerification, {}),
    entry(User, { auth_id: cascade(BetterUser) }),
    entry(UserGroup, { owner_id: cascade(User) }),
    entry(UserGroupMember, { group_id: cascade(UserGroup), user_id: cascade(User) }),
    entry(ExternalApiToken, { owner_id: cascade(User), library_id: cascade(Library) }),
    entry(AiProvider, { owner_id: cascade(User), template_id: external }),
    entry(AiModel, { provider_id: cascade(AiProvider) }),

    // Libraries.
    entry(Library, { owner_id: cascade(User), cover_file_id: ownsFile }),
    entry(LibraryUserAccess, { library_id: cascade(Library), user_id: cascade(User) }),
    entry(LibraryGroupAccess, { library_id: cascade(Library), group_id: cascade(UserGroup) }),
    entry(LibraryEmbeddingSpace, { library_id: cascade(Library), model_id: cascade(AiModel), space_id: external }),
    entry(DraftFile, { library_id: cascade(Library), owner_id: cascade(User), file_id: ownsFile }),
    entry(Author, {
        library_id: cascade(Library),
        avatar_file_id: ownsFile,
        avatar_thumb_file_id: ownsFile,
        avatar_source_file_id: readsFile,
    }),
    entry(Tag, { library_id: cascade(Library), canonical_tag_id: nullify(Tag) }),

    // Posts and what they own (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图", "3.7 Post 封面").
    entry(Post, { library_id: cascade(Library), author_id: nullify(Author), author_external_id: external }),
    entry(PostRef, { post_id: cascade(Post), library_id: follows(Post) }),
    entry(PostTag, { post_id: cascade(Post), tag_id: cascade(Tag) }),
    entry(InlineImage, { post_id: cascade(Post), library_id: follows(Post), file_id: ownsFile, copy_file_id: readsFile }),
    entry(InlineImagePreview, { inline_image_id: cascade(InlineImage), file_id: ownsFile, source_file_id: readsFile }),
    entry(PostCover, { post_id: cascade(Post), library_id: follows(Post), file_id: ownsFile, copy_file_id: readsFile }),
    entry(PostCoverPreview, { post_cover_id: cascade(PostCover), file_id: ownsFile, source_file_id: readsFile }),

    // Media and what they own (docs/media.md).
    entry(Media, { post_id: cascade(Post), library_id: cascade(Library) }),
    entry(MediaTag, { media_id: cascade(Media), tag_id: cascade(Tag) }),
    entry(MediaOriginal, { media_id: cascade(Media), file_id: ownsFile, copy_file_id: readsFile }),
    entry(AvFile, { file_id: describesFile }),
    entry(AvStream, { av_file_id: cascade(AvFile) }),
    entry(MediaCover, { media_id: cascade(Media), file_id: ownsFile, copy_file_id: readsFile }),
    entry(MediaPreview, { media_id: cascade(Media), file_id: ownsFile, source_file_id: readsFile }),
    entry(MediaCaption, {
        media_id: cascade(Media),
        vtt_file_id: ownsFile,
        source_file_id: ownsFile,
        source_stream_id: cascade(AvStream),
        copy_file_id: readsFile,
    }),
    entry(MediaLyrics, { media_id: cascade(Media), lrc_file_id: ownsFile, source_file_id: ownsFile, original_id: cascade(MediaOriginal) }),

    // What users add to posts and media, named by `target_type` and `target_id`.
    entry(Rating, { user_id: cascade(User), target_id: cascade(Post, Media) }),
    entry(Note, { target_id: cascade(Post, Media) }),

    // Search and AI, named by `entity_type` and `entity_id`.
    entry(AssetSearchDocument, { library_id: cascade(Library), entity_id: cascade(Post, Media) }),
    entry(AssetAiMetadata, { library_id: cascade(Library), entity_id: cascade(Post, Media) }),
    entry(AssetEmbedding, {
        library_id: cascade(Library),
        entity_id: cascade(Post, Media),
        embedding_space_id: cascade(LibraryEmbeddingSpace),
        source_file_id: readsFile,
    }),

    // Files and the queue.
    entry(File, {}),
    entry(JobQueue, { library_id: cascade(Library), subject_id: external }),
    entry(QueuePatrol, {}),
];
