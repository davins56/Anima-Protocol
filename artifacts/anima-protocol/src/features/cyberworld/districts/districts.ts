/**
 * Streamed districts: the base of the open world.
 *
 * The Neon Sprawl is a grid of square districts, DISTRICT_SIZE units on a
 * side. District (cx, cz) covers x in [cx·S − S/2, cx·S + S/2] and the same
 * on z. Each one is built from its coordinates and a seed alone, so any
 * district can be (re)built at any time, in any order, and always comes out
 * the same. That is what makes streaming cheap: nothing is stored, the world
 * near the player is just rebuilt from numbers.
 *
 * How the pieces fit:
 * - buildDistrict(seed, cx, cz): one district as plain data (zones, paths,
 *   decor). A plaza near the middle, a few rooftop blocks, and up to four
 *   gate platforms, one per side, set back from the border.
 * - Neighbouring gates line up because both sides compute the shared edge's
 *   offset from the same hash (edgeOffset), so a bridge path between them is
 *   always straight.
 * - composeSprawl(stream, centre, radius): every district within `radius` of
 *   the centre district, merged into one ordinary Area plus the bridges
 *   between them. Collision, routing and the renderer already understand
 *   Areas, so they need no streaming code of their own.
 * - recentre(centre, p): which district to centre on as the player walks,
 *   with a little slack so walking along a border doesn't reload every step.
 *
 * Everything here is pure (no three.js, no React), so it is fast to test.
 */
import { distanceToSegment } from "../collision";
import { hashString, mulberry32 } from "../explore/rng";
import { HOME_COLORS, PATH_WIDTH, PORTAL_RADIUS, rectZone, type Area, type AreaDecor, type DataPath, type MarketPropKind, type Portal, type StreamSpec, type Vec2, type Zone } from "../layout";

/** Side of one district, in world units. */
export const DISTRICT_SIZE = 44;
/** Districts loaded around the player's district in each direction (2 → a 5×5 block). */
export const LOAD_RADIUS = 2;
/** The Sprawl ends this many districts from the origin; outer gates are left out. */
export const WORLD_RADIUS = 6;
/** Extra distance past a district's border before the stream recentres (stops flicker on borders). */
export const RECENTRE_SLACK = 4;
/** Gate platforms sit this far inside the border, so a district's rooftops never reach into its neighbour. */
export const GATE_INSET = 8;
export const GATE_SIZE = 5;
/** Bridges between districts are a little wider than ordinary walkways. */
export const BRIDGE_WIDTH = PATH_WIDTH * 1.4;

export type DistrictCoord = readonly [cx: number, cz: number];
export type Side = "east" | "west" | "south" | "north";
/** Unit step to the neighbour on each side (+x east, +z south, matching the rest of the world). */
export const SIDE_STEP: Record<Side, DistrictCoord> = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] };
const OPPOSITE: Record<Side, Side> = { east: "west", west: "east", south: "north", north: "south" };
const SIDES = Object.keys(SIDE_STEP) as Side[];

export type District = {
  key: string;
  cx: number;
  cz: number;
  name: string;
  color: string;
  zones: Zone[];
  /** Walkways inside the district (bridges to neighbours are added by composeSprawl). */
  paths: DataPath[];
  decor: AreaDecor[];
  portals: Portal[];
  /** Bridge to each neighbour's gate, whether or not that neighbour is loaded (see districtArea). */
  bridges: { a: Vec2; b: Vec2; width: number }[];
  /** Gate zone id per side; missing at the edge of the world. */
  gates: Partial<Record<Side, string>>;
};

export const districtKey = (cx: number, cz: number) => `${cx},${cz}`;
const prefix = (cx: number, cz: number) => `d${cx}_${cz}`;
const round = (v: number) => Math.round(v * 100) / 100;

/** Centre of a district in world XZ. */
export function districtCentre(cx: number, cz: number): Vec2 {
  return [cx * DISTRICT_SIZE, cz * DISTRICT_SIZE];
}

