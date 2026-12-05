/**
 * Hair and outfit of the realistic (MakeHuman) vessel.
 *
 * The base GLBs (scripts/vessel-humans) carry several hair meshes, one per
 * MakeHuman hair asset, all at rest on the same skeleton. `applyHumanStyle`
 * shows the one that matches `config.hair.style` and recolours the clothes
 * to `config.outfit`. Styles no asset matches well (bun, mohawk) are
 * finished by procedural pieces in components/vessel/HumanCyberware.
 */
import * as THREE from "three";
import type { VesselConfig } from "../vesselConfig";
import type { HumanParts } from "./humanFace";

type HairStyle = VesselConfig["hair"]["style"];

/** MakeHuman hair asset names that ship in the base GLBs. */
export const HUMAN_HAIR_ASSETS = ["long01", "bob01", "short03", "braid01", "ponytail01", "afro01", "short02", "short04"] as const;

export type HairPlan = {
  /** Hair asset to show, or null for none (bald scalp under a procedural crest). */
  asset: string | null;
  /** Procedural add-on drawn on the Head bone by HumanCyberware. */
  addon: "bun" | "mohawk" | null;
};

/** Which asset (and add-on) each `HAIR_STYLES` value maps to. */
export const HAIR_PLANS: Record<HairStyle, HairPlan> = {
  long: { asset: "long01", addon: null },
  bob: { asset: "bob01", addon: null },
  pixie: { asset: "short03", addon: null },
  braid: { asset: "braid01", addon: null },
  ponytail: { asset: "ponytail01", addon: null },
  wild: { asset: "afro01", addon: null },
  bun: { asset: "short04", addon: "bun" },
  undercut: { asset: "short02", addon: null },
  mohawk: { asset: null, addon: "mohawk" },
};

export function hairPlan(style: string | undefined): HairPlan {
  return HAIR_PLANS[style as HairStyle] ?? HAIR_PLANS.long;
}

const HAIR_ASSET = /(long0\d|short0\d|bob0\d|braid0\d|ponytail0\d|afro0\d)$/i;

/** The MakeHuman hair asset a mesh name refers to ("Human.long01" / three's "Humanlong01" → "long01"). */
export function hairAssetOf(name: string): string | null {
  const m = HAIR_ASSET.exec(name);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Which of the GLB's hair meshes to show. `names` are the hair mesh names in
 * the GLB. A GLB that lacks the planned asset (an older single-hair base)
 * keeps its own hair, except for the mohawk which shaves everything.
 */
export function chooseHair(names: readonly string[], style: string | undefined): boolean[] {
  const plan = hairPlan(style);
  if (!plan.asset) return names.map(() => false);
  const hit = names.findIndex((n) => hairAssetOf(n) === plan.asset);
  if (hit < 0) return names.map(() => true);
  return names.map((_, i) => i === hit);
}

// ---------------------------------------------------------------------------
// Outfit colour
// ---------------------------------------------------------------------------

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const toSrgb8 = (v: number) => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

/** Hue (0..1) and saturation of a linear RGB colour. */
export function hueSat(r: number, g: number, b: number): [number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const d = mx - mn;
  if (mx <= 0 || d <= 0) return [0, 0];
  let h: number;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h /= 6;
  if (h < 0) h += 1;
  return [h, d / mx];
}

const hueDistance = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

/**
 * Recolour one texel (linear RGB in, linear RGB out): keeps its brightness
 * relative to the garment's reference brightness (`ref`), takes `target`.
 * Texels of a clearly different, saturated hue than the garment (logos,
 * piping) take `accent` instead.
 */
export function recolorTexel(
  rgb: readonly [number, number, number],
  ref: number,
  garmentHue: number,
  target: THREE.Color,
  accent: THREE.Color,
): [number, number, number] {
  const [r, g, b] = rgb;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Soft-compress the detail so a dark target doesn't turn into flat black.
  const k = Math.min(2.2, Math.pow(lum / Math.max(1e-4, ref), 0.7));
  const [h, s] = hueSat(r, g, b);
  const odd = s > 0.35 && lum > 0.02 && hueDistance(h, garmentHue) > 0.12 ? Math.min(1, (s - 0.35) / 0.2) : 0;
  const c = odd > 0 ? target.clone().lerp(accent, odd) : target;
  return [c.r * k, c.g * k, c.b * k];
}

/** Union-find over the index buffer: connected pieces of a mesh (vertex → component id). */
export function meshIslands(index: ArrayLike<number> | null, count: number): Int32Array {
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const tri = index ? index.length : count;
  for (let i = 0; i < tri; i += 3) {
    const a = find(index ? index[i] : i), b = find(index ? index[i + 1] : i + 1), c = find(index ? index[i + 2] : i + 2);
    parent[b] = a;
    parent[c] = a;
  }
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) out[i] = find(i);
  return out;
}

