import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import type { ReactNode } from "react"
import { Button } from "@/frontend/components/primitives/button"
import {
    EmailLoginNeeded,
    needsEmailLogin
} from "@/frontend/components/site/email-login-needed"
import { failureOf } from "@/frontend/queries/failures"
import {
    approveJobRequest,
    declineJobRequest,
    JOB_REQUESTS_KEY,
    type JobRequestShown,
    type JobReviewShown,
    jobRequestQuery,
    jobReviewQuery
} from "@/frontend/queries/jobs"
import type { Permissions } from "@/utilities/permissions"
import { dollars } from "@/utilities/primitives/dollars"
import { mayApproveJob } from "@/utilities/schemas/jobs"
import { Card, card, Screen, ScreenHeader, Skeleton } from "./layout"
import { useNow } from "./marks"
import { CouldNotLoad, textButton } from "./shell"
import { moment, since } from "./words"

// The page a request's link opens (backend/jobs/): what one job someone
// asked for would do, worked out as the page opens, and Approve and
// Decline, with nothing else to find or fill in. The API decides who may,
// whatever this shows, and starts a job only on the numbers the person
// pressing Approve was looking at.

/**
 * One request, for `user_id`, whoever's looking, with their `permissions`
 * (checked against `jobs` and any extra areas the job declares).
 */
export function JobApproval({
    request_id,
    user_id,
    permissions
}: {
    request_id: string
    user_id: string
    permissions: Permissions
}) {
    const request = useQuery(jobRequestQuery(request_id))
    const now = useNow()

    if (request.isPending) {
        return (
            <Screen>
                <Skeleton className="h-14 w-3/4 rounded-md" />
                <Skeleton className="h-64" />
            </Screen>
        )
    } else if (request.isError) {
        return (
            <Screen>
                {failureOf(request.error).reason === "not-found" ||
                failureOf(request.error).reason === "invalid" ? (
                    <ScreenHeader
                        title="There's nothing to approve here"
                        description="This link isn't a job anyone asked for, or it's one your role can't see. Ask whoever sent it to you."
                    />
                ) : (
                    <CouldNotLoad
                        what="This job"
                        onRetry={() => request.refetch()}
                    />
                )}
            </Screen>
        )
    }
    const asked = request.data
    const may_approve = mayApproveJob(permissions, asked.areas)
    return (
        <Screen>
            <ScreenHeader
                title={asked.title}
                description={`${askedBy(asked, user_id)}, ${since(asked.asked_at, now)}.${asked.state === "waiting" ? ` ${whenItStarts(may_approve)}` : ""}`}
            />
            {asked.state === "waiting" ? (
                <Waiting request={asked} may_approve={may_approve} />
            ) : (
                <Decided request={asked} />
            )}
        </Screen>
    )
}

