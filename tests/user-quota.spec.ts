/**
 * Per-user quotas + audit (Dec 25, 2026 slice) — flag-off default.
 *
 * Pure-logic tests with injected env/clock/fetch (no real secrets,
 * no spend, mock Redis) plus live checks that the default flag-off
 * server is unchanged: status shape has no quota fields, spend
 * routes are not quota-refused, no unlock notice on /app.
 */
import { test, expect } from "@playwright/test";
import {
  ACCESS_COOKIE_NAME,
  checkAccessGate,
  createSessionToken,
  identifyAccessCode,
  userCodesConfig,
  verifySessionIdentity,
} from "../lib/auth-gate";
import {
  USER_DAILY_QUOTAS,
  checkUserQuota,
  getUserQuotaUsage,
  quotaConfig,
  quotaResponse,
  quotasWithinGlobalCaps,
  resetLocalQuotaStoreForTests,
} from "../lib/user-quota";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const BASE = {
  FUSIONAI_AUTH_MODE: "required",
  FUSIONAI_ACCESS_CODE: "shared-code-12345",
  FUSIONAI_SESSION_SECRET: "test-session-secret-at-least-32-chars!!",
  FUSIONAI_USER_CODES: JSON.stringify({
    alice: "alice-personal-code-1",
    bob: "bob-personal-code-222",
  }),
};
const ENFORCE = { ...BASE, FUSIONAI_QUOTA_MODE: "enforce" };
const REDIS = {
  KV_REST_API_URL: "https://mock-redis.example",
  KV_REST_API_TOKEN: "mock-token",
  RATE_LIMIT_NAMESPACE: "testquota",
};

/** In-memory mock of the Upstash REST EVAL/MGET surface we use. */
function mockRedis() {
  const store = new Map<string, number>();
  const keys: string[] = [];
  const fetchFn = (async (_url: string, init: { body: string }) => {
    const cmd = JSON.parse(init.body) as unknown[];
    let result: unknown;
    if (cmd[0] === "EVAL") {
      const key = cmd[3] as string;
      const cap = Number(cmd[4]);
      keys.push(key);
      const used = store.get(key) ?? 0;
      if (used >= cap) result = [0, 0];
      else {
        store.set(key, used + 1);
        result = [1, cap - used - 1];
      }
    } else if (cmd[0] === "MGET") {
      result = (cmd.slice(1) as string[]).map((k) =>
        store.has(k) ? String(store.get(k)) : null,
      );
    } else {
      throw new Error(`unexpected command ${String(cmd[0])}`);
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }) as unknown as typeof fetch;
  return { fetchFn, store, keys };
}

const req = (cookie?: string) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });

test.beforeEach(() => resetLocalQuotaStoreForTests());

test("quota off by default: unenforced pass, even with no identity", async () => {
  for (const env of [{}, { FUSIONAI_QUOTA_MODE: "" }, { FUSIONAI_QUOTA_MODE: "off" },
    { FUSIONAI_QUOTA_MODE: "disabled" }, { FUSIONAI_QUOTA_MODE: "false" },
    { FUSIONAI_QUOTA_MODE: "0" }, { FUSIONAI_QUOTA_MODE: " OFF " }]) {
    expect(quotaConfig(env).mode).toBe("off");
    const r = await checkUserQuota("chat", null, { env, now: NOW, logger: () => {} });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.enforced).toBe(false);
  }
});

test("unrecognised quota mode fails closed 503, never unenforced", async () => {
  for (const value of ["banana", "on", "true", "1", "required"]) {
    const env = { ...ENFORCE, FUSIONAI_QUOTA_MODE: value };
    expect(quotaConfig(env).mode, value).toBe("misconfigured");
    const r = await checkUserQuota("chat", "alice", { env, now: NOW, logger: () => {} });
    expect(r.ok, value).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(503);
      expect(r.reason).toBe("quota_not_configured");
      expect(r.message).not.toContain("FUSIONAI_");
    }
  }
});

