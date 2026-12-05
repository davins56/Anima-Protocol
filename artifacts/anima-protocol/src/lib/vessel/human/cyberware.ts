/**
 * Rest-space geometry helpers for pieces worn by the realistic (MakeHuman)
 * vessel: cyberware, accessories, hair add-ons and outfit details.
 *
 * "Rest space" is the GLB scene at bind pose (metres, feet at y = 0, facing
 * +z, the A-pose of the export), the space the skin's inverse bind matrices
 * and the face map (`animaFace`) live in. Pieces are designed there from the
 * body's own vertices (so they fit this body, and a photo-fitted face), then
 * either
 *
 * - parented to a bone with `boneLocal(boneInverse, restMatrix)`: rigid, and
 *   independent of the current pose and of the vessel's scale; or
 * - skinned to the body's skeleton with weights copied from the nearest skin
 *   vertex (`transferWeights`): straps, collars and pockets bend like cloth.
 *
 * Pure three.js maths (no DOM, no renderer): unit tested.
 */
import * as THREE from "three";

export type V3 = [number, number, number];

/** A mesh's vertices in rest space (with skin data when skinned). */
export type RestCloud = {
  /** xyz per vertex. */
  pos: Float32Array;
  /** Unit normals, xyz per vertex (zeros when the mesh has none). */
  nrm: Float32Array;
  /** Skin joint indices / weights (4 per vertex), when skinned. */
  joints?: Uint16Array;
  weights?: Float32Array;
  count: number;
};

/** Rest-space vertices of a (skinned) mesh: positions through its bind matrix. */
export function restCloud(mesh: THREE.Mesh): RestCloud {
  const geo = mesh.geometry;
  const p = geo.getAttribute("position") as THREE.BufferAttribute;
  const n = geo.getAttribute("normal") as THREE.BufferAttribute | undefined;
  const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh) : null;
  const m = skinned ? skinned.bindMatrix : mesh.matrixWorld;
  const nm = new THREE.Matrix3().getNormalMatrix(m);
  const count = p.count;
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(m);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
    if (n) {
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
      nrm[i * 3] = v.x;
      nrm[i * 3 + 1] = v.y;
      nrm[i * 3 + 2] = v.z;
    }
  }
  const out: RestCloud = { pos, nrm, count };
  const si = geo.getAttribute("skinIndex") as THREE.BufferAttribute | undefined;
  const sw = geo.getAttribute("skinWeight") as THREE.BufferAttribute | undefined;
  if (skinned && si && sw) {
    out.joints = new Uint16Array(count * 4);
    out.weights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 4; k++) {
        out.joints[i * 4 + k] = si.getComponent(i, k);
        out.weights[i * 4 + k] = sw.getComponent(i, k);
      }
    }
  }
  return out;
}

/** Sum of a vertex's skin weights on the given joints. */
export function jointWeight(c: RestCloud, i: number, joints: ReadonlySet<number>): number {
  if (!c.joints || !c.weights) return 0;
  let w = 0;
  for (let k = 0; k < 4; k++) if (joints.has(c.joints[i * 4 + k])) w += c.weights[i * 4 + k];
  return w;
}

/** Vertex indices whose weight on `joints` is at least `min`. */
export function selectByJoints(c: RestCloud, joints: ReadonlySet<number>, min = 0.5): number[] {
  const out: number[] = [];
  for (let i = 0; i < c.count; i++) if (jointWeight(c, i, joints) >= min) out.push(i);
  return out;
}

/** Concatenate several clouds' positions (optionally a subset of each) into one point list. */
export function mergePoints(parts: { cloud: RestCloud; idx?: number[] }[]): Float32Array {
  let n = 0;
  for (const p of parts) n += p.idx ? p.idx.length : p.cloud.count;
  const out = new Float32Array(n * 3);
  let o = 0;
  for (const { cloud, idx } of parts) {
    const len = idx ? idx.length : cloud.count;
    for (let k = 0; k < len; k++) {
      const i = idx ? idx[k] : k;
      out[o++] = cloud.pos[i * 3];
      out[o++] = cloud.pos[i * 3 + 1];
      out[o++] = cloud.pos[i * 3 + 2];
    }
  }
  return out;
}

