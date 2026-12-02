import { describe, expect, it } from "vitest";
import {
  CONFIGURED_LLM_PROVIDERS,
  llmDisplayBadgeClass,
  llmDisplayLabel,
  llmDisplayTitle,
  llmProviderBadgeClass,
  llmProviderShortLabel,
  llmProviderTitle,
} from "./llmProviderLabel";

describe("llmProviderLabel", () => {
  it("labels Anima/local, MiniMax, and Venice/OpenRouter", () => {
    expect(llmProviderShortLabel("anima")).toBe("Anima");
    expect(llmProviderShortLabel("local")).toBe("Anima");
    expect(llmProviderShortLabel("minimax")).toBe("MiniMax");
    expect(llmProviderShortLabel("deepshi")).toBe("Deepshi");
    expect(llmProviderShortLabel("openrouter")).toBe("Venice");
    expect(llmProviderShortLabel("workersai")).toBe("Workers AI");
    expect(llmProviderShortLabel("cloud")).toBe("Cloud");
    expect(llmProviderShortLabel("kimi")).toBeNull();
    expect(llmProviderShortLabel(null)).toBeNull();
  });

  it("shows Anima or Venice when brand is set", () => {
    expect(llmDisplayLabel("local", "anima")).toBe("Anima");
    expect(llmDisplayLabel("local", null)).toBe("Anima");
    expect(llmDisplayLabel("openrouter", "openrouter")).toBe("Venice");
    expect(llmDisplayLabel("workersai", "workersai")).toBe("Workers AI");
    expect(llmDisplayLabel("cloud", "cloud")).toBe("Cloud");
    expect(llmDisplayTitle("local", "anima")).toMatch(/Anima LLM/);
    expect(llmDisplayTitle("openrouter", "openrouter")).toMatch(/Venice Uncensored/);
    expect(llmDisplayTitle("workersai", "workersai")).toMatch(/Workers AI/);
    expect(llmDisplayBadgeClass("local", "anima")).toMatch(/rose/);
    expect(llmDisplayBadgeClass("openrouter", "openrouter")).toMatch(/amber/);
    expect(llmDisplayBadgeClass("workersai", "workersai")).toMatch(/emerald/);
  });

  it("labels the steward's own model", () => {
    expect(llmProviderShortLabel("own")).toBe("Your model");
    expect(llmDisplayLabel("own", "own")).toBe("Your model");
    expect(llmDisplayTitle("own", "own")).toMatch(/learning from your lessons/);
    expect(llmProviderTitle("own")).toMatch(/your own model/);
    expect(llmDisplayBadgeClass("own", "own")).toMatch(/fuchsia/);
  });

  it("lists self-hosted Anima, MiniMax, and OpenRouter Venice backends", () => {
    expect(CONFIGURED_LLM_PROVIDERS.map((p) => p.id)).toEqual([
      "workersai",
      "minimax",
      "deepshi",
      "local",
      "openrouter",
    ]);
  });

  it("does not advertise MiniMax or OpenRouter as a hop after a usable custom host", () => {
    const local = CONFIGURED_LLM_PROVIDERS.find((p) => p.id === "local");
    expect(local?.note).toMatch(/fail-closed/i);
    expect(local?.note).not.toMatch(/MiniMax/i);
    const openrouter = CONFIGURED_LLM_PROVIDERS.find((p) => p.id === "openrouter");
    expect(openrouter?.note).toMatch(/never hops/i);
    const minimax = CONFIGURED_LLM_PROVIDERS.find((p) => p.id === "minimax");
    expect(minimax?.note).toMatch(/not used for companion chat/i);
  });

  it("returns the Anima / OpenRouter badge class and title", () => {
    expect(llmProviderBadgeClass("anima")).toMatch(/rose/);
    expect(llmProviderBadgeClass("local")).toMatch(/rose/);
    expect(llmProviderBadgeClass("openrouter")).toMatch(/amber/);
    expect(llmProviderTitle("local")).toMatch(/Anima LLM/i);
    expect(llmProviderTitle("openrouter")).toMatch(/Venice Uncensored/i);
  });
});
