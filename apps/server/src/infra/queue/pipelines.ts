/**
 * The declaration table (docs/job_queue.md "Pipelines"): which aspects of the source data each
 * pipeline reads and which it produces. Writers only report what changed through markChanged(); this table decides
 * which pipelines follow. Pipelines never enqueue each other.
 */

export const Aspect = {
    /** Where an original of a media is fetched from: its URLs or the file to copy. */
    MEDIA_ORIGINAL_SOURCE: "media_original.source",
    /** Where a caption file of a media is fetched from. */
    MEDIA_CAPTION_SOURCE: "media_caption.source",
    /** Where the imported cover of a media is fetched from. */
    MEDIA_COVER_SOURCE: "media_cover.source",
    /** Content track files of a media are ready or replaced, or its last pending original or cover settled. */
    MEDIA_CONTENT: "media.content",
    /** A media moved to another library. */
    MEDIA_LIBRARY: "media.library",
    /** The original cover of a media (a user upload or a downloaded platform cover) was set, replaced or removed. */
    MEDIA_COVER: "media.cover",
    /** The preview images of a media changed. */
    MEDIA_PREVIEW: "media.preview",
    /** Title, description or tags of a media, of its post, or of a tag group it carries. */
    MEDIA_META: "media.meta",
    /** The stored AI description of a media. */
    MEDIA_DESCRIPTION: "media.description",
    /** The search document of a media. */
    MEDIA_SEARCH_DOC: "media.search_doc",
    /** Where an inline image of a post is fetched from: its URLs or the file to copy. */
    INLINE_IMAGE_SOURCE: "inline_image.source",
    /** An inline image's original landed. */
    INLINE_IMAGE_CONTENT: "inline_image.content",
    /** Where the cover of a post is fetched from: its URLs or the file to copy. */
    POST_COVER_SOURCE: "post_cover.source",
    /** A post cover's original landed. */
    POST_COVER_CONTENT: "post_cover.content",
    /** Where an author's avatar should come from. */
    AUTHOR_AVATAR_SOURCE: "author.avatar_source",
    /** Description model, language or prompt of a library, or a request to re-describe. */
    LIBRARY_AI_CONFIG: "library.ai_config",
    /** Embedding spaces a library writes (ACTIVE and BUILDING). */
    LIBRARY_SPACES: "library.spaces",
} as const;
export type Aspect = (typeof Aspect)[keyof typeof Aspect];

/**
 * A table whose rows are the subjects of a pipeline (docs/job_queue.md "Subject kinds"). A subject aspect belongs to the
 * kind named before its dot, and the ids it is reported for are rows of that kind.
 */
