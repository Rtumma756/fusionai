# FusionAI — auth + shared limiter design (not built)

Status: design only, Dec 20, 2026. Nothing here is provisioned,
and nothing may be provisioned, promoted, or charged without
Rakesh's separate approval. FusionAI stays free, no account, no
card until he decides otherwise (QUALITY-BAR standing rule 1).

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
