/**
 * Word-level diff for the preview panel — pure local computation, ZERO
 * tokens. Renders tracked-change style: <del> red strikethrough for
 * removed words, <ins> green for added words.
 */

import { diffWords, type Change as WordDiffPart } from "diff";

export type { WordDiffPart };

export function wordDiff(oldText: string, newText: string): WordDiffPart[] {
  return diffWords(oldText, newText);
}

/** Count added + removed words, for the "N words changed" summary. */
export function countChangedWords(parts: WordDiffPart[]): number {
  let n = 0;
  for (const p of parts) {
    if (p.added || p.removed) {
      n += p.value.trim().split(/\s+/).filter(Boolean).length;
    }
  }
  return n;
}
