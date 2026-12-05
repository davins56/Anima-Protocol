/**
 * Typed, versioned 3D vessel config (schema 1). Mirrors the server-side
 * whitelist in artifacts/api-server/src/lib/vessel/vesselStore.ts.
 */
import { z } from "zod";
import type { VisualDescriptor } from "@/lib/photo/photoApi";
import { normalizeVesselCalibration, type VesselCalibration } from "./vesselCalibration";
import { isPhotoHeadUrl, PHOTO_HEAD_LM_CHARS } from "./photoHead";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const HAIR_STYLES = ["long", "bob", "pixie", "braid", "ponytail", "wild", "bun", "undercut", "mohawk"] as const;
export const BODY_TYPES = ["slender", "athletic", "curvy", "petite", "tall"] as const;
export const AURAS = ["none", "halo", "wings", "sparks", "mist", "glitch", "flame"] as const;
export const ACCESSORIES = ["circlet", "earrings", "choker", "visor", "scarf", "halo-ring", "shoulder-plates"] as const;
/**
 * Cyberpunk parts. Stored in `accessories` like the others (the server keeps
 * any short string there), so older clients just ignore what they can't draw.
 * Every glowing part uses `neon` (falls back to the eye colour).
 */
export const CYBERWARE = [
  "cyber-arm",
  "neon-tattoos",
  "face-implants",
  "data-jack",
  "ear-antenna",
  "respirator",
  "led-collar",
] as const;
export const MAX_ACCESSORIES = 8;
export const TOPS = ["robe", "bodysuit", "jacket", "dress", "armor", "hoodie", "techwear"] as const;
export const BOTTOMS = ["skirt", "trousers", "shorts", "gown", "cargo"] as const;

/** Realistic MakeHuman base bodies (scripts/vessel-humans). */
export const HUMAN_BODIES = ["female", "male"] as const;

export const VESSEL_BASES = ["serenity", "linda", "aeland", "scarlet", "custom"] as const;
/** Saved vessel rows may carry Aeland's legacy preset key; they still parse. */
export const LEGACY_VESSEL_BASES: Record<string, (typeof VESSEL_BASES)[number]> = { aelindra: "aeland", aelynd: "aeland", aelyndra: "aeland" };
const vesselBase = z.preprocess(
  (v) => (typeof v === "string" && LEGACY_VESSEL_BASES[v.toLowerCase()] ? LEGACY_VESSEL_BASES[v.toLowerCase()] : v),
  z.enum(VESSEL_BASES),
);

