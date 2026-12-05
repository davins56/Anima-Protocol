/**
 * Residents in the streamed Neon Sprawl.
 *
 * The world registry holds the Sprawl as one small district (so the minimap,
 * validateWorld and off-screen ticks stay cheap). While the player is in the
 * Sprawl the scene composes the districts around them into a bigger "live"
 * area; journeys then run against that live area, so residents can walk to
 * plazas and rooftops in any loaded district.
 *
 * Two things follow, both handled here as pure helpers:
 * - Destinations in the Sprawl are limited, when chosen, to the districts
 *   next to the player (a 3×3 block), so they rarely unload mid-trip. If one
 *   does, the resident drops that plan (dropUnloadedPlan) and chooses again.
 * - A resident whose spot is no longer walkable (their district unloaded, or
 *   the player left and only the origin district remains) is taken home.
 *   Nobody can see that, because it only happens away from the player.
 */
import { animaStandPoint, isWalkable } from "../collision";
import { districtOf } from "../districts/districts";
import { SPRAWL_AREA_ID } from "../districts/area";
import type { Area, Vec2, World } from "../layout";
import type { Destination } from "./choose";
import type { Traveller } from "./journeys";

/** Residents only pick Sprawl destinations this many districts (Chebyshev) from the player's district. */
export const SPRAWL_DESTINATION_REACH = 1;
const HOME_CHECK_MS = 6000;

/** The world with the Sprawl's registry area swapped for the live, streamed one. */
export function withLiveArea(world: World, live: Area | null): World {
  if (!live) return world;
  return { ...world, areas: world.areas.map((a) => (a.id === live.id ? live : a)) };
}

/** True when the resident stands in the Sprawl on ground that is not part of it any more. */
export function isStranded(world: World, t: Traveller): boolean {
  if (t.areaId !== SPRAWL_AREA_ID) return false;
  const area = world.areas.find((a) => a.id === SPRAWL_AREA_ID);
  return !!area && !isWalkable(area, t.pos, 0.3);
}

/**
 * An idle resident in the Sprawl with no gate to leave by (the Sprawl Gate
 * district has unloaded) has no way home on foot, so they are taken home.
 */
export function hasNoWayHome(world: World, t: Traveller): boolean {
  if (t.areaId !== SPRAWL_AREA_ID || t.plan || t.mode === "greet") return false;
  const area = world.areas.find((a) => a.id === SPRAWL_AREA_ID);
  return !!area && !area.portals.some((p) => p.to.area === t.homeArea);
}

/**
 * A resident heading for a Sprawl spot that has since unloaded (the player
 * walked on) drops that plan and chooses again, rather than following a stale
 * route and logging an arrival at a place they never reached.
 */
export function dropUnloadedPlan(world: World, t: Traveller, now: number): Traveller {
  const dest = t.plan?.destination;
  if (!dest || dest.areaId !== SPRAWL_AREA_ID || t.areaId !== SPRAWL_AREA_ID) return t;
  const area = world.areas.find((a) => a.id === SPRAWL_AREA_ID);
  if (!area || isWalkable(area, dest.point, 0.3)) return t;
  return { ...t, mode: "activity", resume: "activity", plan: null, route: [], via: null, anchor: t.pos, until: now };
}

/** Put a resident back at their homepage, as if they had walked home while nobody watched. */
export function sendHome(world: World, t: Traveller, now: number): Traveller {
  const home = world.areas.find((a) => a.id === t.homeArea)?.zones.find((z) => z.id === t.homeZoneId);
  if (!home) return t;
  const pos = animaStandPoint(home);
  return { ...t, areaId: t.homeArea, pos, heading: Math.atan2(-pos[0], -pos[1]), mode: "home", resume: "home", route: [], via: null, plan: null, anchor: pos, chain: 0, thought: null, until: now + HOME_CHECK_MS };
}

/**
 * Which destinations a resident may choose right now. Outside the Sprawl
 * everything is allowed. In the live Sprawl, only spots in the 3×3 block
 * around the player, and (for residents arriving from another area) only
 * when the origin district they arrive in is loaded.
 */
export function sprawlAllow(live: Area | null, player: Vec2 | null | undefined, originLoaded: boolean) {
  return (d: Destination, t: Pick<Traveller, "areaId">): boolean => {
    if (d.areaId !== SPRAWL_AREA_ID || !live || !player) return true;
    const [pc, pz] = districtOf(player);
    const [dc, dz] = districtOf(d.point);
    if (Math.max(Math.abs(pc - dc), Math.abs(pz - dz)) > SPRAWL_DESTINATION_REACH) return false;
    return t.areaId === SPRAWL_AREA_ID || originLoaded;
  };
}

/** Whether the live area still holds the Sprawl Gate district (where arrivals from other areas land). */
export const originLoaded = (live: Area | null): boolean => !!live && live.zones.some((z) => z.id.startsWith("d0_0:"));

