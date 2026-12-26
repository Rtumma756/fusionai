/**
 * Shared access-code gate (Dec 23, 2026 slice) — FLAG-OFF by default.
 *
 * FusionAI is a free, no-account demo (QUALITY-BAR standing rule 1).
 * This gate changes nothing unless an operator explicitly sets
 * FUSIONAI_AUTH_MODE=required (plus FUSIONAI_ACCESS_CODE and
 * FUSIONAI_SESSION_SECRET). It exists so a future paid/card-linked
 * deployment is not an open spend endpoint while real per-user auth
 * is provisioned.
 *
 * Honest scope: the shared code alone is NOT per-user auth — no
 * accounts, no user database. Dec 25, 2026 slice adds OPTIONAL
 * per-user codes (FUSIONAI_USER_CODES, see below) so a session can
 * carry an operator-chosen user label for per-user quotas/audit
 * (lib/user-quota.ts, flag-off by default). That is still not an
 * account system: no sign-up, no password reset, no email identity;
 * revocation is removing/rotating that user's code. Real per-user
 * auth provisioning is still required before any paid tier (see
 * docs/AUTH-SPENDCAP-PACKET-2026-12-23.md and
 * docs/USER-QUOTA-DESIGN-2026-12-25.md).
 *
 * Fail-closed rule: mode=required with a missing/short access code
 * or session secret refuses API routes with 503 instead of silently
 * running open — a half-configured gate must never look enabled
 * while letting everyone through. The same applies to an
 * UNRECOGNISED FUSIONAI_AUTH_MODE value: only "required" enables
 * the gate and only empty/"off"/"disabled"/"false"/"0" disable it
 * (trimmed, case-insensitive); anything else non-empty ("banana",
 * "on", "true", "1", a typo like "require") is "misconfigured"
 * and refuses with 503 — an operator who tried to switch the gate
 * on must never silently get an open deployment.
 *
 * Sessions: HMAC-SHA256-signed, expiring (12h) token in an httpOnly
 * SameSite=Lax cookie (Secure in production). WebCrypto only, so the
 * same code runs in Node and edge runtimes. All functions take an
 * injectable env/clock for tests; secrets are never logged/returned.
 */

export const ACCESS_COOKIE_NAME = "fusionai_access";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
/** Minimum lengths enforced when the gate is required. */
export const MIN_ACCESS_CODE_LENGTH = 12;
export const MIN_SESSION_SECRET_LENGTH = 32;

export type AuthMode = "off" | "required" | "misconfigured";

/** Values (trimmed, lower-cased) that explicitly disable the gate.
 * Anything non-empty outside this set and "required" is treated as
 * misconfigured and fails closed — see the header note. */
const AUTH_OFF_VALUES = new Set(["", "off", "disabled", "false", "0"]);

export type AuthEnv = Record<string, string | undefined>;

export interface AuthConfig {
  mode: AuthMode;
  /** True when mode=required and code+secret meet the minimums. */
  configured: boolean;
  accessCode: string;
  sessionSecret: string;
}

export function authConfig(env: AuthEnv = process.env): AuthConfig {
  const rawMode = (env.FUSIONAI_AUTH_MODE ?? "").trim().toLowerCase();
  const mode: AuthMode =
    rawMode === "required"
      ? "required"
      : AUTH_OFF_VALUES.has(rawMode)
        ? "off"
        : "misconfigured";
  const accessCode = env.FUSIONAI_ACCESS_CODE ?? "";
  const sessionSecret = env.FUSIONAI_SESSION_SECRET ?? "";
  const configured =
    mode === "required" &&
    accessCode.length >= MIN_ACCESS_CODE_LENGTH &&
    sessionSecret.length >= MIN_SESSION_SECRET_LENGTH;
  return { mode, configured, accessCode, sessionSecret };
}

/* ---------------- per-user codes (Dec 25, 2026) ---------------- */

/** Operator-chosen user labels: opaque, URL/key-safe, never an
 * email/name by guidance (they appear in audit logs + Redis keys). */
export const USER_ID_RE = /^[a-z0-9_-]{1,32}$/;
export const MAX_USER_CODES = 100;

export interface UserCodesConfig {
  /** True when FUSIONAI_USER_CODES is present and non-empty. */
  present: boolean;
  /** True when present and every entry is valid. */
  valid: boolean;
  users: Map<string, string>;
}

