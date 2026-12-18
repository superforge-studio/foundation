import { Hono } from "hono"
import { expect, test } from "vitest"
import { z } from "zod"
import { described, descriptionOf, inputOf } from "../../described"
import { validated } from "../../failures"
import { schemaText } from "../schema-text"

// A route's input as list_routes shows it: one line, its shape and not
// its checks

test("an object says its fields, optional ones with ?, and a string its format", () => {
    expect(
        schemaText(
            z.object({
                id: z.uuid(),
                name: z.string().max(80).optional(),
                count: z.number().int().default(1),
                at: z.iso.datetime().nullable(),
                tags: z.array(z.enum(["a", "b"]))
            })
        )
    ).toBe(
        '{ id: uuid, name?: string, count?: number, at: date-time | null, tags: ("a" | "b")[] }'
    )
})

test("a union says each of its options, and a literal its value", () => {
    expect(
        schemaText(
            z.discriminatedUnion("channel", [
                z.strictObject({
                    channel: z.literal("email"),
                    text: z.string()
                }),
                z.object({ channel: z.literal("text"), text: z.string() })
            ])
        )
    ).toBe(
        '{ channel: "email", text: string } | { channel: "text", text: string }'
    )
})

test("a titled schema below the top is shown by its title, and a field's description after it", () => {
    const document = z
        .object({ type: z.literal("doc"), content: z.array(z.unknown()) })
        .meta({ title: "document" })
    expect(
        schemaText(
            z.object({
                body: document.optional(),
                text: z.string().describe("plain text").optional()
            })
        )
    ).toBe("{ body?: document, text?: string (plain text) }")
    expect(schemaText(document)).toBe('{ type: "doc", content: any[] }')
})

test("a recursive schema stops where it repeats, and a record says its values", () => {
    type Node = { name: string; children: Node[] }
    const node: z.ZodType<Node> = z.object({
        name: z.string(),
        get children() {
            return z.array(node)
        }
    })
    expect(schemaText(node)).toMatch(/^\{ name: string, children: .*\[\] \}$/)
    expect(schemaText(z.record(z.string(), z.number()))).toBe(
        "{ [key: string]: number }"
    )
})

test("a route's description and checked input are found on its handlers", () => {
    const app = new Hono().put(
        "/things/:id",
        described("Changes a thing."),
        validated("json", z.object({ name: z.string() })),
        (context) => context.json({ ok: true })
    )
    const handlers = app.routes.map((route) => route.handler)
    expect(handlers.map(descriptionOf)).toContain("Changes a thing.")
    expect(
        handlers.map(inputOf).find((each) => each !== undefined)?.target
    ).toBe("json")
})
