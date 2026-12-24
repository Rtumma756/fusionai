# FusionAI — fail-closed Redis proof packet (Dec 24, 2026)

**Scope honoured: local + Preview only. Production fail-closed was
NOT enabled, nothing was promoted, no migration, no spending, no
sending, no secret values read or disclosed.** Production is
unchanged: deployment `dpl_7sA1BvjBLMLXtCiKvDFBg6j49564`
(`fusionai-3wfb75muz-rtumma756.vercel.app`, READY, `main` @
`f53c7a6`), and `RATE_LIMIT_FAIL_CLOSED` does not exist for
Production.

## Recommendation (read this first)

**Do not enable Production fail-closed yet.** The local proof is
complete and green, and Preview fail-closed is now switched on and
deployed, but the one live Preview request that would prove the
real Upstash Redis EVAL succeeds under fail-closed did not
complete (see "Live Preview" — probe timed out / approval timed
out, not retried). Enabling Production on that evidence risks
pausing the live demo (every spend route **and** auth unlock
refusing 429) if Redis is not actually answering in the
Production namespace, with only a redeploy as rollback.

Options, in order:

1. **Recommended:** approve the Preview probe retry (wording
   below), fix the two small defects found (misleading 429 copy,
   silent Redis-error catch — see Findings), re-prove on Preview,
   then enable Production with the exact wording below +
   immediate verification + rollback trigger.
2. Enable Production now accepting the unproven-Redis risk and
   the misleading outage copy. Not recommended.
3. Leave fail-open. Acceptable while no card/paid tier is linked
   (worst case is free-quota burn), but the limiter must keep
   being described as **not a guaranteed spend cap**.

## What was changed (Preview only)

- Created env `RATE_LIMIT_FAIL_CLOSED=1`, target **preview only**,
  type plain (value is not a secret), id `gdbsbphwqRdPd0Dn`,
  with a comment recording that Production needs separate approval.
- Created Preview deployment `dpl_3p9GuG72bajma64b4KsZyfvMFJd8`
  (`fusionai-rjuct41a5-rtumma756.vercel.app`, READY in ~56 s) from
  branch `fusionai-auth-spendcap-20261223` @ `f53c7a6`, no target
  specified (= Preview). This is the same commit as Production.
- Nothing else. No code change in this packet.

Verified env metadata afterwards (names/targets/types only, no
values read): `KV_REST_API_URL` + `KV_REST_API_TOKEN` on
preview+production (sensitive); `FUSIONAI_AUTH_MODE`,
`FUSIONAI_ACCESS_CODE`, `FUSIONAI_SESSION_SECRET` on preview
only; `RATE_LIMIT_FAIL_CLOSED` on preview only. So the shared
access-code gate remains Preview-only and Production remains the
open free demo, exactly as before this packet.

Rollback of the Preview change, if wanted: edit
`RATE_LIMIT_FAIL_CLOSED` to `0` (a documented off value) or delete
it in the Vercel dashboard, redeploy Preview from the same branch,
verify `GET /api/auth` and one wrong-code `POST /api/auth` (401).
Note there is no env-delete operation in the connector toolset;
edit-to-`0` is the connector route.

## Proof design (why this shape)

- **Allowed-through under fail-closed is the functional proof.**
  With `RATE_LIMIT_FAIL_CLOSED=1`, `checkRateLimitShared`
  (`lib/rate-limit.ts`) refuses 429 `scope:"global"` when Redis is
  unconfigured/partial, erroring, malformed, or slower than the
  800 ms abort. So a request that gets *past* the limiter (401
  wrong code on Preview, 400 validation locally) proves the real
  Redis EVAL returned an allow. A 429-global first response would
  prove the opposite: fail-closed refusing because Redis is not
  answering.
- **Auth bucket is the no-spend probe route.** `POST /api/auth`
  is limiter-first and spends nothing (wrong code = generic 401;
  Preview gate is `required`+configured). Spend routes on Preview
  401 at the gate before the limiter, so they cannot probe the
  limiter without the real access code, which was not retrieved.
- **Redis-down/unconfigured is proven locally, never by breaking
  the shared resource.** `KV_REST_API_*` is one env entry targeting
  preview+production; corrupting it to simulate an outage could
  hit Production. Local scenarios simulate down/unconfigured/
  partial/401/malformed/slow Redis against the real route code.
