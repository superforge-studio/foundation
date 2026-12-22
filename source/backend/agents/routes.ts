import { type Context, Hono } from "hono"
import { z } from "zod"
import { agent_allow, MCP_PATH } from "@/utilities/schemas/agents"
import { inBrowser, loggedIn, loggedInThemselves } from "../auth/logged-in"
import { endWhatWasMadeThrough } from "../auth/login-links"
import type { ApiEnvironment } from "../context"
import { failure, validated } from "../failures"
import { requestOrigin } from "../infra"

// Claude, or any other app, connecting to the app's MCP, as the team sees
// it: the Allow page, which shows what it asked for and sends the browser
// back to it once someone allows or declines it, and their Connected list
// on the account page. Infra says which apps it has checked
// (`client_checked`), by where their access goes, never by their name,
// which an unchecked one makes up. Infra logs Claude in (through
// `@superforge/infra`, infra/); these tell it who allowed what. Anyone on the team, logged in on a browser, may, for
// themselves (`loggedIn`, `inBrowser`): a token can't allow another, or
// see the connections. Nor can a browser whose session a login link Claude
// or a token made started, until its person logs in with their email
// (`loggedInThemselves`): Infra keeps the connections, so the app can't
// end one along with what made that link. What Claude then may do is what
// both their role and what they allowed let it (auth/logged-in.ts).

// Whether a request Claude made is for this app's own MCP, at its origin
// and `MCP_PATH`, the only address a token the team allows opens
function forThisMcp(request_url: string, resource: string) {
    return resource === `${requestOrigin(request_url)}${MCP_PATH}`
}

// Whether where Infra sends the browser back is a web address, the only
// kind the Allow page goes to: Infra allows only https, or plain http on
// this computer, and this keeps a `javascript:` address off the page
// whatever Infra answers
function goesBackOverHttp(redirect_to: string) {
    return ["https:", "http:"].includes(new URL(redirect_to).protocol)
}

function wrongRedirect(context: Context) {
    console.error(
        "Infra sent the Allow page somewhere that isn't a web address"
    )
    return failure(
        context,
        502,
        "bad-redirect",
        "The login sent back an address the page can't go to"
    )
}

// `act` for an app Infra hasn't checked, without the choice of its own
function actNotConfirmed(context: Context) {
    return failure(
        context,
        400,
        "act-not-confirmed",
        "We haven't checked this app, so letting it change things is a choice of its own. Make it again below"
    )
}

const request_path = z.object({ request_id: z.uuid() })
const connection_path = z.object({ connection_id: z.uuid() })

