import { NextResponse } from "next/server";
import { logCspReport, sanitiseCspReports } from "@/lib/csp-report";
import { checkRateLimit } from "@/lib/rate-limit";
import { readJsonBody } from "@/lib/request-guard";

/**
 * POST /api/csp-report — collector for the REPORT-ONLY CSP
 * (Dec 26, 2026). Evidence-gathering only: nothing is blocked,
 * quota/auth flags are untouched, and no report content is stored
 * beyond a sanitised structured log line (directive + origins;
 * see lib/csp-report.ts). Unauthenticated by necessity (browsers
 * send reports without credentials), so: 8 KB body cap, per-IP
 * rate limit, and always 204 — never error back at the browser,
 * never reflect input.
 */
export const dynamic = "force-dynamic";

const NO_CONTENT = () => new NextResponse(null, { status: 204 });

export async function POST(req: Request) {
  // Generous for a real page load's burst of violations, tight
  // enough that the log cannot be flooded from one source.
  const limit = checkRateLimit(req, "csp-report", { limit: 60, windowMs: 60_000 });
  if (!limit.allowed) return NO_CONTENT();
  const read = await readJsonBody<unknown>(req, 8_192);
  if (!read.ok) return NO_CONTENT();
  // Legacy report-uri object or Reporting API array (capped in
  // the sanitiser); each report is one sanitised log line.
  for (const report of sanitiseCspReports(read.body)) logCspReport(report);
  return NO_CONTENT();
}
