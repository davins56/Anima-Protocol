/**
 * Draws the far skyline (see ./farSkyline): three merged meshes, reusing the
 * city's shared facade materials so it costs three draw calls.
 */
import { useEffect, useMemo } from "react";
import type { SkylineTower } from "./voxel";
import { mergeBoxes, skylineGlows, STREET_Y, useSharedCityMaterials } from "./VoxelCity";

const TOP = "#241D48";

export function FarSkyline({ towers, facing }: { towers: readonly SkylineTower[]; /** World point the signs face: the loaded block's centre. */ facing: readonly [number, number] }) {
  const { wallMat, plainMat, glowMat } = useSharedCityMaterials();
  const geo = useMemo(
    () => ({
      wall: mergeBoxes(towers.map((t) => ({ p: [t.x, (t.top + STREET_Y) / 2, t.z], s: [t.w, t.top - STREET_Y, t.d], faces: ["px", "nx", "pz", "nz"] }))),
      top: mergeBoxes(towers.map((t) => ({ p: [t.x, t.top, t.z], s: [t.w, 0, t.d], faces: ["py"], color: TOP }))),
      glow: mergeBoxes(skylineGlows(towers, facing)),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- depend on the coordinates, not the tuple identity
    [towers, facing[0], facing[1]],
  );
  useEffect(
    () => () => {
      geo.wall.dispose();
      geo.top.dispose();
      geo.glow.dispose();
    },
    [geo],
  );
  return (
    <group>
      <mesh geometry={geo.wall} material={wallMat} />
      <mesh geometry={geo.top} material={plainMat} />
      <mesh geometry={geo.glow} material={glowMat} />
    </group>
  );
}
