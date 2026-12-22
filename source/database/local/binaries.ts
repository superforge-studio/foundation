import { type SpawnSyncOptions, spawnSync } from "node:child_process"
import {
    chownSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    symlinkSync
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { z } from "zod"

// Postgres's own programs, which server.ts runs: where they are, who they
// run as, and running one. Node runs this file from source, as it does
// server.ts, so it imports only packages.

/**
 * Who Postgres runs as: whoever this is, or a `postgres` user when this is
 * root, since Postgres refuses to run as root.
 */
export type Owner = { uid?: number; gid?: number }

export function serverOwner(): Owner {
    if (process.getuid?.() !== 0) {
        return {}
    }
    if (!run("id", ["-u", "postgres"], {}).ok) {
        if (!run("getent", ["group", "postgres"], {}).ok) {
            required(run("groupadd", ["postgres"], {}))
        }
        required(run("useradd", ["-g", "postgres", "postgres"], {}))
    }
    return {
        uid: Number(required(run("id", ["-u", "postgres"], {}))),
        gid: Number(required(run("id", ["-g", "postgres"], {})))
    }
}

/**
 * The binaries `embedded-postgres` brought for this platform, as
 * @embedded-postgres/<platform>-<arch>, one of its optional dependencies.
 */
export function binaries(directory: string, owner: Owner) {
    const platform = `${process.platform}-${process.arch}`
    const embedded = createRequire(import.meta.url).resolve("embedded-postgres")
    const entry = (() => {
        try {
            return createRequire(embedded).resolve(
                `@embedded-postgres/${platform}`
            )
        } catch (error) {
            throw new Error(
                `There are no Postgres binaries for ${platform} in node_modules: run pnpm install on a Mac or on Linux`,
                { cause: error }
            )
        }
    })()
    const installed = join(dirname(entry), "..", "native")
    restoreSymlinks(installed)

    const native = (() => {
        if (
            owner.uid === undefined ||
            run(join(installed, "bin", "pg_ctl"), ["--version"], owner).ok
        ) {
            return installed
        } else {
            // As root, the `postgres` user may not reach node_modules (a
            // checkout under /root), so it gets a copy beside its data
            const copy = join(directory, "native")
            if (!existsSync(join(copy, "bin", "pg_ctl"))) {
                mkdirSync(directory, { recursive: true })
                cpSync(installed, copy, {
                    recursive: true,
                    verbatimSymlinks: true
                })
            }
            return copy
        }
    })()
    return {
        initdb: join(native, "bin", "initdb"),
        pg_ctl: join(native, "bin", "pg_ctl")
    }
}

// The package lists the libraries' symlinks in a file, since npm can't
// pack them, for its install script to make. pnpm runs no install script
// it hasn't been told to, so they're made here, once.
const symlinks_file = z.array(
    z.object({ source: z.string(), target: z.string() })
)

function restoreSymlinks(native: string) {
    const file = join(native, "pg-symlinks.json")
    if (!existsSync(file)) {
        return
    }
    // Its paths are from the package's folder
    const root = dirname(native)
    const symlinks = symlinks_file.parse(JSON.parse(readFileSync(file, "utf8")))
    for (const { source, target } of symlinks) {
        const link = join(root, target)
        if (lstatSync(link, { throwIfNoEntry: false }) === undefined) {
            symlinkSync(relative(dirname(link), join(root, source)), link)
        }
    }
}

/** Makes a folder of ours one Postgres can write to, when this is root. */
export function giveTo(path: string, owner: Owner) {
    if (owner.uid !== undefined && owner.gid !== undefined) {
        chownSync(path, owner.uid, owner.gid)
    }
}

/** A command run to its end, with what it printed. */
export function run(command: string, args: string[], owner: Owner) {
    const options: SpawnSyncOptions = { ...owner, encoding: "utf8" }
    const result = spawnSync(command, args, options)
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim()
    return { ok: result.status === 0, output, error: result.error }
}

/**
 * The binaries' major version, as PG_VERSION names it: `18` of
 * `pg_ctl (PostgreSQL) 18.4`.
 */
export function majorOf(tools: ReturnType<typeof binaries>, owner: Owner) {
    const version = required(run(tools.pg_ctl, ["--version"], owner))
    const major = /\) (\d+)/.exec(version)?.[1]
    if (major === undefined) {
        throw new Error(`Postgres's version wasn't in "${version}"`)
    }
    return major
}

/** What a command printed, or its failure thrown. */
export function required(result: ReturnType<typeof run>) {
    if (!result.ok) {
        throw new Error(result.output, { cause: result.error })
    } else {
        return result.output
    }
}