/** District that contains world point p. */
export function districtOf(p: Vec2): DistrictCoord {
  return [Math.round(p[0] / DISTRICT_SIZE), Math.round(p[1] / DISTRICT_SIZE)];
}

/** True when the district exists (inside the Sprawl's square boundary). */
export function inWorld(cx: number, cz: number): boolean {
  return Math.abs(cx) <= WORLD_RADIUS && Math.abs(cz) <= WORLD_RADIUS;
}

/**
 * Where along a shared border the two gates meet, as an offset from the
 * district's centre line. Keyed on the border itself (the lower-left
 * district plus an axis), so both neighbours get the same number.
 */
export function edgeOffset(seed: string, cx: number, cz: number, side: Side): number {
  const [dx, dz] = SIDE_STEP[side];
  // Normalise to the district on the west/north side of the border.
  const ox = dx < 0 ? cx - 1 : cx;
  const oz = dz < 0 ? cz - 1 : cz;
  const axis = dx !== 0 ? "x" : "z";
  const r = mulberry32(hashString(`${seed}|edge|${axis}|${ox}|${oz}`))();
  return Math.round((r * 2 - 1) * 8);
}

const NAME_A = ["Neon", "Byte", "Static", "Chrome", "Echo", "Pixel", "Lumen", "Cipher", "Ion", "Glitch", "Vapor", "Circuit"] as const;
const NAME_B = ["Row", "Market", "Heights", "Docks", "Arcade", "Yards", "Quarter", "Junction", "Terrace", "Alley", "Commons", "Stacks"] as const;
const PROPS: readonly MarketPropKind[] = ["stall", "kiosk", "terminal", "crates"];

/** Gate platform for one side: set back GATE_INSET from the border, shifted along it by the shared edge offset. */
function gateZone(seed: string, cx: number, cz: number, side: Side, color: string): Zone {
  const [ox, oz] = districtCentre(cx, cz);
  const [dx, dz] = SIDE_STEP[side];
  const reach = DISTRICT_SIZE / 2 - GATE_INSET;
  const off = edgeOffset(seed, cx, cz, side);
  const center: Vec2 = dx !== 0 ? [ox + dx * reach, oz + off] : [ox + off, oz + dz * reach];
  return rectZone({ id: `${prefix(cx, cz)}:gate-${side}`, kind: "site", label: `${side} gate`, center, size: [GATE_SIZE, GATE_SIZE], color });
}

/**
 * One district, deterministic for (seed, cx, cz). The origin district is the
 * Sprawl Gate, with a portal back to the Central Plaza when `homePortal` is given.
 */
