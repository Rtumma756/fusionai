# FusionAI quality bar — the good aspects, kept

This file is the permanent record of what is good about FusionAI and must
never be lost to a new fix. Every item is covered by the regression suite
(`tests/`, run with `npm test`), and no fix or update ships unless the
suite is green. Items that can only be proven on the user's phone are
marked **[phone test]** — they are never claimed verified from a desktop
or CI run.
Last updated: Dec 25, 2026 (per-user quotas + audit, flag-off,
branch `fusionai-user-quota-20261225`, Preview only, NOT promoted
— item 16, `docs/USER-QUOTA-DESIGN-2026-12-25.md`). Previous:
Dec 24, 2026 (limiter refusal copy + failure logging, item 15). Previous: Dec 23, 2026
auth + spend-cap hardening, since promoted flag-off to production
(main @ f53c7a6) with the gate + fail-closed envs set on Preview
only; Production fail-closed is NOT enabled (item 14). Before that:
Dec 21, 2026
audit/fix slice (item 13, `docs/QA-REPORT-2026-12-21-audit.md`).
Production state: the Dec 19–20 slices (per-IP + shared Upstash
limiter with `rl:<env>:` namespacing, request guards, iOS
push-to-talk) ARE promoted to production (namespace limiter
promoted Dec 20–21, main @ c0fb38e). Promotion of any later slice
still needs its own separate approval; Preview ≠ production.
Live: https://ai-fiesta-prototype.vercel.app (also
fusionai-rtumma756.vercel.app)
Repo: https://github.com/Rtumma756/fusionai (Vercel Hobby, $0)

## Standing rules (never drop)

1. **Free now, no billing, no accounts, no database.** No paywall, no
   sign-up, no server-side storage of documents or chats. Free tiers
   only; never link a card to the demo project.
2. **Dashboard quality benchmark (user, Dec 5, 2026) — the ChatGPT
   "Matter financial intelligence" dashboard is the bar for every
   screen, dashboard, report and transition in this app, not just
   DocketCA** (see `~/workspace/docketca/DOCKETCA-MATTER-PAGE-REVIEW.md`
   and `~/workspace/docketca/DOCKETCA-FINANCIAL-INTELLIGENCE.md`):
   clean typography and hierarchy, generous spacing, restrained colour
   (one accent + muted neutrals, colour never the only signal), a
   visible value on every bar/segment, axes with units, every label
   fully legible at 390px (no truncated labels, no dropped labels, no
   clipped pills, no overflow), every figure computed live from the
   underlying data (never hard-coded showcase numbers), smooth
   transitions between screens and states. Audit with
   `scripts/audit-ui.mjs` (Playwright renders every screen at 390px
   and 1280px, screenshots to `/tmp/fusionai-audit/`). Gaps found and
   fixed Dec 5, 2026: the sticky mobile prompt form covered the Gemma
   provider line and the whole Mistral card at first paint (form is
   now in-flow on ≤640px); Docs toasts slid under the Genie FAB
   (toasts now sit at bottom 76px); the Genie FAB stayed visible
   under its own open panel (FAB hides while the panel is open);
   the Docs disclaimer was washed out over the photo (darker
   on-photo muted colour); mode switches and Docs steps swapped
   instantly (0.25s fade + rise, `prefers-reduced-motion` respected).
   Figures already live-derived before the audit: token meter, section
   char/token counts, words/cells changed, pending counts, "N of 3
   selected" — all computed from state, none hard-coded.
