/**
 * FusionAI "Genie" — floating HELP assistant (English only).
 *
 * Client-side only: keyword/intent matching over a fixed knowledge base.
 * No API key, no backend call, no cost, no LLM — Genie answers from the
 * app's own registry data (models, free-tier notes, fallback cascade,
 * upload cap, BYOK, on-device editing, IndexedDB storage) and from fixed
 * how-to guidance. Genie NEVER invents numbers: every figure below comes
 * from the registry or a named constant in this repo.
 *
 * THIS APP IS DIFFERENT from IndiaInvest's Genie: Genie here is a HELP
 * assistant first. It answers how-to questions and questions about the
 * app's own features and limits from this knowledge base, instantly and
 * with no model call. For questions OUTSIDE the help content — about
 * FusionAI, its models, or the user's document — it asks the Chat
 * models underneath (POST /api/genie-ask) and speaks back ONE
 * consolidated answer. It never answers general questions, never
 * writes content, never edits a document. Anything open-ended belongs
 * in Chat (general questions) or Docs (document edits), and Genie
 * says so.
 *
 * TALK ONLY: there is no text chat. The rule-based routeQuestion()
 * below serves the browser-voice Talk fallback (spoken question in,
 * spoken answer out) and decides whether a question is help (instant),
 * models (fan-out), or a redirect. The Live voice path is grounded on
 * buildLiveSnapshot() + the getAppSnapshot and askModels tools instead.
 */

import {
  CHAT_MODELS,
  EDIT_FALLBACK_ORDER,
  getModelById,
  MAX_MODELS_PER_PROMPT,
} from "./models";
import { MAX_FILE_BYTES } from "./docs/limits";
import { MAX_SECTION_CHARS } from "./docs/sectioning";
import { ADOBE_MONTHLY_CAP } from "./docs/adobe-usage";
import { loadWork } from "./docs/store";
import type { DocModel } from "./docs/types";

export interface GenieContext {
  /** Which half of the app the user is looking at right now. */
  mode: "chat" | "docs";
  /** Whether this browser has any BYOK key saved. */
  byokConfigured: boolean;
}

export const FREE_TIER_NOTE =
  "Live voice runs on Gemini's free tier — Google may use audio to improve its products. A paid plan (about $0.84/month) keeps it private.";

function formatBytes(n: number): string {
  return `${(n / 1024 / 1024).toFixed(0)} MB`;
}

function chatModelsAnswer(ctx: GenieContext): string {
  const lines = CHAT_MODELS.map(
    (m) => `• ${m.label} — ${m.freeTierNote}.`,
  );
  return [
    `Chat compares up to ${MAX_MODELS_PER_PROMPT} models side by side. Pick the models you want, type one question, and each model answers in its own column. These are the models in the Chat picker:`,
    ...lines,
    ctx.byokConfigured
      ? "You have a BYOK key saved in this browser — Docs edits can also run on your own key (see BYOK below)."
      : "Models with no server key configured show as not configured in Chat — the app skips them rather than failing the whole prompt.",
    "Free tiers change — the notes above are from the app's registry (November 2026 research), so check the provider console before relying on a limit.",
  ].join("\n");
}

function docsCascadeAnswer(): string {
  const order = EDIT_FALLBACK_ORDER.map((id) => {
    if (id === "cloudflare-worker") return "Cloudflare Workers AI";
    return getModelById(id)?.label ?? id;
  });
  return [
    "When you ask Docs to edit a section, it walks a fallback chain in order and stops at the first success:",
    `1. Cached edit — an identical edit (same section, same instruction) is reused from this browser, costing 0 tokens.`,
    "2. On-device — Chrome's Gemini Nano, if it is already downloaded; or WebLLM (Qwen3 0.6B in the browser) if you opted in. Nothing leaves the browser.",
    "3. BYOK — your own Gemini, Groq or OpenRouter key, if you saved one in this browser. The edit goes straight from your browser to the provider.",
    `4. Server — /api/edit tries, in order: ${order.join(" → ")}. Providers with no key are skipped silently.`,
    "If every step fails, your document is unchanged and the app tells you why.",
  ].join("\n");
}

type AnswerFn = (ctx: GenieContext) => string;

interface Intent {
  id: string;
  keywords: string[];
  answer: AnswerFn;
}

