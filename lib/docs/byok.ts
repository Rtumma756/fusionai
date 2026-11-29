/**
 * Bring-your-own-key (BYOK) — optional, zero cost to the owner.
 *
 * A visitor can paste their own free API key (Gemini, Groq, or OpenRouter).
 * The key is stored ONLY in this browser's localStorage and is used for
 * direct browser-to-provider edit calls, so it never touches our server
 * and never touches the owner's keys. Each visitor's free quota multiplies
 * the app's total free capacity at zero cost to the owner.
 *
 * When no BYOK key is set, the app uses the server /api/edit route with
 * the owner's keys and the same fallback chain.
 *
 * Security note (also shown in the UI): a key in localStorage is readable
 * by any script running on this page, so BYOK is for free-tier keys only —
 * never paste a paid key with billing attached.
 */

import { estimateTokens } from "./tokens";
import { EDIT_SYSTEM_PROMPT, buildEditPrompt } from "./edit-prompt";
import { MAX_SECTION_CHARS } from "./sectioning";
import {
  EDIT_FALLBACK_ORDER,
  getModelById,
  type ModelEntry,
} from "../models";

export type ByokProviderId = "gemini" | "groq" | "openrouter";

export interface ByokKeys {
  gemini?: string;
  groq?: string;
  openrouter?: string;
}

export const BYOK_STORAGE_KEY = "fusionai:byok:v1";

/**
 * Providers the visitor can drive with their own key, in cascade order.
 * Derived from the registry (EDIT_FALLBACK_ORDER + the byokKey field) so
 * BYOK and the server chain can never drift apart: Gemini per-model
 * rotation on the visitor's key (Gemma 27B → 12B → 4B → Flash-Lite →
 * Flash), then Groq, then OpenRouter :free.
 */
const BYOK_PROVIDERS: ModelEntry[] = EDIT_FALLBACK_ORDER.map((id) =>
  getModelById(id),
).filter((e): e is ModelEntry => Boolean(e?.byokKey));

/** Per-provider headers for direct browser calls (OpenRouter only). */
const BYOK_HEADERS: Partial<Record<string, Record<string, string>>> = {
  openrouter: {
    "HTTP-Referer": "https://ai-fiesta-prototype.vercel.app",
    "X-Title": "FusionAI Docs",
  },
};

/** First model id in the fallback order for which a key is available. */
export function firstByokModelId(keys: ByokKeys): string | null {
  for (const provider of BYOK_PROVIDERS) {
    if (provider.byokKey && keys[provider.byokKey]) return provider.id;
  }
  return null;
}

export function loadByokKeys(): ByokKeys {
  try {
    const raw = window.localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ByokKeys;
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: ByokKeys = {};
    for (const id of ["gemini", "groq", "openrouter"] as const) {
      const v = parsed[id];
      if (typeof v === "string" && v.trim()) out[id] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function saveByokKeys(keys: ByokKeys): void {
  try {
    const cleaned: ByokKeys = {};
    for (const id of ["gemini", "groq", "openrouter"] as const) {
      const v = keys[id];
      if (typeof v === "string" && v.trim()) cleaned[id] = v.trim();
    }
    window.localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // localStorage full or unavailable — BYOK simply won't persist.
  }
}

export function clearByokKeys(): void {
  try {
    window.localStorage.removeItem(BYOK_STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

export function hasAnyByokKey(keys: ByokKeys): boolean {
  return Boolean(keys.gemini || keys.groq || keys.openrouter);
}

export interface ByokEditResult {
  text: string;
  model: string;
  modelLabel: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
}

/**
 * Edit one section directly against the provider, from the browser, with
 * the visitor's own key. Same fallback order as the server route
 * (Gemini rotation → Groq → OpenRouter :free), same prompt, same
 * 1,500-token cap. Throws a plain-language Error if every configured
 * provider fails.
 */
export async function editWithByok(
  sectionText: string,
  instruction: string,
  docKind: "pdf" | "docx" | "xlsx",
  keys: ByokKeys,
): Promise<ByokEditResult> {
  if (sectionText.length > MAX_SECTION_CHARS) {
    throw new Error(
      `Section is too large (${sectionText.length.toLocaleString()} characters, max ${MAX_SECTION_CHARS.toLocaleString()}). Split it into smaller sections first.`,
    );
  }
  const prompt = buildEditPrompt(sectionText, instruction, docKind);
  const estimatedInputTokens = estimateTokens(
    EDIT_SYSTEM_PROMPT.length + prompt.length,
  );
  const failures: string[] = [];
  for (const provider of BYOK_PROVIDERS) {
    const apiKey = provider.byokKey ? keys[provider.byokKey] : undefined;
    if (!apiKey) continue;
    try {
      const res = await fetch(`${provider.baseURL}chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          ...(BYOK_HEADERS[provider.provider] ?? {}),
        },
        body: JSON.stringify({
          model: provider.model,
          messages: [
            { role: "system", content: EDIT_SYSTEM_PROMPT },
            { role: "user", content: prompt },
          ],
          max_tokens: 1500,
          temperature: 0,
        }),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        failures.push(
          `${provider.label}: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 120)}` : ""}`,
        );
        continue;
      }
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = data.choices?.[0]?.message?.content?.trim() ?? "";
      if (!text) {
        failures.push(`${provider.label}: returned an empty reply.`);
        continue;
      }
      return {
        text,
        model: provider.id,
        modelLabel: provider.label,
        estimatedInputTokens,
        estimatedOutputTokens: estimateTokens(text.length),
      };
    } catch (error) {
      failures.push(
        `${provider.label}: ${error instanceof Error ? error.message : "request failed."}`,
      );
    }
  }
  if (failures.length === 0) {
    throw new Error("No BYOK key is set for any provider.");
  }
  throw new Error(
    `All of your keys failed to edit this section. Your document is unchanged. Details: ${failures.join(" | ")}`,
  );
}
