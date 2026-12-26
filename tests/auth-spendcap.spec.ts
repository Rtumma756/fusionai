/**
 * Access-code gate + spend-cap fail-closed fix (Dec 23, 2026 slice).
 *
 * Pure-logic tests with injected env/clock (no real secrets, no
 * spend) plus live checks that the default flag-off server behaves
 * exactly as before: gate status off, no cookie set, spend routes
 * not 401, no unlock notice on /app.
 */
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  ACCESS_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  authConfig,
  checkAccessGate,
  clearCookieHeader,
  createSessionToken,
  sessionCookieHeader,
  verifyAccessCode,
  verifySessionToken,
} from "../lib/auth-gate";
import {
  DAILY_CAPS,
  RATE_LIMITS,
  checkRateLimitShared,
  rateLimitFailClosed,
} from "../lib/rate-limit";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const REQUIRED = {
  FUSIONAI_AUTH_MODE: "required",
  FUSIONAI_ACCESS_CODE: "test-access-code-123",
  FUSIONAI_SESSION_SECRET: "test-session-secret-at-least-32-chars!!",
};
/* Unique IP per call in this file's own 10.73.<run>.<n> range:
 * the per-instance limiter store persists for the worker/server
 * process, so fixed or small-range random IPs collide across
 * tests, retries and back-to-back suite runs (suite flake). */
const runOctet = globalThis.crypto.getRandomValues(new Uint8Array(1))[0];
let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `10.73.${runOctet}.${ipCounter}`;
}

const req = (cookie?: string) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });

test("gate off by default: allows with no cookie and with a garbage cookie", async () => {
  // Documented off values only: unset/empty/off/disabled/false/0
  // (trimmed, case-insensitive). Anything else non-empty is
  // misconfigured and fails closed — next test.
  for (const env of [
    {},
    { FUSIONAI_AUTH_MODE: "" },
    { FUSIONAI_AUTH_MODE: "off" },
    { FUSIONAI_AUTH_MODE: "disabled" },
    { FUSIONAI_AUTH_MODE: "false" },
    { FUSIONAI_AUTH_MODE: "0" },
    { FUSIONAI_AUTH_MODE: " OFF " },
  ]) {
    expect(authConfig(env).mode).toBe("off");
    const open = await checkAccessGate(req(), env, NOW);
    expect(open).toEqual({ ok: true, mode: "off", authenticated: false, userId: null });
    const garbage = await checkAccessGate(req(`${ACCESS_COOKIE_NAME}=junk`), env, NOW);
    expect(garbage.ok).toBe(true);
  }
});

test("gate required: no cookie is 401 access_required", async () => {
  const r = await checkAccessGate(req(), REQUIRED, NOW);
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.status).toBe(401);
    expect(r.reason).toBe("access_required");
    expect(r.message).toContain("access code");
  }
});

test("gate required but misconfigured fails closed 503 (missing/short code or secret)", async () => {
  const badEnvs = [
    { FUSIONAI_AUTH_MODE: "required" },
    { ...REQUIRED, FUSIONAI_ACCESS_CODE: "" },
    { ...REQUIRED, FUSIONAI_ACCESS_CODE: "short" },
    { ...REQUIRED, FUSIONAI_SESSION_SECRET: "" },
    { ...REQUIRED, FUSIONAI_SESSION_SECRET: "too-short-secret" },
  ];
  for (const env of badEnvs) {
    expect(authConfig(env).configured).toBe(false);
    const r = await checkAccessGate(req(), env, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(503);
      expect(r.reason).toBe("auth_not_configured");
      // Never leak which value is missing/short, or any secret.
      expect(r.message).not.toContain("FUSIONAI_");
    }
    expect(await verifyAccessCode(REQUIRED.FUSIONAI_ACCESS_CODE, env)).toBe(false);
  }
});

