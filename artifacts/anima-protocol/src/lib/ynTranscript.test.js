import { describe, expect, it } from "vitest";
import {
  buildImportedSession,
  guessUserSpeaker,
  matchCharacter,
  parseSpeakerLine,
  parseYnTranscript,
} from "./ynTranscript";

const transcript = `# The Western Air Temple

The wind howls through the empty halls.

Sokka: Okay, team meeting. Nobody touch the weird statues.
Toph: I can't see the statues, Snoozles.
**Zañel**: I touch the statue anyway.
Sokka: Of course you do.
It glows.
Narrator: A hidden door grinds open.
[Katara] Everyone, be careful!`;

describe("parseSpeakerLine", () => {
  it("reads the common transcript shapes", () => {
    expect(parseSpeakerLine("Toph: hi")).toEqual({ speaker: "Toph", content: "hi" });
    expect(parseSpeakerLine("**Toph**: hi")).toEqual({ speaker: "Toph", content: "hi" });
    expect(parseSpeakerLine("[Toph] hi")).toEqual({ speaker: "Toph", content: "hi" });
  });

  it("ignores sentences that merely contain a colon", () => {
    expect(parseSpeakerLine("He said this to everyone in the room: run.")).toBeNull();
    expect(parseSpeakerLine("Wait. Then: chaos")).toBeNull();
  });
});

describe("parseYnTranscript", () => {
  const parsed = parseYnTranscript(transcript);

  it("keeps the title, scene text, and every speaker turn", () => {
    expect(parsed.title).toBe("The Western Air Temple");
    expect(parsed.messages[0]).toEqual({ speaker: "Narrator", content: "The wind howls through the empty halls." });
    expect(parsed.messages).toHaveLength(7);
  });

  it("joins continuation lines onto the previous speaker", () => {
    const sokka = parsed.messages.filter((m) => m.speaker === "Sokka");
    expect(sokka[1].content).toBe("Of course you do.\nIt glows.");
  });

  it("lists the cast without the narrator, busiest first", () => {
    expect(parsed.cast[0]).toBe("Sokka");
    expect(parsed.cast).toEqual(expect.arrayContaining(["Toph", "Zañel", "Katara"]));
    expect(parsed.cast).not.toContain("Narrator");
  });

  it("reads JSON rows and marks the user's role", () => {
    const json = parseYnTranscript(
      JSON.stringify({
        title: "Saiyan?!",
        messages: [
          { role: "user", text: "I land on Kame House." },
          { name: "Goku", text: "Whoa, you've got a tail!" },
        ],
      }),
    );
    expect(json.format).toBe("json");
    expect(json.title).toBe("Saiyan?!");
    expect(guessUserSpeaker(json)).toBe("You");
  });
});

describe("matchCharacter", () => {
  const roster = [
    { id: "c1", name: "Toph Beifong" },
    { id: "c2", name: "Korra" },
  ];
  it("matches exact and first-name forms", () => {
    expect(matchCharacter("korra", roster)?.id).toBe("c2");
    expect(matchCharacter("Toph", roster)?.id).toBe("c1");
    expect(matchCharacter("Sokka", roster)).toBeNull();
  });
});

describe("buildImportedSession", () => {
  const parsed = parseYnTranscript(transcript);
  const roster = [{ id: "c_toph", name: "Toph Beifong" }];
  const built = buildImportedSession({
    parsed,
    userSpeaker: "Zañel",
    mapping: { Toph: "c_toph" },
    roster,
    makeId: () => "x1",
    now: () => "2026-12-06T00:00:00.000Z",
  });

  it("creates only the characters that were not mapped", () => {
    expect(built.newCharacters.map((c) => c.name).sort()).toEqual(["Katara", "Sokka"]);
    expect(built.characters.map((c) => c.id)).toContain("c_toph");
  });

  it("recreates a group chat with the user's lines as user turns", () => {
    expect(built.session.mode).toBe("group");
    expect(built.session.group_character_ids).toHaveLength(3);
    const userTurns = built.session.messages.filter((m) => m.role === "user");
    expect(userTurns).toEqual([expect.objectContaining({ content: "I touch the statue anyway." })]);
    const toph = built.session.messages.find((m) => m.character_name === "Toph Beifong");
    expect(toph.character_id).toBe("c_toph");
  });

  it("falls back to a solo chat for a single character", () => {
    const solo = buildImportedSession({
      parsed: parseYnTranscript("You: hi\nKorra: hey there"),
      userSpeaker: "You",
      makeId: () => "k",
    });
    expect(solo.session).toMatchObject({ mode: "solo", character_id: "yn_korra_k" });
  });
});
