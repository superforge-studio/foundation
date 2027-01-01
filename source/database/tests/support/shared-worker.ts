import { afterAll, vi } from "vitest"

// Runs before each test file whose worker goes on to other files
// (vitest.config.ts, `shared`). Such a worker loads the packages once,
// which is most of what loading the app costs, and this keeps a file from
// meeting anything an earlier one left:
//
// - The app's own modules are forgotten, so the file loads them new: what
//   a module holds is never another file's, and a file's `vi.mock` stands
//   in for modules an earlier file had already loaded.
// - Whatever the file stubs (`vi.stubEnv`, `vi.stubGlobal`, fake timers) is
//   put back when it's done. So are the file's spies. A file that fails
//   as it loads never gets that far, so it's done again before the next
//   one, which would otherwise be blamed for what it found.
// - A file that leaves the worker changed any other way, a variable set
//   on `process.env` or on `globalThis`, fails, by name, rather than
//   breaking whichever file comes next.
//
// Packages are shared, so a test that needs one of those new, like DBOS or
// OpenTelemetry, which keep one of themselves per process, is listed in
// `ISOLATED` (vitest.config.ts).

vi.resetModules()
putBack()

// Reading Request initializes Node's built-in fetch dispatcher. Include
// that symbol in the snapshot, so a test replacing it still fails.
void globalThis.Request

const environment = descriptors(process.env)
const globals = descriptors(globalThis)
const directory = process.cwd()

afterAll(() => {
    putBack()

    // First imports initialize libvips, Zod, protobuf and the router.
    // Only their first definition is expected. Replacements still fail.
    const initialized = [
        "__zod_globalConfig",
        "__zod_globalRegistry",
        "goog",
        "__TSR_CACHE__"
    ]
    const left = [
        ...changed(environment, descriptors(process.env), ["VIPSHOME"]).map(
            (name) => `env ${name}`
        ),
        ...changed(globals, descriptors(globalThis), initialized).map(
            (name) => `global ${name}`
        )
    ]
    if (process.cwd() !== directory) {
        left.push("the working directory")
    }
    if (left.length > 0) {
        throw new Error(
            `This file left its worker changed for the files after it: ${left.join(", ")}. Put each back once its test is done, or stub it with vi.stubEnv or vi.stubGlobal, which are put back by themselves.`
        )
    }
})

function putBack() {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()

    // Like a new process, a file starts with no live settings and no
    // workflow bodies, even when the last one mocked their inputs.
    Reflect.deleteProperty(globalThis, "appLiveSettingValues")
    Reflect.deleteProperty(globalThis, "appWorkflowsProcess")
}

// Capture symbol keys and attributes too, without invoking getters.
function descriptors(object: object) {
    const properties = new Map<string | symbol, PropertyDescriptor>()
    for (const name of Reflect.ownKeys(object)) {
        const property = Object.getOwnPropertyDescriptor(object, name)
        if (property !== undefined) {
            properties.set(name, property)
        }
    }
    return properties
}

function changed(
    before: ReturnType<typeof descriptors>,
    after: ReturnType<typeof descriptors>,
    initialized: (string | symbol)[]
) {
    const names: string[] = []
    for (const name of new Set([...before.keys(), ...after.keys()])) {
        const previous = before.get(name)
        const current = after.get(name)
        if (previous === undefined) {
            if (!initialized.includes(name)) {
                names.push(String(name))
            }
        } else if (
            current === undefined ||
            !Object.is(previous.value, current.value) ||
            previous.get !== current.get ||
            previous.set !== current.set ||
            previous.writable !== current.writable ||
            previous.enumerable !== current.enumerable ||
            previous.configurable !== current.configurable
        ) {
            names.push(String(name))
        }
    }
    return names
}
