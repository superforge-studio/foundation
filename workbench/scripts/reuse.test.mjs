import assert from "node:assert/strict"
import test from "node:test"
import { shards, waitForShards } from "./jobs.mjs"
import { passed, patient } from "./reuse.mjs"

const base = "a".repeat(40)
const head = "b".repeat(40)
const tree = "c".repeat(40)
const tested = "d".repeat(40)
const merged = "e".repeat(40)

// A PR's run that passed on its `attempt`, and the push that merged it. A
// rerun lists every job under its own attempt, whether it ran again or is
// carried over from the one before.
function example(attempt = 1) {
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
        run_attempt: attempt,
        status: "completed",
        conclusion: "success",
        referenced_workflows: [workflow]
    }
    const earlier = Array.from({ length: attempt - 1 }, (_, index) => ({
        ...structuredClone(run),
        run_attempt: index + 1,
        conclusion: "failure"
    }))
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
        "tests / shard 1/3",
        "tests / shard 2/3",
        "tests / shard 3/3",
        "check"
    ].map((name) => ({
        steps:
            name === "check"
                ? [
                      "Code and production",
                      "Require every test shard",
                      "release-version"
                  ].map((name) => ({ name, conclusion: "success" }))
                : [],
        name,
        run_id: run.id,
        run_attempt: attempt,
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
        [`actions/runs/2/attempts/${attempt}/jobs?per_page=100`, page],
        ...earlier.map((each, index) => [
            `actions/runs/2/attempts/${index + 1}`,
            each
        ])
    ])
    return {
        push,
        merge,
        run,
        runs,
        earlier,
        workflow,
        commit,
        request,
        jobs,
        page,
        check: () =>
            passed(push, merge, async (path) => {
                assert.ok(responses.has(path), `nothing asks for ${path}`)
                return responses.get(path)
            })
    }
}

test("an ordinary merge with every required job can reuse the result", async () => {
    assert.equal(await example().check(), true)
    const single = example()
    single.jobs[0].name = "tests / shard 1/1"
    single.jobs.splice(1, 2)
    single.page.total_count = single.jobs.length
    assert.equal(await single.check(), true)
    const copy = example()
    copy.push.repository.is_template = false
    copy.jobs.at(-1).steps.at(-1).conclusion = "skipped"
    assert.equal(await copy.check(), true)
    const dependency = example()
    dependency.request.user.login = "dependabot[bot]"
    dependency.jobs.at(-1).steps.at(-1).conclusion = "skipped"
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
    "a mixed attempt": ({ jobs }) => {
        jobs[2].run_attempt = 2
    },
    "a skipped shard": ({ jobs }) => {
        jobs[2].conclusion = "skipped"
    },
    "a missing shard": ({ jobs, page }) => {
        jobs.splice(1, 1)
        page.total_count = jobs.length
    },
    "no shards": ({ jobs, page }) => {
        jobs.splice(0, 3)
        page.total_count = jobs.length
    },
    "a repeated shard": ({ jobs }) => {
        jobs[1].name = jobs[2].name
    },
    "inconsistent shard totals": ({ jobs }) => {
        jobs[2].name = "tests / shard 1/1"
    },
    "a shard outside the matrix": ({ jobs }) => {
        jobs[0].name = "tests / shard 4/3"
    },
    "a malformed shard number": ({ jobs }) => {
        jobs[0].name = "tests / shard 01/3"
    },
    "a shard from another run": ({ jobs }) => {
        jobs[0].run_id++
    },
    "a skipped production check": ({ jobs }) => {
        jobs.at(-1).steps[0].conclusion = "skipped"
    },
    "a missing shard verification step": ({ jobs }) => {
        jobs.at(-1).steps.splice(1, 1)
    },
    "a repeated verification step": ({ jobs }) => {
        jobs.at(-1).steps.push(jobs.at(-1).steps[1])
    },
    "a skipped release step": ({ jobs }) => {
        jobs.at(-1).steps.at(-1).conclusion = "skipped"
    },
    "an unfinished gate": ({ jobs }) => {
        jobs.at(-1).status = "in_progress"
    },
    "a failed production check": ({ jobs }) => {
        jobs.at(-1).steps[0].conclusion = "failure"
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
    "a missing release check": ({ jobs }) => {
        jobs.at(-1).steps.pop()
    },
    "a duplicate gate": ({ jobs, page }) => {
        jobs.push(jobs.at(-1))
        page.total_count++
    }
})) {
    test(`${name} needs a full run`, async () => {
        const sample = example()
        change(sample)
        assert.equal(await sample.check(), false)
    })
}

// Every attempt of a run tests the same merge, so one that passed once it
// was rerun says as much as one that passed at first
test("a run that passed once it was rerun can be reused", async () => {
    assert.equal(await example(2).check(), true)
    assert.equal(await example(10).check(), true)
})

