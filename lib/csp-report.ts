/**
 * CSP violation report sanitiser (Dec 26, 2026 enforce-readiness).
 *
 * The full CSP ships REPORT-ONLY; until now violations were
 * console-only, so no soak evidence could accumulate. Browsers now
 * POST reports to /api/csp-report (report-uri in next.config.ts).
 * This module reduces a report to an allowlisted, log-safe shape:
 * directive + disposition + blocked/document ORIGIN only. Paths,
 * queries, fragments, source files and line numbers are dropped —
 * document URLs can carry doc names, and nothing here needs them
 * to decide the enforce allowlist. Unknown/malformed input yields
 * null (the route still answers 204; a report endpoint must never
 * error back at the browser).
 */
export interface SanitisedCspReport {
  directive: string;
  disposition: "report" | "enforce" | "unknown";
  blockedOrigin: string;
  documentOrigin: string;
}

const DIRECTIVE_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** Origin only; keywords like "inline"/"eval"/"data" pass as-is. */
function originOnly(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "unknown";
  if (/^(inline|eval|data|blob|self)$/.test(value)) return value;
  try {
    return new URL(value).origin.slice(0, 128);
  } catch {
    return "unknown";
  }
}

export function sanitiseCspReport(input: unknown): SanitisedCspReport | null {
  if (!input || typeof input !== "object") return null;
  // Legacy report-uri shape: { "csp-report": { ... } }
  const raw = (input as Record<string, unknown>)["csp-report"];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const directiveRaw =
    typeof r["effective-directive"] === "string"
      ? r["effective-directive"]
      : typeof r["violated-directive"] === "string"
        ? r["violated-directive"].split(/\s+/)[0]
        : "";
  const directive = DIRECTIVE_RE.test(directiveRaw) ? directiveRaw : "unknown";
  const disposition =
    r["disposition"] === "report" || r["disposition"] === "enforce"
      ? r["disposition"]
      : "unknown";
  return {
    directive,
    disposition,
    blockedOrigin: originOnly(r["blocked-uri"]),
    documentOrigin: originOnly(r["document-uri"]),
  };
}

export function logCspReport(
  report: SanitisedCspReport,
  logger: (line: string) => void = (l) => console.log(l),
  now: number = Date.now(),
): void {
  logger(
    JSON.stringify({
      event: "fusionai_csp_report",
      ts: new Date(now).toISOString(),
      ...report,
    }),
  );
}
