/**
 * Structured audit log (Dec 25, 2026 per-user quota slice).
 *
 * One JSON line per auditable event, emitted to the server log
 * (Vercel runtime logs; retention is whatever the platform keeps —
 * there is no audit database, by design: QUALITY-BAR standing
 * rule 1, no server-side storage beyond the limiter counters).
 *
 * Allowlist-only fields: event type, timestamp, and the small set
 * below. NEVER log access codes, session tokens, client IPs,
 * prompts, document text, or provider keys. userId is an operator
 * -chosen label (validated to [a-z0-9_-]{1,32} in lib/auth-gate.ts),
 * not a person's name/email unless the operator puts one there —
 * the design doc tells operators to use opaque labels.
 */

export type AuditEventType =
  | "auth_unlock_success"
  | "auth_unlock_failure"
  | "auth_unlock_misconfigured"
  | "quota_allowed"
  | "quota_refused"
  | "quota_misconfigured";

export interface AuditFields {
  /** Operator-chosen user label, or "shared" for the shared code. */
  userId?: string;
  bucket?: string;
  decision?: "allowed" | "refused";
  reason?: string;
  limit?: number;
  remaining?: number;
  mode?: string;
}

const USER_ID_RE = /^[a-z0-9_-]{1,32}$/;
const SAFE_TOKEN_RE = /^[a-z0-9_-]{1,64}$/;

/** Drop anything that does not look like the allowlisted shapes, so
 * a future caller cannot accidentally log a secret through here. */
function sanitise(fields: AuditFields): AuditFields {
  const out: AuditFields = {};
  if (fields.userId && (fields.userId === "shared" || USER_ID_RE.test(fields.userId))) {
    out.userId = fields.userId;
  }
  if (fields.bucket && SAFE_TOKEN_RE.test(fields.bucket)) out.bucket = fields.bucket;
  if (fields.decision === "allowed" || fields.decision === "refused") {
    out.decision = fields.decision;
  }
  if (fields.reason && SAFE_TOKEN_RE.test(fields.reason)) out.reason = fields.reason;
  if (typeof fields.limit === "number" && Number.isFinite(fields.limit)) {
    out.limit = fields.limit;
  }
  if (typeof fields.remaining === "number" && Number.isFinite(fields.remaining)) {
    out.remaining = fields.remaining;
  }
  if (fields.mode && SAFE_TOKEN_RE.test(fields.mode)) out.mode = fields.mode;
  return out;
}

export function auditEvent(
  type: AuditEventType,
  fields: AuditFields = {},
  logger: (line: string) => void = (l) => console.log(l),
  now: number = Date.now(),
): void {
  logger(
    JSON.stringify({
      event: "fusionai_audit",
      type,
      ts: new Date(now).toISOString(),
      ...sanitise(fields),
    }),
  );
}
