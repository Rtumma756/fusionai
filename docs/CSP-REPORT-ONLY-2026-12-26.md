# FusionAI CSP report-only staging (Dec 26, 2026)

Local/Preview only. NOT promoted, quota enforce NOT enabled
(`FUSIONAI_QUOTA_MODE` untouched, flag-off Preview
https://fusionai-cg79vq3g4-rtumma756.vercel.app unchanged),
no env change, no spend.

- Enforced CSP stays the safe subset (frame-ancestors/base-uri/
  object-src/form-action).
- New `Content-Security-Policy-Report-Only` carries the full
  script-src/connect-src policy (connect https:/wss: for BYOK +
  Genie Live; blob:/data: for WebLLM/media). Report-only never
  blocks; violations are console-only (no report-uri collector
  exists — stated, not hidden).
- Enforcing still needs: nonce/hash design, provider allowlist
  narrowing, violation-free soak incl. real-phone Genie/BYOK
  [phone test], tester pass, separate promotion approval.
- Residuals unchanged: personal codes are not real account auth;
  audit is structured-log only (no audit DB/alerting); real-phone
  unlock under enforce unclaimed.

## Update (later Dec 26): report collector
`report-uri /api/csp-report` added; collector is log-only,
sanitised (directive + origins, no paths/queries), 8 KB cap,
per-IP rate-limited, always 204. Enforced CSP unchanged;
quota/auth flags untouched. Enforce still needs: nonce/hash
design for Next inline bootstrap (or accept unsafe-inline with
documented risk), WebLLM wasm/eval + blob worker allowances,
BYOK provider-origin narrowing (today connect-src https:/wss:
is too broad to enforce meaningfully), Genie Live wss origin,
violation-free soak from collector logs incl. real-phone
Genie/BYOK [phone test], tester pass, separate approval.
