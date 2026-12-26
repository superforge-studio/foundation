import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, onTestFinished, test, vi } from "vitest"
import { SessionContent } from "@/frontend/components/site/session"
import {
    type SessionAnswer,
    sessionQuery,
    useSession
} from "@/frontend/queries/auth"
import { type Person, usersQuery } from "@/frontend/queries/users"
import { every } from "@/utilities/permissions"
import { MINUTE } from "@/utilities/primitives/durations"
import { Team } from "../settings/team"

// Settings' Team through a login check that fails: what's open in its rows,
// like a login link just made, which is shown only once. The tests run in
// Node, so the page is the little of a browser's React needs to draw one.

const ADA: Person = {
    id: "00000000-0000-4000-8000-000000000001",
    slug: "ada",
    email: "ada@example.com",
    name: "Ada Lovelace",
    phone: null,
    role: "owner",
    permissions: every("write"),
    created_at: "2026-11-24T09:00:00.000Z",
    deactivated_at: null,
    logged_in_at: null,
    sessions: 0,
    listed: true
}
const GRACE: Person = {
    ...ADA,
    id: "00000000-0000-4000-8000-000000000002",
    slug: "grace",
    email: "grace@example.com",
    name: "Grace Hopper",
    role: "member",
    permissions: every("read")
}

const LOGGED_IN: SessionAnswer = {
    user: {
        id: ADA.id,
        slug: ADA.slug,
        email: ADA.email,
        name: ADA.name,
        first_name: "Ada",
        last_name: "Lovelace",
        role: "owner",
        phone: null,
        created_at: ADA.created_at
    },
    permissions: every("write"),
    scopes: null
}

const LINK = "http://localhost:3000/login?token=sample"

// An element, or a run of text: its place in the page, and what's on it
class Piece extends EventTarget {
    nodeType: number
    parentNode: Piece | null = null
    childNodes: Piece[] = []
    style = {
        display: "",
        setProperty: (name: string, value: string) => {
            if (name === "display") {
                this.style.display = value
            }
        }
    }
    value = ""
    namespaceURI = "http://www.w3.org/1999/xhtml"
    #text = ""

    constructor(
        readonly tagName: string,
        text?: string
    ) {
        super()
        this.nodeType = text === undefined ? 1 : 3
        this.#text = text ?? ""
    }
    get ownerDocument() {
        return document
    }
    get nodeName() {
        return this.tagName
    }
    get nodeValue() {
        return this.#text
    }
    set nodeValue(text: string) {
        this.#text = text
    }
    get textContent(): string {
        return (
            this.#text + this.childNodes.map((one) => one.textContent).join("")
        )
    }
    set textContent(text: string) {
        this.childNodes = []
        this.#text = text
    }
    setAttribute() {}
    removeAttribute() {}
    appendChild(piece: Piece) {
        return this.insertBefore(piece, null)
    }
    insertBefore(piece: Piece, next: Piece | null) {
        piece.parentNode?.removeChild(piece)
        const at = next === null ? -1 : this.childNodes.indexOf(next)
        this.childNodes.splice(
            at === -1 ? this.childNodes.length : at,
            0,
            piece
        )
        piece.parentNode = this
        return piece
    }
    removeChild(piece: Piece) {
        this.childNodes = this.childNodes.filter((one) => one !== piece)
        piece.parentNode = null
        return piece
    }
    /** This and everything in it, less what's hidden unless asked. */
    all(hidden: boolean): Piece[] {
        return !hidden && this.style.display === "none"
            ? []
            : [this, ...this.childNodes.flatMap((one) => one.all(hidden))]
    }
}

// The admin around Team, as routes/admin/route.tsx draws it
function Admin() {
    const session = useSession()
    return session.status === "logged-in" || session.status === "unavailable"
        ? createElement(SessionContent, {
              session,
              render: () => createElement(Team)
          })
        : null
}

const unavailable = () =>
    Response.json(
        { error: { reason: "unavailable", message: "Try later" } },
        { status: 503 }
    )

