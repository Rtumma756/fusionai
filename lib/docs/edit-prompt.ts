/**
 * Shared edit prompt — used by BOTH the server /api/edit route and the
 * client-side BYOK path, so the two paths always ask for the same thing.
 */

export const EDIT_SYSTEM_PROMPT = `You are a precise document editor. The user gives you ONE section of a document and ONE change instruction. Return ONLY the revised section text — the complete section with the requested change applied, preserving all unchanged content verbatim. Do not add commentary, explanations, headings, markdown fences, or summaries. Do not add content the user did not ask for. If the instruction cannot be applied to this section, return the section unchanged.`;

export function buildEditPrompt(
  sectionText: string,
  instruction: string,
  docKind: "pdf" | "docx" | "xlsx",
): string {
  return `Document type: ${docKind}\n\nSection text:\n${sectionText}\n\nRequested change:\n${instruction.trim()}\n\nReturn only the revised section text.`;
}
