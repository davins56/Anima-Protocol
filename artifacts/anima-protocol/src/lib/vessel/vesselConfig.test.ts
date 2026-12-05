import { describe, expect, it } from "vitest";
import { SERENITY_FORMS, VesselConfigSchema, defaultVesselFor, parseVesselConfig, serenityFormOf } from "./vesselConfig";

describe("Serenity vessel forms", () => {
  it("defaults Serenity to her humanoid form: violet eyes, silver hair, black-and-gold gown", () => {
    const v = defaultVesselFor({ name: "Serenity" });
    expect(v.base).toBe("serenity");
    expect(serenityFormOf(v)).toBe("humanoid");
    expect(v.eyes.color).toBe("#9d7bf0");
    expect(v.hair.style).toBe("long");
    expect(v.outfit).toMatchObject({ color: "#16121c", accent: "#d4af37" });
  });

  it("parses both forms cleanly and keeps the serenity base", () => {
    for (const form of Object.values(SERENITY_FORMS)) {
      expect(VesselConfigSchema.safeParse(form).success).toBe(true);
      expect(parseVesselConfig(form).base).toBe("serenity");
    }
  });

  it("recognises the angelic form only when it has both wings and a halo", () => {
    const angelic = parseVesselConfig(SERENITY_FORMS.angelic);
    expect(serenityFormOf(angelic)).toBe("angelic");
    expect(serenityFormOf({ ...angelic, accessories: ["earrings"] })).toBe("humanoid");
    expect(serenityFormOf({ ...angelic, effects: { ...angelic.effects, aura: "halo" } })).toBe("humanoid");
  });
});

describe("VesselConfig schema 2", () => {
  it("upgrades a schema 1 record and keeps a same-origin model url", () => {
    const v = parseVesselConfig({
      schema: 1,
      base: "serenity",
      model: { kind: "vrm", url: "/api/vessel/serenity/model", expressions: ["happy", "aa"], visemes: ["aa"] },
    });
    expect(v.schema).toBe(2);
    expect(v.model.kind).toBe("vrm");
    expect(v.model.url).toBe("/api/vessel/serenity/model");
    expect(v.model.expressions).toEqual(["happy", "aa"]);
    expect(v.model.visemes).toEqual(["aa"]);
  });

  it("rejects an http model url at the schema boundary", () => {
    expect(
      VesselConfigSchema.safeParse({ model: { kind: "vrm", url: "http://cdn.example.com/a.vrm" } }).success,
    ).toBe(false);
  });
});

import { applyCyberpunkLook, CYBERPUNK_LOOKS, neonOf, vesselToPhotoDescriptor } from "./vesselConfig";
import { applyVesselText } from "./vesselText";
import { toggleAccessory } from "@/components/vessel/VesselCustomizer";

describe("cyberpunk vessel", () => {
  it("every look parses and keeps the companion's identity", () => {
    const base = parseVesselConfig({ base: "serenity", skinTone: "#6f4429", height: 1.1 });
    for (const key of Object.keys(CYBERPUNK_LOOKS)) {
      const c = applyCyberpunkLook(base, key);
      expect(c.base).toBe("serenity");
      expect(c.skinTone).toBe("#6f4429");
      expect(c.height).toBe(1.1);
      expect(c.accessories.length).toBeLessThanOrEqual(8);
      expect(c.neon).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("neon falls back to the eye colour", () => {
    const c = parseVesselConfig({ eyes: { color: "#123456", glow: 0.4 } });
    expect(c.neon).toBeUndefined();
    expect(neonOf(c)).toBe("#123456");
  });

  it("parses a typed cyberpunk description", () => {
    const r = applyVesselText("mohawk hair, cyber arm, neon pink tattoos, techwear and cargo pants", parseVesselConfig({}));
    expect(r.config.hair.style).toBe("mohawk");
    expect(r.config.outfit.top).toBe("techwear");
    expect(r.config.outfit.bottom).toBe("cargo");
    expect(r.config.accessories).toEqual(expect.arrayContaining(["cyber-arm"]));
    expect(r.config.neon).toBe("#ec82aa");
  });

  it("describes cyberware for the photo generator", () => {
    const c = parseVesselConfig({ accessories: ["cyber-arm"], neon: "#32dcf0" });
    expect(vesselToPhotoDescriptor(c).distinguishing_marks).toContain("cyan neon cyber arm");
  });

  it("caps pieces at eight", () => {
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];
    expect(toggleAccessory(eight, "cyber-arm")).toEqual(eight);
    expect(toggleAccessory(eight, "a")).toHaveLength(7);
  });
});
