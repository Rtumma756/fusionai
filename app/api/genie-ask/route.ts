import { NextResponse } from "next/server";
import { generateText } from "ai";
import { ApiKeyMissingError, resolveModel } from "@/lib/providers";
import { CHAT_MODELS } from "@/lib/models";
import { checkRateLimitShared, rateLimitBody } from "@/lib/rate-limit";
import { checkAccessGate } from "@/lib/auth-gate";
import { checkUserQuota, quotaResponse } from "@/lib/user-quota";
import {
  BODY_LIMITS,
  checkSameOrigin,
  guardResponse,
  readJsonBody,
} from "@/lib/request-guard";
import {
  GENIE_ASK_MAX_QUESTION_CHARS,
  answersAgree,
  buildConsolidationPrompt,
  buildFanoutPrompt,
  buildFanoutSystemPrompt,
  isObviouslyOutOfScope,
  parseConsolidation,
  type FanoutAnswer,
} from "@/lib/genie-ask";

/**
 * POST /api/genie-ask — Genie's "ask the models" fan-out.
 * Body: { question: string, docExcerpt?: string }
 *
 * Reuses the Chat playground's model layer (resolveModel +
 * generateText — the same SDK /api/chat uses). No second fan-out,
 * no new keys, no new services: the same free Gemini / Groq /
 * OpenRouter models, the same server-only env vars.
 *
 * Flow: pre-filter (obviously out-of-scope questions are rejected
 * with no model call at all) -> fan out to the Chat models in
 * parallel (unconfigured models are skipped, failures are skipped)
 * -> fast path (when the models agree nearly verbatim, the longest
 * answer is spoken as-is, no consolidation call) -> one
 * consolidation call on the first available model merges the answers
 * into ONE short spoken answer, noting briefly if the models
 * disagree. The consolidator is also the scope judge: a question
 * outside FusionAI / its models / the user's document returns
 * outOfScope instead of an answer.
 *
 * Response: { answer, modelsUsed, disagreed, outOfScope,
 * prefiltered?, fastPath? }. `prefiltered` means the cheap
 * pre-filter rejected the question before any model call;
 * `fastPath` means the models agreed and the consolidation call
 * was skipped. No model configured -> 503 { error: "not_configured" }.
 * Every configured model failed, or consolidation failed ->
 * 502 { error: "models_unavailable" }. No stack traces, no key
 * material, ever.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const FANOUT_MAX_TOKENS = 300;
const CONSOLIDATION_MAX_TOKENS = 300;
/** One slow provider must not hold the whole answer hostage. */
const PER_MODEL_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("model timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

interface AskBody {
  question?: unknown;
  docExcerpt?: unknown;
}

export async function POST(req: Request): Promise<NextResponse> {
  // Per-IP burst limit (no accounts by design): each ask fans out to
  // several models, so bursts from one IP are refused with an honest
  // 429 before any model call. Normal Talk use is far below this.
  const originFailure = checkSameOrigin(req);
  if (originFailure) return guardResponse(originFailure, "sentence");
  // Access-code gate (flag-off by default; see lib/auth-gate.ts):
  // when required, refuse before the limiter and any model spend.
  const gate = await checkAccessGate(req);
  if (!gate.ok) return guardResponse(gate, "sentence");
  // Per-user daily quota (flag-off; lib/user-quota.ts): after
  // identity, before the shared limiter/global ceiling.
  const quota = await checkUserQuota("genie-ask", gate.userId);
  if (!quota.ok) return quotaResponse(quota, "code");
  const limit = await checkRateLimitShared(req, "genie-ask");
  if (!limit.allowed) {
    return NextResponse.json(rateLimitBody(limit), {
      status: 429,
      headers: { "Retry-After": String(limit.retryAfterSeconds) },
    });
  }
  const parsedBody = await readJsonBody<AskBody>(req, BODY_LIMITS["genie-ask"]);
  if (!parsedBody.ok) return guardResponse(parsedBody, "sentence");
  const body = (parsedBody.body ?? {}) as AskBody;
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json(
      { error: "question is required and must be a non-empty string." },
      { status: 400 },
    );
  }
  if (question.length > GENIE_ASK_MAX_QUESTION_CHARS) {
    return NextResponse.json(
      { error: `question is too long (max ${GENIE_ASK_MAX_QUESTION_CHARS} characters).` },
      { status: 400 },
    );
  }
  const docExcerpt =
    typeof body.docExcerpt === "string" && body.docExcerpt.trim()
      ? body.docExcerpt.trim().slice(0, 4000)
      : undefined;

  // Cheap pre-filter: an obviously out-of-scope question costs zero
  // model calls. Conservative — anything ambiguous fans out and lets
  // the consolidator judge.
  if (isObviouslyOutOfScope(question)) {
    return NextResponse.json({
      answer: "",
      modelsUsed: [],
      disagreed: false,
      outOfScope: true,
      prefiltered: true,
    });
  }

  // Fan-out: same Chat models as the playground, in parallel.
  const fanout = await Promise.allSettled(
    CHAT_MODELS.map(async (entry): Promise<FanoutAnswer | null> => {
      let model;
      try {
        model = resolveModel(entry.id);
      } catch (error) {
        if (error instanceof ApiKeyMissingError) return null; // skip silently
        return null;
      }
      try {
        const result = await withTimeout(
          generateText({
            model,
            system: buildFanoutSystemPrompt(),
            prompt: buildFanoutPrompt(question, docExcerpt),
            maxOutputTokens: FANOUT_MAX_TOKENS,
          }),
          PER_MODEL_TIMEOUT_MS,
        );
        const text = (result.text ?? "").trim();
        return text ? { label: entry.label, text } : null;
      } catch {
        return null; // one model's failure never fails the whole answer
      }
    }),
  );
  const answers = fanout
    .filter(
      (r): r is PromiseFulfilledResult<FanoutAnswer | null> =>
        r.status === "fulfilled",
    )
    .map((r) => r.value)
    .filter((a): a is FanoutAnswer => a !== null);

  if (answers.length === 0) {
    // Distinguish "nothing configured" from "everything failed".
    const anyConfigured = CHAT_MODELS.some((entry) => {
      try {
        resolveModel(entry.id);
        return true;
      } catch {
        return false;
      }
    });
    if (!anyConfigured) {
      return NextResponse.json({ error: "not_configured" }, { status: 503 });
    }
    return NextResponse.json(
      { error: "models_unavailable" },
      { status: 502 },
    );
  }

  // Fast path: when the models agree nearly verbatim, the longest
  // answer IS the spoken answer — no consolidation call, so the
  // answer arrives one round-trip sooner.
  const agreement = answersAgree(answers);
  if (agreement.agree) {
    return NextResponse.json({
      answer: agreement.answer,
      modelsUsed: answers.map((a) => a.label),
      disagreed: false,
      outOfScope: false,
      fastPath: true,
    });
  }

  // Consolidation: first available model merges into one spoken answer.
  let consolidator;
  try {
    consolidator = resolveModel(CHAT_MODELS[0].id);
  } catch {
    consolidator = null;
  }
  if (!consolidator) {
    // Gemini (first in CHAT_MODELS) has no key — consolidate on any
    // model that answered instead.
    try {
      const firstAnswering = CHAT_MODELS.find((m) =>
        answers.some((a) => a.label === m.label),
      );
      consolidator = firstAnswering ? resolveModel(firstAnswering.id) : null;
    } catch {
      consolidator = null;
    }
  }
  if (!consolidator) {
    return NextResponse.json(
      { error: "models_unavailable" },
      { status: 502 },
    );
  }
  let consolidated: string;
  try {
    const result = await withTimeout(
      generateText({
        model: consolidator,
        prompt: buildConsolidationPrompt(question, answers),
        maxOutputTokens: CONSOLIDATION_MAX_TOKENS,
      }),
      PER_MODEL_TIMEOUT_MS,
    );
    consolidated = (result.text ?? "").trim();
  } catch {
    return NextResponse.json(
      { error: "models_unavailable" },
      { status: 502 },
    );
  }
  if (!consolidated) {
    return NextResponse.json(
      { error: "models_unavailable" },
      { status: 502 },
    );
  }
  const parsed = parseConsolidation(consolidated);
  return NextResponse.json({
    answer: parsed.answer,
    modelsUsed: answers.map((a) => a.label),
    disagreed: parsed.disagreed,
    outOfScope: parsed.outOfScope,
  });
}
