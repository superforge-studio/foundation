import { covers, type Permissions } from "@/utilities/permissions"
import { LOGIN_LANDING } from "@/utilities/schemas/auth"
import type { Infra } from "../infra"
import {
    type Access,
    addressOf,
    listedBySlug,
    nameOf,
    permissionsOf,
    roleOf
} from "./access"

/**
 * A login link for someone on the team, which one of them makes for
 * another, or for themselves on another device, and sends them in a text of
 * their own: Infra's `/v1/login/links`, which emails nothing and answers the
 * link. Whoever opens it lands on `/login?to=<to>#<token>`, presses once,
 * and is logged in as `slug`, on `to`: the admin unless it says. It works
 * once, for a day, and a newer login to the same address, a link or an
 * email, replaces it.
 *
 * `by` is whoever's asking, with what their role may do: they may make a
 * link only for someone whose role does no more than theirs, area by area
 * (`covers`), so a link never lets them act as more than they are. `origin`
 * is where the app was reached, which the link goes back to, and `ip`
 * theirs, which Infra's limits count by. The link is a key to the person's
 * account until it's used: it's answered, and never logged or kept.
 */
export async function makeLoginLink(
    infra: Infra,
    access: Access,
    {
        by,
        slug,
        to,
        origin,
        ip
    }: {
        by: Permissions
        slug: string
        to: string | undefined
        origin: string
        ip: string
    }
): AsyncOperationResult<
    { link: string; expires_at: Date; name: string },
    | { reason: "not-listed" }
    | { reason: "above-you"; name: string }
    | { reason: "rate-limited"; retry_after: number; limit: string }
    | { reason: "unavailable"; message: string }
> {
    const listed = listedBySlug(access, slug)
    if (listed === undefined) {
        return { ok: false, error: { reason: "not-listed" } }
    }
    const name = nameOf(listed)
    if (!covers(by, permissionsOf(access, roleOf(listed)))) {
        return { ok: false, error: { reason: "above-you", name } }
    }
    const query = new URLSearchParams({ to: to ?? LOGIN_LANDING })
    const made = await infra.makeLoginLink({
        channel: "email",
        address: addressOf(listed),
        ip,
        link_to: `${origin}/login?${query}`
    })
    if (made.ok) {
        const { link, expires_at } = made.data
        return { ok: true, data: { link, expires_at, name } }
    } else if (made.error.reason === "rate-limited") {
        const { retry_after, limit } = made.error
        return {
            ok: false,
            error: { reason: "rate-limited", retry_after, limit }
        }
    } else {
        return {
            ok: false,
            error: { reason: "unavailable", message: made.error.message }
        }
    }
}
