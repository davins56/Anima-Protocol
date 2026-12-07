import { describe, expect, it } from "vitest";
import { extractTextDocumentPages } from "../src/lib/pdf/extract";
import { isTextDocumentName, sanitizePdfFilename } from "../src/lib/pdf/context";
import { PdfUploadError } from "../src/lib/pdf/errors";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("text documents in chat", () => {
  it("keeps text extensions and still forces .pdf on other names", () => {
    expect(sanitizePdfFilename("notes.md")).toBe("notes.md");
    expect(sanitizePdfFilename("Plan.TXT")).toBe("Plan.TXT");
    expect(sanitizePdfFilename("report")).toBe("report.pdf");
    expect(isTextDocumentName("a.csv")).toBe(true);
    expect(isTextDocumentName("a.docx")).toBe(false);
  });

  it("splits long text into pages on paragraph breaks", () => {
    const para = "word ".repeat(300).trim();
    const out = extractTextDocumentPages(bytes(Array(6).fill(para).join("\n\n")));
    expect(out.pageCount).toBeGreaterThan(1);
    expect(out.pages.every((p) => p.length <= 3000)).toBe(true);
  });

  it("rejects empty, binary, and invalid UTF-8 files", () => {
    for (const bad of [bytes("   \n"), bytes("a\u0000b"), new Uint8Array([0xff, 0xfe, 0xfa])]) {
      expect(() => extractTextDocumentPages(bad)).toThrow(PdfUploadError);
    }
  });
});
