/**
 * The server source as a TypeScript program, for tests that check rules statically. TypeScript 7 runs the compiler
 * in a child process and answers checker calls over a pipe, so every checker call is async. Scans walk the syntax
 * tree first and await the checker per node afterwards: a visitor passed to `forEachChild` cannot await.
 */
import { join, relative } from "node:path";
import { API, type Program } from "typescript/async";
import type { Node, SourceFile } from "typescript/ast";

export const serverRoot = join(import.meta.dir, "..");
export const srcDir = join(serverRoot, "src");

/** Runs `scan` on a program of the server source and shuts the compiler process down afterwards. */
export async function withSourceProgram<T>(scan: (program: Program) => Promise<T>): Promise<T> {
    // The sync API reads the child's pipe through Node internals Bun does not have; the async one works in Bun.
    await using api = new API({ cwd: serverRoot });
    const parsed = await api.parseConfigFile(join(serverRoot, "tsconfig.json"));
    const program = await api.createProgram(
        parsed.fileNames.filter((file) => file.startsWith(srcDir)),
        parsed.options,
    );
    return await scan(program);
}

/** The program's source files under `src`, declaration files left out. */
export async function serverSourceFiles(program: Program): Promise<SourceFile[]> {
    const files: SourceFile[] = [];
    for (const fileName of await program.getSourceFileNames()) {
        if (!fileName.startsWith(srcDir)) continue;
        const file = await program.getSourceFile(fileName);
        if (file && !file.isDeclarationFile) files.push(file);
    }
    return files;
}

/** Every node below `node`, in source order. */
export function descendants(node: Node): Node[] {
    const nodes: Node[] = [];
    node.forEachChild(function visit(child): undefined {
        nodes.push(child);
        child.forEachChild(visit);
    });
    return nodes;
}

/** `path:line` of a node, relative to the server root. */
export function where(node: Node): string {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    return `${relative(serverRoot, file.fileName)}:${line + 1}`;
}
