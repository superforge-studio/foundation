import {
    AGENT_SCOPES,
    type AgentScope,
    LOOPBACK_HOSTNAMES
} from "@superforge/infra/contract"
import { z } from "zod"

/**
 * Where the app's own MCP answers: under `/admin`, since it's for the
 * business's own people, as the admin is. `/mcp` is left free on purpose,
 * for an MCP the business may give its customers one day, logged in as one
 * of them: Infra signs each of Claude's tokens for the address Claude asked
 * to use, so one MCP's tokens never open the other (backend/mcp/README.md).
 */
export const MCP_PATH = "/admin/mcp"

/**
 * What someone on the team lets Claude do in the app, as they allow it on
 * the Allow page: `read`, the API's `GET` routes, and `act`, everything
 * else they could do themselves, but log anyone in or out. The API
 * enforces both on every call Claude makes (backend/auth/logged-in.ts).
 * Infra's contract defines them, since its tokens carry them.
 */
export { AGENT_SCOPES, type AgentScope } from "@superforge/infra/contract"

/**
 * What the Allow page sends: what the app may do, of what it asked, and
 * `act_confirmed`, that the person chose `act` in a step of its own, which
 * an app Infra hasn't checked can't have it without. Built
 * with the app's own zod from the package's list, since the package's
 * schemas are made with its own zod, which can be another version.
 */
export const agent_allow = z.object({
    scopes: z.array(z.enum(AGENT_SCOPES)).min(1),
    act_confirmed: z.boolean().optional()
})

export type AgentAllowed = z.infer<typeof agent_allow>

/**
 * What someone may allow an app Infra hasn't checked, of what it asked:
 * `read`, the Allow page's main button, and `act`, its second step, the
 * only place `act_confirmed` is ever sent from. Null for what the app
 * didn't ask: one that asked only for `act` has no `read` to allow.
 */
export function uncheckedChoices(asked: readonly AgentScope[]): {
    read: AgentAllowed | null
    act: AgentAllowed | null
} {
    return {
        read: asked.includes("read") ? { scopes: ["read"] } : null,
        act: asked.includes("act")
            ? { scopes: [...asked], act_confirmed: true }
            : null
    }
}

/**
 * Whether a connecting app's `client_host`, like `localhost:53111`, is this
 * computer, where it's an app here rather than a site. The whole host has
 * to be: `localhost.example.com` is a site.
 */
export function isOnThisComputer(client_host: string) {
    const address = `http://${client_host}`
    if (!URL.canParse(address)) {
        return false
    }
    const { host, hostname } = new URL(address)
    return (
        host === client_host &&
        LOOPBACK_HOSTNAMES.some((loopback) => loopback === hostname)
    )
}
