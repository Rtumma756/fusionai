/**
 * Document model types for FusionAI Docs.
 *
 * Everything here is plain data: the parsed document lives only in the
 * browser (client state / sidecar JSON). Nothing in this file ever touches
 * the network — parsing, diffing and generation are all local.
 */

export type DocKind = "pdf" | "docx" | "xlsx";

export interface Section {
  /** Stable id within the document, e.g. "sec-1". */
  id: string;
  /** Heading text, sheet name, or "Part N" fallback. */
  title: string;
  /** Plain text of the section. For XLSX this is tab-separated rows. */
  text: string;
  /** XLSX only: the sheet this section came from. */
  sheet?: string;
}

export interface DocModel {
  id: string;
  /** Original file name, e.g. "Contract.pdf". */
  name: string;
  kind: DocKind;
  sections: Section[];
  createdAt: number;
}

export type ChangeStatus = "pending" | "accepted" | "rejected";

export interface DocChange {
  id: string;
  sectionId: string;
  sectionTitle: string;
  /** The plain-language instruction the user gave. */
  instruction: string;
  /** Section text before the edit. */
  oldText: string;
  /** Section text the model returned. */
  newText: string;
  /** Registry model id that performed the edit, e.g. "gemini-lite". */
  model: string;
  modelLabel: string;
  /** Estimated tokens for this edit (input + output), chars/4.
      Cache and on-device edits cost 0. */
  tokensUsed: number;
  /** Which cascade layer served this edit:
      "cache" = reused from this browser's edit cache (0 tokens),
      "on-device" = Chrome Gemini Nano / WebLLM in the browser (0 tokens),
      "byok" = edited with the visitor's own key, direct browser-to-provider,
      "server" = edited via /api/edit with the owner's keys. */
  via: "cache" | "on-device" | "byok" | "server";
  /** True when the preview came from this browser's edit cache. */
  cached?: boolean;
  status: ChangeStatus;
  createdAt: number;
}
