/**
 * Fit a realistic (MakeHuman) vessel head to a profile photo.
 *
 * The base GLBs carry `animaFace`: where each of MediaPipe's 478 face
 * landmarks sits on the head at rest (scripts/vessel-humans/face-map.mjs ran
 * the same Face Landmarker on a render of the bare head). Given the
 * landmarks of a photo this builds two smooth fields over the head:
 *
 * - shape: a displacement per point (Gaussian RBF), moving the head's
 *   landmarks to the photo face's proportions at the base head's size;
 * - texture: where each head point is in the photo (affine + RBF), plus a
 *   mask that is 1 inside the photo's face oval and fades out before the
 *   hairline / jaw edge, so the photo can be painted onto the face skin.
 *
 * Pure maths (no three.js / DOM): unit tested, and cheap enough per vessel
 * (one 465×465 Cholesky; ~13k vertex evaluations near the face).
 */
import { FACE_OVAL, INNER_LIP_LOOP } from "../photoFit/faceRegions";
import { alignToCanonical, FACE_MESH_VERTICES, landmarksToPixelSpace, type NormalizedLandmark } from "../photoFit/headFit";
import { mulMat3, similarityAlign, smoothstep, type Vec3 } from "../photoFit/math";

export const FACE_MAP_POINTS = 478;

/**
 * Landmark groups that move as one: how open the eyes and mouth are in a
 * photo is expression, not identity, so each eye's lid rings and the inner
 * lips keep their shape and only shift with the face around them.
 */
/** Outer lip line, in order. */
const OUTER_LIP_LOOP = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185] as const;

/** Eye openings (lid contours, in order). */
export const EYE_OPENINGS = [
  [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
] as const;

export const RIGID_FACE_GROUPS: readonly (readonly number[])[] = [
  // Right eye (subject's): lid contour + the ring around it.
  [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 130, 25, 110, 24, 23, 22, 26, 112, 243, 190, 56, 28, 27, 29, 30, 247],
  // Left eye.
  [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466, 359, 255, 339, 254, 253, 252, 256, 341, 463, 414, 286, 258, 257, 259, 260, 467],
  // Inner lips.
  [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
];
export type FaceMap = (Vec3 | null)[];

export type FaceFitOptions = {
  /** 0 = base face, 1 = full photo proportions. */
  strength?: number;
  /** Depth from one photo is weak: scale of the z (front-back) displacement. */
  depth?: number;
  /** Largest move of any one landmark, metres. */
  maxShift?: number;
  /** RBF width, metres. */
  sigma?: number;
  /** Ridge term that keeps the RBF solve stable for dense landmarks. */
  lambda?: number;
};

export type FaceFit = {
  /** Landmark indices used (face mesh points that hit the head). */
  used: number[];
  centers: Float64Array;
  sigma: number;
  /** RBF weights for x, y, z displacement (3 per centre). */
  shape: Float64Array;
  /** Affine head point → photo pixel (2 rows × [x y z 1]) + RBF residual weights (2 per centre). */
  uvAffine: number[];
  uv: Float64Array;
  /** Photo face oval in pixels, and its feather width. */
  oval: [number, number][];
  feather: number;
  /**
   * Openings in the photo that are not skin (eyes, the mouth between the
   * lips: teeth in a smile). Masked out so the base lids and lips show.
   */
  holes: { poly: [number, number][]; feather: number }[];
  /** The photo's mouth opening: filled with lip colour (a smile's teeth would sit on closed lips). */
  mouth: { poly: [number, number][]; feather: number };
  /** Photo pixels on the lips (between the outer and inner lip lines), for the lip colour. */
  lipPoints: [number, number][];
  /** Iris centres and radii in photo pixels (when the 478-point model found them). */
  irises: { x: number; y: number; r: number }[];
  image: { w: number; h: number };
  /** Head-space bounds the fields act inside (centres ± 3σ). */
  bounds: { min: Vec3; max: Vec3 };
  /** Largest landmark move applied, metres (for diagnostics / tests). */
  maxMove: number;
};

/** Read the GLB's `animaFace` extras (three.js puts them on scene.userData). */
export function readFaceMap(userData: unknown): FaceMap | null {
  const face = (userData as { animaFace?: { version?: number; points?: unknown } } | null)?.animaFace;
  if (!face || face.version !== 1 || !Array.isArray(face.points) || face.points.length !== FACE_MAP_POINTS) return null;
  return face.points.map((p) =>
    Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v)) ? (p as Vec3) : null,
  );
}

