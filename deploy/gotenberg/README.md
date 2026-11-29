# Gotenberg — last-resort conversion for FusionAI Docs

The final step of the **parse cascade**: client-side parse → Adobe PDF
Services fallback (PDFs only) → Gotenberg (DOCX/XLSX the browser could
not read, converted to PDF and parsed again client-side). It is
**config only — not deployed**. The app calls it only when
`GOTENBERG_URL` is set in Vercel; with it unset the cascade ends at
Adobe.

## What it adds

- **Unlimited conversions/month** (no per-document quota) — limited
  only by Render Free's 512 MB RAM / 0.1 CPU and the 15-minute idle
  sleep (~60 s cold start). Gotenberg runs LibreOffice + Chromium, so
  it handles legacy/odd DOCX and XLSX files the browser libraries
  cannot read, converting them to PDF for the browser to parse.
- It does **not** OCR scanned PDFs — Adobe is the fallback for those.
- Never send a document marked confidential to a public demo instance
  (`demo.gotenberg.dev`); only ever use your own authenticated service.

## Deploy (Render Free, no card)

1. Render Dashboard → New → **Blueprint** → connect the `fusionai`
   repo (branch `main`). Render reads `deploy/gotenberg/render.yaml`
   and creates the `fusionai-gotenberg` service.
2. Wait for the first deploy to finish (a few minutes on first pull).
   Note the service URL, e.g.
   `https://fusionai-gotenberg.onrender.com`.
3. Render Dashboard → the service → Environment → copy the generated
   `GOTENBERG_API_BASIC_AUTH_PASSWORD` (username is `fusionai`).
4. In the Vercel dashboard for `ai-fiesta-prototype` → Settings →
   Environment Variables, add:
   - `GOTENBERG_URL` = `https://fusionai-gotenberg.onrender.com`
   - `GOTENBERG_USER` = `fusionai`
   - `GOTENBERG_PASSWORD` = the generated password
5. Redeploy (or wait for the next push). The `/api/convert` route picks
   it up automatically; no code change needed.

## Notes

- The app only sends files of 4 MB or less to Gotenberg (Vercel
  function body limit) and only after the browser parser has already
  failed on them, so normal uploads never touch it.
- Cold start: after 15 minutes idle the first conversion takes ~60 s.
  The app's `/api/convert` route allows up to 60 s for this. If the
  cold start bothers you, a scheduled ping to `/health` keeps it warm
  (or accept the wait — it is a last resort, not the main path).
- If you would rather not run a second service, skip this layer
  entirely — the app works fine without it.
