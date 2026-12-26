/**
 * In-memory per-IP rate limiting for Genie's server routes.
 *
 * FusionAI has no accounts by design (QUALITY-BAR: free, no sign-up),
 * so there is no auth wall — but the Genie routes spend free-tier
 * model quota, and an open endpoint is a money leak the moment a
 * card is ever linked. This limiter bounds abuse per client IP
 * without breaking the no-account demo: normal Talk use (a token to
 * start, a question every so often) is far below the limits.
 *
 * Shared mode (Dec 20, 2026 slice): when the free Upstash Redis
 * marketplace resource is connected (KV_REST_API_URL +
 * KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_* aliases),
 * checkRateLimitShared() counts in Redis instead — one sliding
 * window per bucket+IP shared across every instance, plus a
 * global daily ceiling per route. Until that resource is
 * provisioned, and whenever Redis is unreachable, it falls back
 * to the per-instance limiter below (fail-open to per-instance,
 * see checkRateLimitShared). Counters are namespaced by
 * environment (rateLimitNamespace): Preview and Production share
 * one Redis resource, so without the namespace a Preview burst
 * would consume Production's daily ceilings. Either way this is a fair-use
 * allowance, NOT a guaranteed spend cap: a Redis outage, a
 * missing resource, or many distinct IPs can still exhaust a
 * free tier. Auth is still required before any paid tier/card.
 */

export interface RateLimitRule {
  /** Max requests allowed inside the window. */
  limit: number;
  /** Sliding window length in milliseconds. */
  windowMs: number;
}

export const RATE_LIMITS: Record<string, RateLimitRule> = {
  // Minting a Live token: start + model fallback + reconnects.
  "genie-live-token": { limit: 15, windowMs: 60_000 },
  // Each ask fans out to up to 3 models + a consolidation call.
  "genie-ask": { limit: 15, windowMs: 60_000 },
  // Cloud TTS fallback when the device has no English voice.
  "genie-tts": { limit: 30, windowMs: 60_000 },
  // One prompt fans out to at most MAX_MODELS_PER_PROMPT (3) columns,
  // so 30/min still allows 10 full prompts a minute.
  chat: { limit: 30, windowMs: 60_000 },
  // One edit can walk a long provider cascade; normal editing is
  // a section at a time, far below 15/min.
  edit: { limit: 15, windowMs: 60_000 },
  // File fallbacks only fire when the browser parser fails; both
  // spend scarce free quota (Gotenberg / Adobe monthly cap).
  convert: { limit: 10, windowMs: 60_000 },
  "parse-pdf": { limit: 10, windowMs: 60_000 },
  // Access-code attempts (lib/auth-gate.ts): tight per-IP bound so
  // the shared code cannot be brute-forced at speed. Only reachable
  // when FUSIONAI_AUTH_MODE=required; harmless when the gate is off.
  auth: { limit: 5, windowMs: 60_000 },
};

/** Back-compat alias (Genie slice name). */
export const GENIE_RATE_LIMITS = RATE_LIMITS;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the oldest in-window request ages out (0 if allowed). */
  retryAfterSeconds: number;
  /** Which counter refused: one visitor, or the daily ceiling. */
  scope?: "ip" | "global";
  /** Where the count lived for this check. "unconfigured" = no
   * shared store exists and fail-closed refused without counting. */
  mode?: "shared" | "per-instance" | "unconfigured";
  /** Why a request was refused. "limiter_unavailable" is a
   * fail-closed refusal because the shared store is unconfigured
   * or erroring — NOT the daily ceiling, and copy must not claim
   * the allowance is used up (Dec 24, 2026 finding). */
  refusalReason?: "too_many_requests" | "daily_limit" | "limiter_unavailable";
}

/** Global daily ceilings per route, enforced only in shared mode.
 * Sized to protect free-tier quota (and to stay far inside the
 * Upstash free plan's 500k commands/month: one EVAL per request,
 * sum of ceilings 8,400/day incl. auth) while staying far above
 * demo use. */
export const DAILY_CAPS: Record<string, number> = {
  "genie-live-token": 1000,
  "genie-ask": 1000,
  "genie-tts": 2000,
  chat: 2000,
  edit: 1000,
  convert: 200,
  "parse-pdf": 200,
  // Global unlock attempts/day; sized so a distributed guessing
  // burst hits the ceiling long before the code space matters,
  // while normal unlocks (one per person per 12h) never approach it.
  auth: 1000,
};

