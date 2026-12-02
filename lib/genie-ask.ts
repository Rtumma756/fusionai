/**
 * FusionAI Genie "ask the models" — pure helpers shared by the
 * /api/genie-ask server route and the Playwright suite.
 *
 * No server-only imports here: this module is importable from the
 * client (it only builds prompts and parses results). The actual
 * provider calls live in app/api/genie-ask/route.ts, which reuses
 * resolveModel + generateText — the same model layer /api/chat uses.
 *
 * Shape of the flow:
 *   0. Pre-filter: an obviously out-of-scope question is rejected
 *      without any model call (cheap, conservative — when in doubt,
 *      fan out; the consolidator remains the scope judge).
 *   1. Fan-out: the question goes to the Chat models in parallel.
 *   2. Fast path: when the models agree nearly verbatim, the longest
 *      answer is spoken as-is — no consolidation call.
 *   3. Consolidation: otherwise one model merges the answers into
 *      ONE short spoken answer, noting briefly if the models disagree.
 *   4. Scope: the consolidator is the scope judge. A question that is
 *      NOT about FusionAI, its models, or the user's document gets the
 *      OUT_OF_SCOPE sentinel instead of an answer, and the client
 *      redirects the user to Chat — no hallucinated answer, no
 *      general-knowledge reply.
 */

export const GENIE_ASK_OUT_OF_SCOPE = "OUT_OF_SCOPE";

/** Cap on a spoken question, to keep free-tier burn bounded. */
export const GENIE_ASK_MAX_QUESTION_CHARS = 1000;

/** Cap on the document excerpt sent to the models (same cap the route enforces). */
export const GENIE_ASK_MAX_EXCERPT_CHARS = 4000;

/* ---------------- Cheap pre-filter (step 0) ---------------- */

/**
 * Words that anchor a question to FusionAI — when any of these is
 * present the question is never pre-filtered, whatever else it says.
 * A doc question ("what does my document say about the weather")
 * always fans out; the consolidator + excerpt judge it.
 */
const SCOPE_ANCHORS = [
  "fusionai",
  "gemini",
  "groq",
  "openrouter",
  "mistral",
  "gpt-oss",
  "gemma",
  "flash-lite",
  "model",
  "chat",
  "docs",
  "document",
  "doc",
  "upload",
  "edit",
  "byok",
  "free tier",
  "limit",
  "quota",
  "api key",
  "token",
  "fallback",
  "cascade",
  "on-device",
  "nano",
  "webllm",
  "indexeddb",
  "storage",
  "saved",
  "file",
  "pdf",
  "docx",
  "xlsx",
  "spreadsheet",
  "excel",
  "word",
  "section",
  "download",
  "summary",
  "summarize",
  "summarise",
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Word-boundary match, so "credit" never matches the "edit" anchor. */
function matchesAnchor(lower: string, anchor: string): boolean {
  return new RegExp(`\\b${escapeRegExp(anchor)}\\b`).test(lower);
}

/** Strong signals of a question that is clearly NOT about FusionAI. */
const OUT_OF_SCOPE_SIGNALS = [
  "weather",
  "news",
  "score",
  "who won",
  "stock price",
  "recipe",
  "translate",
  "what time is it",
  "capital of",
  "how old is",
  "birthday",
  "horoscope",
  "lottery",
  "traffic",
  "flight status",
  "movie",
  "song",
  "lyrics",
  "sports",
  "football",
  "cricket",
  "bitcoin price",
  "exchange rate",
  "what is the time",
];

/**
 * True only when the question is OBVIOUSLY out of scope: it carries
 * a strong out-of-scope signal and no FusionAI anchor at all.
 * Conservative by design — a wrong rejection is worse than a wasted
 * fan-out, so anything ambiguous fans out and lets the consolidator
 * judge.
 */
export function isObviouslyOutOfScope(question: string): boolean {
  const lower = question.toLowerCase();
  if (SCOPE_ANCHORS.some((a) => matchesAnchor(lower, a))) return false;
  return OUT_OF_SCOPE_SIGNALS.some((s) => lower.includes(s));
}

/* ---------------- Fast path: do the models agree? (step 2) ---------------- */

/** Normalise an answer for comparison: case, punctuation, spacing. */
export function normalizeAnswerText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(text: string): Set<string> {
  return new Set(normalizeAnswerText(text).split(" ").filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}

/** Every pair of answers must clear this token overlap to count as agreeing. */
const AGREEMENT_JACCARD = 0.8;

/**
 * True when every fan-out answer says nearly the same thing — then
 * the longest answer IS the spoken answer and the consolidation call
 * is skipped. Returns the answer to speak when they agree.
 */
export function answersAgree(answers: FanoutAnswer[]): {
  agree: boolean;
  answer: string;
} {
  if (answers.length === 0) return { agree: false, answer: "" };
  if (answers.length === 1) return { agree: true, answer: answers[0].text };
  const sets = answers.map((a) => tokenSet(a.text));
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      if (jaccard(sets[i], sets[j]) < AGREEMENT_JACCARD) {
        return { agree: false, answer: "" };
      }
    }
  }
  const longest = [...answers].sort((x, y) => y.text.length - x.text.length)[0];
  return { agree: true, answer: longest.text };
}