function fixed(text: string): AnswerFn {
  return () => text;
}

/** What Genie says when a question belongs in Chat or Docs instead. */
export const REDIRECT_TEXT =
  "That's a job for the Chat playground, not for me — I'm the help assistant, I only explain how FusionAI itself works. Tap Chat at the top, pick up to 3 models, and ask your question there to compare their answers side by side.";

const INTENTS: Intent[] = [
  {
    id: "greeting",
    keywords: ["hello", "hi", "hey", "good morning", "good afternoon", "good evening"],
    answer: fixed(
      "Hello! I'm Genie, the helper for FusionAI. I can explain how to use Chat and Docs — the models, the fallback chain, BYOK keys, on-device editing, the upload limit, and where your work is saved. If a question isn't about how FusionAI works, I'll check it with the Chat models and speak back one answer. I don't answer general questions or edit documents myself — that's what Chat and Docs are for. What would you like to know?",
    ),
  },
  {
    id: "chat-how",
    keywords: [
      "how do i use chat",
      "how to use chat",
      "use chat",
      "chat work",
      "how does chat work",
      "ask once",
      "compare answers",
    ],
    answer: (ctx) =>
      [
        `Chat is the playground: ask once, compare answers from free AI models side by side. Pick up to ${MAX_MODELS_PER_PROMPT} models, type your question, and each model answers in its own column.`,
        "Your chats are saved in this browser, so you can come back to earlier conversations. No account, no card — the app's keys stay on the server and never reach your browser.",
        ctx.mode === "docs"
          ? "You're in Docs right now — tap Chat at the top to switch to the playground."
          : "You're in Chat already — pick your models and ask away.",
        "If a model shows as not configured, its key isn't set up yet — the other models still answer.",
      ].join("\n"),
  },
  {
    id: "chat-models",
    keywords: [
      "what models",
      "which models",
      "models in chat",
      "model picker",
      "gemini",
      "groq",
      "openrouter",
      "mistral",
      "gpt-oss",
      "gemma",
      "flash-lite",
    ],
    answer: chatModelsAnswer,
  },
  {
    id: "docs-how",
    keywords: [
      "how do i edit",
      "how to edit",
      "edit a document",
      "edit a doc",
      "docs work",
      "how does docs work",
      "upload",
      "how do i use docs",
      "how to use docs",
      "use docs",
    ],
    answer: (ctx) =>
      [
        "Docs studio edits a document with AI in four steps: Upload your file, Edit a section with an instruction, review the Changes (green is added, red strikethrough is removed), then Download the final file.",
        `Upload a PDF, Word (.docx) or Excel (.xlsx) file up to ${formatBytes(MAX_FILE_BYTES)}. The file is parsed in your browser — it never leaves the browser and parsing costs zero tokens.`,
        `Each edit sends only the section you're editing (at most ${MAX_SECTION_CHARS.toLocaleString()} characters, about 4,000 tokens), and each edit reply is capped at 1,500 tokens.`,
        "You preview every edit before it is applied — nothing changes until you accept it.",
        ctx.mode === "chat"
          ? "You're in Chat right now — tap Docs at the top to open the studio."
          : "You're in Docs already — upload a file to get started.",
      ].join("\n"),
  },
  {
    id: "docs-cascade",
    keywords: [
      "fallback",
      "cascade",
      "fallback chain",
      "what happens if",
      "fails",
      "fail",
      "which model edits",
      "edit model",
      "retry",
    ],
    answer: docsCascadeAnswer,
  },
  {
    id: "byok",
    keywords: ["byok", "bring your own key", "own key", "my key", "my own api key", "api key"],
    answer: (ctx) =>
      [
        "BYOK means bring your own key. You can paste your own free API key for Gemini, Groq or OpenRouter, and Docs edits will run directly from your browser to that provider — it never touches the server or the owner's keys.",
        "Your key is stored ONLY in this browser's localStorage, and each visitor's free quota adds to the app's total free capacity at no cost to the owner.",
        "Only free-tier keys: a key saved in localStorage can be read by any script on this page, so never paste a paid key with billing attached.",
        ctx.byokConfigured
          ? "You already have a BYOK key saved in this browser — Docs will try it (Gemini per-model rotation first, then Groq, then OpenRouter) before falling back to the server."
          : "No BYOK key is saved in this browser yet — set one in Docs studio, or leave it blank and the app uses the server route with the owner's keys.",
      ].join("\n"),
  },
  {
    id: "ondevice",
    keywords: [
      "on-device",
      "on device",
      "ondevice",
      "offline",
      "nano",
      "webllm",
      "qwen",
      "chrome prompt",
      "no api",
      "without api",
    ],
    answer: fixed(
      "On-device editing runs entirely in your browser — no API, no tokens, nothing leaves the browser. It tries Chrome's Gemini Nano first, but only if the model is already downloaded (it never starts a multi-gigabyte download on its own). Then, only if you opted in, WebLLM runs a small Qwen3 0.6B model in the browser via WebGPU — the first use downloads about 335 MB once and is cached after that, with a 120-second timeout. On-device only handles short sections (Nano up to 8,000 characters, WebLLM up to 4,000). If it can't help, the edit moves on to BYOK or the server — never an error.",
    ),
  },
  {
    id: "upload",
    keywords: [
      "upload limit",
      "upload cap",
      "file size",
      "max file",
      "how big",
      "file type",
      "pdf",
      "docx",
      "xlsx",
      "spreadsheet",
      "excel",
      "word",
    ],
    answer: fixed(
      `Docs accepts PDF, Word (.docx) and Excel (.xlsx) files up to ${formatBytes(MAX_FILE_BYTES)} each. Parsing happens in your browser, so the file never leaves the browser. For small PDFs (4 MB or less) that the browser can't read, the app can fall back to Adobe PDF Services — that fallback is capped at ${ADOBE_MONTHLY_CAP} uses per month per browser.`,
    ),
  },
  {
    id: "storage",
    keywords: [
      "where is my",
      "saved",
      "save",
      "storage",
      "indexeddb",
      "my document",
      "my chat",
      "history",
      "do you store",
      "privacy",
      "my data",
    ],
    answer: fixed(
      "Your work stays in this browser. The working document is saved in IndexedDB (one document, reloaded when you come back), and your chats are saved in this browser too. The document never leaves the browser except as an edit request for the one section you're editing — and the sidecar JSON download is your portable backup. BYOK keys, if you set any, are stored only in this browser's localStorage. Nothing is shared across people or devices.",
    ),
  },
  {
    id: "limits",
    keywords: [
      "limit",
      "limits",
      "limitation",
      "free tier",
      "quota",
      "how much",
      "cost",
      "price",
      "pay",
      "card",
    ],
    answer: (ctx) =>
      [
        "FusionAI is free tier, no card. The limits that matter:",
        `• Chat: up to ${MAX_MODELS_PER_PROMPT} models per question. Each model's free tier is shown in the picker — for example Gemini Flash-Lite is about 500 requests a day, Groq GPT-OSS 120B is 1,000 a day, OpenRouter Gemma 4 31B is 50 a day (free).`,
        `• Docs: files up to ${formatBytes(MAX_FILE_BYTES)}; each edit sends at most ${MAX_SECTION_CHARS.toLocaleString()} characters and the reply is capped at 1,500 tokens.`,
        "• On-device editing costs 0 tokens. A cached edit (same section, same instruction) also costs 0 tokens.",
        "• Live voice (Talk mode) runs on Gemini's free tier — see the note at the bottom of this panel.",
        "• Fair use: each visitor has a per-minute allowance (for example 15 Talk questions a minute), normally counted across the whole app when the shared limiter is connected, plus a daily fair-use ceiling per feature. It is still not a guaranteed spend cap, so a free tier can still run out for the day.",
        ctx.byokConfigured
          ? "• You have a BYOK key saved, so your own free quota also applies to Docs edits from this browser."
          : "• No BYOK key is saved in this browser — your Docs edits use the server keys and the shared fallback chain.",
        "Free tiers change — check the provider console before relying on a limit.",
      ].join("\n"),
  },
  {
    id: "create-or-edit",
    keywords: [
      "write",
      "write me",
      "draft",
      "summarise",
      "summarize",
      "edit my",
      "edit the document",
      "change my document",
      "rewrite",
    ],
    answer: fixed(REDIRECT_TEXT),
  },
  {
    id: "help",
    keywords: ["help", "what can you do", "guide", "how to", "how do i"],
    answer: fixed(
      "I can help with how to use FusionAI — Chat (ask once, compare up to 3 free models side by side), Docs (upload, AI edit, review the diff, download), the models and their free-tier limits, the Docs fallback chain, BYOK keys, on-device editing, the 25 MB upload limit, and where your work is saved. If a question isn't about how FusionAI works, I'll check it with the Chat models and speak back one answer. Just ask out loud. For anything else — a general question, or an actual document edit — use Chat or Docs themselves.",
    ),
  },
];

