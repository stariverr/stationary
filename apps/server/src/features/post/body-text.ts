/**
 * What the server reads out of a post's description (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"): the
 * inline images it references and its plain text, which search documents index and text cards show as the excerpt,
 * never the Markdown source.
 */
import { PostFormat } from "@/db/schema";
import { readMarkdownBody, type MarkdownBody } from "@stationary/markdown";

/** A TEXT description is plain text and shows no images; a MARKDOWN one is parsed once for both. */
export async function readPostBody(description: string, format: PostFormat): Promise<MarkdownBody> {
    return format === PostFormat.MARKDOWN ? readMarkdownBody(description) : { inlineImageRefs: [], plainText: description.trim() };
}

/** The plain text of a description: a MARKDOWN one loses its syntax and keeps image captions and TeX. */
export async function bodyPlainText(description: string, format: PostFormat): Promise<string> {
    return (await readPostBody(description, format)).plainText;
}

/** How many characters, as a reader counts them (grapheme clusters), a card excerpt keeps: more than a card shows. */
export const EXCERPT_LENGTH = 300;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The start of a plain text that a text card shows, never splitting a character; empty when there is no text. */
export function excerptOf(plainText: string): string {
    let excerpt = "";
    let count = 0;
    for (const { segment } of graphemes.segment(plainText)) {
        if (count++ === EXCERPT_LENGTH) return excerpt.trimEnd();
        excerpt += segment;
    }
    return excerpt;
}
