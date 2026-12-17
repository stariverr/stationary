/**
 * How a post's Markdown description is parsed (docs/external_api.contract.md "Rich-text bodies and inline images").
 * The web renders descriptions with the same comark options, so both read the same images out of the same text: keep
 * this module free of server imports so the web can import it as it is.
 */
import { createMarkdownParser, type Node, type ParserOptions } from "comark";

/**
 * CommonMark with GFM tables and strikethrough, which comark's core parses. Every default plugin is off: raw HTML,
 * component syntax (`::name`), attributes, alerts, task lists, frontmatter and linkify stay plain text.
 * Incomplete syntax is not closed (that is for streamed text) and headings get no ids.
 */
export const BODY_PARSER_OPTIONS = {
    registerDefaultPlugins: false,
    autoClose: false,
    autoUnwrap: false,
    headingIds: false,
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

/**
 * The `eid`s of the inline images a description shows, each once, in the order they first appear. An image inside a
 * code span or block is code: the parser keeps that as text, so it never shows up as an `img` node.
 */
export async function inlineImageRefs(markdown: string): Promise<string[]> {
    if (!markdown.includes(INLINE_PREFIX)) return [];
    const { nodes } = await parseBody(markdown);
    const refs = new Set<string>();
    const visit = (node: Node) => {
        if (typeof node === "string" || node[0] === null) return;
        const [tag, attrs, ...children] = node;
        if (tag === "img") {
            const eid = inlineImageEid(attrs.src);
            if (eid) refs.add(eid);
        }
        children.forEach(visit);
    };
    nodes.forEach(visit);
    return [...refs];
}