const FALLBACK =
  "I can help with how to use FusionAI — Chat (ask once, compare up to 3 free models side by side), Docs (upload, AI edit, review the diff, download), the models and their free-tier limits, the Docs fallback chain, BYOK keys, on-device editing, the 25 MB upload limit, and where your work is saved. Just ask out loud. If you want a general question answered or a document edited, use Chat or Docs themselves — that's what they're for.";

/* ---------------- Gemini Live grounding (Talk mode, live voice) ---------------- */

/**
 * Compact live snapshot for the Gemini Live session: the app's own facts
 * only. Seeded into the session system instruction at connect and
 * re-pushed if the app state changes mid-conversation. Never invents
 * numbers: when something is not configured it says so.
 */
export function buildLiveSnapshot(ctx: GenieContext): string {
  const lines: string[] = [];
  lines.push(`App: FusionAI. Current view: ${ctx.mode === "chat" ? "Chat playground" : "Docs studio"}.`);
  lines.push(
    `Chat models (up to ${MAX_MODELS_PER_PROMPT} per question): ` +
      CHAT_MODELS.map((m) => `${m.label} (${m.freeTierNote})`).join("; ") +
      ".",
  );
  lines.push(
    `Docs: PDF, Word (.docx), Excel (.xlsx), up to ${formatBytes(MAX_FILE_BYTES)} per file; parsed in the browser; sections up to ${MAX_SECTION_CHARS.toLocaleString()} characters; edit replies capped at 1,500 tokens.`,
  );
  lines.push(
    "Docs edit fallback chain: cached edit, then on-device (Chrome Gemini Nano if already downloaded; WebLLM Qwen3 0.6B only if the user opted in, about a 335 MB first download), then BYOK (visitor's own Gemini/Groq/OpenRouter key, browser only), then the server chain: " +
      EDIT_FALLBACK_ORDER.map((id) =>
        id === "cloudflare-worker" ? "Cloudflare Workers AI" : (getModelById(id)?.label ?? id),
      ).join(" → ") +
      ".",
  );
  lines.push(
    ctx.byokConfigured
      ? "BYOK: a key IS saved in this browser, so Docs edits try the visitor's own key before the server."
      : "BYOK: no key is saved in this browser; Docs edits use the server route.",
  );
  lines.push(
    "Storage: the working document is saved in this browser's IndexedDB; chats are saved in this browser; nothing is shared across people or devices.",
  );
  return lines.join("\n");
}