/** bucket:ip -> request timestamps inside the window. Kept on
 * globalThis so route modules sharing a process share one store. */
const store: Map<string, number[]> = (() => {
  const g = globalThis as unknown as {
    __fusionaiRateLimitStore?: Map<string, number[]>;
  };
  if (!g.__fusionaiRateLimitStore) g.__fusionaiRateLimitStore = new Map();
  return g.__fusionaiRateLimitStore;
})();

/** Bound memory: sweep expired entries when the map grows large. */
const MAX_TRACKED_KEYS = 10_000;

function sweep(now: number, windowMs: number): void {
  for (const [key, stamps] of store) {
    const fresh = stamps.filter((t) => now - t < windowMs);
    if (fresh.length === 0) store.delete(key);
    else store.set(key, fresh);
  }
}

/**
 * Best-effort client IP. On Vercel, x-vercel-forwarded-for is set by
 * the platform; x-real-ip / x-forwarded-for cover other proxies and
 * local runs. Anything that does not look like an IP falls back to a
 * shared "unknown" bucket rather than trusting arbitrary header text
 * as a map key.
 */
export function clientIp(headers: Headers): string {
  const raw =
    headers.get("x-vercel-forwarded-for") ??
    headers.get("x-real-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0] ??
    "";
  const ip = raw.trim().slice(0, 64);
  return /^[0-9a-fA-F:.]+$/.test(ip) && ip.length > 0 ? ip : "unknown";
}

/**
 * Sliding-window check. Records the request when allowed; a refused
 * request is NOT recorded, so hammering does not extend the wait.
 */
export function checkRateLimit(
  req: Request,
  bucket: string,
  rule: RateLimitRule = RATE_LIMITS[bucket] ?? { limit: 15, windowMs: 60_000 },
  now: number = Date.now(),
): RateLimitResult {
  if (store.size > MAX_TRACKED_KEYS) sweep(now, rule.windowMs);
  const key = `${bucket}:${clientIp(req.headers)}`;
  const stamps = (store.get(key) ?? []).filter((t) => now - t < rule.windowMs);
  if (stamps.length >= rule.limit) {
    store.set(key, stamps);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((stamps[0] + rule.windowMs - now) / 1000),
    );
    return { allowed: false, limit: rule.limit, remaining: 0, retryAfterSeconds, refusalReason: "too_many_requests" };
  }
  stamps.push(now);
  store.set(key, stamps);
  return {
    allowed: true,
    limit: rule.limit,
    remaining: rule.limit - stamps.length,
    retryAfterSeconds: 0,
  };
}


/* ---------------- shared (Upstash Redis) limiter ---------------- */

export interface SharedLimiterOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  now?: number;
  rule?: RateLimitRule;
  dailyCap?: number;
  /** Test seam for the structured limiter-failure log line. */
  logger?: (line: string) => void;
}

/**
 * One structured log line when the shared limiter cannot count
 * (Dec 24, 2026 finding: the silent catch left fail-open masking
 * and fail-closed refusals with no server-side trace). Bucket,
 * namespace, failure kind, error class/status and the fail-closed
 * decision only — NEVER the Redis URL, token, client IP, or the
 * error message (which can embed the URL).
 */
function logLimiterFailure(
  opts: SharedLimiterOptions,
  fields: {
    bucket: string;
    namespace: string;
    kind: "unconfigured" | "redis_error";
    failClosed: boolean;
    errorClass?: string;
    status?: number;
  },
): void {
  const line = JSON.stringify({
    event: "fusionai_rate_limit_unavailable",
    ...fields,
  });
  (opts.logger ?? ((l: string) => console.error(l)))(line);
}

/** Shared-store config (also used by lib/user-quota.ts so quotas
 * count in the same Redis, same namespace, same fail-closed flag). */
