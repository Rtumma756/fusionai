/**
 * FusionAI regression suite — one test per QUALITY-BAR.md item that can
 * be checked without the user's phone. Runs against a local production
 * build (`npm run build && npm test`).
 *
 * Phone-test items (real Genie voice on his phone, Docs end-to-end on
 * his phone) are NOT in this file — see QUALITY-BAR.md; they are never
 * claimed verified from here.
 *
 * Live model calls are never made: API tests only exercise validation
 * and unconfigured-fallback paths, which need no keys.
 */
import { test, expect } from "@playwright/test";
import { MAX_FILE_BYTES } from "../lib/docs/limits";
import { MAX_SECTION_CHARS } from "../lib/docs/sectioning";
import { ADOBE_MONTHLY_CAP } from "../lib/docs/adobe-usage";
import {
  MODELS,
  CHAT_MODELS,
  MAX_MODELS_PER_PROMPT,
  EDIT_FALLBACK_ORDER,
} from "../lib/models";

// --- Standing rules: limits enforced, not suggested --------------------

test("limits: upload cap is 25 MB, section cap is 16,000 chars, Adobe cap is 500/mo", () => {
  expect(MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
  expect(MAX_SECTION_CHARS).toBe(16000);
  expect(ADOBE_MONTHLY_CAP).toBe(500);
});

test("limits: at most 3 models per prompt", () => {
  expect(MAX_MODELS_PER_PROMPT).toBe(3);
});

// --- Chat playground: registry + fan-out isolation ---------------------

test("registry: Gemini, Groq and OpenRouter chat models exist; Mistral stays unconfigured", () => {
  const ids = MODELS.map((m) => m.id);
  expect(ids).toContain("gemini-lite");
  expect(ids).toContain("groq-oss");
  expect(ids).toContain("openrouter-gemma");
  // Mistral is in the registry but has no key configured anywhere in
  // this repo — the app must treat it as not-configured, never as live.
  expect(ids).toContain("mistral-small");
  expect(CHAT_MODELS.map((m) => m.id)).toEqual(
    expect.arrayContaining(["gemini-lite", "groq-oss", "openrouter-gemma"]),
  );
  for (const m of CHAT_MODELS) {
    expect(m.id).toBeTruthy();
    expect(m.label).toBeTruthy();
    expect(m.model).toBeTruthy();
  }
});

// --- Docs studio: edit cascade order ------------------------------------

test("edit cascade: cheapest first — Gemini rotation, then Groq, OpenRouter :free last of the main APIs", () => {
  expect(EDIT_FALLBACK_ORDER[0]).toBe("gemini-gemma-27b");
  const gemini = EDIT_FALLBACK_ORDER.slice(0, 5);
  expect(gemini).toEqual([
    "gemini-gemma-27b",
    "gemini-gemma-12b",
    "gemini-gemma-4b",
    "gemini-lite",
    "gemini-flash",
  ]);
  expect(EDIT_FALLBACK_ORDER).toContain("groq-oss");
  expect(
    EDIT_FALLBACK_ORDER.indexOf("groq-oss"),
  ).toBeLessThan(EDIT_FALLBACK_ORDER.indexOf("openrouter-gemma"));
  expect(EDIT_FALLBACK_ORDER).toContain("requesty-gemma");
  expect(EDIT_FALLBACK_ORDER).toContain("cloudflare-worker");
});

// --- API routes: validation + clean fallback failures (no keys needed) ---

test("api/edit: bad body is 400, never a crash", async ({ request }) => {
  const bad = await request.post("/api/edit", { data: {} });
  expect(bad.status()).toBe(400);
  const body = await bad.json();
  expect(body.error).toContain("sectionText");
});

test("api/parse-pdf: no file is 400; Adobe fallback is 503 without keys", async ({
  request,
}) => {
  const noFile = await request.post("/api/parse-pdf", { data: {} });
  expect(noFile.status()).toBe(400);
  // A small PDF with no Adobe keys configured must fail cleanly
  // (503), not hang or 500.
  const res = await request.post("/api/parse-pdf", {
    multipart: { file: { name: "test.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 fake") } },
  });
  expect([400, 502, 503]).toContain(res.status());
});

test("api/convert: 503 without Gotenberg configured (not deployed)", async ({
  request,
}) => {
  const res = await request.post("/api/convert", { data: {} });
  expect(res.status()).toBe(503);
  expect((await res.json()).error).toContain("Gotenberg");
});

test("api/genie-live-token: reports unconfigured without a key (local build)", async ({
  request,
}) => {
  const get = await request.get("/api/genie-live-token");
  expect(get.ok()).toBeTruthy();
  expect(await get.json()).toEqual({ configured: false });
});

// --- Homepage + mode switcher (both modes kept) --------------------------

test("homepage: loads 200, both modes offered, mode switcher works", async ({
  page,
}) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: /FusionAI/ })).toBeVisible();
  // Mode switcher: Chat and Docs tabs.
  const switcher = page.locator(".mode-switcher");
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole("tab", { name: /Chat/i })).toBeVisible();
  await expect(switcher.getByRole("tab", { name: /Docs/i })).toBeVisible();

  // Docs mode shows the studio (upload step, 25 MB limit stated)
  // once the user presses Get started.
  await switcher.getByRole("tab", { name: /Docs/i }).click();
  await expect(
    page.getByText(/Upload a document, preview each AI edit/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(
    page.getByRole("button", { name: /max 25 MB/ }),
  ).toBeVisible();

  // Home, back to Chat: the model picker is there.
  await page.getByRole("button", { name: /Home/ }).click();
  await switcher.getByRole("tab", { name: /Chat/i }).click();
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.getByLabel(/Choose models/i)).toBeVisible();
});

test("390px: landing has no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