test("unrecognised FUSIONAI_AUTH_MODE fails closed 503, never fail-open", async () => {
  const token = await createSessionToken(REQUIRED, NOW);
  for (const value of ["banana", "on", "true", "1", "yes", "require"]) {
    // Even with a valid code+secret present, an unrecognised mode
    // must not run open and must not honour existing sessions.
    const env = { ...REQUIRED, FUSIONAI_AUTH_MODE: value };
    expect(authConfig(env).mode, value).toBe("misconfigured");
    expect(authConfig(env).configured, value).toBe(false);
    for (const r of [
      await checkAccessGate(req(), env, NOW),
      await checkAccessGate(req(`${ACCESS_COOKIE_NAME}=${token}`), env, NOW),
    ]) {
      expect(r.ok, value).toBe(false);
      if (!r.ok) {
        expect(r.status, value).toBe(503);
        expect(r.reason, value).toBe("auth_not_configured");
        expect(r.message, value).not.toContain("FUSIONAI_");
      }
    }
    expect(await verifyAccessCode(REQUIRED.FUSIONAI_ACCESS_CODE, env), value).toBe(false);
    expect(await verifySessionToken(token, env, NOW), value).toBe(false);
  }
});

test("code rotation revokes sessions; secret rotation too; new code re-unlocks", async () => {
  const token = await createSessionToken(REQUIRED, NOW);
  expect(await verifySessionToken(token, REQUIRED, NOW)).toBe(true);
  // The token carries neither the code nor its fingerprint.
  expect(token).not.toContain(REQUIRED.FUSIONAI_ACCESS_CODE);

  // Rotating ONLY the access code (same secret) revokes the session.
  const rotatedCode = { ...REQUIRED, FUSIONAI_ACCESS_CODE: "rotated-access-code-456" };
  expect(await verifySessionToken(token, rotatedCode, NOW)).toBe(false);
  const gate = await checkAccessGate(
    req(`${ACCESS_COOKIE_NAME}=${token}`), rotatedCode, NOW,
  );
  expect(gate.ok).toBe(false);
  if (!gate.ok) expect(gate.status).toBe(401);

  // Rotating ONLY the session secret (same code) also revokes.
  const rotatedSecret = {
    ...REQUIRED,
    FUSIONAI_SESSION_SECRET: "rotated-session-secret-at-least-32-chars",
  };
  expect(await verifySessionToken(token, rotatedSecret, NOW)).toBe(false);

  // A session minted under the rotated code works there, not under
  // the old code — rotation is a clean cut-over, not a lockout.
  const fresh = await createSessionToken(rotatedCode, NOW);
  expect(await verifySessionToken(fresh, rotatedCode, NOW)).toBe(true);
  expect(await verifySessionToken(fresh, REQUIRED, NOW)).toBe(false);
});

test("session cookie: valid unlock passes; expired, tampered, wrong-secret refused", async () => {
  const token = await createSessionToken(REQUIRED, NOW);
  expect(await verifySessionToken(token, REQUIRED, NOW)).toBe(true);
  const gate = await checkAccessGate(req(`${ACCESS_COOKIE_NAME}=${token}`), REQUIRED, NOW);
  expect(gate).toEqual({ ok: true, mode: "required", authenticated: true, userId: null });

  // Expired (past the 12h TTL).
  const later = NOW + (SESSION_TTL_SECONDS + 60) * 1000;
  expect(await verifySessionToken(token, REQUIRED, later)).toBe(false);
  expect((await checkAccessGate(req(`${ACCESS_COOKIE_NAME}=${token}`), REQUIRED, later)).ok).toBe(false);

  // Tampered signature and tampered expiry.
  const parts = token.split(".");
  const flipped = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
  expect(await verifySessionToken([...parts.slice(0, 3), flipped].join("."), REQUIRED, NOW)).toBe(false);
  const extended = ["v1", String(Number(parts[1]) + 999_999), parts[2], parts[3]].join(".");
  expect(await verifySessionToken(extended, REQUIRED, NOW)).toBe(false);

  // Signed under a different secret; malformed shapes.
  const other = { ...REQUIRED, FUSIONAI_SESSION_SECRET: "another-secret-that-is-long-enough-1234" };
  expect(await verifySessionToken(token, other, NOW)).toBe(false);
  for (const bad of ["", "junk", "v1.123", "v2.9999999999.x.y", null, undefined]) {
    expect(await verifySessionToken(bad, REQUIRED, NOW)).toBe(false);
  }
});