export function sharedRedisConfig(env: Record<string, string | undefined>) {
  const url = (env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const token = (env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

/** True when a shared Redis store is configured (names only; the
 * values are never logged or returned). */
export function sharedLimiterConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return sharedRedisConfig(env) !== null;
}

/**
 * Environment namespace for shared counters. Preview and
 * Production point at the SAME Upstash resource, so every Redis
 * key carries this segment — otherwise Preview test bursts eat
 * Production's per-IP windows and global daily ceilings (and
 * vice versa).
 *
 * Resolution: explicit RATE_LIMIT_NAMESPACE override first, then
 * Vercel's VERCEL_TARGET_ENV (production/preview/development or a
 * custom environment name), then VERCEL_ENV. NODE_ENV is
 * deliberately NOT consulted: a Preview build also runs with
 * NODE_ENV=production, so trusting it would namespace Preview
 * counters as production — the exact collision this prevents.
 * When nothing identifies the environment the namespace is
 * "unknown", never "production": an unidentified deployment
 * (local run, another host) must not consume Production's
 * allowance. The value is sanitised to a single key segment so
 * an override cannot inject extra `:` segments or collide with
 * another bucket's keys.
 */
export function rateLimitNamespace(
  env: Record<string, string | undefined> = process.env,
): string {
  // First non-empty candidate wins, so an empty-string override
  // cannot shadow the real environment; a non-empty value that
  // sanitises to nothing still lands on "unknown" below rather
  // than falling through to a later (possibly production) value.
  const raw = (
    [env.RATE_LIMIT_NAMESPACE, env.VERCEL_TARGET_ENV, env.VERCEL_ENV].find(
      (v) => v !== undefined && v.trim() !== "",
    ) ?? ""
  )
    .trim()
    .toLowerCase();
  const clean = raw
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return clean || "unknown";
}

/* One atomic EVAL: prune + count the visitor's sliding window,
 * check the route's global daily ceiling, record only if both
 * pass — so a refused request consumes neither allowance and
 * hammering never extends the wait. Visitor keys hold the IP and
 * expire with the window (60s); the daily key holds only a count. */
const SHARED_SCRIPT = `
local ipKey = KEYS[1]
local gKey = KEYS[2]
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local daily = tonumber(ARGV[4])
local member = ARGV[5]
local dayTtl = tonumber(ARGV[6])
redis.call('ZREMRANGEBYSCORE', ipKey, 0, now - window)
local count = redis.call('ZCARD', ipKey)
if count >= limit then
  local oldest = redis.call('ZRANGE', ipKey, 0, 0, 'WITHSCORES')
  local retry = math.ceil((tonumber(oldest[2]) + window - now) / 1000)
  if retry < 1 then retry = 1 end
  return {0, retry, 'ip', 0}
end
local g = tonumber(redis.call('GET', gKey) or '0')
if g >= daily then
  return {0, dayTtl, 'global', 0}
end
redis.call('ZADD', ipKey, now, member)
redis.call('PEXPIRE', ipKey, window)
local ng = redis.call('INCR', gKey)
if ng == 1 then redis.call('EXPIRE', gKey, dayTtl + 3600) end
return {1, 0, 'ok', limit - count - 1}
`;

/**
 * Shared sliding-window check across all instances, with a global
 * daily ceiling per route.
 *
 * Fallback decision (documented, Dec 20 2026): FAIL-OPEN to the
 * per-instance limiter when Redis is unconfigured or unreachable.
 * Justification: no card is linked and every provider key is a
 * free tier, so the worst case of an outage is free-quota burn,
 * while fail-closed would take the whole demo down with Redis.
 * This is exactly why the limiter must never be called a
 * guaranteed spend cap. Before any card/paid tier, set
 * RATE_LIMIT_FAIL_CLOSED=1 (design doc recommendation): then a
 * Redis failure refuses with 429 instead of falling back, AND a
 * missing Redis configuration refuses too (Dec 23, 2026 fix —
 * previously fail-closed only covered configured-but-erroring
 * Redis, so forgetting to provision it silently fail-opened,
 * exactly the paid-tier hole the flag exists to close).
 * RATE_LIMIT_FAIL_CLOSED parsing is fail-closed too: only "1"
 * is the documented on value and only empty/"off"/"disabled"/
 * "false"/"0" (trimmed, case-insensitive) switch it off; any
 * other non-empty value ("true", "on", "banana", a typo) is
 * treated as ON, never as silently-off. Note the auth unlock
 * route shares this limiter (bucket "auth"), so fail-closed
 * with Redis unconfigured/down also refuses unlock attempts —
 * provision and prove Redis before setting the flag.
 */

/** Values (trimmed, lower-cased) that explicitly disable
 * fail-closed. Anything else non-empty — "1" or unrecognised —
 * fails closed; see the note above. */
const FAIL_CLOSED_OFF_VALUES = new Set(["", "off", "disabled", "false", "0"]);

export function rateLimitFailClosed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env.RATE_LIMIT_FAIL_CLOSED ?? "").trim().toLowerCase();
  return !FAIL_CLOSED_OFF_VALUES.has(raw);
}

