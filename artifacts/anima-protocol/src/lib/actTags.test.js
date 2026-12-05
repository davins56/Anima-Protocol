import { describe, it, expect, vi, afterEach } from "vitest";
import {
  ACT_EVENT,
  dispatchAct,
  normalizeAct,
  stripActTags,
  stripActTagsStreaming,
} from "./actTags";

const reply = 'Oh! <|ACT {"expression":"happy","duration":3}|> You came back.';

describe("stripActTags", () => {
  it("removes complete tags and the space they leave", () => {
    expect(stripActTags(reply)).toBe("Oh! You came back.");
    expect(stripActTags('<|ACT {"expression":"sad"}|> Hey.\n<|ACT cold|> Go.')).toBe("Hey.\nGo.");
    expect(stripActTags("Hi<|ACT happy|> there")).toBe("Hi there");
  });

  it("leaves ordinary text alone", () => {
    for (const plain of ["a < b", "<3 you", "<|im_end|>", "x <|ACTION|> y", 'open <|ACT {"a":1}']) {
      expect(stripActTags(plain)).toBe(plain);
    }
  });
});

describe("stripActTagsStreaming", () => {
  it("never paints part of a tag, whatever the chunking", () => {
    const tagStart = reply.indexOf("<|");
    const tagEnd = reply.indexOf("|>") + 2;
    for (let n = 1; n <= reply.length; n++) {
      const shown = stripActTagsStreaming(reply.slice(0, n));
      // Text before the tag shows at once; nothing of the tag ever shows.
      const expected =
        n <= tagStart
          ? reply.slice(0, n)
          : n < tagEnd
            ? reply.slice(0, tagStart)
            : reply.slice(0, tagStart) + reply.slice(tagEnd, n).replace(/^[ \t]+/, "");
      expect(shown).toBe(expected);
    }
    expect(stripActTagsStreaming(reply)).toBe("Oh! You came back.");
  });

  it("releases text once it can no longer be a tag", () => {
    expect(stripActTagsStreaming("a <")).toBe("a ");
    expect(stripActTagsStreaming("a <b")).toBe("a <b");
    expect(stripActTagsStreaming("a <|im")).toBe("a <|im");
  });
});

describe("normalizeAct", () => {
  it("keeps known expressions and clamps duration", () => {
    expect(normalizeAct({ expression: "Happy", duration: 50, at: 4.7, motion: "wave" })).toEqual({
      expression: "happy",
      duration: 12,
      at: 4,
      motion: "wave",
    });
  });

  it("drops junk", () => {
    expect(normalizeAct(null)).toBeNull();
    expect(normalizeAct({ expression: "zorp" })).toBeNull();
    expect(normalizeAct({ expression: "zorp", motion: "nod" })).toMatchObject({ expression: null, motion: "nod" });
  });
});

describe("dispatchAct", () => {
  afterEach(() => vi.restoreAllMocks());
  it("fires the anima:act window event with the character id", () => {
    const seen = [];
    const listener = (e) => seen.push(e.detail);
    window.addEventListener(ACT_EVENT, listener);
    dispatchAct({ expression: "sad", duration: 2, at: 0 }, { characterId: "c1" });
    window.removeEventListener(ACT_EVENT, listener);
    expect(seen).toEqual([{ expression: "sad", duration: 2, at: 0, characterId: "c1" }]);
  });
});

describe("stripActTags keeps indentation", () => {
  it("leaves the line's leading spaces in place", () => {
    expect(stripActTags('  <|ACT {"expression":"sad"}|> - item')).toBe("  - item");
  });
});

describe("stripActTags length limit", () => {
  it("keeps an over-long ACT-shaped run as text, like the server", () => {
    const long = `<|${" ".repeat(150)}ACT {"expression":"sad","x":"${"y".repeat(40)}"}|>`;
    expect(long.length).toBeGreaterThan(200);
    expect(stripActTags(`a ${long} b`)).toBe(`a ${long} b`);
  });
});
