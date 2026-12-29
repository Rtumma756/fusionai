import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Security headers on every response (Dec 20, 2026 hardening
  // slice; Dec 21 audit added the CSP subset + DENY + COOP).
  // CSP is deliberately a safe subset only: frame-ancestors,
  // base-uri, object-src and form-action cannot break Next's
  // inline bootstrap, Genie Live websockets, BYOK direct-provider
  // fetches or on-device WebLLM. Dec 26, 2026: a full
  // script-src/connect-src policy now ships REPORT-ONLY (below) so
  // violations surface in the console without breaking BYOK/WebLLM/
  // Genie; enforcing it still needs the nonce/hash + provider
  // allowlist design and a violation-free soak. Dec 26, 2026
  // (later): report-uri points at /api/csp-report, a sanitised
  // log-only collector, so soak evidence can accumulate.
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
          {
            // Report-only staging of the full policy (Dec 26, 2026):
            // connect-src https:/wss: covers BYOK direct-provider
            // fetches + Genie Live websockets; blob:/data: cover
            // WebLLM workers + generated media. Report-only never
            // blocks — it is evidence-gathering, not protection.
            key: "Content-Security-Policy-Report-Only",
            value:
              "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: wss: blob: data:; worker-src 'self' blob:; base-uri 'self'; object-src 'none'; form-action 'self'; report-uri /api/csp-report",
          },
          // Isolate the browsing context group: no popup/OAuth flow
          // needs window.opener access to this app.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          // Dec 28, 2026: CORP same-origin, matching the peer apps.
          // No cross-origin embedding use case exists (no og:image,
          // no CORS API, assets are same-origin), so nothing
          // legitimate loads this app's resources from another origin.
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          // Don't leak full URLs (doc names never leave the
          // browser, but paths/queries shouldn't either).
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Genie needs the microphone (same origin only); the
          // app never uses camera, geolocation, payment, usb,
          // bluetooth, serial, midi or display-capture APIs
          // (Dec 28, 2026 r7: broadened to the peer-app set).
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), midi=(), display-capture=()",
          },
        ],
      },
      {
        // Dec 28, 2026 r7: no API response may be cached by a
        // shared cache (auth/chat/convert/edit/genie/parse-pdf;
        // csp-report is a log-only collector whose response is
        // likewise uncacheable). No route sets a public/s-maxage
        // Cache-Control, so nothing cacheable-by-design is lost.
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
