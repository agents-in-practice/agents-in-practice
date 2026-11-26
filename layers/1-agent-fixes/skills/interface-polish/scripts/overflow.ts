// bun overflow.ts <url> [WIDTHxHEIGHT ...]
// At each size, reports whether the page scrolls sideways and which elements the right edge cuts: partly inside the
// viewport and partly past it, outside any container meant to scroll sideways. An element wholly off screen (a closed
// side menu) is not reported. Exits 1 when anything is found.
import { launch } from "./page.ts";

const [url, ...sizes] = process.argv.slice(2);
if (!url) throw new Error("usage: bun overflow.ts <url> [WIDTHxHEIGHT ...]");
let found = 0;
for (const size of sizes.length ? sizes : ["1920x1080", "1280x800", "390x844", "320x640"]) {
  const [width, height] = size.split("x").map(Number);
  const { page, close } = await launch({ width, height, mobile: width! <= 480 });
  await page.goto(url, { waitUntil: "networkidle" });
  const r = await page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const scrollsAside = (e: Element) => {
      const s = getComputedStyle(e).overflowX;
      return (s === "auto" || s === "scroll") && e.scrollWidth > e.clientWidth;
    };
    const inScroller = (e: Element) => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement)
        if (scrollsAside(p)) return true;
      return false;
    };
    const cut = (e: Element) => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && b.left < W - 1 && b.right > W + 1;
    };
    const name = (e: Element) =>
      e.tagName.toLowerCase() +
      (e.id ? `#${e.id}` : "") +
      [...e.classList].map((c) => `.${c}`).join("");
    const cuts = [...document.querySelectorAll("body *")]
      .filter((e) => cut(e) && !inScroller(e) && !(e.parentElement && cut(e.parentElement)))
      .map(
        (e) =>
          `${name(e)} right=${Math.round(e.getBoundingClientRect().right)} width=${Math.round(e.getBoundingClientRect().width)}`,
      );
    return { sideways: document.scrollingElement!.scrollWidth - W, cuts };
  });
  await close();
  const bad = r.sideways > 0 || r.cuts.length > 0;
  if (bad) found++;
  console.log(
    `${bad ? "FAIL" : "PASS"} ${size}: page scrolls sideways by ${r.sideways}px, ${r.cuts.length} cut`,
  );
  for (const c of r.cuts) console.log(`  ${c}`);
}
process.exit(found ? 1 : 0);
