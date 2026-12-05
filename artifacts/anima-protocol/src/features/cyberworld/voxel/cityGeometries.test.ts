import { describe, expect, it } from "vitest";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildDistrict, districtArea, districtBounds } from "../districts/districts";
import { buildCityGeometries } from "./VoxelCity";

const theme = { accent: "#fff", gridCell: "#000", gridSection: "#111" };

describe("buildCityGeometries", () => {
  const ds = ([[0, 0], [1, 0], [0, 1]] as const).map(([cx, cz]) => buildDistrict("geo-test", cx, cz));
  const accent = () => "#fff";
  const sets = ds.map((d) => buildCityGeometries(districtArea(d, theme), accent, 0, districtBounds(d)));

  it("builds each family as a non-empty geometry in world space", () => {
    for (const g of sets) {
      expect(g.floor.getAttribute("position").count).toBeGreaterThan(0);
      expect(g.wall.getAttribute("position").count).toBeGreaterThan(0);
    }
  });

  it("concatenates per family without losing a vertex (what StreamedCity draws)", () => {
    for (const k of ["floor", "wall", "top", "solid", "glow"] as const) {
      const parts = sets.map((g) => g[k]).filter((g) => g.getAttribute("position").count > 0);
      const merged = mergeGeometries(parts);
      expect(merged).not.toBeNull();
      expect(merged!.getAttribute("position").count).toBe(parts.reduce((n, g) => n + g.getAttribute("position").count, 0));
    }
  });
});
