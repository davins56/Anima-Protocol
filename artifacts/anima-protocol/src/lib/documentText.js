/**
 * Read the text of a background document in the browser, so the server gets
 * plain text for every type (Settings → Background → Upload document).
 *
 * - .txt / .md: read as-is
 * - .pdf: pdf.js via `unpdf` (loaded on demand; several MB)
 * - .docx: word/document.xml inside the zip
 * - .epub: the spine's XHTML chapters, in reading order
 *
 * A scanned / image-only PDF has no text layer and returns "".
 */

/** Matches BACKGROUND_DOC_MAX_CHARS on the server. */
export const DOCUMENT_TEXT_MAX_CHARS = 750_000;

export function documentKind(file) {
  const name = String(file?.name || "").toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  const type = String(file?.type || "");
  if (ext === ".pdf" || type === "application/pdf") return "pdf";
  if (ext === ".docx" || type.includes("wordprocessingml")) return "docx";
  if (ext === ".epub" || type === "application/epub+zip") return "epub";
  if (type.startsWith("image/") || [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) {
    return "image";
  }
  return "text";
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeXmlEntities(text) {
  return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

export function cleanText(text) {
  return String(text || "")
    .split(String.fromCharCode(0)).join("")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, DOCUMENT_TEXT_MAX_CHARS);
}

/** WordprocessingML → text, one line per paragraph. */
export function docxXmlToText(xml) {
  const body = String(xml || "")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n\n");
  const out = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n\n|\n|\t/g;
  let m;
  while ((m = re.exec(body))) {
    out.push(m[1] !== undefined ? decodeXmlEntities(m[1]) : m[0]);
  }
  return cleanText(out.join(""));
}

/** (X)HTML chapter → text. Block ends become line breaks. */
export function htmlToText(html) {
  const text = String(html || "")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return cleanText(decodeXmlEntities(text));
}

function attr(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? "") : "";
}

function resolvePath(base, href) {
  const parts = (base ? base.split("/").slice(0, -1) : []).concat(
    decodeURIComponent(href.split("#")[0]).split("/"),
  );
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** Reading order of an unzipped EPUB: container.xml → OPF → spine. */
export function epubChapterPaths(files) {
  const decoder = new TextDecoder();
  const read = (path) => (files[path] ? decoder.decode(files[path]) : "");
  const container = read("META-INF/container.xml");
  const rootTag = /<rootfile\b[^>]*>/i.exec(container)?.[0] || "";
  const opfPath = attr(rootTag, "full-path") || Object.keys(files).find((p) => p.endsWith(".opf")) || "";
  const opf = read(opfPath);
  const manifest = new Map();
  for (const tag of opf.match(/<item\b[^>]*>/gi) || []) {
    manifest.set(attr(tag, "id"), attr(tag, "href"));
  }
  const ordered = [];
  for (const tag of opf.match(/<itemref\b[^>]*>/gi) || []) {
    const href = manifest.get(attr(tag, "idref"));
    if (href) ordered.push(resolvePath(opfPath, href));
  }
  if (ordered.length) return ordered.filter((p) => files[p]);
  return Object.keys(files)
    .filter((p) => /\.(x?html?)$/i.test(p))
    .sort();
}

async function unzipFile(file) {
  const { unzipSync } = await import("fflate");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return unzipSync(bytes);
}

async function pdfToText(file) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];
  return cleanText(pages.map((p) => String(p || "").trim()).filter(Boolean).join("\n\n"));
}

/**
 * Plain text of a document file. Throws only when the file cannot be opened;
 * a file with no text layer returns "".
 */
export async function extractDocumentText(file) {
  const kind = documentKind(file);
  if (kind === "image") return "";
  if (kind === "pdf") return pdfToText(file);
  if (kind === "docx") {
    const files = await unzipFile(file);
    const xml = files["word/document.xml"];
    return xml ? docxXmlToText(new TextDecoder().decode(xml)) : "";
  }
  if (kind === "epub") {
    const files = await unzipFile(file);
    const decoder = new TextDecoder();
    const chapters = [];
    let length = 0;
    for (const path of epubChapterPaths(files)) {
      const text = htmlToText(decoder.decode(files[path]));
      if (!text) continue;
      chapters.push(text);
      length += text.length;
      if (length >= DOCUMENT_TEXT_MAX_CHARS) break;
    }
    return cleanText(chapters.join("\n\n"));
  }
  return cleanText(await file.text());
}

export function countWords(text) {
  const t = String(text || "").trim();
  return t ? t.split(/\s+/).length : 0;
}
