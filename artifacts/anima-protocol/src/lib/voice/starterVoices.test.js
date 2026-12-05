import { describe, expect, it, vi } from "vitest";

vi.mock("@/api/animaClient", () => ({
  animaClient: { entities: {} },
  waitForStoreAuth: vi.fn(),
  notifyStoreChanged: vi.fn(),
  clearStoreCache: vi.fn(),
}));
vi.mock("@/lib/characterPhoto", () => ({ findCharacterPhoto: vi.fn() }));
vi.mock("@/lib/createInitSession", () => ({ characterUpsertIdMap: vi.fn() }));

import { getStarterRoster } from "@/lib/seedCharacters";
import { STARTER_VOICE_IDS, starterVoiceId, voiceIdFor } from "./starterVoices";

describe("starter voices", () => {
  it("gives every preloaded character a default voice", () => {
    const missing = getStarterRoster().filter((c) => !starterVoiceId(c)).map((c) => c.name);
    expect(missing).toEqual([]);
  });

  it("only maps real starters", () => {
    const ids = new Set(getStarterRoster().map((c) => c.id));
    expect(Object.keys(STARTER_VOICE_IDS).filter((k) => !ids.has(k))).toEqual([]);
  });

  it("lets the user's own pick win", () => {
    const korra = { name: "Korra", universe: "Avatar: Legend of Korra" };
    expect(voiceIdFor(korra)).toBe(STARTER_VOICE_IDS["seed_avatar-legend-of-korra-korra"]);
    expect(voiceIdFor({ ...korra, elevenlabs_voice_id: "mine" })).toBe("mine");
  });

  it("gives custom characters no default", () => {
    expect(voiceIdFor({ name: "Aeland", universe: "Anima" })).toBe("");
    expect(voiceIdFor(null)).toBe("");
  });

  it("finds a starter by its seed id even after a rename", () => {
    const id = "seed_avatar-legend-of-korra-korra";
    expect(starterVoiceId({ id, name: "Avatar Korra", universe: "Custom" })).toBe(STARTER_VOICE_IDS[id]);
  });
});
