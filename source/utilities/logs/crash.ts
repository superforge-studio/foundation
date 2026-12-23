import { writeSync } from "node:fs"
import { isMainThread } from "node:worker_threads"

// What happens when an error reaches nothing that handles it, in code that
// isn't a request's or a workflow's, like a timer's. Node's own way is to
// print the whole error on stderr, a failed query's values among it, past
// everything that takes the secrets out. source/tracing.ts sets this up,
// before anything else runs. Node runs this file from source, so it imports
// nothing by `@/`.

// How long the line is given to be written, once something slow to read the
// logs has left others waiting ahead of it
const WRITTEN_WITHIN_MS = 1000

let crashed = false

/**
 * Logs an error that nothing handled, thrown or a promise's (`origin` says
 * which), as `console.error` logs any other (./console.ts), and then exits
 * 1, as Node does, so Railway starts the server again. However the logging
 * goes, it exits. A worker thread's own error goes to whatever started it,
 * as ever.
 */
export function exitOnCrash() {
    if (!isMainThread) {
        return
    }
    process.on("uncaughtException", (error, origin) => {
        if (crashed) {
            // While the first one's line is still being written
            return
        }
        crashed = true
        // Whatever exits first, like a stop that was under way
        process.once("exit", () => {
            process.exitCode = 1
        })
        try {
            console.error("The server crashed", { error, origin })
            if (process.stdout.writableLength > 0) {
                setTimeout(exit, WRITTEN_WITHIN_MS)
                process.stdout.write("", exit)
                return
            }
        } catch {
            sayUnlogged()
        }
        exit()
    })
}

function exit() {
    process.exit(1)
}

// Without a word of the error, which is what couldn't be logged
function sayUnlogged() {
    try {
        writeSync(2, "The server crashed, and its error couldn't be logged\n")
    } catch {
        // Nothing's reading: it exits all the same
    }
}
