/**
 * Per-user daily quotas + audit (Dec 25, 2026 slice) — FLAG-OFF.
 *
 * Layers on top of the Dec 23 access-code gate and the Dec 20
 * shared limiter; it replaces neither:
 *   request guards -> access gate (who) -> THIS (per-user daily
 *   allowance) -> shared limiter (per-IP burst + global daily
 *   ceiling) -> model spend.
 * Quota runs before the limiter so a user who is out of allowance
 * cannot consume the global ceiling other users share; the cost is
 * that a burst-refused request has already spent one unit of the
 * caller's own allowance (anti-hammering, documented in the design
 * doc docs/USER-QUOTA-DESIGN-2026-12-25.md).
 *
 * Identity comes from per-user access codes (FUSIONAI_USER_CODES,
 * lib/auth-gate.ts): the signed v2 session carries the user label.
 * A shared-code (v1) session has no identity, so with quotas
 * enforced it is refused 403 quota_identity_required — enforcing
 * quotas on an indistinguishable shared session would be theatre.
 *
 * Flag: FUSIONAI_QUOTA_MODE. Only "enforce" enables; empty/off/
 * disabled/false/0 disable (the default — zero behaviour change);
 * any other non-empty value is misconfigured and fails closed 503,
 * same rule as the auth gate. Enforce also requires the auth gate
 * required+configured and valid per-user codes; anything missing
 * is 503 quota_not_configured, never silently unenforced.
 *
 * Counting: same Upstash Redis + environment namespace as the
 * shared limiter, one atomic EVAL (check-then-increment, a refused
 * request consumes nothing), key quota:<ns>:<bucket>:user:<label>:
 * <UTC day>, expiring after the day. Redis unconfigured/erroring
 * follows the existing RATE_LIMIT_FAIL_CLOSED decision: fail-closed
 * refuses 429 quota_unavailable; otherwise a per-instance counter
 * (resets on cold start — a fair-use allowance, not a spend cap,
 * exactly like the limiter fallback). Day boundary is UTC midnight,
 * matching the global daily ceilings.
 *
 * Audit: every enforced decision (allowed + refused) and every
 * misconfiguration emits one structured line via lib/audit.ts —
 * user label, bucket, decision, limit/remaining; never codes, IPs,
 * prompts or document text. The Redis counters themselves are the
 * per-user/per-day usage record until they expire.
 */

import { NextResponse } from "next/server";
import { authConfig, userCodesConfig, type AuthEnv } from "./auth-gate";
import { auditEvent } from "./audit";
import {
  DAILY_CAPS,
  rateLimitFailClosed,
  rateLimitNamespace,
  sharedRedisConfig,
} from "./rate-limit";

/** Default per-user daily allowance per bucket. Sized as a fair
 * share of the global ceiling (DAILY_CAPS): ~10-15 active users
 * can each use their full allowance before the global cap binds,
 * and one user can never take the whole day. Operator override:
 * FUSIONAI_USER_DAILY_QUOTA JSON partial, e.g. {"chat":500}. */
export const USER_DAILY_QUOTAS: Record<string, number> = {
  chat: 300, // = 100 full 3-model prompts/day
  edit: 100,
  "genie-ask": 100,
  "genie-live-token": 100,
  "genie-tts": 200,
  convert: 20,
  "parse-pdf": 20,
};

export const QUOTA_BUCKETS = Object.keys(USER_DAILY_QUOTAS);

export type QuotaMode = "off" | "enforce" | "misconfigured";
const QUOTA_OFF_VALUES = new Set(["", "off", "disabled", "false", "0"]);

export interface QuotaConfig {
  mode: QuotaMode;
  /** True when mode=enforce and every prerequisite is valid. */
  configured: boolean;
  quotas: Record<string, number>;
}

export function quotaConfig(env: AuthEnv = process.env): QuotaConfig {
  const rawMode = (env.FUSIONAI_QUOTA_MODE ?? "").trim().toLowerCase();
  const mode: QuotaMode =
    rawMode === "enforce"
      ? "enforce"
      : QUOTA_OFF_VALUES.has(rawMode)
        ? "off"
        : "misconfigured";

  const quotas = { ...USER_DAILY_QUOTAS };
  let overridesValid = true;
  const rawOverrides = (env.FUSIONAI_USER_DAILY_QUOTA ?? "").trim();
  if (rawOverrides) {
    try {
      const parsed = JSON.parse(rawOverrides) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        overridesValid = false;
      } else {
        for (const [bucket, value] of Object.entries(parsed)) {
          if (
            !(bucket in USER_DAILY_QUOTAS) ||
            typeof value !== "number" ||
            !Number.isSafeInteger(value) ||
            value < 1 ||
            value > 100_000
          ) {
            overridesValid = false;
            break;
          }
          quotas[bucket] = value;
        }
      }
    } catch {
      overridesValid = false;
    }
  }

  const auth = authConfig(env);
  const codes = userCodesConfig(env);
  const configured =
    mode === "enforce" &&
    auth.mode === "required" &&
    auth.configured &&
    codes.present &&
    codes.valid &&
    overridesValid;
  return { mode, configured, quotas };
}

