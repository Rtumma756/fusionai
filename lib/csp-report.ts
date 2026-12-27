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

const SCHEME_KEYWORDS = new Set(["data", "blob", "javascript", "file", "about"]);

/** Origin only; keywords like "inline"/"eval"/"data" pass as-is.
 *  Non-http(s) URLs (data:/blob:/javascript: with payloads) reduce
 *  to their scheme keyword — URL.origin is the string "null" for
 *  those, which must never reach the log, and the payload must
 *  never be logged either. */
function originOnly(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return "unknown";
  }
  if (/^(inline|eval|data|blob|self)$/.test(value)) return value;
  try {
    const u = new URL(value);
    if (u.protocol === "http:" || u.protocol === "https:" ||
        u.protocol === "ws:" || u.protocol === "wss:") {
      return u.origin.slice(0, 128);
    }
    const scheme = u.protocol.replace(/:$/, "");
    return SCHEME_KEYWORDS.has(scheme) ? scheme : "unknown";
  } catch {
    return "unknown";
  }
}

function sanitiseFields(
  directiveRaw: unknown,
  dispositionRaw: unknown,
  blocked: unknown,
  document: unknown,
): SanitisedCspReport {
  const directive =
    typeof directiveRaw === "string" && DIRECTIVE_RE.test(directiveRaw)
      ? directiveRaw
      : "unknown";
  const disposition =
    dispositionRaw === "report" || dispositionRaw === "enforce"
      ? dispositionRaw
      : "unknown";
  return {
    directive,
    disposition,
    blockedOrigin: originOnly(blocked),
    documentOrigin: originOnly(document),
  };
}

export function sanitiseCspReport(input: unknown): SanitisedCspReport | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  // Legacy report-uri shape: { "csp-report": { ... } }
  const raw = (input as Record<string, unknown>)["csp-report"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const directiveRaw =
    typeof r["effective-directive"] === "string"
      ? r["effective-directive"]
      : typeof r["violated-directive"] === "string"
        ? r["violated-directive"].split(/\s+/)[0]
        : "";
  return sanitiseFields(
    directiveRaw,
    r["disposition"],
    r["blocked-uri"],
    r["document-uri"],
  );
}

/**
 * All reports in one POST body, capped. Accepts the legacy
 * report-uri object above and the Reporting API shape browsers
 * send to a `report-to` endpoint:
 *   [{ "type": "csp-violation", "body": { "effectiveDirective",
 *      "blockedURL", "documentURL", "disposition", ... } }, ...]
 * Non-CSP report types and malformed entries are dropped. The
 * header still uses report-uri only; this is collector readiness
 * so a future report-to switch needs no collector change and the
 * soak never silently drops the modern shape.
 */
export const MAX_CSP_REPORTS_PER_POST = 10;

export function sanitiseCspReports(input: unknown): SanitisedCspReport[] {
  if (Array.isArray(input)) {
    const out: SanitisedCspReport[] = [];
    for (const entry of input) {
      if (out.length >= MAX_CSP_REPORTS_PER_POST) break;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (e["type"] !== "csp-violation") continue;
      const body = e["body"];
      if (!body || typeof body !== "object" || Array.isArray(body)) continue;
      const b = body as Record<string, unknown>;
      out.push(
        sanitiseFields(
          b["effectiveDirective"],
          b["disposition"],
          b["blockedURL"],
          b["documentURL"],
        ),
      );
    }
    return out;
  }
  const single = sanitiseCspReport(input);
  return single ? [single] : [];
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
