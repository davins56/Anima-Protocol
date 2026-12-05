/**
 * Builds and stores the companion atlas (one `WorldAtlas` entity per user).
 * The model invents realms and places for the companions the user chats
 * with; if it is unavailable the atlas falls back to one realm per universe.
 */
import { animaClient } from "@/api/animaClient";
import {
  castKey,
  companionsForMap,
  fallbackRealms,
  normalizeAtlasReply,
  IMPORTANCE,
  PLACE_KINDS,
  TERRAINS,
} from "./atlas";

const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Everyone the map could show, plus the chats that decide who it shows. */
export async function loadAtlasCast() {
  const [characters, animas, sessions] = await Promise.all([
    animaClient.entities.Character.list("-updated_date", 200).catch(() => []),
    animaClient.entities.Anima.list().catch(() => []),
    animaClient.entities.ChatSession.list("-updated_date", 100).catch(() => []),
  ]);
  const all = [
    ...(animas || []).map((a) => ({
      id: String(a.id),
      name: text(a.name, 60) || "Anima",
      universe: "",
      backstory: text(a.backstory || a.personality || a.essence, 300),
      isAnima: true,
      avatar: a.avatar_url || a.image_url || "",
    })),
    ...(characters || []).map((c) => ({
      id: String(c.id),
      name: text(c.name, 60) || "Companion",
      universe: text(c.universe, 60),
      backstory: text(c.backstory || c.personality || c.description, 300),
      isAnima: false,
      avatar: c.avatar_url || c.image_url || "",
    })),
  ].filter((c) => c.id && c.id !== "undefined");
  // Newest chat per companion, for "Talk to …" links on the map.
  const latest = new Map();
  for (const s of [...(sessions || [])].sort((a, b) => Date.parse(b.updated_date || b.created_date || 0) - Date.parse(a.updated_date || a.created_date || 0))) {
    for (const id of [s.character_id, ...(Array.isArray(s.group_character_ids) ? s.group_character_ids : [])]) {
      if (id && !latest.has(String(id))) latest.set(String(id), s.id);
    }
  }
  const cast = companionsForMap(all, sessions || []).map((c) => ({ ...c, sessionId: latest.get(c.id) || null }));
  return { cast, sessions: sessions || [] };
}

function atlasPrompt(cast) {
  const lines = cast
    .map(
      (c) =>
        `- ${c.name}${c.isAnima ? " (the user's personal Anima, a digital being)" : ""}` +
        `${c.universe ? ` — universe: ${c.universe}` : ""}${c.backstory ? ` — ${c.backstory}` : ""}`,
    )
    .join("\n");
  return `You are the cartographer of a shared multiverse where these companions live:
${lines}

Draw a world map for them. Group companions from the same universe into one realm; companions from different universes get different realms. A companion from a known franchise lives in a realm and places true to that franchise (real canon place names). An original companion gets a realm invented from their backstory. Personal Animas share a realm called "Anima Sanctum" unless their backstory clearly places them elsewhere.

For each realm give 2 to 4 places. Every companion must be listed in exactly one place marked kind "home"; other places are landmarks, cities or wilds from that world.

Return JSON:
{"realms":[{"name":"realm name","universe":"universe or setting","terrain":"one of ${TERRAINS.join("|")}","places":[{"name":"place name","description":"one vivid sentence under 25 words","kind":"one of ${PLACE_KINDS.join("|")}","importance":"one of ${IMPORTANCE.join("|")}","companions":["exact companion names who live here"]}]}]}`;
}

const SCHEMA = {
  type: "object",
  properties: {
    realms: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          universe: { type: "string" },
          terrain: { type: "string" },
          places: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                description: { type: "string" },
                kind: { type: "string" },
                importance: { type: "string" },
                companions: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
    },
  },
};

export async function loadSavedAtlas() {
  const rows = await animaClient.entities.WorldAtlas.list("-updated_date", 1).catch(() => []);
  const row = rows?.[0];
  return row && Array.isArray(row.realms) && row.realms.length ? row : null;
}

/** Generate (model, else fallback) and save. Returns the stored atlas. */
export async function generateAtlas(cast, previous) {
  let realms = null;
  let source = "model";
  try {
    const reply = await animaClient.integrations.Core.InvokeLLM({
      prompt: atlasPrompt(cast),
      response_json_schema: SCHEMA,
      max_tokens: 1400,
    });
    realms = normalizeAtlasReply(reply, cast);
  } catch (err) {
    console.warn("[atlas] model unavailable, drawing from companion data", err);
  }
  if (!realms || !realms.length) {
    realms = fallbackRealms(cast);
    source = "fallback";
  }
  const record = {
    version: 1,
    companionIds: cast.map((c) => c.id),
    cast_key: castKey(cast),
    realms,
    source,
    generatedAt: new Date().toISOString(),
  };
  if (previous?.id) return animaClient.entities.WorldAtlas.update(previous.id, record);
  return animaClient.entities.WorldAtlas.create(record);
}
