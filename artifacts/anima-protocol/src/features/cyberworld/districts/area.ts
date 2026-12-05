/**
 * The Neon Sprawl as a world area. The Area kept in the world registry is
 * only the Sprawl Gate district (so journeys, the minimap and validateWorld
 * see a small, fixed area); the scene streams the rest in around the player
 * with composeSprawl (see ./districts and ./useStreamedArea).
 */
import { HUB_AREA_ID, type Area, type Portal } from "../layout";
import { buildDistrict, composeSprawl, LOAD_RADIUS } from "./districts";

export const SPRAWL_AREA_ID = "sprawl";
export const SPRAWL_GATE_ID = "sprawl:to-hub";
export const HUB_SPRAWL_GATE_ID = "hub:to-sprawl";
/** Changing the seed redraws the whole Sprawl. */
export const SPRAWL_SEED = "neon-sprawl-v1";

export const SPRAWL_HOME_PORTAL: Omit<Portal, "position" | "radius"> = {
  id: SPRAWL_GATE_ID,
  label: "Central Plaza",
  color: "#00EAFF",
  to: { area: HUB_AREA_ID, portal: HUB_SPRAWL_GATE_ID },
};

/** Registry entry: the Sprawl Gate only, with the stream spec the scene expands. */
export function buildSprawlArea(): Area {
  const gate = buildDistrict(SPRAWL_SEED, 0, 0, SPRAWL_HOME_PORTAL);
  const plaza = gate.zones[0];
  const base = {
    id: SPRAWL_AREA_ID,
    label: "Neon Sprawl",
    theme: { accent: "#00EAFF", gridCell: "#10243f", gridSection: "#1d4ed8" },
    spawn: plaza.center,
    stream: { seed: SPRAWL_SEED, radius: LOAD_RADIUS },
  };
  // Radius 0: just the origin district. The scene loads LOAD_RADIUS around the player.
  const area: Area & { districts?: unknown } = composeSprawl({ ...base, stream: { ...base.stream, radius: 0 } }, [0, 0], SPRAWL_HOME_PORTAL);
  delete area.districts;
  return { ...area, stream: base.stream };
}
