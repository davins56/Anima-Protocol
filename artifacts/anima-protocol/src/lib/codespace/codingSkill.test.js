import { describe, expect, it } from "vitest";
import { DEFAULT_CODING_LEVEL, normalizeCodingLevel, resolveCodingLevel, withCodingLevel } from "./codingSkill";
import { toCodespaceAgentCharacter } from "./companionPicker";

describe("coding skill", () => {
  it("defaults every character to advanced", () => {
    expect(DEFAULT_CODING_LEVEL).toBe("advanced");
    expect(resolveCodingLevel("anyone", undefined)).toBe("advanced");
    expect(normalizeCodingLevel("wizard")).toBe("advanced");
  });
  it("keeps a per-character override and drops it when set back to default", () => {
    const set = withCodingLevel({}, "c1", "expert");
    expect(resolveCodingLevel("c1", set)).toBe("expert");
    expect(resolveCodingLevel("c2", set)).toBe("advanced");
    expect(withCodingLevel(set, "c1", "advanced")).toEqual({});
  });
  it("is sent to the agent with the character", () => {
    expect(toCodespaceAgentCharacter({ id: "c1", name: "Kai" }, "expert").coding_level).toBe("expert");
    expect(toCodespaceAgentCharacter({ id: "c1", name: "Kai" }).coding_level).toBe("advanced");
  });
});