export function buildDistrict(seed: string, cx: number, cz: number, homePortal?: Omit<Portal, "position" | "radius">): District {
  const rnd = mulberry32(hashString(`${seed}|district|${cx}|${cz}`));
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const origin = cx === 0 && cz === 0;
  const name = origin ? "Sprawl Gate" : `${pick(NAME_A)} ${pick(NAME_B)}`;
  const color = origin ? "#00EAFF" : HOME_COLORS[hashString(`${seed}|color|${cx}|${cz}`) % HOME_COLORS.length];
  const [ox, oz] = districtCentre(cx, cz);
  const id = prefix(cx, cz);

  // The plaza: the district's heart, nudged off-centre so the grid doesn't read as a grid.
  const plaza = rectZone({
    id: `${id}:plaza`,
    kind: "site",
    label: name,
    center: [round(ox + (rnd() * 2 - 1) * 3), round(oz + (rnd() * 2 - 1) * 3)],
    size: [12 + Math.round(rnd() * 4), 10 + Math.round(rnd() * 4)],
    color,
    journey: { needs: { social: 0.5, curiosity: 0.4 }, topics: ["city", "people", "explore"], activity: `wander ${name}` },
  });
  const zones: Zone[] = [plaza];
  const paths: DataPath[] = [];

  // Rooftop blocks in some of the four corners, each linked to the plaza.
  const corners: Vec2[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const blockCount = 1 + Math.floor(rnd() * 3);
  const start = Math.floor(rnd() * 4);
  for (let i = 0; i < blockCount; i++) {
    const [sx, sz] = corners[(start + i) % 4];
    const block = rectZone({
      id: `${id}:block${i}`,
      kind: "site",
      label: `${name} block`,
      center: [round(ox + sx * (10 + rnd() * 2)), round(oz + sz * (10 + rnd() * 2))],
      size: [6 + Math.round(rnd() * 3), 6 + Math.round(rnd() * 3)],
      color,
    });
    zones.push(block);
    paths.push({ id: `${id}:walk-block${i}`, from: plaza.id, to: block.id, width: PATH_WIDTH, color });
  }

  // Gates: one per side that has a neighbour inside the world.
  const gates: District["gates"] = {};
  const bridges: District["bridges"] = [];
  for (const side of SIDES) {
    const [dx, dz] = SIDE_STEP[side];
    if (!inWorld(cx + dx, cz + dz)) continue;
    const gate = gateZone(seed, cx, cz, side, color);
    zones.push(gate);
    gates[side] = gate.id;
    bridges.push({ a: gate.center, b: gateZone(seed, cx + dx, cz + dz, OPPOSITE[side], color).center, width: BRIDGE_WIDTH });
    paths.push({ id: `${id}:walk-${side}`, from: plaza.id, to: gate.id, width: PATH_WIDTH, color });
  }

  const [px, pz] = plaza.center;
  const [hw, hd] = [plaza.size![0] / 2, plaza.size![1] / 2];
  // From here on `zones` and `paths` are final; decor and the portal fit around them.
  const decor: AreaDecor[] = [
    { kind: "billboard", id: `${id}:title`, text: name.toUpperCase(), position: [px, 3.6, round(pz - hd - 1.2)], color, height: 1.2 },
  ];
  // A couple of market props on the plaza's back corners (clear of the walkways through the middle).
  for (const [i, sx] of [-1, 1].entries()) {
    decor.push({ kind: "prop", id: `${id}:prop${i}`, prop: pick(PROPS), position: [round(px + sx * (hw - 1.4)), 0, round(pz - hd + 1.4)], color, yaw: sx > 0 ? -Math.PI / 2 : Math.PI / 2 });
  }

  const portals: Portal[] = [];
  if (origin && homePortal) portals.push({ ...homePortal, position: clearSpot(plaza, zones, paths), radius: PORTAL_RADIUS });

  return { key: districtKey(cx, cz), cx, cz, name, color, zones, paths, decor, portals, bridges, gates };
}

/**
 * The point on a plaza farthest from every walkway (and at least 1.8 inside
 * its edge), so a portal there is never stepped into by someone walking past.
 */
function clearSpot(plaza: Zone, zones: readonly Zone[], paths: readonly DataPath[]): Vec2 {
  const centre = new Map(zones.map((z) => [z.id, z.center]));
  const [hw, hd] = [plaza.size![0] / 2 - 1.8, plaza.size![1] / 2 - 1.8];
  let best: Vec2 = plaza.center;
  let bestGap = -Infinity;
  for (let x = -hw; x <= hw + 1e-9; x += 0.5) {
    for (let z = -hd; z <= hd + 1e-9; z += 0.5) {
      const p: Vec2 = [round(plaza.center[0] + x), round(plaza.center[1] + z)];
      let gap = Infinity;
      for (const path of paths) {
        const a = centre.get(path.from);
        const b = centre.get(path.to);
        if (a && b) gap = Math.min(gap, distanceToSegment(p, a, b) - path.width / 2);
      }
      if (gap > bestGap + 1e-9) {
        bestGap = gap;
        best = p;
      }
    }
  }
  return best;
}

/** Every district coordinate within `radius` (square) of the centre, nearest first, inside the world. */
export function districtsAround(centre: DistrictCoord, radius: number): DistrictCoord[] {
  const out: DistrictCoord[] = [];
  for (let dz = -radius; dz <= radius; dz++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const cx = centre[0] + dx;
      const cz = centre[1] + dz;
      if (inWorld(cx, cz)) out.push([cx, cz]);
    }
  }
  const d = (c: DistrictCoord) => Math.max(Math.abs(c[0] - centre[0]), Math.abs(c[1] - centre[1]));
  return out.sort((a, b) => d(a) - d(b));
}

