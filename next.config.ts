import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Security headers on every response (Dec 20, 2026 hardening
  // slice; Dec 21 audit added the CSP subset + DENY + COOP).
  // CSP is deliberately a safe subset only: frame-ancestors,
  // base-uri, object-src and form-action cannot break Next's
  // inline bootstrap, Genie Live websockets, BYOK direct-provider
  // fetches or on-device WebLLM. A script-src/connect-src policy
  // still needs its own nonce/hash + provider-allowlist design —
  // 'unsafe-inline'/'unsafe-eval' theatre is not shipped.
  // Tracked as a residual in QUALITY-BAR.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // No MIME sniffing of uploads/API responses.
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Clickjacking: nothing may frame the app (no embed use
          // case exists; DENY, tightened from SAMEORIGIN Dec 21).
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          // Isolate the browsing context group: no popup/OAuth flow
          // needs window.opener access to this app.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          // Don't leak full URLs (doc names never leave the
          // browser, but paths/queries shouldn't either).
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Genie needs the microphone (same origin only); the
          // app never uses camera, geolocation or payment APIs.
          {
            key: "Permissions-Policy",
            value: "camera=(), geolocation=(), payment=(), microphone=(self)",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
