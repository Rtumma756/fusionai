/**
 * On-device editing (cascade layer 1) — no API, no tokens, no data
 * leaves the browser.
 *
 * Tries, in order:
 *   1. Chrome Prompt API (Gemini Nano) — only when the model is already
 *      downloaded ("readily"). If Chrome reports "after-download" we skip
 *      silently rather than blocking an edit on a multi-GB download.
 *   2. WebLLM — a small Qwen3 0.6B model run in the browser via WebGPU.
 *      The first use downloads ~335 MB once (cached afterwards); the
 *      engine is reused across edits in the session. A 120 s timeout
 *      keeps a slow first download from hanging the edit. This step is
 *      OPT-IN ONLY (localStorage "fusionai:ondevice-webllm" = "1",
 *      toggled in the Docs UI) — a ~335 MB download must never start
 *      without the user asking for it. When it is off, this step returns
 *      null immediately and makes no network request at all.
 *
 * Anything unsupported, unavailable, or too slow returns null and the
 * cascade moves on to BYOK / the server — never an error. Only short
 * sections are attempted (Nano's context is ~4k input tokens; a 0.6B
 * model is only good for short edits).
 */

import { EDIT_SYSTEM_PROMPT, buildEditPrompt } from "./edit-prompt";
import type { MLCEngine } from "@mlc-ai/web-llm";

export interface OnDeviceResult {
  text: string;
  /** "chrome-nano" | "webllm-qwen3-0.6b" */
  model: string;
  modelLabel: string;
  estimatedInputTokens: 0;
  estimatedOutputTokens: 0;
}

/** ~2k tokens of section text — fits Nano's ~4k input context with room. */
const MAX_ONDEVICE_SECTION_CHARS = 8000;
/** WebLLM's 0.6B model is only trusted with short edits. */
const MAX_WEBLLM_SECTION_CHARS = 4000;

declare global {
  interface Window {
    LanguageModel?: {
      availability: (
        options?: Record<string, unknown>,
      ) => Promise<"readily" | "after-download" | "no">;
      create: (options?: Record<string, unknown>) => Promise<{
        prompt: (input: string) => Promise<string>;
        destroy: () => void;
      }>;
    };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("Timed out.")),
      ms,
    );
    promise.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function tryChromePromptApi(
  prompt: string,
): Promise<OnDeviceResult | null> {
  try {
    const LM = window.LanguageModel;
    if (!LM) return null;
    const availability = await LM.availability();
    if (availability !== "readily") return null;
    const session = await LM.create({
      initialPrompts: [{ role: "system", content: EDIT_SYSTEM_PROMPT }],
    });
    try {
      const text = (await session.prompt(prompt)).trim();
      if (!text) return null;
      return {
        text,
        model: "chrome-nano",
        modelLabel: "Gemini Nano (on-device)",
        estimatedInputTokens: 0,
        estimatedOutputTokens: 0,
      };
    } finally {
      session.destroy();
    }
  } catch {
    return null;
  }
}

let webLlmEnginePromise: Promise<MLCEngine> | null = null;

/** Opt-in flag for the WebLLM step — a ~335 MB model download must never
 * start without the user asking for it. */
export const WEBLLM_OPT_IN_KEY = "fusionai:ondevice-webllm";

export function isWebLlmEnabled(): boolean {
  try {
    return window.localStorage.getItem(WEBLLM_OPT_IN_KEY) === "1";
  } catch {
    return false;
  }
}

async function tryWebLlm(prompt: string): Promise<OnDeviceResult | null> {
  try {
    // Opt-in only, and only on a WebGPU-capable browser. No network
    // request happens at all when the user has not enabled this.
    if (!isWebLlmEnabled()) return null;
    if (!(navigator as Navigator & { gpu?: unknown }).gpu) return null;
    const { CreateMLCEngine } = await import("@mlc-ai/web-llm");
    const enginePromise =
      webLlmEnginePromise ??
      CreateMLCEngine("Qwen3-0.6B-q4f16_1-MLC", {
        initProgressCallback: () => undefined,
      });
    webLlmEnginePromise = enginePromise;
    // A failed load must not poison later edits — retry next time.
    enginePromise.catch(() => {
      if (webLlmEnginePromise === enginePromise) webLlmEnginePromise = null;
    });
    const engine = await withTimeout(enginePromise, 120_000);
    const reply = await engine.chat.completions.create({
      messages: [
        { role: "system", content: EDIT_SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      temperature: 0,
      max_tokens: 1500,
    });
    const text = reply.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) return null;
    return {
      text,
      model: "webllm-qwen3-0.6b",
      modelLabel: "Qwen3 0.6B (on-device)",
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
    };
  } catch {
    return null;
  }
}

/**
 * Attempt an on-device edit. Returns null when the device/browser cannot
 * do it (no Prompt API, no WebGPU, section too long, load timed out) —
 * the caller then continues the cascade. Costs 0 tokens either way.
 */
export async function tryOnDeviceEdit(
  sectionText: string,
  instruction: string,
  docKind: "pdf" | "docx" | "xlsx",
): Promise<OnDeviceResult | null> {
  if (sectionText.length > MAX_ONDEVICE_SECTION_CHARS) return null;
  const prompt = buildEditPrompt(sectionText, instruction, docKind);
  const chromeResult = await tryChromePromptApi(prompt);
  if (chromeResult) return chromeResult;
  if (sectionText.length > MAX_WEBLLM_SECTION_CHARS) return null;
  return tryWebLlm(prompt);
}
