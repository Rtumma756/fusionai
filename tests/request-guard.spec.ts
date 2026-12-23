/**
 * FusionAI request guards (Dec 20, 2026 slice): same-origin checks,
 * bounded JSON bodies, chat-history token budget, security headers,
 * honest fair-use copy. Runs against a local production build like
 * the rest of the suite; no real keys, no provider spend — every
 * refused request must be refused before any model call.
 */
import { test, expect } from "@playwright/test";
import {
  BODY_LIMITS,
  MAX_HISTORY_CHARS,
  checkSameOrigin,
  readJsonBody,
  trimHistoryToCharBudget,
} from "../lib/request-guard";

/* Unique IP per call in this file's own 10.72.<run>.<n> range —
 * the old sequential 203.0.113.x range was shared with other spec
 * files' IPs against the same reused-server limiter store. */
const runOctet = globalThis.crypto.getRandomValues(new Uint8Array(1))[0];
let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `10.72.${runOctet}.${ipCounter}`;
}

/* ---------------- pure helpers ---------------- */

test("checkSameOrigin: matching Origin passes; foreign/malformed refused; no Origin passes", () => {
  const mk = (headers: Record<string, string>) =>
    new Request("http://localhost:3000/api/chat", { method: "POST", headers });
  expect(
    checkSameOrigin(mk({ origin: "http://localhost:3000", host: "localhost:3000" })),
  ).toBeNull();
  expect(
    checkSameOrigin(
      mk({ origin: "https://evil.example", host: "fusionai.example" }),
    )?.status,
  ).toBe(403);
  expect(checkSameOrigin(mk({ origin: "not a url", host: "x" }))?.status).toBe(403);
  // Non-browser clients send no Origin: bounded by the rate limiter.
  expect(checkSameOrigin(mk({ host: "fusionai.example" }))).toBeNull();
  expect(
    checkSameOrigin(mk({ host: "fusionai.example", "sec-fetch-site": "cross-site" }))
      ?.status,
  ).toBe(403);
  expect(
    checkSameOrigin(mk({ host: "fusionai.example", "sec-fetch-site": "same-origin" })),
  ).toBeNull();
});

test("readJsonBody: oversized body refused while reading, valid body parses", async () => {
  const big = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pad: "x".repeat(10_000) }),
  });
  const refused = await readJsonBody(big, 1_000);
  expect(refused.ok).toBe(false);
  if (!refused.ok) {
    expect(refused.status).toBe(413);
    expect(refused.reason).toBe("payload_too_large");
  }
  const ok = await readJsonBody<{ a: number }>(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ a: 1 }),
    }),
    1_000,
  );
  expect(ok.ok && ok.body.a).toBe(1);
  const bad = await readJsonBody(
    new Request("http://localhost/api/chat", { method: "POST", body: "{nope" }),
    1_000,
  );
  expect(!bad.ok && bad.status).toBe(400);
});

test("trimHistoryToCharBudget: oldest turns dropped, newest always kept", () => {
  const msg = (role: string, chars: number) => ({
    role,
    parts: [{ type: "text", text: "x".repeat(chars) }],
  });
  const history = [msg("user", 20_000), msg("assistant", 20_000), msg("user", 100)];
  const trimmed = trimHistoryToCharBudget(history);
  expect(trimmed.length).toBe(2);
  expect(trimmed[trimmed.length - 1]).toBe(history[2]);
  const total = trimmed.reduce((s, m) => s + m.parts[0].text.length, 0);
  expect(total).toBeLessThanOrEqual(MAX_HISTORY_CHARS);
  // A single oversized newest message is kept (its own cap applies).
  expect(trimHistoryToCharBudget([msg("user", 99_999)]).length).toBe(1);
  // Under budget: untouched.
  expect(trimHistoryToCharBudget([msg("user", 10), msg("assistant", 10)]).length).toBe(2);
});

/* ---------------- API behaviour ---------------- */