export type UserQuotaResult =
  | {
      ok: true;
      enforced: boolean;
      userId: string | null;
      bucket: string;
      limit: number;
      remaining: number;
    }
  | {
      ok: false;
      status: 403 | 429 | 503;
      reason:
        | "quota_not_configured"
        | "quota_identity_required"
        | "user_quota_exceeded"
        | "quota_unavailable";
      message: string;
      retryAfterSeconds: number;
      limit: number;
      remaining: number;
    };

export interface UserQuotaOptions {
  env?: AuthEnv;
  fetchFn?: typeof fetch;
  now?: number;
  logger?: (line: string) => void;
}

function dayKey(now: number): { day: string; secondsToMidnight: number } {
  const day = new Date(now).toISOString().slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  return { day, secondsToMidnight: Math.max(1, Math.ceil((midnight - now) / 1000)) };
}

/* Per-instance fallback counters (fail-open path only). */
const localStore: Map<string, number> = (() => {
  const g = globalThis as unknown as { __fusionaiQuotaStore?: Map<string, number> };
  if (!g.__fusionaiQuotaStore) g.__fusionaiQuotaStore = new Map();
  return g.__fusionaiQuotaStore;
})();

/** Test seam: clear per-instance fallback counters. */
export function resetLocalQuotaStoreForTests(): void {
  localStore.clear();
}

const QUOTA_SCRIPT = `
local key = KEYS[1]
local cap = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local used = tonumber(redis.call('GET', key) or '0')
if used >= cap then
  return {0, 0}
end
local n = redis.call('INCR', key)
if n == 1 then redis.call('EXPIRE', key, ttl + 3600) end
return {1, cap - n}
`;

async function redisCommand(
  env: AuthEnv,
  fetchFn: typeof fetch,
  command: unknown[],
): Promise<unknown> {
  const cfg = sharedRedisConfig(env);
  if (!cfg) throw new Error("redis unconfigured");
  const res = await fetchFn(cfg.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(800),
  });
  if (!res.ok) {
    const err = new Error("redis http error") as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) throw new Error("redis bad reply");
  return data.result;
}

function quotaKey(env: AuthEnv, bucket: string, userId: string, day: string): string {
  return `quota:${rateLimitNamespace(env)}:${bucket}:user:${userId}:${day}`;
}

/**
 * Check (and, when allowed, consume) one unit of the user's daily
 * allowance for a bucket. Mode off always passes unenforced.
 */
export async function checkUserQuota(
  bucket: string,
  userId: string | null,
  opts: UserQuotaOptions = {},
): Promise<UserQuotaResult> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const { mode, configured, quotas } = quotaConfig(env);
  const limit = quotas[bucket] ?? 0;

  if (mode === "off") {
    return { ok: true, enforced: false, userId, bucket, limit, remaining: limit };
  }
  if (!configured || limit < 1) {
    auditEvent(
      "quota_misconfigured",
      { bucket, decision: "refused", reason: "quota_not_configured", mode },
      opts.logger,
      now,
    );
    return {
      ok: false,
      status: 503,
      reason: "quota_not_configured",
      message:
        "Per-user allowances are switched on but not fully configured, so this feature is paused. Please try again later.",
      retryAfterSeconds: 60,
      limit,
      remaining: 0,
    };
  }
  if (!userId) {
    auditEvent(
      "quota_refused",
      { userId: "shared", bucket, decision: "refused", reason: "quota_identity_required", limit, remaining: 0 },
      opts.logger,
      now,
    );
    return {
      ok: false,
      status: 403,
      reason: "quota_identity_required",
      message:
        "This deployment uses personal access codes with a daily allowance. Unlock with your personal code on the app page first.",
      retryAfterSeconds: 0,
      limit,
      remaining: 0,
    };
  }

  const { day, secondsToMidnight } = dayKey(now);
  const decide = (allowed: boolean, remaining: number): UserQuotaResult => {
    auditEvent(
      allowed ? "quota_allowed" : "quota_refused",
      {
        userId,
        bucket,
        decision: allowed ? "allowed" : "refused",
        ...(allowed ? {} : { reason: "user_quota_exceeded" }),
        limit,
        remaining,
      },
      opts.logger,
      now,
    );
    return allowed
      ? { ok: true, enforced: true, userId, bucket, limit, remaining }
      : {
          ok: false,
          status: 429,
          reason: "user_quota_exceeded",
          message: `Your daily allowance for this feature is used up (${limit}/day) — it resets at midnight UTC.`,
          retryAfterSeconds: secondsToMidnight,
          limit,
          remaining: 0,
        };
  };

  const cfg = sharedRedisConfig(env);
  if (cfg) {
    try {
      const result = await redisCommand(env, opts.fetchFn ?? fetch, [
        "EVAL",
        QUOTA_SCRIPT,
        1,
        quotaKey(env, bucket, userId, day),
        limit,
        secondsToMidnight,
      ]);
      if (!Array.isArray(result)) throw new Error("redis bad reply");
      const [allowed, remaining] = result as [number, number];
      return decide(allowed === 1, Number(remaining) || 0);
    } catch {
      // Fall through to the fail-closed / per-instance decision.
    }
  }

  if (rateLimitFailClosed(env)) {
    auditEvent(
      "quota_refused",
      { userId, bucket, decision: "refused", reason: "quota_unavailable", limit, remaining: 0 },
      opts.logger,
      now,
    );
    return {
      ok: false,
      status: 429,
      reason: "quota_unavailable",
      message: "This feature is temporarily paused — please retry shortly.",
      retryAfterSeconds: 60,
      limit,
      remaining: 0,
    };
  }

  // Fail-open per-instance fallback (same documented trade-off as
  // the limiter: free tiers only, not a guaranteed spend cap).
  const key = quotaKey(env, bucket, userId, day);
  const used = localStore.get(key) ?? 0;
  if (used >= limit) return decide(false, 0);
  localStore.set(key, used + 1);
  if (localStore.size > 10_000) {
    for (const k of localStore.keys()) {
      if (!k.endsWith(`:${day}`)) localStore.delete(k);
    }
  }
  return decide(true, limit - used - 1);
}