test("enforce requires auth required+configured and valid user codes", async () => {
  const bad = [
    { FUSIONAI_QUOTA_MODE: "enforce" },
    { ...ENFORCE, FUSIONAI_AUTH_MODE: "off" },
    { ...ENFORCE, FUSIONAI_ACCESS_CODE: "short" },
    { ...ENFORCE, FUSIONAI_USER_CODES: "" },
    { ...ENFORCE, FUSIONAI_USER_CODES: "not-json" },
    { ...ENFORCE, FUSIONAI_USER_CODES: "{}" },
    { ...ENFORCE, FUSIONAI_USER_CODES: JSON.stringify({ "Bad Label!": "long-enough-code-1" }) },
    { ...ENFORCE, FUSIONAI_USER_CODES: JSON.stringify({ alice: "short" }) },
    { ...ENFORCE, FUSIONAI_USER_CODES: JSON.stringify({ alice: "same-code-123456", bob: "same-code-123456" }) },
    { ...ENFORCE, FUSIONAI_USER_CODES: JSON.stringify({ alice: BASE.FUSIONAI_ACCESS_CODE }) },
    { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 0 }) },
    { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ nope: 5 }) },
    { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 1.5 }) },
  ];
  for (const env of bad) {
    expect(quotaConfig(env).configured).toBe(false);
    const r = await checkUserQuota("chat", "alice", { env, now: NOW, logger: () => {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(503);
  }
  expect(quotaConfig(ENFORCE).configured).toBe(true);
});

test("defaults are a fair share: every per-user quota within its global cap", () => {
  expect(quotasWithinGlobalCaps()).toBe(true);
  expect(USER_DAILY_QUOTAS.chat).toBe(300);
});

test("personal code identifies the user; shared code stays shared; wrong code null", async () => {
  expect(await identifyAccessCode("alice-personal-code-1", BASE)).toEqual({ kind: "user", userId: "alice" });
  expect(await identifyAccessCode("bob-personal-code-222", BASE)).toEqual({ kind: "user", userId: "bob" });
  expect(await identifyAccessCode(BASE.FUSIONAI_ACCESS_CODE, BASE)).toEqual({ kind: "shared" });
  expect(await identifyAccessCode("wrong-code-123456", BASE)).toBeNull();
  expect(userCodesConfig({}).present).toBe(false);
});

test("v2 session carries identity; tampering or rotating that user revokes only them", async () => {
  const alice = await createSessionToken(BASE, NOW, "alice");
  const bob = await createSessionToken(BASE, NOW, "bob");
  const shared = await createSessionToken(BASE, NOW);
  expect(await verifySessionIdentity(alice, BASE, NOW)).toEqual({ authenticated: true, userId: "alice" });
  expect(await verifySessionIdentity(shared, BASE, NOW)).toEqual({ authenticated: true, userId: null });
  // Swap the label alice->bob: signature no longer matches.
  const tampered = alice.replace(".alice.", ".bob.");
  expect((await verifySessionIdentity(tampered, BASE, NOW)).authenticated).toBe(false);
  // Rotate alice's code: alice revoked, bob + shared untouched.
  const rotated = {
    ...BASE,
    FUSIONAI_USER_CODES: JSON.stringify({ alice: "alice-rotated-code-9", bob: "bob-personal-code-222" }),
  };
  expect((await verifySessionIdentity(alice, rotated, NOW)).authenticated).toBe(false);
  expect(await verifySessionIdentity(bob, rotated, NOW)).toEqual({ authenticated: true, userId: "bob" });
  expect((await verifySessionIdentity(shared, rotated, NOW)).authenticated).toBe(true);
  // Gate surfaces the identity for quota checks.
  const gate = await checkAccessGate(req(`${ACCESS_COOKIE_NAME}=${alice}`), ENFORCE, NOW);
  expect(gate).toEqual({ ok: true, mode: "required", authenticated: true, userId: "alice" });
});

test("shared session under enforce is 403 quota_identity_required", async () => {
  const r = await checkUserQuota("chat", null, { env: ENFORCE, now: NOW, logger: () => {} });
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.status).toBe(403);
    expect(r.reason).toBe("quota_identity_required");
    expect(r.message).toContain("personal code");
  }
});

test("per-instance fallback: cap enforced, refusal consumes nothing, users/buckets isolated, day rolls over", async () => {
  const env = { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 2, edit: 1 }) };
  const opts = { env, now: NOW, logger: () => {} };
  expect((await checkUserQuota("chat", "alice", opts)).ok).toBe(true);
  const second = await checkUserQuota("chat", "alice", opts);
  expect(second.ok && second.remaining).toBe(0);
  const refused = await checkUserQuota("chat", "alice", opts);
  expect(refused.ok).toBe(false);
  if (!refused.ok) {
    expect(refused.status).toBe(429);
    expect(refused.reason).toBe("user_quota_exceeded");
    expect(refused.retryAfterSeconds).toBe(12 * 3600); // to UTC midnight
    expect(refused.message).toContain("2/day");
  }
  // Refusal consumed nothing: still refused (not negative), bob unaffected, edit bucket separate.
  expect((await checkUserQuota("chat", "alice", opts)).ok).toBe(false);
  expect((await checkUserQuota("chat", "bob", opts)).ok).toBe(true);
  expect((await checkUserQuota("edit", "alice", opts)).ok).toBe(true);
  // Next UTC day: allowance resets.
  const tomorrow = NOW + 24 * 3600 * 1000;
  expect((await checkUserQuota("chat", "alice", { ...opts, now: tomorrow })).ok).toBe(true);
});