export async function checkRateLimitShared(
  req: Request,
  bucket: string,
  opts: SharedLimiterOptions = {},
): Promise<RateLimitResult> {
  const env = opts.env ?? process.env;
  const rule = opts.rule ?? RATE_LIMITS[bucket] ?? { limit: 15, windowMs: 60_000 };
  const now = opts.now ?? Date.now();
  const cfg = sharedRedisConfig(env);
  if (!cfg) {
    if (rateLimitFailClosed(env)) {
      logLimiterFailure(opts, {
        bucket, namespace: rateLimitNamespace(env),
        kind: "unconfigured", failClosed: true,
      });
      return {
        allowed: false, limit: rule.limit, remaining: 0,
        retryAfterSeconds: 60, scope: "global", mode: "unconfigured",
        refusalReason: "limiter_unavailable",
      };
    }
    return { ...checkRateLimit(req, bucket, rule, now), scope: "ip", mode: "per-instance" };
  }
  const dailyCap = opts.dailyCap ?? DAILY_CAPS[bucket] ?? 1000;
  const day = new Date(now).toISOString().slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  const dayTtl = Math.max(1, Math.ceil((midnight - now) / 1000));
  const ns = rateLimitNamespace(env);
  const ipKey = `rl:${ns}:${bucket}:ip:${clientIp(req.headers)}`;
  const gKey = `rl:${ns}:${bucket}:global:${day}`;
  const member = `${now}:${Math.random().toString(36).slice(2, 10)}`;
  try {
    const fetchFn = opts.fetchFn ?? fetch;
    const res = await fetchFn(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL", SHARED_SCRIPT, 2, ipKey, gKey,
        now, rule.windowMs, rule.limit, dailyCap, member, dayTtl,
      ]),
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) {
      const err = new Error("redis http error") as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const data = (await res.json()) as { result?: unknown; error?: string };
    if (data.error || !Array.isArray(data.result)) throw new Error("redis bad reply");
    const [allowed, retry, scope, remaining] = data.result as [number, number, string, number];
    return {
      allowed: allowed === 1,
      limit: rule.limit,
      remaining: Number(remaining) || 0,
      retryAfterSeconds: allowed === 1 ? 0 : Math.max(1, Number(retry) || 1),
      scope: scope === "global" ? "global" : "ip",
      mode: "shared",
      ...(allowed === 1
        ? {}
        : {
            refusalReason: (scope === "global"
              ? "daily_limit"
              : "too_many_requests") as RateLimitResult["refusalReason"],
          }),
    };
  } catch (err) {
    const failClosed = rateLimitFailClosed(env);
    const status = (err as { status?: unknown })?.status;
    logLimiterFailure(opts, {
      bucket, namespace: ns, kind: "redis_error", failClosed,
      errorClass:
        err instanceof Error && /^[A-Za-z]+$/.test(err.name)
          ? err.name
          : "UnknownError",
      ...(typeof status === "number" ? { status } : {}),
    });
    if (failClosed) {
      return {
        allowed: false, limit: rule.limit, remaining: 0,
        retryAfterSeconds: 60, scope: "global", mode: "shared",
        refusalReason: "limiter_unavailable",
      };
    }
    return { ...checkRateLimit(req, bucket, rule, now), scope: "ip", mode: "per-instance" };
  }
}

/** Shared 429 body/headers shape for the Genie routes. */
export function rateLimitBody(result: RateLimitResult): {
  error: string;
  reason: string;
  retryAfterSeconds: number;
  scope: string;
} {
  return {
    error: "rate_limited",
    reason: result.refusalReason ?? (result.scope === "global" ? "daily_limit" : "too_many_requests"),
    retryAfterSeconds: result.retryAfterSeconds,
    scope: result.scope ?? "ip",
  };
}

/**
 * 429 for the Chat/Docs routes, whose clients surface `error` verbatim
 * to the user — so it is a plain sentence, not a code. Same
 * Retry-After contract as the Genie routes.
 */
export function rateLimitResponse(result: RateLimitResult): Response {
  return new Response(
    JSON.stringify({
      error:
        result.refusalReason === "limiter_unavailable"
          ? "This feature is temporarily paused — please retry shortly."
          : result.scope === "global"
            ? "Today's free-tier fair-use allowance for this feature is used up — please try again tomorrow."
            : `Too many requests — wait ${result.retryAfterSeconds}s and retry.`,
      reason: "rate_limited",
      scope: result.scope ?? "ip",
      retryAfterSeconds: result.retryAfterSeconds,
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(result.retryAfterSeconds),
      },
    },
  );
}