for (const [name, change] of Object.entries({
    "an earlier attempt on a different merge": ({ earlier }) => {
        earlier[0].referenced_workflows[0].sha = head
    },
    "an earlier attempt on a different head": ({ earlier }) => {
        earlier[0].head_sha = base
    },
    "an earlier attempt with different tests": ({ earlier }) => {
        earlier[0].referenced_workflows[0].path = "other"
    },
    "an earlier attempt that called no tests": ({ earlier }) => {
        earlier[0].referenced_workflows = []
    },
    "an earlier attempt of another run": ({ earlier }) => {
        earlier[1].id = 3
    },
    "an earlier attempt listed as another": ({ earlier }) => {
        earlier[1].run_attempt = 1
    },
    "a shard listed under an earlier attempt": ({ jobs }) => {
        jobs[0].run_attempt = 1
    },
    "a check listed under an earlier attempt": ({ jobs }) => {
        jobs.at(-1).run_attempt = 2
    },
    "a shard that failed once it ran again": ({ jobs }) => {
        jobs[1].conclusion = "failure"
    },
    "a shard the rerun left out": ({ jobs, page }) => {
        jobs.splice(1, 1)
        page.total_count = jobs.length
    },
    "a shard listed from both attempts": ({ jobs, page }) => {
        jobs.push({ ...jobs[1] })
        page.total_count++
    },
    "a rerun that failed": ({ run }) => {
        run.conclusion = "failure"
    }
})) {
    test(`${name} needs a full run`, async () => {
        const sample = example(3)
        assert.equal(await sample.check(), true)
        change(sample)
        assert.equal(await sample.check(), false)
    })
}

test("a run with no attempt, or too many, needs a full run", async () => {
    assert.equal(await example(11).check(), false)
    for (const attempt of [0, -1, 1.5, "1", null, undefined]) {
        const sample = example()
        sample.run.run_attempt = attempt
        assert.equal(await sample.check(), false)
    }
})

test("GitHub not answering for a moment doesn't cost a full run", async () => {
    const waited = []
    const wait = async (time) => waited.push(time)
    let asked = 0
    const answer = await patient(async (path) => {
        asked++
        if (asked < 3) {
            throw new Error("GitHub returned 502")
        }
        return path
    }, wait)("pulls/3")
    assert.equal(answer, "pulls/3")
    assert.deepEqual(waited, [2000, 5000])

    asked = 0
    await assert.rejects(
        patient(async () => {
            asked++
            throw new Error("GitHub returned 502")
        }, wait)("pulls/3"),
        /502/
    )
    assert.equal(asked, 4)
})

test("the PR waits for every job on its own attempt", () => {
    const { page, jobs } = example()
    assert.equal(shards(page, 2, 1), "passed")
    assert.equal(shards(page, 2, 2), "invalid")
    assert.equal(shards(page, 1, 1), "invalid")
    jobs[2].status = "in_progress"
    assert.equal(shards(page, 2, 1), "pending")
    jobs[2].status = "completed"
    jobs.shift()
    assert.equal(shards(page, 2, 1), "invalid")
    page.total_count--
    assert.equal(shards(page, 2, 1), "missing")
    jobs.push(jobs[0])
    page.total_count++
    assert.equal(shards(page, 2, 1), "invalid")
})
for (const conclusion of ["skipped", "cancelled", "failure", "neutral", null]) {
    test(`a shard ending with ${conclusion} blocks the PR`, () => {
        const { page, jobs } = example()
        jobs[1].conclusion = conclusion
        assert.equal(shards(page, 2, 1), "failed")
    })
}

// The wait, on a clock of its own: `answers` are what GitHub says each
// time it's asked, an error when it can't, and the last is said from then on
async function waiting(...answers) {
    let time = 0
    let asked = 0
    const end = { asked: () => asked, seconds: () => time / 1000 }
    try {
        await waitForShards(
            { id: 2, attempt: 2 },
            async () => {
                const answer = answers[Math.min(asked, answers.length - 1)]
                asked++
                if (answer instanceof Error) {
                    throw answer
                }
                return answer
            },
            {
                now: () => time,
                wait: async (milliseconds) => {
                    time += milliseconds
                }
            }
        )
        return { ...end, passed: true }
    } catch (error) {
        return { ...end, passed: false, why: error.message }
    }
}

function page(change = () => {}) {
    const sample = example(2)
    change(sample)
    sample.page.total_count = sample.jobs.length
    return sample.page
}
const running = page(({ jobs }) => {
    jobs[1].status = "in_progress"
    jobs[1].conclusion = null
})
const unlisted = page(({ jobs }) => jobs.splice(1, 1))
const failed = page(({ jobs }) => {
    jobs[1].conclusion = "failure"
})
const down = new Error("GitHub returned 502")

test("the PR passes once the shard that ran again has", async () => {
    const end = await waiting(running, running, page())
    assert.equal(end.passed, true)
    assert.equal(end.asked(), 3)
})

test("the PR waits for a shard as long as its job may", async () => {
    const end = await waiting(...Array(400).fill(running), page())
    assert.equal(end.passed, true)
    assert.ok(end.seconds() > 1000)
})

test("a failed shard fails the PR at once, and says how to go on", async () => {
    const end = await waiting(running, failed)
    assert.equal(end.passed, false)
    assert.equal(end.asked(), 2)
    assert.match(end.why, /gh run rerun 2 --failed/)
})

test("GitHub not answering for a moment doesn't fail the PR", async () => {
    assert.equal((await waiting(down, down, running, page())).passed, true)
    // Each time it goes quiet counts by itself
    const often = Array(30).fill([down, down, running]).flat()
    assert.equal((await waiting(...often, page())).passed, true)

    const end = await waiting(running, down)
    assert.equal(end.passed, false)
    assert.match(end.why, /502/)
    assert.ok(end.seconds() >= 60 && end.seconds() < 70)
})

test("a shard that's never listed fails the PR", async () => {
    assert.equal((await waiting(unlisted, page())).passed, true)
    const end = await waiting(unlisted)
    assert.equal(end.passed, false)
    assert.ok(end.seconds() >= 30 && end.seconds() < 40)
    assert.equal(
        (await waiting(...Array(20).fill(running), unlisted)).passed,
        false
    )
})
