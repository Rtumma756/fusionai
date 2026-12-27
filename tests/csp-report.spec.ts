/**
 * CSP report collector (Dec 26, 2026) — sanitiser unit tests +
 * live endpoint checks. Report-only evidence gathering; quota/auth
 * flags untouched (flag-off shape asserted in user-quota.spec.ts).
 */
import { test, expect } from "@playwright/test";
import {
  logCspReport,
  sanitiseCspReport,
  sanitiseCspReports,
  MAX_CSP_REPORTS_PER_POST,
} from "../lib/csp-report";

const SAMPLE = {
  "csp-report": {
    "document-uri": "https://ai-fiesta-prototype.vercel.app/app?doc=secret-name",
    "violated-directive": "script-src 'self'",
    "effective-directive": "script-src",
    "blocked-uri": "https://evil.example/x.js?token=abc",
    disposition: "report",
    "source-file": "https://ai-fiesta-prototype.vercel.app/app",
  },
};

test.describe("sanitiseCspReport", () => {
  test("keeps directive + origins only, drops paths/queries", () => {
    expect(sanitiseCspReport(SAMPLE)).toEqual({
      directive: "script-src",
      disposition: "report",
      blockedOrigin: "https://evil.example",
      documentOrigin: "https://ai-fiesta-prototype.vercel.app",
    });
  });
  test("keyword blocked-uri passes through; junk becomes unknown", () => {
    const r = sanitiseCspReport({
      "csp-report": { "effective-directive": "style-src", "blocked-uri": "inline" },
    });
    expect(r?.blockedOrigin).toBe("inline");
    expect(r?.disposition).toBe("unknown");
  });
  test("malformed input yields null, never throws", () => {
    for (const bad of [null, 42, "x", {}, { "csp-report": "no" }, []]) {
      expect(sanitiseCspReport(bad)).toBeNull();
    }
  });
  test("hostile directive text is not logged verbatim", () => {
    const r = sanitiseCspReport({
      "csp-report": { "effective-directive": "x\nFAKE LOG LINE", "blocked-uri": "eval" },
    });
    expect(r?.directive).toBe("unknown");
  });
  test("log line is one JSON object with allowlisted fields", () => {
    const lines: string[] = [];
    logCspReport(sanitiseCspReport(SAMPLE)!, (l) => lines.push(l), 0);
    const parsed = JSON.parse(lines[0]);
    expect(parsed.event).toBe("fusionai_csp_report");
    expect(lines[0]).not.toContain("secret-name");
    expect(lines[0]).not.toContain("token=abc");
  });
});

test.describe("collector hardening (Dec 27)", () => {
  test("Reporting API array shape is sanitised the same way", () => {
    const out = sanitiseCspReports([
      {
        type: "csp-violation",
        url: "https://ai-fiesta-prototype.vercel.app/app?doc=secret-name",
        body: {
          effectiveDirective: "connect-src",
          blockedURL: "https://evil.example/socket?token=abc",
          documentURL: "https://ai-fiesta-prototype.vercel.app/app?doc=secret-name",
          disposition: "report",
          sourceFile: "https://ai-fiesta-prototype.vercel.app/app",
        },
      },
      { type: "deprecation", body: { id: "x" } },
      "junk",
      { type: "csp-violation", body: "no" },
    ]);
    expect(out).toEqual([
      {
        directive: "connect-src",
        disposition: "report",
        blockedOrigin: "https://evil.example",
        documentOrigin: "https://ai-fiesta-prototype.vercel.app",
      },
    ]);
  });
  test("array posts are capped; legacy object still yields one", () => {
    const many = Array.from({ length: 50 }, () => ({
      type: "csp-violation",
      body: { effectiveDirective: "img-src", blockedURL: "inline" },
    }));
    expect(sanitiseCspReports(many)).toHaveLength(MAX_CSP_REPORTS_PER_POST);
    expect(sanitiseCspReports(SAMPLE)).toHaveLength(1);
    expect(sanitiseCspReports({ nope: true })).toEqual([]);
  });
  test("scheme payloads reduce to keyword, never 'null' or payload", () => {
    for (const [blocked, want] of [
      ["data:text/html,<script>secret</script>", "data"],
      ["blob:https://evil.example/1234-uuid", "blob"],
      ["javascript:alert('secret')", "javascript"],
      ["chrome-extension://abcdef/page.html", "unknown"],
    ] as const) {
      const r = sanitiseCspReport({
        "csp-report": { "effective-directive": "script-src", "blocked-uri": blocked },
      });
      expect(r?.blockedOrigin).toBe(want);
    }
  });
  test("array csp-report and overlong URIs do not log noise", () => {
    expect(sanitiseCspReport({ "csp-report": [] })).toBeNull();
    expect(sanitiseCspReport([])).toBeNull();
    const r = sanitiseCspReport({
      "csp-report": {
        "effective-directive": "img-src",
        "blocked-uri": `https://evil.example/${"x".repeat(3000)}`,
      },
    });
    expect(r?.blockedOrigin).toBe("unknown");
  });
});

test.describe("POST /api/csp-report (live)", () => {
  test("accepts a report with 204 and no body", async ({ request }) => {
    const res = await request.post("/api/csp-report", { data: SAMPLE });
    expect(res.status()).toBe(204);
    expect(await res.text()).toBe("");
  });
  test("garbage and oversized bodies still get 204, never an error", async ({ request }) => {
    const garbage = await request.post("/api/csp-report", {
      data: "not json",
      headers: { "content-type": "application/csp-report" },
    });
    expect(garbage.status()).toBe(204);
    const big = await request.post("/api/csp-report", {
      data: { "csp-report": { "blocked-uri": "x".repeat(20_000) } },
    });
    expect(big.status()).toBe(204);
  });
  test("Reporting API array POST also gets 204 and no body", async ({ request }) => {
    const res = await request.post("/api/csp-report", {
      data: [
        {
          type: "csp-violation",
          body: {
            effectiveDirective: "script-src",
            blockedURL: "https://evil.example/x.js",
            documentURL: "https://ai-fiesta-prototype.vercel.app/",
            disposition: "report",
          },
        },
      ],
      headers: { "content-type": "application/reports+json" },
    });
    expect(res.status()).toBe(204);
    expect(await res.text()).toBe("");
  });
  test("report-only header points at the collector; enforced CSP unchanged", async ({ request }) => {
    const res = await request.get("/");
    const reportOnly = res.headers()["content-security-policy-report-only"] ?? "";
    expect(reportOnly).toContain("report-uri /api/csp-report");
    expect(reportOnly).toContain("script-src");
    const enforced = res.headers()["content-security-policy"] ?? "";
    expect(enforced).toContain("frame-ancestors 'none'");
    expect(enforced).not.toContain("script-src");
  });
});
