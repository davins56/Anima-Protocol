# Streamed districts (the Neon Sprawl)

The Sprawl is the first part of the Cyberworld that loads in pieces as you walk.
This note explains how it works and where to change things. Code lives in
`artifacts/anima-protocol/src/features/cyberworld/districts/`.

To try it, open `/cyberworld?area=sprawl`, or walk through the "Neon Sprawl" gate in the Central Plaza.

## The idea in one paragraph

A district is built from its grid coordinates and a seed string alone (the origin district also gets the portal home, which is passed in).
A district is built from its grid coordinates and a seed string alone.
Nothing about it is stored, so the game can build any district again at any time, and it always comes out the same.
The scene keeps the 5×5 block of districts around the player (`LOAD_RADIUS = 2`), fewer near the edge of the world.
When you walk into a new district, it builds the new row or column and drops the ones far behind.

## The files

| File | What it does |
| --- | --- |
| `districts.ts` | Pure data: `buildDistrict`, `composeSprawl`, `recentre`. No React, no three.js. |
| `area.ts` | The Sprawl as a world area: id, seed, the portal back to the plaza. |
| `useStreamedArea.ts` | React hook used by the scene. It watches the player and swaps districts in and out. |
| `districts.test.ts` | Tests: same seed gives the same district, gates line up, every plaza can be reached. |

## How one district is built (`buildDistrict`)

1. Names, the plaza, blocks and props draw from one random generator seeded from `seed|district|cx|cz`, in order.
   Colours use their own hash, `seed|color|cx|cz`, and gate offsets use the shared-border hash described below.
   Keeping these inputs stable is why a district never changes between visits, and why changing one stream (say, adding a prop) doesn't reshuffle the others.
2. **Plaza.** A rectangle near the middle, nudged a few units off-centre so the grid doesn't look like a grid.
3. **Blocks.** One to three smaller rooftops in the corners, each joined to the plaza by a walkway (a `DataPath`).
4. **Gates.** One small platform per side, `GATE_INSET` units in from the border. Gates are left out at the edge of the world (`WORLD_RADIUS`).
5. **Decor.** A billboard with the district's name and two market props.
6. The origin district `(0, 0)` is the **Sprawl Gate**. It also gets the portal back to the plaza, placed by `clearSpot` at the point farthest from every walkway.

## Why neighbours line up (`edgeOffset`)

Two neighbouring districts must put their gates at the same point along their shared border, or the bridge between them would be crooked.
Each district builds itself without looking at its neighbour, so they can't ask each other.
Instead both compute the offset from a hash of the *border*, not of the district.
`edgeOffset` turns "my east side" and "my neighbour's west side" into the same key, so both get the same number.

## Joining districts together (`composeSprawl`)

`composeSprawl` takes the loaded districts and merges them into one ordinary `Area`: all their zones, paths, decor and portals.
It then adds a **bridge** path across every border where both districts are loaded.
Collision (`isWalkable`), route finding (`planRoute`), the minimap and the walkway renderer all work on any `Area`, so none of them needed changing.

## Streaming as you walk (`recentre` + `useStreamedArea`)

Each frame, the hook calls `recentre(centre, playerPosition)`.
It returns the same centre until you are `RECENTRE_SLACK` (4) units past the current district's border.
Only then does React state change, and the scene re-renders with the new 5×5 block.
The slack stops the world reloading every step when you walk along a border.

Built districts are kept in a small cache, so moving one district east only builds 5 new ones.
Each district's geometry is built once and cached by `StreamedCity` (see the known limits below), so the 20 districts that didn't change are not re-meshed.
All `VoxelCity`s share one set of textures and materials, and the walkways of the whole loaded block are merged into two meshes (`StreamedWalkways` in `CyberworldScene.tsx`; the flowing pulses are left out there).

## Things to try

- **Change the look.** Edit `NAME_A` / `NAME_B` for new names, or the plaza and block sizes in `buildDistrict`.
  Run `pnpm --filter @workspace/anima-protocol exec vitest run src/features/cyberworld/districts` afterwards.
  The "rooftops inside their own square" test tells you if something grew too big.