/**
 * Parse FUSIONAI_USER_CODES: a JSON object mapping user label ->
 * personal access code, e.g. {"alice":"...","bob":"..."}.
 * Fail-closed validation: malformed JSON, a non-object, zero or
 * >100 entries, a bad label, a code shorter than the shared-code
 * minimum, duplicate codes, or a personal code equal to the shared
 * code all make it invalid — callers refuse (503) rather than guess
 * which identity a code belongs to. Absent/empty = not present,
 * the pre-Dec-25 shared-code-only behaviour.
 */
export function userCodesConfig(env: AuthEnv = process.env): UserCodesConfig {
  const raw = (env.FUSIONAI_USER_CODES ?? "").trim();
  if (!raw) return { present: false, valid: false, users: new Map() };
  const invalid: UserCodesConfig = { present: true, valid: false, users: new Map() };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_USER_CODES) return invalid;
  const shared = env.FUSIONAI_ACCESS_CODE ?? "";
  const users = new Map<string, string>();
  const seenCodes = new Set<string>();
  for (const [userId, code] of entries) {
    if (!USER_ID_RE.test(userId)) return invalid;
    if (typeof code !== "string" || code.length < MIN_ACCESS_CODE_LENGTH) return invalid;
    if (code === shared || seenCodes.has(code)) return invalid;
    seenCodes.add(code);
    users.set(userId, code);
  }
  return { present: true, valid: true, users };
}

/* ---------------- crypto helpers (WebCrypto) ---------------- */

const encoder = new TextEncoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Constant-time byte compare (lengths of hashes/signatures are not secret). */
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Timing-safe string compare via SHA-256 digests (no length leak). */
export async function timingSafeEqualString(
  a: string,
  b: string,
): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(da), new Uint8Array(db));
}

async function hmac(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(sig);
}

/* ---------------- session token ---------------- */

/**
 * Token: v1.<expiryEpochSeconds>.<nonce>.<base64url HMAC-SHA256>
 * The nonce makes each issued cookie distinct; the signature covers
 * version + expiry + nonce, so none of them can be edited. The
 * signed message also includes a SHA-256 fingerprint of the access
 * code (never present in the token itself), so rotating EITHER the
 * access code OR the session secret revokes every outstanding
 * session — a leaked code can be killed without waiting out the
 * 12h TTL. (Tokens issued before this binding existed do not
 * verify; with the gate flag-off by default there are none in the
 * wild to preserve.)
 */
async function codeFingerprint(accessCode: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(accessCode));
  return base64UrlEncode(new Uint8Array(digest));
}

export async function createSessionToken(
  env: AuthEnv = process.env,
  now: number = Date.now(),
  userId?: string,
): Promise<string> {
  const { accessCode, sessionSecret } = authConfig(env);
  const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  if (userId) {
    // v2: carries the user label; the signature binds the label AND
    // a fingerprint of that user's personal code, so rotating or
    // removing one user's code revokes only that user's sessions.
    const code = userCodesConfig(env).users.get(userId);
    if (!code) throw new Error("unknown userId for session token");
    const payload = `v2.${exp}.${userId}.${nonce}`;
    const signed = `${payload}.${await codeFingerprint(code)}`;
    const sig = base64UrlEncode(await hmac(sessionSecret, signed));
    return `${payload}.${sig}`;
  }
  const payload = `v1.${exp}.${nonce}`;
  const signed = `${payload}.${await codeFingerprint(accessCode)}`;
  const sig = base64UrlEncode(await hmac(sessionSecret, signed));
  return `${payload}.${sig}`;
}

export interface SessionIdentity {
  authenticated: boolean;
  /** User label for a v2 (personal-code) session; null for shared. */
  userId: string | null;
}