// One that waits: its dry run, and the two buttons
function Waiting({
    request,
    may_approve
}: {
    request: JobRequestShown
    may_approve: boolean
}) {
    const { id } = request
    const query_client = useQueryClient()
    const review = useQuery(jobReviewQuery(id))
    // Decided, by this press or someone else's before it, the page says so
    const decided = () =>
        query_client.invalidateQueries({ queryKey: [...JOB_REQUESTS_KEY, id] })
    const approve = useMutation({
        ...approveJobRequest,
        onSuccess: decided,
        onError: async (error) => {
            const { reason } = failureOf(error)
            if (reason === "already-decided") {
                await decided()
            } else if (
                reason === "numbers-changed" ||
                reason === "dry-run-failed"
            ) {
                await review.refetch()
            }
        }
    })
    const decline = useMutation({
        ...declineJobRequest,
        onSuccess: decided,
        onError: decided
    })
    const busy = approve.isPending || decline.isPending || review.isFetching
    const refused = approve.error ?? decline.error
    const failure = refused === null ? null : failureOf(refused)

    const declining = (
        <Button
            data-track="job-approval-decline"
            variant="outline"
            className="h-11 px-6 max-sm:w-full"
            disabled={approve.isPending || decline.isPending}
            onClick={() => decline.mutate({ id })}
        >
            {decline.isPending ? "Declining…" : "Decline"}
        </Button>
    )

    if (needsEmailLogin(review.error)) {
        // Logged in with a link a connected app or an API token made, which
        // can't approve what one of those asked for
        return <EmailLoginNeeded to="approve or decline this" />
    } else if (review.isPending) {
        return (
            <div className="flex flex-col gap-6">
                <Skeleton className="h-64" />
                <Skeleton className="h-11 rounded-lg sm:w-56" />
            </div>
        )
    } else if (review.isError) {
        return failureOf(review.error).reason === "not-permitted" ? (
            <p className="max-w-prose text-pretty text-sm leading-relaxed">
                Your role can't approve this. Send this page's link to someone
                who may start this job, like the owner.
            </p>
        ) : (
            <CouldNotLoad what="This job" onRetry={() => review.refetch()} />
        )
    } else if (!review.data.ready) {
        return (
            <div className="flex flex-col gap-6">
                <div
                    role="alert"
                    className={cn(card, "flex flex-col gap-1.5 p-4 sm:p-5")}
                >
                    <p className="font-medium">
                        This can't start, so there's nothing to approve yet.
                    </p>
                    <p className="max-w-prose whitespace-pre-wrap text-pretty break-words text-muted-foreground text-sm">
                        {review.data.problem}
                    </p>
                </div>
                {!may_approve && (
                    <p className="max-w-prose text-pretty text-sm leading-relaxed">
                        Your role can't approve this. Send this page's link to
                        someone who may start this job, like the owner.
                    </p>
                )}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                    {may_approve && declining}
                    <button
                        data-track="job-approval-check-again"
                        type="button"
                        className={textButton}
                        disabled={busy}
                        onClick={() => review.refetch()}
                    >
                        {review.isFetching ? "Checking…" : "Check again"}
                    </button>
                </div>
            </div>
        )
    }

    const { seen } = review.data
    return (
        <div className="flex flex-col gap-6">
            {failure !== null && (
                <p
                    role="alert"
                    className="max-w-prose text-pretty font-medium text-destructive text-sm"
                >
                    {failure.message}
                </p>
            )}
            <DryRun review={review.data} busy={review.isFetching} />
            {may_approve ? (
                <div className="flex flex-col gap-3 sm:flex-row">
                    <Button
                        data-track="job-approval-approve"
                        className="h-11 px-6 max-sm:w-full"
                        disabled={busy}
                        onClick={() => approve.mutate({ id, seen })}
                    >
                        {approve.isPending ? "Approving…" : "Approve"}
                    </Button>
                    {declining}
                </div>
            ) : (
                <p className="max-w-prose text-pretty text-sm leading-relaxed">
                    Your role can't approve this. Send this page's link to
                    someone who may start this job, like the owner.
                </p>
            )}
            <Exactly input={request.input} />
        </div>
    )
}

type ReadyReview = Extract<JobReviewShown, { ready: true }>

// What it would do, in the job's own words, then its numbers
function DryRun({ review, busy }: { review: ReadyReview; busy: boolean }) {
    const { plan, outside, stopped } = review
    return (
        <Card
            className={cn(
                "transition-opacity duration-150 motion-reduce:transition-none",
                busy && "opacity-60"
            )}
        >
            <div aria-busy={busy || undefined} className="flex flex-col">
                {stopped !== null && (
                    <p className="max-w-prose text-pretty px-4 pt-4 text-sm leading-relaxed sm:px-5">
                        {STOPPED_WORDS[stopped]}
                    </p>
                )}
                <p className="max-w-prose text-pretty px-4 py-4 leading-relaxed sm:px-5">
                    {plan.summary}
                </p>
                <dl className="flex flex-col divide-y border-t">
                    <Fact name="How many it changes">
                        {plan.changes.toLocaleString("en-US")}
                    </Fact>
                    <Fact name="Reaches people">
                        {outside === null
                            ? "It doesn't say"
                            : outside.reaches_people
                              ? "Yes"
                              : "No"}
                    </Fact>
                    <Fact name="Expected cost">
                        {outside === null
                            ? "It doesn't say"
                            : outside.cost === "unknown"
                              ? "It can't say how much"
                              : outside.cost === 0
                                ? "Nothing"
                                : dollars(outside.cost)}
                    </Fact>
                </dl>
            </div>
        </Card>
    )
}

