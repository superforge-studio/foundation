import { cn } from "cn"
import { TriangleAlert } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { Button } from "@/frontend/components/primitives/button"
import type { ConnectRequest } from "@/frontend/queries/agents"
import {
    type AgentAllowed,
    isOnThisComputer,
    uncheckedChoices
} from "@/utilities/schemas/agents"

// The Allow page for an app Infra hasn't checked (`client_checked` false):
// anyone's, which may be after someone's access. Its name is its own word
// for itself, so nothing here goes by it: it's said as what the app calls
// itself, in quotes, never in a heading or the tab's title, and the host
// its access goes to is what says who it is. Reading is the main button.
// Changing things is a second step that says what it means, the only
// place `act_confirmed` comes from (`uncheckedChoices`), which the API and
// Infra both ask for (backend/agents/routes.ts).

/** How long a button that lets the app in waits before it can be pressed */
const SETTLES_IN = 1000

/** What Infra calls an app that gave no name it would show */
const NO_NAME = "Unknown app"

type Step = "read" | "act"

type Props = {
    request: Pick<ConnectRequest, "client_name" | "client_host" | "scopes">
    /** Whom it would act as */
    email: string
    /** Whether they may make a login link, so it could too */
    may_make_login_links: boolean
    /** Whether an answer is on its way, when no button may be pressed */
    pending: boolean
    onAllow: (allowed: AgentAllowed) => void
    onDeny: () => void
}

/** The whole question, one step at a time. */
export function UncheckedRequest(props: Props) {
    const [step, setStep] = useState<Step>("read")
    return <UncheckedStep {...props} step={step} onStep={setStep} />
}

/** One step of it, which `UncheckedRequest` moves between. */
export function UncheckedStep({
    step,
    onStep,
    ...props
}: Props & { step: Step; onStep: (step: Step) => void }) {
    if (step === "read") {
        return <LetIn {...props} onAct={() => onStep("act")} />
    } else {
        return <LetAct {...props} onBack={() => onStep("read")} />
    }
}

// Whether what's shown has been there long enough to be meant: false for a
// second after it appears, and again after the window comes back to the
// front, so the second click of a double-click, begun on another button or
// in a window that closed over this one, never lets an app in
function useSettled() {
    const [settled, setSettled] = useState(false)
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>
        const settle = () => {
            clearTimeout(timer)
            setSettled(false)
            timer = setTimeout(() => setSettled(true), SETTLES_IN)
        }
        settle()
        window.addEventListener("focus", settle)
        return () => {
            clearTimeout(timer)
            window.removeEventListener("focus", settle)
        }
    }, [])
    return settled
}

// First: who's asking, as far as anyone knows, and reading only
function LetIn({
    request,
    email,
    pending,
    onAllow,
    onDeny,
    onAct
}: Props & { onAct: () => void }) {
    const { read, act } = uncheckedChoices(request.scopes)
    const settled = useSettled()
    return (
        <>
            <h1 className={heading}>Let an app we haven't checked in?</h1>
            <Warning>
                <strong className="font-semibold">
                    We haven't checked this app.
                </strong>{" "}
                Only continue if you started this yourself. If a message, a call
                or a page you didn't expect sent you here, don't allow it.
            </Warning>
            <WhoIsAsking request={request} />
            <p className={lead}>
                {read === null
                    ? `It asked to change things here as you, ${email}, not only to read.`
                    : `Reading only, it can see everything you see here, as you, ${email}, but can't change anything.`}{" "}
                You can disconnect it from your account page whenever you like.
            </p>
            <div className={answers}>
                {read !== null && (
                    <Button
                        className={button}
                        disabled={pending || !settled}
                        onClick={() => onAllow(read)}
                    >
                        Allow reading only
                    </Button>
                )}
                <Button
                    variant="outline"
                    className={button}
                    disabled={pending}
                    onClick={onDeny}
                >
                    Don't allow
                </Button>
                {act !== null && (
                    <Button
                        variant="link"
                        className={cn(
                            button,
                            "sm:-mx-5 sm:basis-full sm:justify-start"
                        )}
                        disabled={pending}
                        onClick={onAct}
                    >
                        {read === null
                            ? "See what it could change"
                            : "Let it change things too…"}
                    </Button>
                )}
            </div>
        </>
    )
}

