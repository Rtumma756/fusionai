import { generateText } from "ai";
import {
  ApiKeyMissingError,
  ModelNotFoundError,
  resolveModel,
} from "@/lib/providers";
import { getModelById, EDIT_FALLBACK_ORDER } from "@/lib/models";
import { estimateTokens } from "@/lib/docs/tokens";
import { MAX_SECTION_CHARS } from "@/lib/docs/sectioning";
import { EDIT_SYSTEM_PROMPT, buildEditPrompt } from "@/lib/docs/edit-prompt";
import { checkRateLimitShared, rateLimitResponse } from "@/lib/rate-limit";
import { checkAccessGate } from "@/lib/auth-gate";
import { checkUserQuota, quotaResponse } from "@/lib/user-quota";
import {
  BODY_LIMITS,
  checkSameOrigin,
  guardResponse,
  readJsonBody,
} from "@/lib/request-guard";

export const maxDuration = 60;

/**
 * POST /api/edit
 * Body: { sectionText: string, instruction: string, docKind: "pdf"|"docx"|"xlsx" }
 *
 * Token discipline: the client sends ONLY one section (never the whole
 * document) and the model returns ONLY the revised section text (never a
 * full rewrite). Server-side fallback, in EDIT_FALLBACK_ORDER — the
 * server half of the full cascade (layers 3–9): Gemini Gemma 27B → 12B →
 * 4B → Flash-Lite → Flash → Groq → Requesty → NVIDIA NIM → Cloudflare
 * Workers AI (only when WORKER_AI_URL is set) → OpenRouter :free →
 * SambaNova → Cohere trial. Providers whose keys are not configured are
 * skipped silently, never an error.
 * Response: { text, model, modelLabel, estimatedInputTokens,
 * estimatedOutputTokens }. If every layer fails, 502 — the client
 * keeps the document and the pending change intact.
 */

const MAX_INSTRUCTION_CHARS = 2000;
const MAX_OUTPUT_TOKENS = 1500;

interface EditRequestBody {
  sectionText?: unknown;
  instruction?: unknown;
  docKind?: unknown;
}

