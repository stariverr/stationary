import { describe, expect, test } from "bun:test";
import { toPostFromDetail } from "@/queries/posts";
import type { ApiPostDetail } from "@/types/post";
import {
    BODY_PARSER_OPTIONS as SERVER_BODY_PARSER_OPTIONS,
    inlineImageRefs as serverInlineImageRefs,
} from "../../../server/src/lib/markdown/body";
import { BODY_PARSER_OPTIONS, extractInlineImageRefs, inlineImageEid, isSafeLinkUrl, parseBodyMarkdown } from "./markdown";

function collectTags(nodes: unknown[]): string[] {
    const tags: string[] = [];
    const visit = (node: unknown) => {
        if (!Array.isArray(node)) return;
        if (typeof node[0] === "string") tags.push(node[0]);
        for (let i = 2; i < node.length; i++) visit(node[i]);
    };
    for (const node of nodes) visit(node);
    return tags;
}

describe("Markdown body parsing and server parity", () => {
    test("shares exact parser options with apps/server/src/lib/markdown/body.ts", () => {
        expect(BODY_PARSER_OPTIONS).toEqual(SERVER_BODY_PARSER_OPTIONS);
    });

    test("extracts the exact same inline image eids in the same order as the server", async () => {
        const md = [
            "Intro ![first](inline:v2-abc_123) and ![dup](inline:v2-abc_123).",
            "",
            "Second ![second](inline:img.2~ok) and external ![ext](https://example.com/a.png).",
            "",
            "Code span `![code](inline:ignored_code)` and invalid ![bad](inline:bad/id).",
            "",
            "```md",
            "![fenced](inline:ignored_fence)",
            "```",
        ].join("\n");

        const doc = await parseBodyMarkdown(md);
        const webRefs = extractInlineImageRefs(doc).map((r) => r.eid);
        const serverRefs = await serverInlineImageRefs(md);
        expect(webRefs).toEqual(serverRefs);
        expect(webRefs).toEqual(["v2-abc_123", "img.2~ok"]);
    });

    test("parses headings, lists, blockquotes, code, tables, and strikethrough", async () => {
        const md = [
            "# Heading 1",
            "",
            "## Heading 2",
            "",
            "- bullet",
            "1. ordered",
            "",
            "> quote",
            "",
            "Inline `code` and ~~deleted~~.",
            "",
            "| A | B |",
            "| :--- | ---: |",
            "| 1 | 2 |",
            "",
            "```ts",
            "const x = 1;",
            "```",
        ].join("\n");

        const doc = await parseBodyMarkdown(md);
        const tags = collectTags(doc.nodes);
        for (const expected of [
            "h1",
            "h2",
            "ul",
            "ol",
            "li",
            "blockquote",
            "code",
            "del",
            "table",
            "thead",
            "tbody",
            "tr",
            "th",
            "td",
            "pre",
        ]) {
            expect(tags).toContain(expected);
        }
    });
});

describe("Strict math delimiter parsing", () => {
    test("parses valid inline and display formulas", async () => {
        const md = [
            "Inline $E = mc^2$ and $x_1 * y_2$ and $n$th.",
            "",
            "$$",
            "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
            "$$",
            "",
            "Single-line block:",
            "",
            "$$a^2 + b^2 = c^2$$",
        ].join("\n");

        const doc = await parseBodyMarkdown(md);
        const mathNodes: Array<{ cls: unknown; content: unknown }> = [];
        const visit = (node: unknown) => {
            if (!Array.isArray(node)) return;
            if (node[0] === "math") mathNodes.push({ cls: node[1]?.class, content: node[1]?.content });
            for (let i = 2; i < node.length; i++) visit(node[i]);
        };
        for (const node of doc.nodes) visit(node);

        expect(mathNodes).toEqual([
            { cls: "math inline", content: "E = mc^2" },
            { cls: "math inline", content: "x_1 * y_2" },
            { cls: "math inline", content: "n" },
            { cls: "math block", content: "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" },
            { cls: "math block", content: "a^2 + b^2 = c^2" },
        ]);
    });

    test("keeps currency, spaced dollars, digit-followed closers, and code math as literal text", async () => {
        const samples = [
            "From $100 to $200.",
            "从 $100 涨到 $200。",
            "Spaces $ x $ and $x $ and $ x$.",
            "Followed by digit $x$5.",
            "Escaped \\$x\\$.",
            "Empty $$.",
            "`$x^2$`",
        ];

        for (const sample of samples) {
            const doc = await parseBodyMarkdown(sample);
            expect(collectTags(doc.nodes)).not.toContain("math");
        }
    });

    test("parses math after currency on the same line", async () => {
        const doc = await parseBodyMarkdown("从 $100 涨到 $200，质能方程 $E = mc^2$。");
        expect(doc.nodes).toEqual([
            ["p", {}, "从 $100 涨到 $200，质能方程 ", ["math", { class: "math inline", content: "E = mc^2" }], "。"],
        ]);
    });
});

