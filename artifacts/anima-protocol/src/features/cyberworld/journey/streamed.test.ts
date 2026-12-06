import { describe, expect, it } from "vitest";
import { buildWorld } from "../areas";
import { composeSprawl, districtCentre, LOAD_RADIUS } from "../districts/districts";
import { SPRAWL_AREA_ID, SPRAWL_HOME_PORTAL, SPRAWL_SEED } from "../districts/area";
import { isWalkable } from "../collision";
import { MOCK_ANIMAS } from "../mockAnimas";
import { initTraveller, tickTraveller, type Traveller } from "./journeys";
import { dropUnloadedPlan, hasNoWayHome, isStranded, originLoaded, sendHome, sprawlAllow, withLiveArea } from "./streamed";
import { destinationsFor } from "./choose";
import type { Area } from "../layout";

const world = buildWorld(MOCK_ANIMAS);
const registry = world.areas.find((a) => a.id === SPRAWL_AREA_ID)!;
const T0 = Date.UTC(2026, 10, 13, 20, 0, 0);

function live(cx: number, cz: number): Area {
  const { districts, ...area } = composeSprawl({ ...registry, stream: { seed: SPRAWL_SEED, radius: LOAD_RADIUS } }, [cx, cz], SPRAWL_HOME_PORTAL);
  void districts;
  return area;
}

function resident(): Traveller {
  return initTraveller(world, MOCK_ANIMAS[2], "2026-11-13", T0)!;
}

describe("residents in the streamed Sprawl", () => {
  it("swaps the live area in for the registry one, and leaves the world alone without one", () => {
    const l = live(3, 0);
    const w = withLiveArea(world, l);
    expect(w.areas.find((a) => a.id === SPRAWL_AREA_ID)).toBe(l);
    expect(withLiveArea(world, null)).toBe(world);
  });

  it("finds a resident standing on ground that has unloaded, and sends them home", () => {
    const far = live(5, 0);
    const [fx, fz] = districtCentre(5, 0);
    const lost = { ...resident(), areaId: SPRAWL_AREA_ID, pos: [fx, fz] as [number, number], mode: "activity" as const };
    // On the origin-district registry area that spot does not exist.
    expect(isStranded(world, lost)).toBe(true);
    // Once their district is loaded it does.
    expect(isStranded(withLiveArea(world, far), lost)).toBe(false);
    const home = sendHome(world, lost, T0);
    expect(home.areaId).toBe(lost.homeArea);
    expect(home.mode).toBe("home");
    expect(home.plan).toBeNull();
    expect(isStranded(world, home)).toBe(false);
  });

  it("offers destinations in loaded districts, and keeps them near the player", () => {
    const l = live(0, 0);
    const w = withLiveArea(world, l);
    const t = resident();
    const all = destinationsFor(w.areas, t).filter((d) => d.areaId === SPRAWL_AREA_ID);
    const registryOnly = destinationsFor(world.areas, t).filter((d) => d.areaId === SPRAWL_AREA_ID);
    expect(all.length).toBeGreaterThan(registryOnly.length * 5);
    const allow = sprawlAllow(l, [0, 0], originLoaded(l));
    const allowed = all.filter((d) => allow(d, { areaId: SPRAWL_AREA_ID }));
    expect(allowed.length).toBeGreaterThan(registryOnly.length);
    expect(allowed.length).toBeLessThan(all.length);
    for (const d of allowed) expect(Math.max(Math.abs(d.point[0]), Math.abs(d.point[1]))).toBeLessThanOrEqual(44 * 1.5 + 0.5);
  });

  it("does not let a resident from another area pick the Sprawl while the origin district is unloaded", () => {
    const l = live(5, 0);
    expect(originLoaded(l)).toBe(false);
    const [px, pz] = districtCentre(5, 0);
    const allow = sprawlAllow(l, [px, pz], originLoaded(l));
    const dests = destinationsFor(withLiveArea(world, l).areas, resident()).filter((d) => d.areaId === SPRAWL_AREA_ID);
    expect(dests.some((d) => allow(d, { areaId: "hub" }))).toBe(false);
    expect(dests.some((d) => allow(d, { areaId: SPRAWL_AREA_ID }))).toBe(true);
  });

  it("a resident in the Sprawl walks to a plaza in a neighbouring district over the bridge", () => {
    const l = live(0, 0);
    const w = withLiveArea(world, l);
    let t: Traveller = { ...resident(), areaId: SPRAWL_AREA_ID, pos: registry.spawn as [number, number], mode: "home", resume: "home", until: 0, motives: { rest: 0, curiosity: 1, social: 0, creativity: 1 } };
    // Only Sprawl spots, so the test follows the walk rather than a trip to another area.
    const sprawlOnly = sprawlAllow(l, [0, 0], true);
    const allow = (d: Parameters<typeof sprawlOnly>[0], who: Parameters<typeof sprawlOnly>[1]) => d.areaId === SPRAWL_AREA_ID && sprawlOnly(d, who);
    const seen = new Set<string>();
    let now = T0;
    for (let i = 0; i < 6000; i++) {
      now += 250;
      t = tickTraveller(w, t, { now, dt: 0.25, playerArea: "elsewhere", playerPos: [0, 0], allow }).t;
      // Whatever they do, they stay on ground that exists.
      if (t.areaId === SPRAWL_AREA_ID) {
        expect(isWalkable(l, t.pos, 0.3)).toBe(true);
        seen.add(`${Math.round(t.pos[0] / 44)},${Math.round(t.pos[1] / 44)}`);
      }
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("drops a plan whose Sprawl destination has unloaded, and keeps one that is still loaded", () => {
    const l0 = live(0, 0);
    const t = resident();
    const dest = destinationsFor(withLiveArea(world, l0).areas, t).find((d) => d.id.startsWith("d1_0:"))!;
    const walking = { ...t, areaId: SPRAWL_AREA_ID, pos: registry.spawn as [number, number], mode: "travel" as const, resume: "travel" as const, route: [dest.point], plan: { destination: dest, activity: "x", reason: "y", motive: "curiosity" as const, score: 1, topic: null } };
    expect(dropUnloadedPlan(withLiveArea(world, l0), walking, T0)).toBe(walking);
    // The player has walked far east: district 1,0 is no longer part of the live area.
    const dropped = dropUnloadedPlan(withLiveArea(world, live(5, 0)), walking, T0);
    expect(dropped.plan).toBeNull();
    expect(dropped.route).toEqual([]);
    expect(dropped.mode).toBe("activity");
  });

  it("takes an idle resident home when the Sprawl Gate district has unloaded, but not one with a plan", () => {
    const far = withLiveArea(world, live(5, 0));
    const [fx, fz] = districtCentre(5, 0);
    const idle = { ...resident(), areaId: SPRAWL_AREA_ID, pos: [fx, fz] as [number, number], mode: "home" as const };
    expect(hasNoWayHome(far, idle)).toBe(true);
    expect(hasNoWayHome(withLiveArea(world, live(0, 0)), { ...idle, pos: registry.spawn as [number, number] })).toBe(false);
    expect(hasNoWayHome(far, { ...idle, plan: {} as never })).toBe(false);
  });
});
