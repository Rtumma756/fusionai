/**
 * Model registry — the single source of truth for which models the app offers.
 *
 * This file is SAFE to import from client code: it contains only public
 * metadata (labels, model IDs, base URLs, free-tier notes). It contains NO
 * API keys and NO secret values. The server resolves a registry `id` to a
 * provider client + key in `lib/providers.ts` (server-only).
 *
 * To add a model: add ONE entry here (plus its env key in `.env.local` and
 * in Vercel). The client may only ever send a registry `id`; the server
 * rejects anything not in this list.
 *
 * Model IDs / limits verified against the research report of 19 Nov 2026.
 * Free tiers rotate — re-check the provider console before relying on a limit.
 */

export type ProviderId =
  | "gemini"
  | "groq"
  | "openrouter"
  | "mistral"
  | "requesty"
  | "nvidia"
  | "sambanova"
  | "cohere";

export interface ModelEntry {
  /** Stable id the client sends; the server maps it to provider + model. */
  id: string;
  /** Display name shown in the model picker. */
  label: string;
  /** Short provider name shown in the column header. */
  provider: ProviderId;
  /** Exact model ID as the provider expects it. */
  model: string;
  /** OpenAI-compatible base URL for this provider. */
  baseURL: string;
  /** Name of the server-only env var holding this provider's API key. */
  envKey: string;
  /** Free-tier limit note (Nov 2026 research — verify in the provider console). */
  freeTierNote: string;
  /**
   * True for models that exist only for the Docs edit fallback chain.
   * They are hidden from the Chat model picker so Chat mode stays exactly
   * as it was; the edit route and BYOK use them via EDIT_FALLBACK_ORDER.
   */
  editOnly?: boolean;
  /**
   * Which BYOK stored key unlocks this entry for direct browser calls.
   * Set only on the Gemini / Groq / OpenRouter entries.
   */
  byokKey?: "gemini" | "groq" | "openrouter";
}

