import { expect, test } from "vitest"
import { covers, every } from "@/utilities/permissions"
import {
    landingAfterFailedLink,
    landingAfterLogin,
    login_code,
    ownPath
} from "@/utilities/schemas/auth"

// Where a login link may land (`ownPath`), which the route that makes one
// and the login page both read, and whom someone may make one for
// (`covers`)

test("a page of the app's own is its path and query", () => {
    expect(ownPath("/admin")).toBe("/admin")
    expect(ownPath("/admin/needs?view=week")).toBe("/admin/needs?view=week")
    // Its fragment is the token's place, never the page's
    expect(ownPath("/admin#top")).toBe("/admin")
})

test("anything a browser would take off the site isn't the app's own", () => {
    for (const elsewhere of [
        "//elsewhere.com",
        "//elsewhere.com/admin",
        "/\\elsewhere.com",
        "/.//elsewhere.com",
        "/admin/..//elsewhere.com",
        "/\t/elsewhere.com",
        "https://elsewhere.com/admin",
        "javascript:alert(1)",
        "admin",
        "",
        null,
        undefined,
        `/${"a".repeat(1000)}`
    ]) {
        expect(ownPath(elsewhere), String(elsewhere)).toBeNull()
    }
})

test("a login lands on the requested page, the admin for the team, or stays put when there is nowhere to go", () => {
    expect(
        landingAfterLogin({
            team: true,
            to: "/admin/settings",
            home: "/admin"
        })
    ).toBe("/admin/settings")
    expect(landingAfterLogin({ team: true, to: null, home: "/admin" })).toBe(
        "/admin"
    )
    expect(
        landingAfterLogin({
            team: false,
            to: "/portal/orders",
            home: "/admin"
        })
    ).toBe("/portal/orders")
    expect(
        landingAfterLogin({ team: false, to: null, home: "/admin" })
    ).toBeNull()
})

test("a used link takes someone logged in here already where it goes, and tells anyone else what went wrong", () => {
    const used = { reason: "no-link", logged_in: true, home: "/admin" }
    expect(landingAfterFailedLink({ ...used, to: "/admin/needs" })).toBe(
        "/admin/needs"
    )
    expect(landingAfterFailedLink({ ...used, to: null })).toBe("/admin")
    expect(
        landingAfterFailedLink({ ...used, logged_in: false, to: "/admin" })
    ).toBeNull()
    for (const reason of ["unavailable", "link-cancelled", "too-many"]) {
        expect(
            landingAfterFailedLink({ ...used, reason, to: "/admin" }),
            reason
        ).toBeNull()
    }
})

test("someone covers another only when they reach every level the other does", () => {
    expect(covers(every("write"), every("write"))).toBe(true)
    expect(covers(every("write"), every("none"))).toBe(true)
    expect(covers(every("read"), every("write"))).toBe(false)
    expect(
        covers(
            { ...every("none"), team: "write" },
            { ...every("none"), workflows: "read" }
        )
    ).toBe(false)
})

test("a login code is six digits, forgiving spaces in a pasted code", () => {
    expect(login_code.safeParse("123456")).toEqual({
        success: true,
        data: "123456"
    })
    expect(login_code.safeParse("123 456")).toEqual({
        success: true,
        data: "123456"
    })
    for (const wrong of [
        "",
        "1234",
        "12345",
        "1234567",
        "123456789012",
        "12345a"
    ]) {
        expect(login_code.safeParse(wrong).success, wrong).toBe(false)
    }
})
