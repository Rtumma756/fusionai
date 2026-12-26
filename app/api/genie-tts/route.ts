import { NextResponse } from "next/server";
import { checkRateLimitShared, rateLimitBody } from "@/lib/rate-limit";
import { checkAccessGate } from "@/lib/auth-gate";
import { checkUserQuota, quotaResponse } from "@/lib/user-quota";
import {
  BODY_LIMITS,
  checkSameOrigin,
  guardResponse,
  readJsonBody,
} from "@/lib/request-guard";

/**
 * POST /api/genie-tts — cloud voice for Genie Hear reply / Talk replies
 * when the device has NO native English voice (so Hear reply would
 * otherwise play nothing).
 *
 * Gemini TTS via the Interactions API, model gemini-3.8-flash-tts,
 * English only. The key lives ONLY in the server env var GEMINI_API_KEY
 * — never sent to the browser, never logged, never echoed. The browser
 * gets back base64 raw PCM (audio/l16, 24 kHz mono) and nothing else.
 *
 * Body: { text: string (speakable text, max 3000 chars), lang: "en" }
 *
 * No key -> clean 503 { error: "not_configured" }. Upstream 429 -> 429
 * { error: "rate_limited" }. Other upstream failures -> 502.
 * No stack traces, no key material, ever.
 *
 * Test hook (no production effect): GEMINI_API_BASE_URL overrides the
 * Google endpoint, so the Playwright suite can point the route at a
 * local stub and prove audio comes back and the key does not.
 */
export const dynamic = "force-dynamic";

const TTS_MODEL = "gemini-3.8-flash-tts";
const SAMPLE_RATE = 24000;
const MAX_TEXT_CHARS = 3000;
const API_BASE =
  process.env.GEMINI_API_BASE_URL ?? "https://generativelanguage.googleapis.com";

function findAudio(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const steps = (data as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  // Last model_output step wins (the docs' own jq does the same).
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i] as { type?: unknown; content?: unknown };
    if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
    for (let j = step.content.length - 1; j >= 0; j--) {
      const item = step.content[j] as { type?: unknown; data?: unknown };
      if (item?.type === "audio" && typeof item.data === "string" && item.data) {
        return item.data;
      }
    }
  }
  return null;
}

export async function POST(req: Request): Promise<NextResponse> {
  // Per-IP burst limit (no accounts by design) — same key, same
  // exposure as the other Genie routes.
  const originFailure = checkSameOrigin(req);
  if (originFailure) return guardResponse(originFailure, "code");
  // Access-code gate (flag-off by default; see lib/auth-gate.ts):
  // when required, refuse before the limiter and any model spend.
  const gate = await checkAccessGate(req);
  if (!gate.ok) return guardResponse(gate, "code");
  // Per-user daily quota (flag-off; lib/user-quota.ts): after
  // identity, before the shared limiter/global ceiling.
  const quota = await checkUserQuota("genie-tts", gate.userId);
  if (!quota.ok) return quotaResponse(quota, "code");
  const limit = await checkRateLimitShared(req, "genie-tts");
  if (!limit.allowed) {
    return NextResponse.json(rateLimitBody(limit), {
      status: 429,
      headers: { "Retry-After": String(limit.retryAfterSeconds) },
    });
  }
  const parsed = await readJsonBody<unknown>(req, BODY_LIMITS["genie-tts"]);
  if (!parsed.ok) {
    return parsed.reason === "invalid_json"
      ? NextResponse.json({ error: "bad_request", reason: "invalid_json" }, { status: 400 })
      : guardResponse(parsed, "code");
  }
  const body = parsed.body;
  const text =
    body && typeof body === "object" && "text" in body
      ? (body as { text?: unknown }).text
      : undefined;
  const lang =
    body && typeof body === "object" && "lang" in body
      ? (body as { lang?: unknown }).lang
      : undefined;
  if (typeof text !== "string" || !text.trim()) {
    return NextResponse.json({ error: "bad_request", reason: "text_required" }, { status: 400 });
  }
  if (lang !== "en") {
    return NextResponse.json({ error: "bad_request", reason: "lang_required" }, { status: 400 });
  }
  const speakable = text.trim().slice(0, MAX_TEXT_CHARS);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "not_configured", reason: "voice_key_missing" },
      { status: 503 },
    );
  }
  let upstream: Response;
  try {
    upstream = await fetch(`${API_BASE}/v1beta/interactions`, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: TTS_MODEL,
        input: [
          {
            type: "user_input",
            content: [
              {
                type: "text",
                text: speakable,
                annotations: [{ type: "speech_metadata", style: "friendly and clear" }],
              },
            ],
          },
        ],
        response_format: { type: "audio", mime_type: "audio/l16", sample_rate: SAMPLE_RATE },
        generation_config: { speech_config: [{ voice: "Kore" }] },
      }),
    });
  } catch {
    return NextResponse.json(
      { error: "tts_unavailable", reason: "upstream_unreachable" },
      { status: 502 },
    );
  }
  if (!upstream.ok) {
    if (upstream.status === 429) {
      return NextResponse.json(
        { error: "rate_limited", reason: "free_tier_unavailable" },
        { status: 429 },
      );
    }
    return NextResponse.json(
      { error: "tts_unavailable", reason: "upstream_error" },
      { status: 502 },
    );
  }
  let data: unknown;
  try {
    data = await upstream.json();
  } catch {
    return NextResponse.json(
      { error: "tts_unavailable", reason: "no_audio" },
      { status: 502 },
    );
  }
  const audio = findAudio(data);
  if (!audio) {
    return NextResponse.json(
      { error: "tts_unavailable", reason: "no_audio" },
      { status: 502 },
    );
  }
  return NextResponse.json({
    audio,
    mimeType: "audio/l16",
    sampleRate: SAMPLE_RATE,
  });
}
