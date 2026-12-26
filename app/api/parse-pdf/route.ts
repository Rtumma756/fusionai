import {
  AdobeCapReachedError,
  AdobeNotConfiguredError,
  extractPdfTextWithAdobe,
} from "@/lib/adobe";
import { splitIntoSections } from "@/lib/docs/sectioning";
import { checkRateLimitShared, rateLimitResponse } from "@/lib/rate-limit";
import { checkAccessGate } from "@/lib/auth-gate";
import { checkUserQuota, quotaResponse } from "@/lib/user-quota";
import { guardMultipartRequest, guardResponse } from "@/lib/request-guard";

export const maxDuration = 60;

/**
 * POST /api/parse-pdf — Adobe PDF Services fallback, PDF only.
 * Body: multipart FormData with a `file` field.
 *
 * Called ONLY when the browser's own PDF parser fails (scanned pages,
 * legacy/odd files). The file must be ≤ 4 MB — Vercel function bodies
 * cap at 4.5 MB, and everything larger is already handled client-side.
 * 503 when Adobe is not configured or its monthly cap is reached; the
 * app works fine without it.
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
  const quota = await checkUserQuota("parse-pdf", gate.userId);
  if (!quota.ok) return quotaResponse(quota, "sentence");
  const limit = await checkRateLimitShared(req, "parse-pdf");
  if (!limit.allowed) return rateLimitResponse(limit);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json(
      { error: "Request body must be multipart form data with a file field." },
      { status: 400 },
    );
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json(
      { error: "A PDF file is required (form field 'file')." },
      { status: 400 },
    );
  }
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    return Response.json(
      { error: "Only PDF files are accepted by this fallback." },
      { status: 400 },
    );
  }
  // Vercel function request bodies cap at 4.5 MB — stay safely under it.
  if (file.size > 4 * 1024 * 1024) {
    return Response.json(
      {
        error:
          "File is too large for the server-side fallback (max 4 MB). The browser parser handles larger files — this fallback is only for small scanned files it could not read.",
      },
      { status: 400 },
    );
  }

  try {
    const buf = await file.arrayBuffer();
    const text = await extractPdfTextWithAdobe(buf, file.name);
    const sections = splitIntoSections(text, "Document").map((s, i) => ({
      id: `sec-${i + 1}`,
      title: s.title,
      text: s.text,
    }));
    return Response.json({ sections, source: "adobe" });
  } catch (error) {
    if (error instanceof AdobeNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof AdobeCapReachedError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    const message =
      error instanceof Error ? error.message : "Adobe extract failed.";
    return Response.json({ error: message }, { status: 502 });
  }
}
