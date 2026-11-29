/**
 * Final file generation — ZERO tokens, assembled locally in the browser
 * from the current (accepted) section texts.
 *
 * Honest limit (also stated in the UI): export is a clean text rebuild.
 * Original headers/footers, images, and complex DOCX tables are NOT
 * preserved in v1 — the text and its section structure are.
 */

import type { DocModel } from "./types";

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "document";
}

/** DOCX: one Heading 2 per section, then its paragraphs. */
export async function buildDocxFile(doc: DocModel): Promise<void> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } =
    await import("docx");
  const children: InstanceType<typeof Paragraph>[] = [];
  for (const s of doc.sections) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: s.title, bold: true })],
      }),
    );
    for (const line of s.text.split("\n")) {
      children.push(new Paragraph({ children: [new TextRun(line)] }));
    }
  }
  const document = new Document({ sections: [{ children }] });
  const blob = await Packer.toBlob(document);
  downloadBlob(blob, `${baseName(doc.name)}-edited.docx`);
}

/** PDF: plain text, paginated with jsPDF (Letter, 11pt). */
export async function buildPdfFile(doc: DocModel): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 54;
  const lineH = 15;
  const maxW = 612 - margin * 2;
  let y = margin;
  const ensure = (needed: number) => {
    if (y + needed > 792 - margin) {
      pdf.addPage();
      y = margin;
    }
  };
  for (const s of doc.sections) {
    ensure(lineH * 3);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(13);
    for (const line of pdf.splitTextToSize(s.title, maxW)) {
      ensure(lineH);
      pdf.text(line, margin, y);
      y += lineH;
    }
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(11);
    for (const line of pdf.splitTextToSize(s.text, maxW)) {
      if (!line) continue;
      ensure(lineH);
      pdf.text(line, margin, y);
      y += lineH;
    }
    y += 8;
  }
  pdf.save(`${baseName(doc.name)}-edited.pdf`);
}

/** XLSX: one sheet per section; section text is tab-separated rows. */
export async function buildXlsxFile(doc: DocModel): Promise<void> {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  for (const s of doc.sections) {
    const rows = s.text
      .split("\n")
      .map((line) => line.split("\t"));
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const sheetName = (s.sheet ?? s.title).slice(0, 31) || "Sheet1";
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  XLSX.writeFile(wb, `${baseName(doc.name)}-edited.xlsx`);
}
