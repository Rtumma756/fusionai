/**
 * FusionAI UI/UX quality audit (DocketCA benchmark) — NOT part of the
 * regression suite. Renders every screen at 390px and 1280px against a
 * local production build, screenshots each, and reports:
 *  - page-level horizontal overflow (scrollWidth > clientWidth)
 *  - any visible element whose text is clipped (scrollWidth > clientWidth
 *    on an element with overflow hidden / nowrap / ellipsis)
 *  - every label's bounding box vs viewport (off-screen right edge)
 *
 * Run:  npm run build && (serve on $AUDIT_PORT, default 3100) then
 *       node scripts/audit-ui.mjs
 * Screenshots: /tmp/fusionai-audit/*.png
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.AUDIT_BASE ?? "http://localhost:3100";
const OUT = "/tmp/fusionai-audit";
fs.mkdirSync(OUT, { recursive: true });

const findings = [];
function note(view, issue, detail = "") {
  findings.push({ view, issue, detail });
  console.log(`  [${view}] ${issue}${detail ? " — " + detail : ""}`);
}

async function measure(page, view) {
  return page.evaluate((viewName) => {
    const vw = document.documentElement.clientWidth;
    const pageOverflow =
      document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const clipped = [];
    const offRight = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT,
    );
    let el;
    while ((el = walker.nextNode())) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      // Text clipped inside its own box (ellipsis / hidden overflow).
      const textClipped =
        el.children.length === 0 &&
        el.textContent.trim().length > 0 &&
        el.scrollWidth > el.clientWidth + 1 &&
        (cs.overflowX === "hidden" ||
          cs.textOverflow === "ellipsis" ||
          cs.whiteSpace === "nowrap");
      if (textClipped) {
        clipped.push(
          `${el.tagName.toLowerCase()}.${(el.className.baseVal ?? el.className ?? "").toString().split(" ")[0]} "${el.textContent.trim().slice(0, 40)}" scrollW=${el.scrollWidth} clientW=${el.clientWidth}`,
        );
      }
      // Element sticking out past the viewport's right edge (page-level
      // overflow is caught separately, but fixed/sticky elements can
      // hide there too).
      if (r.right > vw + 1 && !el.closest(".docs-sheet-view") && !el.closest(".table-responsive")) {
        offRight.push(
          `${el.tagName.toLowerCase()}.${(el.className.baseVal ?? el.className ?? "").toString().split(" ")[0]} right=${Math.round(r.right)} vw=${vw}`,
        );
      }
    }
    return { vw, pageOverflow, clipped: clipped.slice(0, 12), offRight: offRight.slice(0, 12) };
  }, view);
}

async function shot(page, view, name) {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

async function check(page, view, name) {
  const m = await measure(page, view);
  console.log(`\n== ${view} (${m.vw}px) pageOverflow=${m.pageOverflow}px ==`);
  if (m.pageOverflow > 0) note(view, "PAGE HORIZONTAL OVERFLOW", `${m.pageOverflow}px`);
  for (const c of m.clipped) note(view, "CLIPPED TEXT", c);
  for (const o of m.offRight) note(view, "ELEMENT PAST RIGHT EDGE", o);
  if (m.pageOverflow === 0 && m.clipped.length === 0 && m.offRight.length === 0)
    console.log("  clean");
  await shot(page, view, name);
}

const browser = await chromium.launch();

for (const [width, height, tag] of [
  [390, 844, "390"],
  [1280, 800, "1280"],
]) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  page.on("response", (res) => {
    if (res.status() >= 400) console.log(`  [HTTP ${res.status()} ${tag}] ${res.url().slice(0, 160)}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(`  [console.error ${tag}] ${msg.text().slice(0, 200)}`);
  });
  page.on("pageerror", (err) => console.log(`  [pageerror ${tag}] ${String(err).slice(0, 200)}`));

  // 1. Landing — Chat mode
  await page.goto(BASE, { waitUntil: "networkidle" });
  await check(page, `landing-chat-${tag}`, `01-landing-chat-${tag}`);

  // 2. Landing — Docs mode
  await page.locator(".mode-switcher").getByRole("tab", { name: /Docs/i }).click();
  await check(page, `landing-docs-${tag}`, `02-landing-docs-${tag}`);

  // 3. Chat started
  await page.locator(".mode-switcher").getByRole("tab", { name: /Chat/i }).click();
  await page.getByRole("button", { name: "Get started" }).click();
  await page.waitForSelector(".picker");
  await check(page, `chat-started-${tag}`, `03-chat-started-${tag}`);

  // 4. Docs started — upload step
  await page.getByRole("button", { name: /Home/ }).click();
  await page.locator(".mode-switcher").getByRole("tab", { name: /Docs/i }).click();
  await page.getByRole("button", { name: "Get started" }).click();
  await page.waitForSelector(".docs-studio");
  await check(page, `docs-upload-${tag}`, `04-docs-upload-${tag}`);

  // Upload the bundled test docx and walk all 4 carousel steps.
  const input = page.locator('input[type="file"][accept*=".docx"]');
  await input.setInputFiles("test-docs/test.docx");
  await page.waitForSelector(".docs-dropzone:has-text('test.docx')", { timeout: 30000 });
  await page.getByRole("button", { name: "Next step" }).click();
  await page.waitForSelector(".docs-sections", { timeout: 30000 });
  await page.waitForTimeout(500);
  await check(page, `docs-edit-${tag}`, `05-docs-edit-${tag}`);
  await page.getByRole("button", { name: "Next step" }).click();
  await page.waitForTimeout(400);
  await check(page, `docs-changes-${tag}`, `06-docs-changes-${tag}`);
  await page.getByRole("button", { name: "Next step" }).click();
  await page.waitForTimeout(400);
  await check(page, `docs-download-${tag}`, `07-docs-download-${tag}`);

  // 5. Genie panel open (Talk-only)
  await page.getByTestId("genie-button").click();
  await page.getByTestId("genie-panel").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(500);
  await check(page, `genie-open-${tag}`, `08-genie-open-${tag}`);

  await page.close();
  await ctx.close();
}

await browser.close();
console.log(`\n==== AUDIT DONE: ${findings.length} finding(s) ====`);
for (const f of findings) console.log(`- [${f.view}] ${f.issue} ${f.detail}`);
process.exit(0);
