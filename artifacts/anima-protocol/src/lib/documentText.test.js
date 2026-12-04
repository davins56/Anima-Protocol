import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import {
  countWords,
  docxXmlToText,
  documentKind,
  epubChapterPaths,
  extractDocumentText,
  htmlToText,
} from "./documentText";

function fileOf(bytes, name, type = "") {
  return new File([bytes], name, { type });
}

describe("documentKind", () => {
  it("classifies by extension or MIME type", () => {
    expect(documentKind({ name: "a.PDF" })).toBe("pdf");
    expect(documentKind({ name: "a.docx" })).toBe("docx");
    expect(documentKind({ name: "book.epub" })).toBe("epub");
    expect(documentKind({ name: "x.jpg" })).toBe("image");
    expect(documentKind({ name: "notes.md" })).toBe("text");
  });
});

describe("docxXmlToText", () => {
  it("keeps paragraphs and decodes entities", () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world &amp; more</w:t></w:r></w:p>' +
      "<w:p><w:r><w:t>Second</w:t></w:r></w:p></w:body></w:document>";
    expect(docxXmlToText(xml)).toBe("Hello world & more\n\nSecond");
  });
});

describe("htmlToText", () => {
  it("turns block tags into breaks and drops markup", () => {
    expect(htmlToText("<html><head><title>x</title></head><body><h1>Ch 1</h1><p>It was&nbsp;dark.</p></body></html>"))
      .toBe("Ch 1\n\nIt was dark.");
  });
});

describe("extractDocumentText", () => {
  it("reads a .docx", async () => {
    const zip = zipSync({
      "word/document.xml": strToU8("<w:document><w:body><w:p><w:r><w:t>Kael wakes.</w:t></w:r></w:p></w:body></w:document>"),
    });
    expect(await extractDocumentText(fileOf(zip, "story.docx"))).toBe("Kael wakes.");
  });

  it("reads an .epub in spine order", async () => {
    const files = {
      "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'),
      "OEBPS/content.opf": strToU8(
        '<package><manifest><item id="c2" href="text/ch2.xhtml"/><item id="c1" href="text/ch1.xhtml"/></manifest>' +
          '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
      ),
      "OEBPS/text/ch1.xhtml": strToU8("<html><body><p>First chapter.</p></body></html>"),
      "OEBPS/text/ch2.xhtml": strToU8("<html><body><p>Second chapter.</p></body></html>"),
    };
    expect(epubChapterPaths(files)).toEqual(["OEBPS/text/ch1.xhtml", "OEBPS/text/ch2.xhtml"]);
    const text = await extractDocumentText(fileOf(zipSync(files), "book.epub"));
    expect(text).toBe("First chapter.\n\nSecond chapter.");
  });

  it("reads plain text", async () => {
    expect(await extractDocumentText(fileOf("one  two\r\nthree", "a.txt", "text/plain"))).toBe("one two\nthree");
  });

  it("reads a text PDF", async () => {
    const pdf = minimalPdf("Seraph Code chapter one");
    const text = await extractDocumentText(fileOf(pdf, "novel.pdf", "application/pdf"));
    expect(text).toContain("Seraph Code chapter one");
  });
});

describe("countWords", () => {
  it("counts whitespace-separated words", () => {
    expect(countWords("  a b\nc ")).toBe(3);
    expect(countWords("")).toBe(0);
  });
});

/** Smallest valid one-page PDF with a text layer. */
function minimalPdf(line) {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
