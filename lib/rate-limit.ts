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
 * Honest limits of this approach: state lives in one server
 * instance's memory. It resets on redeploy/cold start and is not
 * shared across instances, so it blunts bursts from one IP rather
 * than guaranteeing a global cap. A paid tier would still need
 * auth + a shared limiter first (see QUALITY-BAR known risk).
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
};

/** Back-compat alias (Genie slice name). */
export const GENIE_RATE_LIMITS = RATE_LIMITS;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the oldest in-window request ages out (0 if allowed). */
  retryAfterSeconds: number;
}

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
    return { allowed: false, limit: rule.limit, remaining: 0, retryAfterSeconds };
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

/** Shared 429 body/headers shape for the Genie routes. */
export function rateLimitBody(result: RateLimitResult): {
  error: string;
  reason: string;
  retryAfterSeconds: number;
} {
  return {
    error: "rate_limited",
    reason: "too_many_requests",
    retryAfterSeconds: result.retryAfterSeconds,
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
      error: `Too many requests — wait ${result.retryAfterSeconds}s and retry.`,
      reason: "rate_limited",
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

