/**
 * Companion atlas: a drawn world map built from the companions the user
 * actually talks to. The model (generateAtlas.js) proposes realms (one per
 * universe) and places inside them; everything here is pure: normalising
 * that reply, a deterministic fallback, and the seeded layout that turns
 * realms into islands, coastlines, roads and marker positions.
 */

export const TERRAINS = ["city", "forest", "desert", "ice", "mountain", "ocean", "ruins", "jungle", "plains", "void", "sanctum"] as const;
export type Terrain = (typeof TERRAINS)[number];
export const PLACE_KINDS = ["home", "city", "landmark", "wilds", "sanctum"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export const IMPORTANCE = ["low", "medium", "high", "critical"] as const;
export type Importance = (typeof IMPORTANCE)[number];

export type AtlasCompanion = { id: string; name: string; universe?: string; backstory?: string; isAnima?: boolean };

export type AtlasPlace = {
  name: string;
  description: string;
  kind: PlaceKind;
  importance: Importance;
  /** Companion ids who belong here. */
  companions: string[];
};

export type AtlasRealm = { name: string; universe: string; terrain: Terrain; places: AtlasPlace[] };

export type Atlas = { version: 1; companionIds: string[]; realms: AtlasRealm[]; generatedAt: string; source: "model" | "fallback" };

export const MAX_ATLAS_COMPANIONS = 8;
const MAX_PLACES = 5;

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => {
  const s = clean(v, 30).toLowerCase();
  return (allowed as readonly string[]).includes(s) ? (s as T) : d;
};

/** Model reply → realms, keeping only companions we sent and giving every companion a home. */
export function normalizeAtlasReply(raw: unknown, companions: AtlasCompanion[]): AtlasRealm[] {
  const byName = new Map(companions.map((c) => [c.name.trim().toLowerCase(), c.id]));
  const ids = new Set(companions.map((c) => c.id));
  const resolve = (v: unknown): string | null => {
    const s = clean(v, 80);
    if (ids.has(s)) return s;
    return byName.get(s.toLowerCase()) ?? null;
  };
  const realmsIn = Array.isArray((raw as { realms?: unknown })?.realms) ? (raw as { realms: unknown[] }).realms : [];
  const realms: AtlasRealm[] = [];
  for (const r of realmsIn.slice(0, MAX_ATLAS_COMPANIONS)) {
    const o = (r ?? {}) as Record<string, unknown>;
    const name = clean(o.name, 40);
    if (!name) continue;
    const places: AtlasPlace[] = [];
    for (const p of (Array.isArray(o.places) ? o.places : []).slice(0, MAX_PLACES)) {
      const q = (p ?? {}) as Record<string, unknown>;
      const pname = clean(q.name, 40);
      if (!pname) continue;
      const who = Array.isArray(q.companions) ? q.companions.map(resolve).filter((x): x is string => Boolean(x)) : [];
      places.push({
        name: pname,
        description: clean(q.description, 220),
        kind: pick(q.kind, PLACE_KINDS, "landmark"),
        importance: pick(q.importance, IMPORTANCE, "medium"),
        companions: [...new Set(who)],
      });
    }
    if (!places.length) continue;
    realms.push({ name, universe: clean(o.universe, 60), terrain: pick(o.terrain, TERRAINS, "plains"), places });
  }
  // Anyone the model forgot gets a home of their own.
  const housed = new Set(realms.flatMap((r) => r.places.flatMap((p) => p.companions)));
  const missing = companions.filter((c) => !housed.has(c.id));
  if (missing.length) realms.push(...fallbackRealms(missing));
  return realms;
}

/** Deterministic realms straight from companion data (no model). */
export function fallbackRealms(companions: AtlasCompanion[]): AtlasRealm[] {
  const groups = new Map<string, AtlasCompanion[]>();
  for (const c of companions) {
    const key = c.isAnima ? "Anima Sanctum" : clean(c.universe, 60) || `${c.name}'s Reach`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.entries()].map(([universe, members], i) => ({
    name: universe,
    universe,
    terrain: universe === "Anima Sanctum" ? "sanctum" : TERRAINS[(hash(universe) + i) % 9],
    places: members.map((c) => ({
      name: c.isAnima ? `${c.name}'s Sanctum` : `${c.name}'s Haven`,
      description: clean(c.backstory, 160) || `Where ${c.name} is most at home.`,
      kind: c.isAnima ? "sanctum" : "home",
      importance: "high",
      companions: [c.id],
    })),
  }));
}

// ── layout ──────────────────────────────────────────────────────────────

export const MAP_W = 1000;

export type PlacedPlace = AtlasPlace & { x: number; y: number; realm: number; key: string };
export type PlacedRealm = AtlasRealm & { cx: number; cy: number; r: number; coast: string; color: string; labelY: number };
export type AtlasLayout = { width: number; height: number; realms: PlacedRealm[]; places: PlacedPlace[]; roads: string[]; rifts: string[] };

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TERRAIN_COLORS: Record<Terrain, string> = {
  city: "#38bdf8",
  forest: "#34d399",
  desert: "#fbbf24",
  ice: "#a5f3fc",
  mountain: "#a8a29e",
  ocean: "#60a5fa",
  ruins: "#f97316",
  jungle: "#4ade80",
  plains: "#bef264",
  void: "#c084fc",
  sanctum: "#f0abfc",
};

/** Rows of island cells on the (portrait, phone-first) map. */
const COLS_MAX = 2;
const ROW_H = 640;

export function mapHeight(n: number): number {
  return Math.max(1, Math.ceil(Math.max(1, n) / COLS_MAX)) * ROW_H + 40;
}

/** Island centres: two columns, a short last row centred, jittered so it doesn't look ruled. */
function realmCentres(n: number, rand: () => number): { x: number; y: number; r: number }[] {
  if (n <= 0) return [];
  const cols = Math.min(COLS_MAX, n);
  const rows = Math.ceil(n / cols);
  const cw = MAP_W / cols;
  // Coasts reach ~1.25r across and ~1.05r down; leave room for the realm label.
  const r = Math.min(cw / 2.7, (ROW_H - 70) / 2.25, 300);
  const out: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const offset = ((cols - inRow) * cw) / 2;
    out.push({
      x: offset + ((i % cols) + 0.5) * cw + (rand() - 0.5) * cw * 0.08,
      y: 40 + (row + 0.5) * ROW_H + 18 + (rand() - 0.5) * 30,
      r: r * (0.92 + rand() * 0.08),
    });
  }
  return out;
}

