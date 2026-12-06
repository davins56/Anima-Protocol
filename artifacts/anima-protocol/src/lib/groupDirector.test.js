import { describe, expect, it } from "vitest";
import {
  directGroupSpeaker,
  isGroupWideAddress,
  planReaction,
  rankGroupResponders,
  scoreParticipants,
  trailingCharacterBeats,
} from "./groupDirector";
import { pickGroupSpeaker } from "./pickGroupSpeaker";

const toph = { id: "toph", name: "Toph", personality: "blind earthbending master, blunt, metal bending" };
const sokka = { id: "sokka", name: "Sokka", personality: "strategist, boomerang, sarcastic jokes, plans and maps" };
const katara = { id: "katara", name: "Katara", personality: "waterbending healer, caring, protective" };
const zuko = { id: "zuko", name: "Zuko", personality: "firebending prince, honor, uncle Iroh, redemption" };
const cast = [toph, sokka, katara, zuko];

const user = (content) => ({ role: "user", content });
const said = (c, content) => ({ role: "assistant", character_id: c.id, character_name: c.name, content });

describe("isGroupWideAddress", () => {
  it("spots lines aimed at the whole room", () => {
    expect(isGroupWideAddress("What do you guys think?")).toBe(true);
    expect(isGroupWideAddress("Everyone, listen up")).toBe(true);
    expect(isGroupWideAddress("y'all ready?")).toBe(true);
    expect(isGroupWideAddress("I'm tired.")).toBe(false);
  });
});

describe("scoreParticipants", () => {
  it("favours the character whose sheet matches the topic", () => {
    const scores = scoreParticipants({
      participants: cast,
      messages: [said(sokka, "Morning."), said(katara, "Morning."), said(toph, "Ugh."), said(zuko, "Hi.")],
      latestMessage: "Can someone teach me metal bending?",
    });
    const top = [...scores].sort((a, b) => b.weight - a.weight)[0];
    expect(top.id).toBe("toph");
  });

  it("favours whoever was just talked about", () => {
    const scores = scoreParticipants({
      participants: cast,
      messages: [user("Hey"), said(sokka, "Zuko burned breakfast again.")],
    });
    const zukoScore = scores.find((s) => s.id === "zuko");
    expect(zukoScore.parts.mention).toBe(2);
  });
});

describe("directGroupSpeaker", () => {
  it("never repeats the last speaker when others are available", () => {
    for (let i = 0; i < 20; i += 1) {
      const pick = directGroupSpeaker({
        participants: cast,
        messages: [user("hi"), said(katara, "Hello!")],
        rng: () => i / 20,
      });
      expect(pick.id).not.toBe("katara");
    }
  });

  it("returns the only participant in a cast of one", () => {
    expect(directGroupSpeaker({ participants: [toph], lastSpeakerId: "toph" }).id).toBe("toph");
  });
});

describe("rankGroupResponders", () => {
  it("gives a four-person cast three distinct voices", () => {
    const voices = rankGroupResponders({ participants: cast, latestMessage: "What do you all think?", rng: () => 0.3 });
    expect(voices).toHaveLength(3);
    expect(new Set(voices.map((c) => c.id)).size).toBe(3);
  });
});

describe("planReaction", () => {
  it("lets a character answer when another character speaks to them", () => {
    const plan = planReaction({
      participants: cast,
      messages: [user("Where do we camp?"), said(sokka, "Toph, can you feel any caves nearby?")],
      rng: () => 0.99,
    });
    expect(plan).toMatchObject({ reason: "addressed", character: { id: "toph" } });
  });

  it("hands back to the user when a reply asks an open question", () => {
    const plan = planReaction({
      participants: cast,
      messages: [user("I'm back"), said(katara, "Welcome back! How was the trip?")],
      rng: () => 0,
    });
    expect(plan).toBeNull();
  });

  it("sometimes lets a bystander react", () => {
    const messages = [user("I found a sky bison."), said(sokka, "That's Appa's cousin, obviously.")];
    expect(planReaction({ participants: cast, messages, rng: () => 0 })?.reason).toBe("reaction");
    expect(planReaction({ participants: cast, messages, rng: () => 0.99 })).toBeNull();
  });

  it("stops after the chain cap so the user gets the floor", () => {
    const messages = [
      user("Story time."),
      said(sokka, "Okay."),
      said(toph, "Fine."),
      said(katara, "Sure, Zuko, go ahead."),
    ];
    expect(trailingCharacterBeats(messages)).toBe(3);
    expect(planReaction({ participants: cast, messages, rng: () => 0 })).toBeNull();
  });

  it("does not let the same addressee answer twice in one run", () => {
    const messages = [
      user("Plan?"),
      said(sokka, "Toph, scout ahead."),
      said(toph, "On it."),
      said(katara, "Toph, be careful."),
    ];
    const plan = planReaction({ participants: cast, messages, maxChain: 5, rng: () => 0.99 });
    expect(plan).toBeNull();
  });
});

describe("pickGroupSpeaker with useDirector", () => {
  it("queues several voices for a group-wide question", () => {
    const pick = pickGroupSpeaker({
      groupChars: cast,
      userMessage: "What do you guys want for dinner?",
      useDirector: true,
      random: () => 0.5,
    });
    expect(pick.reason).toBe("group");
    expect(pick.speakers.length).toBeGreaterThan(1);
  });

  it("still lets a named character answer first", () => {
    const pick = pickGroupSpeaker({
      groupChars: cast,
      userMessage: "Zuko, what do you guys want?",
      useDirector: true,
      random: () => 0.5,
    });
    expect(pick).toMatchObject({ reason: "addressed", character: { id: "zuko" } });
  });

  it("uses weighted direction instead of a coin flip when nobody is named", () => {
    const pick = pickGroupSpeaker({
      groupChars: cast,
      userMessage: "Teach me metal bending",
      recentMessages: [said(sokka, "Morning."), said(katara, "Morning."), said(zuko, "Hi.")],
      useDirector: true,
      random: () => 0.5,
    });
    expect(pick.reason).toBe("director");
    expect(pick.character.id).toBe("toph");
  });
});
