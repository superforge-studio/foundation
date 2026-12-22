import { existsSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Whether this checkout's Postgres is down because `pnpm database:stop` or
// `pnpm database:reset` stopped it (server.ts), which a dev server leaves
// alone, rather than because it was killed, which one puts right (hold.ts).
// Postgres can't say: killing every process of its own ends a connection
// with the words a stop does. So whatever stops it on purpose says so first,
// in a file, which the next start deletes.

const file = (directory: string) => join(directory, "stopped")

/** Says it's being stopped on purpose: before it is, not after. */
export function sayStopped(directory: string) {
    writeFileSync(
        file(directory),
        "`pnpm database:stop` stopped this checkout's Postgres. Starting it deletes this file.\n"
    )
}

/** Takes that back, as it starts. */
export function sayStarted(directory: string) {
    rmSync(file(directory), { force: true })
}

export function wasStopped(directory: string) {
    return existsSync(file(directory))
}
