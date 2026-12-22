import { inspect } from "node:util"
import { vi } from "vitest"
import { logLine } from "@/utilities/logs/line"

const LEVELS = ["debug", "info", "log", "warn", "error"] as const

/**
 * Listens to everything the test logs from here on, printing none of it.
 * `lines()` is each line as the server writes it (utilities/logs/), read
 * back, or only those with `message`; `handed()` is what the code handed
 * `console`, whole, before the logs took any secret out, for a test that
 * one was never given to them at all.
 */
export function listenToLogs() {
    const calls: { level: (typeof LEVELS)[number]; logged: unknown[] }[] = []
    for (const level of LEVELS) {
        vi.spyOn(console, level).mockImplementation((...logged: unknown[]) => {
            calls.push({ level, logged })
        })
    }
    return {
        lines(message?: string): Record<string, unknown>[] {
            return calls
                .map(({ level, logged }) => JSON.parse(logLine(level, logged)))
                .filter(
                    (line) => message === undefined || line.message === message
                )
        },
        handed() {
            return inspect(
                calls.map(({ logged }) => logged),
                { depth: null, maxArrayLength: null, maxStringLength: null }
            )
        }
    }
}