/**
 * Local matrix that puts a piece designed at `rest` (rest space) on a bone,
 * given the bone's inverse bind matrix: the piece then follows the bone in
 * any pose, at any vessel scale.
 */
export function boneLocal(boneInverse: THREE.Matrix4, rest: THREE.Matrix4): THREE.Matrix4 {
  return new THREE.Matrix4().multiplyMatrices(boneInverse, rest);
}

/** Rest-space position of a bone (its inverse bind matrix, inverted). */
export function boneRestPosition(boneInverse: THREE.Matrix4): THREE.Vector3 {
  return new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(boneInverse).invert());
}

/** Orthonormal basis (u, v) perpendicular to `axis`, `u` as close to `ref` as possible. */
export function basisAround(axis: THREE.Vector3, ref: THREE.Vector3 = new THREE.Vector3(0, 0, 1)): [THREE.Vector3, THREE.Vector3] {
  const a = axis.clone().normalize();
  let u = ref.clone().sub(a.clone().multiplyScalar(ref.dot(a)));
  if (u.lengthSq() < 1e-8) u = new THREE.Vector3(1, 0, 0).sub(a.clone().multiplyScalar(a.x));
  if (u.lengthSq() < 1e-8) u = new THREE.Vector3(0, 1, 0).sub(a.clone().multiplyScalar(a.y));
  u.normalize();
  const v = new THREE.Vector3().crossVectors(a, u).normalize();
  return [u, v];
}

/** Fill NaN gaps of a cyclic series by linear interpolation; then a few passes of cyclic smoothing. */
export function fillCyclic(values: number[], smooth = 2): number[] {
  const n = values.length;
  const known = values.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  if (!known.length) return values.map(() => NaN);
  const out = values.slice();
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(out[i])) continue;
    let a = i, b = i, da = 0, db = 0;
    while (!Number.isFinite(values[a])) { a = (a - 1 + n) % n; da++; }
    while (!Number.isFinite(values[b])) { b = (b + 1) % n; db++; }
    out[i] = (values[a] * db + values[b] * da) / (da + db);
  }
  let cur = out;
  for (let s = 0; s < smooth; s++) {
    cur = cur.map((v, i) => (cur[(i - 1 + n) % n] + 2 * v + cur[(i + 1) % n]) / 4);
  }
  return cur;
}

/**
 * Outer hull of a point cloud around an axis: for each of `samples` angles
 * (from `u` towards `v`), the largest distance from the axis among points
 * within `halfWidth` of the plane through `center` ⟂ `axis`. Empty sectors
 * are interpolated. Returns the ring points pushed out by `offset`.
 */
export function hullRing(
  pts: Float32Array,
  center: THREE.Vector3,
  axis: THREE.Vector3,
  opts: { halfWidth: number; samples?: number; offset?: number; ref?: THREE.Vector3; maxRadius?: number; smooth?: number },
): THREE.Vector3[] {
  const samples = opts.samples ?? 48;
  const a = axis.clone().normalize();
  const [u, v] = basisAround(a, opts.ref);
  const best = new Array<number>(samples).fill(NaN);
  const d = new THREE.Vector3();
  const maxR = opts.maxRadius ?? Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    d.set(pts[i] - center.x, pts[i + 1] - center.y, pts[i + 2] - center.z);
    const h = d.dot(a);
    if (Math.abs(h) > opts.halfWidth) continue;
    const x = d.dot(u), y = d.dot(v);
    const r = Math.hypot(x, y);
    if (r > maxR || r < 1e-5) continue;
    let ang = Math.atan2(y, x);
    if (ang < 0) ang += Math.PI * 2;
    const s = Math.min(samples - 1, Math.floor((ang / (Math.PI * 2)) * samples));
    if (!(r <= best[s])) best[s] = r;
  }
  const radii = fillCyclic(best, opts.smooth ?? 2);
  const off = opts.offset ?? 0;
  return radii.map((r, s) => {
    const ang = ((s + 0.5) / samples) * Math.PI * 2;
    const rr = (Number.isFinite(r) ? r : 0) + off;
    return center.clone().addScaledVector(u, Math.cos(ang) * rr).addScaledVector(v, Math.sin(ang) * rr);
  });
}