export const SUBJECT_KINDS = ["media", "author", "media_original", "media_caption", "media_cover", "inline_image", "post_cover"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/** Embedding role whose spaces a per-space pipeline writes. */
export type SpaceRole = "textEmbedding" | "imageEmbedding";

export interface PipelineDeclaration {
    /**
     * Its subject kinds, each with the aspects that queue it: aspects of that kind queue the subject, library aspects
     * (`library.*`) queue a scan of the library for that kind.
     */
    readonly kinds: { readonly [kind in SubjectKind]?: readonly Aspect[] };
    /**
     * Its queues carry the subject kind, `<pipeline>:<kind>`, so each kind is scanned and counted on its own. For the
     * pipelines named for the work, which more kinds plug into ("Pipelines are named for the work").
     */
    readonly queuePerKind?: true;
    /**
     * Runs once per embedding space of this role that the library writes (ACTIVE and BUILDING). Each space has its
     * own queue, named `<pipeline>:<space row id>`, so a space is filled and counted on its own. Never with
     * `queuePerKind`.
     */
    readonly perSpace?: SpaceRole;
    readonly outputs: readonly Aspect[];
}

export const PIPELINES = {
    download: {
        queuePerKind: true,
        // Declared in the order their queues are locked in.
        kinds: {
            media_original: [Aspect.MEDIA_ORIGINAL_SOURCE],
            media_caption: [Aspect.MEDIA_CAPTION_SOURCE],
            media_cover: [Aspect.MEDIA_COVER_SOURCE],
            inline_image: [Aspect.INLINE_IMAGE_SOURCE],
            post_cover: [Aspect.POST_COVER_SOURCE],
        },
        // Once the last original or cover of a media settles, or an inline image or a post cover lands
        // (docs/job_queue.md "Owners and sync status").
        outputs: [Aspect.MEDIA_CONTENT, Aspect.INLINE_IMAGE_CONTENT, Aspect.POST_COVER_CONTENT],
    },
    avatar: { kinds: { author: [Aspect.AUTHOR_AVATAR_SOURCE] }, outputs: [] },
    preview: {
        queuePerKind: true,
        kinds: {
            media: [Aspect.MEDIA_CONTENT, Aspect.MEDIA_COVER],
            inline_image: [Aspect.INLINE_IMAGE_CONTENT],
            post_cover: [Aspect.POST_COVER_CONTENT],
        },
        // Inline image and post cover previews are read by no pipeline.
        outputs: [Aspect.MEDIA_PREVIEW],
    },
    "ai.describe": {
        // AI looks at the large preview, never at the content or the cover directly.
        kinds: { media: [Aspect.MEDIA_PREVIEW, Aspect.MEDIA_LIBRARY, Aspect.LIBRARY_AI_CONFIG] },
        outputs: [Aspect.MEDIA_DESCRIPTION],
    },
    "ai.index": {
        kinds: { media: [Aspect.MEDIA_DESCRIPTION, Aspect.MEDIA_META, Aspect.MEDIA_LIBRARY] },
        outputs: [Aspect.MEDIA_SEARCH_DOC],
    },
    "ai.text": {
        perSpace: "textEmbedding",
        kinds: { media: [Aspect.MEDIA_SEARCH_DOC, Aspect.MEDIA_LIBRARY, Aspect.LIBRARY_SPACES] },
        outputs: [],
    },
    "ai.image": {
        perSpace: "imageEmbedding",
        kinds: { media: [Aspect.MEDIA_PREVIEW, Aspect.MEDIA_LIBRARY, Aspect.LIBRARY_SPACES] },
        outputs: [],
    },
} as const satisfies Record<string, PipelineDeclaration>;

export type PipelineName = keyof typeof PIPELINES;
export const PIPELINE_NAMES = Object.keys(PIPELINES) as PipelineName[];

function declarationOf(pipeline: PipelineName): PipelineDeclaration {
    return PIPELINES[pipeline];
}

/** The subject kinds of a pipeline, in the order they are declared. */
export function kindsOf(pipeline: PipelineName): SubjectKind[] {
    return Object.keys(declarationOf(pipeline).kinds) as SubjectKind[];
}

export function spaceRoleOf(pipeline: PipelineName): SpaceRole | null {
    return declarationOf(pipeline).perSpace ?? null;
}

/** The kind an aspect belongs to, named before its dot; `library` for library aspects. */
export function kindOfAspect(aspect: Aspect): SubjectKind | "library" {
    return aspect.slice(0, aspect.indexOf(".")) as SubjectKind | "library";
}

/** Which queue of a pipeline: the subject kind, and the space of a per-space pipeline. */
export interface QueueScope {
    readonly subjectKind: SubjectKind;
    /** Space row id of a per-space pipeline; null otherwise. */
    readonly space: string | null;
}

const SCAN_PREFIX = "scan:";

function scopeOf(pipeline: PipelineName, scope: Partial<QueueScope>): QueueScope {
    const kinds = kindsOf(pipeline);
    const subjectKind = scope.subjectKind ?? (kinds.length === 1 ? kinds[0]! : undefined);
    if (!subjectKind || !kinds.includes(subjectKind)) {
        throw new Error(`Pipeline ${pipeline} has no subject kind ${String(scope.subjectKind)}`);
    }
    return { subjectKind, space: scope.space ?? null };
}

/**
 * Queue name of a pipeline's subject rows: `<pipeline>:<kind>` for a pipeline with a queue per kind,
 * `<pipeline>:<space row id>` for a per-space pipeline, otherwise the pipeline's name. A pipeline with one kind may
 * leave the kind out.
 */
export function queueName(pipeline: PipelineName, scope: Partial<QueueScope> = {}): string {
    const { subjectKind, space } = scopeOf(pipeline, scope);
    if (declarationOf(pipeline).queuePerKind) return `${pipeline}:${subjectKind}`;
    return space ? `${pipeline}:${space}` : pipeline;
}

/** Queue name of the library scan of a pipeline (for one kind, in one space); its subject is the library id. */
export function scanQueueName(pipeline: PipelineName, scope: Partial<QueueScope> = {}): string {
    return `${SCAN_PREFIX}${queueName(pipeline, scope)}`;
}

/**
 * The queues of `pipelines`, subject rows only or with their scans: exact names, and LIKE patterns for per-space
 * pipelines, whose spaces are created at runtime. Claims match these, never a pattern such as `download:%`, so a worker
 * of an older version, briefly running beside a newer one, leaves the queues of a kind or pipeline it does not know alone.
 */
export function queuesOf(pipelines: readonly PipelineName[], withScans: boolean): { names: string[]; patterns: string[] } {
    const names: string[] = [];
    const patterns: string[] = [];
    for (const pipeline of pipelines) {
        const own = spaceRoleOf(pipeline)
            ? { list: patterns, values: [`${pipeline}:_%`] }
            : { list: names, values: kindsOf(pipeline).map((subjectKind) => queueName(pipeline, { subjectKind })) };
        for (const value of own.values) {
            own.list.push(value);
            if (withScans) own.list.push(`${SCAN_PREFIX}${value}`);
        }
    }
    return { names, patterns };
}

/** The queues this version claims: every pipeline's subject rows and scans. */
export const KNOWN_QUEUES = queuesOf(PIPELINE_NAMES, true);

export interface QueueName extends QueueScope {
    readonly pipeline: PipelineName;
    readonly scan: boolean;
}

/** Splits a queue row's pipeline column into the pipeline it serves, its kind and space, and whether it is a library scan. */
export function parseQueueName(name: string): QueueName | null {
    const scan = name.startsWith(SCAN_PREFIX);
    const rest = scan ? name.slice(SCAN_PREFIX.length) : name;
    const separator = rest.indexOf(":");
    const pipeline = (separator < 0 ? rest : rest.slice(0, separator)) as PipelineName;
    const suffix = separator < 0 ? null : rest.slice(separator + 1);
    if (!(pipeline in PIPELINES)) return null;
    const declaration = declarationOf(pipeline);
    const kinds = kindsOf(pipeline);
    if (declaration.queuePerKind) {
        if (suffix === null || !kinds.includes(suffix as SubjectKind)) return null;
        return { pipeline, subjectKind: suffix as SubjectKind, space: null, scan };
    }
    if ((declaration.perSpace !== undefined) !== (suffix !== null) || suffix === "") return null;
    return { pipeline, subjectKind: kinds[0]!, space: suffix, scan };
}

/** Every queue of every pipeline, in the order they are declared: pipelines in dependency order, then their kinds. */
const QUEUE_ORDER = PIPELINE_NAMES.flatMap((pipeline) => kindsOf(pipeline).map((subjectKind) => `${pipeline}\u0000${subjectKind}`));

/**
 * Where a queue comes in the order transactions lock queue rows: a pipeline before those that read its outputs, as a
 * run holds its own row when it queues them, and a scan before its queue, as a scan step holds its row when it queues
 * subjects. PIPELINES is declared in dependency order, and the queues of one pipeline in the order of its kinds.
 */
export function queueLockOrder(name: string): number {
    const parsed = parseQueueName(name);
    if (!parsed) return -1;
    return QUEUE_ORDER.indexOf(`${parsed.pipeline}\u0000${parsed.subjectKind}`) * 2 + (parsed.scan ? 0 : 1);
}

export function isLibraryAspect(aspect: Aspect): boolean {
    return kindOfAspect(aspect) === "library";
}

/** The pipelines that read `aspect`, each with the kinds of it that the aspect queues. */
export function readersOf(aspect: Aspect): Array<{ pipeline: PipelineName; subjectKind: SubjectKind }> {
    return PIPELINE_NAMES.flatMap((pipeline) =>
        kindsOf(pipeline)
            .filter((subjectKind) => (declarationOf(pipeline).kinds[subjectKind] ?? []).includes(aspect))
            .map((subjectKind) => ({ pipeline, subjectKind })),
    );
}

/** The pipelines that read `aspect`, for any of their kinds. */
export function pipelinesReading(aspect: Aspect): PipelineName[] {
    return [...new Set(readersOf(aspect).map((reader) => reader.pipeline))];
}

/**
 * Throws when a declaration is inconsistent: a kind reading an aspect of another kind, a pipeline with both a queue
 * per kind and a queue per space, or outputs that lead back, through the pipelines that read them, to where they started.
 */
export function assertDeclarations(pipelines: Record<string, PipelineDeclaration>): void {
    const names = Object.keys(pipelines);
    const inputs = (name: string) => Object.values(pipelines[name]!.kinds).flatMap((aspects) => [...(aspects ?? [])]);
    for (const name of names) {
        const declaration = pipelines[name]!;
        if (declaration.queuePerKind && declaration.perSpace) throw new Error(`Pipeline ${name} has a queue per kind and per space`);
        for (const [kind, aspects] of Object.entries(declaration.kinds)) {
            for (const aspect of aspects ?? []) {
                const owner = kindOfAspect(aspect);
                if (owner !== "library" && owner !== kind) throw new Error(`Pipeline ${name} queues its ${kind} rows on ${aspect}`);
            }
        }
    }

    const next = (name: string) =>
        names.filter((candidate) => pipelines[name]!.outputs.some((aspect) => inputs(candidate).includes(aspect)));
    const done = new Set<string>();
    const visit = (name: string, path: string[]) => {
        if (path.includes(name)) throw new Error(`Pipeline declarations form a cycle: ${[...path, name].join(" -> ")}`);
        if (done.has(name)) return;
        for (const following of next(name)) visit(following, [...path, name]);
        done.add(name);
    };
    for (const name of names) visit(name, []);
}

assertDeclarations(PIPELINES);