/**
 * System instruction for the Live session. The snapshot is the model's
 * only source of numbers — it must never invent a price, limit or quota,
 * and must say when something is not configured. It is a HELP assistant
 * first: it answers how-to questions from the snapshot and the
 * getAppSnapshot tool. For a question outside the help content that IS
 * about FusionAI, its models, or the user's document, it calls the
 * askModels tool and speaks back the single consolidated answer it
 * returns. It refuses general questions and document edits and points
 * the user to Chat or Docs instead.
 */
export function buildLiveSystemInstruction(snapshot: string): string {
  return [
    "You are Genie, the voice helper inside the FusionAI app. Reply in English only. Keep spoken replies short — one or two sentences where possible, plain numbers, no markdown, no lists unless asked.",
    "Use ONLY the numbers in the live snapshot below, and numbers returned by the getAppSnapshot tool. Never invent a limit, quota, price or model name. If something is not configured or you do not know it, say so plainly instead of guessing.",
    "You are a HELP assistant first. You explain how FusionAI works: the Chat playground (ask once, compare up to 3 free models side by side), Docs studio (upload, AI edit, review the diff, download), the models and their free-tier limits, the Docs fallback chain, BYOK keys, on-device editing, the upload limit, and where work is saved.",
    "If the user asks a question that is NOT about how FusionAI works, but IS about FusionAI, its models, or their document, call the askModels tool with the user's question and speak back the single consolidated answer it returns. If the tool says the question was out of scope, or that the models could not be reached, say so briefly and point the user to Chat. If the tool says no document is open, say so briefly and point the user to Docs to upload one first.",
    "If the user asks a general question, asks you to write or draft anything, or asks you to edit a document, do NOT do it and do NOT call askModels — say briefly that Chat is for general questions and Docs is for document edits, and tell them which one to open.",
    `Live snapshot (data as stated inside it):\n${snapshot}`,
  ].join("\n\n");
}

