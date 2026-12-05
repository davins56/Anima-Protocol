import { describe, expect, it } from "vitest";
import { streamChatReply } from "./streamChatReply";

async function* frames(list) {
  for (const f of list) yield f;
}

describe("streamChatReply onAct (ACT expression tags)", () => {
  it("hands act frames over in order with the text", async () => {
    const order = [];
    const result = await streamChatReply(
      frames([
        { content: "Oh! " },
        { act: { expression: "happy", duration: 3, at: 4 } },
        { content: "You came back." },
        { act: { expression: "zorp" } },
        { done: true, visible: "Oh! You came back." },
      ]),
      {
        onDelta: (text) => order.push(`text:${text}`),
        onAct: (act) => order.push(`act:${act.expression}@${act.at}`),
      },
    );
    expect(order.filter((x) => x.startsWith("act:"))).toEqual(["act:happy@4"]);
    // Paints are batched to animation frames, so the act may fire up to one
    // frame before "Oh! " paints, but always before its own sentence shows.
    const actIndex = order.indexOf("act:happy@4");
    const laterText = order.findIndex((x) => x.includes("You came back"));
    expect(actIndex).toBeGreaterThanOrEqual(0);
    expect(laterText).toBeGreaterThan(actIndex);
    expect(result.content).toBe("Oh! You came back.");
  });

  it("hides a raw tag that reaches the browser, and a throwing hook never breaks the reply", async () => {
    const painted = [];
    const result = await streamChatReply(
      frames([
        { content: "Hi <|AC" },
        { content: 'T {"expression":"sad"}|> there.' },
        { act: { expression: "sad" } },
        { done: true, content: 'Hi <|ACT {"expression":"sad"}|> there.' },
      ]),
      {
        onDelta: (text) => painted.push(text),
        onAct: () => {
          throw new Error("ui");
        },
      },
    );
    // Every snapshot is a clean prefix of the final text: no tag contents leak.
    for (const t of painted) expect(["Hi", "Hi ", "Hi there."]).toContain(t);
    expect(result.content).toBe("Hi there.");
  });
});

describe("streamChatReply act_clear", () => {
  it("calls onAct(null) when the server replaced the streamed reply", async () => {
    const seen = [];
    await streamChatReply(
      frames([
        { act: { expression: "happy" } },
        { content: "First try." },
        { act_clear: true },
        { done: true, visible: "Second try." },
      ]),
      { onAct: (act) => seen.push(act ? act.expression : null) },
    );
    expect(seen).toEqual(["happy", null]);
  });
});
