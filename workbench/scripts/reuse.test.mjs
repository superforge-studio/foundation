import assert from "node:assert/strict"
import test from "node:test"
import { passed } from "./reuse.mjs"

const base = "a".repeat(40)
const head = "b".repeat(40)
const tree = "c".repeat(40)
const tested = "d".repeat(40)
const merged = "e".repeat(40)

function example() {
    const repository = { id: 1, full_name: "team/app", is_template: true }
    const push = {
        repository,
        ref: "refs/heads/main",
        forced: false,
        before: base,
        after: merged
    }
    const merge = { sha: merged, tree, parents: [base, head] }
    const workflow = {
        ref: "refs/pull/3/merge",
        sha: tested,
        path: `team/app/.github/workflows/tests.yml@${tested}`
    }
    const run = {
        id: 2,
        event: "pull_request",
        path: ".github/workflows/ci.yml",
        repository,
        head_repository: repository,
        head_sha: head,
        run_attempt: 1,
        status: "completed",
        conclusion: "success",
        referenced_workflows: [workflow]
    }
    const runs = { total_count: 1, workflow_runs: [run] }
    const commit = {
        sha: tested,
        tree: { sha: tree },
        parents: [{ sha: base }, { sha: head }]
    }
    const request = {
        number: 3,
        merged: true,
        merge_commit_sha: merged,
        base: { repo: repository, ref: "main", sha: base },
        head: { repo: repository, sha: head },
        user: { login: "owner" }
    }
    const jobs = [
        "code (static)",
        "code (production)",
        "tests / shard 1/4",
        "tests / shard 2/4",
        "tests / shard 3/4",
        "tests / shard 4/4",
        "check",
        "release-version"
    ].map((name) => ({
        name,
        run_id: run.id,
        run_attempt: 1,
        status: "completed",
        conclusion: "success"
    }))
    const page = { total_count: jobs.length, jobs }
    const responses = new Map([
        [
            `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=2`,
            runs
        ],
        [`git/commits/${tested}`, commit],
        ["pulls/3", request],
        ["actions/runs/2/jobs?per_page=100", page]
    ])
    return {
        push,
        merge,
        run,
        runs,
        workflow,
        commit,
        request,
        jobs,
        page,
        check: () => passed(push, merge, async (path) => responses.get(path))
    }
}

test("an ordinary merge with every required job can reuse the result", async () => {
    assert.equal(await example().check(), true)
    const single = example()
    single.jobs[2].name = "tests / shard 1/1"
    single.jobs.splice(3, 3)
    single.page.total_count = single.jobs.length
    assert.equal(await single.check(), true)
    const copy = example()
    copy.push.repository.is_template = false
    copy.jobs.at(-1).conclusion = "skipped"
    assert.equal(await copy.check(), true)
    const dependency = example()
    dependency.request.user.login = "dependabot[bot]"
    dependency.jobs.at(-1).conclusion = "skipped"
    assert.equal(await dependency.check(), true)
})

for (const [name, change] of Object.entries({
    "different contents": ({ commit }) => {
        commit.tree.sha = head
    },
    "different upgrade base": ({ commit }) => {
        commit.parents[0].sha = head
    },
    "a push with more than one merge": ({ push }) => {
        push.before = head
    },
    "a squash": ({ merge }) => {
        merge.parents.pop()
    },
    "a forced push": ({ push }) => {
        push.forced = true
    },
    "a different workflow": ({ run }) => {
        run.path = ".github/workflows/other.yml"
    },
    "a different called workflow": ({ workflow }) => {
        workflow.path = "other"
    },
    "a branch with the same head": ({ workflow }) => {
        workflow.ref = "refs/heads/main"
    },
    "a fork": ({ run }) => {
        run.head_repository = { id: 3 }
    },
    "an unmerged PR": ({ request }) => {
        request.merged = false
    },
    "a different merge": ({ request }) => {
        request.merge_commit_sha = tested
    },
    "an ambiguous run": ({ runs }) => {
        runs.total_count = 2
    },
    "a canceled run": ({ run }) => {
        run.conclusion = "cancelled"
    },
    "a failed run": ({ run }) => {
        run.conclusion = "failure"
    },
    "a new attempt": ({ run }) => {
        run.run_attempt = 2
    },
    "a mixed attempt": ({ jobs }) => {
        jobs[2].run_attempt = 2
    },
    "a skipped shard": ({ jobs }) => {
        jobs[2].conclusion = "skipped"
    },
    "a missing shard": ({ jobs, page }) => {
        jobs.splice(3, 1)
        page.total_count = jobs.length
    },
    "no shards": ({ jobs, page }) => {
        jobs.splice(2, 4)
        page.total_count = jobs.length
    },
    "a repeated shard": ({ jobs }) => {
        jobs[3].name = jobs[2].name
    },
    "inconsistent shard totals": ({ jobs }) => {
        jobs[2].name = "tests / shard 1/1"
    },
    "a failed production check": ({ jobs }) => {
        jobs[1].conclusion = "failure"
    },
    "a different PR with the same head": ({ request }) => {
        request.number = 4
    },
    "the wrong second parent": ({ commit }) => {
        commit.parents[1].sha = base
    },
    "a partial list of jobs": ({ page }) => {
        page.total_count++
    },
    "a missing release check": ({ jobs, page }) => {
        jobs.pop()
        page.total_count--
    },
    "a duplicate gate": ({ jobs, page }) => {
        jobs.push(jobs[6])
        page.total_count++
    }
})) {
    test(`${name} needs a full run`, async () => {
        const sample = example()
        change(sample)
        assert.equal(await sample.check(), false)
    })
}
