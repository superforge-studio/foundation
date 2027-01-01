import tailwindcss from "@tailwindcss/vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { holdLocalDatabase } from "./source/database/local/hold.ts"
import { refuseBuild } from "./workbench/scripts/local-limit.ts"

// Which build this is (source/utilities/build.ts), made once for the whole
// build: Start builds the browser's code and the server's apart, reading
// this file again for each, and the server tells pages which build it is,
// so the two must agree. A dev server makes one each time it starts
process.env.APP_BUILD ??= Date.now().toString(36)

// The server runs in Node, in the dev server and in a build alike
// (source/node.ts)
export default defineConfig({
    resolve: { tsconfigPaths: true },
    // A new value for every build (source/utilities/build.ts)
    define: { __BUILD__: JSON.stringify(process.env.APP_BUILD) },
    // Start builds into subfolders of this (output/client, output/server).
    build: { outDir: "output" },
    // The prerender (below) fetches every page from a Vite preview server
    // it starts with this config, in the build's own process. On
    // localhost, that server listens on ::1 alone, while fetch gives ::1
    // 250 ms and then tries 127.0.0.1, where nothing listens. So when
    // rendering other pages holds the event loop longer, the build fails
    // with `fetch failed` (ETIMEDOUT ::1, ECONNREFUSED 127.0.0.1). An
    // address leaves nothing to race. Nothing else uses Vite's preview:
    // `pnpm preview` runs source/node.ts.
    preview: { host: "127.0.0.1" },
    plugins: [
        // Only on a Mac or Windows, never where Railway or GitHub builds
        refuseBuild(),
        tailwindcss(),
        tanstackStart({
            srcDirectory: "source",
            // The website lives in source/frontend; source/server.ts (the
            // server's entry) stays at the top, next to backend/ and
            // database/.
            router: {
                entry: "frontend/router",
                routesDirectory: "frontend/routes",
                generatedRouteTree: "frontend/routeTree.gen.ts"
            },
            // Every page is written out as HTML at build time, found by
            // following links from the home page, but the admin and
            // Claude's Allow page (/connect/…), which are drawn in the
            // browser for whoever's logged in. Only /api, the admin and
            // anything that isn't a page run on request (source/server.ts).
            prerender: {
                enabled: true,
                crawlLinks: true,
                filter: ({ path }) =>
                    path !== "/admin" &&
                    !path.startsWith("/admin/") &&
                    !path.startsWith("/connect/")
            },
            // And /login, whatever links to it: the email's link lands
            // there, so it's a page even once the home page doesn't link it
            pages: [{ path: "/login" }]
        }),
        viteReact(),
        // A running dev server counts as using this checkout's Postgres, so
        // its idle watch doesn't stop it under one
        // (source/database/local/hold.ts)
        holdLocalDatabase()
    ]
})