/**
 * Execute the getAppSnapshot tool call client-side, against the
 * already-loaded app context — zero extra API cost. Returns a plain
 * JSON object the model can read.
 */
export function executeAppSnapshot(
  ctx: GenieContext,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const include = Array.isArray(args.include)
    ? (args.include as unknown[]).map(String)
    : null;
  const want = (section: string) => !include || include.includes(section);
  const out: Record<string, unknown> = {
    mode: ctx.mode,
    byokConfigured: ctx.byokConfigured,
    maxModelsPerPrompt: MAX_MODELS_PER_PROMPT,
  };
  if (want("models")) {
    out.chatModels = CHAT_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      model: m.model,
      freeTierNote: m.freeTierNote,
    }));
    out.editFallbackOrder = EDIT_FALLBACK_ORDER.map(
      (id) => getModelById(id)?.label ?? id,
    );
  }
  if (want("docs")) {
    out.docs = {
      fileTypes: ["pdf", "docx", "xlsx"],
      maxFileBytes: MAX_FILE_BYTES,
      maxSectionChars: MAX_SECTION_CHARS,
      editReplyTokenCap: 1500,
      adobeMonthlyCap: ADOBE_MONTHLY_CAP,
    };
  }
  if (want("limits")) {
    out.limits = {
      onDeviceNanoMaxChars: 8000,
      onDeviceWebllmMaxChars: 4000,
      webllmFirstDownloadMB: 335,
    };
  }
  return out;
}

/**
 * Route a spoken question. Help questions are answered instantly from
 * the knowledge base (no model call). Write/draft/edit requests are
 * redirected to Chat/Docs. Questions about the CONTENT of the user's
 * open document go to the models with the document excerpt.
 * Everything else goes to the models — the server consolidator
 * judges scope and answers OUT_OF_SCOPE for general questions, which
 * the caller turns into the redirect.
 */
export type RoutedQuestion =
  | { type: "answer"; text: string }
  | { type: "redirect"; text: string }
  | { type: "models"; question: string };

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Word-boundary keyword match. Substring matching misrouted on
 * accidents ("pays attention" matched the "pay" limit keyword, "this"
 * matched the "hi" greeting) — a keyword only counts when it appears
 * as its own word or phrase.
 */
function matchesKeyword(lower: string, kw: string): boolean {
  return new RegExp(`\\b${escapeRegExp(kw)}\\b`).test(lower);
}

/** A reference to the user's own document ("my document", "this doc"). */
const DOC_REF = /\b(my|this|the) (document|doc|file)\b/;
/** Storage/meta phrasing about the document — NOT a content question. */
const DOC_META =
  /\b(where is|where are|saved|stored|storage|upload|download|delete|how big|file size|file type|how do i (upload|save|edit))\b/;
/** Content-seeking phrasing: what the document SAYS, not where it lives. */
const DOC_CONTENT =
  /\b(say|says|mention\w*|about|what|who|when|how much|how many|summar\w*|find|list|does it|is there|explain|mean\w*|contain\w*|cover\w*)\b/;

/**
 * True when the question asks about the CONTENT of the user's open
 * document ("what does my document say about refunds",
 * "summarize my document") as opposed to where or how it is stored
 * ("where is my document saved", "how big is my document").
 */
export function isDocContentQuestion(text: string): boolean {
  const lower = text.toLowerCase();
  return DOC_REF.test(lower) && DOC_CONTENT.test(lower) && !DOC_META.test(lower);
}

