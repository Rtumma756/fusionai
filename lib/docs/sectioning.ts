/**
 * Split plain document text into sections, so an edit call only ever sends
 * the affected section (never the whole document).
 *
 * Headings are detected three ways, in order of confidence:
 *  1. Numbered headings — "1. Introduction", "2.3 Scope", "Article 4",
 *     "Section 3", "Chapter 2", "Part 1".
 *  2. ALL-CAPS short lines (4–60 chars, no lowercase letters).
 *  3. Short lines (3–60 chars, no trailing sentence punctuation) standing
 *     alone between blank lines.
 * Fallback: no headings found, or a section larger than the model cap, is
 * split into ~1,500-word chunks (~9,000 chars, safely under the cap).
 */

export const MAX_SECTION_CHARS = 16000; // ~4,000 tokens per edit call
const FALLBACK_CHUNK_WORDS = 1500;

export interface SplitSection {
  title: string;
  text: string;
}

function isNumberedHeading(line: string): boolean {
  return /^(\d+(\.\d+)*\.?|article\s+\d+|section\s+\d+|chapter\s+\d+|part\s+\d+)\s+\S/i.test(
    line.trim(),
  );
}

function isAllCapsHeading(line: string): boolean {
  const t = line.trim();
  return (
    t.length >= 4 &&
    t.length <= 60 &&
    /^[A-Z0-9][A-Z0-9\s\-&'(),:;]+$/.test(t) &&
    !/[a-z]/.test(t)
  );
}

function isShortStandaloneHeading(
  line: string,
  nextBlank: boolean,
  prevBlank: boolean,
): boolean {
  const t = line.trim();
  return (
    t.length >= 3 &&
    t.length <= 60 &&
    !/[.!?]$/.test(t) &&
    nextBlank &&
    prevBlank
  );
}

export function splitIntoSections(
  fullText: string,
  sourceLabel: string,
): SplitSection[] {
  const lines = fullText.split(/\r?\n/);
  const raw: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } = {
    title: "Introduction",
    lines: [],
  };

  const flush = () => {
    if (current.lines.join("\n").trim()) raw.push(current);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const nextBlank = i + 1 >= lines.length || lines[i + 1].trim() === "";
    const prevBlank = i === 0 || lines[i - 1].trim() === "";
    const heading =
      trimmed !== "" &&
      (isNumberedHeading(line) ||
        isAllCapsHeading(line) ||
        isShortStandaloneHeading(line, nextBlank, prevBlank));
    if (heading) {
      if (current.lines.join("\n").trim()) {
        flush();
        current = { title: trimmed, lines: [] };
      } else {
        current.title = trimmed;
      }
    } else {
      current.lines.push(line);
    }
  }
  flush();

  if (raw.length === 0) {
    return [{ title: sourceLabel, text: fullText.trim() }];
  }

  const out: SplitSection[] = [];
  for (const chunk of raw) {
    const text = chunk.lines.join("\n").trim();
    if (!text) continue;
    if (text.length <= MAX_SECTION_CHARS) {
      out.push({ title: chunk.title, text });
      continue;
    }
    // Chunk by words AND chars: 1,500 long words (or one huge token)
    // must never exceed MAX_SECTION_CHARS, the edit-call cap.
    const parts: string[] = [];
    let cur = "";
    let curWords = 0;
    const flushPart = () => { if (cur) { parts.push(cur); cur = ""; curWords = 0; } };
    for (const word of text.split(/\s+/)) {
      if (word.length > MAX_SECTION_CHARS) {
        flushPart();
        for (let i = 0; i < word.length; i += MAX_SECTION_CHARS) {
          parts.push(word.slice(i, i + MAX_SECTION_CHARS));
        }
        continue;
      }
      const next = cur ? `${cur} ${word}` : word;
      if (curWords >= FALLBACK_CHUNK_WORDS || next.length > MAX_SECTION_CHARS) {
        flushPart();
        cur = word; curWords = 1;
      } else {
        cur = next; curWords += 1;
      }
    }
    flushPart();
    parts.forEach((part, i) => {
      out.push({ title: `${chunk.title} (part ${i + 1})`, text: part });
    });
  }

  if (out.length === 1) out[0] = { title: sourceLabel, text: out[0].text };
  return out.length > 0 ? out : [{ title: sourceLabel, text: fullText.trim() }];
}
