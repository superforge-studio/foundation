import { ScriptKind, type SourceFile } from "typescript/ast"
import { API } from "typescript/sync"
import { afterAll } from "vitest"

// TypeScript's own parser, for a test that reads the code itself, like
// headless.test.ts: a file's source as its syntax tree, whose nodes
// `typescript/ast` tells apart (`isImportDeclaration(node)`).
//
// Since TypeScript 7 the compiler is a program of its own, which this runs
// once for each test file that parses anything, and stops after it.

const compiler = new API()

afterAll(() => {
    compiler.close()
})

/** A file's source, parsed as TSX when it's named `.tsx`, and as TS if not. */
export function parse(source: string, file: string): SourceFile {
    return compiler.createSourceFile(file, source, {
        scriptKind: file.endsWith(".tsx") ? ScriptKind.TSX : ScriptKind.TS
    }).sourceFile
}
