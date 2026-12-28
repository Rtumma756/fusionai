/**
 * FusionAI audit fixes (Dec 21, 2026): Beta labels, safe CSP subset
 * + DENY framing + COOP, >=44px touch targets, zero horizontal
 * overflow at phone/tablet/desktop widths across landing, chat,
 * docs and the Genie panel, favicon/metadata, and bounded API
 * refusals (cross-origin / invalid JSON / wrong method — all
 * refused before any provider spend).
 */
import { test, expect, type Page } from "@playwright/test";

const WIDTHS = [390, 768, 834, 1280];

async function overflow(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
}

test("headers: CSP subset, DENY framing, COOP+CORP, no unsafe-inline theatre", async ({
  request,
}) => {
  for (const path of ["/", "/app"]) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    // Dec 28, 2026: CORP same-origin pin (peer-app pattern).
    expect(h["cross-origin-resource-policy"]).toBe("same-origin");
    const csp = h["content-security-policy"] ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'self'");
    // The subset must not pretend to be a script policy.
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    // Dec 26, 2026: full script/connect policy staged report-only.
    const ro = h["content-security-policy-report-only"] ?? "";
    expect(ro).toContain("default-src 'self'");
    expect(ro).toContain("script-src 'self'");
    expect(ro).toContain("connect-src 'self' https: wss:");
    expect(ro).toContain("object-src 'none'");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["permissions-policy"]).toContain("microphone=(self)");
  }
});

test("Beta label: title, landing badge/brand/footer, app badge", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/FusionAI \(Beta\)/);
  await expect(page.locator(".landing-badge")).toHaveText(
    "Beta · Free · No account · No card",
  );
  await expect(page.locator(".beta-tag")).toHaveText("Beta");
  await expect(page.locator(".landing-footer")).toContainText(
    "FusionAI (Beta)",
  );
  await page.goto("/app");
  await expect(page).toHaveTitle(/FusionAI \(Beta\)/);
  await expect(page.locator(".free-badge")).toHaveText(
    "Beta · Free tier · No card",
  );
});

test("favicon and metadata present", async ({ page, request }) => {
  const fav = await request.get("/favicon.svg");
  expect(fav.status()).toBe(200);
  await page.goto("/");
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1);
  const desc = await page
    .locator('meta[name="description"]')
    .getAttribute("content");
  expect(desc).toContain("Beta");
  const viewport = await page
    .locator('meta[name="viewport"]')
    .getAttribute("content");
  expect(viewport).toContain("width=device-width");
});

for (const width of WIDTHS) {
  test(`no horizontal overflow at ${width}px: landing, chat, docs, genie`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    expect(await overflow(page), `landing ${width}`).toBeLessThanOrEqual(0);

    await page.goto("/app");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    expect(await overflow(page), `app welcome ${width}`).toBeLessThanOrEqual(0);

    await page.getByRole("button", { name: "Get started" }).click();
    await expect(page.locator(".prompt-form")).toBeVisible();
    expect(await overflow(page), `chat ${width}`).toBeLessThanOrEqual(0);

    await page.getByRole("tab", { name: "Docs" }).click();
    await expect(page.locator(".docs-studio")).toBeVisible();
    expect(await overflow(page), `docs ${width}`).toBeLessThanOrEqual(0);

    await page.getByTestId("genie-button").click();
    await expect(page.getByTestId("genie-panel")).toBeVisible();
    expect(await overflow(page), `genie ${width}`).toBeLessThanOrEqual(0);
  });
}

test("touch targets >= 44px on landing and app (390px and 1280px)", async ({
  page,
}) => {
  const selectors = [
    ".landing-nav-cta",
    ".landing-cta-primary",
    ".landing-cta-secondary",
    ".landing-links a",
  ];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    for (const sel of selectors) {
      const boxes = await page.locator(sel).evaluateAll((els) =>
        els
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return r.width > 0 && style.display !== "none";
          })
          .map((el) => el.getBoundingClientRect().height),
      );
      for (const h of boxes) {
        expect(h, `${sel} at ${width}px`).toBeGreaterThanOrEqual(44);
      }
    }

    await page.goto("/app");
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await page.getByRole("button", { name: "Get started" }).click();
    const appSelectors = [
      ".mode-switcher button",
      ".home-link",
      ".prompt-form button",
      ".new-chat",
      ".example-prompt",
    ];
    for (const sel of appSelectors) {
      const boxes = await page.locator(sel).evaluateAll((els) =>
        els
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map((el) => el.getBoundingClientRect().height),
      );
      expect(boxes.length, `${sel} present at ${width}px`).toBeGreaterThan(0);
      for (const h of boxes) {
        expect(h, `${sel} at ${width}px`).toBeGreaterThanOrEqual(44);
      }
    }
    // Genie panel controls.
    await page.getByTestId("genie-button").click();
    await expect(page.getByTestId("genie-panel")).toBeVisible();
    const genieHeights = await page
      .locator(".genie-panel .btn")
      .evaluateAll((els) =>
        els
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map((el) => el.getBoundingClientRect().height),
      );
    for (const h of genieHeights) {
      expect(h, `genie btn at ${width}px`).toBeGreaterThanOrEqual(44);
    }
  }
});

test("API refusals are bounded and pre-provider: cross-origin, invalid JSON, wrong method", async ({
  request,
}) => {
  const ip = { "x-forwarded-for": "203.0.113.201" };
  const cross = await request.post("/api/chat", {
    headers: { ...ip, origin: "https://evil.example" },
    data: { messages: [] },
  });
  expect(cross.status()).toBe(403);

  const badJson = await request.post("/api/chat", {
    headers: { ...ip, "content-type": "application/json" },
    data: "{not json",
  });
  expect(badJson.status()).toBe(400);

  const wrongMethod = await request.get("/api/chat", { headers: ip });
  expect(wrongMethod.status()).toBe(405);

  const oversized = await request.post("/api/genie-live-token", {
    headers: { ...ip, "content-type": "application/json" },
    data: JSON.stringify({ pad: "x".repeat(10_000) }),
  });
  expect(oversized.status()).toBe(413);
});
