/**
 * Static check that no database transaction writes to S3, directly or through any function it calls: objects are
 * uploaded before the transaction that references them, which only activates their File rows. A transaction scope is
 * a callback of `.transaction(...)` or any function that takes a `Transaction`; calls are followed through the source
 * of the server until they reach `S3.write` or `S3.copy`.
 */
import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import ts from "typescript";

const root = join(import.meta.dir, "..");
const srcDir = join(root, "src");

function loadProgram() {
    const configPath = join(root, "tsconfig.json");
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    const fileNames = parsed.fileNames.filter((file) => file.startsWith(srcDir));
    return ts.createProgram(fileNames, parsed.options);
}

type FunctionNode = ts.FunctionLikeDeclaration & { body?: ts.Node };

const isFunctionNode = (node: ts.Node): node is FunctionNode =>
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isGetAccessorDeclaration(node);

function findS3Writes(program: ts.Program): string[] {
    const checker = program.getTypeChecker();
    const sourceFiles = program.getSourceFiles().filter((file) => file.fileName.startsWith(srcDir) && !file.isDeclarationFile);
    const where = (node: ts.Node) => {
        const file = node.getSourceFile();
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        return `${relative(root, file.fileName)}:${line + 1}`;
    };

    const s3File = sourceFiles.find((file) => file.fileName === join(srcDir, "global/s3.ts"))!;
    const writeMethods = new Set<ts.Node>();
    ts.forEachChild(s3File, function visit(node) {
        if (ts.isMethodDeclaration(node) && ["write", "copy"].includes(node.name.getText())) writeMethods.add(node);
        ts.forEachChild(node, visit);
    });
    expect(writeMethods.size).toBe(2);

    const dbFile = sourceFiles.find((file) => file.fileName === join(srcDir, "global/db.ts"))!;
    const txSymbol = checker.getExportsOfModule(checker.getSymbolAtLocation(dbFile)!).find((symbol) => symbol.name === "Transaction")!;
    const txType = checker.getDeclaredTypeOfSymbol(txSymbol);

    /** The function a callee resolves to within the server source, if any. */
    function resolve(callee: ts.Expression): FunctionNode[] {
        const target = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        let symbol = checker.getSymbolAtLocation(target);
        if (!symbol) return [];
        if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        return (symbol.declarations ?? []).flatMap((declaration) => {
            if (!declaration.getSourceFile().fileName.startsWith(srcDir)) return [];
            if (isFunctionNode(declaration)) return [declaration];
            if ((ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) && declaration.initializer) {
                const initializer = declaration.initializer;
                if (isFunctionNode(initializer)) return [initializer];
            }
            return [];
        });
    }

    /** The call chain from `fn` to an S3 write, or null when it never writes. */
    const memo = new Map<ts.Node, string[] | null>();
    function writes(fn: ts.Node): string[] | null {
        if (writeMethods.has(fn)) return [];
        if (memo.has(fn)) return memo.get(fn)!;
        memo.set(fn, null);
        let chain: string[] | null = null;
        ts.forEachChild(fn, function visit(node) {
            if (chain) return;
            if (ts.isCallExpression(node)) {
                for (const callee of resolve(node.expression)) {
                    const inner = writes(callee);
                    if (inner) {
                        chain = [`${node.expression.getText()} (${where(node)})`, ...inner];
                        return;
                    }
                }
            }
            ts.forEachChild(node, visit);
        });
        memo.set(fn, chain);
        return chain;
    }

    const isTransactionScope = (node: FunctionNode) =>
        (ts.isCallExpression(node.parent) &&
            ts.isPropertyAccessExpression(node.parent.expression) &&
            node.parent.expression.name.text === "transaction" &&
            node.parent.arguments.includes(node as ts.Expression)) ||
        node.parameters.some((parameter) => checker.getTypeAtLocation(parameter) === txType);

    const violations: string[] = [];
    let scopes = 0;
    for (const file of sourceFiles) {
        ts.forEachChild(file, function visit(node) {
            if (isFunctionNode(node) && node.body && isTransactionScope(node)) {
                scopes++;
                const chain = writes(node.body);
                if (chain) violations.push(`${where(node)} → ${chain.join(" → ")}`);
            }
            ts.forEachChild(node, visit);
        });
    }
    // Guards against the check silently finding no transactions to inspect.
    expect(scopes).toBeGreaterThan(50);
    return violations;
}

describe("S3 writes outside database transactions", () => {
    test("no transaction scope reaches S3.write or S3.copy", () => {
        expect(findS3Writes(loadProgram())).toEqual([]);
    }, 60_000);
});
