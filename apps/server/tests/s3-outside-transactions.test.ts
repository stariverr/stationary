/**
 * Static check that no database transaction writes to S3, directly or through any function it calls: objects are
 * uploaded before the transaction that references them, which only activates their File rows. A transaction scope is
 * a callback of `.transaction(...)` or any function that takes a `Transaction`; calls are followed through the source
 * of the server until they reach `S3.write` or `S3.copy`.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SymbolFlags, type Program } from "typescript/async";
import {
    isArrowFunction,
    isCallExpression,
    isFunctionDeclaration,
    isFunctionExpression,
    isGetAccessorDeclaration,
    isMethodDeclaration,
    isPropertyAccessExpression,
    isPropertyAssignment,
    isVariableDeclaration,
    type Expression,
    type FunctionLikeDeclaration,
    type Node,
} from "typescript/ast";
import { descendants, serverSourceFiles, srcDir, where, withSourceProgram } from "./source-program";

type FunctionNode = FunctionLikeDeclaration & { body?: Node };

const isFunctionNode = (node: Node): node is FunctionNode =>
    isFunctionDeclaration(node) ||
    isMethodDeclaration(node) ||
    isArrowFunction(node) ||
    isFunctionExpression(node) ||
    isGetAccessorDeclaration(node);

async function findS3Writes(program: Program): Promise<string[]> {
    const checker = program.getProject().checker;
    const sourceFiles = await serverSourceFiles(program);

    const s3File = sourceFiles.find((file) => file.fileName === join(srcDir, "global/s3.ts"))!;
    const writeMethods = new Set<Node>(
        descendants(s3File).filter((node) => isMethodDeclaration(node) && ["write", "copy"].includes(node.name.getText())),
    );
    expect(writeMethods.size).toBe(2);

    const dbFile = sourceFiles.find((file) => file.fileName === join(srcDir, "global/db.ts"))!;
    const dbExports = await checker.getExportsOfModule((await checker.getSymbolAtLocation(dbFile))!);
    const txType = await checker.getDeclaredTypeOfSymbol(dbExports.find((symbol) => symbol.name === "Transaction")!);

    /** The function a callee resolves to within the server source, if any. */
    async function resolve(callee: Expression): Promise<FunctionNode[]> {
        let symbol = await checker.getSymbolAtLocation(isPropertyAccessExpression(callee) ? callee.name : callee);
        if (!symbol) return [];
        if (symbol.flags & SymbolFlags.Alias) symbol = await checker.getAliasedSymbol(symbol);
        const functions: FunctionNode[] = [];
        for (const handle of symbol.declarations) {
            const declaration = await handle.resolve();
            if (!declaration?.getSourceFile().fileName.startsWith(srcDir)) continue;
            if (isFunctionNode(declaration)) functions.push(declaration);
            else if ((isVariableDeclaration(declaration) || isPropertyAssignment(declaration)) && declaration.initializer) {
                if (isFunctionNode(declaration.initializer)) functions.push(declaration.initializer);
            }
        }
        return functions;
    }

    /** The call chain from `fn` to an S3 write, or null when it never writes. */
    const memo = new Map<Node, string[] | null>();
    async function writes(fn: Node): Promise<string[] | null> {
        if (writeMethods.has(fn)) return [];
        if (memo.has(fn)) return memo.get(fn)!;
        memo.set(fn, null);
        let chain: string[] | null = null;
        calls: for (const node of descendants(fn)) {
            if (!isCallExpression(node)) continue;
            for (const callee of await resolve(node.expression)) {
                const inner = await writes(callee);
                if (inner) {
                    chain = [`${node.expression.getText()} (${where(node)})`, ...inner];
                    break calls;
                }
            }
        }
        memo.set(fn, chain);
        return chain;
    }

    async function isTransactionScope(node: FunctionNode): Promise<boolean> {
        const parent = node.parent;
        if (
            isCallExpression(parent) &&
            isPropertyAccessExpression(parent.expression) &&
            parent.expression.name.text === "transaction" &&
            parent.arguments.includes(node as Expression)
        ) {
            return true;
        }
        if (node.parameters.length === 0) return false;
        const types = await checker.getTypeAtLocation(node.parameters);
        return types.some((type) => type.id === txType.id);
    }

    const violations: string[] = [];
    let scopes = 0;
    for (const file of sourceFiles) {
        for (const node of descendants(file)) {
            if (!isFunctionNode(node) || !node.body || !(await isTransactionScope(node))) continue;
            scopes++;
            const chain = await writes(node.body);
            if (chain) violations.push(`${where(node)} → ${chain.join(" → ")}`);
        }
    }
    // Guards against the check silently finding no transactions to inspect.
    expect(scopes).toBeGreaterThan(50);
    return violations;
}

describe("S3 writes outside database transactions", () => {
    test("no transaction scope reaches S3.write or S3.copy", async () => {
        expect(await withSourceProgram(findS3Writes)).toEqual([]);
    }, 60_000);
});
