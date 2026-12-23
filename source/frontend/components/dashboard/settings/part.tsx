import { createContext, type ReactNode, useContext, useId } from "react"
import { ScreenHeader } from "../layout"

// How a part of Settings is drawn, open by itself (./screen.tsx): its name
// as the page's title, a line on what it's for, what acts on it beside
// them, and it.

/**
 * Whether the part open is the only one there is for whoever's looking, so
 * there's no list beside it and its title is the screen's.
 */
export const PartAlone = createContext(false)

/** A part of Settings: what `Section` is to a screen's (../layout.tsx). */
export function PartSection({
    title,
    note,
    actions,
    children
}: {
    title: string
    note?: ReactNode
    actions?: ReactNode
    children: ReactNode
}) {
    const alone = useContext(PartAlone)
    const id = useId()
    return (
        <section
            data-part-section
            aria-labelledby={id}
            className="flex min-w-0 flex-col gap-6"
        >
            <ScreenHeader
                level={alone ? 1 : 2}
                title={<span id={id}>{title}</span>}
                description={note}
                actions={actions}
            />
            {children}
        </section>
    )
}
