import { describe, expect, it } from "vitest";
import { buildFarSkyline } from "./farSkyline";

const spec = { seed: "far-test", centre: [0, 0] as const, innerHalf: 110, outerHalf: 200 };

describe("buildFarSkyline", () => {
  it("is deterministic", () => {
    expect(buildFarSkyline(spec)).toEqual(buildFarSkyline(spec));
  });

  it("keeps every tower outside the loaded block and inside the skyline square", () => {
    const towers = buildFarSkyline(spec);
    expect(towers.length).toBeGreaterThan(100);
    for (const t of towers) {
      const outside = Math.abs(t.x) - t.w / 2 >= spec.innerHalf + 1 || Math.abs(t.z) - t.d / 2 >= spec.innerHalf + 1;
      expect(outside).toBe(true);
      expect(Math.abs(t.x) + t.w / 2).toBeLessThanOrEqual(spec.outerHalf);
      expect(Math.abs(t.z) + t.d / 2).toBeLessThanOrEqual(spec.outerHalf);
    }
  });

  it("never lets two towers overlap", () => {
    const towers = buildFarSkyline(spec);
    for (let a = 0; a < towers.length; a++)
      for (let b = a + 1; b < towers.length; b++) {
        const p = towers[a], q = towers[b];
        expect(Math.abs(p.x - q.x) >= (p.w + q.w) / 2 || Math.abs(p.z - q.z) >= (p.d + q.d) / 2).toBe(true);
      }
  });

  it("holds the same tower in a cell when the block moves, and builds the ring around the new centre", () => {
    const a = buildFarSkyline(spec);
    const b = buildFarSkyline({ ...spec, centre: [44, 0] });
    const keyOf = (t: object) => JSON.stringify(t);
    const inB = new Set(b.map(keyOf));
    // Towers deep in both rings (outside both blocks) must appear identically in both.
    const shared = a.filter((t) => t.x > 160 && t.x < 190 && Math.abs(t.z) < 150);
    expect(shared.length).toBeGreaterThan(0);
    for (const t of shared) expect(inB.has(keyOf(t))).toBe(true);
    // The ring follows the centre: nothing inside the shifted block, and the two sets differ.
    expect(b.length).toBeGreaterThan(100);
    for (const t of b) expect(Math.abs(t.x - 44) - t.w / 2 >= spec.innerHalf + 1 || Math.abs(t.z) - t.d / 2 >= spec.innerHalf + 1).toBe(true);
    for (const t of b) expect(Math.abs(t.x - 44) + t.w / 2 <= spec.outerHalf && Math.abs(t.z) + t.d / 2 <= spec.outerHalf).toBe(true);
    expect(b.map(keyOf)).not.toEqual(a.map(keyOf));
    // A tower that was outside the old block but is inside the new one is gone.
    const gone = a.filter((t) => Math.abs(t.x - 44) + t.w / 2 < spec.innerHalf && Math.abs(t.z) + t.d / 2 < spec.innerHalf);
    expect(gone.length).toBeGreaterThan(0);
    for (const t of gone) expect(inB.has(keyOf(t))).toBe(false);
  });
});