/** In-place Cholesky of a symmetric positive-definite n×n matrix (lower triangle). */
export function cholesky(a: Float64Array, n: number): void {
  for (let j = 0; j < n; j++) {
    let d = a[j * n + j];
    for (let k = 0; k < j; k++) d -= a[j * n + k] ** 2;
    if (d <= 0) throw new Error("Matrix is not positive definite");
    const ljj = Math.sqrt(d);
    a[j * n + j] = ljj;
    for (let i = j + 1; i < n; i++) {
      let s = a[i * n + j];
      for (let k = 0; k < j; k++) s -= a[i * n + k] * a[j * n + k];
      a[i * n + j] = s / ljj;
    }
  }
}

/** Solve L Lᵀ x = b for a Cholesky factor L (from `cholesky`). */
export function choleskySolve(l: Float64Array, n: number, b: Float64Array): Float64Array {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= l[i * n + k] * y[k];
    y[i] = s / l[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= l[k * n + i] * x[k];
    x[i] = s / l[i * n + i];
  }
  return x;
}

function gaussianSystem(centers: Float64Array, n: number, sigma: number, lambda: number): Float64Array {
  const k = new Float64Array(n * n);
  const inv = 1 / (sigma * sigma);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      const dx = centers[i * 3] - centers[j * 3];
      const dy = centers[i * 3 + 1] - centers[j * 3 + 1];
      const dz = centers[i * 3 + 2] - centers[j * 3 + 2];
      const v = Math.exp(-(dx * dx + dy * dy + dz * dz) * inv);
      k[i * n + j] = v;
      k[j * n + i] = v;
    }
    k[i * n + i] += lambda;
  }
  cholesky(k, n);
  return k;
}

/** Least squares of 3D points → 2D (rows [a b c d] per output). */
function fitAffine(src: Vec3[], dst: [number, number][]): number[] {
  // Normal equations on [x y z 1].
  const ata = new Float64Array(16);
  const atb = [new Float64Array(4), new Float64Array(4)];
  for (let i = 0; i < src.length; i++) {
    const r = [src[i][0], src[i][1], src[i][2], 1];
    for (let a = 0; a < 4; a++) {
      for (let b = 0; b < 4; b++) ata[a * 4 + b] += r[a] * r[b];
      atb[0][a] += r[a] * dst[i][0];
      atb[1][a] += r[a] * dst[i][1];
    }
  }
  for (let a = 0; a < 4; a++) ata[a * 4 + a] += 1e-9;
  cholesky(ata, 4);
  return [...choleskySolve(ata, 4, atb[0]), ...choleskySolve(ata, 4, atb[1])];
}

function ovalSignedDistance(oval: [number, number][], x: number, y: number): number {
  // Negative inside. Even-odd inside test + distance to the nearest edge.
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = oval.length - 1; i < oval.length; j = i++) {
    const [xi, yi] = oval[i];
    const [xj, yj] = oval[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    const ex = xj - xi, ey = yj - yi;
    const t = Math.max(0, Math.min(1, ((x - xi) * ex + (y - yi) * ey) / (ex * ex + ey * ey || 1)));
    best = Math.min(best, Math.hypot(x - (xi + ex * t), y - (yi + ey * t)));
  }
  return inside ? -best : best;
}