export const agentRoutes = new Hono<ApiEnvironment>()
    // What Claude asked for, for the Allow page: who's asking, what they
    // may do, and until when the page can allow it
    .get(
        "/connect/:request_id",
        loggedIn,
        inBrowser,
        loggedInThemselves,
        validated("param", request_path),
        async (context) => {
            const { request_id } = context.req.valid("param")
            const asked = await context.var.infra.agentRequest(request_id)
            if (asked.ok && forThisMcp(context.req.url, asked.data.resource)) {
                return context.json({ request: asked.data }, 200)
            } else if (!asked.ok && asked.error.reason === "unavailable") {
                return unavailable(context)
            } else {
                return failure(
                    context,
                    404,
                    "not-found",
                    "That request was allowed already, or has run out: go back to the app and connect again"
                )
            }
        }
    )

    // They allowed it, as themselves: where their browser goes back to
    // Claude, with what Claude needs to finish logging in
    .post(
        "/connect/:request_id/allow",
        loggedIn,
        inBrowser,
        loggedInThemselves,
        validated("param", request_path),
        validated("json", agent_allow),
        async (context) => {
            const { request_id } = context.req.valid("param")
            const { scopes, act_confirmed } = context.req.valid("json")
            // Only a request for the team's MCP is the team's to allow: one
            // for any other address on the origin, like a customers' MCP a
            // copy adds, is answered not found here, and is for whoever
            // that MCP's people are to allow (auth/others.ts)
            const asked = await context.var.infra.agentRequest(request_id)
            if (!asked.ok && asked.error.reason === "unavailable") {
                return unavailable(context)
            } else if (
                !asked.ok ||
                !forThisMcp(context.req.url, asked.data.resource)
            ) {
                return failure(
                    context,
                    404,
                    "not-found",
                    "That request was allowed already, or has run out: go back to the app and connect again"
                )
            }
            // An app Infra hasn't checked may change things only by the
            // person's second choice, whatever page sent this. Infra holds
            // to it too, as it takes the request
            const { client_name, client_checked, client_host } = asked.data
            if (
                !client_checked &&
                scopes.includes("act") &&
                act_confirmed !== true
            ) {
                return actNotConfirmed(context)
            }
            const allowed = await context.var.infra.allowAgent(request_id, {
                user_id: context.var.user.id,
                scopes,
                act_confirmed
            })
            if (allowed.ok && !goesBackOverHttp(allowed.data.redirect_to)) {
                return wrongRedirect(context)
            } else if (allowed.ok) {
                console.info("App allowed in", {
                    user_id: context.var.user.id,
                    user_email: context.var.user.email,
                    client_name,
                    // Infra gives no more than was asked for
                    scopes: scopes.filter((scope) =>
                        asked.data.scopes.includes(scope)
                    ),
                    client_checked,
                    client_host
                })
                return context.json(allowed.data, 200)
            } else if (allowed.error.reason === "unavailable") {
                return unavailable(context)
            } else if (allowed.error.reason === "act-not-confirmed") {
                return actNotConfirmed(context)
            } else if (allowed.error.reason === "not-asked") {
                return failure(
                    context,
                    400,
                    "not-asked",
                    client_checked
                        ? `${client_name} didn't ask for that`
                        : "The app didn't ask for that"
                )
            } else {
                return failure(
                    context,
                    404,
                    "not-found",
                    "That request was allowed already, or has run out: go back to the app and connect again"
                )
            }
        }
    )

    // They declined it: where their browser goes back to the app, saying
    // so, or null for one Infra hasn't checked, whose site they're never
    // sent to for having said no
    .post(
        "/connect/:request_id/deny",
        loggedIn,
        inBrowser,
        validated("param", request_path),
        async (context) => {
            const { request_id } = context.req.valid("param")
            const { infra } = context.var
            // Asked first, since Infra forgets a request once it's declined
            const asked = await infra.agentRequest(request_id)
            const denied = asked.ok ? await infra.denyAgent(request_id) : asked
            if (denied.ok && asked.ok && !asked.data.client_checked) {
                return context.json({ redirect_to: null }, 200)
            } else if (
                denied.ok &&
                !goesBackOverHttp(denied.data.redirect_to)
            ) {
                return wrongRedirect(context)
            } else if (denied.ok) {
                const { redirect_to } = denied.data
                return context.json({ redirect_to }, 200)
            } else if (denied.error.reason === "unavailable") {
                return unavailable(context)
            } else {
                return failure(
                    context,
                    404,
                    "not-found",
                    "That request was allowed already, or has run out"
                )
            }
        }
    )

    // Where they've let Claude in, oldest first
    .get("/account/connections", loggedIn, inBrowser, async (context) => {
        const listed = await context.var.infra.agentConnections(
            context.var.user.id
        )
        if (listed.ok) {
            return context.json({ connections: listed.data }, 200)
        } else {
            return unavailable(context)
        }
    })

    // Ends one of their own connections: Claude can't refresh it, and what
    // it holds runs out within minutes. The sessions the login links it
    // made started end now, whoever's they are, and its links not used yet
    // are cancelled (auth/login-links.ts)
    .delete(
        "/account/connections/:connection_id",
        loggedIn,
        inBrowser,
        validated("param", connection_path),
        async (context) => {
            const { connection_id } = context.req.valid("param")
            const { infra, user } = context.var
            const listed = await infra.agentConnections(user.id)
            if (!listed.ok) {
                return unavailable(context)
            } else if (!listed.data.some(({ id }) => id === connection_id)) {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No connection of yours has that ID"
                )
            }
            const ended = await infra.endAgentConnection(connection_id)
            if (ended.ok) {
                const sessions_ended = await endWhatWasMadeThrough(
                    context.var.database,
                    connection_id
                )
                console.info("Claude's connection ended", {
                    user_id: user.id,
                    user_email: user.email,
                    connection_id,
                    sessions_ended
                })
                return context.json({ ended: true as const }, 200)
            } else if (ended.error.reason === "unavailable") {
                return unavailable(context)
            } else {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No connection of yours has that ID"
                )
            }
        }
    )

// Infra couldn't be asked: logged where it happened (@superforge/infra)
function unavailable(context: Parameters<typeof failure>[0]) {
    return failure(
        context,
        503,
        "unavailable",
        "The app can't reach Infra right now: try again in a minute"
    )
}