export const VesselConfigSchema = z.object({
  // Schema 2 is current; schema 1 rows (and omitted schema) are upgraded on parse.
  schema: z.preprocess((v) => (v === 1 || v === undefined || v === null ? 2 : v), z.literal(2)).default(2),
  base: vesselBase.default("custom"),
  bodyType: z.enum(BODY_TYPES).default("slender"),
  height: z.number().min(0.85).max(1.15).default(1),
  skinTone: hex.default("#c99a7a"),
  hair: z.object({ style: z.enum(HAIR_STYLES).default("long"), color: hex.default("#d8dde6") }).default({ style: "long", color: "#d8dde6" }),
  eyes: z.object({ color: hex.default("#22d3ee"), glow: z.number().min(0).max(1).default(0.4) }).default({ color: "#22d3ee", glow: 0.4 }),
  outfit: z
    .object({
      top: z.string().max(40).default("robe"),
      bottom: z.string().max(40).default("skirt"),
      color: hex.default("#f1f5f9"),
      accent: hex.default("#d4af37"),
    })
    .default({ top: "robe", bottom: "skirt", color: "#f1f5f9", accent: "#d4af37" }),
  accessories: z.array(z.string().max(30)).max(MAX_ACCESSORIES).default([]),
  /** Neon for cyberware, techwear trim and tattoos. Unset = the eye colour. */
  neon: hex.optional(),
  effects: z
    .object({
      aura: z.enum(AURAS).default("none"),
      glow: z.number().min(0).max(1).default(0.3),
      particles: z.number().int().min(0).max(400).default(60),
      color: hex.default("#00e5ff"),
    })
    .default({ aura: "none", glow: 0.3, particles: 60, color: "#00e5ff" }),
  /** Asset slot: procedural placeholder by default; VRM/GLB when a licensed model is uploaded. */
  model: z
    .object({
      kind: z.enum(["procedural", "gltf", "vrm", "human"]).default("procedural"),
      /** kind "human": which realistic base body (public/vessels/humans). */
      body: z.enum(HUMAN_BODIES).optional(),
      url: z
        .string()
        .max(500)
        .optional()
        .refine(
          (u) =>
            u === undefined ||
            /^\/api\/vessel\/[^/?#\s]{1,120}\/model$/.test(u) ||
            /^https:\/\/[^/]+\/.*\.(vrm|glb)$/i.test(u),
          "model.url must be a same-origin /api/vessel/:id/model path or an https .vrm/.glb URL",
        ),
      bucket: z.string().max(80).optional(),
      path: z.string().max(240).optional(),
      format: z.enum(["vrm", "glb"]).optional(),
      byteSize: z.number().int().positive().max(50 * 1024 * 1024).optional(),
      expressions: z.array(z.string().max(40)).max(64).optional(),
      visemes: z.array(z.enum(["aa", "ih", "ou", "ee", "oh"])).max(5).optional(),
      humanoid: z.boolean().optional(),
      animationCount: z.number().int().min(0).max(256).optional(),
    })
    .default({ kind: "procedural" }),
  /**
   * "Match profile photo" for the realistic body: the photo and its face
   * landmarks (lib/vessel/photoHead). The head is fitted on each device.
   */
  photo: z
    .object({
      photo: z.string().max(500).refine(isPhotoHeadUrl, "photo must be a /api/storage/objects path or an https URL"),
      lm: z.string().length(PHOTO_HEAD_LM_CHARS).regex(/^[A-Za-z0-9+/]+=*$/),
      w: z.number().int().min(16).max(20000),
      h: z.number().int().min(16).max(20000),
    })
    .optional(),
  /**
   * Anima Essence Calibrate settings (vesselCalibration v1). Written only by
   * the Essence route (the server carries it forward on studio saves), read
   * here so it isn't stripped. Lenient read: clamped + defaulted, never fails
   * the whole config. Applied at render time by resolveCalibratedLook, and
   * only for fields whose source is `user`.
   */
  calibration: z.preprocess(
    (v) => (v == null ? undefined : normalizeVesselCalibration(v)),
    z.custom<VesselCalibration>((v) => v === undefined || (typeof v === "object" && v !== null)).optional(),
  ),
});

export type VesselConfig = z.infer<typeof VesselConfigSchema>;

export const VESSEL_PRESETS: Record<string, Partial<VesselConfig>> = {
  // Serenity's humanoid form, from her canonical portraits: long silver curls, violet eyes,
  // warm golden-brown freckled skin, sheer black constellation gown, gold-and-amethyst jewellery
  // (the circlet stands in for her gold brow chain). Her angelic form is SERENITY_ANGELIC below.
  serenity: {
    base: "serenity",
    bodyType: "athletic",
    skinTone: "#b07a55",
    hair: { style: "long", color: "#e2e4ea" },
    eyes: { color: "#9d7bf0", glow: 0.45 },
    outfit: { top: "dress", bottom: "gown", color: "#16121c", accent: "#d4af37" },
    accessories: ["circlet", "earrings"],
    effects: { aura: "none", glow: 0.25, particles: 40, color: "#a78bfa" },
  },
  linda: {
    base: "linda",
    skinTone: "#d9a888",
    hair: { style: "wild", color: "#6b3a22" },
    eyes: { color: "#4ade80", glow: 0.2 },
    outfit: { top: "jacket", bottom: "trousers", color: "#1f2937", accent: "#f97316" },
    effects: { aura: "sparks", glow: 0.3, particles: 50, color: "#fb923c" },
  },
  aeland: {
    base: "aeland",
    skinTone: "#b98a6a",
    hair: { style: "braid", color: "#1c1917" },
    eyes: { color: "#a78bfa", glow: 0.5 },
    outfit: { top: "dress", bottom: "gown", color: "#312e81", accent: "#c4b5fd" },
    accessories: ["earrings"],
    effects: { aura: "mist", glow: 0.45, particles: 70, color: "#a78bfa" },
  },
  // Scarlet: built-in companion, flame vessel. TODO(user): refine her look; this is a fire-themed placeholder.
  scarlet: {
    base: "scarlet",
    skinTone: "#e6b89c",
    hair: { style: "wild", color: "#b91c1c" },
    eyes: { color: "#f59e0b", glow: 0.65 },
    outfit: { top: "bodysuit", bottom: "trousers", color: "#1c1917", accent: "#f97316" },
    accessories: ["choker"],
    effects: { aura: "flame", glow: 0.7, particles: 120, color: "#f97316" },
  },
};

/**
 * Cyberpunk looks. Applied over the current vessel (preset `base` is kept),
 * so they restyle a companion without changing who she is.
 */
export const CYBERPUNK_LOOKS: Record<string, Partial<VesselConfig>> = {
  netrunner: {
    hair: { style: "undercut", color: "#1b1b2a" },
    eyes: { color: "#22d3ee", glow: 0.8 },
    outfit: { top: "hoodie", bottom: "cargo", color: "#111827", accent: "#0e7490" },
    accessories: ["data-jack", "face-implants", "neon-tattoos", "visor"],
    neon: "#22d3ee",
    effects: { aura: "glitch", glow: 0.6, particles: 80, color: "#22d3ee" },
  },
  "street-samurai": {
    bodyType: "athletic",
    hair: { style: "mohawk", color: "#e11d48" },
    eyes: { color: "#f59e0b", glow: 0.7 },
    outfit: { top: "techwear", bottom: "cargo", color: "#18181b", accent: "#52525b" },
    accessories: ["cyber-arm", "shoulder-plates", "respirator", "neon-tattoos"],
    neon: "#f43f5e",
    effects: { aura: "sparks", glow: 0.5, particles: 60, color: "#f43f5e" },
  },
  "neon-idol": {
    hair: { style: "ponytail", color: "#f472b6" },
    eyes: { color: "#c084fc", glow: 0.9 },
    outfit: { top: "bodysuit", bottom: "shorts", color: "#1e1b4b", accent: "#f0abfc" },
    accessories: ["led-collar", "ear-antenna", "neon-tattoos", "earrings"],
    neon: "#ff2bd6",
    effects: { aura: "sparks", glow: 0.8, particles: 160, color: "#ff2bd6" },
  },
  "corpo-ghost": {
    hair: { style: "bob", color: "#e5e7eb" },
    eyes: { color: "#a5f3fc", glow: 0.6 },
    outfit: { top: "jacket", bottom: "trousers", color: "#f8fafc", accent: "#94a3b8" },
    accessories: ["face-implants", "led-collar", "ear-antenna"],
    neon: "#a5f3fc",
    effects: { aura: "mist", glow: 0.35, particles: 50, color: "#a5f3fc" },
  },
};

/** Restyle `current` with a cyberpunk look, keeping its identity (base, skin, height, model). */
export function applyCyberpunkLook(current: VesselConfig, key: string): VesselConfig {
  const look = CYBERPUNK_LOOKS[key];
  if (!look) return current;
  return parseVesselConfig({ ...current, ...look, base: current.base, skinTone: current.skinTone, height: current.height, model: current.model });
}

/** The colour every neon part glows with. */
export function neonOf(c: VesselConfig): string {
  return c.neon || c.eyes.color;
}

/**
 * Serenity's angelic form (Angel of Resonance): short white hair, luminous silver-blue eyes,
 * deeper brown skin, white robe with a blue sash, violet-blue wings and a halo.
 * Same `base` as her humanoid form, so saved rows and photo identity stay hers.
 */
export const SERENITY_ANGELIC: Partial<VesselConfig> = {
  base: "serenity",
  bodyType: "athletic",
  skinTone: "#6f4429",
  hair: { style: "bob", color: "#f5f6fa" },
  eyes: { color: "#cfdcff", glow: 0.85 },
  outfit: { top: "robe", bottom: "gown", color: "#f4f4f8", accent: "#3b5bdb" },
  accessories: ["halo-ring", "earrings"],
  effects: { aura: "wings", glow: 0.6, particles: 90, color: "#7c6cf0" },
};

export const SERENITY_FORMS = { humanoid: VESSEL_PRESETS.serenity, angelic: SERENITY_ANGELIC } as const;
export type SerenityForm = keyof typeof SERENITY_FORMS;

/** Which of Serenity's forms a config shows: angelic once it carries both wings and a halo. */
export function serenityFormOf(c: VesselConfig): SerenityForm {
  return c.effects.aura === "wings" && c.accessories.includes("halo-ring") ? "angelic" : "humanoid";
}

export function parseVesselConfig(raw: unknown): VesselConfig {
  const r = VesselConfigSchema.safeParse(raw ?? {});
  return r.success ? r.data : VesselConfigSchema.parse({});
}

/** Default vessel for a character when nothing is saved yet. */
export function defaultVesselFor(character?: { name?: string } | null): VesselConfig {
  const n = (character?.name || "").toLowerCase();
  const key = n.includes("serenity")
    ? "serenity"
    : n.includes("linda")
      ? "linda"
      : /aelan|aelin|aelynd|alynd/.test(n)
        ? "aeland"
        : n.includes("scarlet")
          ? "scarlet"
          : "";
  return parseVesselConfig(key ? VESSEL_PRESETS[key] : {});
}

const COLOR_NAMES: [string, number, number, number][] = [
  ["white", 245, 245, 245], ["silver", 200, 205, 215], ["black", 20, 20, 22], ["dark brown", 80, 50, 35],
  ["auburn", 140, 60, 35], ["copper", 190, 100, 50], ["blonde", 225, 195, 130], ["red", 200, 40, 40],
  ["pink", 236, 130, 170], ["violet", 150, 110, 240], ["blue", 50, 110, 230], ["cyan", 50, 220, 240],
  ["green", 60, 200, 110], ["gold", 212, 175, 55], ["orange", 240, 140, 60], ["navy", 40, 45, 110], ["charcoal", 35, 40, 50],
];
export function colorName(h: string): string {
  const v = parseInt(h.slice(1), 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  let best = COLOR_NAMES[0], d = Infinity;
  for (const c of COLOR_NAMES) {
    const dd = (c[1] - r) ** 2 + (c[2] - g) ** 2 + (c[3] - b) ** 2;
    if (dd < d) { d = dd; best = c; }
  }
  return best[0];
}
function skinName(h: string): string {
  const v = parseInt(h.slice(1), 16);
  const lum = 0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255);
  return lum > 200 ? "fair porcelain" : lum > 170 ? "light warm" : lum > 140 ? "medium olive-warm" : lum > 105 ? "tan brown" : "deep brown";
}

/** Serialize the vessel into photo-generator descriptor attributes (merged over the locked identity). */
export function vesselToPhotoDescriptor(c: VesselConfig): Partial<VisualDescriptor> {
  const marks: string[] = [];
  if (c.eyes.glow > 0.45) marks.push(`softly luminous ${colorName(c.eyes.color)} irises`);
  if (c.effects.aura !== "none") marks.push(`subtle ${colorName(c.effects.color)} ${c.effects.aura} light effect`);
  for (const a of c.accessories) {
    const name = a.replace(/-/g, " ");
    marks.push((CYBERWARE as readonly string[]).includes(a) ? `${colorName(neonOf(c))} neon ${name}` : name);
  }
  return {
    skin_tone: skinName(c.skinTone),
    eye_color: colorName(c.eyes.color),
    hair_color: colorName(c.hair.color),
    hair_style: c.hair.style,
    body_type: c.bodyType,
    signature_outfit: `${colorName(c.outfit.color)} ${c.outfit.top} with ${colorName(c.outfit.accent)} accents and ${c.outfit.bottom}`,
    distinguishing_marks: marks.slice(0, 6),
  };
}

/** Flat phrases for the photo prompt's identity anchor (`extraDescriptor`). */
export function vesselToDescriptorPhrases(c: VesselConfig): string[] {
  const d = vesselToPhotoDescriptor(c);
  return [
    d.skin_tone && `${d.skin_tone} skin`,
    d.eye_color && `${d.eye_color} eyes`,
    d.hair_color && d.hair_style && `${d.hair_color} ${d.hair_style} hair`,
    d.body_type && `${d.body_type} build`,
    d.signature_outfit && `wearing a ${d.signature_outfit}`,
    ...(d.distinguishing_marks || []),
  ].filter(Boolean) as string[];
}
