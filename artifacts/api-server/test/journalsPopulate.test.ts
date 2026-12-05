import { describe, expect, it } from "vitest";
import {
  ECHO_FIRST_MESSAGES,
  ECHO_STEP_MESSAGES,
  buildEchoMessages,
  parseEchoEntry,
  planEchoEntry,
} from "../src/lib/mind/echoJournal";
import type { SummaryMessage } from "../src/lib/mind/rollingSummary";
import { parseMoodReading, buildMoodMessages } from "../src/lib/mind/moodReading";
import { recentDreamCluster, type DreamMemory } from "../src/lib/dreams/dreamCore";

function convo(n: number, start = 0): SummaryMessage[] {
  return Array.from({ length: n }, (_, i) => ({
    seq: start + i,
    role: (start + i) % 2 === 0 ? "user" : "assistant",
    content: `line ${start + i}`,
  }));
}

describe("Book of Echoes planning", () => {
  it("writes the first entry once a conversation has enough messages, odd counts included", () => {
    expect(planEchoEntry(convo(ECHO_FIRST_MESSAGES - 1), null)).toBeNull();
    // A greeting first makes counts odd; the old client only fired on 6, 16, 26…
    const plan = planEchoEntry(convo(ECHO_FIRST_MESSAGES + 1), null);
    expect(plan?.throughSeq).toBe(ECHO_FIRST_MESSAGES);
  });

  it("waits for a full step of new messages after the previous entry", () => {
    const msgs = convo(40);
    expect(planEchoEntry(msgs, 39 - ECHO_STEP_MESSAGES + 1)).toBeNull();
    const plan = planEchoEntry(msgs, 39 - ECHO_STEP_MESSAGES);
    expect(plan?.throughSeq).toBe(39);
    expect(plan!.messages.length).toBeLessThanOrEqual(12);
  });

  it("needs both sides of the conversation", () => {
    const oneSided = convo(12).map((m) => ({ ...m, role: "user" as const }));
    expect(planEchoEntry(oneSided, null)).toBeNull();
  });

  it("parses the model's JSON and rejects empty entries", () => {
    expect(parseEchoEntry('```json\n{"entry":"Today we laughed about the rain.","theme":"laughter"}\n```')).toEqual({
      entry: "Today we laughed about the rain.",
      theme: "laughter",
    });
    expect(parseEchoEntry('{"entry":""}')).toBeNull();
    expect(parseEchoEntry("not json")).toBeNull();
  });

  it("strips stage tags from the transcript", () => {
    const [, user] = buildEchoMessages({
      companionName: "Mira",
      messages: [
        { seq: 1, role: "user", content: "hi [smiles] there" },
        { seq: 2, role: "assistant", content: "[waves]" },
      ],
    });
    expect(user.content).toBe("Them: hi there");
  });
});

describe("dream fallback over recent memories", () => {
  const mem = (i: number, w = 0.5): DreamMemory => ({
    id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
    content: `memory ${i}`,
    embedding: [],
    emotionalWeight: w,
    occurredAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  });

  it("dreams without embeddings once there are enough memories", () => {
    expect(recentDreamCluster([mem(1), mem(2), mem(3)], 4)).toBeNull();
    const c = recentDreamCluster([mem(1), mem(2), mem(3), mem(4)], 4);
    expect(c?.members.map((m) => m.content)).toEqual(["memory 1", "memory 2", "memory 3", "memory 4"]);
  });

  it("keeps the strongest recent memories in time order", () => {
    const all = Array.from({ length: 20 }, (_, i) => mem(i, i === 15 ? 0.95 : 0.3));
    const c = recentDreamCluster(all, 4, 3)!;
    expect(c.members).toHaveLength(3);
    expect(c.members.some((m) => m.content === "memory 15")).toBe(true);
    const times = c.members.map((m) => m.occurredAt);
    expect([...times].sort()).toEqual(times);
  });
});

describe("Personal Insights mood readings", () => {
  it("parses a reading and clamps it to the page's scale", () => {
    expect(parseMoodReading('{"mood":"Hopeful","intensity":14,"tags":["breakthrough","bogus"],"note":"you decided to call your sister"}')).toEqual({
      mood: "hopeful",
      intensity: 10,
      tags: ["breakthrough"],
      note: "you decided to call your sister",
    });
  });

  it("maps unknown moods to neutral and rejects unusable replies", () => {
    expect(parseMoodReading('{"mood":"wistful","intensity":4}')?.mood).toBe("neutral");
    expect(parseMoodReading('{"mood":"calm"}')).toBeNull();
    expect(parseMoodReading("no idea")).toBeNull();
  });

  it("asks about the user, not the companion", () => {
    const [sys, user] = buildMoodMessages({ userName: "Sam", messages: [{ seq: 1, role: "user", content: "rough day" }] });
    expect(sys.content).toContain("Judge only the user");
    expect(user.content).toBe("User: rough day");
  });
});
