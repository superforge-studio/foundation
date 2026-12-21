// The first request sets the HttpOnly cookie. Verify it came back before
// starting the router, including any page loader or advertising script.
export async function excludePreview(
    href: string,
    mark: () => Promise<boolean>
) {
    const url = new URL(href)
    if (!url.searchParams.getAll("tracking_exclude").includes("1")) return null
    if (!(await mark()) && !(await mark())) {
        throw new Error("This browser did not keep the testing cookie")
    }
    url.searchParams.delete("tracking_exclude")
    return url.href
}
