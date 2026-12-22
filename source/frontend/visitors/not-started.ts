// The message in a page's place when testing mode couldn't start (exclude.ts).
// It's drawn without React, a stylesheet or anything else of the app's,
// since none of it may have loaded: the site's colors and font when they
// have, and plain ones until then.

/**
 * Why testing mode couldn't start: the browser doesn't keep the site's
 * cookie, or the server failed, couldn't be reached or never answered.
 */
export type NotStarted = "cookies-blocked" | "server-failed"

const TITLE = "Testing mode couldn't start"

// What happened, and what to do about it, for whoever was sent the link
const WORDS: Record<NotStarted, { happened: string; fix: string }> = {
    "cookies-blocked": {
        happened:
            "This browser didn't keep the site's cookie, which is how the site knows your visit is only a test.",
        fix: "Allow cookies for this site in the browser's settings, or turn off whatever blocks them, then try again. Another browser works too."
    },
    "server-failed": {
        happened:
            "The site's server couldn't be reached, or something went wrong on it, so the site doesn't know yet that your visit is only a test.",
        fix: "Check your internet connection, wait a minute, then try again. If it keeps happening, tell whoever sent you this link."
    }
}
const BLOCKED =
    "The page stays closed until testing mode starts, so your visit isn't counted as a customer's."

// The site's own tokens (styles.css), each with a color of its own for
// before they've loaded
const STYLE = `
.testing-mode {
    --page: var(--background, #ffffff);
    --text: var(--foreground, #171717);
    --quiet: var(--muted-foreground, #595959);
    --button: var(--primary, #171717);
    --button-text: var(--primary-foreground, #fafafa);
    box-sizing: border-box;
    display: grid;
    place-items: center;
    min-height: 100vh;
    min-height: 100dvh;
    margin: 0;
    padding: max(2rem, env(safe-area-inset-top)) max(1.5rem, env(safe-area-inset-right)) max(2rem, env(safe-area-inset-bottom)) max(1.5rem, env(safe-area-inset-left));
    background: var(--page);
    color: var(--text);
    font-family: var(--default-font-family, ui-sans-serif, system-ui, sans-serif);
    font-size: 1rem;
    line-height: 1.6;
}
@media (prefers-color-scheme: dark) {
    .testing-mode {
        --page: var(--background, #171717);
        --text: var(--foreground, #fafafa);
        --quiet: var(--muted-foreground, #b3b3b3);
        --button: var(--primary, #fafafa);
        --button-text: var(--primary-foreground, #171717);
    }
}
.testing-mode main { max-width: 34rem; }
.testing-mode h1 {
    margin: 0 0 1rem;
    font-size: 1.5rem;
    font-weight: 600;
    line-height: 1.25;
    text-wrap: balance;
    outline: none;
}
.testing-mode p { margin: 0 0 1rem; }
.testing-mode .quiet { color: var(--quiet); }
.testing-mode button {
    min-height: 2.75rem;
    margin-top: 0.5rem;
    padding: 0 1.25rem;
    border: 1px solid transparent; /* Drawn where the system sets the colors */
    border-radius: var(--radius, 0.5rem);
    background: var(--button);
    color: var(--button-text);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
}
.testing-mode button:hover { opacity: 0.9; }
.testing-mode button:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 3px;
}
`

/**
 * Puts the message where the page was, with a Try again button, which loads
 * the page again, its address as it was. The page must never start after
 * this: React, once it has, takes the whole document back.
 */
export async function showNotStarted(because: NotStarted) {
    // The page's script can run before its body has arrived
    if (document.readyState === "loading") {
        await new Promise((resolve) =>
            document.addEventListener("DOMContentLoaded", resolve, {
                once: true
            })
        )
    }
    const { happened, fix } = WORDS[because]
    const heading = element("h1", TITLE)
    // Read out as the message appears, with what it says under it
    heading.tabIndex = -1
    heading.setAttribute("aria-describedby", "happened fix blocked")
    const again = element("button", "Try again")
    again.type = "button"

    const main = document.createElement("main")
    main.append(
        heading,
        element("p", happened, { id: "happened" }),
        element("p", fix, { id: "fix" }),
        element("p", BLOCKED, { id: "blocked", className: "quiet" }),
        again
    )
    const body = document.createElement("body")
    body.className = "testing-mode"
    body.append(element("style", STYLE), main)

    // On the window, before the document: React listens there, and stops
    // every click on a page it hasn't started
    window.addEventListener(
        "click",
        (event) => {
            if (event.target instanceof Node && again.contains(event.target)) {
                window.location.reload()
            }
        },
        { capture: true }
    )
    document.body = body
    document.title = TITLE
    // The page couldn't be pressed (exclude.ts), and the message can
    document.documentElement.inert = false
    heading.focus()
}

function element<Name extends keyof HTMLElementTagNameMap>(
    name: Name,
    text: string,
    { id = "", className = "" } = {}
) {
    const made = document.createElement(name)
    made.textContent = text
    if (id !== "") {
        made.id = id
    }
    if (className !== "") {
        made.className = className
    }
    return made
}
