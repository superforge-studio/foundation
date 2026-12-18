import { createMiddleware } from "hono/factory"
import type { z } from "zod"

// What a route says of itself to whoever reads the API's routes rather than
// its code, like Claude through the MCP's list_routes (mcp/index.ts): what
// it does, in a sentence or two (`described`), and the input it checks
// (`validated`, ../failures.ts, which records its schema here). Both are
// found on the route's own handlers, as `permitted`'s area is
// (auth/logged-in.ts), so nothing is registered anywhere else and a route
// says it where it's written.

/**
 * What a route does, in a sentence or two, for an agent that calls it:
 * what it answers or changes, and anything its input's shape doesn't say,
 * like what an empty body does. Put it first among the route's handlers:
 *
 *   .get("/users", described("The team, …"), permitted("team"), …)
 *
 * It lets every request through: it's only read, by list_routes.
 */
export function described(description: string) {
    const middleware = createMiddleware(async (_context, next) => {
        await next()
    })
    DESCRIPTIONS.set(middleware, description)
    return middleware
}

/** What a route's handler says the route does, if it's a `described` one. */
export function descriptionOf(handler: unknown) {
    return typeof handler === "function" ? DESCRIPTIONS.get(handler) : undefined
}

/** What a validator checks: which input, and its schema. */
export type CheckedInput = {
    target: "json" | "param" | "query" | "form" | "header" | "cookie"
    schema: z.ZodType
}

/** Records what a validator middleware checks, for `inputOf`. */
export function recordInput(middleware: object, input: CheckedInput) {
    INPUTS.set(middleware, input)
}

/** What a route's handler checks, if it's a `validated` one. */
export function inputOf(handler: unknown) {
    return typeof handler === "function" ? INPUTS.get(handler) : undefined
}

const DESCRIPTIONS = new WeakMap<object, string>()
const INPUTS = new WeakMap<object, CheckedInput>()
