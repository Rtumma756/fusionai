# FusionAI QA report — Dec 21, 2026 audit/fix (Preview only)

Approved by Rakesh Dec 21, 2026, 3:41 p.m. EST. Branch
`fusionai-audit-fix-20261221` @ `3ff306f` (this report is a
docs-only follow-up commit on the same branch). **Not promoted, not
merged to main. Production untouched** (verified below).

- Preview: https://fusionai-j6kfsfis8-rtumma756.vercel.app
  (deployment `dpl_4EtdAyYxifknTj5q5asGEVTXjCrL`, READY,
  `target: null` = Preview, commit `3ff306f`)
- Production: https://ai-fiesta-prototype.vercel.app still serves
  main @ `c0fb38e` (deployment `dpl_F61iWDZrFxJC1J42Yya4uT8PsqoX`,
  `target: production`); live check still shows
  `X-Frame-Options: SAMEORIGIN` and no CSP — the audit changes are
  Preview-only until a separate promotion approval.
- Always free, no card/paid, synthetic only, no auth wall added.

## Audit scope and starting state (verified, not assumed)

Live production before the fix: `/` and `/app` 200; headers
nosniff / SAMEORIGIN / strict referrer / `microphone=(self)` /
HSTS present; **no CSP, no Beta label** in title, landing or app;
favicon 200. Code audit covered landing + `/app` chat/docs/Genie
panel at 390/768/834/1280px, touch targets, a11y basics, metadata,
and API refusal behaviour (cross-origin, invalid JSON, wrong
method, oversized body). Request guards, body caps, rate limits
and the `rl:<env>:` shared-limiter namespace (Dec 19–20) were
regression-tested, not rebuilt.

## Fixed

1. **Beta label** (standing rule: all products are Beta) — title
   `FusionAI (Beta) — …`, meta description + OpenGraph +
   applicationName, landing brand tag, hero badge
   `Beta · Free · No account · No card`, closing note, footer, and
   the `/app` badge `Beta · Free tier · No card`.
2. **Safe CSP subset** on every response:
   `frame-ancestors 'none'; base-uri 'self'; object-src 'none';
   form-action 'self'`. Deliberately no `script-src`/`connect-src`
   and no `'unsafe-inline'`/`'unsafe-eval'` theatre — this subset
   cannot break Next's inline bootstrap, Genie Live websockets,
   BYOK direct-provider fetches or on-device WebLLM.
3. **`X-Frame-Options: DENY`** (was SAMEORIGIN; no embed use case
   exists — no iframes in the app).
4. **`Cross-Origin-Opener-Policy: same-origin`** (no popup/OAuth
   flow needs `window.opener`).
5. **Touch targets ≥44px** — audit found ~24–40px controls: Genie
   close button (~24px, CSS module), mode switcher on
   desktop/tablet (~33px), column Stop/Copy, history close, Home
   link, landing nav links, Genie FAB/talk/summary, Bootstrap
   buttons incl. `btn-sm`, expandable summaries. All raised to
   ≥44px (FAB/talk 48px).
6. **Visible keyboard focus** — global `:focus-visible` outline
   (previously only a few controls had one).
7. **QUALITY-BAR.md** brought current: Dec 19–20 slices recorded
   as promoted to production (shared + namespaced limiter, main @
   `c0fb38e`), audit slice recorded as Preview-only (item 13),
   stale "Preview only / not promoted / no further work queued"
   lines corrected, residuals kept explicit.

No premium redesign: the existing HomeOS-level layout, photo hero,
cards and transitions were retained; only the gaps above changed.
Chat ≤3 models, Docs preview-first and per-column isolation are
unchanged and covered by the existing suite.

## Evidence

- `npx tsc --noEmit` clean; `npm run build` passes.
- Full suite `FUSIONAI_TEST_PORT=3107 npm test` against the local
  production build: **94/94 passed** (was 85; +9 in
  `tests/audit-20261221.spec.ts`: headers/CSP subset, Beta labels,
  favicon/metadata, zero horizontal overflow at
  390/768/834/1280px across landing + app welcome + chat + docs +
  open Genie panel, ≥44px touch targets at 390/1280px, bounded
  API refusals — cross-origin 403, invalid JSON 400, wrong method
  405, oversized 413, all pre-provider). Two pre-existing
  assertions updated for the intentional changes (landing badge
  text, DENY). No flakes in the final run; the first run's 5
  failures were the new spec's own wrong Genie selectors, fixed
  alongside the real ~24px close-button gap they exposed.
- Preview live (bounded, no quota burn): `/` 200 with CSP subset,
  `X-Frame-Options: DENY`, COOP, nosniff, strict referrer,
  `microphone=(self)`; title and badges show Beta; `/app` 200;
  `/favicon.svg` 200; `GET /api/genie-live-token` →
  `{"configured":true,"sharedLimiter":true}` (shared limiter
  active on Preview, namespaced away from production).
- One bounded cross-origin POST to the Preview was attempted for
  live 403 evidence but its approval timed out and it was **not
  performed**; the 403 behaviour is proven by the local suite
  (request-guard + audit specs) and was already live-proven in
  the Dec 20 slice. Re-run needs approval.

## Residuals (not fixed, not hidden)

- **No `script-src`/`connect-src` CSP yet** — needs a nonce/hash +
  provider-allowlist design (Next inline bootstrap, Genie Live
  websocket, BYOK direct-provider, WebLLM workers/models). The
  shipped subset is framing/base/object/form protection only.
- **No auth** — by design while free/no-card; auth is required
  before any paid tier or linked card.
- **Fail-open limiter is not a guaranteed spend cap** — on Redis
  failure it falls back to per-instance counting; honest copy
  retained on the landing page.
- **Real iPhone mic / Genie iOS push-to-talk unclaimed** —
  stubbed-Chromium proof only; **[phone test]** still owed.
  Genie remains Talk-only.
- Overflow/touch evidence is emulated (Playwright viewports),
  not a physical phone/tablet.
- Promotion, merge to main and any production change remain
  separate approvals. Recommendation: independent-tester pass on
  this Preview, then Rakesh's promotion decision.