/** Team, open for Ada with a login link just made for Grace. */
async function openWithLink() {
    const team = () => Response.json({ users: [ADA, GRACE] })
    // What each address answers, which a test changes as it goes
    const answers = {
        session: () => Response.json(LOGGED_IN),
        team
    }
    vi.useFakeTimers({
        toFake: [
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
            "Date"
        ]
    })
    vi.stubGlobal("fetch", async (address: string) => {
        if (address.endsWith("/api/auth/session")) {
            return answers.session()
        } else if (address.endsWith("/api/users")) {
            return answers.team()
        } else {
            return Response.json({
                link: LINK,
                expires_at: "2026-12-26T09:00:00.000Z"
            })
        }
    })
    const body = new Piece("BODY")
    vi.stubGlobal(
        "document",
        Object.assign(new EventTarget(), {
            body,
            createElement: (tag: string) => new Piece(tag.toUpperCase()),
            createElementNS: (_: string, tag: string) => new Piece(tag),
            createTextNode: (text: string) => new Piece("#text", text)
        })
    )
    vi.stubGlobal("HTMLElement", Piece)
    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), {
            document,
            HTMLElement: Piece,
            HTMLIFrameElement: class {}
        })
    )
    const container = document.createElement("div")
    const root = createRoot(container)
    // What a browser keeps a query nothing reads for. In Node, as on a
    // server, it's for good
    const client = new QueryClient({
        defaultOptions: { queries: { gcTime: 5 * MINUTE } }
    })
    onTestFinished(async () => {
        await act(() => root.unmount())
        client.clear()
        vi.unstubAllGlobals()
        vi.useRealTimers()
    })
    root.render(
        createElement(QueryClientProvider, { client }, createElement(Admin))
    )
    if (!(container instanceof Piece)) {
        throw new Error("The page isn't the test's own")
    }

    // Whether the page shows this, and whether it has it at all, hidden or not
    const has = (text: string, { hidden }: { hidden: boolean }) =>
        container
            .all(hidden)
            .some(
                (one) =>
                    one.nodeValue.includes(text) || one.value.includes(text)
            )
    const shows = (text: string) => has(text, { hidden: false })
    const holds = (text: string) => has(text, { hidden: true })
    // The last button named this: Grace's row is under Ada's
    const press = (label: string) => {
        const button = container
            .all(false)
            .filter(
                (one) => one.tagName === "BUTTON" && one.textContent === label
            )
            .at(-1)
        const click = new Event("click")
        Object.defineProperty(click, "target", { value: button })
        container.dispatchEvent(click)
    }
    const recheck = () =>
        client.refetchQueries({ queryKey: sessionQuery.queryKey })

    await vi.waitFor(() => expect(shows("Grace Hopper")).toBe(true))
    press("Login link")
    await vi.waitFor(() => expect(shows("Make the link")).toBe(true))
    press("Make the link")
    await vi.waitFor(() => expect(shows(LINK)).toBe(true))

    // The check fails, and stays failed until nothing's left in the cache
    answers.session = unavailable
    await recheck()
    await vi.waitFor(() => expect(shows(LINK)).toBe(false))
    await vi.advanceTimersByTimeAsync(41 * MINUTE)
    expect(client.getQueryState(usersQuery.queryKey)).toBeUndefined()

    return { answers, team, client, recheck, shows, holds }
}

test("a login link just made is there again for the same person, once the team has been read again", async () => {
    const { answers, team, client, recheck, shows } = await openWithLink()
    answers.session = () => Response.json(LOGGED_IN)
    answers.team = unavailable
    await recheck()
    await vi.waitFor(() => expect(shows("Add someone")).toBe(true))
    expect(shows(LINK)).toBe(false)
    // Past the query's own tries again
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(shows("didn't load")).toBe(true)
    expect(shows(LINK)).toBe(false)
    answers.team = team
    await client.refetchQueries({ queryKey: usersQuery.queryKey })
    await vi.waitFor(() => expect(shows("Grace Hopper")).toBe(true))
    expect(shows(LINK)).toBe(true)
    expect(shows("didn't load")).toBe(false)
})

test.each([
    ["an expired login", { user: null, permissions: null, scopes: null }],
    ["less access", { ...LOGGED_IN, permissions: every("read") }],
    [
        "another person",
        { ...LOGGED_IN, user: { ...LOGGED_IN.user, id: GRACE.id } }
    ]
] as const)("%s takes the link out of the page", async (_name, answer) => {
    const { answers, recheck, shows, holds } = await openWithLink()
    expect(holds(LINK)).toBe(true)
    answers.session = () => Response.json(answer)
    await recheck()
    await vi.waitFor(() => expect(holds(LINK)).toBe(false))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(holds(LINK)).toBe(false)
    expect(shows("Grace Hopper")).toBe(answer.user !== null)
})

test("a team they may no longer read takes the link out of the page", async () => {
    const { answers, recheck, shows, holds } = await openWithLink()
    answers.session = () => Response.json(LOGGED_IN)
    answers.team = () =>
        Response.json(
            { error: { reason: "not-permitted", message: "Not yours" } },
            { status: 403 }
        )
    await recheck()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(shows("didn't load")).toBe(true)
    expect(holds(LINK)).toBe(false)
    expect(holds("Grace Hopper")).toBe(false)
})
