import assert from "node:assert/strict"
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync
} from "node:fs"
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
    const LIVE = { access: ACCESS }
    export function tell() { return LIVE.access }
`
const READ_WHEN_ASKED = `
    const LIVE = { get access() { return ACCESS } }
    export function tell() { return LIVE.access }
`

// The list, loaded first, with the notices that read it, as `notices` has them
function listFirst(notices, more = {}) {
    return {
        "server.ts": LIST_FIRST,
        "list.ts": LIST,
        "login.ts": LOGIN,
        "notices.ts": `import { ACCESS } from "./list"\n${notices}`,
        ...more
    }
}

// Every file in a folder, with what it holds
function filesIn(folder) {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((each) => each.isFile())
        .map((each) => path.join(each.parentPath, each.name))
        .map((file) => [file, readFileSync(file, "utf8")])
}

// What the check finds in a server built from source files by the Vite that
// builds the app, in a folder of its own
async function foundIn(source) {
    const root = mkdtempSync(path.join(tmpdir(), "load-order-"))
    try {
        mkdirSync(path.join(root, "source"))
        for (const [name, code] of Object.entries(source)) {
            writeFileSync(path.join(root, "source", name), code)
        }
        // A module, as the app is, so Vite writes server.js
        writeFileSync(path.join(root, "package.json"), '{ "type": "module" }')
        await build({
            root,
            configFile: false,
            logLevel: "silent",
            build: { ssr: "source/server.ts", outDir: "output/server" }
        })
        const built = filesIn(path.join(root, "output"))
        const early = earlyReads(path.join(root, "output/server"))
        assert.deepEqual(
            filesIn(path.join(root, "output")),
            built,
            "the build is left as it was"
        )
        return early
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
}

test("a list copied as its file loads is found once the list loads first", async () => {
    const early = await foundIn(listFirst(COPIED))
    assert.equal(early.length, 1)
    assert.match(
        early[0],
        /source\/notices\.ts reads ACCESS as the server loads, before \S*source\/list\.ts sets it \(\S*output\/server\/server\.js:\d+\)$/
    )
})

test("the same copy is fine in an order that loads the list before it", async () => {
    assert.deepEqual(
        await foundIn({ ...listFirst(COPIED), "server.ts": NOTICES_FIRST }),
        []
    )
})

test("a list read when it's asked for is fine in either order", async () => {
    for (const server of [LIST_FIRST, NOTICES_FIRST]) {
        assert.deepEqual(
            await foundIn({
                ...listFirst(READ_WHEN_ASKED),
                "server.ts": server
            }),
            []
        )
    }
})

// However the copy is made, as long as it's made as the file loads
const COPIES = {
    "a function declared above it": `
        function made() { return { access: ACCESS } }
        const LIVE = made()`,
    "a function kept in a constant": `
        const made = () => ({ access: ACCESS })
        const LIVE = made()`,
    "an array's callback": `
        const LIVE = ["leads"].map((kind) => ({ kind, access: ACCESS }))`,
    "an object's method": `
        const kinds = { all: [], add(kind) { this.all.push([kind, ACCESS]) } }
        kinds.add("leads")
        const LIVE = kinds.all`,
    "a class's constructor": `
        class Telling { access = ACCESS }
        const LIVE = new Telling()`,
    "an async function": `
        const LIVE = (async () => ({ access: ACCESS }))()`,
    "a getter that's spread": `
        const ASKED = { get access() { return ACCESS } }
        const LIVE = { ...ASKED }`
}
for (const [how, code] of Object.entries(COPIES)) {
    test(`a copy made by ${how} is found`, async () => {
        const early = await foundIn(
            listFirst(`${code}\nexport function tell() { return LIVE }`)
        )
        assert.equal(early.length, 1)
        assert.match(early[0], /notices\.ts reads ACCESS .* sets it/)
    })
}

test("a copy made for another file names the file that asked for it", async () => {
    const early = await foundIn({
        ...listFirst(`export function tell() { return ACCESS }`),
        "login.ts": `
            import { tell } from "./notices"
            const LIVE = tell()
            export function logIn() { return LIVE }
        `
    })
    assert.equal(early.length, 1)
    assert.match(
        early[0],
        /notices\.ts, called by \S*source\/login\.ts, reads ACCESS/
    )
})

test("a copy in a part the server only loads later is found", async () => {
    const early = await foundIn({
        ...listFirst(COPIED),
        "server.ts": `
            export default { fetch: () => import("./later") }
        `,
        "later.ts": LIST_FIRST
    })
    assert.equal(early.length, 1)
    assert.match(early[0], /notices\.ts reads ACCESS .* sets it/)
})

test("a part that can't load by itself hides nothing in the others", async (context) => {
    const warned = context.mock.method(console, "warn", () => {})
    const early = await foundIn({
        ...listFirst(COPIED),
        "server.ts": `
            export default {
                fetch: () => [import("./browser"), import("./later")]
            }
        `,
        "browser.ts": "export const width = window.innerWidth",
        "later.ts": LIST_FIRST
    })
    assert.equal(early.length, 1)
    assert.match(early[0], /notices\.ts reads ACCESS .* sets it/)
    assert.equal(warned.mock.callCount(), 1)
    assert.match(
        warned.mock.calls[0].arguments[0],
        /browser-\S+\.js doesn't load by itself.*window is not defined/
    )
})

test("the file named is the one that sets that value, not one numbered like it", async () => {
    // The bundler numbers the second ACCESS it meets: ACCESS$1
    const early = await foundIn({
        ...listFirst(COPIED),
        "server.ts": `
            import { other } from "./other"
            import { ACCESS, LOGINS } from "./list"
            import { tell } from "./notices"
            export default { fetch: () => [other, ACCESS, LOGINS, tell()] }
        `,
        "other.ts": `
            const ACCESS = { team: ["grace"] }
            export const other = () => ACCESS
        `
    })
    assert.equal(early.length, 1)
    assert.match(
        early[0],
        /notices\.ts reads ACCESS .*source\/list\.ts sets it/
    )
})

test("what isn't read as the files load is left alone", async () => {
    const early = await foundIn(
        listFirst(
            `
            import { APP_KINDS } from "./app"
            function show(kind: string, value: string, access: object = ACCESS) {
                if (kind === "team") {
                    return ACCESS.team.includes(value)
                } else if (kind === "") {
                    throw new Error("One of " + ACCESS.team.join())
                }
                return [value, access]
            }
            const SHOWN = show("text", "hello", {})
            const KINDS = APP_KINDS.map((kind) => ({ kind, access: ACCESS }))
            const LAZY = new Map([["a", 1]]).keys().map((kind) => [kind, ACCESS])
            const later = async () => { await null; return ACCESS }
            const LATER = later()
            export function tell() {
                return [SHOWN, KINDS, LAZY, LATER, show("team", "ada")]
            }
            `,
            { "app.ts": "export const APP_KINDS: string[] = []" }
        )
    )
    assert.deepEqual(early, [])
})

test("an enum, a namespace and a name another file has too are left alone", async () => {
    const early = await foundIn(
        listFirst(
            `
            enum One { a = 1 }
            enum Level { read = 1, write = read * 2 }
            enum Level { all = 3 }
            namespace Words { export const first = "a"; export const both = [first] }
            namespace Words { export const second = "b" }
            const Kind = class { static { const team = ["a"]; for (const each of team) console.log(each) } }
            const Named = class team { static first = "a"; static both = [team.first] }
            export function tell() { return [ACCESS, One, Level, Words, Kind, Named] }
            `,
            {
                "list.ts": `
                    import { logIn } from "./login"
                    export const team = ["ada"]
                    export const ACCESS = { team }
                    export const LOGINS = { logIn }
                `
            }
        )
    )
    assert.deepEqual(early, [])
})

test("a var that adds to itself, or is set twice, is left alone", async () => {
    const early = await foundIn({
        "server.ts": `import { all } from "./old.js"\nexport default { fetch: () => all() }`,
        "old.js": `
            var Kinds = Kinds || {}
            var first = "a"
            var first = "b"
            export function all() { return [Kinds, first] }
        `
    })
    assert.deepEqual(early, [])
})

test("a server that doesn't load for another reason isn't called fine", async () => {
    await assert.rejects(
        foundIn({
            "server.ts": `throw new Error("no kinds"); export default {}`
        }),
        /The built server doesn't load.*no kinds/
    )
    await assert.rejects(
        foundIn({ "server.ts": "process.exit(0); export default {}" }),
        /The built server stopped as it loaded/
    )
})
