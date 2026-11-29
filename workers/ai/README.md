# Cloudflare Workers AI — edit endpoint for FusionAI Docs

An optional layer (7) of the edit cascade. It is **code only — not
deployed**. The app calls it only when `WORKER_AI_URL` is set in Vercel;
with it unset the cascade skips it silently.

## What it adds

- **10,000 Neurons/day free** on the Cloudflare Workers Free plan, no
  card, resets 00:00 UTC. Llama 3.3 70B fp8-fast costs ~130 Neurons per
  short edit (~75 edits/day); the Worker falls back to Llama 3.1 8B
  (a few Neurons per call) when the 70B call fails, so volume is
  several hundred short edits/day on the small model.
- No API key lives in the Worker — the Workers AI binding is
  account-level. Do **not** enable the paid tier ($0.011/1,000 Neurons
  beyond the free allowance, $5/mo minimum) — the app treats a 429 as
  "move on to OpenRouter".

## Deploy (one command)

```bash
cd workers/ai
npx wrangler login      # once, with the free Cloudflare account
npx wrangler deploy     # prints https://fusionai-docs-ai.<subdomain>.workers.dev
```

## Wire it into the app

1. Copy the Worker URL from the deploy output.
2. In the Vercel dashboard for `ai-fiesta-prototype` → Settings →
   Environment Variables, add:
   - `WORKER_AI_URL` = `https://fusionai-docs-ai.<subdomain>.workers.dev`
3. Redeploy (or wait for the next push). The `/api/edit` route picks it
   up automatically; no code change needed.

## Optional hardening

- In `wrangler.toml`, uncomment the `[vars]` block and set
  `ALLOWED_ORIGIN = "https://ai-fiesta-prototype.vercel.app"` so the
  Worker only answers that origin (it is called server-to-server from
  `/api/edit`, so CORS is not strictly needed, but it is cheap defence).
- Check usage in the Cloudflare dashboard (Workers AI → Metrics) and
  watch the `cf-ai-neurons` response header if you ever add monitoring.
- Test it directly: `curl https://<worker>/health` → `{"ok":true}`, and
  `curl -X POST https://<worker>/edit -H 'Content-Type: application/json' -d '{"sectionText":"Hello world.","instruction":"Make it friendlier.","docKind":"docx"}'`.
