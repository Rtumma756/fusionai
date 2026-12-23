import { NextResponse } from "next/server";
import {
  authConfig,
  checkAccessGate,
  clearCookieHeader,
  createSessionToken,
  sessionCookieHeader,
  verifyAccessCode,
} from "@/lib/auth-gate";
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
 * This is NOT per-user auth — no accounts, no identity — and must
 * never be described as such.
 *
 * No secret material is ever returned: status carries only the
 * mode, whether this browser is unlocked, and whether the gate is
 * fully configured. A wrong code gets one generic 401.
 */
export const dynamic = "force-dynamic";

function statusBody(authenticated: boolean) {
  const { mode, configured } = authConfig();
  return { mode, authenticated, configured: mode === "off" ? true : configured };
}

/** GET — gate status for the /app unlock notice. No secrets. */
export async function GET(req: Request): Promise<NextResponse> {
  const gate = await checkAccessGate(req);
  // Misconfigured (503) still reports status so the UI can say the
  // gate is paused instead of inviting a code that cannot work.
  const authenticated = gate.ok && gate.authenticated;
  return NextResponse.json(statusBody(authenticated), {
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
    return NextResponse.json(statusBody(false), {
      headers: { "Cache-Control": "no-store" },
    });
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

  if (!(await verifyAccessCode(code))) {
    return NextResponse.json(
      {
        error: "That access code was not accepted. Check it and try again.",
        reason: "invalid_access_code",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const token = await createSessionToken();
  return NextResponse.json(statusBody(true), {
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
  return NextResponse.json(statusBody(false), {
    headers: {
      "Cache-Control": "no-store",
      "Set-Cookie": clearCookieHeader(),
    },
  });
}
