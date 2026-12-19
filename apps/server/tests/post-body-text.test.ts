import { describe, expect, test } from "bun:test";
import { PostFormat } from "@/db/schema";
import { bodyPlainText, EXCERPT_LENGTH, excerptOf, readPostBody } from "@/features/post/body-text";
import { inlineImageRefs, markdownPlainText } from "@stationary/markdown";

/**
 * The plain text of a description (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"), which search documents
 * and card excerpts use: read from the same parse that finds the inline images, with no Markdown syntax left.
 */
describe("Markdown plain text", () => {
    const answer = [
        "# 标题",
        "",
        "第一段有**加粗**、*斜体*、~~删除~~和[链接](https://example.com)。",
        "",
        "![一张图的说明](inline:v2-abc)",
        "",
        "质能方程 $E = mc^2$，价格 \\$5。",
        "",
        "| 列一 | 列二 |",
        "| --- | --- |",
        "| 甲 | 乙 |",
        "",
        "> 引用",
        "",
        "- 一项",
        "- 二项",
        "",
        "```js",
        "const x = 1;",
        "```",
    ].join("\n");

    test("keeps the text a reader sees, image captions and TeX source, and none of the syntax", async () => {
        const text = await markdownPlainText(answer);
        expect(text).toBe(
            [
                "标题",
                "第一段有加粗、斜体、删除和链接。",
                "一张图的说明",
                "质能方程 E = mc^2，价格 $5。",
                "列一 列二",
                "甲 乙",
                "引用",
                "一项",
                "二项",
                "const x = 1;",
            ].join("\n"),
        );
        for (const syntax of ["**", "![", "inline:", "](", "~~", "| ---", "```", "# "]) expect(text).not.toContain(syntax);
    });

    test("reads the same images as the inline image references", async () => {
        const markdown = "![a](inline:one) and ![b](inline:two) and `![c](inline:code)` and ![d](https://x.test/d.png)";
        expect(await inlineImageRefs(markdown)).toEqual(["one", "two"]);
        // Every image shows its caption; code stays code, as the reader sees it.
        expect(await markdownPlainText(markdown)).toBe("a and b and ![c](inline:code) and d");
    });

    test("keeps TeX source for formulas and ignores inline: inside formulas", async () => {
        const markdown = "Formula $x^2$ and $![ignored](inline:in_math)$ and:\n\n$$\na + b\n$$";
        expect(await inlineImageRefs(markdown)).toEqual([]);
        expect(await markdownPlainText(markdown)).toBe("Formula x^2 and ![ignored](inline:in_math) and:\na + b");
    });

    test("raw HTML and component syntax are text, as the reader sees them", async () => {
        expect(await markdownPlainText("<b>x</b> ::comp")).toBe("<b>x</b> ::comp");
    });

    test("a TEXT description is already plain: its `*` and `#` are characters", async () => {
        expect(await bodyPlainText("# not a heading **x**", PostFormat.TEXT)).toBe("# not a heading **x**");
        expect(await bodyPlainText("# a heading **x**", PostFormat.MARKDOWN)).toBe("a heading x");
    });
});

describe("card excerpt", () => {
    const excerpt = async (description: string, format: PostFormat) => excerptOf((await readPostBody(description, format)).plainText);

    test("is the start of the plain text, cut after parsing so no half of the syntax is left", async () => {
        const long = `**${"字".repeat(EXCERPT_LENGTH + 50)}**`;
        expect(await excerpt(long, PostFormat.MARKDOWN)).toBe("字".repeat(EXCERPT_LENGTH));
    });

    test("counts characters as a reader does and never splits one", async () => {
        const family = "👨‍👩‍👧";
        expect(await excerpt(family.repeat(EXCERPT_LENGTH + 1), PostFormat.TEXT)).toBe(family.repeat(EXCERPT_LENGTH));
    });

    test("is empty when the description has no text", async () => {
        expect(await excerpt("", PostFormat.TEXT)).toBe("");
        expect(await excerpt("  \n ", PostFormat.TEXT)).toBe("");
        expect(await excerpt("![](inline:x)", PostFormat.MARKDOWN)).toBe("");
    });

    test("one parse gives both the images to keep and the text to cut", async () => {
        expect(await readPostBody("**a** ![cap](inline:one)", PostFormat.MARKDOWN)).toEqual({
            inlineImageRefs: ["one"],
            plainText: "a cap",
        });
        expect(await readPostBody("![cap](inline:one)", PostFormat.TEXT)).toEqual({ inlineImageRefs: [], plainText: "![cap](inline:one)" });
    });
});