- **Baseline ambiguity is the point.** Under today's fail-open
  default, a 401 (or even a per-IP 429 from one warm instance)
  cannot distinguish "Redis counting" from "Redis down, silently
  per-instance". Only fail-closed makes the two outcomes look
  different. That is also why metadata (`KV_*` present,
  `sharedLimiter:true`) is necessary but not sufficient evidence.

## Evidence — local (complete, green)

Code @ `f53c7a6`, local production build (`npm run build` OK),
`npx tsc --noEmit` clean.

1. Existing suites: `tests/shared-rate-limit.spec.ts` +
   `tests/auth-spendcap.spec.ts` — **23/23 passed** (mock-Redis
   cross-instance counting, daily ceiling, namespace isolation
   preview≠production, fail-closed unconfigured/partial/typo-flag,
   gate-before-limiter wiring in all 7 spend routes, flag-off
   live behaviour).
2. Independent HTTP probe (own checker, not the suite): real
   `next start` per scenario, no provider keys, invalid/wrong-code
   bodies so even allowed requests spend nothing, mock Upstash
   REST implementing the Lua semantics. **All checks passed:**
   - FC=1 + unconfigured: `/api/auth`, `/api/chat`,
     `/api/genie-tts` all 429 `scope:"global"`, `Retry-After: 60`.
   - FC=1 + partial config (URL only): 429 global.
   - FC=`banana` (typo) + unconfigured: 429 global (fail-closed
     flag parsing treats any unrecognised non-empty value as on).
   - FC=1 + Redis down (connection refused): `/api/auth` and
     `/api/chat` 429 global in ~82–112 ms, no token material in
     response bodies.
   - FC=1 + Redis HTTP 401 / error-JSON / malformed result /
     2 s-slow (800 ms abort): all 429 global (slow case ~908 ms).
   - FC unset + unconfigured (documented fail-open): auth 200
     mode-off, chat 400 validation — allowed past limiter.
   - FC unset + Redis down: auth 200 (per-instance fallback).
   - FC=1 + working mock Redis + auth required +
     namespace `preview-probe`: wrong code 401×5 then 429
     (auth bucket 5/min/IP); 6 EVALs received; keys
     `rl:preview-probe:auth:ip:…` / `rl:preview-probe:auth:global:…`;
     global counter exactly 5 (refused request consumed nothing);
     spend route without cookie 401 with **zero** additional
     Redis calls (gate before limiter); correct dummy code
     unlocked (200 + cookie, value not printed); unlocked chat
     passed gate+limiter to 400 validation and was counted under
     `rl:preview-probe:chat:…`.
   - FC=1 + daily ceiling pre-seeded at cap (auth 1,000/day):
     429 `scope:"global"`.
   The probe script was ephemeral (`/tmp`); the scenario matrix
   above is the rerun recipe. It is not committed because the
   committed suites already cover the unit semantics — the HTTP
   layer was the gap this checker closed.

## Evidence — live Preview (partial; one gate open)

Preview before the change
(`fusionai-9pluf52i6-rtumma756.vercel.app`, READY, same commit):

- `GET /api/auth` → 200 `{"mode":"required","authenticated":false,"configured":true}`
- `GET /api/genie-live-token` → 200 `{"configured":true,"sharedLimiter":true}`
  (configured only — not functional proof)
- Baseline wrong-code burst 2026-12-24T15:15:10Z: **401 ×6, no
  429** on the 6th request. The auth bucket is 5/min/IP, so this
  is consistent with rotating egress IP (each request a fresh
  per-IP bucket), and/or Redis failing silently into per-instance
  counting across instances. Fail-open cannot distinguish these —
  recorded as an anomaly to resolve, not as a pass or a failure.

Preview after the change
(`fusionai-rjuct41a5-rtumma756.vercel.app`, READY):

- `GET /api/auth` → 200 required/configured (same as above).
- `GET /api/genie-live-token` → 200 `sharedLimiter:true`.
- `POST /api/auth` wrong-code probe **did not complete**: the
  request timed out at 20 s and the run's approval timed out; it
  was not retried. Runtime logs for the deployment showed no
  entries at check time. **No conclusion about Redis is drawn
  from this attempt** — it neither proves EVAL success (401) nor
  fail-closed refusal (429 global). This is the open gate.
- Production deployment and env targets re-verified unchanged
  after all Preview work (see header).

Pass criteria for the retry (one burst, wrong code only, no
spend, ≤8 requests): first response 401 = Redis EVAL allowed
under fail-closed (functional proof); a 429 `scope:"ip"` after
five 401s additionally proves per-IP counting from a stable IP
(not required if egress IP rotates — 401s alone still prove
EVAL); first response 429 `scope:"global"` = Redis not answering
in Preview, fail-closed working as designed, **stop — do not
enable Production, fix Redis first**. Also confirm spend route
without cookie still 401s (gate before limiter, no spend).