// What approving a stopped run does, by how far it had got
// (backend/jobs/again.ts). Only one that stopped at its check is sure to
// have done nothing
const STOPPED_WORDS: Record<NonNullable<ReadyReview["stopped"]>, string> = {
    "nothing-done":
        "The last time this ran, it stopped before it did anything, so approving it starts it from the beginning.",
    "nothing-finished":
        "This one stopped before it had saved anything to carry on from, so approving it starts its work from the beginning. It may already have done some of that work before it stopped.",
    "part-way":
        "This one stopped part way. Approving it carries on from there, with whatever it had already picked or done. The numbers here are for starting it over now, so what it does may be different."
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
    return (
        <div className="flex items-baseline justify-between gap-6 px-4 py-3 sm:px-5">
            <dt className="text-muted-foreground text-sm">{name}</dt>
            <dd className="text-right font-medium tabular-nums">{children}</dd>
        </div>
    )
}

// What was asked, to the letter, for whoever wants to check it
function Exactly({ input }: { input: unknown }) {
    const nothing =
        input === null ||
        (typeof input === "object" && Object.keys(input).length === 0)
    return nothing ? null : (
        <details className="text-muted-foreground text-sm">
            <summary
                data-track="job-approval-asked"
                className="w-fit cursor-pointer"
            >
                Exactly what was asked
            </summary>
            <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 font-mono text-foreground">
                {JSON.stringify(input, null, 2)}
            </pre>
        </details>
    )
}

// One someone has decided, and where its run has got to
function Decided({ request }: { request: JobRequestShown }) {
    const { state, decided_by, decided_at, run } = request
    const who =
        decided_by === null
            ? "someone no longer here"
            : (decided_by.name ?? decided_by.email)
    return (
        <Card padded>
            <p role="status" className="font-medium">
                {state === "declined"
                    ? "Declined. It never started."
                    : run?.stopped_at_check
                      ? DID_NOTHING[run.stopped_at_check]
                      : `Approved. ${RUN_WORDS[run?.status ?? "gone"]}`}
            </p>
            <p className="pt-1 text-muted-foreground text-sm">
                By {who}
                {decided_at !== null && `, ${moment(decided_at)}`}
            </p>
        </Card>
    )
}

// Where an approved job's run was as the page last read it, which the admin
// does each minute (frontend/live/), or `gone` once finished runs that old
// have been cleared away
const RUN_WORDS: Record<
    NonNullable<JobRequestShown["run"]>["status"] | "gone",
    string
> = {
    queued: "It's starting now.",
    running: "It's running now.",
    succeeded: "It's done.",
    failed: "It started, then stopped on an error.",
    canceled: "It started, then was stopped.",
    gone: "It ran."
}

// In place of that, for one that stopped before it did anything, by why
// (backend/jobs/again.ts, `stoppedAtCheck`): it says what it would do changed
// only when it did
const DID_NOTHING: Record<
    NonNullable<NonNullable<JobRequestShown["run"]>["stopped_at_check"]>,
    string
> = {
    changed:
        "Approved, but what it would do changed before it started, so it stopped without doing anything. Ask for it again to approve what it would do now.",
    "not-checked":
        "Approved, but it couldn't check that it would still do the same, so it stopped without doing anything. Ask for it again to see what it would do now."
}

// What has to happen before one that waits starts, for whoever's looking
function whenItStarts(may_approve: boolean) {
    return may_approve
        ? "It starts only if you approve it."
        : "It starts only once someone who can approve it does."
}

// Who asked, and with what
function askedBy(request: JobRequestShown, user_id: string) {
    const { asked_by, asked_with, token_name, with_made_link } = request
    const who =
        asked_by === null
            ? "someone no longer here"
            : asked_by.id === user_id
              ? "you"
              : (asked_by.name ?? asked_by.email)
    if (asked_with === "agent") {
        return `Asked for by ${who}, through a connected app`
    } else if (asked_with === "token") {
        return token_name === null
            ? `Asked for by ${who}, with an API token`
            : `Asked for by ${who}, with the API token “${token_name}”`
    } else if (with_made_link) {
        return `Asked for by ${who}, in a browser a connected app or an API token logged in`
    } else {
        return `Asked for by ${who}`
    }
}
