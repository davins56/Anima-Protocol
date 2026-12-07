/**
 * Client-side prechecks. The server enforces the same limits
 * (artifacts/api-server/src/lib/pdf/limits.ts).
 */
export const PDF_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_MAX_PAGES = 80;

export function pdfFileRejection(file) {
  if (!file) return "Choose a PDF file.";
  const name = String(file.name || "");
  const type = String(file.type || "").toLowerCase();
  const looksPdf =
    type === "application/pdf" ||
    type === "application/x-pdf" ||
    name.toLowerCase().endsWith(".pdf");
  if (!looksPdf) return "That file isn't a PDF. Choose a .pdf file.";
  if (!file.size) return "That PDF is empty.";
  if (file.size > PDF_MAX_BYTES) return "That PDF is too large. The limit is 100 MB.";
  return null;
}

/** Text documents chat accepts next to PDFs (the server repeats this check). */
export const CHAT_DOCUMENT_ACCEPT =
  ".pdf,application/pdf,.txt,.md,.markdown,.csv,text/plain,text/markdown,text/csv";
const TEXT_DOC_RE = /\.(txt|md|markdown|csv)$/i;

export function chatDocumentRejection(file) {
  if (!file) return "Choose a file.";
  if (TEXT_DOC_RE.test(String(file.name || ""))) {
    if (!file.size) return "That file is empty.";
    if (file.size > PDF_MAX_BYTES) return "That file is too large. The limit is 100 MB.";
    return null;
  }
  const rejection = pdfFileRejection(file);
  if (!rejection) return null;
  return rejection.startsWith("That file isn't a PDF")
    ? "Chat can read PDF, TXT, MD, or CSV files. For other documents, save them as a PDF first."
    : rejection;
}
