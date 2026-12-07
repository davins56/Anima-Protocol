import { describe, expect, it } from "vitest";
import { extractTextDocumentPages } from "../src/lib/pdf/extract";
import { isTextDocumentName, sanitizePdfFilename } from "../src/lib/pdf/context";
import { PdfUploadError } from "../src/lib/pdf/errors";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("text documents in chat", () => {
  it("keeps text extensions and still forces .pdf on other names", () => {
    expect(sanitizePdfFilename("notes.md", true)).toBe("notes.md");
    expect(sanitizePdfFilename("Plan.TXT", true)).toBe("Plan.TXT");
    expect(sanitizePdfFilename("notes.md")).toBe("notes.md.pdf");
    expect(sanitizePdfFilename(`${"a".repeat(300)}.csv`, true)).toMatch(/^a{176}\.csv$/);
    expect(sanitizePdfFilename("report")).toBe("report.pdf");
    expect(isTextDocumentName("a.csv")).toBe(true);
    expect(isTextDocumentName("a.docx")).toBe(false);
  });

  it("splits long text into pages on paragraph breaks", () => {
    const para = "word ".repeat(300).trim();
    const out = extractTextDocumentPages(bytes(Array(6).fill(para).join("\n\n")));
    expect(out.pageCount).toBeGreaterThan(1);
    expect(out.pages.every((p) => p.length <= 3000)).toBe(true);
    expect(out.pages.join("").replace(/\s/g, "")).toBe(Array(6).fill(para).join("").replace(/\s/g, ""));
  });

  it("hard-cuts a long unbroken line without splitting an emoji", () => {
    const out = extractTextDocumentPages(bytes("x".repeat(2999) + "😀" + "y".repeat(50)));
    expect(out.pageCount).toBe(2);
    expect(out.pages[0]).toBe("x".repeat(2999));
    expect(out.pages[1].startsWith("😀")).toBe(true);
  });

  it("rejects text over the cap before and after decoding", () => {
    expect(() => extractTextDocumentPages(bytes("a".repeat(90_001)))).toThrow(/too much text/);
    expect(() => extractTextDocumentPages(new Uint8Array(400_000))).toThrow(/too much text/);
  });

  it("rejects empty, binary, and invalid UTF-8 files", () => {
    const cases: [Uint8Array, string][] = [
      [bytes("   \n"), "pdf_no_text"],
      [bytes("a\u0000b"), "pdf_unreadable"],
      [new Uint8Array([0xff, 0xfe, 0xfa]), "pdf_unreadable"],
    ];
    for (const [bad, code] of cases) {
      try {
        extractTextDocumentPages(bad);
        throw new Error("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(PdfUploadError);
        expect((error as PdfUploadError).code).toBe(code);
      }
    }
  });
});