2. **Keep both modes.** Chat playground AND Docs studio, with a mode
   switcher. (User-approved Nov 29, 2026, 09:23 EST — "KEEP BOTH
   MODES".)
3. **Docs stay private by design.** Parsing is client-side; only the
   changed section ever goes to a model; preview-first — nothing is
   written to a file until the user accepts the change.
4. **Genie is Talk-only voice — voice, no typing, no typing fallback.**
   Talk conversations are never saved: the transcript is wiped when
   the call ends and nothing is stored.
5. **A model failing never kills the others.** Chat fan-out is one
   independent request per model; a 429 in one column is isolated to
   that column with its own Retry button.
6. **Limits are enforced, not suggested.** Max 3 models per prompt,
   4,000 prompt characters, 512 max output tokens, 25 MB upload cap.

## Proven good — landing page (front door)

Live Dec 6, 2026: the root URL is a W6 landing page
(`~/workspace/design-templates/TEMPLATES.md` pattern W6; Saasbright /
AppDrop section order). The app itself moved unchanged to **`/app`** —
its welcome screen, mode switcher, Chat/Docs, Genie and entry flow are
exactly as they were; the only new step is the landing page in front.

1. **Hero:** "Ask once. Compare free AI answers side by side." + one
   line of value + "Launch app" (→ `/app`, one click) and "How it
   works" anchor. Fan-out diagram uses the first 3 registry models.
2. **How it works in 3 steps:** Pick Chat or Docs → Ask once / upload
   → Compare answers / preview edits & download.
3. **Feature cards (6, short):** side-by-side compare, per-model
   isolation, preview-first Docs edits, Talk-only Genie, private by
   design, free.
4. **Free note:** "Free — no billing, no paywall" band + "Free · No
   account · No card" badge; closing CTA repeats "Launch app".
5. **Figures are derived, not hard-coded:** model names from
   `CHAT_MODELS`, "up to 3 per prompt" from
   `MAX_MODELS_PER_PROMPT`, "25 MB" from `MAX_FILE_BYTES`.
6. **Mobile-fit:** 390px no-overflow test; entrance is a 0.4s
   fade + rise, disabled for `prefers-reduced-motion`.

## Proven good — chat playground

1. **Fan-out to up to 3 free models, side by side.** Gemini 3.5
   Flash-Lite, GPT-OSS 120B (Groq), Gemma 4 31B `:free` (OpenRouter).
   Keys in Vercel: Gemini, Groq, OpenRouter. Mistral is in the
   registry but NOT configured — it must show a clear "not
   configured" state, never a silent failure.
2. **Per-column isolation.** One model's 429/401 shows only in its own
   column, with a Retry button; the other columns keep streaming.
   (README, Nov 19, 2026 build.)
3. **History lives in the visitor's own browser only**
   (localStorage). No shared state, no server history.

## Proven good — Docs studio

Verified Nov 29, 2026: `npm run build` passes; Playwright smoke
45/45 on the local production build; live-verified Nov 29 ~09:57 EST,
all checks passed.

1. **Both modes intact with a working mode switcher** — Chat
   untouched by the Docs rebuild.
2. **Client-side parsing (zero tokens, doc never leaves the browser):**
   PDF via pdf.js, DOCX via mammoth, XLSX via SheetJS.
3. **Only the changed section is sent** — capped at 16,000 chars
   (~4k tokens); larger sections are refused with a "split the
   section" hint, never silently truncated.
4. **Preview-first:** word-level diff (red strikethrough / green
   insert), per-change Accept / Reject; rejected changes never reach
   the file. Export (DOCX / PDF / XLSX) is a clean local rebuild.
5. **Edit cascade, cheapest first, stopping at the first success:**
   IndexedDB edit cache → on-device (opt-in only) → BYOK → Gemini
   rotation (Gemma 27B → 12B → 4B → Flash-Lite → Flash) → Groq →
   Requesty → NVIDIA NIM → Cloudflare Workers AI → OpenRouter `:free`
   → SambaNova → Cohere trial. Any layer that cannot run is skipped
   silently, never an error. If every layer fails: a clear "all
   layers failed" error, document and preview intact.
6. **IndexedDB storage + edit cache.** Working document auto-saved and
   auto-restored across reload ("fusionai-docs", v2); identical edits
   are never paid for twice ("cached · 0 tokens" badge, meter
   unchanged).
7. **BYOK works, browser-only.** The visitor's own key is stored only
   in their localStorage and calls the provider direct from the
   browser; the server is never called for a BYOK edit ("your key"
   badge).
8. **Upload cap 25 MB** — a 26 MB file is rejected with a plain
   message. (Was 10 MB; raised Nov 29.)
9. **Token meter is honest.** Counts only real API usage; cache and
   on-device cost 0. Estimates are labelled as estimates.
10. **Fallbacks fail cleanly.** `/api/parse-pdf` and `/api/convert`
    return 503 without their keys; Adobe PDF Services fallback is
    hard-capped at 500 transactions/month in code (≤ 4 MB files
    only). Gotenberg config exists but is NOT deployed. Optional keys
    NOT yet set in Vercel: REQUESTY, NVIDIA, SambaNova, Cohere,
    Adobe, Gotenberg, WORKER_AI_URL.
11. **Three-step Docs flow:** 1 Upload → 2 Edit → 3 Approve &
    Download, with limits stated in the UI.

## Proven good — Genie (Talk-only help assistant)

Live Dec 2, 2026 (commit `ab7221d`; Playwright suite 5/5 local;
live check: home HTTP 200, Genie markers in the shipped chunk,
`GET /api/genie-live-token` returns `{"configured":true}`).

1. **Talk-only panel:** no text input, no suggestion chips, "Talk
   only (voice)" path label, free-tier note visible, no console
   errors.
2. **Help stays instant, creation redirects.** Help questions are
   answered from the knowledge base with no model call; "write me a
   poem" redirects to Chat; general questions go to the models.
3. **Genie asks the models — one consolidated answer.** A non-help
   question fans out once and speaks a single consolidated answer,
   not three model answers in sequence. Out-of-scope questions are
   pre-filtered with no model call.
4. **Four optimizations live** (commit `335d1cf`): doc excerpt
   (bounded, ≤ 4,000 chars), pre-filter, word-boundary routing
   (no substring accidents — "pays attention" does not match "pay"),
   fast path. Runtime grounding verified 4/4 Dec 2 (chat use, 25 MB
   upload limit, edit-fails fallback chain, poem redirected to Chat).
5. **Document questions use only an excerpt.** The open document's
   excerpt (bounded, named) travels to `/api/genie-ask`; the document
   itself stays in the browser. With no document open: an honest
   error, no model call.
6. **Failures are passed through honestly, never invented.** A
   models-unavailable failure reaches the user as "I couldn't reach
   the models just now", not a made-up answer.
7. **Ephemeral talk.** The Talk transcript is wiped on End; after
   reload, no Talk text exists in localStorage, sessionStorage, or
   IndexedDB, and Genie holds no persisted history key.
8. **Mobile-fit.** 390px panel opens with no horizontal overflow.
9. **iOS push-to-talk browser-voice fallback (Dec 19, 2026 slice,
   promoted to production Dec 20–21).** iOS Safari allows recognition.start() only from
   a user gesture and ignores `continuous`, so on iPhone/iPad
   (including iPadOS desktop UA) Talk never auto-starts or
   timer-restarts: "Tap to talk" per utterance, mic primed with
   getUserMedia before start(), live "Heard: …" interim text, turns
   accumulate, plain-language errors (a non-gesture restart refusal
   is NEVER reported as a blocked mic; network names Wi-Fi/data),
   15s watchdog recovers the silent hang after audio playback.
   Desktop continuous recognition + auto-restart unchanged. Proven
   with stubbed recognition in Chromium; real iPhone mic behaviour
   is **[phone test]**.
10. **Per-IP rate limiting on the Genie routes (Dec 19, 2026 slice,
    promoted to production Dec 20–21).** In-memory sliding window, no accounts/auth
    wall (demo stays open): `/api/genie-live-token` and
    `/api/genie-ask` 15/min/IP, `/api/genie-tts` 30/min/IP; honest
    429 `{error:"rate_limited"}` + `Retry-After`, refused requests
    do not extend the wait, other IPs unaffected. Extended Dec 19
    (follow-on, promoted with it) to the Chat/Docs routes: `/api/chat`
    30/min/IP (one prompt fans out to ≤3 columns = 10 prompts/min),
    `/api/edit` 15/min/IP, `/api/convert` + `/api/parse-pdf`
    10/min/IP; those clients surface `error` verbatim, so their 429
    is a plain sentence + `reason:"rate_limited"` + `Retry-After`,
    refused before any provider/quota spend.
12. **Request guards (Dec 20, 2026 slice, promoted to production
    Dec 20–21).** All 7 API
    routes refuse cross-origin browser POSTs (403 `cross_origin`;
    no-Origin clients pass and stay bounded by the limiter — never
    claim otherwise), JSON bodies are byte-capped *while reading*
    (chat 256 KB, edit 128 KB, genie-ask 64 KB, genie-tts 32 KB,
    token 4 KB; multipart declared-size cap 4.5 MB) with honest
    413s, and /api/chat trims history to a 32,000-char total budget
    (oldest turns dropped, newest kept) so oversized "history"
    cannot burn provider tokens. Security headers on every
    response (nosniff, framing denial, strict referrer,
    microphone=(self), camera/geolocation/payment off). CSP subset
    added Dec 21 (item 13); a script-src policy still needs its own
    nonce/hash design, not 'unsafe-inline' theatre.
    Honest copy: per-visitor fair-use allowance, explicitly not a
    guaranteed global cap (landing, Chat sidebar, Genie limits
    answer). Auth design + shared limiter:
    `docs/auth-and-shared-limiter-design.md` — shared limiter
    built and, Dec 20, provisioned free Preview-only and proven
    live (see Known risk); auth still unbuilt/unapproved.
11. **Live model allowlist (Dec 19, 2026 slice, promoted to
    production Dec 20–21).**
    Gemini 4 Live primary with seamless gemini-3.8-live fallback
    (same voice "Kore"); the token route mints ONLY for those two
    models — any other model is 400 `model_not_allowed`, so a token
    can never be pointed at an arbitrary/paid model.

13. **Audit fixes (Dec 21, 2026 slice, Preview only — NOT promoted).**
    Beta label in title/metadata, landing badge/brand/footer and
    the /app badge (standing rule: all products are Beta; it was
    missing). Safe CSP subset on every response
    (`frame-ancestors 'none'; base-uri 'self'; object-src 'none';
    form-action 'self'` — cannot break Next inline bootstrap,
    Genie Live websockets, BYOK direct-provider fetches or
    on-device WebLLM), `X-Frame-Options: DENY` (was SAMEORIGIN;
    no embed use case), `Cross-Origin-Opener-Policy: same-origin`.
    Touch targets raised to >=44px (mode switcher at all widths,
    column Stop/Copy, history close, Home link, landing nav links,
    Genie close/FAB/talk/summary, Bootstrap buttons incl. btn-sm,
    expandable summaries) and a global `:focus-visible` outline.
    Regression: `tests/audit-20261221.spec.ts` (headers, Beta,
    favicon/metadata, zero overflow at 390/768/834/1280 across
    landing/chat/docs/Genie panel, touch targets, bounded API
    refusals). Residuals: no script-src/connect-src CSP yet, no
    auth, fail-open limiter is not a guaranteed spend cap, real
    iPhone mic **[phone test]** unclaimed.

14. **Access-code gate + spend-cap fail-closed fix (Dec 23, 2026
    slice, promoted flag-off to production Dec 23, main @ f53c7a6;
    gate envs Preview-only, Production gate off).**
    `FUSIONAI_AUTH_MODE=required` (+ `FUSIONAI_ACCESS_CODE` ≥12,
    `FUSIONAI_SESSION_SECRET` ≥32) makes all 7 spend routes require
    an HMAC-SHA256-signed 12h httpOnly SameSite=Lax session cookie
    (Secure in production) BEFORE the limiter/model; required-but-
    misconfigured fails closed 503 (incl. an unrecognised
    `FUSIONAI_AUTH_MODE` value — only `required` enables, only
    empty/off/disabled/false/0 disable; fix round), no/invalid/
    expired/tampered cookie is 401 in each route family's error
    shape. Session HMAC binds a fingerprint of the access code,
    so rotating code OR secret revokes outstanding sessions. `/api/auth`
    GET/POST/DELETE (same-origin, 1 KB cap, `auth` bucket 5/min/IP +
    1,000/day shared ceiling, generic 401, no secrets returned);
    `/app` unlock notice renders only when required+unauthenticated
    (P2 pattern, 44px+, 390px, honest "shared access code, not an
    account" copy). **This is a shared code, NOT per-user auth** —
    no accounts/identity/quotas/revocation; real per-user auth
    provisioning is still owed before any paid tier (packet lists
    exact approvals). Spend-cap hole fixed:
    `RATE_LIMIT_FAIL_CLOSED=1` now also refuses 429-global when
    Redis is unconfigured/partial, not only when erroring (any
    unrecognised non-empty value counts as on; only
    empty/off/disabled/false/0 disable — and fail-closed also
    locks the auth unlock route, packet step 4); default
    fail-open unchanged and still not a guaranteed spend cap.
    Default off = zero behaviour change for the free demo, proven
    live in `tests/auth-spendcap.spec.ts`. Real-phone unlock is
    **[phone test]**. Dec 24, 2026: `RATE_LIMIT_FAIL_CLOSED=1` was
    set on Preview only and Preview redeployed; the live wrong-code
    probe that would prove real Upstash EVAL under fail-closed did
    not complete (request/approval timeout, twice), so Production
    fail-closed remains NOT enabled pending that proof + item 15.

15. **Limiter refusal copy + failure logging (Dec 24, 2026 slice,
    Preview-first, NOT promoted).** A fail-closed refusal because
    Redis is unconfigured/erroring now carries refusal reason
    `limiter_unavailable`: sentence routes say "temporarily
    paused — please retry shortly" (never the daily-ceiling
    "allowance used up, try tomorrow" copy, which is kept only for
    a real daily ceiling) and Genie routes report
    `reason:"limiter_unavailable"` (not `daily_limit`); per-IP
    refusals keep `too_many_requests`. Every shared-limiter
    failure (Redis error, or fail-closed unconfigured) emits one
    structured log line (`fusionai_rate_limit_unavailable`:
    bucket, namespace, kind, error class/status, fail-closed
    decision — never URL, token, IP, or error message), so
    fail-open masking is diagnosable from server logs. Covered by
    `tests/limiter-copy-logging.spec.ts`.

16. **Per-user quotas + audit (Dec 25, 2026 slice, flag-off,
    Preview only — NOT promoted, no production env change).**
    Optional per-user access codes (`FUSIONAI_USER_CODES` JSON
    label->code, labels `[a-z0-9_-]{1,32}`, codes >=12, unique,
    != shared code, max 100; invalid = fail-closed) unlock a v2
    signed session carrying the user label; rotating/removing one
    user's code revokes only that user, shared v1 sessions
    unchanged. `FUSIONAI_QUOTA_MODE=enforce` (only value that
    enables; empty/off/disabled/false/0 = off default, anything
    else 503 fail-closed) requires auth required+configured +
    valid user codes, else 503 `quota_not_configured`; a shared
    session under enforce is 403 `quota_identity_required`.
    Per-user daily allowances (chat 300, edit/genie-ask/
    genie-live-token 100, genie-tts 200, convert/parse-pdf 20;
    `FUSIONAI_USER_DAILY_QUOTA` JSON override) counted atomically
    in the same Redis/namespace as the limiter
    (`quota:<env>:<bucket>:user:<label>:<UTC-day>`, refused
    consumes nothing), checked after identity and before the
    shared limiter; Redis down follows `RATE_LIMIT_FAIL_CLOSED`
    (429 `quota_unavailable` vs per-instance fallback — allowance,
    not a spend cap). 429 `user_quota_exceeded` scope=user +
    Retry-After to UTC midnight. Audit: one structured
    `fusionai_audit` log line per unlock/quota decision (label,
    bucket, decision, limit/remaining — never codes/IPs/prompts);
    log-retention only, no audit DB. Still NOT an account system
    and not a substitute for real per-user auth before a paid
    tier. Covered by `tests/user-quota.spec.ts`; design +
    rollout/residuals in `docs/USER-QUOTA-DESIGN-2026-12-25.md`.
    Preview enforce proof (synthetic codes env) and real-phone
    unlock **[phone test]** still owed, separately approved.

## Known risk — not a good aspect (do not hide it)

- **FusionAI is still EXPOSED in production: no auth enabled.**
  Dec 23, 2026: the shared access-code gate + fail-closed spend-cap
  fix (item 14) were promoted flag-off to production (main @
  f53c7a6); the gate envs and (Dec 24) `RATE_LIMIT_FAIL_CLOSED=1`
  are set on Preview only, Production fail-closed is NOT enabled,
  and the live Preview EVAL proof under fail-closed is still open
  (probe timeouts), so production remains the open free demo with
  fail-open limiting until Rakesh approves the packet's
  provisioning steps. The gate is a shared
  code, not per-user auth. Cost is $0 today because
  only free tiers are wired and no card is linked. The Dec 19 slice
  bounds bursts on the Genie routes with an in-memory per-IP limiter
  (item 10 above), but that state is per server instance, resets on
  cold start/redeploy, and is not shared across instances — it
  blunts one IP's burst, it is not a global cap. All seven API
  routes now carry the limiter (item 10); there is still no auth.
  Dec 20 request guards (item 12) close cross-site browser abuse
  and unbounded-body / history token burn. The shared Redis
  limiter (promoted to production Dec 20–21) bounds non-browser
  clients too, namespaced `rl:<env>:` so Preview bursts cannot
  consume production ceilings. Any future paid tier or linked card
  MUST land with auth + a shared/distributed limiter first
  (design: `docs/auth-and-shared-limiter-design.md`). Dec 20,
  2026: Rakesh approved free Upstash provisioning; the shared
  limiter code is built (all 7 routes, per-IP sliding window +
  global daily ceiling in Redis when `KV_REST_API_*` is set,
  fail-open to per-instance otherwise — documented in
  `lib/rate-limit.ts`, still NOT a guaranteed spend cap).
  Dec 20, 2026 later: free Upstash resource
  `upstash-kv-green-kite` (iad1, no card) provisioned Preview-only
  (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, target preview only);
  Preview redeployed and live burst PROVED shared counting:
  convert global daily ceiling hit at exactly 200 allowed
  (65 earlier + 135 in final burst), then 429 scope=global.
  Actual 429 body: `{"error":"Today's free-tier fair-use
  allowance for this feature is used up — please try again
  tomorrow.","reason":"rate_limited","scope":"global",...}` —
  scope=global can only come from the Redis script (per-instance
  fallback has no daily counter), so shared Redis counting is
  proven; instance spread was not directly logged, and per-IP
  follows from the same atomic EVAL. Copy is conditional on
  sharedLimiterConfigured() so it stays true per-environment,
  with "normally" for the fail-open case. Production KV was
  provisioned and the shared + namespaced limiter promoted to
  production Dec 20–21 (main @ c0fb38e). Still no auth, still
  NOT a guaranteed spend cap: on Redis failure it fails open to
  per-instance counting.
  Dec 20, 2026 namespace fix (Preview slice): with Preview and
  Production sharing one Upstash resource, un-namespaced keys
  let Preview bursts consume Production's daily ceilings.
  Counters are now keyed `rl:<env>:<bucket>:...` (namespace =
  RATE_LIMIT_NAMESPACE override → VERCEL_TARGET_ENV →
  VERCEL_ENV → "unknown", never NODE_ENV, never defaulting to
  production); limits/ceilings/429/fail-open unchanged, mock-
  Redis tests prove distinct keys and no cross-consumption.
  Promoted to production Dec 20–21: production counts under
  `rl:production:...`, Preview under its own namespace — the
  two can no longer consume each other's ceilings.
  (Product-ideas finding, Nov 21, 2026; narrowed Dec 19–20, 2026,
  not closed.)

## Pending / unresolved — not proven good

- **Talk-only rollout status is conflicted — do not silently
  resolve.** The Dec 2 record says Talk-only Genie is DONE + LIVE
  (commit `ab7221d`, pushed to main). A separate Dec 2 note holds it
  under a review condition: do not enable it until the FusionAI core
  proves better than using the models directly. The rollout brief
  also described it as blocked / uncommitted in
  `~/workspace/fusionai-rebuild`; checked Dec 3, that directory is
  clean at the same HEAD (`335d1cf`) — no uncommitted work was found
  there. The go-ahead question stays open until the user decides.
- **iOS push-to-talk on a real iPhone is unproven** — stubbed
  Chromium only so far; mic priming, gesture-only start and the
  watchdog need his phone. **[phone test]**
- **Real voice on his phone is unproven.** Genie was verified with a
  stubbed transport + fake token. The Live path against the real key,
  mic capture, voice naturalness, and latency are **[phone test]**.
- **User's word Dec 2:** "will come back to fusion AI later.. for
  now genie is ok" — superseded Dec 21, 2026: Rakesh approved
  this audit/fix round (Preview only, promotion separate).

## Phone-test items (never claim verified without his phone)

- Genie Talk: real voice, Live path against the real key, latency and
  naturalness on his phone.
- Genie browser-voice fallback on iPhone Safari: tap-to-talk per
  utterance, mic priming, plain errors, no silent hang after a reply.
- Docs studio end-to-end on his phone: upload → edit → preview →
  accept → download (PDF / DOCX / XLSX).
- 390px layout and mode switcher on his phone (desktop Playwright
  covers 390px width only as a smoke check).

## Process rule (user, Dec 3, 2026 — cross-product rollout)

New fixes must never compromise the basics. Regression test cases run
after EACH fix or any update to hold the good aspects above. The
suite is the gate: **no fix or update ships unless the regression
suite is green.**

- Automated gate: `npm test` (Playwright: `tests/genie.spec.ts` +
  `tests/regression.spec.ts` + `tests/genie-ios-rate-limit.spec.ts`)
  against a local production build.
  Dec 21, 2026: audit suite added (`tests/audit-20261221.spec.ts`);
  full run **94/94 green** on the local production build
  (`FUSIONAI_TEST_PORT=3107 npm test`), `npx tsc --noEmit` clean,
  `npm run build` passing. Dec 20, 2026: request-guard suite
  added (`tests/request-guard.spec.ts`);
  Dec 19, 2026: **50/50 green** (19 genie + 15 regression + 16
  iOS/rate-limit incl. 4 Chat/Docs burst tests; was 46/46 earlier Dec 19), plus `npx tsc --noEmit` clean
  and `npm run build` passing. One docs-toast overlap test flaked
  once in a full run and passed alone and in the rerun — watch it.
  If port 3000 is taken by another app's server, run
  `FUSIONAI_TEST_PORT=3100 npm test`.
- Live smoke check after every deploy: `node scripts/smoke-live.mjs`
  (homepage 200, both modes present, Launch app links to `/app`,
  `/app` 200, Genie token route configured).
- Phone-test items above are checked by him, on his phone, and only
  then marked verified.

17. **CSP report-only staging (Dec 26, 2026, local only — NOT
    promoted, quota enforce NOT enabled).** Full script-src/
    connect-src policy ships as `Content-Security-Policy-Report-Only`
    (connect https:/wss: for BYOK + Genie Live; blob:/data: for
    WebLLM/media); enforced CSP remains the safe subset. Report-only
    never blocks and has no collector (console-only, honest).
    Enforcing needs nonce/hash + provider narrowing + violation-free
    soak incl. real-phone [phone test]. Evidence: build green,
    Playwright audit+quota 24/24, 390/1280 overflow 0.
    `docs/CSP-REPORT-ONLY-2026-12-26.md`.
