# Checks

Measure instead of looking, and report the expected and the measured value. Install the scripts' one dependency once with `bun install` in `scripts/`; they run the system Chrome headless (`CHROME` sets another path).

## Sizes and states

- Check at the user's screen size (ask if unknown), a narrower window, each layout breakpoint, a phone down to 320 px, and a low window (500 px high): pinned groups fit and a scrolling list keeps at least one row. `bun scripts/overflow.ts <url> [WIDTHxHEIGHT …]` reports whether the page scrolls sideways and names each element the right edge cuts, at 1920, 1280, 390, and 320 px by default. `lines(page, selector)` from `scripts/page.ts` counts the lines of each text node, so a one-line label that wrapped shows as a number.
- Open every tab and state with real data and rare states through mock data. Test the extremes: the largest possible number (inspect native fields and control bounds in the shipping runtime), an unbroken run of hundreds of one letter (such as "wwww…"), many items in every list, an empty list. Keep this data as a fixture in the project's own check, so every new field gets its longest value there. Feed values on both sides of each threshold and compare element boxes; delay web fonts (route `*.woff2` with a pause) to catch a shift at load.

## Stillness and motion

- `still(page, selector, { scroller })` from `scripts/page.ts` reads an element's top and height at scroll offsets 0, 5, and 40 px, the middle, and the end; `moved` must be 0. Read the same before and after each toggle.
- A browser window the compositor does not show — on another workspace or minimised — draws one or two frames per animation, so measure motion in the headless browser from `launch()`, which draws every frame. `settle(page, selectors, scenario)` records each element's box every frame while the scenario runs and reports the largest jump in the frame where its last finite animation ends; above 1.5 px is the snap at the end, and `ends: 0` means no matching animation end was observed. Drive the scenario the way people do: wheel scrolling, the pointer resting on the element, rapid clicks, a reversal mid-animation. Compare motion for the same action across views. On return, compare first-frame detail with the view you left. Prove each check once with the defect put back.
- Reveal each hover panel without precise aim. Click content under its bare reveal zone. After a button click and pointer exit, an unpinned panel hides and its controls ignore Enter/Space. Keyboard focus or editing holds it open. When pinned it stays visible throughout outside presses and drags.
- Measure response from click to the next frame at the largest volume the product supports (median of 15 runs) and report it before the figure on current data; a list that is not instant at that volume is virtualised. Reproduce a lost click with real mouse events and a re-render between press and release, and a late server answer by holding responses while the user moves on: an answer affects only its own press.
- To show the user how it moves: in T3 Code the preview browser draws at full rate and records with its recording tool; its `visible: false` does not mean the tab draws nothing. Its agent recording runs at about 30 frames per second whatever the setting, so a 150 ms fade gets four or five frames. Outside T3, `launch({ video })` records the headless session. Add a slowed copy and a strip of frames 40 ms apart (`ffmpeg`).

## Before reporting

- After changing served code, reload bypassing the cache; changing only the `#` does not reload the page. When the user looks at the page themselves, rename changed asset files or tell them to reload bypassing the cache.
- Read computed styles when the user points to another product and when a state does not show in a screenshot, such as hover; compare values, not impressions.
- For a choice of taste, build the variants side by side on the real colours and fonts, recommend one, and let the user pick. For motion, that is a separate copy of the page with real text and dozens of variants: switch by number, slow down four times, star favourites. Every variant already meets the constraints above (content clickable at once, no lost clicks), so the chosen one moves over as is.
- Show before and after screenshots of the same view, taken with reduced motion (`launch({ reducedMotion: true })`) so nothing is caught mid-animation; keeping "before" running on a second port makes this cheap.
