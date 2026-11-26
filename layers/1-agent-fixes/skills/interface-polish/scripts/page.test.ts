import { afterAll, beforeAll, expect, test } from "bun:test";
import { launch, lines, settle, still } from "./page.ts";

// Each fixture comes in a broken and a fixed form; a check that cannot tell them apart proves nothing.
const pages: Record<string, string> = {
  // The style holds the end state before the animation starts; the broken one ends at 100px over a style of 104px.
  // The wrapper's scroll-driven animation never ends, as a fade on a scrolling column does.
  "snap.html": `<style>@keyframes f{to{opacity:.9}}#wrap{height:300px;overflow:auto;animation:f linear both;animation-timeline:scroll(self)}</style>
    <div id="wrap"><div id="box" style="width:50px;height:50px;background:red"></div><div style="height:900px"></div></div><script>
    box.onclick = () => {
      box.style.transform = "translateY(" + (location.hash === "#fixed" ? 100 : 104) + "px)";
      box.animate([{ transform: "translateY(0)" }, { transform: "translateY(100px)" }], { duration: 300, easing: "ease-out" });
    };
  </script>`,
  // A sticky panel resting 20px lower than where it sticks jumps on the first scroll; its own scroller does not.
  "sticky.html": `<style>body{margin:0}</style><div style="padding-top:20px">
    <div id="side" style="position:sticky;top:0;height:100px;background:#ccc"></div><div style="height:3000px"></div></div>
    <script>if (location.hash === "#fixed") side.style.top = "20px";</script>`,
  // The label sits in a nested block, so the row's own box is one rectangle however many lines the label takes.
  "wrap.html": `<style>body{margin:0}#row{width:200px}</style>
    <div id="row"><div><span id="label">${"caption ".repeat(40)}</span></div></div>
    <script>if (location.hash === "#fixed") label.style.cssText = "display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";</script>`,
  "wide.html": `<meta name="viewport" content="width=device-width"><style>body{margin:0}</style>
    <div id="row" style="width:500px;height:20px;background:#ccc"></div>
    <script>if (location.hash === "#fixed") row.style.maxWidth = "100%";</script>`,
};
let server: ReturnType<typeof Bun.serve>;
let base = "";
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: (req) => {
      const html = pages[new URL(req.url).pathname.slice(1)];
      return html
        ? new Response(html, { headers: { "content-type": "text/html" } })
        : new Response("", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop());

test("settle catches the snap at the end of an animation and passes the fixed one", async () => {
  const { page, close } = await launch({ width: 400, height: 400 });
  const run = async (hash: string) => {
    await page.goto(`${base}/snap.html${hash}`);
    await page.reload();
    return (await settle(page, ["#box"], () => page.click("#box")))[0]!;
  };
  const broken = await run("");
  const fixed = await run("#fixed");
  await close();
  expect(broken.ends).toBeGreaterThan(0);
  expect(broken.worst).toBeGreaterThanOrEqual(3);
  expect(broken.ok).toBe(false);
  expect(fixed.ends).toBeGreaterThan(0);
  expect(fixed.ok).toBe(true);
});

test("still sees a sticky panel jump and a correct one stay", async () => {
  const { page, close } = await launch({ width: 400, height: 400 });
  await page.goto(`${base}/sticky.html`);
  const broken = await still(page, "#side");
  await page.goto(`${base}/sticky.html#fixed`);
  await page.reload();
  const fixed = await still(page, "#side");
  await close();
  expect(broken.moved).toBeGreaterThanOrEqual(19);
  expect(fixed.moved).toBeLessThan(0.5);
});

test("lines sees a one-line label wrap and passes the truncated one", async () => {
  const { page, close } = await launch({ width: 400, height: 400 });
  await page.goto(`${base}/wrap.html`);
  const broken = await lines(page, "#row");
  await page.goto(`${base}/wrap.html#fixed`);
  await page.reload();
  const fixed = await lines(page, "#row");
  await close();
  expect(broken.max).toBeGreaterThanOrEqual(2);
  expect(fixed.max).toBe(1);
});

test("overflow.ts names the cut element and exits 1, and passes the fixed page", async () => {
  // The fixture server answers from this process, so the script runs asynchronously.
  const run = async (hash: string) => {
    const p = Bun.spawn(
      ["bun", `${import.meta.dir}/overflow.ts`, `${base}/wide.html${hash}`, "390x844"],
      { stdout: "pipe" },
    );
    return { exitCode: await p.exited, stdout: await new Response(p.stdout).text() };
  };
  const broken = await run("");
  const fixed = await run("#fixed");
  expect(broken.exitCode).toBe(1);
  expect(broken.stdout).toContain("div#row right=500");
  expect(fixed.exitCode).toBe(0);
}, 30_000);
