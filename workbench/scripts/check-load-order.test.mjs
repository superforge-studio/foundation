import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { build } from "vite"
import { earlyReads } from "./check-load-order.mjs"

// A small server whose files import each other in a circle, as an app's do:
// the list of the team loads the login, which loads the notices, which read
// the list. Whichever of them server.ts imports first decides the order.
const LIST = `
    import { logIn } from "./login"
    export const ACCESS = { team: ["ada"] }
    export const LOGINS = { logIn }
`
const LOGIN = `
    import { tell } from "./notices"
    export function logIn() { return tell() }
`
const LIST_FIRST = `
    import { ACCESS, LOGINS } from "./list"
    import { tell } from "./notices"
    export default { fetch: () => [ACCESS, LOGINS, tell()] }
`
const NOTICES_FIRST = `
    import { tell } from "./notices"
    import { ACCESS, LOGINS } from "./list"
    export default { fetch: () => [ACCESS, LOGINS, tell()] }
`
const COPIED = `
    import { ACCESS } from "./list"
    const LIVE = { access: ACCESS }
    export function tell() { return LIVE.access }
`
const READ_WHEN_ASKED = `
    import { ACCESS } from "./list"
    const LIVE = { get access() { return ACCESS } }
    export function tell() { return LIVE.access }
`

// What the check finds in files written to a folder of their own, once
// `prepare` has made a built server of them
async function found(files, prepare) {
    const folder = mkdtempSync(path.join(tmpdir(), "load-order-"))
    try {
        for (const [name, code] of Object.entries(files)) {
            const file = path.join(folder, name)
            mkdirSync(path.dirname(file), { recursive: true })
            writeFileSync(file, code)
        }
        await prepare?.(folder)
        return earlyReads(path.join(folder, "output"))
    } finally {
        rmSync(folder, { recursive: true, force: true })
    }
}

// What it finds in source files, built by the Vite that builds the app
function foundInBuild(source) {
    const files = Object.fromEntries(
        Object.entries(source).map(([name, code]) => [`source/${name}`, code])
    )
    // A module, as the app is, so Vite writes server.js
    files["package.json"] = JSON.stringify({ type: "module" })
    return found(files, (root) =>
        build({
            root,
            configFile: false,
            logLevel: "silent",
            build: { ssr: "source/server.ts", outDir: "output" }
        })
    )
}

// What it finds in a build written by hand
function foundInChunks(chunks) {
    return found(
        Object.fromEntries(
            Object.entries(chunks).map(([name, code]) => [
                `output/${name}`,
                code
            ])
        )
    )
}

test("a list copied as its file loads is found once the list loads first", async () => {
    const early = await foundInBuild({
        "server.ts": LIST_FIRST,
        "list.ts": LIST,
        "login.ts": LOGIN,
        "notices.ts": COPIED
    })
    assert.equal(early.length, 1)
    assert.match(
        early[0],
        /source\/notices\.ts reads ACCESS as the server loads, before \S*source\/list\.ts sets it/
    )
})

test("the same copy is fine in an order that loads the list before it", async () => {
    const source = { "list.ts": LIST, "login.ts": LOGIN, "notices.ts": COPIED }
    assert.deepEqual(
        await foundInBuild({ "server.ts": NOTICES_FIRST, ...source }),
        []
    )
})

test("a list read when it's asked for is fine in either order", async () => {
    const source = {
        "list.ts": LIST,
        "login.ts": LOGIN,
        "notices.ts": READ_WHEN_ASKED
    }
    for (const server of [LIST_FIRST, NOTICES_FIRST]) {
        assert.deepEqual(
            await foundInBuild({ "server.ts": server, ...source }),
            []
        )
    }
})

test("a copy made by a function or an array's callback as the file loads is found", async () => {
    const early = await foundInBuild({
        "server.ts": LIST_FIRST,
        "list.ts": LIST,
        "login.ts": LOGIN,
        "notices.ts": `
            import { ACCESS } from "./list"
            const made = () => ({ access: ACCESS })
            const LIVE = made()
            const KINDS = ["leads"].map((kind) => ({ kind, access: ACCESS }))
            export function tell() { return [LIVE, KINDS] }
        `
    })
    assert.equal(early.length, 2)
})

test("a value set in a file that loads later is found, but a function there is ready", async () => {
    const chunks = {
        "server.js": `
            import { tell } from "./assets/notices.js"
            var ACCESS = { team: ["ada"] }
            function named(name) { return name }
            export { ACCESS as t, named as n, tell }
        `,
        "assets/notices.js": `
            import { t as ACCESS, n as named } from "../server.js"
            var KIND = named("leads")
            function tell() { return [KIND, ACCESS] }
            export { tell }
        `
    }
    assert.deepEqual(await foundInChunks(chunks), [])
    const early = await foundInChunks({
        ...chunks,
        "assets/notices.js": chunks["assets/notices.js"].replace(
            `named("leads")`,
            "named(ACCESS)"
        )
    })
    assert.equal(early.length, 1)
    assert.match(early[0], /notices\.js reads ACCESS .* server\.js sets it/)
})

test("what isn't a read before it's set is left alone", async () => {
    const early = await foundInChunks({
        "server.js": `
            for (const team of ["a", "b"]) { console.log(team) }
            try { JSON.parse("{") } catch (list) { console.log(list) }
            var later = async () => { await null; return team }
            later()
            var check = typeof team
            var Level = ((Level) => { Level[Level.read = 0] = "read"; return Level })(Level || {})
            var handler = { run: () => team, get list() { return list } }
            on("start", () => team)
            var team = ["ada"], first = team[0]
            var list = [team, first]
            function on(event, callback) { return [event, callback] }
            export { check, handler, Level, list }
        `
    })
    assert.deepEqual(early, [])
})
