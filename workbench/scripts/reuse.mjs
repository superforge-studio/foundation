// On a push to main, before installing anything. The runner has Node
// and git. Read only GitHub's own metadata, never a cache, artifact,
// check name alone or value printed by code on a PR. Unknown means run.
import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { shards } from "./jobs.mjs"

const SHA = /^[0-9a-f]{40}$/

// More attempts than this is a run worth checking again in full
const MOST_ATTEMPTS = 10

// The PR's head SHA alone says nothing about the base it was tested
// against. GitHub records the actual test merge as the commit of a local
// reusable workflow. Verify its tree (both workflows included), both
// parents in order and the PR it came from, even after the merge ref
// has gone. A squash, a rebase or several pushes at once run in full.
//
// A run that passed once it was rerun counts as one that passed at first.
// A rerun tests the commit its first attempt did, which is checked here on
// every attempt, since a rerun of the failed jobs alone carries over the
// jobs that had passed (jobs.mjs). Only the latest attempt's list counts,
// where a job that ran again is as it ended last.
export async function passed(push, merge, get) {
    const repository = push.repository
    const [base, head] = merge.parents
    if (
        !Number.isSafeInteger(repository.id) ||
        typeof repository.is_template !== "boolean" ||
        push.ref !== "refs/heads/main" ||
        push.forced !== false ||
        push.after !== merge.sha ||
        !SHA.test(merge.sha) ||
        !SHA.test(merge.tree) ||
        !SHA.test(head) ||
        !SHA.test(base) ||
        merge.parents.length !== 2 ||
        push.before !== base
    ) {
        return false
    }

    const runs = await get(
        `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=2`
    )
    const [run] = runs.workflow_runs
    if (
        runs.total_count !== 1 ||
        runs.workflow_runs.length !== 1 ||
        !Number.isSafeInteger(run.id) ||
        run.event !== "pull_request" ||
        run.path !== ".github/workflows/ci.yml" ||
        run.repository.id !== repository.id ||
        run.head_repository.id !== repository.id ||
        run.head_sha !== head ||
        !Number.isSafeInteger(run.run_attempt) ||
        run.run_attempt < 1 ||
        run.run_attempt > MOST_ATTEMPTS ||
        run.status !== "completed" ||
        run.conclusion !== "success" ||
        run.referenced_workflows.length !== 1
    ) {
        return false
    }

    const [workflow] = run.referenced_workflows
    const number = /^refs\/pull\/(\d+)\/merge$/.exec(workflow.ref)?.[1]
    if (
        !number ||
        !SHA.test(workflow.sha) ||
        workflow.path !==
            `${repository.full_name}/.github/workflows/tests.yml@${workflow.sha}`
    ) {
        return false
    }

    const attempt = run.run_attempt
    const [tested, request, jobs, ...earlier] = await Promise.all([
        get(`git/commits/${workflow.sha}`),
        get(`pulls/${number}`),
        get(`actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`),
        ...Array.from({ length: attempt - 1 }, (_, index) =>
            get(`actions/runs/${run.id}/attempts/${index + 1}`)
        )
    ])
    if (
        !earlier.every((each, index) => {
            const [called] = each.referenced_workflows
            return (
                each.id === run.id &&
                each.run_attempt === index + 1 &&
                each.event === run.event &&
                each.path === run.path &&
                each.head_sha === head &&
                each.referenced_workflows.length === 1 &&
                called.sha === workflow.sha &&
                called.ref === workflow.ref &&
                called.path === workflow.path
            )
        }) ||
        tested.sha !== workflow.sha ||
        tested.tree.sha !== merge.tree ||
        tested.parents.length !== 2 ||
        tested.parents[0].sha !== base ||
        tested.parents[1].sha !== head ||
        request.number !== Number(number) ||
        request.merged !== true ||
        request.merge_commit_sha !== push.after ||
        request.base.repo.id !== repository.id ||
        request.base.ref !== "main" ||
        request.base.sha !== base ||
        request.head.repo.id !== repository.id ||
        request.head.sha !== head ||
        shards(jobs, run.id, attempt) !== "passed"
    ) {
        return false
    }

    // A skipped job doesn't fail a workflow. Require each real job
    // explicitly, as the latest attempt lists it.
    const steps = ["Code and production", "Require every test shard"]
    if (repository.is_template && request.user.login !== "dependabot[bot]") {
        steps.push("release-version")
    }
    const checks = jobs.jobs.filter((job) => job.name === "check")
    const [check] = checks
    return (
        checks.length === 1 &&
        check.run_id === run.id &&
        check.run_attempt === attempt &&
        check.status === "completed" &&
        check.conclusion === "success" &&
        steps.every((name) => {
            const matches = check.steps?.filter((step) => step.name === name)
            return matches?.length === 1 && matches[0].conclusion === "success"
        })
    )
}

async function check() {
    const push = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
    const [sha, tree, ...parents] = execFileSync(
        "git",
        ["show", "-s", "--format=%H %T %P", "HEAD"],
        { encoding: "utf8" }
    )
        .trim()
        .split(" ")
    async function get(path) {
        const response = await fetch(
            `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/${path}`,
            {
                headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
                signal: AbortSignal.timeout(10_000),
                redirect: "error"
            }
        )
        if (!response.ok) {
            throw new Error(`GitHub returned ${response.status}`)
        }
        return response.json()
    }
    return passed(push, { sha, tree, parents }, patient(get))
}

// Asks GitHub again when it doesn't answer, a few seconds apart. A moment
// it was down would otherwise cost a full run, which takes many minutes.
// What it does answer is never asked twice.
export function patient(get, wait = sleep) {
    return async (path) => {
        for (const seconds of [2, 5, 10]) {
            try {
                return await get(path)
            } catch {
                await wait(seconds * 1000)
            }
        }
        return get(path)
    }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    const reuse = await check().catch(() => {
        console.warn("Could not read the PR checks. Running them again.")
        return false
    })
    if (reuse) {
        console.log("The PR passed on this tree and upgrade base.")
        appendFileSync(process.env.GITHUB_OUTPUT, "reuse=true\n")
    } else {
        console.log("No verified PR result. Running the full gate.")
    }
}
