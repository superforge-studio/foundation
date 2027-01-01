import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

// The reusable workflow checks each shard's number and total against
// GitHub's matrix. A missing job cannot shrink that total here. Use the
// same proof while the PR is running and after it has merged.
//
// `page` is one attempt's list of jobs. After a rerun of the failed jobs
// alone, GitHub puts the jobs that had passed on the new attempt's list
// too, as they ended. They count: every attempt of a run tests the same
// merge, and Vitest picks a shard's files by their paths alone, so each
// shard has the same files every time. A shard that ran again is listed
// only as it ended last, so an earlier pass never hides a later failure.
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

// How long an answer GitHub couldn't give is asked for again. One failed
// request in the hundreds a slow suite takes says nothing about the tests.
const UNANSWERED = 60_000

// How long GitHub has to list every job of a new attempt.
const LISTING = 30_000

// Waits until every shard has passed, and throws on anything else. A
// missing job, a timeout or an API that stays down never turns it green.
// `ask` gets the attempt's jobs, or throws when GitHub couldn't say.
export async function waitForShards(
    { id, attempt },
    ask,
    { now = Date.now, wait = sleep } = {}
) {
    const listing = now() + LISTING
    let unanswered
    while (true) {
        let state
        try {
            state = shards(await ask(), id, attempt)
            unanswered = undefined
        } catch (error) {
            unanswered ??= now()
            if (now() - unanswered >= UNANSWERED) {
                throw new Error(
                    `GitHub couldn't list this run's jobs (${error.message}). Re-run the failed jobs.`
                )
            }
            state = "unanswered"
        }
        if (state === "passed") {
            return
        }
        const waiting =
            state === "pending" ||
            state === "unanswered" ||
            (state === "missing" && now() < listing)
        if (!waiting) {
            throw new Error(
                `Test shards ${state}. Once it isn't the change, re-run the failed jobs (gh run rerun ${id} --failed).`
            )
        }
        console.log("Waiting for the test shards.")
        await wait(3000)
    }
}

async function requireShards() {
    const {
        GITHUB_API_URL,
        GITHUB_REPOSITORY,
        GITHUB_RUN_ID,
        GITHUB_RUN_ATTEMPT,
        GH_TOKEN
    } = process.env
    const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`
    // The job's own time limit ends the wait for a shard (ci.yml).
    await waitForShards(
        { id: Number(GITHUB_RUN_ID), attempt: Number(GITHUB_RUN_ATTEMPT) },
        async () => {
            const response = await fetch(url, {
                headers: { Authorization: `Bearer ${GH_TOKEN}` },
                signal: AbortSignal.timeout(10_000),
                redirect: "error"
            })
            if (!response.ok) {
                throw new Error(`GitHub returned ${response.status}`)
            }
            return response.json()
        }
    )
    console.log("Every shard passed on this run's merge.")
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    await requireShards()
}
