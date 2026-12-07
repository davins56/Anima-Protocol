import { describe, expect, it } from "vitest";
import { chatDocumentRejection } from "./pdfLimits";

const file = (name, type = "", size = 10) => ({ name, type, size });

describe("chatDocumentRejection", () => {
  it("accepts PDF and text documents", () => {
    for (const f of [file("a.pdf", "application/pdf"), file("a.txt"), file("a.MD"), file("a.csv"), file("a.markdown")]) {
      expect(chatDocumentRejection(f)).toBeNull();
    }
  });
  it("rejects other types with a hint", () => {
    expect(chatDocumentRejection(file("a.docx"))).toMatch(/PDF, TXT, MD, or CSV/);
  });
  it("keeps the real reason for a bad PDF", () => {
    expect(chatDocumentRejection(file("a.pdf", "application/pdf", 0))).toMatch(/empty/);
    expect(chatDocumentRejection(file("a.pdf", "application/pdf", 101 * 1024 * 1024))).toMatch(/too large/);
  });
  it("rejects empty and oversized text files", () => {
    expect(chatDocumentRejection(file("a.txt", "", 0))).toMatch(/empty/);
    expect(chatDocumentRejection(file("a.txt", "", 101 * 1024 * 1024))).toMatch(/too large/);
  });
});
