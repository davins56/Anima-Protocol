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
    expect(painted.every((t) => !t.includes("<|"))).toBe(true);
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
