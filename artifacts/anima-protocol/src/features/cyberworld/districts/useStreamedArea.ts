/**
 * Streams the Neon Sprawl around the player inside the R3F scene.
 *
 * Each frame it asks recentre() whether the player has walked far enough
 * into another district; only then does React state change, and the scene
 * re-renders with the districts around the new centre. Districts already
 * built are reused from a cache (so only the new row or column is built),
 * and districts far behind are dropped from the cache to bound memory.
 *
 * Areas without a `stream` pass straight through, so the scene can call this
 * for every area.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import type { Area, Portal, Vec2 } from "../layout";
import { composeSprawl, districtOf, recentre, type District, type DistrictCoord } from "./districts";

export type StreamedArea = { live: Area; districts: District[] | null; /** District the loaded block is centred on. */ centre: DistrictCoord | null };

export function useStreamedArea(area: Area, spawn: Vec2, pos: MutableRefObject<Vec2>, onChange?: (live: Area) => void): StreamedArea {
  const [centre, setCentre] = useState<DistrictCoord>(() => districtOf(spawn));
  const centreRef = useRef(centre);
  const cache = useRef(new Map<string, District>());

  // The scene remounts per area visit, so the first centre (the spawn's district) is all the reset needed.
  useFrame(() => {
    if (!area.stream) return;
    const next = recentre(centreRef.current, pos.current);
    if (next[0] === centreRef.current[0] && next[1] === centreRef.current[1]) return;
    centreRef.current = next;
    setCentre(next);
  });

  const result = useMemo<StreamedArea>(() => {
    // Plain areas pass through untouched.
    if (!area.stream) return { live: area, districts: null, centre: null };
    // The registry area carries the home portal; districts place it themselves.
    const home: Omit<Portal, "position" | "radius"> | undefined = area.portals[0] && { id: area.portals[0].id, label: area.portals[0].label, color: area.portals[0].color, to: area.portals[0].to };
    const keep = area.stream.radius + 1;
    for (const d of cache.current.values()) {
      if (Math.max(Math.abs(d.cx - centre[0]), Math.abs(d.cz - centre[1])) > keep) cache.current.delete(d.key);
    }
    const { districts, ...live } = composeSprawl({ ...area, stream: area.stream }, centre, home, cache.current);
    return { live, districts, centre };
  }, [area, centre]);

  const notify = useRef(onChange);
  notify.current = onChange;
  useEffect(() => {
    if (result.districts) notify.current?.(result.live);
  }, [result]);

  return result;
}
