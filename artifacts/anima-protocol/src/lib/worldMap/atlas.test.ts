import { describe, expect, it } from "vitest";
import {
  castKey,
  companionsForMap,
  fallbackRealms,
  layoutAtlas,
  MAP_W,
  normalizeAtlasReply,
  type AtlasCompanion,
} from "./atlas";

const korra: AtlasCompanion = { id: "c1", name: "Korra", universe: "Avatar: The Legend of Korra" };
const tony: AtlasCompanion = { id: "c2", name: "Tony Stark", universe: "Marvel" };
const mira: AtlasCompanion = { id: "a1", name: "Mira", isAnima: true };

describe("normalizeAtlasReply", () => {
  it("keeps valid realms, resolves companions by name and drops unknown ones", () => {
    const realms = normalizeAtlasReply(
      {
        realms: [
          {
            name: "Republic City",
            universe: "Avatar",
            terrain: "CITY",
            places: [
              { name: "Air Temple Island", description: "Home.", kind: "home", importance: "critical", companions: ["korra", "Zuko"] },
              { name: "", kind: "city" },
            ],
          },
          { name: "No places", places: [] },
        ],
      },
      [korra, tony, mira],
    );
    expect(realms[0]).toMatchObject({ name: "Republic City", terrain: "city" });
    expect(realms[0].places).toHaveLength(1);
    expect(realms[0].places[0].companions).toEqual(["c1"]);
    // Tony and Mira were left out by the model: they still get homes.
    const housed = realms.flatMap((r) => r.places.flatMap((p) => p.companions));
    expect(housed.sort()).toEqual(["a1", "c1", "c2"]);
  });

  it("falls back to one realm per universe, Animas together", () => {
    const realms = fallbackRealms([korra, tony, mira, { id: "a2", name: "Aelyndra", isAnima: true }]);
    expect(realms.map((r) => r.name)).toEqual(["Avatar: The Legend of Korra", "Marvel", "Anima Sanctum"]);
    expect(realms[2].places.map((p) => p.kind)).toEqual(["sanctum", "sanctum"]);
  });
});

describe("layoutAtlas", () => {
  const atlas = { realms: fallbackRealms([korra, tony, mira]), companionIds: ["c1", "c2", "a1"] };

  it("is deterministic and keeps every place on the map", () => {
    const a = layoutAtlas(atlas);
    const b = layoutAtlas(atlas);
    expect(a).toEqual(b);
    expect(a.places).toHaveLength(3);
    for (const p of a.places) {
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(MAP_W);
      expect(p.y).toBeGreaterThan(0);
      expect(p.y).toBeLessThan(a.height);
    }
    expect(a.realms.every((r) => r.coast.startsWith("M") && r.coast.endsWith("Z"))).toBe(true);
    expect(a.rifts.length).toBeGreaterThan(0);
  });

  it("connects places inside a realm with roads", () => {
    const one = layoutAtlas({
      companionIds: ["c1"],
      realms: [
        {
          name: "Republic City",
          universe: "Avatar",
          terrain: "city",
          places: ["A", "B", "C"].map((name) => ({ name, description: "", kind: "landmark" as const, importance: "medium" as const, companions: [] })),
        },
      ],
    });
    expect(one.roads).toHaveLength(2);
  });
});

describe("companionsForMap", () => {
  it("orders by the most recent chats, group casts included", () => {
    const sessions = [
      { character_id: "c2", updated_date: "2026-12-01" },
      { character_id: "x", group_character_ids: ["a1", "c1"], updated_date: "2026-12-04" },
    ];
    expect(companionsForMap([korra, tony, mira], sessions).map((c) => c.id)).toEqual(["a1", "c1", "c2"]);
    expect(companionsForMap([korra, tony], []).map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(castKey([tony, korra])).toBe("c1,c2");
  });
});
