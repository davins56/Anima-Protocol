/**
 * The far skyline of the streamed Sprawl: towers past the loaded block, so the
 * city does not stop at the last district.
 *
 * Towers sit on a world-fixed grid of cells (cell i,j always holds the same
 * tower, whatever the player does), so walking never makes the horizon
 * shuffle. Only the ring that is currently outside the loaded block is kept;
 * when the block moves one district, the ring is rebuilt around it. A cell's
 * tower comes from a hash of the seed and the cell, nothing is stored.
 *
 * Pure (no three.js, no React) so it is fast to test.
 */
import { hashString, mulberry32 } from "../explore/rng";
import { NEON, type SkylineTower } from "./voxel";

/** World size of one skyline cell. */
export const FAR_CELL = 10;
/** Height ramp: towers start rising this far from the world centre and reach full height HEIGHT_SPAN later. */
const HEIGHT_FROM = 110;
const HEIGHT_SPAN = 160;
const CAPS = [NEON.pink, NEON.cyan, NEON.orange, NEON.violet];

export type FarSkylineSpec = {
  seed: string;
  /** World position of the loaded block's centre. */
  centre: readonly [number, number];
  /** Half the loaded block's side: towers stay outside this square. */
  innerHalf: number;
  /** Half the side of the whole skyline square. */
  outerHalf: number;
};

export function buildFarSkyline({ seed, centre, innerHalf, outerHalf }: FarSkylineSpec): SkylineTower[] {
  const [cx, cz] = centre;
  const i0 = Math.floor((cx - outerHalf) / FAR_CELL);
  const i1 = Math.floor((cx + outerHalf) / FAR_CELL);
  const j0 = Math.floor((cz - outerHalf) / FAR_CELL);
  const j1 = Math.floor((cz + outerHalf) / FAR_CELL);
  const out: SkylineTower[] = [];
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const rnd = mulberry32(hashString(`${seed}|far|${i}|${j}`));
      if (rnd() < 0.4) continue;
      const w = 3 + Math.floor(rnd() * 4);
      const d = 3 + Math.floor(rnd() * 4);
      // Jitter inside the cell, one unit clear of its edges, so neighbours never touch.
      const x = Math.round(i * FAR_CELL + 1 + w / 2 + rnd() * (FAR_CELL - w - 2));
      const z = Math.round(j * FAR_CELL + 1 + d / 2 + rnd() * (FAR_CELL - d - 2));
      const dx = Math.abs(x - cx);
      const dz = Math.abs(z - cz);
      // Whole footprint outside the loaded block (with a unit of margin), and inside the skyline square.
      if (dx - w / 2 < innerHalf + 1 && dz - d / 2 < innerHalf + 1) continue;
      if (dx + w / 2 > outerHalf || dz + d / 2 > outerHalf) continue;
      // Rises with distance from the world's centre (not from the player), so a tower keeps its height as the block moves.
      const k = Math.min(1, Math.max(0, (Math.max(Math.abs(x), Math.abs(z)) - HEIGHT_FROM) / HEIGHT_SPAN));
      const top = Math.round(-8 + k * 46 * (0.45 + rnd() * 0.75));
      out.push({
        x,
        z,
        w,
        d,
        top,
        variant: Math.floor(rnd() * 3),
        cap: rnd() < 0.3 ? CAPS[Math.floor(rnd() * CAPS.length)] : null,
        sign: rnd() < 0.12 ? CAPS[Math.floor(rnd() * CAPS.length)] : null,
      });
    }
  }
  return out;
}
