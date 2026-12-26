# FusionAI per-user quota — enforce proof + flag-off restore (Dec 26, 2026)

Verdict: **PASS (Preview enforce proof), flag restored OFF. NOT promoted.**
Branch `fusionai-user-quota-20261225` @ `68a1987`. No production env
change, no migration, no spending, nothing sent. Design:
`docs/USER-QUOTA-DESIGN-2026-12-25.md`. No codes/secrets in this packet;
synthetic labels only (`synthq-a`, `synthq-b`).

## Prior local proof (executor report, Dec 26)

- `tsc`/build clean; regression 128/129 with 1 flake passing isolated.
- Local enforce HTTP probe **18/18**: atomic cap 3 (3 allowed / 7×429),
  per-user isolation, audit events, fail-closed Redis-down
  429 `quota_unavailable`, flag-off byte-identical auth shape.
  Shared-code (v1) identity refusal (403 `quota_identity_required`)
  is covered in this local probe; it was not re-run live because the
  real shared code was not used for this proof.

## Live Preview enforce proof (Dec 26, ~3:12–3:20 p.m. EST)

Preview deployment `dpl_CMvm4B1PZ4pAuKRmdAARvHYvrtH4`
(https://fusionai-op96s5wty-rtumma756.vercel.app, target null) with
Preview-only envs: `FUSIONAI_QUOTA_MODE=enforce`,
`FUSIONAI_USER_CODES` (sensitive, synthetic labels),
`FUSIONAI_USER_DAILY_QUOTA={"chat":3}`.

Pre-probe read-only check:

- Preview `GET /api/auth` →
  `{"mode":"required","authenticated":false,"configured":true,"quotaMode":"enforce","quotaConfigured":true}`
- Production https://ai-fiesta-prototype.vercel.app `GET /api/auth` →
  `{"mode":"off","authenticated":false,"configured":true}` (auth-off, unchanged)

Live burst probe **6/6 PASS**, invalid-body chat requests
(`messages: []`) so **zero provider spend** — allowed requests stop at
validation (400) after the quota check:

1. `synthq-a` unlock 200, `quotaMode=enforce`, `quotaConfigured=true`,
   chat usage 0/3 (real Redis).
2. 10 concurrent chat attempts: exactly **3 allowed (400)** —
   atomic cap held under concurrency.
3. Exactly **7 refused 429** `reason:"user_quota_exceeded"`,
   `scope:"user"`, `limit:3`, `remaining:0`, honest copy
   ("Your daily allowance for this feature is used up (3/day) — it
   resets at midnight UTC."), `Retry-After` > 0.
4. `synthq-a` usage after burst: used 3, remaining 0.
5. Isolation: `synthq-b` unlock 200, chat 400, usage used 1 / remaining 2
   — unaffected by `synthq-a` exhaustion.
6. No-cookie chat: 401 (access gate first).

## Flag-off restore (same session, immediately after proof)

1. Preview env `FUSIONAI_QUOTA_MODE` (id `GZiis60aa82uVqpX`) edited
   `enforce` → `off`, **target `["preview"]` only**.
2. Preview redeployed from branch @ `68a1987` via gitSource with
   **no target** (= Preview, never production):
   `dpl_2Ua7N1TE4dkWcMVWxPU19hqgDoMm`
   https://fusionai-hmhrrlsiy-rtumma756.vercel.app READY, target null.
   `GET /api/auth` →
   `{"mode":"required","authenticated":false,"configured":true}` —
   no quota fields, flag-off shape. Production still
   `{"mode":"off",...}`.
3. Synthetic envs **neutralised Preview-only** (not left live):
   `FUSIONAI_USER_CODES` (id `1dBMDQc7tQEtP3Sy`, sensitive) and
   `FUSIONAI_USER_DAILY_QUOTA` (id `V3licAWXFgGLSjZO`) both set to
   empty string, target `["preview"]`. Empty = not present in code
   (an empty JSON object would fail-closed unlock, so empty string is
   the correct neutral value). No env-delete tool exists in the
   connector, so empty-valued Preview envs remain as inert shells.
4. Final Preview redeploy (gitSource, no target) so the live snapshot
   itself carries flag-off + neutralised envs:
   `dpl_8RNSNMniMN8Fj5ZCDCzqfuSunfpz`
   https://fusionai-cg79vq3g4-rtumma756.vercel.app READY, target null.
   Branch alias
   https://fusionai-git-fusionai-user-quota-20261225-rtumma756.vercel.app
   serves the same flag-off shape.
5. Final verification:
   - Preview `GET /api/auth` →
     `{"mode":"required","authenticated":false,"configured":true}`
     (Preview access gate as before; no quota fields)
   - Synthetic `synthq-a` code unlock → **401 `invalid_access_code`**
     (synthetic credential no longer works anywhere)
   - Production `GET /api/auth` →
     `{"mode":"off","authenticated":false,"configured":true}` (unchanged)

**Final flag state: `FUSIONAI_QUOTA_MODE=off` (Preview), unset/off in
production. Enforce is OFF everywhere.**

## Residuals / honest limits

- Real-phone unlock under enforce: **[phone test] unclaimed** — proof
  was HTTP-level (local + live Preview), not a phone/browser UAT.
- Personal codes are **not real account auth** (no sign-up, email
  identity, reset, MFA); not sufficient alone for a paid tier/card.
  A leaked code spends that user's allowance until rotated.
- Audit is structured-log only (platform retention); no audit DB,
  no alerting.
- Fail-open fallback (Redis down + fail-closed off) counts
  per-instance — allowance, not a guaranteed spend cap. The
  fail-closed path was proven locally (18/18), not by taking live
  Redis down.
- Redis quota counters for the synthetic labels expire with the UTC
  day (+1h); no cleanup needed.
- Production promotion still needs its own approvals: real codes
  distribution, tester pass, separate promotion approval. This
  packet is Preview evidence only.
