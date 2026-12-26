# FusionAI per-user quotas + audit — design & build record (Dec 25, 2026)

Status: **built flag-off, Preview only. NOT promoted, no production
env change, no spending.** Production stays the open free demo with
the Dec 23 gate + Dec 24 fail-closed slice exactly as recorded in
`QUALITY-BAR.md` items 14–15.

## Problem

The Dec 23 gate is a *shared* access code: everyone with the code
is indistinguishable, so there is no per-person allowance and no
audit trail. One heavy user can consume the whole global daily
ceiling (`DAILY_CAPS`) and starve everyone else; abuse cannot be
attributed or revoked per person. Real account auth (sign-up,
email identity, reset) is still owed before any paid tier — this
slice is the smallest honest step that gives per-user quotas and
audit without a database or accounts.

## Design

### Identity: per-user access codes (no accounts, no DB)

- `FUSIONAI_USER_CODES` — JSON object mapping an operator-chosen
  user label to a personal access code, e.g.
  `{"alice":"<12+ chars>","bob":"<12+ chars>"}`.
  Labels: `[a-z0-9_-]{1,32}` — use **opaque labels, never names or
  emails** (labels appear in audit logs and Redis keys).
  Max 100 users. Codes ≥12 chars, unique, and different from the
  shared code; any violation = invalid config, fail-closed.
- Unlock (`POST /api/auth`) compares the presented code against
  every configured code (timing-safe, no early exit). A personal
  code issues a **v2 session** (`v2.<exp>.<label>.<nonce>.<sig>`,
  HMAC-SHA256, 12h httpOnly cookie as before) whose signature
  binds the label and a fingerprint of that user's code:
  rotating/removing one user's code revokes only that user.
  The shared code still issues a v1 session (no identity).
- This is **not** an account system: no sign-up, password reset,
  or email identity, and copy never claims otherwise.

### Quotas

- Flag `FUSIONAI_QUOTA_MODE`: only `enforce` enables;
  empty/`off`/`disabled`/`false`/`0` disable (**default off = zero
  behaviour change**); any other value is misconfigured → 503
  fail-closed (same rule as the auth gate / fail-closed limiter).
- Enforce requires: auth gate `required` + configured, valid
  `FUSIONAI_USER_CODES`, valid overrides. Anything missing →
  503 `quota_not_configured` on spend routes and unlock.
- A shared-code (v1) session under enforce → **403
  `quota_identity_required`** (quotas on an indistinguishable
  session would be theatre). The /app unlock notice reappears
  inviting a personal code.
- Defaults (`USER_DAILY_QUOTAS`, per user per UTC day): chat 300
  (=100 full 3-model prompts), edit 100, genie-ask 100,
  genie-live-token 100, genie-tts 200, convert 20, parse-pdf 20 —
  a fair share of each global ceiling, so ~10–15 active users fit
  before the global cap binds and one user cannot take the day.
  Override partial JSON via `FUSIONAI_USER_DAILY_QUOTA`
  (e.g. `{"chat":500}`; unknown bucket / non-integer / <1 invalid).
- Order per request: origin guard → access gate (who) → **quota**
  → shared limiter (per-IP burst + global ceiling) → model.
  Quota-first means an out-of-allowance user cannot eat the
  global ceiling; the trade-off is a burst-refused request has
  spent one unit of the caller's own allowance (anti-hammering;
  likewise a body-validation 400 after the quota check has spent
  one unit — allowance counts attempts, not only model calls).
- Counting: same Upstash Redis + `rl`-style environment namespace
  as the limiter, key
  `quota:<env>:<bucket>:user:<label>:<UTC-day>`, one atomic EVAL
  (check-then-increment; refused consumes nothing), expires after
  the day. Redis down/unconfigured follows the existing
  `RATE_LIMIT_FAIL_CLOSED` decision: fail-closed → 429
  `quota_unavailable` ("temporarily paused", never "used up");
  otherwise per-instance counters (fair-use allowance, **not** a
  guaranteed spend cap — same honest limit as the limiter).
- Refusal: 429 `user_quota_exceeded`, `scope:"user"`, limit/
  remaining, `Retry-After` to UTC midnight; sentence copy on
  Chat/Docs routes, code shape on Genie routes (existing families).
- `GET /api/auth` (only when quota flag on) adds `quotaMode`,
  `quotaConfigured`, `userId`, and `quotaUsage` (per-bucket
  limit/used/remaining; `null` when the store cannot be read —
  never a fabricated zero). Flag-off status shape is unchanged.

### Audit

- One structured JSON log line per event (`lib/audit.ts`,
  `event:"fusionai_audit"`): `auth_unlock_success` (label or
  `shared`), `auth_unlock_failure`, `auth_unlock_misconfigured`,
  `quota_allowed`, `quota_refused`, `quota_misconfigured` — with
  timestamp, user label, bucket, decision, reason, limit/remaining.
- Allowlist-only fields, sanitised: **never** codes, tokens, IPs,
  prompts, or document text.
- Retention: platform runtime-log retention only; the Redis
  counters are the per-user/day usage record until expiry
  (day + 1h). No audit database (standing rule: no server-side
  storage beyond limiter counters). If durable audit is ever
  required (paid tier), that is a separate approved provisioning.

## Rollout (each step separately approved; none done by this slice)

1. This slice: code flag-off on Preview; live flag-off proof.
2. Preview enforce proof: operator sets Preview-only
   `FUSIONAI_USER_CODES` (synthetic labels) +
   `FUSIONAI_QUOTA_MODE=enforce` (auth + KV + fail-closed already
   Preview-only), redeploy Preview, burst one synthetic user to
   their cap, verify 429/audit/usage + other user unaffected.
   **Not done here** — it changes shared Preview state and locks
   Preview behind personal codes; needs explicit approval.
3. Production: only with the Dec 23 packet's provisioning
   approvals (real codes distribution, fail-closed proof, tester
   pass, separate promotion approval). Quotas do not replace
   real per-user auth before a paid tier/card.

## Residuals / honest limits

- Personal codes are bearer secrets shared out-of-band; a leaked
  code spends that user's allowance until rotated (rotation is
  instant revocation, above). No MFA, no reset flow.
- Fail-open fallback (Redis down + fail-closed off) counts
  per-instance and resets on cold start — allowance, not cap.
- Audit is log-only; log loss = audit loss. No alerting yet.
- Real-phone unlock under enforce is **[phone test]**.
