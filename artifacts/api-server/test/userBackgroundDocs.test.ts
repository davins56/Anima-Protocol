import { describe, expect, it } from "vitest";
import {
  BACKGROUND_PASSAGE_CHARS,
  backgroundDocsAllowed,
  packBackgroundContext,
  rankBackgroundPassages,
  sampleForAnalysis,
  splitIntoPassages,
} from "../src/lib/userBackgroundDocs";
import { pdfWords } from "../src/lib/pdf/context";

describe("splitIntoPassages", () => {
  it("packs paragraphs into passages near the target size and keeps every word", () => {
    const text = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} ${"word ".repeat(60)}`).join("\n\n");
    const passages = splitIntoPassages(text);
    expect(passages.length).toBeGreaterThan(5);
    for (const p of passages) expect(p.length).toBeLessThanOrEqual(BACKGROUND_PASSAGE_CHARS + 1);
    expect(passages.join(" ").trim().split(/\s+/).length).toBe(text.trim().split(/\s+/).length);
  });

  it("cuts one huge paragraph on spaces", () => {
    const passages = splitIntoPassages("lorem ".repeat(2000));
    expect(passages.length).toBeGreaterThan(5);
    expect(passages.every((p) => !p.startsWith(" "))).toBe(true);
  });

  it("returns nothing for blank text", () => {
    expect(splitIntoPassages("  \n \n ")).toEqual([]);
  });
});

describe("sampleForAnalysis", () => {
  it("keeps short text whole and samples the start, middle and end of long text", () => {
    expect(sampleForAnalysis("short")).toBe("short");
    const long = "BEGIN " + "x ".repeat(20_000) + " MIDDLE " + "y ".repeat(20_000) + " END";
    const sample = sampleForAnalysis(long, 3000);
    expect(sample.length).toBeLessThanOrEqual(3100);
    expect(sample).toContain("BEGIN");
    expect(sample).toContain("END");
  });
});

describe("rankBackgroundPassages", () => {
  const docs = [
    {
      title: "Fallen Circuit",
      passages: [
        "The rain fell on the circuit city.",
        "Mara repaired the broken drone in the workshop with her father.",
        "The drone flew over the harbour at dawn.",
      ],
    },
  ];

  it("ranks the passage that matches the most asked-about words first", () => {
    const hits = rankBackgroundPassages(docs, "What did Mara do with the drone?");
    expect(hits[0].content).toContain("Mara repaired");
  });

  it("does not match every passage just because the title is named", () => {
    expect(rankBackgroundPassages(docs, "tell me about Fallen Circuit")).toEqual([]);
  });

  it("returns nothing for a message with no content words", () => {
    expect(rankBackgroundPassages(docs, "hi")).toEqual([]);
  });
});

describe("packBackgroundContext", () => {
  const doc = {
    id: "a",
    title: "Seraph Code",
    documentType: "novel",
    summary: "A hacker bargains with an AI angel.",
    themes: ["faith"],
    characters: ["Kael"],
    wordCount: 90000,
  };

  it("lists summaries and recalled passages inside the word budget", () => {
    const block = packBackgroundContext(
      [doc],
      [{ title: "Seraph Code", content: "word ".repeat(500), score: 3, index: 0 }],
      200,
    );
    expect(block).toContain("Seraph Code");
    expect(block).toContain("A hacker bargains");
    expect(pdfWords(block).length).toBeLessThanOrEqual(200);
  });

  it("is empty when there are no documents", () => {
    expect(packBackgroundContext([], [])).toBe("");
  });
});

describe("backgroundDocsAllowed", () => {
  it("keeps reading for profiles that never touched the setting", () => {
    expect(backgroundDocsAllowed(undefined)).toBe(true);
    expect(backgroundDocsAllowed({})).toBe(true);
    expect(backgroundDocsAllowed({ background_docs_enabled: true })).toBe(true);
  });

  it("stops reading only on an explicit false", () => {
    expect(backgroundDocsAllowed({ background_docs_enabled: false })).toBe(false);
  });
});
