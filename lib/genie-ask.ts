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
 *   1. Fan-out: the question goes to the Chat models in parallel.
 *   2. Consolidation: one model merges the answers into ONE short
 *      spoken answer, noting briefly if the models disagree.
 *   3. Scope: the consolidator is the scope judge. A question that is
 *      NOT about FusionAI, its models, or the user's document gets the
 *      OUT_OF_SCOPE sentinel instead of an answer, and the client
 *      redirects the user to Chat — no hallucinated answer, no
 *      general-knowledge reply.
 */

export const GENIE_ASK_OUT_OF_SCOPE = "OUT_OF_SCOPE";

/** Cap on a spoken question, to keep free-tier burn bounded. */
export const GENIE_ASK_MAX_QUESTION_CHARS = 1000;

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