export function fitFaceToPhoto(
  map: FaceMap,
  landmarks: NormalizedLandmark[],
  imageWidth: number,
  imageHeight: number,
  opts: FaceFitOptions = {},
): FaceFit {
  if (map.length !== FACE_MAP_POINTS) throw new Error(`Face map needs ${FACE_MAP_POINTS} points`);
  if (landmarks.length < FACE_MESH_VERTICES) throw new Error(`Need ${FACE_MESH_VERTICES} photo landmarks`);
  const strength = opts.strength ?? 1;
  const depth = opts.depth ?? 0.5;
  const maxShift = opts.maxShift ?? 0.012;
  const sigma = opts.sigma ?? 0.018;
  const lambda = opts.lambda ?? 2e-3;

  const used: number[] = [];
  for (let i = 0; i < FACE_MESH_VERTICES; i++) if (map[i]) used.push(i);
  const n = used.length;
  const head = used.map((i) => map[i]!);

  // Photo face without head pose (canonical cm space), then into head space
  // at the base head's size: only proportions carry over, not scale.
  const px = landmarksToPixelSpace(landmarks, imageWidth, imageHeight);
  const { local } = alignToCanonical(px);
  const photoPts = used.map((i) => local[i]);
  const { s, R, t } = similarityAlign(photoPts, head);

  const centers = new Float64Array(n * 3);
  const dx = new Float64Array(n), dy = new Float64Array(n), dz = new Float64Array(n);
  let maxMove = 0;
  for (let k = 0; k < n; k++) {
    const p = mulMat3(R, photoPts[k]);
    const target: Vec3 = [s * p[0] + t[0], s * p[1] + t[1], s * p[2] + t[2]];
    let mx = (target[0] - head[k][0]) * strength;
    let my = (target[1] - head[k][1]) * strength;
    let mz = (target[2] - head[k][2]) * strength * depth;
    const m = Math.hypot(mx, my, mz);
    if (m > maxShift) {
      const f = maxShift / m;
      mx *= f; my *= f; mz *= f;
    }
    maxMove = Math.max(maxMove, Math.min(m, maxShift));
    centers.set(head[k], k * 3);
    dx[k] = mx; dy[k] = my; dz[k] = mz;
  }

  const slot = new Map(used.map((idx, k) => [idx, k]));
  for (const group of RIGID_FACE_GROUPS) {
    const ks = group.map((i) => slot.get(i)).filter((k): k is number => k !== undefined);
    if (!ks.length) continue;
    let mx = 0, my = 0, mz = 0;
    for (const k of ks) {
      mx += dx[k];
      my += dy[k];
      mz += dz[k];
    }
    for (const k of ks) {
      dx[k] = mx / ks.length;
      dy[k] = my / ks.length;
      dz[k] = mz / ks.length;
    }
  }

  const l = gaussianSystem(centers, n, sigma, lambda);
  const wx = choleskySolve(l, n, dx), wy = choleskySolve(l, n, dy), wz = choleskySolve(l, n, dz);
  const shape = new Float64Array(n * 3);
  for (let k = 0; k < n; k++) {
    shape[k * 3] = wx[k];
    shape[k * 3 + 1] = wy[k];
    shape[k * 3 + 2] = wz[k];
  }

  // Texture: head point → photo pixel. Affine carries it beyond the landmarks
  // (ears, hairline); the RBF bends it through every landmark exactly.
  const photoPx: [number, number][] = used.map((i) => [landmarks[i].x * imageWidth, landmarks[i].y * imageHeight]);
  const uvAffine = fitAffine(head, photoPx);
  const ru = new Float64Array(n), rv = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const [x, y, z] = head[k];
    ru[k] = photoPx[k][0] - (uvAffine[0] * x + uvAffine[1] * y + uvAffine[2] * z + uvAffine[3]);
    rv[k] = photoPx[k][1] - (uvAffine[4] * x + uvAffine[5] * y + uvAffine[6] * z + uvAffine[7]);
  }
  const wu = choleskySolve(l, n, ru), wv = choleskySolve(l, n, rv);
  const uv = new Float64Array(n * 2);
  for (let k = 0; k < n; k++) {
    uv[k * 2] = wu[k];
    uv[k * 2 + 1] = wv[k];
  }

  const oval = FACE_OVAL.map((i) => [landmarks[i].x * imageWidth, landmarks[i].y * imageHeight] as [number, number]);
  let minX = Infinity, maxX = -Infinity;
  for (const [x] of oval) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }

  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of head) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[a] - 3 * sigma);
      hi[a] = Math.max(hi[a], p[a] + 3 * sigma);
    }
  }

  const faceWidth = maxX - minX;
  const poly = (ids: readonly number[]) => ids.map((i) => [landmarks[i].x * imageWidth, landmarks[i].y * imageHeight] as [number, number]);
  const holes = EYE_OPENINGS.map((ids) => ({ poly: poly(ids), feather: faceWidth * 0.025 }));
  const mouth = { poly: poly(INNER_LIP_LOOP), feather: faceWidth * 0.03 };
  const inner = poly(INNER_LIP_LOOP);
  const lipPoints = poly(OUTER_LIP_LOOP).map(([x, y]) => {
    let best = inner[0], bd = Infinity;
    for (const q of inner) {
      const d = (q[0] - x) ** 2 + (q[1] - y) ** 2;
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return [(x + best[0]) / 2, (y + best[1]) / 2] as [number, number];
  });
  const irises: { x: number; y: number; r: number }[] = [];
  if (landmarks.length >= FACE_MAP_POINTS) {
    for (const c of [468, 473]) {
      const cx = landmarks[c].x * imageWidth, cy = landmarks[c].y * imageHeight;
      let r = 0;
      for (let k = 1; k <= 4; k++) r += Math.hypot(landmarks[c + k].x * imageWidth - cx, landmarks[c + k].y * imageHeight - cy);
      irises.push({ x: cx, y: cy, r: r / 4 });
    }
  }

  return {
    used,
    centers,
    sigma,
    shape,
    uvAffine,
    uv,
    oval,
    feather: faceWidth * 0.09,
    holes,
    mouth,
    lipPoints,
    irises,
    image: { w: imageWidth, h: imageHeight },
    bounds: { min: lo, max: hi },
    maxMove,
  };
}