for (const route of [
  "chat",
  "edit",
  "genie-ask",
  "genie-tts",
  "genie-live-token",
  "convert",
  "parse-pdf",
] as const) {
  test(`guard: cross-origin POST to /api/${route} is 403 before any spend`, async ({
    request,
  }) => {
    const res = await request.post(`/api/${route}`, {
      headers: {
        "x-forwarded-for": uniqueIp(),
        origin: "https://evil.example",
      },
      data: {},
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).reason).toBe("cross_origin");
  });
}

test("guard: same-origin and no-origin requests are not refused by the guard", async ({
  request,
  baseURL,
}) => {
  const same = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": uniqueIp(), origin: baseURL! },
    data: { model: "gemini-4-live" },
  });
  expect(same.status()).not.toBe(403); // 503 locally: no key
  const none = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": uniqueIp() },
    data: { model: "gemini-4-live" },
  });
  expect(none.status()).not.toBe(403);
});

for (const route of ["chat", "edit", "genie-ask", "genie-tts", "genie-live-token"] as const) {
  test(`guard: oversized JSON to /api/${route} is 413`, async ({ request }) => {
    const res = await request.post(`/api/${route}`, {
      headers: {
        "x-forwarded-for": uniqueIp(),
        "content-type": "application/json",
      },
      data: JSON.stringify({ pad: "x".repeat(BODY_LIMITS[route] + 1_000) }),
    });
    expect(res.status()).toBe(413);
    expect((await res.json()).reason).toBe("payload_too_large");
  });
}

test("guard QA: spoofed x-forwarded-host cannot bless a foreign Origin", () => {
  const req = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      host: "fusionai.example",
      "x-forwarded-host": "evil.example",
    },
  });
  expect(checkSameOrigin(req)?.status).toBe(403);
});

test("guard QA: chunked oversized body (no Content-Length) is still 413", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"pad":"' + "x".repeat(5_000)));
      controller.enqueue(new TextEncoder().encode("y".repeat(5_000) + '"}'));
      controller.close();
    },
  });
  const req = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    // @ts-expect-error duplex is required for stream bodies in Node
    duplex: "half",
  });
  const refused = await readJsonBody(req, 1_000);
  expect(!refused.ok && refused.status).toBe(413);
});

test("guard QA: JSON null body is a clean 400, never a 500", async ({ request }) => {
  for (const route of ["chat", "edit", "genie-ask"] as const) {
    const res = await request.post(`/api/${route}`, {
      headers: {
        "x-forwarded-for": uniqueIp(),
        "content-type": "application/json",
      },
      data: "null",
    });
    expect(res.status(), route).toBe(400);
  }
});

test("guard: declared-oversized multipart is 413 before parsing", async ({ request }) => {
  const res = await request.post("/api/parse-pdf", {
    headers: {
      "x-forwarded-for": uniqueIp(),
      "content-type": "multipart/form-data; boundary=x",
      "content-length": String(9_000_000),
    },
    data: "--x--",
  });
  // Playwright may recompute content-length; accept only 413 or the
  // route's own 400 for the malformed form — never a 5xx/provider call.
  expect([400, 413]).toContain(res.status());
});

/* ---------------- headers + honest copy + viewports ---------------- */

test("security headers present on landing and app", async ({ request }) => {
  for (const path of ["/", "/app", "/api/genie-live-token"]) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toContain("strict-origin");
    expect(h["permissions-policy"]).toContain("microphone=(self)");
    expect(h["permissions-policy"]).toContain("camera=()");
  }
});

test("honest fair-use copy: per-visitor allowance, no global-cap claim", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText(/Fair-use limits apply per visitor/)).toBeVisible();
  await expect(page.getByText(/can still run out/)).toBeVisible();
});

for (const vp of [
  { name: "phone 390", width: 390, height: 844 },
  { name: "tablet 768", width: 768, height: 1024 },
  { name: "desktop 1280", width: 1280, height: 800 },
]) {
  test(`${vp.name}: landing and app have zero horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const path of ["/", "/app"]) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} at ${vp.name}`).toBeLessThanOrEqual(0);
    }
  });
}