// Second, only for whoever went on to it: what letting it change things
// means, with the button that does it last
function LetAct({
    request,
    email,
    may_make_login_links,
    pending,
    onAllow,
    onDeny,
    onBack
}: Props & { onBack: () => void }) {
    const { read, act } = uncheckedChoices(request.scopes)
    const settled = useSettled()
    const title = useRef<HTMLHeadingElement>(null)
    // What was pressed is gone, so whoever's on a keyboard or a screen
    // reader starts at the new step's heading
    useEffect(() => title.current?.focus(), [])
    return (
        <>
            <h1 ref={title} tabIndex={-1} className={heading}>
                Let it change things as you?
            </h1>
            <Warning>
                <strong className="font-semibold">
                    We haven't checked this app,
                </strong>{" "}
                and what it does here is done as you, {email}. It could:
                <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
                    <li>see everything you see here</li>
                    <li>add, change and delete whatever you can</li>
                    {may_make_login_links && (
                        <li>
                            make a login link for someone on the team, which
                            logs in whoever opens it as them
                        </li>
                    )}
                </ul>
            </Warning>
            <WhoIsAsking request={request} />
            <p className={lead}>
                Disconnecting it stops it within ten minutes
                {may_make_login_links
                    ? " and logs out anyone its links logged in"
                    : ""}
                , but doesn't undo what it changed.
            </p>
            <div className={answers}>
                <Button
                    className={button}
                    disabled={pending || (read !== null && !settled)}
                    onClick={read === null ? onDeny : () => onAllow(read)}
                >
                    {read === null ? "Don't allow" : "Allow reading only"}
                </Button>
                <Button
                    variant="outline"
                    className={button}
                    disabled={pending}
                    onClick={onBack}
                >
                    Go back
                </Button>
                {act !== null && (
                    <Button
                        variant="destructive"
                        className={button}
                        disabled={pending || !settled}
                        onClick={() => onAllow(act)}
                    >
                        Let it change things as me
                    </Button>
                )}
            </div>
        </>
    )
}

/** Once they've said no: they stay here, never sent to the app's site. */
export function UncheckedDenied() {
    return (
        <>
            <h1 className={heading}>You didn't let it in</h1>
            <p className={lead}>
                This request gave the app nothing. You can close this page.
            </p>
        </>
    )
}

// What the app calls itself, and where its access goes, which wraps
// anywhere rather than being cut off: the end of a host is whose it is
function WhoIsAsking({ request }: Pick<Props, "request">) {
    const { client_name, client_host } = request
    return (
        <dl className="flex flex-col gap-4 rounded-lg border px-4 py-3.5">
            <div className="flex flex-col gap-0.5">
                <dt className={term}>It calls itself</dt>
                <dd className="wrap-anywhere">
                    {client_name === NO_NAME ? (
                        "Nothing we can show: it gave no clear name"
                    ) : (
                        <>
                            “<bdi>{client_name}</bdi>”
                        </>
                    )}
                </dd>
            </div>
            <div className="flex flex-col gap-0.5">
                <dt className={term}>Access goes to</dt>
                <dd className="wrap-anywhere">
                    {isOnThisComputer(client_host) ? (
                        <>
                            An app on this computer,{" "}
                            <span className="font-medium">{client_host}</span>.
                            If the page after this doesn't load, never send its
                            address to anyone: it can let them in.
                        </>
                    ) : client_host === "" ? (
                        "We can't tell, so don't allow it"
                    ) : (
                        <span className="font-medium">{client_host}</span>
                    )}
                </dd>
            </div>
        </dl>
    )
}

function Warning({ children }: { children: ReactNode }) {
    return (
        <div
            role="note"
            className="flex gap-3 rounded-lg bg-destructive/10 px-4 py-3.5 leading-relaxed"
        >
            <TriangleAlert
                aria-hidden
                className="mt-1 size-4 shrink-0 text-destructive"
            />
            <div className="min-w-0 text-pretty wrap-anywhere">{children}</div>
        </div>
    )
}

const heading =
    "text-balance font-heading font-semibold text-3xl tracking-tight outline-none"
const lead = "text-pretty text-muted-foreground leading-relaxed wrap-anywhere"
const term = "text-muted-foreground text-sm"
const button = "h-11 px-5"
// Side by side on a computer, with room under them for the team's toolbar,
// which sits at the bottom of the screen there and would cover the last
const answers = "flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:pb-20"
