import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Security headers on every response (Dec 20, 2026 hardening
  // slice). No CSP yet: Next's inline bootstrap + the landing
  // imagery need a nonce/hash policy designed and tested on its
  // own — a rushed CSP that breaks the app or is riddled with
  // 'unsafe-inline' would be theatre. Tracked in QUALITY-BAR.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // No MIME sniffing of uploads/API responses.
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Clickjacking: only this origin may frame the app.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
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
