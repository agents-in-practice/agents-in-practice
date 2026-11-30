---
name: interface-polish
description: Use when building or changing a web page or app interface — a site, a shop, a dashboard, a tool page — whenever the change touches layout, scrolling, lists, dialogs, collapsible blocks, page or tab switches, or animation, and before reporting such work as done. Covers what makes a page jump, flicker, or look unfinished and how to measure it; scripts/ holds ready checks. Not for choosing a visual direction.
---

# Interface polish

What users catch on a finished page is rarely a missing feature. It is something that moved when nothing asked it to, text that blinked, an uneven edge, an empty frame, or the thing they came for below the fold. A screenshot hides most of these, so measure before calling the work done: [checks.md](checks.md) says how, and `scripts/` runs the checks. How much a page moves and how loud its emphasis is follow from its purpose and the user: a tool page hides its seams, a promo page may play.

## Nothing moves unless the user moved it

- An element meant to stay put keeps its exact position through scrolling to the very end, collapsing a block, switching items, and data arriving. A sticky element jumps when its `top` differs from where it rests or when its container has bottom padding, so a side panel that must stay put is its own scroll container, with its scrollbar at its own edge.
- Space for anything that appears or changes — a price, a counter, a badge, an error line — is reserved for its longest value, so neighbours never shift. Counters use equal-width digits, aligned right in their slot, with room for the largest number, a word that changes with the number keeps the room of its longest form, and a badge such as "+N" or a marker dot takes no room in the row. Fix shared height across tabs or steps only when the content fits without clipping; never trap a catalog grid, item list, or detail panel in a fixed-height nested scroll box just to equalize tab height (let the page scroll naturally instead), items of one kind share one structure whatever their content, and layout measured in script waits for web fonts.
- Hover, press, and selection change colour, never size or position. Actions that appear on hover take the place of what was there, such as a status or a time, instead of adding a line; a border shown on hover is there all along, transparent; and text keeps its weight on hover and selection, since weight changes its width.
- Any re-render, whether from a toggle or from data arriving in the background, changes only the nodes that changed, in place: re-rendering the region around them loses scroll position, animation, keyboard focus, and clicks: a control replaced between press and release never receives the click.

## Motion

- Content a click replaces changes at once, and the pressed control shows its new state at once, without waiting for the server or the exit animation; a write that fails rolls it back with a message. The new content fades in by opacity alone, from zero, in about 150 ms, and what leaves fades out and stops taking clicks. A transition that holds the old view on screen (View Transitions) blocks clicks on the animated area and lets an earlier update land after a later one. Rows that slide in one by one on every switch, or content that starts half transparent, read as flicker. Longer is not smoother: a stretched fade reads as lag.
- A collapsing block animates its own height from its current value; collapsing switches to the closed layout first and lets the height glide into it. A container whose content is replaced glides from the old height to the new one — never through a `min-height` on a grid, whose children stretch to fill it.
- An interrupted animation continues from its current value. Each animated property has one owner: a CSS transition and a script both moving `transform` is what snaps an element a few pixels at the end. Measure target sizes after cancelling running animations, and keep them fractional.
- What is always on screen renders in its final state on the first frame; an entrance plays once per page load and an exit mirrors it; background updates and reduced motion get no animation. Repair a defective animation rather than delete one the user liked.

## Edges and fades

- A fade means "there is more here", so it belongs only on an edge of a scrolling area with content beyond it: the top once scrolled, the bottom while more remains, none when the area does not scroll. Where no scrollbar shows (a dialog, a phone), the fade carries a short label such as "more below ↓". The area's main action is pinned outside it.
- Text cut short ends on a whole line with an ellipsis, not a fade, and only text that cannot fit at its maximum length is cut. No edge slices through digits or letters, and an area built for one line stays one line at the longest value. No window or container edge halves a block without a sign that more follows.
- Shadows, glows, and blur reach zero before the edge that clips them; under `drop-shadow`, a faint haze in an image turns into a visible box.
- Text and controls over bright or moving backgrounds get a solid backing, scrim, or contrasting outline, not a blend-mode inversion. Decoration fades near text and under overlaid navigation, but never clips what the user's own action produced.

## Layout

- What the page exists for is on the first screen at the user's window size. Gutters between columns equal the outer ones, and lines that should meet take one shared value. An item centred in a bar stays centred with the longest content on either side (a symmetric grid).
- Everything in a row sits at its level: text of different sizes shares a baseline, icons centre on their line, and a status on the right is level with the line it belongs to. Neighbouring blocks are separated by space, not only a line, and a hover or selection background is inset from the edges and rounded, so two highlighted neighbours never merge into one.
- A column whose list can grow (many repositories) does not grow with it: the list scrolls inside, and the parts used often are pinned and always visible. A pinned group shown only in some views is placed so its appearance does not shift the other. When a row runs out of room, shorten what overflows it (a short label, an icon with a tooltip) rather than moving a familiar control out of it.
- Sibling cards carry comparable content with their actions on one bottom line; an outlier is reflowed rather than the others stretched; columns side by side end level, and no empty band or empty frame is left.
- Nothing overflows sideways down to 320 px; a command, code, or address never wraps mid-token; decoration never covers text. An image's frame has the image's proportions, and a hover zoom stays inside its container's padding.

## Content

- Each fact appears once, an image too; a sticky copy appears only after the original has left the screen. In a long name, the part that tells items apart comes first and the rest is smaller and truncated first. An address shows its meaning: a known host as its icon, then the parsed parts (owner/repository, kind, number), not a string cut with an ellipsis. Filters list only options that have items, plus the active one.
- A list has a visible order and a control to change it, and new and changed items are easy to find (for example, recently changed first). Items that ask a different kind of work from the user get their own section, and finished ones leave the working lists for an archive with a one-line outcome. A long page links to its sections.
- Every state shows its actions or one status line, and the actions cover every outcome the user needs: lacking one, the user picks the nearest, sometimes irreversible, one. A mark with no consequence (for later, a star) is a toggle beside the item's title, not a button among the decisions. An item that cannot be read is listed with its reason and does not break the page. While loading, show the last known value; say "unavailable" only after a real failure; remove text that offers an action not possible now.
- Show the answer the user came for — the difference between two options, not a table to compare by eye — and drop numbers that answer no question and filler made to plug a gap in a grid.
- The most prominent element of a block is what people click, so make it the action; everything clickable has a visible hover in one shared style. An icon is recognisable at its displayed size and distinct from its neighbours, and the chosen font's digits are not confused with one another.

## Emphasis (utility and tool UI)

- The selection is unmistakable at a glance — first by contrast with dimmed neighbours, decoration only after. On utility and tool pages, body text is a soft grey and only headings and the selection are bright; on a dark background, weight 700 reads brighter than 600 (expressive brand and promo pages keep their own palette while maintaining clear selection contrast).
- One muted accent marks what is interactive or new and shares no hue with data or status colours. Status colours carry meaning only; a warning is a coloured heading, not a coloured card. Frames go around what is clicked or edited; reference text is set apart by hairlines.
- Hover and "you are here" are different signals, and a hover colour is picked against the element's local background. An indicator such as a tab underline aligns to the label itself, not to badges or reserved space beside it.
