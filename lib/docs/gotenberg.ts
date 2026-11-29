/**
 * Gotenberg fallback — last resort of the parse cascade, for DOCX/XLSX
 * files the browser parsers could not read. The file is sent to
 * /api/convert (which forwards it to the owner's Gotenberg service) and
 * the converted PDF bytes come back for pdf.js to parse. Only for small
 * files (≤ 4 MB, the server body limit). Returns null on any failure —
 * the caller then reports the original client-side error.
 */

export async function tryGotenbergConvert(
  file: File,
): Promise<ArrayBuffer | null> {
  if (file.size > 4 * 1024 * 1024) return null;
  try {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch("/api/convert", { method: "POST", body: form });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return buf.byteLength > 0 ? buf : null;
  } catch {
    return null;
  }
}
