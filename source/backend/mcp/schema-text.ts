import { z } from "zod"

// A route's input as list_routes shows it (./index.ts): a zod schema in
// one line of TypeScript-like text, compact enough to read many of, like
// `{ channel: "email", reply_to?: uuid, subject?: string } | { … }`. It's
// read from the schema's JSON Schema, as zod makes it for what's sent (its
// input, so a field with a default is optional), so it says the shape and
// leaves out the checks a 400 names, like lengths and patterns.
//
// - A string with a format says the format: `uuid`, `email`, `date-time`.
// - A schema with a title, below the top, is shown by its title alone,
//   which is how a large or recursive one, like a document, stays short:
//   `body: z.object(…).meta({ title: "document, utilities/…" })`.
// - A field's description follows it in parentheses:
//   `z.string().describe("plain text, a blank line between paragraphs")`.
// - Anything deeper than a few levels, or a schema JSON can't say, like a
//   date object, reads `…` or `any`.

// How deep it goes before it says `…`
const DEEPEST = 5

type Json = Record<string, unknown>

/** `schema`'s input in one line, as list_routes shows it. */
export function schemaText(schema: z.ZodType) {
    let json: Json
    try {
        json = z.toJSONSchema(schema, {
            io: "input",
            unrepresentable: "any",
            cycles: "ref",
            reused: "inline"
        })
    } catch {
        return "any"
    }
    const definitions = isJson(json.$defs) ? json.$defs : {}
    return shown(json, { definitions, depth: 0, seen: [] })
}

type Reading = { definitions: Json; depth: number; seen: string[] }

function shown(node: unknown, reading: Reading): string {
    if (!isJson(node)) {
        return "any"
    }
    const { definitions, depth, seen } = reading
    if (depth > DEEPEST) {
        return "…"
    }
    if (depth > 0 && typeof node.title === "string") {
        return node.title
    }
    const deeper = { definitions, depth: depth + 1, seen }
    if (typeof node.$ref === "string") {
        const name = node.$ref.split("/").at(-1) ?? ""
        const found = definitions[name]
        return seen.includes(name) || found === undefined
            ? "…"
            : shown(found, { ...reading, seen: [...seen, name] })
    }
    if ("const" in node) {
        return JSON.stringify(node.const)
    }
    if (Array.isArray(node.enum)) {
        return node.enum.map((each) => JSON.stringify(each)).join(" | ")
    }
    for (const key of ["oneOf", "anyOf"] as const) {
        const options = node[key]
        if (Array.isArray(options)) {
            return options.map((each) => shown(each, reading)).join(" | ")
        }
    }
    if (Array.isArray(node.allOf)) {
        return node.allOf.map((each) => shown(each, reading)).join(" & ")
    }
    if (Array.isArray(node.type)) {
        return node.type
            .map((type) => shown({ ...node, type }, reading))
            .join(" | ")
    }
    if (node.type === "string") {
        return typeof node.format === "string" ? node.format : "string"
    } else if (node.type === "integer" || node.type === "number") {
        return "number"
    } else if (node.type === "boolean" || node.type === "null") {
        return node.type
    } else if (node.type === "array") {
        const items = shown(node.items, deeper)
        return several(node.items) ? `(${items})[]` : `${items}[]`
    } else if (node.type === "object") {
        return objectText(node, deeper)
    }
    return "any"
}

function objectText(node: Json, deeper: Reading) {
    const properties = isJson(node.properties) ? node.properties : {}
    const required = Array.isArray(node.required) ? node.required : []
    const fields = Object.entries(properties).map(([name, value]) => {
        const optional = required.includes(name) ? "" : "?"
        const note =
            isJson(value) &&
            typeof value.description === "string" &&
            typeof value.title !== "string"
                ? ` (${value.description})`
                : ""
        return `${name}${optional}: ${shown(value, deeper)}${note}`
    })
    if (fields.length > 0) {
        return `{ ${fields.join(", ")} }`
    } else if (isJson(node.additionalProperties)) {
        return `{ [key: string]: ${shown(node.additionalProperties, deeper)} }`
    } else {
        return "{}"
    }
}

// Whether a schema reads as several, `a | b`, which an array's brackets
// need parentheses around
function several(node: unknown) {
    return (
        isJson(node) &&
        typeof node.title !== "string" &&
        (Array.isArray(node.oneOf) ||
            Array.isArray(node.anyOf) ||
            Array.isArray(node.allOf) ||
            Array.isArray(node.type) ||
            (Array.isArray(node.enum) && node.enum.length > 1))
    )
}

function isJson(value: unknown): value is Json {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}