/**
 * The loaded part of the Sprawl as one Area: the districts around `centre`
 * plus a bridge across every border where both sides are loaded. `base`
 * supplies the area's id, label, theme, spawn and the home portal.
 */
export function composeSprawl(
  base: Pick<Area, "id" | "label" | "theme" | "spawn"> & { stream: StreamSpec },
  centre: DistrictCoord,
  homePortal?: Omit<Portal, "position" | "radius">,
  cache?: Map<string, District>,
): Area & { stream: StreamSpec; districts: District[] } {
  const { seed, radius } = base.stream;
  const districts = districtsAround(centre, radius).map(([cx, cz]) => {
    const k = districtKey(cx, cz);
    const hit = cache?.get(k);
    if (hit) return hit;
    const d = buildDistrict(seed, cx, cz, homePortal);
    cache?.set(k, d);
    return d;
  });
  const loaded = new Map(districts.map((d) => [d.key, d]));
  const bridges: DataPath[] = [];
  for (const d of districts) {
    // East and south only, so each border gets one bridge.
    for (const side of ["east", "south"] as const) {
      const [dx, dz] = SIDE_STEP[side];
      const n = loaded.get(districtKey(d.cx + dx, d.cz + dz));
      const a = d.gates[side];
      const b = n?.gates[OPPOSITE[side]];
      if (a && b) bridges.push({ id: `bridge:${d.key}:${side}`, from: a, to: b, width: BRIDGE_WIDTH, color: d.color });
    }
  }
  return {
    id: base.id,
    label: base.label,
    kind: "site",
    theme: base.theme,
    spawn: base.spawn,
    stream: base.stream,
    districts,
    zones: districts.flatMap((d) => d.zones),
    paths: [...districts.flatMap((d) => d.paths), ...bridges],
    portals: districts.flatMap((d) => d.portals),
    decor: districts.flatMap((d) => d.decor),
  };
}

/**
 * The district to centre the stream on. Stays on `centre` until the player is
 * RECENTRE_SLACK past its border, then moves to the district they are in.
 */
export function recentre(centre: DistrictCoord, p: Vec2): DistrictCoord {
  const [ox, oz] = districtCentre(centre[0], centre[1]);
  const limit = DISTRICT_SIZE / 2 + RECENTRE_SLACK;
  if (Math.abs(p[0] - ox) <= limit && Math.abs(p[1] - oz) <= limit) return centre;
  return districtOf(p);
}

const districtAreas = new WeakMap<District, Area>();

/**
 * One district as its own small Area, for the renderer: each district gets
 * its own VoxelCity, so walking into a new row only builds that row's
 * geometry. Cached per District object, so React sees the same Area again.
 * The bridges to its neighbours' gates ride along as `corridors`, so rooftop
 * props and parapets stay off the bridge approaches.
 */
export function districtArea(d: District, theme: Area["theme"]): Area {
  let a = districtAreas.get(d);
  if (!a) {
    a = { id: `district:${d.key}`, label: d.name, kind: "site", theme, zones: d.zones, paths: d.paths, portals: d.portals, decor: [], corridors: d.bridges, spawn: d.zones[0].center };
    districtAreas.set(d, a);
  }
  return a;
}

/** A district's square, for clipping the filler towers under its rooftops. */
export function districtBounds(d: District): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const [ox, oz] = districtCentre(d.cx, d.cz);
  const h = DISTRICT_SIZE / 2;
  return { minX: ox - h, maxX: ox + h, minZ: oz - h, maxZ: oz + h };
}
