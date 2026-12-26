import { NextResponse } from "next/server";
import {
  authConfig,
  checkAccessGate,
  clearCookieHeader,
  createSessionToken,
  identifyAccessCode,
  sessionCookieHeader,
  userCodesConfig,
} from "@/lib/auth-gate";
import { getUserQuotaUsage, quotaConfig } from "@/lib/user-quota";
import { auditEvent } from "@/lib/audit";
import { checkRateLimitShared, rateLimitResponse } from "@/lib/rate-limit";
import {
  BODY_LIMITS,
  checkSameOrigin,
  guardResponse,
  readJsonBody,
} from "@/lib/request-guard";

/**
 * /api/auth — shared access-code gate status / unlock / lock.
 *
 * Flag-off by default (FUSIONAI_AUTH_MODE unset): GET reports
 * { mode: "off", authenticated: false }, POST sets no cookie, and
 * the free no-account demo is unchanged. When an operator sets
 * FUSIONAI_AUTH_MODE=required (+ access code + session secret),
 * POST { code } exchanges the shared code for a signed 12h httpOnly
 * session cookie; the 7 spend routes then require that cookie
 * (lib/auth-gate.ts). An unrecognised FUSIONAI_AUTH_MODE value is
 * misconfigured: status reports it, POST 503s, spend routes 503.
 * Dec 25, 2026: a personal code (FUSIONAI_USER_CODES) unlocks a
 * v2 session carrying that user label for per-user quotas/audit
 * (lib/user-quota.ts, FUSIONAI_QUOTA_MODE flag-off by default).
 * Still NOT an account system — no sign-up/reset/email identity —
 * and must never be described as such. Unlock success/failure is
 * audit-logged (label only, never the code).
 *
 * No secret material is ever returned: status carries only the
 * mode, whether this browser is unlocked, and whether the gate is
 * fully configured. A wrong code gets one generic 401.
 */
export const dynamic = "force-dynamic";

async function statusBody(authenticated: boolean, userId: string | null = null) {
  const { mode, configured } = authConfig();
  const base: Record<string, unknown> = {
    mode,
    authenticated,
    configured: mode === "off" ? true : configured,
  };
  // Quota fields appear only when the quota flag is on, so the
  // flag-off status shape is byte-identical to before this slice.
  const quota = quotaConfig();
  if (quota.mode !== "off") {
    base.quotaMode = quota.mode;
    base.quotaConfigured = quota.configured;
    if (userId) {
      base.userId = userId;
      base.quotaUsage = await getUserQuotaUsage(userId);
    }
  } else if (userId) {
    base.userId = userId;
  }
  return base;
}

/** GET — gate status for the /app unlock notice. No secrets. */
export async function GET(req: Request): Promise<NextResponse> {
  const gate = await checkAccessGate(req);
  // Misconfigured (503) still reports status so the UI can say the
  // gate is paused instead of inviting a code that cannot work.
  const authenticated = gate.ok && gate.authenticated;
  const userId = gate.ok ? gate.userId : null;
  return NextResponse.json(await statusBody(authenticated, userId), {
    headers: { "Cache-Control": "no-store" },
  });
}

/** POST { code } — unlock. Same-origin + rate-limited + body-capped. */
export async function POST(req: Request): Promise<Response> {
  const originFailure = checkSameOrigin(req);
  if (originFailure) return guardResponse(originFailure, "sentence");
  const limit = await checkRateLimitShared(req, "auth");
  if (!limit.allowed) return rateLimitResponse(limit);

  const parsed = await readJsonBody<{ code?: unknown }>(req, BODY_LIMITS.auth);
  if (!parsed.ok) return guardResponse(parsed, "sentence");
  const code = (parsed.body ?? {}).code;

  const { mode, configured } = authConfig();
  if (mode === "off") {
    // Gate disabled: honest no-op, never set a cookie.
    return NextResponse.json(await statusBody(false), {
      headers: { "Cache-Control": "no-store" },
    });
  }
  const codes = userCodesConfig();
  const quota = quotaConfig();
  if ((codes.present && !codes.valid) || (quota.mode !== "off" && !quota.configured)) {
    // Fail closed: a broken per-user/quota config must not unlock
    // sessions that spend routes will refuse (or worse, not count).
    auditEvent("auth_unlock_misconfigured", {
      decision: "refused",
      reason: "quota_not_configured",
      mode: quota.mode,
    });
    return guardResponse(
      {
        status: 503,
        reason: "auth_not_configured",
        message:
          "Access protection is switched on but not fully configured, so unlocking is paused. Please try again later.",
      },
      "sentence",
    );
  }
  if (!configured) {
    return guardResponse(
      {
        status: 503,
        reason: "auth_not_configured",
        message:
          "Access protection is switched on but not fully configured, so unlocking is paused. Please try again later.",
      },
      "sentence",
    );
  }

  const identity = await identifyAccessCode(code);
  if (!identity) {
    auditEvent("auth_unlock_failure", { decision: "refused", reason: "invalid_access_code" });
    return NextResponse.json(
      {
        error: "That access code was not accepted. Check it and try again.",
        reason: "invalid_access_code",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const userId = identity.kind === "user" ? identity.userId : null;
  auditEvent("auth_unlock_success", {
    userId: userId ?? "shared",
    decision: "allowed",
  });
  const token = await createSessionToken(process.env, Date.now(), userId ?? undefined);
  return NextResponse.json(await statusBody(true, userId), {
    headers: {
      "Cache-Control": "no-store",
      "Set-Cookie": sessionCookieHeader(token),
    },
  });
}

/** DELETE — lock this browser (clear the session cookie). */
export async function DELETE(req: Request): Promise<NextResponse> {
  const originFailure = checkSameOrigin(req);
  if (originFailure) return guardResponse(originFailure, "sentence");
  return NextResponse.json(await statusBody(false), {
    headers: {
      "Cache-Control": "no-store",
      "Set-Cookie": clearCookieHeader(),
    },
  });
}
