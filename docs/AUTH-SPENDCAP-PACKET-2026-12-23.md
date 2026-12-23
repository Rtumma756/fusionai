# FusionAI — auth + spend-cap packet (Dec 23, 2026)

Branch: `fusionai-auth-spendcap-20261223` (from `origin/main`
`5917cfe`). **Branch-ready only: nothing provisioned, no env vars
set, no promotion, no migration, no spending, no sending.** The
free no-account demo is unchanged until an operator flips the
flags below with Rakesh's approval.

## What was built (all flag-off by default)

1. **Shared access-code gate** — `lib/auth-gate.ts`.
   `FUSIONAI_AUTH_MODE=required` enables it; then
   `FUSIONAI_ACCESS_CODE` (≥12 chars) and
   `FUSIONAI_SESSION_SECRET` (≥32 chars) are required. Required
   but missing/short = **fail closed**: spend routes return 503
   `auth_not_configured` instead of running open. Flag parsing is
   fail-closed too (fix round): only `required` enables and only
   empty/`off`/`disabled`/`false`/`0` disable (trimmed,
   case-insensitive) — any other non-empty value (`on`, `true`,
   `1`, a typo) is `misconfigured` and also 503s, never silently
   open. Unlock exchanges the code for an HMAC-SHA256-signed,
   12h-expiring session cookie (`fusionai_access`, httpOnly,
   SameSite=Lax, Secure in production, timing-safe compares,
   WebCrypto). The signed message includes a SHA-256 fingerprint
   of the access code, so **rotating the code OR the session
   secret revokes every outstanding session** immediately (fix
   round; previously code rotation alone left sessions valid
   until expiry).
   **Honest scope: this is a shared access code, NOT per-user
   auth.** No accounts, no user database, no identity, per-person
   quotas, revocation, or audit — rotating the code/secret is the
   only revocation. It is a spend gate for a closed Beta, not an
   account system.
2. **`/api/auth`** — `GET` status `{mode, authenticated, configured}`
   (no secrets), `POST {code}` same-origin + 1 KB body cap +
   `auth` rate-limit bucket (5/min/IP, 1,000/day global ceiling in
   shared mode), generic 401 on a wrong code, `DELETE` clears the
   cookie. Mode off: POST is an honest no-op and sets no cookie.
3. **All 7 spend routes gated before the rate limiter / any model
   call** (`chat`, `edit`, `convert`, `parse-pdf`, `genie-ask`,
   `genie-tts`, `genie-live-token`): 401 `access_required` /
   503 `auth_not_configured`, sentence shape for Chat/Docs/Genie-ask
   clients, code shape for Genie TTS/token — matching each route
   family's existing error shape. Default off = zero behaviour
   change. (`GET /api/genie-live-token` configured-check is not a
   spend route and is unchanged; it returns booleans only.)
4. **Spend-cap hole fixed** — `RATE_LIMIT_FAIL_CLOSED=1` previously
   only refused when Redis was configured-but-erroring; if Redis
   was never provisioned it silently fail-opened to per-instance
   counting. Now fail-closed + unconfigured (including partial
   config, e.g. URL without token) refuses 429 `scope:"global"`,
   `mode:"unconfigured"`. Parsing is fail-closed too (fix round):
   only `1` is the documented on value and only
   empty/`off`/`disabled`/`false`/`0` switch it off — any other
   non-empty value (`true`, `on`, a typo) is treated as ON.
   Default (flag unset) keeps the documented fail-open for the
   free demo — still **not a guaranteed spend cap** and copy must
   keep saying so. **Note: the auth unlock route shares this
   limiter (bucket `auth`), so fail-closed with Redis
   unconfigured/down also refuses unlock attempts (429) — nobody
   can newly unlock until Redis is back; provision and prove
   Redis before setting the flag (step 4).**
5. **UI** — `components/AccessGate.tsx` on `/app` only: renders
   nothing unless status is required + unauthenticated (free-demo
   copy/experience unchanged when off). Premium card, one labelled
   password field + Unlock CTA (design-templates P2), inline
   error, 44px+ targets, 390px fit, honest "shared access code,
   not an account" copy, misconfigured state shown as paused.
6. **Tests** — `tests/auth-spendcap.spec.ts`: off allows, required
   no-cookie 401, valid/invalid/expired/tampered/wrong-secret
   cookie, misconfigured fail-closed, fail-closed-unconfigured
   limiter (incl. partial config), auth bucket limits, gate-before-
   limiter wiring in all 7 routes, live flag-off `/api/auth` +
   no-notice/no-overflow on `/app` at 390px.

## Exact provisioning approvals still needed (NOT done here)

In order; each is a separate approval gate:

1. **Preview trial of the gate:** set on Preview only —
   `FUSIONAI_AUTH_MODE=required`, `FUSIONAI_ACCESS_CODE` (operator-
   chosen, ≥12 chars, shared out-of-band, never committed),
   `FUSIONAI_SESSION_SECRET` (≥32 random chars). Redeploy Preview,
   run unlock/lock + 401/503 checks live, independent tester
   verdict. Note: enabling the gate ends the no-account demo for
   that environment — a product decision, not just config.
2. **Production gate (only if approved):** same 3 env vars on
   Production (different code/secret from Preview), redeploy,
   verify live, rollback = unset `FUSIONAI_AUTH_MODE` + redeploy.
3. **Shared limiter in Production:** confirm/set Upstash
   `KV_REST_API_URL`/`KV_REST_API_TOKEN` for the Production
   environment (Preview resource exists since Dec 20; Production
   state must be verified in Vercel before assuming — do not
   duplicate-provision). Counters are already namespaced
   `rl:<env>:`.
4. **Fail-closed spend cap:** set `RATE_LIMIT_FAIL_CLOSED=1`
   (Preview first, then Production) **only after** step 3 is
   proven — with the Dec 23 fix, setting it before Redis exists
   refuses all spend routes (by design) **and locks the auth
   unlock route too** (`POST /api/auth` is rate-limited through
   the same limiter), so nobody can newly unlock while Redis is
   unconfigured/down. Accept the trade-off: a Redis outage then
   pauses the app, unlock included, instead of fail-opening.
5. **Provider budget caps:** before any card/paid tier, set
   budget alerts/caps on every provider key (Gemini, Groq,
   OpenRouter, and any cascade provider ever keyed). The limiter
   bounds request counts, not dollars.
6. **Real per-user auth decision (still owed before paid tier):**
   the access-code gate does not satisfy this. Decide + provision
   per-user auth (design doc recommendation: Auth.js magic link,
   free/self-hosted) with privacy review (identity data stored,
   retention), per-account quotas, and account recovery — separate
   approval, separate build.
7. **Promotion:** this branch merging/promoting to production is
   its own approval (Preview ≠ production), after independent
   QA/tester pass on the exact Preview.

## Residuals / honest limits

- Shared code = shared identity: anyone with the code can spend
  within the limiter ceilings; a leaked code needs rotation
  (rotation now revokes outstanding sessions immediately).
- Limiter ceilings bound requests, not provider dollars; fail-open
  default remains until approval step 4.
- No per-user anything: no quotas, revocation, audit, or recovery.
- Real-phone unlock flow (iOS Safari cookie behaviour) is
  **[phone test]** — not claimed from desktop tests.
