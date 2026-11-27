---
name: concept-diagram
description: Use when your answer to the user explains how something is built or works — a database schema of three or more tables, a request or data flow through three or more components, or a physical mechanism — or when the user asks to draw, sketch, or diagram such a thing. Draws an interactive HTML/SVG concept diagram in dark line art in addition to the prose, unless the user asked for chat only. Not for a subagent's findings, which it reports as text to the agent that started it, where that agent decides on the diagram; for a subagent whose brief asks it to draw the diagram, yes.
---

# Concept diagram

A concept diagram shows how a thing is put together and how its parts act on each other, so the reader understands it faster than from prose. It is drawn as dark line art: thin light outlines on near-black, one accent for the part the explanation is about, labels written on the drawing, and interaction that shows relations instead of a legend.

Start from [template.html](template.html): copy it next to the task's output (not into a repository unless asked), replace the example inside the `<svg>`, and fill the side panel. The template fixes the behaviour — halftone and hatch patterns, arrow markers, hover and focus that light up a part with everything related to it, steps that play by themselves once the drawing rises in, with a packet travelling each hop, and an exploded view for assemblies — and its dark line-art look (keep it as designed unless the user asks for another theme; do not restyle through `gemini-frontend-design`); and its comment lists the attributes the script reads. Draw the parts by hand in SVG; spend the effort on getting the structure right.

## Drawing

- **Outlines, not fills.** Parts are strokes over empty or background-coloured faces (`class="fill"` only to hide what is behind). Shade volume with the halftone (`shade`) and mark section cuts with the hatch (`cut`). No coloured boxes, no gradients, no shadows.
- **One accent.** Give `accent` to the one part the explanation is about, or to none; everything else stays in the ink colour.
- **Labels on the drawing.** Name every part on it or beside it; a part too small for its name gets a callout — a dot on the part, a thin leader, the name off to the side. Never a colour legend or a numbered key.
- **Relations are links.** Every relation the reader needs is a `link` between two parts (dashed `async` for queues, events, and anything that does not wait), and its label says what passes along it. The links are also what hover lights up, so a missing link is a missing explanation.
- **Every diagram is animated through steps.** A flow gets one step per hop with `data-flow` naming the hops the packet travels; a mechanism gets one step per state (key out, key in, plug turned), with `data-state` CSS moving the parts; a schema gets one step per path a typical read or write takes through the tables. Each step's text says what changes and why.
- **Exploded view only for a physical assembly.** Give parts of a device or mechanism that cover each other a `data-explode` offset so the reader can pull them apart. A flow, a schema, a plan, or a comparison has nothing to pull apart: leave it out, and the button stays hidden.

Lay the drawing out by the subject's own logic:

- **Database schema:** one outlined table per entity with its columns in `mono`, primary key marked, foreign-key links drawn from the referencing column to the referenced table, junction tables between the tables they join, self-references as a loop. Note on the link what it means (one-to-many, cascade).
- **Flow or architecture:** stages left to right or top to bottom in the order a request travels, stores as cylinders, queues as open boxes, each hop a numbered link; branches (success, failure) leave the stage that decides them.
- **Mechanism:** a section view at a scale where the working parts are visible, cut surfaces hatched, moving parts shown in each state through steps, the accent on the part whose position decides the outcome.

## Before reporting

Open the file in a browser and check the console. Hover every part: the right neighbours must light up and the panel must say what the part does. Watch the autoplay run through every step with its packets, step through them by hand, try the exploded view if there is one, and narrow the window. Keep the file self-contained — no external scripts, stylesheets, fonts, or images. In chat, explain the thing in prose as usual and give the diagram's path, with a screenshot.
