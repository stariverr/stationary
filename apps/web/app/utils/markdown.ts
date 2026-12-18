import {
    createMarkdownParser,
    defineComarkPlugin,
    type MarkdownDocument,
    type MarkdownExitPlugin,
    type Node,
    type ParserOptions,
} from "comark";
import type { ComputedRef, InjectionKey } from "vue";
import type { InlineImage } from "@/types/post";

type MarkdownExitInstance = Parameters<MarkdownExitPlugin>[0];
type BlockRuleFn = Parameters<MarkdownExitInstance["block"]["ruler"]["after"]>[2];
type InlineRuleFn = Parameters<MarkdownExitInstance["inline"]["ruler"]["after"]>[2];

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
 * Same Comark parser options as `apps/server/src/lib/markdown/body.ts`, so the web and server parse the exact same
 * Markdown dialect and extract the exact same `inline:<eid>` image references. Every default plugin is off: raw HTML,
 * component syntax (`::name`), attributes, alerts, task lists, frontmatter and linkify stay plain text.
 */
export const BODY_PARSER_OPTIONS = {
    registerDefaultPlugins: false,
    autoClose: false,
    autoUnwrap: false,
    headingIds: false,
} as const satisfies ParserOptions;

/** The characters an inline image's `external_id` may use: what a link destination carries without escaping or normalizing. */
export const INLINE_IMAGE_EID = /^[A-Za-z0-9._~-]+$/;

const INLINE_PREFIX = "inline:";