export const MODELS: ModelEntry[] = [
  {
    id: "gemini-lite",
    label: "Gemini 3.5 Flash-Lite",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GEMINI_API_KEY",
    freeTierNote: "Free: ~500 req/day, 250k TPM, no card (Google AI Studio)",
    byokKey: "gemini",
  },
  {
    id: "groq-oss",
    label: "GPT-OSS 120B (Groq)",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    baseURL: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
    freeTierNote: "Free: 30 RPM, 1,000 req/day, 8,000 TPM per model",
    byokKey: "groq",
  },
  {
    id: "openrouter-gemma",
    label: "Gemma 4 31B (OpenRouter :free)",
    provider: "openrouter",
    model: "google/gemma-4-31b-it:free",
    baseURL: "https://openrouter.ai/api/v1",
    envKey: "OPENROUTER_API_KEY",
    freeTierNote: "Free: 20 RPM, 50 req/day (1,000/day after a one-time $10 purchase)",
    byokKey: "openrouter",
  },
  {
    id: "mistral-small",
    label: "Mistral Small",
    provider: "mistral",
    model: "mistral-small-latest",
    baseURL: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    freeTierNote: "Free mode: no card; caps are per-account, see Admin Panel > API > Limits",
  },
  // --- Edit-only models (Docs fallback chain, hidden from Chat) ---
  // Gemini per-model rotation: quotas are per MODEL per project on the
  // SAME Gemini key — rotate model IDs, never keys. Gemma 3 27B goes
  // first (best editor for short sections), then 12B, 4B, Flash-Lite,
  // and flagship Flash last (only ~20 free requests/day).
  // Model IDs retire/rename often — check the Google AI Studio console.
  {
    id: "gemini-gemma-27b",
    label: "Gemma 3 27B (Gemini)",
    provider: "gemini",
    model: "gemma-3-27b-it",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GEMINI_API_KEY",
    freeTierNote: "Free: ~14,400 req/day per model, 15k TPM (measured Nov 2026, unpublished)",
    editOnly: true,
    byokKey: "gemini",
  },
  {
    id: "gemini-gemma-12b",
    label: "Gemma 3 12B (Gemini)",
    provider: "gemini",
    model: "gemma-3-12b-it",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GEMINI_API_KEY",
    freeTierNote: "Free: ~14,400 req/day per model, 15k TPM (measured Nov 2026, unpublished)",
    editOnly: true,
    byokKey: "gemini",
  },
  {
    id: "gemini-gemma-4b",
    label: "Gemma 3 4B (Gemini)",
    provider: "gemini",
    model: "gemma-3-4b-it",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GEMINI_API_KEY",
    freeTierNote: "Free: ~14,400 req/day per model, 15k TPM (measured Nov 2026, unpublished)",
    editOnly: true,
    byokKey: "gemini",
  },
  {
    id: "gemini-flash",
    label: "Gemini 3.5 Flash",
    provider: "gemini",
    model: "gemini-3.5-flash",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GEMINI_API_KEY",
    freeTierNote: "Free: ~20 req/day, 5 RPM, 250k TPM (measured Nov 2026, unpublished)",
    editOnly: true,
    byokKey: "gemini",
  },
  // Optional shared fallbacks — work fine with their keys unset (the chain
  // skips them); the user supplies keys later. Verify the free model ID in
  // each provider's dashboard before relying on it.
  {
    id: "requesty-gemma",
    label: "Gemma 3 27B (Requesty)",
    provider: "requesty",
    model: "google/gemma-3-27b-it",
    baseURL: "https://router.requesty.ai/v1",
    envKey: "REQUESTY_API_KEY",
    freeTierNote: "Free: 200 requests/day, no card",
    editOnly: true,
  },
  {
    id: "nvidia-gpt-oss",
    label: "GPT-OSS 120B (NVIDIA NIM — fallback tier)",
    provider: "nvidia",
    model: "openai/gpt-oss-120b",
    baseURL: "https://integrate.api.nvidia.com/v1",
    envKey: "NVIDIA_API_KEY",
    freeTierNote: "Free for prototyping only — no published daily cap, ~40 RPM reported; not a guaranteed quota",
    editOnly: true,
  },
  // Final small fallbacks (after OpenRouter). SambaNova: ~20 requests/day
  // per model while no payment method is linked, no card; models are
  // Preview / evaluation only and may be removed at short notice.
  {
    id: "sambanova-gpt-oss",
    label: "GPT-OSS 120B (SambaNova)",
    provider: "sambanova",
    model: "gpt-oss-120b",
    baseURL: "https://api.sambanova.ai/v1",
    envKey: "SAMBANOVA_API_KEY",
    freeTierNote: "Free: ~20 requests/day per model, no card; Preview models, evaluation only",
    editOnly: true,
  },
  {
    id: "sambanova-gemma",
    label: "Gemma 4 31B (SambaNova)",
    provider: "sambanova",
    model: "gemma-4-31B-it",
    baseURL: "https://api.sambanova.ai/v1",
    envKey: "SAMBANOVA_API_KEY",
    freeTierNote: "Free: ~20 requests/day per model, no card; Preview models, evaluation only",
    editOnly: true,
  },
  // Cohere trial key: 1,000 API calls/month shared across endpoints,
  // non-commercial only — trial keys are not permitted for production or
  // commercial use, so this is the last resort, labelled as such.
  {
    id: "cohere-command-a",
    label: "Command A (Cohere trial — non-commercial)",
    provider: "cohere",
    model: "command-a-03-2025",
    baseURL: "https://api.cohere.ai/compatibility/v1",
    envKey: "COHERE_API_KEY",
    freeTierNote: "Trial: 1,000 calls/month, non-commercial only; not for production use",
    editOnly: true,
  },
];

export const MAX_MODELS_PER_PROMPT = 3;

/** Models shown in the Chat picker — edit-only models stay out of Chat. */
export const CHAT_MODELS: ModelEntry[] = MODELS.filter((m) => !m.editOnly);

/**
 * Docs edit fallback order — the server half of the full cascade
 * (layers 3–9). The client runs cache → on-device → BYOK first; the
 * server route walks this list in order, stopping at the first success.
 * "cloudflare-worker" is a special id (not a registry model): the route
 * POSTs the same edit payload to the Worker URL in WORKER_AI_URL.
 * Order: Gemini Gemma 27B → 12B → 4B → Flash-Lite → Flash → Groq →
 * Requesty → NVIDIA NIM → Cloudflare Workers AI → OpenRouter :free →
 * SambaNova → Cohere trial. Providers without keys are skipped silently.
 */
export const EDIT_FALLBACK_ORDER: string[] = [
  "gemini-gemma-27b",
  "gemini-gemma-12b",
  "gemini-gemma-4b",
  "gemini-lite",
  "gemini-flash",
  "groq-oss",
  "requesty-gemma",
  "nvidia-gpt-oss",
  "cloudflare-worker",
  "openrouter-gemma",
  "sambanova-gpt-oss",
  "sambanova-gemma",
  "cohere-command-a",
];

export function getModelById(id: string): ModelEntry | undefined {
  return MODELS.find((m) => m.id === id);
}