/** One model answer from the fan-out. */
export interface FanoutAnswer {
  label: string;
  text: string;
}

/** System prompt for each fan-out call: short, spoken, plain. */
export function buildFanoutSystemPrompt(): string {
  return "Answer in 2-4 short sentences, plain words, no markdown, no lists. You are answering a spoken question, so keep it brief enough to say out loud.";
}

/** Prompt for a single fan-out call. */
export function buildFanoutPrompt(question: string, docExcerpt?: string): string {
  const parts = [question.trim()];
  if (docExcerpt && docExcerpt.trim()) {
    parts.push(
      `The user's open document (excerpt — use it only if the question is about the document):\n${docExcerpt.trim().slice(0, 4000)}`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Prompt for the consolidation call. The consolidator merges the
 * fan-out answers into one short spoken answer. It is also the scope
 * judge: anything outside FusionAI / its models / the user's document
 * gets exactly OUT_OF_SCOPE, so the client can redirect honestly
 * instead of speaking a general-knowledge answer.
 */
export function buildConsolidationPrompt(
  question: string,
  answers: FanoutAnswer[],
): string {
  const lines = [
    "You are consolidating answers from several AI models into ONE short spoken answer.",
    "Rules: 2-4 sentences, plain words, no markdown, no lists. Use only facts the models agree on. If the models disagree on a fact, say so in one short clause (for example: 'the models disagree on the exact number'). Do not name the models unless the user asked which ones.",
    "If the question is NOT about FusionAI, its models, or the user's document — for example a general question, news, weather, homework, trivia, or a request to write or draft content — reply with exactly OUT_OF_SCOPE and nothing else.",
    "",
    `Question: ${question.trim()}`,
    "",
    "Answers:",
    ...answers.map((a) => `${a.label}: ${a.text}`),
  ];
  return lines.join("\n");
}

export interface ConsolidationResult {
  outOfScope: boolean;
  /** The single spoken answer ("" when out of scope). */
  answer: string;
  /** True when the consolidated text says the models disagree. */
  disagreed: boolean;
}

/** Parse the consolidator's raw reply into a typed result. */
export function parseConsolidation(raw: string): ConsolidationResult {
  const text = (raw ?? "").trim();
  if (text === GENIE_ASK_OUT_OF_SCOPE || text.startsWith(`${GENIE_ASK_OUT_OF_SCOPE}\n`) || text.startsWith(`${GENIE_ASK_OUT_OF_SCOPE} `)) {
    return { outOfScope: true, answer: "", disagreed: false };
  }
  return {
    outOfScope: false,
    answer: text,
    disagreed: /disagree|differ|conflict|mixed (answer|view|opinion)/i.test(text),
  };
}
