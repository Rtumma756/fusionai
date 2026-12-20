# FusionAI — auth + shared limiter design (limiter built + Preview-proven; auth not built)

Status: shared-limiter code built Dec 20, 2026 after Rakesh's
9:44 a.m. approval; free Upstash resource provisioned
Preview-only later that day and proven live (see final
section). Production has no KV env yet and runs the
per-instance fallback. Auth remains unbuilt and unapproved.
FusionAI stays free, no account, no card (QUALITY-BAR
standing rule 1).

## Built (Preview slice, Dec 20 2026)

- `checkRateLimitShared` in `lib/rate-limit.ts`, wired into all
  7 API routes: one atomic Redis EVAL per request — sliding
  window per bucket+IP (existing per-minute limits) plus a
  global daily ceiling per route (chat/genie-tts 2,000;
  genie-ask/genie-live-token/edit 1,000; convert/parse-pdf 200;
  sum 7,400/day keeps worst case inside the free 500k
  commands/month). Refused requests consume neither allowance.
  Visitor keys expire with the 60s window; daily keys hold only
  a count. Env names read: `KV_REST_API_URL`/`KV_REST_API_TOKEN`
  (marketplace) or `UPSTASH_REDIS_REST_*` aliases; values never
  logged/committed.
- Fallback: FAIL-OPEN to the per-instance limiter when Redis is
  unconfigured/unreachable — justified because no card exists
  and all keys are free tiers (worst case is quota burn, while
  fail-closed would down the demo with Redis). Therefore NOT a
  guaranteed spend cap, and copy says so. Before any card/paid
  tier: set `RATE_LIMIT_FAIL_CLOSED=1` + provider budget caps +
  auth (recommendation 2-3 below still stand).
- Activation after provisioning: connect resource to `fusionai`
  project (Preview + Production envs, or Preview only for the
  trial), redeploy Preview, re-run burst tests live.

## Where we actually are (verified Dec 20, 2026)

- Vercel project `fusionai` has exactly three env vars:
  `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` (free
  tiers, no card). There is **no** Vercel KV / Upstash / Redis /
  Postgres / Blob provisioned for this project, and no database
  dependency in `package.json`. A shared limiter therefore cannot
  be built from "existing free infra" — it needs a new account or
  marketplace add-on, which is a provisioning decision for Rakesh.
- Current protection (Preview, not production): per-instance
  in-memory per-IP rate limits on all 7 API routes (Dec 19), plus
  same-origin checks, bounded request bodies, a chat-history
  token budget, and security headers (Dec 20). Honest limit: the
  limiter resets on cold start/redeploy, is not shared across
  instances, and a non-browser client is bounded only by it. It
  blunts bursts; it is not a global cap and must never be
  described as one.
- Cost today is $0 because only free tiers are wired. The risk
  this design addresses appears the moment a paid tier or linked
  card exists: an open endpoint becomes a money leak.

## Recommendation (for Rakesh's decision, in order)

1. **Shared limiter first, auth second.** The spend risk is
   quota burn, not identity. A shared counter closes the
   multi-instance/cold-start hole without breaking the
   no-account demo. Recommended store: Upstash Redis free tier
   via the Vercel marketplace (fixed-window or sliding-window
   counters keyed by bucket+IP, plus a global daily spend cap
   per route). Alternatives: Vercel KV (same Upstash backend,
   less portable), Neon Postgres free tier (heavier; counters in
   SQL are fine at this scale but add a DB the product otherwise
   does not need). Gate: Rakesh approves creating the free
   Upstash/marketplace resource — no card, free tier only.
2. **Auth only when a paid tier is actually approved.** Adding
   accounts now would break the standing no-sign-up rule for no
   present benefit. When/if paid: Auth.js (free, self-hosted,
   email magic link) over a hosted auth vendor, keeping the free
   demo anonymous and rate-limited, with per-account quotas for
   paid users. Gate: separate product decision + privacy review
   (what identity data is stored, where, retention).
3. **Hard spend ceiling regardless of 1–2:** before any card is
   linked, set provider-side budget alerts/caps on every key and
   a global daily request cap in the shared limiter that fails
   closed with an honest "free tier exhausted" message.

## What stays true until then

- No paid tier, no linked card, no new external accounts.
- Copy stays honest: per-visitor fair-use allowance, not a
  guaranteed global cap (landing, Chat sidebar, Genie answers).
- Astra review would help validate the Upstash-vs-Neon choice
  and the fail-closed cap thresholds before provisioning.


## Provisioned + proven (Dec 20, 2026)

Free Upstash resource `upstash-kv-green-kite` (iad1, no card)
connected Preview-only; `KV_REST_API_*` env target=preview.
Live burst on the redeployed Preview: convert route allowed
exactly 200 requests for the day (65 earlier probes + 135 in
the final no-keep-alive parallel burst), then refused with
429 body `{"error":"Today's free-tier fair-use allowance for
this feature is used up — please try again tomorrow.",
"reason":"rate_limited","scope":"global",
"retryAfterSeconds":31716}`. scope=global can only originate
from the Redis script (per-instance fallback has no daily
counter; RATE_LIMIT_FAIL_CLOSED is unset on Preview), so
shared Redis counting is proven; instance spread was not
directly logged. Per-IP 429 could not be isolated from the
test VM (egress IP rotates per connection), but per-IP and
global are checked in the same atomic EVAL, so per-IP
counting in Redis follows.
Production still has no KV env — provision before any
promotion, or the shared-limiter copy would be false there.

## Environment namespace (Dec 20, 2026, Preview slice)

Once Production KV is provisioned from the same Upstash
resource, Preview and Production would share every counter:
a Preview burst test could exhaust Production's global daily
ceilings (and per-IP windows) for the rest of the day. Fix:
every Redis key is namespaced by environment —
`rl:<namespace>:<bucket>:ip:<ip>` and
`rl:<namespace>:<bucket>:global:<day>` — where the namespace
resolves RATE_LIMIT_NAMESPACE (explicit override) →
VERCEL_TARGET_ENV → VERCEL_ENV → "unknown". NODE_ENV is never
trusted (Preview builds run NODE_ENV=production), and the
default is never "production", so an unidentified deployment
cannot consume Production's allowance. Limits, daily ceilings,
429 scope/body and fail-open behaviour are unchanged. Mock-
Redis tests prove preview/production keys are distinct and
exhausting one environment's ceiling leaves the other's
untouched (`tests/shared-rate-limit.spec.ts`). One-time
effect on deploy: namespaced keys start fresh, so that day's
already-consumed shared counts do not carry over. Preview
only until a separate promotion approval. The protection is
effective as soon as Preview runs this build — Preview writes
only `rl:preview:...` keys — while Production keeps its
existing un-namespaced keys until it receives the same build
on promotion, then switches to `rl:production:...`.
