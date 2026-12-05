import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { HAIR_STYLES } from "../vesselConfig";
import { chooseHair, hairAssetOf, hairPlan, HUMAN_HAIR_ASSETS, meshIslands, outfitColors, recolorTexel } from "./humanStyle";
import { parseVesselConfig } from "../vesselConfig";

const GLB_HAIR = HUMAN_HAIR_ASSETS.map((a) => `Human${a}`);

describe("hair styles", () => {
  it("maps every style to an asset that ships in the base GLBs (or none for the mohawk)", () => {
    for (const style of HAIR_STYLES) {
      const plan = hairPlan(style);
      if (plan.asset) expect(HUMAN_HAIR_ASSETS).toContain(plan.asset);
      else expect(plan.addon).toBe("mohawk");
    }
  });

  it("reads asset names from three's sanitised mesh names", () => {
    expect(hairAssetOf("Humanlong01")).toBe("long01");
    expect(hairAssetOf("Human.ponytail01")).toBe("ponytail01");
    expect(hairAssetOf("Humaneyebrow001")).toBeNull();
  });

  it("shows exactly one hair mesh per style", () => {
    for (const style of HAIR_STYLES) {
      const show = chooseHair(GLB_HAIR, style);
      expect(show.filter(Boolean)).toHaveLength(style === "mohawk" ? 0 : 1);
    }
    expect(chooseHair(GLB_HAIR, "wild")[GLB_HAIR.indexOf("Humanafro01")]).toBe(true);
  });

  it("keeps an older single-hair base's hair when the planned asset is missing", () => {
    expect(chooseHair(["Humanshort02"], "long")).toEqual([true]);
    expect(chooseHair(["Humanshort02"], "mohawk")).toEqual([false]);
  });
});

describe("outfit colour", () => {
  it("keeps texel detail relative to the garment and takes the target colour", () => {
    const target = new THREE.Color(0.2, 0.1, 0.05);
    const accent = new THREE.Color(1, 0, 0);
    const same = recolorTexel([0.1, 0.1, 0.3], 0.12, 0.66, target, accent);
    const brighter = recolorTexel([0.2, 0.2, 0.6], 0.12, 0.66, target, accent);
    expect(same[0] / same[1]).toBeCloseTo(2, 5);
    expect(brighter[0]).toBeGreaterThan(same[0]);
  });

  it("paints off-hue details (logos, piping) with the accent", () => {
    const out = recolorTexel([0.8, 0.2, 0.0], 0.2, 0.62, new THREE.Color(0.1, 0.1, 0.1), new THREE.Color(0, 1, 0));
    expect(out[1]).toBeGreaterThan(out[0]);
  });

  it("separates garments into mesh islands", () => {
    const islands = meshIslands([0, 1, 2, 3, 4, 5, 2, 1, 6], 7);
    expect(islands[0]).toBe(islands[6]);
    expect(islands[3]).not.toBe(islands[0]);
  });

  it("darkens the bottom of separates only", () => {
    const sep = outfitColors(parseVesselConfig({ outfit: { top: "techwear", bottom: "cargo", color: "#808080", accent: "#ff0000" } }));
    expect(sep.bottom.r).toBeLessThan(sep.top.r);
    const one = outfitColors(parseVesselConfig({ outfit: { top: "dress", bottom: "gown", color: "#808080", accent: "#ff0000" } }));
    expect(one.bottom.r).toBeCloseTo(one.top.r);
  });
});
