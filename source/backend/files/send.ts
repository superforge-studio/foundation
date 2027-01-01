import { AsyncLocalStorage } from "node:async_hooks"
import type { Context } from "hono"
import type {
    ByteRange,
    Opened,
    OpenFailure,
    PresignFailure,
    PresignGetOptions
} from "@/database/storage"
import { attachment } from "@/database/storage/bucket"
import { MINUTE } from "@/utilities/primitives/durations"
import { failure } from "../failures"

// Handing a file to a browser: straight from the bucket on a link that
// works for five minutes, so the server never holds it and the bucket's
// egress is free, or, in a dev server, whose folder can't sign a link,
// streamed by the server itself, a range at a time. When the app's own
// MCP calls a download route in-process (`asMcpFileRead`), the server
// returns supported file contents directly without presigning a link.

/** How long a download's or a preview's link works. */
const DOWNLOAD_LINK_SECONDS = (5 * MINUTE) / 1000

/** The largest file the MCP reads directly into memory: 5 MB. */
export const LARGEST_MCP_FILE = 5 * 1024 * 1024

// Unspoofable in-process flag: only the app's own MCP sets this around its
// API call, so external HTTP callers still get the bucket's redirect.
const mcp_file_read = new AsyncLocalStorage<boolean>()

/** Runs an in-process MCP API call so `sendFile` returns supported contents directly. */
export function asMcpFileRead<Result>(run: () => Result): Result {
    return mcp_file_read.run(true, run)
}

export type McpMediaKind = "text" | "image"

// Image types MCP clients display directly as image content blocks
const MCP_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp"
])

// Application text formats beyond `text/*`, `*+json` and `*+xml`
const MCP_TEXT_TYPES = new Set([
    "application/json",
    "application/xml",
    "application/javascript",
    "application/yaml",
    "application/x-yaml",
    "application/x-ndjson",
    "application/csv",
    "application/sql"
])

/** The lowercase base MIME type of a `Content-Type` header, without parameters. */
export function mediaTypeOf(content_type: string | null | undefined): string {
    return (content_type ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
}

/**
 * How the MCP returns a response of `content_type`, or null when the
 * format isn't supported for direct reading over MCP.
 */
export function mcpMediaKind(
    content_type: string | null | undefined
): McpMediaKind | null {
    const mime = mediaTypeOf(content_type)
    if (mime === "") {
        return null
    } else if (MCP_IMAGE_TYPES.has(mime)) {
        return "image"
    } else if (
        mime.startsWith("text/") ||
        mime.endsWith("+json") ||
        mime.endsWith("+xml") ||
        MCP_TEXT_TYPES.has(mime)
    ) {
        return "text"
    } else {
        return null
    }
}

/** Plain explanation when an MCP call asks to read an unsupported file format. */
export function unsupportedFormatMessage(
    content_type: string | null | undefined
): string {
    const mime = mediaTypeOf(content_type)
    const shown = mime === "" ? "This format" : `Files of type ${mime}`
    return `${shown} can't be read directly here. Supported formats are text files (plain text, JSON, CSV, XML, SVG, YAML) and PNG, JPEG, GIF or WebP images.`
}

// What a browser shows in place without running anything in it, at the
// app's own address in a dev server: everything else downloads there, and
// can't run if it's opened, so an uploaded page or SVG never runs as the
// app. From the bucket, a file is on the bucket's own address anyway.
const SHOWN_IN_PLACE =
    /^(image\/(png|jpeg|gif|webp|avif)|video\/|audio\/|application\/pdf|text\/plain|text\/csv)(;|$)/

/** A file to send, however it's found, with its name and type. */
export type SendableFile = {
    name: string
    content_type: string
    presignGet(
        options: PresignGetOptions
    ): AsyncOperationResult<string, PresignFailure>
    open(range?: ByteRange): AsyncOperationResult<Opened, OpenFailure>
}

/**
 * Answers with `file`: a redirect to the bucket, or the file itself from a
 * dev server, or supported bytes directly when called through the app's
 * MCP. `inline` shows it in place, for a preview; otherwise it downloads
 * under its name.
 */
export async function sendFile(
    context: Context,
    file: SendableFile,
    inline: boolean
) {
    if (mcp_file_read.getStore() === true) {
        return await sendForMcp(context, file)
    }

    const link = await file.presignGet({
        seconds: DOWNLOAD_LINK_SECONDS,
        download: inline ? undefined : file.name
    })
    if (link.ok) {
        return context.redirect(link.data, 302)
    }

    // A dev server's folder: the file itself, a range at a time
    const range = requestedRange(context.req.header("range"))
    if (range === "unsatisfiable") {
        return context.body(null, 416, { "Accept-Ranges": "bytes" })
    }
    const opened = await file.open(range)
    if (!opened.ok && opened.error === "unsatisfiable") {
        return context.body(null, 416, { "Accept-Ranges": "bytes" })
    } else if (!opened.ok) {
        console.error("A file's row is here but its bytes aren't", {
            name: file.name,
            content_type: file.content_type
        })
        return failure(
            context,
            404,
            "no-bytes",
            "This file's bytes are missing"
        )
    }
    const { body, size, start, end, partial } = opened.data
    const in_place = inline && SHOWN_IN_PLACE.test(file.content_type)
    const headers: Record<string, string> = {
        "Content-Type": file.content_type,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": in_place
            ? attachment(file.name).replace(/^attachment/, "inline")
            : attachment(file.name)
    }
    if (!in_place) {
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
    }
    if (partial) {
        headers["Content-Range"] = `bytes ${start}-${end}/${size}`
        return context.body(body, 206, headers)
    } else {
        return context.body(body, 200, headers)
    }
}

// Streams supported files directly for an in-process MCP read, never
// presigning a storage link and refusing unsupported or oversized files
// before reading them into memory.
async function sendForMcp(context: Context, file: SendableFile) {
    if (mcpMediaKind(file.content_type) === null) {
        return failure(
            context,
            415,
            "unsupported-format",
            unsupportedFormatMessage(file.content_type)
        )
    }
    const opened = await file.open()
    if (!opened.ok) {
        console.error("A file's row is here but its bytes aren't", {
            name: file.name,
            content_type: file.content_type
        })
        return failure(
            context,
            404,
            "no-bytes",
            "This file's bytes are missing"
        )
    }
    const { body, size } = opened.data
    if (size > LARGEST_MCP_FILE) {
        await body.cancel()
        return failure(
            context,
            413,
            "too-large",
            "This file is too large to read directly here (at most 5 MB)"
        )
    } else {
        return context.body(body, 200, {
            "Content-Type": file.content_type,
            "Content-Length": String(size),
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": attachment(file.name)
        })
    }
}

/**
 * The bytes a Range header asks for: `bytes=0-1023`, or `bytes=1024-` to
 * the end. Anything else, like several ranges or the last bytes alone
 * (`bytes=-500`), is answered whole, which HTTP allows.
 */
export function requestedRange(
    header: string | undefined
): ByteRange | "unsatisfiable" | undefined {
    const found = header?.trim().match(/^bytes=(\d+)-(\d*)$/)
    if (found === undefined || found === null) {
        return undefined
    }
    const start = Number(found[1])
    if (found[2] === "") {
        return { start }
    }
    const end = Number(found[2])
    if (end < start) {
        return "unsatisfiable"
    } else {
        return { start, end }
    }
}