type Drawable = CanvasImageSource & { width: number; height: number };

/**
 * The garment texture recoloured: pieces of the mesh above `waistY` (rest
 * pose, metres) take `top`, the rest `bottom`; off-hue details take `accent`.
 */
function recolorGarment(
  mesh: THREE.Mesh,
  image: Drawable,
  waistY: number,
  top: THREE.Color,
  bottom: THREE.Color,
  accent: THREE.Color,
): THREE.CanvasTexture | null {
  if (typeof document === "undefined" || !image.width || !image.height) return null;
  const geo = mesh.geometry;
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute | undefined;
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!uv || !pos) return null;
  const size = Math.min(1024, image.width);
  const hSize = Math.round((size * image.height) / image.width);
  const c = document.createElement("canvas");
  c.width = size;
  c.height = hSize;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, size, hSize);
  const img = ctx.getImageData(0, 0, size, hSize);
  const d = img.data;

  // Upper / lower garment by mesh island (shirt and trousers are separate pieces).
  const bind = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh).bindMatrix : mesh.matrixWorld;
  const v = new THREE.Vector3();
  const index = geo.getIndex();
  const island = meshIslands(index ? (index.array as ArrayLike<number>) : null, pos.count);
  const sumY = new Map<number, [number, number]>();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(bind);
    const s = sumY.get(island[i]) ?? [0, 0];
    s[0] += v.y;
    s[1]++;
    sumY.set(island[i], s);
  }
  const upper = new Set<number>();
  for (const [k, [y, n]] of sumY) if (y / n > waistY) upper.add(k);
  const mask = document.createElement("canvas");
  mask.width = size;
  mask.height = hSize;
  const mctx = mask.getContext("2d", { willReadFrequently: true });
  if (!mctx) return null;
  mctx.fillStyle = "#000";
  mctx.fillRect(0, 0, size, hSize);
  mctx.fillStyle = mctx.strokeStyle = "#fff";
  mctx.lineWidth = 2;
  const triCount = index ? index.count : pos.count;
  for (let t = 0; t < triCount; t += 3) {
    const a = index ? index.getX(t) : t;
    if (!upper.has(island[a])) continue;
    const b = index ? index.getX(t + 1) : t + 1, cc = index ? index.getX(t + 2) : t + 2;
    mctx.beginPath();
    mctx.moveTo(uv.getX(a) * size, uv.getY(a) * hSize);
    mctx.lineTo(uv.getX(b) * size, uv.getY(b) * hSize);
    mctx.lineTo(uv.getX(cc) * size, uv.getY(cc) * hSize);
    mctx.closePath();
    mctx.fill();
    mctx.stroke();
  }
  const m = mctx.getImageData(0, 0, size, hSize).data;

  // Reference brightness and hue per garment (median of a pixel sample).
  const lums: number[][] = [[], []];
  const hues: number[][] = [[], []];
  for (let i = 0; i < d.length; i += 4 * 7) {
    if (d[i + 3] < 128) continue;
    const r = toLinear(d[i]), g = toLinear(d[i + 1]), b = toLinear(d[i + 2]);
    const k = m[i] > 127 ? 0 : 1;
    lums[k].push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const [h, s] = hueSat(r, g, b);
    if (s > 0.2) hues[k].push(h);
  }
  const median = (a: number[], fallback: number) => {
    if (!a.length) return fallback;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const ref = [median(lums[0], 0.2), median(lums[1], 0.2)];
  const hue = [median(hues[0], 0.6), median(hues[1], 0.6)];
  const targets = [top, bottom];
  for (let i = 0; i < d.length; i += 4) {
    const k = m[i] > 127 ? 0 : 1;
    const out = recolorTexel([toLinear(d[i]), toLinear(d[i + 1]), toLinear(d[i + 2])], ref[k], hue[k], targets[k], accent);
    d[i] = toSrgb8(out[0]);
    d[i + 1] = toSrgb8(out[1]);
    d[i + 2] = toSrgb8(out[2]);
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Linear colours of the outfit pieces. */
export function outfitColors(config: VesselConfig): { top: THREE.Color; bottom: THREE.Color; accent: THREE.Color; shoes: THREE.Color } {
  const top = new THREE.Color(config.outfit.color);
  const accent = new THREE.Color(config.outfit.accent);
  // One-piece looks keep a single colour; separates get a slightly deeper bottom.
  const onePiece = ["robe", "dress", "bodysuit"].includes(config.outfit.top) || config.outfit.bottom === "gown";
  const bottom = onePiece ? top.clone() : top.clone().multiplyScalar(0.72);
  const shoes = accent.clone().lerp(new THREE.Color(0.012, 0.012, 0.014), 0.85);
  return { top, bottom, accent, shoes };
}

const isMesh = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true;

function standard(m: THREE.Mesh): THREE.MeshStandardMaterial | null {
  const mat = Array.isArray(m.material) ? m.material[0] : m.material;
  return mat instanceof THREE.MeshStandardMaterial ? mat : null;
}

export type HumanStyle = {
  /** Hair asset shown (null: none). */
  hair: string | null;
  dispose: () => void;
};

/**
 * Show the hair for `config.hair.style` and recolour the clothes to
 * `config.outfit`. Call on a fresh clone right after `humanParts(root)` and
 * before `deformToFit` / the hair tint: `parts.hair` is narrowed to the shown
 * mesh, so later steps skip the hidden ones. Materials and textures made here
 * are released by `dispose`.
 */
export function applyHumanStyle(root: THREE.Object3D, parts: HumanParts, config: VesselConfig): HumanStyle {
  const owned: { dispose: () => void }[] = [];

  // Hair: one mesh visible.
  const show = chooseHair(parts.hair.map((m) => m.name), config.hair.style);
  const kept: THREE.Mesh[] = [];
  parts.hair.forEach((m, i) => {
    m.visible = show[i];
    if (show[i]) kept.push(m);
  });
  parts.hair.splice(0, parts.hair.length, ...kept);
  const hair = kept.length ? hairAssetOf(kept[0].name) ?? kept[0].name : null;

  // Clothes: recoloured textures (own materials, the GLB cache is untouched).
  root.updateMatrixWorld(true);
  const hips = root.getObjectByName("Hips"), spine = root.getObjectByName("Spine");
  const wp = new THREE.Vector3();
  const waistY = hips && spine ? (hips.getWorldPosition(wp).y + spine.getWorldPosition(new THREE.Vector3()).y) / 2 : 0.95;
  const col = outfitColors(config);
  // An untouched default outfit keeps the base garments' own colours.
  const o = config.outfit;
  const isDefault = o.top === "robe" && o.bottom === "skirt" && o.color.toLowerCase() === "#f1f5f9" && o.accent.toLowerCase() === "#d4af37";
  for (const m of isDefault ? [] : parts.clothes) {
    const mat = standard(m);
    const image = mat?.map?.image as Drawable | undefined;
    if (!mat) continue;
    const shoes = /shoe|boot/i.test(m.name);
    const next = mat.clone();
    owned.push(next);
    m.material = next;
    let tex: THREE.CanvasTexture | null = null;
    if (image) {
      try {
        tex = shoes
          ? recolorGarment(m, image, Infinity, col.shoes, col.shoes, col.accent)
          : recolorGarment(m, image, waistY, col.top, col.bottom, col.accent);
      } catch (e) {
        console.warn("[vessel] outfit recolour failed", e);
      }
    }
    if (tex) {
      owned.push(tex);
      next.map = tex;
    } else {
      next.color.copy(shoes ? col.shoes : col.top);
    }
    next.roughness = config.outfit.top === "techwear" || config.outfit.bottom === "cargo" ? 0.62 : next.roughness;
  }

  return { hair, dispose: () => owned.forEach((o) => o.dispose()) };
}

/** Names of the hair meshes in a vessel root (for tests and the coordinator's debug UI). */
export function hairMeshNames(root: THREE.Object3D): string[] {
  const out: string[] = [];
  root.traverse((o) => {
    if (isMesh(o) && hairAssetOf(o.name)) out.push(o.name);
  });
  return out;
}