function errorResponse(status: number, message: string) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function POST(req: Request) {
  // Per-IP burst limit (no accounts by design): refuse with an honest
  // 429 before any provider/quota spend. Normal use is far below this.
  const originFailure = checkSameOrigin(req);
  if (originFailure) return guardResponse(originFailure, "sentence");
  // Access-code gate (flag-off by default; see lib/auth-gate.ts):
  // when required, refuse before the limiter and any model spend.
  const gate = await checkAccessGate(req);
  if (!gate.ok) return guardResponse(gate, "sentence");
  // Per-user daily quota (flag-off; lib/user-quota.ts): after
  // identity, before the shared limiter/global ceiling.
  const quota = await checkUserQuota("edit", gate.userId);
  if (!quota.ok) return quotaResponse(quota, "sentence");
  const limit = await checkRateLimitShared(req, "edit");
  if (!limit.allowed) return rateLimitResponse(limit);

  const parsed = await readJsonBody<EditRequestBody>(req, BODY_LIMITS.edit);
  if (!parsed.ok) return guardResponse(parsed, "sentence");
  const body = (parsed.body ?? {}) as EditRequestBody;

  const { sectionText, instruction, docKind } = body;

  if (typeof sectionText !== "string" || sectionText.trim().length === 0) {
    return errorResponse(400, "sectionText is required.");
  }
  if (sectionText.length > MAX_SECTION_CHARS) {
    return errorResponse(
      400,
      `Section is too large (${sectionText.length.toLocaleString()} characters, max ${MAX_SECTION_CHARS.toLocaleString()}). Split it into smaller sections first.`,
    );
  }
  if (typeof instruction !== "string" || instruction.trim().length === 0) {
    return errorResponse(400, "instruction is required.");
  }
  if (instruction.length > MAX_INSTRUCTION_CHARS) {
    return errorResponse(
      400,
      `Instruction is too long (max ${MAX_INSTRUCTION_CHARS} characters).`,
    );
  }
  if (
    typeof docKind !== "string" ||
    !["pdf", "docx", "xlsx"].includes(docKind)
  ) {
    return errorResponse(400, "docKind must be pdf, docx, or xlsx.");
  }
  const kind = docKind as "pdf" | "docx" | "xlsx";

  const prompt = buildEditPrompt(sectionText, instruction, kind);
  const estimatedInputTokens = estimateTokens(
    EDIT_SYSTEM_PROMPT.length + prompt.length,
  );

  const failures: string[] = [];
  const skipped: string[] = [];
  for (const modelId of EDIT_FALLBACK_ORDER) {
    // Cloudflare Workers AI is a special step: it is not a registry model
    // but a separate Worker (see workers/ai/) that speaks this same edit
    // payload. Called only when WORKER_AI_URL is set; skipped otherwise.
    if (modelId === "cloudflare-worker") {
      const workerUrl = process.env.WORKER_AI_URL;
      if (!workerUrl) {
        skipped.push("Cloudflare Workers AI: WORKER_AI_URL not set.");
        continue;
      }
      try {
        const workerRes = await fetch(
          `${workerUrl.replace(/\/$/, "")}/edit`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sectionText, instruction, docKind: kind }),
            signal: AbortSignal.timeout(60000),
          },
        );
        const workerData = (await workerRes.json().catch(() => ({}))) as {
          error?: string;
          text?: string;
          model?: string;
          modelLabel?: string;
          estimatedInputTokens?: number;
          estimatedOutputTokens?: number;
        };
        const workerText = workerData.text?.trim() ?? "";
        if (!workerRes.ok || !workerText) {
          failures.push(
            `Cloudflare Workers AI: ${workerData.error ?? `HTTP ${workerRes.status}`}`,
          );
          continue;
        }
        return new Response(
          JSON.stringify({
            text: workerText,
            model: workerData.model ?? "cloudflare-worker",
            modelLabel:
              workerData.modelLabel ?? "Cloudflare Workers AI",
            estimatedInputTokens:
              workerData.estimatedInputTokens ?? estimatedInputTokens,
            estimatedOutputTokens:
              workerData.estimatedOutputTokens ??
              estimateTokens(workerText.length),
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      } catch (error) {
        failures.push(
          `Cloudflare Workers AI: ${error instanceof Error ? error.message : "request failed."}`,
        );
        continue;
      }
    }
    let model;
    try {
      model = resolveModel(modelId);
    } catch (error) {
      if (error instanceof ApiKeyMissingError) {
        skipped.push(`${modelId}: ${error.message}`);
        continue;
      }
      if (error instanceof ModelNotFoundError) {
        failures.push(`${modelId}: ${error.message}`);
        continue;
      }
      failures.push(`${modelId}: failed to resolve model.`);
      continue;
    }
    try {
      const result = await generateText({
        model,
        system: EDIT_SYSTEM_PROMPT,
        prompt,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      });
      const text = result.text.trim();
      if (!text) {
        failures.push(`${modelId}: returned an empty reply.`);
        continue;
      }
      const entry = getModelById(modelId);
      return new Response(
        JSON.stringify({
          text,
          model: modelId,
          modelLabel: entry?.label ?? modelId,
          estimatedInputTokens,
          estimatedOutputTokens: estimateTokens(text.length),
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      const message =
        error instanceof Error ? error.message : "Provider request failed.";
      failures.push(
        `${modelId}: ${statusCode === 429 ? "rate-limited — " : ""}${message}`,
      );
    }
  }

  return errorResponse(
    502,
    `Every layer of the edit cascade failed. Your document is unchanged — retry in a moment. Failed: ${failures.join(" | ") || "none attempted"}. Skipped (not configured): ${skipped.join(" | ") || "none"}.`,
  );
}