describe("Security sanitization", () => {
    test("keeps raw HTML and component syntax as literal text", async () => {
        const md = [
            "<script>alert(1)</script> <b>bold</b> <img src=https://evil.com/x.png onerror=alert(1)>",
            "",
            "::callout",
            "inside",
            "::",
            "",
            ":badge[hello]{.danger}",
        ].join("\n");

        const doc = await parseBodyMarkdown(md);
        const tags = collectTags(doc.nodes);
        expect(tags).toEqual(["p", "p", "p"]);
        expect(JSON.stringify(doc.nodes)).toContain("<script>alert(1)</script>");
        expect(JSON.stringify(doc.nodes)).toContain("::callout");
        expect(JSON.stringify(doc.nodes)).toContain(":badge[hello]{.danger}");
    });

    test("allows only inline:<eid> images and converts other image URLs to links or text", async () => {
        const md = [
            "![ok](inline:valid_1.2~3)",
            "![ext](https://evil.com/pic.png)",
            "![http-ext](http://evil.com/pic.png)",
            "![ftp](ftp://evil.com/pic.png)",
            "![data](data:image/png;base64,AAAA)",
            "![js](javascript:alert(1))",
            "![bad-eid](inline:bad/eid)",
        ].join("\n\n");

        const doc = await parseBodyMarkdown(md);
        const tags = collectTags(doc.nodes);
        expect(tags).not.toContain("img");
        expect(doc.nodes).toEqual([
            ["p", {}, ["inline-image", { eid: "valid_1.2~3", alt: "ok" }]],
            ["p", {}, ["a", { href: "https://evil.com/pic.png", target: "_blank", rel: "noopener noreferrer" }, "ext"]],
            ["p", {}, ["a", { href: "http://evil.com/pic.png", target: "_blank", rel: "noopener noreferrer" }, "http-ext"]],
            ["p", {}, "ftp"],
            ["p", {}, "data"],
            ["p", {}, "![js](javascript:alert(1))"],
            ["p", {}, "bad-eid"],
        ]);
    });

    test("allows only http, https, and mailto links and flattens everything else to text", async () => {
        const md = [
            "[https](https://example.com)",
            "[http](http://example.com)",
            "[mail](mailto:user@example.com)",
            "[ftp](ftp://example.com)",
            "[rel](/posts/123)",
            "[proto](//evil.com)",
            "[js](javascript:alert(1))",
            "[bold-ftp](**bold**)(ftp://example.com)",
        ].join(" ");

        const doc = await parseBodyMarkdown(md);
        const links: string[] = [];
        const visit = (node: unknown) => {
            if (!Array.isArray(node)) return;
            if (node[0] === "a") links.push(String(node[1]?.href));
            for (let i = 2; i < node.length; i++) visit(node[i]);
        };
        for (const node of doc.nodes) visit(node);

        expect(links).toEqual(["https://example.com", "http://example.com", "mailto:user@example.com"]);
        expect(inlineImageEid("inline:abc_123")).toBe("abc_123");
        expect(inlineImageEid("inline:bad/id")).toBeNull();
        expect(isSafeLinkUrl("https://example.com")).toBe(true);
        expect(isSafeLinkUrl("mailto:a@b.c")).toBe(true);
        expect(isSafeLinkUrl("javascript:alert(1)")).toBe(false);
        expect(isSafeLinkUrl("//evil.com")).toBe(false);
        expect(isSafeLinkUrl("/relative")).toBe(false);
    });

    test("toPostFromDetail preserves format and inline_images", () => {
        const detail: ApiPostDetail = {
            id: "11111111-1111-4111-8111-111111111111",
            library_id: "lib-1",
            kind: "ARTICLE",
            title: "Article",
            excerpt: "Excerpt",
            source: "ZHIHU",
            tags: [],
            author_name: "Author",
            author_avatar_url: null,
            create_time: null,
            published_time: null,
            media: [],
            type: "TEXT",
            sync_status: "COMPLETED",
            error_kind: null,
            rating: null,
            cover: null,
            quote_cover: null,
            reply_to: null,
            description: "# Hello",
            format: "MARKDOWN",
            inline_images: {
                a: { status: "PENDING", width: null, height: null, preview: null },
            },
            eid: "article:1",
            url: null,
            author_external_id: null,
            media_count: 0,
        };
        const mapped = toPostFromDetail(detail);
        expect(mapped.format).toBe("MARKDOWN");
        expect(mapped.inline_images).toEqual(detail.inline_images);
    });
});
