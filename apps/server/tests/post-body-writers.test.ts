/**
 * Static check that only `setPostBody` writes a post's body (docs/content_model.zh-Hans.md "4.1"): `description`,
 * `format` and the `excerpt` read from them change together, from one parse, or the excerpt and the inline images
 * drift from the text. Every `.insert(Post).values(…)` and `.update(Post).set(…)` elsewhere must take a value whose
 * type cannot carry those columns, and no raw SQL may write them. Copying posts copies rows as they are, excerpt
 * included, so it is the one other writer.
 */
import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import ts from "typescript";

const root = join(import.meta.dir, "..");
const srcDir = join(root, "src");
const BODY_COLUMNS = ["description", "format", "excerpt"];
const ALLOWED = new Set(["src/features/post/post-body.ts", "src/features/library/copy-posts.ts"]);

function loadProgram() {
    const configPath = join(root, "tsconfig.json");
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    return ts.createProgram(
        parsed.fileNames.filter((file) => file.startsWith(srcDir)),
        parsed.options,
    );
}

/** Where code writes a post's body, as `file:line column`, outside the allowed writers. */
function findBodyWrites(program: ts.Program): { writes: string[]; postWrites: number } {
    const checker = program.getTypeChecker();
    const schemaFile = program.getSourceFile(join(srcDir, "db/schema/index.ts"))!;
    const postSymbol = checker.getExportsOfModule(checker.getSymbolAtLocation(schemaFile)!).find((symbol) => symbol.name === "Post")!;

    const isPostTable = (node: ts.Node) => {
        let symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        return symbol === postSymbol;
    };
    /** The columns among BODY_COLUMNS that a value of this type may carry; an array carries what its items do. */
    const bodyColumnsOf = (type: ts.Type): string[] => {
        const item = checker.isArrayType(type) ? checker.getTypeArguments(type as ts.TypeReference)[0]! : type;
        const parts = item.isUnion() ? item.types : [item];
        return BODY_COLUMNS.filter((column) => parts.some((part) => checker.getPropertyOfType(part, column)));
    };

    const writes: string[] = [];
    let postWrites = 0;
    for (const file of program.getSourceFiles()) {
        if (!file.fileName.startsWith(srcDir) || file.isDeclarationFile) continue;
        const path = relative(root, file.fileName);
        const where = (node: ts.Node) => `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        ts.forEachChild(file, function visit(node) {
            // `<x>.insert(Post).values(value)` and `<x>.update(Post).set(value)`.
            if (
                ts.isCallExpression(node) &&
                ts.isPropertyAccessExpression(node.expression) &&
                ["values", "set"].includes(node.expression.name.text) &&
                ts.isCallExpression(node.expression.expression) &&
                ts.isPropertyAccessExpression(node.expression.expression.expression) &&
                ["insert", "update"].includes(node.expression.expression.expression.name.text) &&
                node.expression.expression.arguments[0] &&
                isPostTable(node.expression.expression.arguments[0])
            ) {
                postWrites++;
                const columns = bodyColumnsOf(checker.getTypeAtLocation(node.arguments[0]!));
                if (columns.length > 0 && !ALLOWED.has(path)) writes.push(`${where(node)} ${columns.join(", ")}`);
            }
            // Raw SQL that writes the body columns of `post`.
            if (ts.isTaggedTemplateExpression(node) && node.tag.getText() === "sql") {
                const text = node.template.getText();
                const writesPost = /\b(update\s+"?post"?\s|insert\s+into\s+"?post"?\s)/i.test(text);
                if (writesPost && BODY_COLUMNS.some((column) => new RegExp(`\\b${column}\\b`).test(text)) && !ALLOWED.has(path)) {
                    writes.push(`${where(node)} raw SQL`);
                }
            }
            ts.forEachChild(node, visit);
        });
    }
    return { writes, postWrites };
}

describe("post body writers", () => {
    test("only setPostBody writes description, format and excerpt; copying posts copies them as they are", () => {
        const { writes, postWrites } = findBodyWrites(loadProgram());
        // The scan sees the writes it guards: imports, edits, creates and copies all write post rows.
        expect(postWrites).toBeGreaterThan(5);
        expect(writes).toEqual([]);
    }, 60_000);
});