/** Verify a token and return whose session it is (v1 = shared). */
export async function verifySessionIdentity(
  token: string | null,
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<SessionIdentity> {
  const no: SessionIdentity = { authenticated: false, userId: null };
  const { configured, accessCode, sessionSecret } = authConfig(env);
  if (!configured || !token) return no;
  const parts = token.split(".");
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp) || exp <= Math.floor(now / 1000)) return no;
  if (parts[0] === "v1" && parts.length === 4) {
    const presented = base64UrlDecode(parts[3]);
    if (!presented) return no;
    const signed = `${parts.slice(0, 3).join(".")}.${await codeFingerprint(accessCode)}`;
    const ok = timingSafeEqualBytes(presented, await hmac(sessionSecret, signed));
    return ok ? { authenticated: true, userId: null } : no;
  }
  if (parts[0] === "v2" && parts.length === 5) {
    const userId = parts[2];
    if (!USER_ID_RE.test(userId)) return no;
    const code = userCodesConfig(env).users.get(userId);
    if (!code) return no; // user removed/rotated: session revoked
    const presented = base64UrlDecode(parts[4]);
    if (!presented) return no;
    const signed = `${parts.slice(0, 4).join(".")}.${await codeFingerprint(code)}`;
    const ok = timingSafeEqualBytes(presented, await hmac(sessionSecret, signed));
    return ok ? { authenticated: true, userId } : no;
  }
  return no;
}

export async function verifySessionToken(
  token: string | null,
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<boolean> {
  return (await verifySessionIdentity(token, env, now)).authenticated;
}

/** Timing-safe access-code check. False unless fully configured. */
export async function verifyAccessCode(
  candidate: unknown,
  env: AuthEnv = process.env,
): Promise<boolean> {
  const { configured, accessCode } = authConfig(env);
  if (!configured || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }
  return timingSafeEqualString(candidate, accessCode);
}

export type AccessCodeIdentity =
  | { kind: "user"; userId: string }
  | { kind: "shared" };

/**
 * Which code was presented? Compares against EVERY configured code
 * (shared + personal) with timing-safe compares and no early exit,
 * so response timing does not reveal which entry matched. Returns
 * null for no match / gate not configured / invalid user-codes
 * config (callers 503 on the last case via userCodesConfig).
 */
export async function identifyAccessCode(
  candidate: unknown,
  env: AuthEnv = process.env,
): Promise<AccessCodeIdentity | null> {
  const { configured, accessCode } = authConfig(env);
  if (!configured || typeof candidate !== "string" || candidate.length === 0) {
    return null;
  }
  const codes = userCodesConfig(env);
  if (codes.present && !codes.valid) return null;
  let match: AccessCodeIdentity | null = null;
  if (await timingSafeEqualString(candidate, accessCode)) match = { kind: "shared" };
  for (const [userId, code] of codes.users) {
    if (await timingSafeEqualString(candidate, code)) match = { kind: "user", userId };
  }
  return match;
}

/* ---------------- cookie ---------------- */

export function readAccessCookie(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === ACCESS_COOKIE_NAME) {
      const value = part.slice(eq + 1).trim();
      return value || null;
    }
  }
  return null;
}

function cookieAttrs(env: AuthEnv, maxAge: number): string {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function sessionCookieHeader(
  token: string,
  env: AuthEnv = process.env,
): string {
  return `${ACCESS_COOKIE_NAME}=${token}; ${cookieAttrs(env, SESSION_TTL_SECONDS)}`;
}

export function clearCookieHeader(env: AuthEnv = process.env): string {
  return `${ACCESS_COOKIE_NAME}=; ${cookieAttrs(env, 0)}`;
}

/* ---------------- gate check for API routes ---------------- */

export type AccessGateResult =
  | { ok: true; mode: AuthMode; authenticated: boolean; userId: string | null }
  | {
      ok: false;
      status: 401 | 503;
      reason: "access_required" | "auth_not_configured";
      message: string;
    };

/**
 * Gate every spend route BEFORE the rate limiter / any model call.
 * Mode off (the default) always passes — zero behaviour change for
 * the free demo. Mode required but incompletely configured, or an
 * unrecognised mode value, fails closed (503); mode required
 * without a valid session cookie is 401.
 */
export async function checkAccessGate(
  req: Request,
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<AccessGateResult> {
  const { mode, configured } = authConfig(env);
  if (mode === "off") return { ok: true, mode, authenticated: false, userId: null };
  if (!configured) {
    return {
      ok: false,
      status: 503,
      reason: "auth_not_configured",
      message:
        "Access protection is switched on but not fully configured, so this feature is paused. Please try again later.",
    };
  }
  const identity = await verifySessionIdentity(readAccessCookie(req), env, now);
  if (!identity.authenticated) {
    return {
      ok: false,
      status: 401,
      reason: "access_required",
      message: "An access code is required to use this feature. Unlock it on the app page first.",
    };
  }
  return { ok: true, mode, authenticated: true, userId: identity.userId };
}