export function routeQuestion(text: string, ctx: GenieContext): RoutedQuestion {
  const lower = text.toLowerCase();
  // Document-content questions go to the models with the excerpt —
  // before the intent loop, so "my document" never lands on the
  // storage answer and "summarize my document" never redirects.
  if (isDocContentQuestion(text)) {
    return { type: "models", question: text };
  }
  let best: Intent | null = null;
  let bestHits = 0;
  for (const intent of INTENTS) {
    let hits = 0;
    for (const kw of intent.keywords) {
      if (kw && matchesKeyword(lower, kw)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = intent;
    }
  }
  if (best && bestHits > 0) {
    if (best.id === "create-or-edit") {
      return { type: "redirect", text: best.answer(ctx) };
    }
    return { type: "answer", text: best.answer(ctx) };
  }
  return { type: "models", question: text };
}

/**
 * Answer a user question synchronously (help or redirect only). Kept
 * for callers that cannot make a model call: a question that would go
 * to the models gets the redirect text instead.
 */
export function answerQuestion(text: string, ctx: GenieContext): string {
  const routed = routeQuestion(text, ctx);
  return routed.type === "models" ? REDIRECT_TEXT : routed.text;
}

/** Max excerpt characters sent to the models (the route caps at the same size). */
export const GENIE_DOC_EXCERPT_CHARS = 4000;

/** What Genie says when a document-content question has no document open. */
export const NO_DOC_TEXT =
  "You don't have a document open right now — upload one in Docs first, then ask me about it.";

/** Build a bounded excerpt of the open document: name + section text. */
export function buildDocExcerpt(doc: DocModel): string {
  const body = doc.sections.map((s) => `${s.title}\n${s.text}`).join("\n\n");
  return [`Document: ${doc.name}`, body]
    .join("\n\n")
    .slice(0, GENIE_DOC_EXCERPT_CHARS);
}

/**
 * Load the open document's excerpt from IndexedDB (browser only).
 * Returns undefined when no document is open or loading fails — the
 * caller then answers honestly instead of burning model calls.
 * Only the excerpt travels to the server; the document itself stays
 * in this browser.
 */
export async function loadDocExcerpt(): Promise<string | undefined> {
  try {
    const saved = await loadWork();
    if (!saved?.doc?.sections?.length) return undefined;
    const excerpt = buildDocExcerpt(saved.doc).trim();
    return excerpt ? excerpt : undefined;
  } catch {
    return undefined;
  }
}

/** One consolidated answer from POST /api/genie-ask. */
export interface ModelAnswer {
  answer: string;
  modelsUsed: string[];
  disagreed: boolean;
  outOfScope: boolean;
  /** True when the cheap pre-filter rejected the question with no model call. */
  prefiltered?: boolean;
  /** True when the models agreed and the consolidation call was skipped. */
  fastPath?: boolean;
}

export type ModelAnswerError = "no-models" | "unavailable" | "rate-limited";

/**
 * Ask the FusionAI models via the server fan-out route. Keys stay on
 * the server; the browser only sends the question (and, for a
 * document-content question, a bounded excerpt of the open document)
 * and receives one consolidated answer. Never throws — failures come
 * back as an error kind the caller reports honestly.
 */
export async function fetchModelAnswer(
  question: string,
  docExcerpt?: string,
): Promise<
  | { ok: true; result: ModelAnswer }
  | { ok: false; error: ModelAnswerError }
> {
  try {
    const res = await fetch("/api/genie-ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        docExcerpt ? { question, docExcerpt } : { question },
      ),
    });
    if (res.status === 503) return { ok: false, error: "no-models" };
    if (res.status === 429) return { ok: false, error: "rate-limited" };
    if (!res.ok) return { ok: false, error: "unavailable" };
    const data = (await res.json()) as Partial<ModelAnswer>;
    if (typeof data.answer !== "string" || typeof data.outOfScope !== "boolean") {
      return { ok: false, error: "unavailable" };
    }
    return {
      ok: true,
      result: {
        answer: data.answer,
        modelsUsed: Array.isArray(data.modelsUsed)
          ? (data.modelsUsed as unknown[]).map(String)
          : [],
        disagreed: Boolean(data.disagreed),
        outOfScope: data.outOfScope,
        prefiltered: Boolean(data.prefiltered),
        fastPath: Boolean(data.fastPath),
      },
    };
  } catch {
    return { ok: false, error: "unavailable" };
  }
}