/**
 * Front surface of a cloud as a height field: the largest `z` among points
 * within `radius` (in x/y) of (x, y), or NaN. `front` false: the smallest z.
 */
export function surfaceZ(pts: Float32Array, x: number, y: number, radius: number, front = true): number {
  let best = NaN;
  const r2 = radius * radius;
  for (let i = 0; i < pts.length; i += 3) {
    const dx = pts[i] - x, dy = pts[i + 1] - y;
    if (dx * dx + dy * dy > r2) continue;
    const z = pts[i + 2];
    if (Number.isNaN(best) || (front ? z > best : z < best)) best = z;
  }
  return best;
}

/** Index of the point nearest `p` (or -1). */
export function nearestPoint(pts: Float32Array, p: THREE.Vector3): number {
  let best = -1, bd = Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const dx = pts[i] - p.x, dy = pts[i + 1] - p.y, dz = pts[i + 2] - p.z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = i / 3; }
  }
  return best;
}

/** Spatial hash over a cloud for fast nearest-vertex queries. */
export class PointGrid {
  private cells = new Map<string, number[]>();
  constructor(private cloud: RestCloud, private cell = 0.03, private filter?: (i: number) => boolean) {
    for (let i = 0; i < cloud.count; i++) {
      if (filter && !filter(i)) continue;
      const k = this.key(cloud.pos[i * 3], cloud.pos[i * 3 + 1], cloud.pos[i * 3 + 2]);
      const list = this.cells.get(k);
      if (list) list.push(i);
      else this.cells.set(k, [i]);
    }
  }
  private key(x: number, y: number, z: number) {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)},${Math.floor(z / this.cell)}`;
  }
  /** Nearest vertex index (searches growing shells up to `maxCells`), or -1. */
  nearest(x: number, y: number, z: number, maxCells = 6): number {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= maxCells; r++) {
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
        if (Math.max(Math.abs(i), Math.abs(j), Math.abs(k)) !== r) continue;
        const list = this.cells.get(`${cx + i},${cy + j},${cz + k}`);
        if (!list) continue;
        for (const v of list) {
          const p = this.cloud.pos;
          const dx = p[v * 3] - x, dy = p[v * 3 + 1] - y, dz = p[v * 3 + 2] - z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bd) { bd = d; best = v; }
        }
      }
      // Anything found within r cells is final once the next shell can't be closer.
      if (best >= 0 && Math.sqrt(bd) <= r * this.cell) break;
    }
    return best;
  }
}

/**
 * Skin weights for a piece's vertices (rest space): each copies the weights
 * of the nearest skin vertex. Returns `skinIndex` / `skinWeight` arrays.
 */
export function transferWeights(piece: Float32Array, grid: PointGrid, skin: RestCloud): { index: Uint16Array; weight: Float32Array } {
  const n = piece.length / 3;
  const index = new Uint16Array(n * 4), weight = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = grid.nearest(piece[i * 3], piece[i * 3 + 1], piece[i * 3 + 2]);
    if (v < 0 || !skin.joints || !skin.weights) {
      weight[i * 4] = 1;
      continue;
    }
    for (let k = 0; k < 4; k++) {
      index[i * 4 + k] = skin.joints[v * 4 + k];
      weight[i * 4 + k] = skin.weights[v * 4 + k];
    }
  }
  return { index, weight };
}

/**
 * Closed ribbon through `ring` (rest space), `width` across along `across`
 * (per point, or one vector), facing outward from `center`. Two-sided; also
 * returns per-vertex arc parameter (0..1) as uv.x.
 */
export function ribbonGeometry(ring: THREE.Vector3[], across: THREE.Vector3 | THREE.Vector3[], width: number, closed = true): THREE.BufferGeometry {
  const n = ring.length;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Array.isArray(across) ? across[i] : across;
    const p = ring[i];
    pos.push(p.x - a.x * width * 0.5, p.y - a.y * width * 0.5, p.z - a.z * width * 0.5);
    pos.push(p.x + a.x * width * 0.5, p.y + a.y * width * 0.5, p.z + a.z * width * 0.5);
    uv.push(i / (closed ? n : n - 1), 0, i / (closed ? n : n - 1), 1);
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    idx.push(i * 2, j * 2, i * 2 + 1, i * 2 + 1, j * 2, j * 2 + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A band (thick ribbon) around a ring: outer and inner faces plus rims, so it
 * reads as solid from any side. `out` per point is the outward direction.
 */
export function bandGeometry(ring: THREE.Vector3[], across: THREE.Vector3 | THREE.Vector3[], out: THREE.Vector3[], width: number, thickness: number, closed = true): THREE.BufferGeometry {
  const n = ring.length;
  const pos: number[] = [], idx: number[] = [];
  // 4 corners per ring point: inner-low, outer-low, outer-high, inner-high.
  for (let i = 0; i < n; i++) {
    const a = Array.isArray(across) ? across[i] : across;
    const o = out[i];
    for (const [s, t] of [[-1, 0], [-1, 1], [1, 1], [1, 0]] as const) {
      pos.push(
        ring[i].x + a.x * width * 0.5 * s + o.x * thickness * t,
        ring[i].y + a.y * width * 0.5 * s + o.y * thickness * t,
        ring[i].z + a.z * width * 0.5 * s + o.z * thickness * t,
      );
    }
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    for (let f = 0; f < 4; f++) {
      const a0 = i * 4 + f, a1 = i * 4 + ((f + 1) % 4), b0 = j * 4 + f, b1 = j * 4 + ((f + 1) % 4);
      idx.push(a0, b0, a1, a1, b0, b1);
    }
  }
  if (!closed) {
    idx.push(0, 1, 2, 0, 2, 3);
    const e = (n - 1) * 4;
    idx.push(e, e + 2, e + 1, e, e + 3, e + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const flat = g.toNonIndexed();
  g.dispose();
  flat.computeVertexNormals();
  return flat;
}

/** Outward unit directions of ring points from an axis through `center`. */
export function ringOutward(ring: THREE.Vector3[], center: THREE.Vector3, axis: THREE.Vector3): THREE.Vector3[] {
  const a = axis.clone().normalize();
  return ring.map((p) => {
    const d = p.clone().sub(center);
    d.addScaledVector(a, -d.dot(a));
    return d.lengthSq() > 1e-10 ? d.normalize() : new THREE.Vector3(0, 0, 1);
  });
}

/** Matrix placing a +Y-up piece at `p` with its +Y along `normal` (and +Z towards `forward` when given). */
export function frameAt(p: THREE.Vector3, normal: THREE.Vector3, forward: THREE.Vector3 = new THREE.Vector3(0, 1, 0)): THREE.Matrix4 {
  const y = normal.clone().normalize();
  const [z] = basisAround(y, forward);
  const x = new THREE.Vector3().crossVectors(y, z).normalize();
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(p);
}

/** Polyline resampled to `n` evenly spaced points. */
export function resample(points: THREE.Vector3[], n: number): THREE.Vector3[] {
  if (points.length < 2 || n < 2) return points.map((p) => p.clone());
  const lens = [0];
  for (let i = 1; i < points.length; i++) lens.push(lens[i - 1] + points[i].distanceTo(points[i - 1]));
  const total = lens[lens.length - 1];
  const out: THREE.Vector3[] = [];
  let seg = 1;
  for (let k = 0; k < n; k++) {
    const t = (k / (n - 1)) * total;
    while (seg < points.length - 1 && lens[seg] < t) seg++;
    const a = lens[seg - 1], b = lens[seg];
    const f = b > a ? (t - a) / (b - a) : 0;
    out.push(points[seg - 1].clone().lerp(points[seg], Math.min(1, Math.max(0, f))));
  }
  return out;
}
