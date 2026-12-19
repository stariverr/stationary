/**
 * Static check that only `setPostBody` writes a post's body (docs/content_model.zh-Hans.md "4.1"): `description`,
 * `format` and the `excerpt` read from them change together, from one parse, or the excerpt and the inline images
 * drift from the text. Every `.insert(Post).values(…)` and `.update(Post).set(…)` elsewhere must take a value whose
 * type cannot carry those columns, and no raw SQL may write them. Copying posts copies rows as they are, excerpt
 * included, so it is the one other writer.
 */
import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import { isUnionType, SymbolFlags, type Program, type Type, type TypeReference } from "typescript/async";
import { isCallExpression, isPropertyAccessExpression, isTaggedTemplateExpression, type Node } from "typescript/ast";
import { descendants, serverRoot, serverSourceFiles, srcDir, where, withSourceProgram } from "./source-program";

const BODY_COLUMNS = ["description", "format", "excerpt"];
const ALLOWED = new Set(["src/features/post/post-body.ts", "src/features/library/copy-posts.ts"]);

/** Where code writes a post's body, as `file:line column`, outside the allowed writers. */
async function findBodyWrites(program: Program): Promise<{ writes: string[]; postWrites: number }> {
    const checker = program.getProject().checker;
    const schemaFile = (await program.getSourceFile(join(srcDir, "db/schema/index.ts")))!;
    const schemaExports = await checker.getExportsOfModule((await checker.getSymbolAtLocation(schemaFile))!);
    const postSymbol = schemaExports.find((symbol) => symbol.name === "Post")!;

    const isPostTable = async (node: Node) => {
        let symbol = await checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await checker.getAliasedSymbol(symbol);
        return symbol?.id === postSymbol.id;
    };
    /** The columns among BODY_COLUMNS that a value of this type may carry; an array carries what its items do. */
    const bodyColumnsOf = async (type: Type): Promise<string[]> => {
        const item = (await checker.isArrayType(type)) ? (await checker.getTypeArguments(type as TypeReference))[0]! : type;
        const parts = isUnionType(item) ? await item.getTypes() : [item];
        const columns: string[] = [];
        for (const column of BODY_COLUMNS) {
            for (const part of parts) {
                if (await checker.getPropertyOfType(part, column)) {
                    columns.push(column);
                    break;
                }
            }
        }
        return columns;
    };

    const writes: string[] = [];
    let postWrites = 0;
    for (const file of await serverSourceFiles(program)) {
        const path = relative(serverRoot, file.fileName);
        for (const node of descendants(file)) {
            // `<x>.insert(Post).values(value)` and `<x>.update(Post).set(value)`.
            if (
                isCallExpression(node) &&
                isPropertyAccessExpression(node.expression) &&
                ["values", "set"].includes(node.expression.name.text) &&
                isCallExpression(node.expression.expression) &&
                isPropertyAccessExpression(node.expression.expression.expression) &&
                ["insert", "update"].includes(node.expression.expression.expression.name.text) &&
                node.expression.expression.arguments[0] &&
                (await isPostTable(node.expression.expression.arguments[0]))
            ) {
                postWrites++;
                const columns = await bodyColumnsOf(await checker.getTypeAtLocation(node.arguments[0]!));
                if (columns.length > 0 && !ALLOWED.has(path)) writes.push(`${where(node)} ${columns.join(", ")}`);
            }
            // Raw SQL that writes the body columns of `post`.
            if (isTaggedTemplateExpression(node) && node.tag.getText() === "sql") {
                const text = node.template.getText();
                const writesPost = /\b(update\s+"?post"?\s|insert\s+into\s+"?post"?\s)/i.test(text);
                if (writesPost && BODY_COLUMNS.some((column) => new RegExp(`\\b${column}\\b`).test(text)) && !ALLOWED.has(path)) {
                    writes.push(`${where(node)} raw SQL`);
                }
            }
        }
    }
    return { writes, postWrites };
}

describe("post body writers", () => {
    test("only setPostBody writes description, format and excerpt; copying posts copies them as they are", async () => {
        const { writes, postWrites } = await withSourceProgram(findBodyWrites);
        // The scan sees the writes it guards: imports, edits, creates and copies all write post rows.
        expect(postWrites).toBeGreaterThan(5);
        expect(writes).toEqual([]);
    }, 60_000);
});
