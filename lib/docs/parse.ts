/**
 * Client-side document parsing — ZERO tokens, the file never leaves the
 * browser. The heavy libraries are dynamic-imported inside the parse
 * functions (never at module top level) so they are never evaluated during
 * server-side rendering; parsing only runs from a user file-pick event.
 */

import type { DocKind, DocModel, Section } from "./types";
import { splitIntoSections, MAX_SECTION_CHARS } from "./sectioning";
import {
  ADOBE_MONTHLY_CAP,
  getAdobeUsage,
  recordAdobeUse,
} from "./adobe-usage";
import { tryGotenbergConvert } from "./gotenberg";

import { MAX_FILE_BYTES } from "./limits";
export { MAX_FILE_BYTES } from "./limits";
export { MAX_SECTION_CHARS };

export function detectKind(fileName: string): DocKind | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".xlsx")) return "xlsx";
  return null;
}

function toSections(
  split: { title: string; text: string }[],
  extra?: (index: number) => Partial<Section>,
): Section[] {
  return split.map((s, i) => ({
    id: `sec-${i + 1}`,
    title: s.title,
    text: s.text,
    ...(extra ? extra(i) : {}),
  }));
}

/** Adobe fallback: only for small PDFs (≤ 4 MB, the server body limit)
 * and only while this browser's monthly Adobe counter is under the cap.
 * Returns null on any failure — the caller then reports the original
 * client-side error. A successful call records one use. */
async function tryAdobeExtract(
  buf: ArrayBuffer,
  fileName: string,
): Promise<Section[] | null> {
  if (buf.byteLength > 4 * 1024 * 1024) return null;
  if (getAdobeUsage().count >= ADOBE_MONTHLY_CAP) return null;
  try {
    const form = new FormData();
    form.append(
      "file",
      new Blob([buf], { type: "application/pdf" }),
      fileName,
    );
    const res = await fetch("/api/parse-pdf", { method: "POST", body: form });
    if (!res.ok) return null;
    const data = (await res.json()) as { sections?: Section[] };
    if (!Array.isArray(data.sections) || data.sections.length === 0) {
      return null;
    }
    recordAdobeUse();
    return data.sections;
  } catch {
    return null;
  }
}

/** Pure pdf.js parse — no fallbacks. Shared by parsePdf and the
 * Gotenberg path (a converted PDF is parsed the same way). */
async function parsePdfBytes(buf: ArrayBuffer): Promise<Section[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pageTexts: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    // Rebuild lines: items on the same y-coordinate belong to one line.
    const lines: string[] = [];
    let lastY: number | null = null;
    let current = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const y = item.transform[5];
      if (lastY !== null && Math.abs(y - lastY) > 2) {
        lines.push(current);
        current = item.str;
      } else {
        current += (current ? " " : "") + item.str;
      }
      lastY = y;
    }
    if (current) lines.push(current);
    pageTexts.push(lines.join("\n"));
  }
  const split = splitIntoSections(pageTexts.join("\n\n"), "Document");
  return toSections(split);
}

async function parsePdf(buf: ArrayBuffer, fileName: string): Promise<Section[]> {
  let clientError: Error | null = null;
  try {
    const sections = await parsePdfBytes(buf);
    if (sections.some((s) => s.text.trim())) return sections;
    clientError = new Error("no text layer");
  } catch (e) {
    clientError = e instanceof Error ? e : new Error("PDF parse failed.");
  }
  // Browser parser failed or found no text (e.g. scanned pages) — try the
  // optional Adobe fallback once, then report the original error.
  const adobeSections = await tryAdobeExtract(buf, fileName);
  if (adobeSections) return adobeSections;
  throw clientError;
}

async function parseDocx(buf: ArrayBuffer, file: File): Promise<Section[]> {
  try {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ arrayBuffer: buf });
    const split = splitIntoSections(result.value, "Document");
    return toSections(split);
  } catch {
    // Browser parser failed — last resort: convert via Gotenberg, then
    // parse the converted PDF. Gotenberg cannot OCR, so this only helps
    // DOCX files the browser could not read, not scanned images.
    const pdfBuf = await tryGotenbergConvert(file);
    if (pdfBuf) {
      try {
        return await parsePdfBytes(pdfBuf);
      } catch {
        // Fall through to the original error.
      }
    }
    throw new Error("DOCX parse failed.");
  }
}

async function parseXlsx(buf: ArrayBuffer, file: File): Promise<Section[]> {
  try {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(buf, { type: "array" });
    const sections: Section[] = [];
    wb.SheetNames.forEach((name, i) => {
      const ws = wb.Sheets[name];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        defval: "",
      }) as unknown[][];
      const text = rows
        .map((r) => r.map((c) => String(c ?? "")).join("\t"))
        .join("\n");
      sections.push({
        id: `sec-${i + 1}`,
        title: name,
        text,
        sheet: name,
      });
    });
    if (sections.length === 0) {
      throw new Error("That spreadsheet has no sheets with any content.");
    }
    return sections;
  } catch (e) {
    if (e instanceof Error && /no sheets/.test(e.message)) throw e;
    // Browser parser failed — last resort: convert via Gotenberg, then
    // parse the converted PDF.
    const pdfBuf = await tryGotenbergConvert(file);
    if (pdfBuf) {
      try {
        return await parsePdfBytes(pdfBuf);
      } catch {
        // Fall through to the original error.
      }
    }
    throw new Error("XLSX parse failed.");
  }
}

/**
 * Parse an uploaded file into a DocModel. Throws a plain-language Error
 * for unsupported types, oversize files, and unreadable content.
 */
export async function parseFile(file: File): Promise<DocModel> {
  const kind = detectKind(file.name);
  if (!kind) {
    throw new Error(
      "Unsupported file type. Upload a PDF, DOCX, or XLSX file.",
    );
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(
      `File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum is 25 MB.`,
    );
  }
  const buf = await file.arrayBuffer();
  let sections: Section[];
  try {
    if (kind === "pdf") sections = await parsePdf(buf, file.name);
    else if (kind === "docx") sections = await parseDocx(buf, file);
    else sections = await parseXlsx(buf, file);
  } catch (error) {
    if (error instanceof Error && /too large|Unsupported|no sheets/.test(error.message)) {
      throw error;
    }
    throw new Error(
      "Could not read that file. It may be corrupt, password-protected, or in an older format — try re-saving it as PDF, DOCX, or XLSX and uploading again.",
    );
  }
  if (sections.length === 0 || sections.every((s) => !s.text.trim())) {
    throw new Error(
      "No readable text found in that file. Scanned-image PDFs have no text layer — run OCR on them first.",
    );
  }
  return {
    id: crypto.randomUUID(),
    name: file.name,
    kind,
    sections,
    createdAt: Date.now(),
  };
}
