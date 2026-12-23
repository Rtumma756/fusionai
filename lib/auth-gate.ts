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
 * Honest scope: this is a SHARED access code, NOT per-user auth.
 * There are no accounts, no user database, no per-person identity,
 * quotas, revocation, or audit trail — everyone with the code is
 * indistinguishable, and rotating the code (or the session secret)
 * is the only revocation. Real per-user auth provisioning is still
 * required before any paid tier (see
 * docs/AUTH-SPENDCAP-PACKET-2026-12-23.md).
 *
 * Fail-closed rule: mode=required with a missing/short access code
 * or session secret refuses API routes with 503 instead of silently
 * running open — a half-configured gate must never look enabled
 * while letting everyone through.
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

export type AuthMode = "off" | "required";
export type AuthEnv = Record<string, string | undefined>;

export interface AuthConfig {
  mode: AuthMode;
  /** True when mode=required and code+secret meet the minimums. */
  configured: boolean;
  accessCode: string;
  sessionSecret: string;
}

export function authConfig(env: AuthEnv = process.env): AuthConfig {
  const mode: AuthMode =
    (env.FUSIONAI_AUTH_MODE ?? "").trim().toLowerCase() === "required"
      ? "required"
      : "off";
  const accessCode = env.FUSIONAI_ACCESS_CODE ?? "";
  const sessionSecret = env.FUSIONAI_SESSION_SECRET ?? "";
  const configured =
    mode === "required" &&
    accessCode.length >= MIN_ACCESS_CODE_LENGTH &&
    sessionSecret.length >= MIN_SESSION_SECRET_LENGTH;
  return { mode, configured, accessCode, sessionSecret };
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
 * version + expiry + nonce, so none of them can be edited.
 */
export async function createSessionToken(
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<string> {
  const { sessionSecret } = authConfig(env);
  const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `v1.${exp}.${nonce}`;
  const sig = base64UrlEncode(await hmac(sessionSecret, payload));
  return `${payload}.${sig}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<boolean> {
  const { configured, sessionSecret } = authConfig(env);
  if (!configured || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp) || exp <= Math.floor(now / 1000)) return false;
  const presented = base64UrlDecode(parts[3]);
  if (!presented) return false;
  const expected = await hmac(sessionSecret, parts.slice(0, 3).join("."));
  return timingSafeEqualBytes(presented, expected);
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
  | { ok: true; mode: AuthMode; authenticated: boolean }
  | {
      ok: false;
      status: 401 | 503;
      reason: "access_required" | "auth_not_configured";
      message: string;
    };

/**
 * Gate every spend route BEFORE the rate limiter / any model call.
 * Mode off (the default) always passes — zero behaviour change for
 * the free demo. Mode required + misconfigured fails closed (503);
 * mode required without a valid session cookie is 401.
 */
export async function checkAccessGate(
  req: Request,
  env: AuthEnv = process.env,
  now: number = Date.now(),
): Promise<AccessGateResult> {
  const { mode, configured } = authConfig(env);
  if (mode === "off") return { ok: true, mode, authenticated: false };
  if (!configured) {
    return {
      ok: false,
      status: 503,
      reason: "auth_not_configured",
      message:
        "Access protection is switched on but not fully configured, so this feature is paused. Please try again later.",
    };
  }
  const authenticated = await verifySessionToken(readAccessCookie(req), env, now);
  if (!authenticated) {
    return {
      ok: false,
      status: 401,
      reason: "access_required",
      message: "An access code is required to use this feature. Unlock it on the app page first.",
    };
  }
  return { ok: true, mode, authenticated: true };
}
