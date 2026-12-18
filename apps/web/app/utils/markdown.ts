import { rangiCodeBlocks } from "@comark/plugin-rangi";
import { createMarkdownParser, defineComarkPlugin, type MarkdownDocument, type Node } from "comark";
import security from "comark/plugins/security";
import { github } from "rangi/themes";
import type { ComputedRef, InjectionKey } from "vue";
import type { InlineImage } from "@/types/post";
import { BODY_PARSER_OPTIONS, BODY_PARSER_PLUGINS, INLINE_IMAGE_EID, inlineImageEid } from "../../../server/src/lib/markdown/body";

export { INLINE_IMAGE_EID, inlineImageEid };

export interface InlineImageLightboxItem {
    eid: string;
    alt: string;
    image: InlineImage;
}

export interface InlineImageRenderContext {
    inlineImages: ComputedRef<Record<string, InlineImage> | null | undefined>;
    open: (eid: string) => void;
}

export const INLINE_IMAGE_CONTEXT_KEY: InjectionKey<InlineImageRenderContext> = Symbol("inline-image-render-context");

/**
 * External link check complementing `comark/plugins/security`: `security` treats relative paths (`/foo`, `//host`) as
 * same-origin safe via `DUMMY_BASE` and strips rejected `href` attrs instead of unwrapping `<a>` into plain text.
 * Only `http`, `https`, and `mailto` URLs may become clickable links (docs/content_model.zh-Hans.md "3.6").
 */
export function isSafeLinkUrl(href: unknown): href is string {
    if (typeof href !== "string") return false;
    const trimmed = href.trim();
    if (!trimmed) return false;
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return false;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return parsed.hostname.length > 0;
        }
        if (parsed.protocol === "mailto:") {
            return trimmed.slice("mailto:".length).trim().length > 0;
        }
        return false;
    } catch {
        return false;
    }
}

function rewriteBodyNode(node: Node): Node[] {
    if (typeof node === "string") return [node];
    const [tag, attrs = {}, ...children] = node;
    if (tag === null) return [];

    // Rewritten before `security()` so `inline:<eid>` is not stripped as an unknown image protocol and external
    // images never render an `<img>` tag (becoming links when http/https/mailto, otherwise literal fallback text).
    if (tag === "img") {
        const eid = inlineImageEid(attrs.src);
        const alt = typeof attrs.alt === "string" ? attrs.alt : "";
        if (eid) {
            return [["inline-image", { eid, alt }]];
        }
        if (isSafeLinkUrl(attrs.src)) {
            const href = attrs.src.trim();
            return [["a", { href, target: "_blank", rel: "noopener noreferrer" }, alt || href]];
        }
        const fallbackText = alt || (typeof attrs.src === "string" ? attrs.src : "");
        return fallbackText ? [fallbackText] : [];
    }

    const rewrittenChildren = children.flatMap(rewriteBodyNode);

    if (tag === "a") {
        if (isSafeLinkUrl(attrs.href)) {
            return [["a", { href: attrs.href.trim(), target: "_blank", rel: "noopener noreferrer" }, ...rewrittenChildren]];
        }
        return rewrittenChildren;
    }

    return [[tag, attrs, ...rewrittenChildren]];
}

const bodyPolicyPlugin = defineComarkPlugin(() => ({
    name: "body-media-and-link-policy",
    post(state) {
        state.tree.nodes = state.tree.nodes.flatMap(rewriteBodyNode);
    },
}));

function rewriteMermaidNode(node: Node): Node {
    if (typeof node === "string") return node;
    const [tag, attrs = {}, ...children] = node;
    if (tag === null) return node;

    if (
        tag === "pre" &&
        typeof attrs.language === "string" &&
        attrs.language.trim().toLowerCase() === "mermaid" &&
        children.length === 1 &&
        Array.isArray(children[0]) &&
        children[0][0] === "code" &&
        typeof children[0][2] === "string"
    ) {
        return ["mermaid", { content: children[0][2] }];
    }

    return [tag, attrs, ...children.map(rewriteMermaidNode)];
}

const ALLOWED_TAGS = [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "code",
    "ul",
    "ol",
    "li",
    "hr",
    "br",
    "strong",
    "em",
    "del",
    "sub",
    "sup",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "a",
    "math",
    "inline-image",
];

const parseWithComark = createMarkdownParser({
    ...BODY_PARSER_OPTIONS,
    plugins: [
        ...BODY_PARSER_PLUGINS,
        bodyPolicyPlugin(),
        security({
            allowedTags: ALLOWED_TAGS,
            tagFallback: () => false,
            allowedProtocols: ["http", "https", "mailto"],
            allowDataImages: false,
            frontmatter: true,
        }),
    ],
});

/**
 * Parses and sanitizes a post's Markdown body into a Comark document ready for `<MarkdownDocument>`.
 * Shares parser options and `@comark/plugin-katex` with `apps/server/src/lib/markdown/body.ts`.
 * Mermaid rewriting and rangi highlighting run after `security()` so untrusted HTML/attributes stay strictly stripped.
 */
export async function parseBodyMarkdown(markdown: string): Promise<MarkdownDocument> {
    const doc = await parseWithComark(markdown);
    const withMermaid: MarkdownDocument = {
        nodes: doc.nodes.map(rewriteMermaidNode),
        frontmatter: {},
        meta: {},
    };
    return await rangiCodeBlocks(withMermaid, {
        theme: github,
        inlineCode: false,
        lineNumbers: true,
    });
}

export interface InlineImageRef {
    eid: string;
    alt: string;
}

/** Collects unique `inline-image` references in order of first appearance in a sanitized body AST. */
export function extractInlineImageRefs(doc: MarkdownDocument): InlineImageRef[] {
    const seen = new Set<string>();
    const refs: InlineImageRef[] = [];
    const visit = (node: Node) => {
        if (typeof node === "string") return;
        const [tag, attrs, ...children] = node;
        if (tag === null) return;
        if (tag === "inline-image" && typeof attrs.eid === "string") {
            if (!seen.has(attrs.eid)) {
                seen.add(attrs.eid);
                refs.push({ eid: attrs.eid, alt: typeof attrs.alt === "string" ? attrs.alt : "" });
            }
            return;
        }
        for (const child of children) visit(child);
    };
    for (const node of doc.nodes) visit(node);
    return refs;
}