test("access code: exact match only; cookie attrs httpOnly/Lax/12h, Secure in prod only", async () => {
  expect(await verifyAccessCode(REQUIRED.FUSIONAI_ACCESS_CODE, REQUIRED)).toBe(true);
  expect(await verifyAccessCode("test-access-code-124", REQUIRED)).toBe(false);
  expect(await verifyAccessCode("", REQUIRED)).toBe(false);
  expect(await verifyAccessCode(12345, REQUIRED)).toBe(false);
  expect(await verifyAccessCode(REQUIRED.FUSIONAI_ACCESS_CODE, {})).toBe(false);

  const token = await createSessionToken(REQUIRED, NOW);
  const prod = sessionCookieHeader(token, { NODE_ENV: "production" });
  expect(prod).toContain(`${ACCESS_COOKIE_NAME}=${token}`);
  expect(prod).toContain("HttpOnly");
  expect(prod).toContain("SameSite=Lax");
  expect(prod).toContain("Path=/");
  expect(prod).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
  expect(prod).toContain("Secure");
  expect(sessionCookieHeader(token, { NODE_ENV: "development" })).not.toContain("Secure");
  expect(clearCookieHeader({ NODE_ENV: "production" })).toContain("Max-Age=0");
});

test("spend cap: RATE_LIMIT_FAIL_CLOSED=1 + Redis unconfigured refuses 429-global (hole fixed)", async () => {
  const ipReq = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "x-forwarded-for": uniqueIp() },
  });
  const closed = await checkRateLimitShared(ipReq, "chat", {
    env: { RATE_LIMIT_FAIL_CLOSED: "1" },
  });
  expect(closed.allowed).toBe(false);
  expect(closed.scope).toBe("global");
  expect(closed.mode).toBe("unconfigured");
  expect(closed.retryAfterSeconds).toBe(60);

  // Partial Redis config (URL without token) is still unconfigured.
  const partial = await checkRateLimitShared(ipReq, "chat", {
    env: { RATE_LIMIT_FAIL_CLOSED: "1", KV_REST_API_URL: "https://redis.example" },
  });
  expect(partial.allowed).toBe(false);
  expect(partial.scope).toBe("global");

  // Default (flag unset) keeps documented fail-open to per-instance.
  const open = await checkRateLimitShared(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "x-forwarded-for": uniqueIp() },
    }),
    "chat",
    { env: {} },
  );
  expect(open.allowed).toBe(true);
  expect(open.mode).toBe("per-instance");
});

test("spend cap: unrecognised RATE_LIMIT_FAIL_CLOSED fails closed; documented off values fail open", async () => {
  const mkReq = () =>
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "x-forwarded-for": uniqueIp() },
    });
  // "1" is the documented on value; any other non-empty value
  // (true/on/banana/typo) is treated as ON, never silently off.
  for (const value of ["1", "true", "on", "banana", "yes", "2"]) {
    expect(rateLimitFailClosed({ RATE_LIMIT_FAIL_CLOSED: value }), value).toBe(true);
    const closed = await checkRateLimitShared(mkReq(), "chat", {
      env: { RATE_LIMIT_FAIL_CLOSED: value },
    });
    expect(closed.allowed, value).toBe(false);
    expect(closed.scope, value).toBe("global");
    expect(closed.mode, value).toBe("unconfigured");
  }
  // Same for configured-but-erroring Redis.
  const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
  const closedShared = await checkRateLimitShared(mkReq(), "chat", {
    env: {
      RATE_LIMIT_FAIL_CLOSED: "banana",
      KV_REST_API_URL: "https://redis.example",
      KV_REST_API_TOKEN: "test-token",
    },
    fetchFn: boom,
  });
  expect(closedShared.allowed).toBe(false);
  expect(closedShared.scope).toBe("global");

  // Documented off values keep the fail-open-to-per-instance default.
  for (const value of ["", "off", "disabled", "false", "0", " OFF "]) {
    expect(rateLimitFailClosed({ RATE_LIMIT_FAIL_CLOSED: value }), value).toBe(false);
    const open = await checkRateLimitShared(mkReq(), "chat", {
      env: { RATE_LIMIT_FAIL_CLOSED: value },
    });
    expect(open.allowed, value).toBe(true);
    expect(open.mode, value).toBe("per-instance");
  }
  expect(rateLimitFailClosed({})).toBe(false);
});