/** Smooth blob coastline (closed SVG path) from a few seeded harmonics. */
export function coastPath(cx: number, cy: number, r: number, rand: () => number, steps = 56): string {
  const h = [1, 2, 3, 5].map((k) => ({ k, amp: (0.11 / k) * (0.5 + rand()), ph: rand() * Math.PI * 2 }));
  const pts: [number, number][] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const f = 1 + h.reduce((s, { k, amp, ph }) => s + amp * Math.sin(k * a + ph), 0);
    pts.push([cx + Math.cos(a) * r * f, cy + Math.sin(a) * r * 0.82 * f]);
  }
  // Catmull-Rom → cubic Béziers for a soft coastline.
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < steps; i++) {
    const p0 = pts[(i - 1 + steps) % steps], p1 = pts[i], p2 = pts[(i + 1) % steps], p3 = pts[(i + 2) % steps];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return `${d} Z`;
}

function curve(a: { x: number; y: number }, b: { x: number; y: number }, bend: number): string {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const nx = -(b.y - a.y), ny = b.x - a.x;
  const len = Math.hypot(nx, ny) || 1;
  return `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${(mx + (nx / len) * bend).toFixed(1)},${(my + (ny / len) * bend).toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
}

/** Same atlas → same map, every time. */
export function layoutAtlas(atlas: Pick<Atlas, "realms" | "companionIds">): AtlasLayout {
  const rand = rng(hash(atlas.realms.map((r) => r.name).join("|") + atlas.companionIds.join(",")));
  const centres = realmCentres(atlas.realms.length, rand);
  const realms: PlacedRealm[] = [];
  const places: PlacedPlace[] = [];
  const roads: string[] = [];
  atlas.realms.forEach((realm, ri) => {
    const c = centres[ri];
    const coast = coastPath(c.x, c.y, c.r, rand);
    realms.push({ ...realm, cx: c.x, cy: c.y, r: c.r, coast, color: TERRAIN_COLORS[realm.terrain], labelY: c.y - c.r * 1.02 - 10 });
    const n = realm.places.length;
    // Labels are wide, so stack places down the island, zig-zagging sideways.
    const mine: PlacedPlace[] = realm.places.map((p, pi) => {
      const t = n === 1 ? 0 : pi / (n - 1) - 0.5;
      const side = n === 1 ? 0 : (pi % 2 ? 1 : -1) * (0.18 + rand() * 0.12);
      return { ...p, x: c.x + side * c.r, y: c.y + t * c.r * 1.25, realm: ri, key: `${ri}:${pi}` };
    });
    for (let i = 1; i < mine.length; i++) roads.push(curve(mine[0], mine[i], (rand() - 0.5) * 30));
    places.push(...mine);
  });
  // Rifts: each realm to its nearest neighbour, so the archipelago reads as one world.
  const rifts: string[] = [];
  const seen = new Set<string>();
  realms.forEach((a, i) => {
    let best = -1, bestD = Infinity;
    realms.forEach((b, j) => {
      const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      if (j !== i && d < bestD) { bestD = d; best = j; }
    });
    const key = [i, best].sort().join("-");
    if (best < 0 || seen.has(key)) return;
    seen.add(key);
    rifts.push(curve({ x: a.cx, y: a.cy }, { x: realms[best].cx, y: realms[best].cy }, 40));
  });
  return { width: MAP_W, height: mapHeight(atlas.realms.length), realms, places, roads, rifts };
}

/**
 * The companions worth mapping: those in the most recently active chats
 * (solo or group), else every companion, capped.
 */
export function companionsForMap(
  companions: AtlasCompanion[],
  sessions: Array<{ character_id?: unknown; group_character_ids?: unknown; updated_date?: unknown; created_date?: unknown }>,
): AtlasCompanion[] {
  const byId = new Map(companions.map((c) => [c.id, c]));
  const order: string[] = [];
  const sorted = [...sessions].sort(
    (a, b) => Date.parse(String(b.updated_date || b.created_date || 0)) - Date.parse(String(a.updated_date || a.created_date || 0)),
  );
  for (const s of sorted) {
    const ids = [s.character_id, ...(Array.isArray(s.group_character_ids) ? s.group_character_ids : [])].map((x) => String(x ?? ""));
    for (const id of ids) if (byId.has(id) && !order.includes(id)) order.push(id);
  }
  const chosen = order.length ? order.map((id) => byId.get(id)!) : companions;
  return chosen.slice(0, MAX_ATLAS_COMPANIONS);
}

/** Stable key of the mapped cast, to know when the map is out of date. */
export function castKey(companions: AtlasCompanion[]): string {
  return companions.map((c) => c.id).sort().join(",");
}
