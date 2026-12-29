import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const cfg = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
test("Permissions-Policy broad deny, microphone=(self) preserved", () => {
  assert.ok(cfg.includes("camera=(), microphone=(self), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), midi=(), display-capture=()"));
});
test("API Cache-Control no-store on /api/:path*", () => {
  assert.ok(cfg.includes('source: "/api/:path*"'));
  assert.ok(cfg.includes('{ key: "Cache-Control", value: "no-store" }'));
});