## Findings (fix before Production enablement)

1. **Misleading refusal copy.** Fail-closed refusal (Redis
   down/unconfigured) returns the daily-ceiling sentence —
   "Today's free-tier fair-use allowance … is used up — please
   try again tomorrow" — with `Retry-After: 60`; Genie routes
   likewise report `reason:"daily_limit"`. Scope `global`
   conflates daily ceiling, unconfigured, and Redis error, and
   the internal `mode` is not exposed. During a real outage
   users (including at unlock) would be told the wrong thing.
   Fix design: carry an internal refusal reason
   (`daily_limit` vs `limiter_unavailable`) from
   `checkRateLimitShared` into `rateLimitBody`/`rateLimitResponse`
   with honest copy ("temporarily paused, retry shortly"),
   covered by tests for each shape. Small, Preview-first.
2. **Silent Redis failure.** The catch in `checkRateLimitShared`
   logs nothing, so fail-open masking (and, later, fail-closed
   refusals) leave no server-side trace to diagnose from — the
   baseline 401×6 anomaly could not be explained from logs.
   Fix design: one structured log line on Redis error
   (bucket, namespace, error class/status only — never URL,
   token, or IP), so Preview/Production logs distinguish
   counting from fallback. Pair with finding 1.
3. **Stale quality bar.** `QUALITY-BAR.md` item 14 / Known-risk
   still say the Dec 23 slice is branch-only with no envs set;
   it is in fact promoted flag-off to Production with Preview
   gate envs (and now Preview fail-closed). Update it in the
   same round that closes the open gate, so the record matches
   reality. Not edited in this packet to keep the diff to the
   packet file.

## Exact approval wording

Preview probe retry (needed first):

> "Approved: retry the FusionAI Preview fail-closed probe on
> fusionai-rjuct41a5-rtumma756.vercel.app — one wrong-code burst
> (max 8 POST /api/auth, no spend) plus one no-cookie spend-route
> check. Report 401 vs 429 scope. Preview only; do not touch
> Production."

Production enablement (only after the Preview probe passes and
findings 1–2 are fixed and Preview-proven, or explicitly waived):

> "Approved: enable FusionAI Production fail-closed. Set
> RATE_LIMIT_FAIL_CLOSED=1 for Production only on the fusionai
> Vercel project, redeploy Production from main at the then-
> current approved commit with target production explicitly set,
> and verify immediately: GET /api/auth, GET
> /api/genie-live-token (sharedLimiter true), one POST /api/auth
> (expect 200 mode off — allowed past the limiter proves Redis
> EVAL in the production namespace), and one invalid POST
> /api/chat (expect 400 validation, no spend). I accept that a
> Redis outage will then pause all spend routes and auth unlock
> with 429 instead of fail-opening. If any verification returns
> 429 scope global, roll back immediately (edit
> RATE_LIMIT_FAIL_CLOSED to 0 for Production, redeploy
> Production, re-verify) and report. No other env, promotion,
> migration, spending, or sending is approved by this."

Verification note: the Production `POST /api/auth` check works
because the gate is off in Production (mode-off 200 is reached
only after the limiter allows). If the Production gate is ever
enabled first, use a wrong-code 401 as the allowed-through signal
instead, and never retrieve or use the real access code for
probing.

## Residuals / honest limits

- Fail-closed bounds request counts, not provider dollars;
  provider budget caps/alerts are still required before any
  card/paid tier (Dec 23 packet step 5).
- The shared access code is not per-user auth (no identity,
  quotas, revocation, audit); real per-user auth is still owed
  before a paid tier (Dec 23 packet step 6).
- Redis outage under fail-closed pauses unlock too — nobody can
  newly unlock until Redis returns. Accepted trade-off, stated
  in the approval wording.
- Daily ceilings sum to 8,400/day across buckets, inside the
  Upstash free plan's 500k commands/month at one EVAL/request;
  refused requests also EVAL, so a sustained attack could burn
  commands faster than ceilings suggest — monitor usage after
  enablement.
- Real-phone unlock flow remains **[phone test]**, unclaimed.
- Preview currently runs with fail-closed on and the live proof
  incomplete: if Redis is in fact not answering, Preview unlock
  will 429-global until fixed or rolled back (steps above).
  Production is unaffected either way.