export interface QuotaUsage {
  bucket: string;
  limit: number;
  used: number;
  remaining: number;
}

/**
 * Today's usage for the status endpoint. Null when quotas are off
 * or the shared store cannot be read (honest "unknown", never a
 * fabricated zero) — except the per-instance fallback, which
 * reports its own counters when Redis is unconfigured and
 * fail-closed is off.
 */
export async function getUserQuotaUsage(
  userId: string,
  opts: UserQuotaOptions = {},
): Promise<QuotaUsage[] | null> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const { mode, configured, quotas } = quotaConfig(env);
  if (mode !== "enforce" || !configured) return null;
  const { day } = dayKey(now);
  const keys = QUOTA_BUCKETS.map((b) => quotaKey(env, b, userId, day));
  let counts: (number | null)[] | null = null;
  if (sharedRedisConfig(env)) {
    try {
      const result = await redisCommand(env, opts.fetchFn ?? fetch, ["MGET", ...keys]);
      if (!Array.isArray(result)) return null;
      counts = result.map((v) => (v === null ? 0 : Number(v)));
      if (counts.some((c) => c === null || !Number.isFinite(c))) return null;
    } catch {
      return null;
    }
  } else if (!rateLimitFailClosed(env)) {
    counts = keys.map((k) => localStore.get(k) ?? 0);
  } else {
    return null;
  }
  return QUOTA_BUCKETS.map((bucket, i) => {
    const used = counts?.[i] ?? 0;
    const limit = quotas[bucket];
    return { bucket, limit, used, remaining: Math.max(0, limit - used) };
  });
}

/** 429/403/503 in each route family's existing error shape. */
export function quotaResponse(
  result: Extract<UserQuotaResult, { ok: false }>,
  style: "code" | "sentence",
): NextResponse {
  return new NextResponse(
    JSON.stringify(
      style === "code"
        ? {
            error: result.reason === "user_quota_exceeded" ? "rate_limited" : result.reason,
            reason: result.reason,
            retryAfterSeconds: result.retryAfterSeconds,
            scope: "user",
            limit: result.limit,
            remaining: result.remaining,
          }
        : {
            error: result.message,
            reason: result.reason,
            retryAfterSeconds: result.retryAfterSeconds,
            scope: "user",
            limit: result.limit,
            remaining: result.remaining,
          },
    ),
    {
      status: result.status,
      headers: {
        "Content-Type": "application/json",
        ...(result.retryAfterSeconds > 0
          ? { "Retry-After": String(result.retryAfterSeconds) }
          : {}),
      },
    },
  );
}

/** Sanity anchor for the design doc/tests: no default per-user
 * allowance may exceed its global daily ceiling. */
export function quotasWithinGlobalCaps(): boolean {
  return QUOTA_BUCKETS.every(
    (b) => USER_DAILY_QUOTAS[b] <= (DAILY_CAPS[b] ?? 0),
  );
}
