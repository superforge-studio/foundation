# Designing what people see

Read `PRODUCT.md` and `DESIGN.md` first: they say who the business is, how
it sounds and how it looks, and they win over anything here. This doc is
the floor under them: the habits that make a site look like every other
generated site, and the checks every page and component passes before it's
done.

## Start from the business

- **The look is the tokens.** Draw with the theme tokens `styles.css` sets
  (`bg-primary`, `text-muted-foreground`, `rounded-md`), never raw hex
  codes or Tailwind's palette (`bg-blue-600`) in a component. A new color
  is a new token, recorded in DESIGN.md.
- **The words are the business's.** Write in the voice PRODUCT.md
  describes. Never invent testimonials, ratings, customer counts, prices,
  awards or claims. Where real content is missing, leave a plain
  placeholder and tell the owner what's needed.
- **The admin's screens are laid out by its pieces**: a screen, its
  header, its sections and the card they draw on are
  `source/frontend/components/dashboard/layout.tsx`'s, so every screen
  has one width, padding, spacing and surface (its README, "A screen's
  layout").
- **In the admin, a control in `primary` is the one chosen, or the main
  thing to do.** The one chosen of a few, in a switch, a row of chips or
  tabs, is filled or underlined in `primary`, never in `foreground` or a
  gray. What adds something is a filled `Button`, its default look, and so
  is what finishes a form (Save, Send). What only changes or opens
  something is an outline or a link. Three kinds of adding are quieter,
  each beside something filled or inside it: a second thing to add beside
  the first is an outline, one more row in a form a link, and one more
  chip a chip.
- **What's open isn't filled in `primary`**, so a list doesn't compete with
  what's open beside it. A list's open row, and the sidebar's section, is
  raised (`bg-background` with a ring), or in `bg-muted` where the list is
  on a card, which nothing raised would show on. Nor is what's only turned
  on, like Bold in an editor's toolbar, which stays gray.
- **Fonts are real.** Use the fonts DESIGN.md names, installed from
  Fontsource, never a system font (Arial, Helvetica, the device's default)
  as the display face.

## Avoid the generated look

Each of these is what an agent reaches for when nothing was decided. Use
one only when the business asked for it.

- A small label above a heading (an "eyebrow"), often uppercase or
  monospace. Let the heading stand on its own.
- A row of same-size cards, each an icon, a heading and a line, as the
  structure of the page. And never cards inside cards.
- A big number with a small label as the hero ("10,000+ happy customers").
- Section numbers (01, 02, 03) when the order means nothing.
- Gradient text. Emphasis comes from size and weight.
- Glowing colored shadows, frosted glass as decoration, or hard offset
  shadows (`4px 4px 0`) on a site that isn't deliberately brutalist.
- A thick colored bar down the left edge of a card, list item or alert.
- Monospace to look "technical" when the text isn't code or numbers.
- Emoji or symbols standing in for icons. Use one icon set (`lucide-react`
  is installed) at one size and stroke.
- A modal for something that doesn't need to interrupt.

## Check the result

Run `pnpm dev` and look at the page at a phone's width and a computer's, in
light and dark. Check all of these in the same look, then fix and look
again:

- **Contrast.** Body text at least 4.5:1 against its background, large text
  at least 3:1, in both modes. Secondary text on a colored background is
  tinted from that color, not gray.
- **Type.** Body lines 65 to 75 characters wide (`max-w-prose`). Headings
  balanced (`text-balance`) and clearly larger or heavier than the step
  below. Display text no bigger than about 6rem, letter spacing no tighter
  than -0.04em. Nothing overflows on a phone with the real copy.
- **Spacing.** Tight inside a group, generous between groups, more space
  above a heading than below it.
- **Depth.** A shadow has an offset and a soft blur.
- **Nothing jumps.** Layout shift is the first thing to design out, before
  any of the rest. What's on screen stays where it is while something
  loads, refreshes or changes: a new range, filter or tab redraws only
  the parts that change, keeping the last result in place (dimmed, with
  `aria-busy`) until the next is in, never swapping the page for a
  skeleton; a first load's skeleton is the size of what's coming; and
  room is kept for what appears later (an image's `width` and `height`, a
  badge, an error line).
- **States.** Hover, keyboard focus (a visible ring), disabled, loading,
  error and empty, wherever each can happen. A ring or a shadow isn't cut
  off by the scroll box it's in: the box leaves it room.
- **What the browser draws.** Text selection, focus rings, link underline
  offset and numbers in tables (`tabular-nums`) use the theme, not the
  browser's defaults. A dropdown is a plain `<select>`, whose arrow and the
  space on either side come from `styles.css` ("Dropdowns"): a padding class
  does nothing on it, and `[--select-space:…]` sets another space.
- **Motion.** At most one deliberate moment, easing out, and nothing moves
  under `prefers-reduced-motion`.
- **Edges.** On a phone, what sits on the screen's edge stays clear of
  the home indicator and, held sideways, the notch: a page's gutters, a
  bar or card fixed to an edge, a bottom sheet, a page's last row. The
  safe-area classes in `styles.css` ("Safe areas") do it, like
  `px-safe-4 sm:px-safe-6` for gutters and `pb-safe-6` for a page's end.
  Look at a phone's width held sideways too.
- **Touch.** What a finger uses is sized by the pointer, not the width:
  held sideways, a phone is as wide as a small computer, past `md`. A
  field's text is 16px on a touch screen (`pointer-coarse:text-base`),
  since iOS zooms the page into any field under 16px when it's tapped, and
  a button, a menu's row or a field is 40px tall (`pointer-coarse:h-10`,
  `pointer-coarse:min-h-10`). The primitives do it already; a field drawn
  by hand, like a `<select>`, says it itself.
- **Copy.** Buttons say what they do ("Book a visit", not "Submit"). Errors
  say what went wrong and how to fix it.

## Going further

For a full redesign, a design review or a polish pass, the owner can
install [Impeccable](https://impeccable.style), the design skill several of
these rules come from. It works in Claude Code, Cursor, Codex and others:

```bash
npx impeccable install
```

It asks its own questions and keeps its files in `.impeccable/`.

Several rules here are adapted, in our own words, from Impeccable by Paul
Bakaus (<https://github.com/pbakaus/impeccable>, Apache License 2.0).
