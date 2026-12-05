import { describe, expect, it } from "vitest";
import { inZone, isWalkable, planRoute, zoneContaining } from "../collision";
import { buildVoxelArea, roofZone, SETBACK_REACH } from "../voxel/voxel";
import { buildSprawlArea, SPRAWL_HOME_PORTAL, SPRAWL_SEED } from "./area";
import {
  buildDistrict,
  composeSprawl,
  DISTRICT_SIZE,
  districtArea,
  districtCentre,
  districtOf,
  districtsAround,
  edgeOffset,
  recentre,
  RECENTRE_SLACK,
  WORLD_RADIUS,
  type District,
} from "./districts";

const SEED = "test-seed";
const base = { id: "sprawl", label: "Sprawl", theme: { accent: "#fff", gridCell: "#000", gridSection: "#111" }, spawn: [0, 0] as const, stream: { seed: SEED, radius: 2 } };

/** Every cell of a district's rooftops (zones grown by the roof band) stays inside its own square. */
function roofInside(d: District): boolean {
  const [ox, oz] = districtCentre(d.cx, d.cz);
  const half = DISTRICT_SIZE / 2;
  return d.zones.every((z) => {
    const r = roofZone(z);
    const [hx, hz] = r.size ? [r.size[0] / 2, r.size[1] / 2] : [r.radius, r.radius];
    // Plus the setback tier under each rim.
    return Math.abs(r.center[0] - ox) + hx + SETBACK_REACH <= half && Math.abs(r.center[1] - oz) + hz + SETBACK_REACH <= half;
  });
}

describe("districts", () => {
  it("are the same every time they are built", () => {
    expect(buildDistrict(SEED, 3, -2)).toEqual(buildDistrict(SEED, 3, -2));
    expect(buildDistrict(SEED, 3, -2)).not.toEqual(buildDistrict("other", 3, -2));
  });

  it("agree with each neighbour on where the shared border's gates meet", () => {
    for (let cx = -3; cx <= 3; cx++) {
      for (let cz = -3; cz <= 3; cz++) {
        expect(edgeOffset(SEED, cx, cz, "east")).toBe(edgeOffset(SEED, cx + 1, cz, "west"));
        expect(edgeOffset(SEED, cx, cz, "south")).toBe(edgeOffset(SEED, cx, cz + 1, "north"));
      }
    }
  });

  it("keep their rooftops inside their own square, so neighbours never overlap", () => {
    for (let cx = -WORLD_RADIUS; cx <= WORLD_RADIUS; cx++) {
      for (let cz = -WORLD_RADIUS; cz <= WORLD_RADIUS; cz++) expect(roofInside(buildDistrict(SEED, cx, cz))).toBe(true);
    }
  });

  it("leave out gates at the edge of the world", () => {
    const corner = buildDistrict(SEED, WORLD_RADIUS, WORLD_RADIUS);
    expect(Object.keys(corner.gates).sort()).toEqual(["north", "west"]);
    expect(Object.keys(buildDistrict(SEED, 0, 0).gates).sort()).toEqual(["east", "north", "south", "west"]);
  });

  it("load a square around the centre, nearest first, clipped to the world", () => {
    const around = districtsAround([0, 0], 2);
    expect(around).toHaveLength(25);
    expect(around[0]).toEqual([0, 0]);
    expect(districtsAround([WORLD_RADIUS, 0], 1)).toHaveLength(6);
  });
});

describe("composeSprawl", () => {
  const area = composeSprawl(base, [1, -1]);

  it("bridges every border where both districts are loaded", () => {
    // 5×5 block: 4 bridges per row × 5 rows, both directions.
    expect(area.paths.filter((p) => p.id.startsWith("bridge:"))).toHaveLength(40);
  });

  it("lets you walk from the centre plaza to every loaded plaza", () => {
    const start = area.districts[0].zones[0].center;
    for (const d of area.districts) {
      const goal = d.zones[0].center;
      const route = planRoute(area, start, goal);
      expect(route.length, d.key).toBeGreaterThan(0);
      // Every leg's midpoint is on the network (legs are straight, zones and bridges convex).
      let at = start;
      for (const w of route) {
        expect(isWalkable(area, [(at[0] + w[0]) / 2, (at[1] + w[1]) / 2], 0), `${d.key} leg`).toBe(true);
        at = w;
      }
    }
  });

  it("keeps rooftop props off the bridge approaches", () => {
    const d = buildDistrict(SEED, 0, 0);
    const a = districtArea(d, base.theme);
    expect(a.corridors).toHaveLength(4);
    const vox = buildVoxelArea(a);
    for (const c of a.corridors!) {
      // Nothing solid within a cell of the first stretch of the bridge leaving the gate.
      const t = 3 / Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]);
      const p: [number, number] = [c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t];
      expect(vox.solids.some((b) => Math.abs(b.p[0] - p[0]) < 0.5 && Math.abs(b.p[2] - p[1]) < 0.5)).toBe(false);
    }
  });

  it("reuses districts from the cache instead of rebuilding them", () => {
    const cache = new Map<string, District>();
    const a = composeSprawl(base, [0, 0], undefined, cache);
    const b = composeSprawl(base, [1, 0], undefined, cache);
    expect(b.districts.find((d) => d.key === "0,0")).toBe(a.districts.find((d) => d.key === "0,0"));
  });
});

describe("recentre", () => {
  it("keeps the centre until you are a little past the border", () => {
    const edge = DISTRICT_SIZE / 2;
    expect(recentre([0, 0], [edge + RECENTRE_SLACK - 0.1, 0])).toEqual([0, 0]);
    expect(recentre([0, 0], [edge + RECENTRE_SLACK + 0.1, 0])).toEqual([1, 0]);
    expect(districtOf([-DISTRICT_SIZE, 2 * DISTRICT_SIZE])).toEqual([-1, 2]);
  });
});

describe("Neon Sprawl area", () => {
  it("holds only the Sprawl Gate in the registry, with a walkable spawn and a clear portal", () => {
    const area = buildSprawlArea();
    expect(area.stream).toEqual({ seed: SPRAWL_SEED, radius: 2 });
    expect(new Set(area.zones.map((z) => z.id.split(":")[0]))).toEqual(new Set(["d0_0"]));
    expect(isWalkable(area, area.spawn)).toBe(true);
    const [portal] = area.portals;
    expect(portal.id).toBe(SPRAWL_HOME_PORTAL.id);
    expect(zoneContaining(area, portal.position)?.id).toBe("d0_0:plaza");
    expect(inZone(area.zones[0], area.spawn)).toBe(true);
  });

  it("puts the same Sprawl Gate in the streamed view", () => {
    const streamed = composeSprawl({ ...buildSprawlArea(), stream: { seed: SPRAWL_SEED, radius: 2 } }, [0, 0], SPRAWL_HOME_PORTAL);
    expect(streamed.portals).toEqual(buildSprawlArea().portals);
  });
});
