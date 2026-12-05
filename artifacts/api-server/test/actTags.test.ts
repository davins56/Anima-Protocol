import { describe, it, expect, afterEach } from "vitest";
import {
  ActTagFilter,
  actTagGuidance,
  extractActTags,
  normalizeExpression,
  parseActTag,
  stripActTags,
  type ActSegment,
} from "../src/lib/actTags";

function runChunks(chunks: string[]) {
  const filter = new ActTagFilter();
  const segments: ActSegment[] = [];
  for (const c of chunks) segments.push(...filter.push(c));
  segments.push(...filter.finish());
  let text = "";
  for (const s of segments) if ("text" in s) text += s.text;
  return { text, segments, acts: filter.acts };
}

describe("parseActTag", () => {
  it("reads expression, duration and motion", () => {
    const act = parseActTag('<|ACT {"expression":"happy","duration":3,"motion":"Wave"}|>', 5);
    expect(act).toEqual({ expression: "happy", duration: 3, motion: "wave", at: 5 });
  });

  it("maps common words and clamps duration", () => {
    expect(parseActTag('<|ACT {"expression":"Smiling","duration":99}|>')).toMatchObject({
      expression: "happy",
      duration: 12,
    });
    expect(parseActTag("<|ACT sad|>")).toMatchObject({ expression: "sad", duration: 4 });
  });

  it("keeps unknown expressions as null and rejects non-ACT tags", () => {
    expect(parseActTag('<|ACT {"expression":"zorp"}|>')?.expression).toBeNull();
    expect(parseActTag("<|im_end|>")).toBeNull();
    expect(normalizeExpression("CURIOUS")).toBe("curious");
  });
});

describe("ActTagFilter", () => {
  const reply = 'Oh! <|ACT {"expression":"happy","duration":3}|> You came back. I missed you.';

  it("removes the tag and reports where it stood", () => {
    const { text, acts, segments } = runChunks([reply]);
    expect(text).toBe("Oh! You came back. I missed you.");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ expression: "happy", at: 4 });
    expect(segments.map((s) => ("act" in s ? "act" : "text"))).toEqual(["text", "act", "text"]);
  });

  it("gives the same result however the stream is chunked", () => {
    for (let size = 1; size <= 9; size++) {
      const chunks: string[] = [];
      for (let i = 0; i < reply.length; i += size) chunks.push(reply.slice(i, i + size));
      const { text, acts } = runChunks(chunks);
      expect(text).toBe("Oh! You came back. I missed you.");
      expect(acts[0]).toMatchObject({ expression: "happy", at: 4 });
    }
  });

  it("never shows a partial tag mid-stream", () => {
    const filter = new ActTagFilter();
    const shown = filter
      .push('Hi <|AC')
      .concat(filter.push('T {"expression":"sad"'))
      .map((s) => ("text" in s ? s.text : ""))
      .join("");
    expect(shown).toBe("Hi ");
  });

  it("leaves ordinary text alone", () => {
    for (const plain of ["a < b and c > d", "<|im_end|> stays", "x <|ACTION|> y", "<3 you", "trailing <"]) {
      expect(extractActTags(plain).visible).toBe(plain);
    }
  });

  it("flushes an unclosed tag as text at the end", () => {
    expect(extractActTags('Wait <|ACT {"expression":"sad"').visible).toBe(
      'Wait <|ACT {"expression":"sad"',
    );
  });

  it("strips a tag at the start of a line with its trailing space", () => {
    expect(stripActTags('<|ACT {"expression":"tender"}|> Hey.\n<|ACT cold|> Go.')).toBe("Hey.\nGo.");
  });
});

describe("actTagGuidance", () => {
  const prev = process.env.ANIMA_ACT_TAGS;
  afterEach(() => {
    if (prev === undefined) delete process.env.ANIMA_ACT_TAGS;
    else process.env.ANIMA_ACT_TAGS = prev;
  });

  it("is empty unless ANIMA_ACT_TAGS is on", () => {
    delete process.env.ANIMA_ACT_TAGS;
    expect(actTagGuidance()).toBe("");
    process.env.ANIMA_ACT_TAGS = "on";
    expect(actTagGuidance()).toMatch(/<\|ACT/);
  });
});

describe("guards see the words, not the tags", () => {
  it("finalizeAssistantReply drops ACT tags, so a leading tag cannot hide a role swap", async () => {
    const { finalizeAssistantReply } = await import("../src/lib/visibleAssistantReply");
    expect(finalizeAssistantReply('<|ACT {"expression":"happy"}|> You are Natasha.')).toBe("You are Natasha.");
  });

  it("replyKeepsStreamedOpening spots a replaced reply", async () => {
    const { replyKeepsStreamedOpening } = await import("../src/lib/actTags");
    expect(replyKeepsStreamedOpening("Oh! You came back. I missed you.", "Oh! You came back.")).toBe(true);
    expect(replyKeepsStreamedOpening("Something else entirely.", "Oh! You came back.")).toBe(false);
    expect(replyKeepsStreamedOpening("Anything", "")).toBe(true);
  });
});

describe("ActTagFilter edge cases", () => {
  it("keeps a tag that spans a line as text, whatever the chunking", () => {
    const text = "a <|ACT {\"expression\":\n\"sad\"}|> b";
    expect(extractActTags(text).visible).toBe(text);
    const chunks = text.split("");
    expect(runChunks(chunks).text).toBe(text);
  });

  it("holds a head with extra spaces until it is decided", () => {
    const { text, acts } = runChunks(["Hi <|    A", 'CT {"expression":"sad"}|> there']);
    expect(text).toBe("Hi there");
    expect(acts[0]?.expression).toBe("sad");
  });
});

describe("visible reply filter with ACT tags", () => {
  it("does not emit a tagged reply a second time at finish", async () => {
    const { createVisibleReplyFilter } = await import("../src/lib/visibleAssistantReply");
    const f = createVisibleReplyFilter();
    let out = f.push('Oh! <|ACT {"expression":"happy"}|> You came back.');
    const done = f.finish();
    out += done.emitted;
    expect(out).toBe('Oh! <|ACT {"expression":"happy"}|> You came back.');
    expect(done.emitted).toBe("");
  });
});
