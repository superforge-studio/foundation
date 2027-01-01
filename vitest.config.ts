import { defineConfig } from "vitest/config"
import { limitTests } from "./workbench/scripts/local-limit.ts"

// How long each test and each hook may take. It's there to end one that's
// stuck, not to time a slow one: GitHub's disk or processor can stall for
// several seconds, and Vitest's own 5 for a test failed some that were
// fine. One that's slow for a good reason sets a longer limit of its own.
const LIMIT = 15_000

// DBOS and OpenTelemetry register themselves once per process. A file
// that changes a package's own state needs a worker to itself, too.
const ISOLATED = [
    "source/backend/jobs/tests/approved.test.ts",
    "source/backend/jobs/tests/held.test.ts",
    "source/backend/tests/hostile-bodies.test.ts",
    "source/backend/workflows/tests/engine.test.ts",
    "source/utilities/tests/tracing.test.ts"
]

export default defineConfig({
    resolve: { tsconfigPaths: true },
    define: { __BUILD__: JSON.stringify(Date.now().toString(36)) },
    // On the computer someone is working on, one file runs at a time
    plugins: [limitTests()],
    test: {
        // Both projects use the run's migrated template. Every database
        // test still gets a fresh Postgres copy, even in a shared worker.
        globalSetup: ["source/database/tests/support/setup.ts"],
        maxWorkers: 2,
        testTimeout: LIMIT,
        hookTimeout: LIMIT,
        projects: [
            {
                extends: true,
                test: {
                    name: "shared",
                    include: ["source/**/*.test.ts"],
                    exclude: ISOLATED,
                    isolate: false,
                    setupFiles: [
                        "source/database/tests/support/shared-worker.ts"
                    ]
                }
            },
            {
                extends: true,
                test: { name: "isolated", include: ISOLATED, isolate: true }
            }
        ]
    }
})