function hasControlChar(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

/** The `eid` an image destination names, or null when it is not `inline:<eid>`. */
export function inlineImageEid(src: unknown): string | null {
    if (typeof src !== "string" || !src.startsWith(INLINE_PREFIX)) return null;
    const eid = src.slice(INLINE_PREFIX.length);
    return INLINE_IMAGE_EID.test(eid) ? eid : null;
}

/**
 * Only `http`, `https` and `mailto` URLs may become clickable links (docs/content_model.zh-Hans.md "3.6").
 * Rejects control characters, relative/protocol-relative paths, `javascript:`, `vbscript:`, `data:`, `ftp:`, etc.
 */
export function isSafeLinkUrl(href: unknown): href is string {
    if (typeof href !== "string") return false;
    const trimmed = href.trim();
    if (!trimmed || hasControlChar(trimmed)) return false;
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

function isWhitespaceCode(code: number): boolean {
    return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c || code === 0x0b;
}

function isDigitCode(code: number): boolean {
    return code >= 0x30 && code <= 0x39;
}

/** Finds an unescaped `$$` in `line` starting from index 0, or `-1` if absent. */
function findClosingDoubleDollar(line: string): number {
    for (let i = 0; i < line.length - 1; i++) {
        if (line.charCodeAt(i) === 0x5c) {
            i += 1;
            continue;
        }
        if (line.charCodeAt(i) === 0x24 && line.charCodeAt(i + 1) === 0x24) {
            return i;
        }
    }
    return -1;
}

/**
 * Block rule for `$$ ... $$` display math (single-line or multi-line).
 * Registered after `fence` so `$$` inside fenced or indented code blocks stays literal code.
 */
const mathBlockRule: BlockRuleFn = (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine]! + state.tShift[startLine]!;
    const startMax = state.eMarks[startLine]!;
    if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
    if (startPos + 2 > startMax) return false;
    if (state.src.charCodeAt(startPos) !== 0x24 || state.src.charCodeAt(startPos + 1) !== 0x24) return false;

    const firstLine = state.src.slice(startPos + 2, startMax);
    const sameLineClose = findClosingDoubleDollar(firstLine);
    if (sameLineClose !== -1) {
        if (firstLine.slice(sameLineClose + 2).trim() !== "") return false;
        const content = firstLine.slice(0, sameLineClose).trim();
        if (!content) return false;
        if (silent) return true;
        state.line = startLine + 1;
        const token = state.push("math_block", "math", 0);
        token.block = true;
        token.content = content;
        token.markup = "$$";
        token.map = [startLine, state.line];
        return true;
    }

    let nextLine = startLine;
    let found = false;
    let lastLineContent = "";
    while (nextLine + 1 < endLine) {
        nextLine += 1;
        const lineStart = state.bMarks[nextLine]! + state.tShift[nextLine]!;
        const lineMax = state.eMarks[nextLine]!;
        if (lineStart < lineMax && state.sCount[nextLine]! < state.blkIndent) break;
        const line = state.src.slice(lineStart, lineMax);
        const closeIdx = findClosingDoubleDollar(line);
        if (closeIdx !== -1 && line.slice(closeIdx + 2).trim() === "") {
            lastLineContent = line.slice(0, closeIdx);
            found = true;
            break;
        }
    }

    if (!found) return false;
    const middle = state.getLines(startLine + 1, nextLine, state.blkIndent, false);
    const content = [firstLine, middle, lastLineContent]
        .filter((part) => part.length > 0)
        .join("\n")
        .trim();
    if (!content) return false;
    if (silent) return true;

    state.line = nextLine + 1;
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.content = content;
    token.markup = "$$";
    token.map = [startLine, state.line];
    return true;
};

/**
 * Inline rule for strict `$...$` and inline `$$...$$` math (docs/content_model.zh-Hans.md "3.6").
 * - Opening `$` must not be followed by whitespace.
 * - Closing `$` must not be preceded by whitespace or followed by a digit (so "$100 to $200" stays literal text).
 * - Registered after `backticks` and before `strikethrough`/`emphasis` so `*` and `_` inside math stay intact.
 */
const mathInlineRule: InlineRuleFn = (state, silent) => {
    const pos = state.pos;
    const max = state.posMax;
    if (state.src.charCodeAt(pos) !== 0x24) return false;

    // Inline `$$...$$` inside a paragraph (e.g. "Result: $$x^2$$")
    if (pos + 1 < max && state.src.charCodeAt(pos + 1) === 0x24) {
        let match = pos + 2;
        while (match < max) {
            const ch = state.src.charCodeAt(match);
            if (ch === 0x5c) {
                match += 2;
                continue;
            }
            if (ch === 0x24 && match + 1 < max && state.src.charCodeAt(match + 1) === 0x24) {
                const content = state.src.slice(pos + 2, match).trim();
                if (!content) return false;
                if (!silent) {
                    const token = state.push("math_block", "math", 0);
                    token.content = content;
                    token.markup = "$$";
                }
                state.pos = match + 2;
                return true;
            }
            match += 1;
        }
        return false;
    }

    // Strict inline `$...$`: opening `$` must not be followed by whitespace.
    if (pos + 1 >= max || isWhitespaceCode(state.src.charCodeAt(pos + 1))) return false;

    let match = pos + 1;
    while (match < max) {
        const ch = state.src.charCodeAt(match);
        if (ch === 0x5c) {
            match += 2;
            continue;
        }
        if (ch === 0x24) {
            // Empty `$$` is not inline math.
            if (match === pos + 1) return false;
            // Closing `$` must not be preceded by whitespace or followed by a digit.
            const prevIsSpace = isWhitespaceCode(state.src.charCodeAt(match - 1));
            const nextIsDigit = match + 1 < max && isDigitCode(state.src.charCodeAt(match + 1));
            if (prevIsSpace || nextIsDigit) return false;

            const content = state.src.slice(pos + 1, match);
            if (!silent) {
                const token = state.push("math_inline", "math", 0);
                token.content = content;
                token.markup = "$";
            }
            state.pos = match + 1;
            return true;
        }
        match += 1;
    }

    return false;
};

export const strictMathPlugin = defineComarkPlugin(() => ({
    name: "strict-math",
    markdownItPlugins: [
        (md: MarkdownExitInstance) => {
            md.block.ruler.after("fence", "math_block", mathBlockRule, {
                alt: ["paragraph", "reference", "blockquote", "list"],
            });
            md.inline.ruler.after("backticks", "math_inline", mathInlineRule);
        },
    ],
}));

const parseWithComark = createMarkdownParser({
    ...BODY_PARSER_OPTIONS,
    plugins: [strictMathPlugin()],
});

const ALLOWED_TAGS = new Set([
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
    "fragment",
]);

const ALLOWED_TEXT_ALIGN = new Set(["text-align:left", "text-align:center", "text-align:right"]);

function sanitizeAttributes(tag: string, attrs: Record<string, unknown>): Record<string, unknown> {
    if (tag === "ol" && (typeof attrs.start === "string" || typeof attrs.start === "number")) {
        return { start: attrs.start };
    }
    if (tag === "code" && typeof attrs.class === "string" && /^language-[A-Za-z0-9_+-]+$/.test(attrs.class)) {
        return { class: attrs.class };
    }
    if ((tag === "th" || tag === "td") && typeof attrs.style === "string" && ALLOWED_TEXT_ALIGN.has(attrs.style)) {
        return { style: attrs.style };
    }
    return {};
}

function sanitizeNode(node: Node): Node[] {
    if (typeof node === "string") return [node];
    const [tag, attrs = {}, ...children] = node;
    if (tag === null) return [];

    if (tag === "img") {
        const eid = inlineImageEid(attrs.src);
        const alt = typeof attrs.alt === "string" ? attrs.alt : "";
        if (eid) {
            return [["inline-image", { eid, alt }]];
        }
        // Any non-inline image URL must never load an image; safe protocols render as a link, others as text.
        if (isSafeLinkUrl(attrs.src)) {
            const href = attrs.src.trim();
            return [["a", { href, target: "_blank", rel: "noopener noreferrer" }, alt || href]];
        }
        const fallbackText = alt || (typeof attrs.src === "string" ? attrs.src : "");
        return fallbackText ? [fallbackText] : [];
    }

    const sanitizedChildren = children.flatMap(sanitizeNode);

    if (tag === "a") {
        if (isSafeLinkUrl(attrs.href)) {
            return [["a", { href: attrs.href.trim(), target: "_blank", rel: "noopener noreferrer" }, ...sanitizedChildren]];
        }
        // Disallowed link protocols stay literal text without an `<a>` element.
        return sanitizedChildren;
    }

    if (tag === "math") {
        const cls = attrs.class === "math block" ? "math block" : "math inline";
        const content = typeof attrs.content === "string" ? attrs.content : "";
        return [["math", { class: cls, content }]];
    }

    if (!ALLOWED_TAGS.has(tag)) {
        return sanitizedChildren;
    }

    return [[tag, sanitizeAttributes(tag, attrs), ...sanitizedChildren]];
}

/**
 * Parses and sanitizes a post's Markdown body into a Comark document ready for `<MarkdownDocument>`.
 * Guarantees: no raw HTML, no component syntax, images only from `inline:<eid>` (external images become links or text),
 * and links only for `http`, `https`, and `mailto` (all other link targets flatten to text).
 */
export async function parseBodyMarkdown(markdown: string): Promise<MarkdownDocument> {
    const doc = await parseWithComark(markdown);
    return {
        nodes: doc.nodes.flatMap(sanitizeNode),
        frontmatter: {},
        meta: {},
    };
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
