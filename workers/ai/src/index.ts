/**
 * FusionAI Docs — Cloudflare Workers AI edit endpoint.
 *
 * POST /edit  { sectionText, instruction, docKind }
 *   -> { text, model, modelLabel, estimatedInputTokens, estimatedOutputTokens }
 * GET  /health -> { ok: true }
 *
 * Same edit prompt as the app (see lib/docs/edit-prompt.ts): return ONLY
 * the revised section text. Quality first: Llama 3.3 70B fp8-fast
 * (~130 Neurons per short edit — ~75 edits/day on the free 10,000
 * Neurons/day). If the 70B call fails or is rate-limited, fall back to
 * the small Llama 3.1 8B model for volume (a few Neurons per call).
 * Never enable the paid tier in the Cloudflare dashboard — the free
 * allowance resets daily at 00:00 UTC; beyond it the Worker 429s and
 * the app's cascade moves on to OpenRouter.
 */

const EDIT_SYSTEM_PROMPT = `You are a precise document editor. The user gives you ONE section of a document and ONE change instruction. Return ONLY the revised section text — the complete section with the requested change applied, preserving all unchanged content verbatim. Do not add commentary, explanations, headings, markdown fences, or summaries. Do not add content the user did not ask for. If the instruction cannot be applied to this section, return the section unchanged.`;

const MAX_SECTION_CHARS = 16000;
const MAX_INSTRUCTION_CHARS = 2000;
const MAX_OUTPUT_TOKENS = 1500;

interface Env {
  AI: {
    run: (
      model: string,
      options: { messages: { role: string; content: string }[]; max_tokens: number },
    ) => Promise<{ response?: string } | string>;
  };
  ALLOWED_ORIGIN?: string;
}

function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

function jsonResponse(body: unknown, status = 200, origin = "*"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = env.ALLOWED_ORIGIN ?? "*";
    if (request.method === "OPTIONS") {
      return jsonResponse(null, 204, origin);
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true }, 200, origin);
    }
    if (request.method !== "POST" || url.pathname !== "/edit") {
      return jsonResponse({ error: "Use POST /edit." }, 404, origin);
    }

    let body: {
      sectionText?: unknown;
      instruction?: unknown;
      docKind?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "Request body must be valid JSON." }, 400, origin);
    }
    const { sectionText, instruction, docKind } = body;
    if (typeof sectionText !== "string" || !sectionText.trim()) {
      return jsonResponse({ error: "sectionText is required." }, 400, origin);
    }
    if (sectionText.length > MAX_SECTION_CHARS) {
      return jsonResponse(
        { error: `Section is too large (max ${MAX_SECTION_CHARS} characters).` },
        400,
        origin,
      );
    }
    if (typeof instruction !== "string" || !instruction.trim()) {
      return jsonResponse({ error: "instruction is required." }, 400, origin);
    }
    if (instruction.length > MAX_INSTRUCTION_CHARS) {
      return jsonResponse(
        { error: `Instruction is too long (max ${MAX_INSTRUCTION_CHARS} characters).` },
        400,
        origin,
      );
    }
    if (
      typeof docKind !== "string" ||
      !["pdf", "docx", "xlsx"].includes(docKind)
    ) {
      return jsonResponse(
        { error: "docKind must be pdf, docx, or xlsx." },
        400,
        origin,
      );
    }

    const userPrompt =
      `Document type: ${docKind}\n\nSection text:\n${sectionText}\n\n` +
      `Requested change:\n${instruction.trim()}\n\nReturn only the revised section text.`;
    const messages = [
      { role: "system", content: EDIT_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ];
    const estimatedInputTokens = estimateTokens(
      EDIT_SYSTEM_PROMPT.length + userPrompt.length,
    );

    const attempts: { model: string; label: string }[] = [
      {
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        label: "Llama 3.3 70B (Cloudflare Workers AI)",
      },
      {
        model: "@cf/meta/llama-3.1-8b-instruct",
        label: "Llama 3.1 8B (Cloudflare Workers AI)",
      },
    ];
    const failures: string[] = [];
    for (const attempt of attempts) {
      try {
        const result = await env.AI.run(attempt.model, {
          messages,
          max_tokens: MAX_OUTPUT_TOKENS,
        });
        const text =
          typeof result === "string"
            ? result.trim()
            : (result.response ?? "").trim();
        if (!text) {
          failures.push(`${attempt.label}: returned an empty reply.`);
          continue;
        }
        return jsonResponse(
          {
            text,
            model: "cloudflare-worker",
            modelLabel: attempt.label,
            estimatedInputTokens,
            estimatedOutputTokens: estimateTokens(text.length),
          },
          200,
          origin,
        );
      } catch (error) {
        failures.push(
          `${attempt.label}: ${error instanceof Error ? error.message : "request failed."}`,
        );
      }
    }
    return jsonResponse(
      { error: `Workers AI failed: ${failures.join(" | ")}` },
      502,
      origin,
    );
  },
};
