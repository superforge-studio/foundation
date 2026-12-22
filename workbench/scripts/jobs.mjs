import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

// The reusable workflow checks each shard's number and total against
// GitHub's matrix. A missing job cannot shrink that total here. Use the
// same proof while the PR is running and after it has merged.
export function shards(page, id, attempt) {
    if (page.total_count !== page.jobs.length) {
        return "invalid"
    }
    const seen = new Set()
    let total
    let passed = 0
    for (const job of page.jobs) {
        if (!job.name.startsWith("tests / shard ")) {
            continue
        }
        const parts = /^tests \/ shard ([1-9]\d*)\/([1-9]\d*)$/.exec(job.name)
        if (!parts || job.run_id !== id || job.run_attempt !== attempt) {
            return "invalid"
        }

        const index = Number(parts[1])
        total ??= Number(parts[2])
        if (
            total > 100 ||
            total !== Number(parts[2]) ||
            index > total ||
            seen.has(index)
        ) {
            return "invalid"
        }
        if (job.status === "completed") {
            if (job.conclusion !== "success") {
                return "failed"
            }
            passed++
        }
        seen.add(index)
    }
    if (total === undefined || seen.size !== total) {
        return "missing"
    }
    return passed === total ? "passed" : "pending"
}

// A missing job, timeout or API error must never turn a check green.
// Re-run all jobs together so a previous attempt cannot count.
async function requireShards() {
    const {
        GITHUB_API_URL,
        GITHUB_REPOSITORY,
        GITHUB_RUN_ID,
        GITHUB_RUN_ATTEMPT,
        GH_TOKEN
    } = process.env
    const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`
    const signal = AbortSignal.timeout(10 * 60_000)
    // A partial re-run leaves the successful shards on an older attempt.
    // Give GitHub time to list the new attempt before asking for a full one.
    const listing = Date.now() + 30_000
    while (true) {
        const response = await fetch(url, {
            headers: { Authorization: `Bearer ${GH_TOKEN}` },
            signal,
            redirect: "error"
        })
        if (!response.ok) {
            throw new Error(
                `GitHub returned ${response.status}. Re-run all jobs.`
            )
        }
        const state = shards(
            await response.json(),
            Number(GITHUB_RUN_ID),
            Number(GITHUB_RUN_ATTEMPT)
        )
        if (state === "passed") {
            console.log("Every shard passed on this attempt.")
            return
        }
        const waiting =
            state === "pending" || (state === "missing" && Date.now() < listing)
        if (!waiting) {
            throw new Error(`Test shards ${state}. Re-run all jobs together.`)
        }
        console.log("Waiting for the test shards.")
        await sleep(3000, undefined, { signal })
    }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    await requireShards()
}
