/**
 * Limiter refusal copy + failure logging (Dec 24, 2026 findings
 * from docs/FAIL-CLOSED-REDIS-PROOF-2026-12-24.md).
 *
 * A fail-closed refusal because Redis is unconfigured/erroring
 * must NOT reuse the daily-ceiling copy ("allowance used up, try
 * tomorrow") or Genie reason "daily_limit" — it is a temporary
 * pause. And a Redis failure must leave one structured log line
 * (bucket/namespace/error class only — never URL, token, or IP)
 * so fail-open masking and fail-closed refusals are diagnosable.
 * Mocked Redis only; no real keys, no spend.
 */
import { test, expect } from "@playwright/test";
import {
  checkRateLimitShared,
  rateLimitBody,
  rateLimitResponse,
} from "../lib/rate-limit";

const ENV = {
  KV_REST_API_URL: "https://redis.example",
  KV_REST_API_TOKEN: "test-token-secret",
  VERCEL_ENV: "preview",
};
const IP = "198.51.100.200";
const req = () =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "x-forwarded-for": IP },
  });
const boom = (async () => {
  throw new Error("connect https://redis.example with test-token-secret failed");
}) as unknown as typeof fetch;

async function sentence(result: Awaited<ReturnType<typeof checkRateLimitShared>>) {
  const res = rateLimitResponse(result);
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe(String(result.retryAfterSeconds));
  return res.json() as Promise<Record<string, unknown>>;
}

test("copy: fail-closed + Redis error is a temporary pause, not daily-limit copy", async () => {
  const logs: string[] = [];
  const r = await checkRateLimitShared(req(), "chat", {
    env: { ...ENV, RATE_LIMIT_FAIL_CLOSED: "1" },
    fetchFn: boom,
    logger: (l) => logs.push(l),
  });
  expect(r.allowed).toBe(false);
  expect(r.scope).toBe("global");
  expect(r.refusalReason).toBe("limiter_unavailable");
  const body = await sentence(r);
  expect(body.error).toContain("temporarily paused");
  expect(body.error).toContain("retry shortly");
  expect(body.error).not.toContain("used up");
  expect(body.error).not.toContain("tomorrow");
  expect(body.reason).toBe("rate_limited");
  expect(rateLimitBody(r).reason).toBe("limiter_unavailable");
  expect(rateLimitBody(r).scope).toBe("global");
});

test("copy: fail-closed + unconfigured/partial is also limiter_unavailable", async () => {
  for (const env of [
    { RATE_LIMIT_FAIL_CLOSED: "1" },
    { RATE_LIMIT_FAIL_CLOSED: "1", KV_REST_API_URL: "https://redis.example" },
  ]) {
    const logs: string[] = [];
    const r = await checkRateLimitShared(req(), "auth", {
      env,
      logger: (l) => logs.push(l),
    });
    expect(r.allowed).toBe(false);
    expect(r.mode).toBe("unconfigured");
    expect(r.refusalReason).toBe("limiter_unavailable");
    expect((await sentence(r)).error).toContain("temporarily paused");
    expect(rateLimitBody(r).reason).toBe("limiter_unavailable");
    expect(logs).toHaveLength(1);
    const log = JSON.parse(logs[0]);
    expect(log).toMatchObject({
      event: "fusionai_rate_limit_unavailable",
      bucket: "auth",
      kind: "unconfigured",
      failClosed: true,
    });
  }
});

test("copy: real daily ceiling keeps daily-limit copy and reason", async () => {
  const atCap = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: [0, 3600, "global", 0] }),
  })) as unknown as typeof fetch;
  const r = await checkRateLimitShared(req(), "chat", { env: ENV, fetchFn: atCap });
  expect(r.refusalReason).toBe("daily_limit");
  expect((await sentence(r)).error).toContain("used up");
  expect(rateLimitBody(r).reason).toBe("daily_limit");
});

test("copy: per-IP refusal keeps too-many-requests copy and reason", async () => {
  const ipFull = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: [0, 42, "ip", 0] }),
  })) as unknown as typeof fetch;
  const r = await checkRateLimitShared(req(), "chat", { env: ENV, fetchFn: ipFull });
  expect(r.scope).toBe("ip");
  expect(r.refusalReason).toBe("too_many_requests");
  expect((await sentence(r)).error).toContain("Too many requests");
  expect(rateLimitBody(r).reason).toBe("too_many_requests");
});

test("logging: Redis error logs once, structured, with no URL/token/IP/message", async () => {
  const logs: string[] = [];
  const open = await checkRateLimitShared(req(), "chat", {
    env: ENV, // fail-open default: fallback still allowed, but logged
    fetchFn: boom,
    logger: (l) => logs.push(l),
  });
  expect(open.allowed).toBe(true);
  expect(open.mode).toBe("per-instance");
  expect(logs).toHaveLength(1);
  const log = JSON.parse(logs[0]);
  expect(log).toMatchObject({
    event: "fusionai_rate_limit_unavailable",
    bucket: "chat",
    namespace: "preview",
    kind: "redis_error",
    failClosed: false,
    errorClass: "Error",
  });
  expect(logs[0]).not.toContain("redis.example");
  expect(logs[0]).not.toContain("test-token-secret");
  expect(logs[0]).not.toContain(IP);
});

test("logging: Redis HTTP status is logged as a number, body never read into log", async () => {
  const logs: string[] = [];
  const unauthorized = (async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: "bad token test-token-secret" }),
  })) as unknown as typeof fetch;
  const r = await checkRateLimitShared(req(), "genie-tts", {
    env: { ...ENV, RATE_LIMIT_FAIL_CLOSED: "1" },
    fetchFn: unauthorized,
    logger: (l) => logs.push(l),
  });
  expect(r.refusalReason).toBe("limiter_unavailable");
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0])).toMatchObject({ status: 401, failClosed: true });
  expect(logs[0]).not.toContain("test-token-secret");
});

test("logging: healthy shared check logs nothing", async () => {
  const logs: string[] = [];
  const ok = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: [1, 0, "ok", 29] }),
  })) as unknown as typeof fetch;
  const r = await checkRateLimitShared(req(), "chat", {
    env: ENV,
    fetchFn: ok,
    logger: (l) => logs.push(l),
  });
  expect(r.allowed).toBe(true);
  expect(r.refusalReason).toBeUndefined();
  expect(logs).toHaveLength(0);
});