- **New seed, new city.** Change `SPRAWL_SEED` in `area.ts`.
- **A special district.** `buildDistrict` already treats `(0, 0)` differently. Try a park district at `(2, -1)` with one big disc zone and a `spot` decor that the player can visit (residents can visit the spot when its decor has `journey` tags; see `AreaDecor` in `layout.ts`).
- **Bigger world.** Raise `WORLD_RADIUS`. Keep `LOAD_RADIUS` at 2 unless the stats overlay (backquote key) shows spare frame time.

## Known limits (next steps)

- Residents can visit the Sprawl from their home area or another area, but only choose Sprawl destinations in the 3×3 districts around the player (see the section on residents below). Nobody lives there.
- Data nodes for scanning (the Explore loop) are spawned from the registry area, so they only appear in the Sprawl Gate district.
- Beyond the far skyline (90 units past the loaded block) the world is empty haze. The skyline is decoration, you cannot walk to it, and near the edge of the world it also fills where districts would be.
- Draw calls are merged: `StreamedCity` (in `voxel/VoxelCity.tsx`) builds each district's five geometries once (`buildCityGeometries`), caches them by district key, and concatenates the cached pieces whenever the loaded set changes. The whole block is five city draw calls plus the walkways, however many districts are loaded. The cost moved to the moment a row of districts changes: the new districts are meshed once, then each family is concatenated with the cached pieces. Districts that were already loaded are not re-meshed.
- Building a new row happens in one frame. If the stats overlay shows a hitch when crossing a border, spread the work over a few frames.

## Residents in the streamed districts

Journeys (`journey/`) run against a `World`, whose registry Sprawl is only the Sprawl Gate district. `journey/streamed.ts` (pure) lets them use the streamed one:

- `useJourneys` takes a `liveArea` ref. While the player is in the Sprawl it holds the composed live area, and each tick runs against `withLiveArea(world, live)`, so `destinationsFor` finds plazas and rooftops in every loaded district and `planRoute` walks them over the bridges.
- `sprawlAllow` limits Sprawl destinations to the districts within one of the player's when they are chosen, so they rarely unload mid-trip. If one does, `dropUnloadedPlan` drops the plan and the resident chooses again. A resident arriving from another area lands in the Sprawl Gate district, so those trips are only allowed while that district is loaded.
- `hasNoWayHome`: an idle resident in the Sprawl while the Sprawl Gate district is unloaded has no gate to leave by, so they go home too.
- `isStranded` / `sendHome`: a resident standing on ground that is not part of the live area any more (their district unloaded, or the player left and only the origin district remains) is put back at their homepage. This only happens away from the player.

Things to try: change `SPRAWL_DESTINATION_REACH` for a wider or tighter range, or give the Sprawl districts journey tags (`Zone.journey`, see `layout.ts`) so rooftops serve different needs.

## Far skyline

`farSkyline.ts` (pure) and `FarSkyline.tsx`, both in `artifacts/anima-protocol/src/features/cyberworld/voxel/`, fill the ring of space past the loaded block with towers; the second one draws it in three draw calls.

- Towers live on a world-fixed grid of 10-unit cells. Cell (i, j) always holds the same tower, built from `seed|far|i|j`, so the horizon never shuffles as you walk.
- Only the ring outside the loaded block is kept. When the block moves one district the ring is rebuilt around the new centre (about 650 towers, a few thousand quads).
- Signs on the towers face the loaded block's centre, so they stay on the side you can see.
- Height depends on distance from the world's centre, not from the player, so a tower keeps its height when the block moves.
- For streamed areas the fog ends at 210 instead of 130 (`STREAMED_FOG_FAR`), otherwise the far towers would fade out completely.

Things to try: change `FAR_SKYLINE_DEPTH` in `CyberworldScene.tsx`, the 0.4 skip chance in `buildFarSkyline` for a denser or sparser horizon, or `HEIGHT_FROM` / `HEIGHT_SPAN` for taller edges.
