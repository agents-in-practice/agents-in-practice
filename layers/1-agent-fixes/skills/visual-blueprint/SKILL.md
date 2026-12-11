---
name: visual-blueprint
description: Use when your answer to the user explains how something is built or works — a database schema of 3+ tables, a request or data flow through 3+ components, a physical mechanism, a task plan, architecture, or codebase/perf audit with 3+ parts or options, 2+ measured performance/memory comparisons, or a multi-table quantitative eval/benchmark/usage report — or when the user asks to draw, diagram, or report such a thing. Builds a Dark Blueprint HTML/SVG visual (inline in T3 via html_render and/or shareable zero-JS standalone file) in addition to 1–2 plain-language sentences in chat, unless the user asked for chat only. Not for a subagent's findings, which it reports as text to the agent that started it, where that agent decides on the visual; for a subagent whose brief asks it to build the visual, yes.
---

# Visual blueprint

## Default — Dark Blueprint

For plans, architectures, `/rethink` audits, schemas, flows, physical mechanisms and compact comparisons (including 2–13 measured changes), write a self-contained HTML/CSS drawing directly. Do not open or copy `charts-template.html`. Render the page inline in T3 with `html_render`; the same HTML works as a shareable zero-JS file.

**Start with the action.** The title, “Trap” and “Simple idea” must make sense to someone who has never seen the code. Use everyday objects and verbs: “When the first person moves to the back of a thousand-person line, move one person and leave the other 999 in place.” Keep class names, API symbols, CLI flags, ticket IDs and developer slang out of these lines. Put exact identifiers and flags in a quiet code anchor at the bottom, and measured values in proof bars after the drawing.

**Give the mechanism its own geometry.** On the macro map show only parts, order and dependencies. Group five or more items under two to four core principles with underline lens tabs. Clicking a node reveals its trap, simple idea, drawing, proof and code anchor. Draw a timeline where a barrier disappears and the finish shifts left, one shared layer projecting to many points, a grid with one cell lit, or one item arcing over a stationary queue. For schemas outline tables and link each foreign key from its column. For flows label what passes at each hop. For a physical assembly use a section view with CSS state and exploded-view toggles. A grid of disconnected text boxes cannot show any of these relationships. Keep the detailed drawing inside the zoom.

**Draw on one sheet.** Paint the matte `#141414` graph-paper background and subtle 1px grid on `html` only. Center a column at `max-width: 760px`; avoid `vh` and `dvh` so the grid continues seamlessly in the preview and at 1440px. Leave at least 45% negative space. Use crisp structural strokes, direct callouts and leaders clear of headings. Use `#ecece8` for ink, `#f2df3a` for the spotlight, `#5b9bff` for previously skipped work, `#4ade80` for wins, `#f59e0b` for trade-offs with headroom, and `#ef6452` for faults or regressions. Omit rounded card cages, colored left borders, shadows, pill badges and decorative percentage bars.

**Put the cause above the measurement.** Prefer vertical layers. Put before directly above after, with bare proportional bars sharing a left baseline and scale for the same measure. Label both with exact values and untruncated units. Explain and color every slowdown by cause. With five or more measured items, a compact top tab can put “Measurements and table” beside “Map of principles” and “Method” (localize the labels). Each bar and table row opens the same zoom as its map node.

**Keep the map still.** Lenses dim nonmatching nodes to about 0.16 opacity over `180ms ease-out`. Center the zoom over the map with `position: fixed`, `max-height: calc(100% - 24px)` and `overflow-y: auto`. Fade it in and out using opacity and visibility, delaying hidden visibility until fade-out ends. Transition from `translateY(10px) scale(0.98)` to `translateY(0) scale(1)` over 200–220ms. Use a subtle hover lift and, when direction matters, optional dashed flow. Disable motion under `@media (prefers-reduced-motion: reduce)`. Wire lenses, tabs, node jumps, close control and backdrop with native radio inputs, associated labels and `:checked ~` selectors. Keep the inputs keyboard-focusable and show focus on their controls. All clicks must work with JavaScript disabled, including in file previews. JavaScript is optional for Escape/arrow shortcuts or sorting. At widths of 620px and below, reflow map nodes into stacked HTML touch targets at least 44px tall with text at least 11px. Keep zoom drawings legible at that size.

## Multi-series quantitative reports only

Copy [charts-template.html](charts-template.html) only for a large quantitative report or dashboard that needs multiple sortable numeric tables or time-series or multi-series charts, such as daily usage and cost, model evals or a multi-author lint audit. Architectural plans, `/rethink` rollups and compact before/after comparisons use the default mode above.

Lead the Summary and each section takeaway with what happened in everyday words before any code symbols. State the decision, then give the figures it rests on, with unit, source and coverage. Classify cost rises after correctness fixes by cause: previously skipped work is cobalt (`info`), a trade-off with headroom amber (`warn`), an uncompensated regression red (`worse` or `bad`). Wins are green (`better` or `good`).

Choose one chart per question. Its inline JSON schema is beside the renderer.

- `line` plots a measure over time or against another measure. Hover a point for the crosshair and exact values.
- `bars` compares named items or groups on one baseline. Hover a bar for its value line.
- `area` shows volumes or shares over time. Hover a date to rank the series.
- `lead` shows which of two sides leads and by how much at each date.
- `hbar` fits many rows or long labels. Sort by value unless the rows have a natural order.

For linked comparisons, define each item's measures and formats once in `facts`. Give its points, bars and chart rows the same `key` and its table row a matching `data-key`. A click pins a shared reference; hovering compares other items with it. Fill keyed numeric cells from `data-fact`, and give other numeric cells a raw numeric `data-value` for sorting. Link rows to their evidence. Set the report language on `html` and escape every literal `<` in inline JSON as `\u003c`. Keep commands, raw data, exclusions and limitations in the collapsible “Data & method”. Embed images or screenshots with captions when they are evidence. Replace every placeholder and sample dataset, including the footer date and source.

## Before reporting

Open the finished file offline at 728px, 1440px and 390px. Check for console errors, overlap, clipping and external requests. At 728px every zoom must fit without internal vertical scrolling; at 390px the page must have zero horizontal overflow. Exercise lenses, tabs, zoom and dismissal with JavaScript off. In a quantitative report, hover every chart, pin across charts and tables, sort numbers and open the method. Check for leftover placeholders. Keep all assets inside the file. Give the outcome in one or two plain-language sentences in chat plus the first concrete decision or step if needed. Let the visual carry the detail.