test("auth bucket: tight per-IP limit + daily cap exist and refuse past the limit", async () => {
  expect(RATE_LIMITS.auth.limit).toBeLessThanOrEqual(5);
  expect(DAILY_CAPS.auth).toBeGreaterThan(0);
  // Worst-case shared commands stay inside the Upstash free plan.
  const dailyTotal = Object.values(DAILY_CAPS).reduce((a, b) => a + b, 0);
  expect(dailyTotal * 31).toBeLessThan(500_000);

  const bucketIp = uniqueIp();
  const mk = () =>
    new Request("http://localhost/api/auth", {
      method: "POST",
      headers: { "x-forwarded-for": bucketIp },
    });
  for (let i = 0; i < RATE_LIMITS.auth.limit; i++) {
    expect((await checkRateLimitShared(mk(), "auth", { env: {} })).allowed).toBe(true);
  }
  const refused = await checkRateLimitShared(mk(), "auth", { env: {} });
  expect(refused.allowed).toBe(false);
  expect(refused.retryAfterSeconds).toBeGreaterThan(0);
});

test("wiring: all 7 spend routes check the gate before the rate limiter", () => {
  for (const route of [
    "chat", "edit", "convert", "parse-pdf",
    "genie-ask", "genie-tts", "genie-live-token",
  ]) {
    const src = readFileSync(`app/api/${route}/route.ts`, "utf8");
    const gateAt = src.indexOf("await checkAccessGate(req)");
    const limitAt = src.indexOf("await checkRateLimitShared(req");
    expect(gateAt, route).toBeGreaterThan(-1);
    expect(limitAt, route).toBeGreaterThan(gateAt);
  }
});

/* ---------- live flag-off behaviour (default server env) ---------- */

test("live flag-off: /api/auth reports off, sets no cookie, spend route not 401", async ({ request }) => {
  const status = await request.get("/api/auth");
  expect(status.status()).toBe(200);
  const body = await status.json();
  expect(body).toEqual({ mode: "off", authenticated: false, configured: true });
  expect(JSON.stringify(body)).not.toMatch(/code|secret/i);

  const post = await request.post("/api/auth", {
    headers: { "x-forwarded-for": uniqueIp() },
    data: { code: "anything-at-all-123" },
  });
  expect(post.status()).toBe(200);
  expect((await post.json()).mode).toBe("off");
  expect(post.headers()["set-cookie"]).toBeUndefined();

  const del = await request.delete("/api/auth");
  expect(del.status()).toBe(200);
  expect(del.headers()["set-cookie"]).toContain("Max-Age=0");

  // Cross-origin unlock attempts are refused like every other route.
  const cross = await request.post("/api/auth", {
    headers: { "x-forwarded-for": uniqueIp(), origin: "https://evil.example" },
    data: { code: "x".repeat(20) },
  });
  expect(cross.status()).toBe(403);

  // Oversized auth body is capped before parsing.
  const big = await request.post("/api/auth", {
    headers: { "x-forwarded-for": uniqueIp(), "content-type": "application/json" },
    data: JSON.stringify({ code: "x".repeat(5_000) }),
  });
  expect(big.status()).toBe(413);

  // The free demo spend path is unchanged: not gated (503 = no key locally).
  const spend = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": uniqueIp() },
    data: { model: "gemini-4-live" },
  });
  expect(spend.status()).not.toBe(401);
});

test("live flag-off: /app shows no access-code notice and no overflow at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  await expect(page.getByText("Enter your access code")).toHaveCount(0);
  await expect(page.getByLabel("Access code")).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
