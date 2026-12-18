/**
 * How a post's Markdown description is parsed (docs/external_api.contract.md "Rich-text bodies and inline images").
 * The web renders descriptions with the same comark options, so both read the same images out of the same text: keep
 * this module free of server imports so the web can import it as it is.
 */
import math from "@comark/plugin-katex";
import { createMarkdownParser, type ComarkPlugin, type Node, type ParserOptions } from "comark";

/**
 * CommonMark with GFM tables and strikethrough (which comark's core parses) plus `@comark/plugin-katex` for math.
 * Every default plugin is off: raw HTML, component syntax (`::name`), attributes, alerts, task lists, frontmatter and
 * linkify stay plain text. Incomplete syntax is not closed (that is for streamed text) and headings get no ids.
 */
export const BODY_PARSER_PLUGINS: ComarkPlugin[] = [math()];

export const BODY_PARSER_OPTIONS = {
    registerDefaultPlugins: false,
    autoClose: false,
    autoUnwrap: false,
    headingIds: false,
    plugins: BODY_PARSER_PLUGINS,
} as const satisfies ParserOptions;

export const parseBody = createMarkdownParser(BODY_PARSER_OPTIONS);

/** The characters an inline image's `external_id` may use: what a link destination carries without escaping or normalizing. */
export const INLINE_IMAGE_EID = /^[A-Za-z0-9._~-]+$/;

const INLINE_PREFIX = "inline:";

/** The `eid` an image destination names, or null when it is not `inline:<eid>` (then it is shown as a link). */
export function inlineImageEid(src: unknown): string | null {
    if (typeof src !== "string" || !src.startsWith(INLINE_PREFIX)) return null;
    const eid = src.slice(INLINE_PREFIX.length);
    return INLINE_IMAGE_EID.test(eid) ? eid : null;
}

/** What one parse of a Markdown description yields: the images it shows and the text a reader sees. */
export interface MarkdownBody {
    /** The `eid`s of the inline images it shows, each once, in the order they first appear. */
    inlineImageRefs: string[];
    /** The text without its Markdown (see `markdownPlainText`). */
    plainText: string;
}

/** Elements that stand on lines of their own: their text is set off from what comes before and after. */
const BLOCK_TAGS = new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tr",
    "hr",
]);

/**
 * Reads a description once for everything the server takes from it. An image inside a code span or block is code: the
 * parser keeps that as text, so it never shows up as an `img` node, and it stays in the plain text as written.
 *
 * The plain text is what a reader sees, without the Markdown: an image becomes its caption (its alt text), a link its
 * text, code and math their source, and each block a line of its own, with blank lines dropped. Search documents and
 * card excerpts use it, so neither shows `**`, `![` or `inline:` (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图").
 */
export async function readMarkdownBody(markdown: string): Promise<MarkdownBody> {
    const { nodes } = await parseBody(markdown);
    const refs = new Set<string>();
    const text = (node: Node): string => {
        if (typeof node === "string") return node;
        const [tag, attrs, ...children] = node;
        if (tag === null) return "";
        if (tag === "img") {
            const eid = inlineImageEid(attrs.src);
            if (eid) refs.add(eid);
            return typeof attrs.alt === "string" ? attrs.alt : "";
        }
        if (tag === "math") {
            const tex = typeof attrs.content === "string" ? attrs.content : children.map(text).join("");
            return typeof attrs.class === "string" && attrs.class.split(/\s+/).includes("block") ? `\n${tex}\n` : tex;
        }
        if (tag === "br") return "\n";
        // A table row's cells are siblings with nothing between them.
        const inner = children.map(text).join(tag === "tr" ? " " : "");
        return BLOCK_TAGS.has(tag) ? `\n${inner}\n` : inner;
    };
    const plainText = nodes
        .map(text)
        .join("\n")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n");
    return { inlineImageRefs: [...refs], plainText };
}

/** The `eid`s of the inline images a description shows, each once, in the order they first appear. */
export async function inlineImageRefs(markdown: string): Promise<string[]> {
    if (!markdown.includes(INLINE_PREFIX)) return [];
    return (await readMarkdownBody(markdown)).inlineImageRefs;
}

/** The text a reader sees in a description, without its Markdown (see `readMarkdownBody`). */
export async function markdownPlainText(markdown: string): Promise<string> {
    return (await readMarkdownBody(markdown)).plainText;
}