export function insideFitBounds(fit: FaceFit, x: number, y: number, z: number): boolean {
  const { min, max } = fit.bounds;
  return x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2];
}

/**
 * Evaluate the fields at a head-space point. `out` gets
 * [dx, dy, dz, photoX, photoY, mask, nearestLandmarkDistance, mouthFill].
 */
export function evaluateFaceFit(fit: FaceFit, x: number, y: number, z: number, out: Float64Array = new Float64Array(8)): Float64Array {
  const { centers, shape, uv, sigma, uvAffine: a } = fit;
  const inv = 1 / (sigma * sigma);
  let ox = 0, oy = 0, oz = 0, ou = 0, ov = 0, nearest = Infinity;
  const n = fit.used.length;
  for (let k = 0; k < n; k++) {
    const ex = x - centers[k * 3], ey = y - centers[k * 3 + 1], ez = z - centers[k * 3 + 2];
    const d2 = ex * ex + ey * ey + ez * ez;
    if (d2 < nearest) nearest = d2;
    if (d2 > 9 * sigma * sigma) continue;
    const w = Math.exp(-d2 * inv);
    ox += w * shape[k * 3];
    oy += w * shape[k * 3 + 1];
    oz += w * shape[k * 3 + 2];
    ou += w * uv[k * 2];
    ov += w * uv[k * 2 + 1];
  }
  const px = a[0] * x + a[1] * y + a[2] * z + a[3] + ou;
  const py = a[4] * x + a[5] * y + a[6] * z + a[7] + ov;
  const near = Math.sqrt(nearest);
  // Inside the photo's face oval, fading out before its edge; and only on the
  // front of the head (the back of the skull also lands "inside" the oval).
  const sd = ovalSignedDistance(fit.oval, px, py);
  let mask = smoothstep(0, fit.feather, -sd) * (1 - smoothstep(0.006, 0.02, near));
  for (const hole of fit.holes) {
    if (mask <= 0) break;
    mask *= smoothstep(0, hole.feather, ovalSignedDistance(hole.poly, px, py));
  }
  out[0] = ox;
  out[1] = oy;
  out[2] = oz;
  out[3] = px / fit.image.w;
  out[4] = py / fit.image.h;
  out[5] = mask;
  out[6] = near;
  out[7] = mask > 0 ? 1 - smoothstep(0, fit.mouth.feather, ovalSignedDistance(fit.mouth.poly, px, py)) : 0;
  return out;
}