test("shared Redis counting: namespaced per-user keys, usage reads back", async () => {
  const { fetchFn, keys } = mockRedis();
  const env = { ...ENFORCE, ...REDIS, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 2 }) };
  const opts = { env, now: NOW, fetchFn, logger: () => {} };
  expect((await checkUserQuota("chat", "alice", opts)).ok).toBe(true);
  expect((await checkUserQuota("chat", "alice", opts)).ok).toBe(true);
  expect((await checkUserQuota("chat", "alice", opts)).ok).toBe(false);
  expect(keys[0]).toBe("quota:testquota:chat:user:alice:2026-12-25");
  const usage = await getUserQuotaUsage("alice", opts);
  const chat = usage?.find((u) => u.bucket === "chat");
  expect(chat).toEqual({ bucket: "chat", limit: 2, used: 2, remaining: 0 });
  const bobUsage = await getUserQuotaUsage("bob", opts);
  expect(bobUsage?.find((u) => u.bucket === "chat")?.used).toBe(0);
});

test("Redis down: fail-closed refuses quota_unavailable; fail-open counts per-instance", async () => {
  const down = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
  const closed = await checkUserQuota("chat", "alice", {
    env: { ...ENFORCE, ...REDIS, RATE_LIMIT_FAIL_CLOSED: "1" },
    now: NOW, fetchFn: down, logger: () => {},
  });
  expect(closed.ok).toBe(false);
  if (!closed.ok) {
    expect(closed.status).toBe(429);
    expect(closed.reason).toBe("quota_unavailable");
    expect(closed.message).not.toContain("used up");
  }
  // Fail-closed also when Redis simply unconfigured.
  const unconfigured = await checkUserQuota("chat", "alice", {
    env: { ...ENFORCE, RATE_LIMIT_FAIL_CLOSED: "1" }, now: NOW, logger: () => {},
  });
  expect(unconfigured.ok).toBe(false);
  const open = await checkUserQuota("chat", "alice", {
    env: { ...ENFORCE, ...REDIS }, now: NOW, fetchFn: down, logger: () => {},
  });
  expect(open.ok).toBe(true);
});

test("audit lines: decisions logged with label/bucket, never codes or IPs", async () => {
  const lines: string[] = [];
  const env = { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 1 }) };
  const opts = { env, now: NOW, logger: (l: string) => lines.push(l) };
  await checkUserQuota("chat", "alice", opts);
  await checkUserQuota("chat", "alice", opts);
  await checkUserQuota("chat", null, opts);
  expect(lines).toHaveLength(3);
  const parsed = lines.map((l) => JSON.parse(l));
  expect(parsed[0]).toMatchObject({ event: "fusionai_audit", type: "quota_allowed", userId: "alice", bucket: "chat", decision: "allowed", limit: 1, remaining: 0 });
  expect(parsed[1]).toMatchObject({ type: "quota_refused", reason: "user_quota_exceeded" });
  expect(parsed[2]).toMatchObject({ type: "quota_refused", userId: "shared", reason: "quota_identity_required" });
  for (const line of lines) {
    expect(line).not.toContain("alice-personal-code");
    expect(line).not.toContain(BASE.FUSIONAI_ACCESS_CODE);
    expect(line).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  }
});

test("quotaResponse shapes match route families", async () => {
  const env = { ...ENFORCE, FUSIONAI_USER_DAILY_QUOTA: JSON.stringify({ chat: 1 }) };
  await checkUserQuota("chat", "alice", { env, now: NOW, logger: () => {} });
  const refused = await checkUserQuota("chat", "alice", { env, now: NOW, logger: () => {} });
  expect(refused.ok).toBe(false);
  if (!refused.ok) {
    const sentence = quotaResponse(refused, "sentence");
    expect(sentence.status).toBe(429);
    expect(sentence.headers.get("Retry-After")).toBe(String(12 * 3600));
    const body = await sentence.json();
    expect(body.reason).toBe("user_quota_exceeded");
    expect(body.scope).toBe("user");
    expect(body.error).toContain("daily allowance");
    const code = await quotaResponse(refused, "code").json();
    expect(code.error).toBe("rate_limited");
    expect(code.reason).toBe("user_quota_exceeded");
  }
});

/* ---- live flag-off server (default env): zero behaviour change ---- */

test("live: /api/auth status is the pre-slice shape (no quota fields)", async ({ request }) => {
  const res = await request.get("/api/auth");
  expect(res.ok()).toBe(true);
  const body = await res.json();
  expect(body).toEqual({ mode: "off", authenticated: false, configured: true });
});

test("live: spend route is not quota/auth refused with flag off", async ({ request }) => {
  const res = await request.post("/api/chat", {
    data: { messages: [], modelId: "" },
    headers: { "x-forwarded-for": `10.74.${Math.floor(Math.random() * 200) + 1}.7` },
  });
  // Validation 400 (or limiter 429 under suite load) — never 401/403/503 quota.
  expect([400, 429]).toContain(res.status());
  const body = await res.json().catch(() => ({}));
  expect(body.reason ?? "").not.toContain("quota");
});

test("live: /app shows no unlock notice with flag off (390px)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  await expect(page.locator(".access-gate")).toHaveCount(0);
});
