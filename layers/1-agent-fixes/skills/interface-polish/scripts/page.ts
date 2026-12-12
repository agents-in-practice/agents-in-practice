// Measurements of a live page in headless Chrome. A headless browser draws every frame itself, while a window the
// compositor does not show (another workspace, a hidden preview panel, a background tab) draws one or two per
// animation or none, so motion is only measurable here.
import { chromium, type Page } from "playwright-core";

export interface LaunchOptions {
  width?: number;
  height?: number;
  /** Directory for a video of the whole session; `close()` returns its path. */
  video?: string;
  /** Video frame rate. Playwright defaults to 25 fps when omitted. */
  fps?: number;
  /** Screenshots taken with reduced motion catch nothing mid-animation. */
  reducedMotion?: boolean;
  /** A touch phone: mobile viewport meta and touch events. */
  mobile?: boolean;
}

export async function launch(options: LaunchOptions = {}) {
  const { video: dir, fps } = options;
  if (dir && fps !== undefined && (!Number.isInteger(fps) || fps <= 0))
    throw new RangeError("Video fps must be a positive integer");
  const executablePath =
    process.env.CHROME ?? Bun.which("google-chrome-stable") ?? Bun.which("chromium");
  if (!executablePath) throw new Error("Chrome not found: set CHROME to the browser's path");
  // Playwright passes --no-sandbox unless chromiumSandbox is set.
  const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
  const size = { width: options.width ?? 1920, height: options.height ?? 1080 };
  const context = await browser.newContext({
    viewport: size,
    reducedMotion: options.reducedMotion ? "reduce" : "no-preference",
    isMobile: options.mobile ?? false,
    hasTouch: options.mobile ?? false,
    recordVideo: dir ? { dir, size, ...(fps !== undefined && { fps }) } : undefined,
  });
  const page = await context.newPage();
  return {
    browser,
    page,
    async close() {
      const video = page.video();
      await context.close();
      await browser.close();
      return video ? await video.path() : undefined;
    },
  };
}

export type Offset = number | "middle" | "end";

/**
 * The viewport top and height of `selector` at each scroll offset of `scroller` (the document when omitted). An
 * element meant to stay put shows the same numbers at every offset, the end included; `moved` is the largest
 * difference from the first offset.
 */
export async function still(
  page: Page,
  selector: string,
  {
    scroller,
    offsets = [0, 5, 40, "middle", "end"],
  }: { scroller?: string; offsets?: Offset[] } = {},
) {
  const rows = await page.evaluate(
    async ({ selector, scroller, offsets }) => {
      const box = scroller ? document.querySelector(scroller) : document.scrollingElement;
      const el = document.querySelector(selector);
      if (!box || !el) throw new Error(`not found: ${!box ? scroller : selector}`);
      const max = box.scrollHeight - box.clientHeight;
      const frame = () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const out = [];
      for (const o of offsets) {
        const y = o === "end" ? max : o === "middle" ? max / 2 : o;
        box.scrollTop = y;
        await frame();
        const r = el.getBoundingClientRect();
        out.push({ offset: Math.round(box.scrollTop), top: r.top, height: r.height });
      }
      box.scrollTop = 0;
      return out;
    },
    { selector, scroller, offsets },
  );
  const moved = Math.max(
    ...rows.map((r) =>
      Math.max(Math.abs(r.top - rows[0]!.top), Math.abs(r.height - rows[0]!.height)),
    ),
  );
  return { rows, moved };
}

/**
 * The number of lines each text node inside the elements matching `selector` occupies; `max` above 1 means a label
 * meant for one line wrapped. Lines are counted per text node because an element's own box merges the lines of a
 * nested block into one rectangle.
 */
export async function lines(page: Page, selector: string) {
  const nodes = await page.evaluate((selector) => {
    const out: { text: string; lines: number }[] = [];
    for (const root of document.querySelectorAll(selector)) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const tops: number[] = [];
        for (const r of range.getClientRects())
          if (r.width > 0 && !tops.some((t) => Math.abs(t - r.top) < 1)) tops.push(r.top);
        out.push({ text: n.textContent.trim().slice(0, 40), lines: tops.length });
      }
    }
    return out;
  }, selector);
  return { nodes, max: Math.max(0, ...nodes.map((n) => n.lines)) };
}

/**
 * Records the page box of each selector every frame while `scenario` runs, together with whether a finite animation
 * runs on the element or an ancestor. In the frame where the last of them ends, the element must stay where the
 * animation left it: a jump there is the snap at the end. `ends` counts those frames; zero means the scenario
 * animated nothing for that selector, so the result proves nothing. The limit assumes motion that eases out, as
 * interface motion does: a linear animation still moves a whole step in its last frame.
 */
export async function settle(
  page: Page,
  selectors: string[],
  scenario: () => Promise<void>,
  { tail = 800, limit = 1.5 }: { tail?: number; limit?: number } = {},
) {
  await page.evaluate((selectors) => {
    const w = window as unknown as { __settle: { frames: (number[] | null)[][]; on: boolean } };
    w.__settle = { frames: [], on: true };
    // Scroll-driven and endless animations never end, so only finite ones on the document's clock count.
    const ending = (a: Animation) =>
      a.playState === "running" &&
      a.timeline === document.timeline &&
      a.effect?.getComputedTiming().endTime !== Infinity;
    const animated = (e: Element | null) => {
      for (; e; e = e.parentElement) if (e.getAnimations().some(ending)) return 1;
      return 0;
    };
    const tick = () => {
      w.__settle.frames.push(
        selectors.map((s) => {
          const e = document.querySelector(s);
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return [r.left + scrollX, r.top + scrollY, r.width, r.height, animated(e)];
        }),
      );
      if (w.__settle.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, selectors);
  await scenario();
  await page.waitForTimeout(tail);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __settle: { frames: (number[] | null)[][]; on: boolean } };
    w.__settle.on = false;
    return w.__settle.frames;
  });
  return selectors.map((selector, k) => {
    let ends = 0;
    let worst = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1]![k];
      const b = frames[i]![k];
      if (!a || !b || !(a[4] === 1 && b[4] === 0)) continue;
      ends++;
      for (let j = 0; j < 4; j++) worst = Math.max(worst, Math.abs(b[j]! - a[j]!));
    }
    worst = Math.round(worst * 100) / 100;
    return { selector, ends, worst, ok: ends > 0 && worst <= limit };
  });
}
