import { NextResponse } from "next/server";
import { checkRateLimitShared, rateLimitResponse } from "@/lib/rate-limit";
import { checkAccessGate } from "@/lib/auth-gate";
import { checkUserQuota, quotaResponse } from "@/lib/user-quota";
import { guardMultipartRequest, guardResponse } from "@/lib/request-guard";

export const maxDuration = 60;

/**
 * POST /api/convert — Gotenberg last-resort conversion (DOCX/XLSX → PDF).
 * Body: multipart FormData with a `file` field (DOCX or XLSX, ≤ 4 MB).
 *
 * Called ONLY when the browser's own parser failed on a DOCX/XLSX file.
 * The file is forwarded to the owner's Gotenberg service (Render Free,
 * Basic auth from env) and the converted PDF bytes are returned so the
 * browser can parse them with pdf.js. 503 when GOTENBERG_URL is not
 * configured; the app works fine without it.
 */
export async function POST(req: Request) {
  // Per-IP burst limit (no accounts by design): refuse with an honest
  // 429 before any provider/quota spend. Normal use is far below this.
  const guardFailure = guardMultipartRequest(req);
  if (guardFailure) return guardResponse(guardFailure, "sentence");
  // Access-code gate (flag-off by default; see lib/auth-gate.ts):
  // when required, refuse before the limiter and any model spend.
  const gate = await checkAccessGate(req);
  if (!gate.ok) return guardResponse(gate, "sentence");
  // Per-user daily quota (flag-off; lib/user-quota.ts): after
  // identity, before the shared limiter/global ceiling.
  const quota = await checkUserQuota("convert", gate.userId);
  if (!quota.ok) return quotaResponse(quota, "sentence");
  const limit = await checkRateLimitShared(req, "convert");
  if (!limit.allowed) return rateLimitResponse(limit);

  const gotenbergUrl = process.env.GOTENBERG_URL;
  const gotenbergUser = process.env.GOTENBERG_USER;
  const gotenbergPassword = process.env.GOTENBERG_PASSWORD;
  if (!gotenbergUrl || !gotenbergUser || !gotenbergPassword) {
    return NextResponse.json(
      {
        error:
          "Gotenberg conversion is not configured. Set GOTENBERG_URL, GOTENBERG_USER, and GOTENBERG_PASSWORD in Vercel env vars (see deploy/gotenberg/README.md).",
      },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      { error: "Request body must be multipart form data with a file field." },
      { status: 400 },
    );
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "A DOCX or XLSX file is required (form field 'file')." },
      { status: 400 },
    );
  }
  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".docx") && !lower.endsWith(".xlsx")) {
    return NextResponse.json(
      { error: "Only DOCX and XLSX files are accepted by this fallback." },
      { status: 400 },
    );
  }
  // Vercel function request bodies cap at 4.5 MB — stay safely under it.
  if (file.size > 4 * 1024 * 1024) {
    return NextResponse.json(
      {
        error:
          "File is too large for the server-side conversion (max 4 MB). The browser parser handles larger files — this fallback is only for small files it could not read.",
      },
      { status: 400 },
    );
  }

  try {
    const upstream = new FormData();
    upstream.append("files", file, file.name);
    const res = await fetch(
      `${gotenbergUrl.replace(/\/$/, "")}/forms/libreoffice/convert`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${gotenbergUser}:${gotenbergPassword}`).toString("base64")}`,
        },
        body: upstream,
        signal: AbortSignal.timeout(55000),
      },
    );
    if (!res.ok) {
      return NextResponse.json(
        { error: `Gotenberg conversion failed (HTTP ${res.status}).` },
        { status: 502 },
      );
    }
    const pdfBytes = await res.arrayBuffer();
    if (pdfBytes.byteLength === 0) {
      return NextResponse.json(
        { error: "Gotenberg returned an empty file." },
        { status: 502 },
      );
    }
    return new NextResponse(pdfBytes, {
      headers: { "Content-Type": "application/pdf" },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Gotenberg request failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
