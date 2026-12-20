/**
 * Shared (Upstash Redis) rate limiter — Dec 20, 2026 slice.
 * Mocked Redis REST endpoint implementing the same Lua semantics;
 * no real Redis, no keys, no spend. Cross-instance = two callers
 * sharing one mock store while their per-instance stores differ.
 */
import { test, expect } from "@playwright/test";
import {
  checkRateLimitShared,
  sharedLimiterConfigured,
  DAILY_CAPS,
  RATE_LIMITS,
} from "../lib/rate-limit";

const ENV = { KV_REST_API_URL: "https://redis.example", KV_REST_API_TOKEN: "test-token" };

function mockRedis() {
  const zsets = new Map<string, number[]>();
  const counters = new Map<string, number>();
  const calls: unknown[][] = [];
  const fetchFn = (async (_url: string, init: { body: string; headers: Record<string,string> }) => {
    const cmd = JSON.parse(init.body) as unknown[];
    calls.push(cmd);
    expect(init.headers.Authorization).toBe("Bearer test-token");
    expect(cmd[0]).toBe("EVAL");
    const [, , , ipKey, gKey, now, windowMs, limit, daily] = cmd as [string,string,number,string,string,number,number,number,number];
    const stamps = (zsets.get(ipKey) ?? []).filter((t) => now - t < windowMs);
    zsets.set(ipKey, stamps);
    let result: unknown[];
    if (stamps.length >= limit) {
      result = [0, Math.max(1, Math.ceil((stamps[0] + windowMs - now) / 1000)), "ip", 0];
    } else if ((counters.get(gKey) ?? 0) >= daily) {
      result = [0, 3600, "global", 0];
    } else {
      stamps.push(now);
      counters.set(gKey, (counters.get(gKey) ?? 0) + 1);
      result = [1, 0, "ok", limit - stamps.length];
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }) as unknown as typeof fetch;
  return { fetchFn, calls, counters };
}

const req = (ip: string) =>
  new Request("http://localhost/api/chat", { method: "POST", headers: { "x-forwarded-for": ip } });

test("shared: configured detection accepts KV and UPSTASH names, rejects partial", () => {
  expect(sharedLimiterConfigured(ENV)).toBe(true);
  expect(sharedLimiterConfigured({ UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: "t" })).toBe(true);
  expect(sharedLimiterConfigured({ KV_REST_API_URL: "https://x" })).toBe(false);
  expect(sharedLimiterConfigured({})).toBe(false);
});

test("shared: cross-instance — one shared store counts both callers, other IP unaffected", async () => {
  const { fetchFn } = mockRedis();
  const rule = { limit: 3, windowMs: 60_000 };
  const now = Date.parse("2026-12-20T12:00:00Z");
  for (let i = 0; i < 3; i++) {
    const r = await checkRateLimitShared(req("198.51.100.7"), "chat", { env: ENV, fetchFn, rule, now: now + i });
    expect(r.allowed).toBe(true);
    expect(r.mode).toBe("shared");
  }
  const refused = await checkRateLimitShared(req("198.51.100.7"), "chat", { env: ENV, fetchFn, rule, now: now + 10 });
  expect(refused.allowed).toBe(false);
  expect(refused.scope).toBe("ip");
  expect(refused.retryAfterSeconds).toBeGreaterThan(0);
  const other = await checkRateLimitShared(req("198.51.100.8"), "chat", { env: ENV, fetchFn, rule, now: now + 10 });
  expect(other.allowed).toBe(true);
});

test("shared: global daily ceiling refuses across IPs, refused requests consume nothing", async () => {
  const { fetchFn, counters } = mockRedis();
  const now = Date.parse("2026-12-20T12:00:00Z");
  const opts = { env: ENV, fetchFn, rule: { limit: 100, windowMs: 60_000 }, dailyCap: 2, now };
  expect((await checkRateLimitShared(req("198.51.100.1"), "edit", opts)).allowed).toBe(true);
  expect((await checkRateLimitShared(req("198.51.100.2"), "edit", opts)).allowed).toBe(true);
  const refused = await checkRateLimitShared(req("198.51.100.3"), "edit", opts);
  expect(refused.allowed).toBe(false);
  expect(refused.scope).toBe("global");
  expect([...counters.values()]).toEqual([2]);
});

test("shared: unconfigured falls back to per-instance limiter", async () => {
  const r = await checkRateLimitShared(req("198.51.100.99"), "chat", { env: {} });
  expect(r.allowed).toBe(true);
  expect(r.mode).toBe("per-instance");
});

test("shared: Redis failure fail-opens to per-instance; fail-closed flag refuses", async () => {
  const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
  const open = await checkRateLimitShared(req("198.51.100.50"), "chat", { env: ENV, fetchFn: boom });
  expect(open.allowed).toBe(true);
  expect(open.mode).toBe("per-instance");
  const closed = await checkRateLimitShared(req("198.51.100.51"), "chat", {
    env: { ...ENV, RATE_LIMIT_FAIL_CLOSED: "1" }, fetchFn: boom,
  });
  expect(closed.allowed).toBe(false);
  expect(closed.scope).toBe("global");
  expect(closed.retryAfterSeconds).toBe(60);
});

test("shared: every API bucket has a per-minute rule and a daily cap within free commands", () => {
  const buckets = ["chat","edit","convert","parse-pdf","genie-ask","genie-tts","genie-live-token"];
  let daily = 0;
  for (const b of buckets) {
    expect(RATE_LIMITS[b], b).toBeTruthy();
    expect(DAILY_CAPS[b], b).toBeGreaterThan(0);
    daily += DAILY_CAPS[b];
  }
  // 1 EVAL/request; ceilings keep worst case < 500k commands/month.
  expect(daily * 31).toBeLessThan(500_000);
});
