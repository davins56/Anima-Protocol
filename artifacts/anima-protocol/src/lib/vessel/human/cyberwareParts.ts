/**
 * Builds the pieces a realistic (MakeHuman) vessel wears from its vessel
 * config: cyberware and accessories, hair add-ons (bun, mohawk crest) and
 * outfit details (techwear harness, hoodie hood, cargo pockets).
 *
 * Every piece is designed in rest space from the body itself (its vertices,
 * bones and the face map, see ./cyberware) and handed back with where it
 * goes: a bone (rigid) or the skeleton (skinned like cloth). Skin-level
 * effects (plated arm, tattoos, scalp) are returned as `skin` parameters for
 * ./cyberwareSkin. components/vessel/HumanCyberware mounts the result.
 */
import * as THREE from "three";
import { neonOf, type VesselConfig } from "../vesselConfig";
import type { FaceMap } from "./faceFit";
import { hairPlan } from "./humanStyle";
import type { CyberSkinParams } from "./cyberwareSkin";
import {
  bandGeometry,
  basisAround,
  boneLocal,
  boneRestPosition,
  frameAt,
  hullRing,
  jointWeight,
  mergePoints,
  PointGrid,
  resample,
  restCloud,
  ringOutward,
  selectByJoints,
  surfaceZ,
  transferWeights,
  type RestCloud,
} from "./cyberware";

export type RigBone = { bone: THREE.Bone; index: number; inverse: THREE.Matrix4; rest: THREE.Vector3 };

/** What the builders read from a vessel root (at any pose: all in rest space). */
export type HumanRig = {
  root: THREE.Object3D;
  body: THREE.SkinnedMesh;
  bones: Map<string, RigBone>;
  skin: RestCloud;
  /** Visible clothes and hair, in rest space. */
  clothes: RestCloud[];
  hair: RestCloud[];
  face: FaceMap | null;
};

const isMesh = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true;

/** Read the rig of a vessel built by HumanVessel (body mesh "Human"). */
export function humanRig(root: THREE.Object3D, face: FaceMap | null): HumanRig | null {
  let body: THREE.SkinnedMesh | null = null;
  const clothes: RestCloud[] = [];
  const hair: RestCloud[] = [];
  root.traverse((o) => {
    if (!isMesh(o) || !(o as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (o.userData.animaPiece) return;
    if (o.name === "Human") body = o as THREE.SkinnedMesh;
  });
  if (!body) return null;
  const b = body as THREE.SkinnedMesh;
  root.traverse((o) => {
    if (!isMesh(o) || o === b || o.userData.animaPiece || !o.visible) return;
    if (/low-poly|high-poly|eyebrow|eyelash/i.test(o.name)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    (mat.alphaTest > 0 ? hair : clothes).push(restCloud(o));
  });
  const bones = new Map<string, RigBone>();
  b.skeleton.bones.forEach((bone, index) => {
    const inverse = b.skeleton.boneInverses[index];
    bones.set(bone.name, { bone, index, inverse, rest: boneRestPosition(inverse) });
  });
  return { root, body: b, bones, skin: restCloud(b), clothes, hair, face };
}

/** One built piece and where it is mounted. */
export type Piece = {
  object: THREE.Object3D;
  /** Rigid on this bone (object.matrix already bone-local), or skinned (added to the root). */
  bone: string | null;
  /** Neon materials pulse with the clock. */
};

export type CyberBuild = {
  pieces: Piece[];
  skin: CyberSkinParams | null;
  neonMaterials: THREE.MeshStandardMaterial[];
  dispose: () => void;
};

type Mats = {
  metal: THREE.MeshStandardMaterial;
  accent: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  neon: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  hair: THREE.MeshStandardMaterial;
  cloth: THREE.MeshStandardMaterial;
  halo: THREE.MeshStandardMaterial;
};

function materials(config: VesselConfig): Mats {
  const neon = new THREE.Color(neonOf(config));
  const accent = new THREE.Color(config.outfit.accent);
  const steel = new THREE.Color(0.42, 0.45, 0.5).lerp(accent, 0.18);
  const glowK = 1.6 + config.effects.glow * 1.4;
  return {
    metal: new THREE.MeshStandardMaterial({ color: steel, metalness: 0.55, roughness: 0.3, emissive: steel, emissiveIntensity: 0.12 }),
    accent: new THREE.MeshStandardMaterial({ color: accent, metalness: 0.45, roughness: 0.35, emissive: accent, emissiveIntensity: 0.08 }),
    dark: new THREE.MeshStandardMaterial({ color: new THREE.Color(0.02, 0.021, 0.025), metalness: 0.2, roughness: 0.55 }),
    neon: new THREE.MeshStandardMaterial({ color: neon, emissive: neon, emissiveIntensity: glowK, roughness: 0.4 }),
    glass: new THREE.MeshStandardMaterial({
      color: new THREE.Color(config.eyes.color).multiplyScalar(0.5),
      emissive: new THREE.Color(config.eyes.color),
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.55,
      roughness: 0.15,
      metalness: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    hair: new THREE.MeshStandardMaterial({ color: new THREE.Color(config.hair.color), roughness: 0.55, metalness: 0.05 }),
    cloth: new THREE.MeshStandardMaterial({ color: new THREE.Color(config.outfit.color), roughness: 0.85 }),
    halo: new THREE.MeshStandardMaterial({ color: new THREE.Color(config.eyes.color), emissive: new THREE.Color(config.eyes.color), emissiveIntensity: 1.8 }),
  };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Surface projection: nearest vertex of a cloud subset, then onto its tangent plane. */
class Surface {
  private grid: PointGrid;
  constructor(private cloud: RestCloud, filter?: (i: number) => boolean, cell = 0.02) {
    this.grid = new PointGrid(cloud, cell, filter);
  }
  /** Point on the surface near `p`, its normal, pushed out by `offset`. */
  project(p: THREE.Vector3, offset = 0): { p: THREE.Vector3; n: THREE.Vector3 } | null {
    const i = this.grid.nearest(p.x, p.y, p.z, 8);
    if (i < 0) return null;
    const c = this.cloud;
    const v = V(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]);
    const n = V(c.nrm[i * 3], c.nrm[i * 3 + 1], c.nrm[i * 3 + 2]);
    if (n.lengthSq() < 0.5) n.copy(p).sub(v).normalize();
    const q = p.clone().addScaledVector(n, -p.clone().sub(v).dot(n));
    return { p: q.addScaledVector(n, offset), n };
  }
}

type Ctx = {
  rig: HumanRig;
  config: VesselConfig;
  m: Mats;
  pieces: Piece[];
  geos: THREE.BufferGeometry[];
  /** Extra materials made by builders (disposed with the build). */
  extra: THREE.Material[];
  joints: (names: string[]) => Set<number>;
  bone: (name: string) => RigBone | undefined;
  /** Landmark position (rest space), or null. */
  lm: (i: number) => THREE.Vector3 | null;
  head: { center: THREE.Vector3; top: number; back: number; pts: Float32Array; surface: Surface; frontPts: Float32Array };
};

/** Mount a rest-space object rigidly on a bone. */
function rigid(ctx: Ctx, boneName: string, object: THREE.Object3D, rest: THREE.Matrix4 = new THREE.Matrix4()) {
  const b = ctx.bone(boneName);
  if (!b) return;
  object.matrix.copy(boneLocal(b.inverse, rest));
  object.matrixAutoUpdate = false;
  object.userData.animaPiece = true;
  object.traverse((o) => {
    o.userData.animaPiece = true;
    if (isMesh(o)) {
      o.frustumCulled = false;
      ctx.geos.push(o.geometry);
    }
  });
  ctx.pieces.push({ object, bone: boneName });
}

/** Mount a rest-space geometry skinned to the body's skeleton (weights from the nearest skin vertex). */
function skinned(ctx: Ctx, geo: THREE.BufferGeometry, mat: THREE.Material, grid: PointGrid) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const { index, weight } = transferWeights(pos.array as Float32Array, grid, ctx.rig.skin);
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(index, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weight, 4));
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.bind(ctx.rig.body.skeleton, new THREE.Matrix4());
  mesh.frustumCulled = false;
  mesh.userData.animaPiece = true;
  ctx.geos.push(geo);
  ctx.pieces.push({ object: mesh, bone: null });
}

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, m?: THREE.Matrix4): THREE.Mesh {
  const o = new THREE.Mesh(geo, mat);
  if (m) {
    o.matrix.copy(m);
    o.matrix.decompose(o.position, o.quaternion, o.scale);
  }
  return o;
}

function tube(points: THREE.Vector3[], radius: number, closed: boolean, segs = 64): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points, closed, "centripetal");
  return new THREE.TubeGeometry(curve, segs, radius, 6, closed);
}

// ---------------------------------------------------------------------------
// Head pieces
// ---------------------------------------------------------------------------

/** Implant studs and glowing seams along the right temple and cheek. */
function faceImplants(ctx: Ctx, segs: CyberSkinParams["faceSegments"]) {
  const { lm, head } = ctx;
  const eye = lm(33), side = lm(234), mouth = lm(61), brow = lm(70);
  if (!eye || !side || !mouth) return;
  const targets = [
    eye.clone().lerp(side, 0.5).add(V(0, 0.026, -0.004)),
    eye.clone().lerp(side, 0.62).add(V(0, 0.006, 0)),
    eye.clone().lerp(side, 0.55).add(V(0, -0.022, 0)),
    mouth.clone().lerp(side, 0.62).add(V(0, 0.008, 0)),
  ];
  if (brow) targets.unshift(brow.clone().lerp(side, 0.35).add(V(0, 0.012, 0)));
  const hits = targets.map((t) => head.surface.project(t)).filter(Boolean) as { p: THREE.Vector3; n: THREE.Vector3 }[];
  const g = new THREE.Group();
  hits.forEach((h, i) => {
    const big = i % 2 === 0;
    const r = big ? 0.0042 : 0.0032;
    const f = frameAt(h.p.clone().addScaledVector(h.n, 0.0006), h.n);
    const base = mesh(new THREE.CylinderGeometry(r, r * 1.15, 0.0022, 14), ctx.m.metal, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0011, 0)));
    const dome = mesh(new THREE.SphereGeometry(r * 0.55, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), ctx.m.neon, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0021, 0)));
    g.add(base, dome);
  });
  rigid(ctx, "Head", g);
  // Seams between the studs, glowing in the skin.
  for (let i = 1; i < hits.length; i++) {
    const pts = resample([hits[i - 1].p, hits[i].p], 3).map((p) => head.surface.project(p)?.p ?? p);
    for (let k = 1; k < pts.length; k++) segs.push({ a: pts[k - 1], b: pts[k], width: 0.0011 });
  }
}

/** A neon line down the left cheek, with two short dashes beside it. */
function faceTattoo(ctx: Ctx, segs: CyberSkinParams["faceSegments"]) {
  const { lm, head } = ctx;
  const eye = lm(263), side = lm(454), mouth = lm(291);
  if (!eye || !side || !mouth) return;
  const top = eye.clone().lerp(side, 0.22).add(V(0, -0.016, 0));
  const bottom = mouth.clone().lerp(side, 0.42).add(V(0, -0.024, 0));
  const line = resample([top, bottom], 5).map((p) => head.surface.project(p)?.p ?? p);
  for (let k = 1; k < line.length; k++) segs.push({ a: line[k - 1], b: line[k], width: 0.0017 });
  for (const f of [0.3, 0.55]) {
    const a = top.clone().lerp(bottom, f).add(V(0.007, 0, 0));
    const b = a.clone().add(V(0.004, -0.006, 0));
    const pa = head.surface.project(a)?.p, pb = head.surface.project(b)?.p;
    if (pa && pb) segs.push({ a: pa, b: pb, width: 0.0013 });
  }
}

/** A glowing port behind the right ear. */
function dataJack(ctx: Ctx) {
  const side = ctx.lm(234);
  if (!side) return;
  const hit = ctx.head.surface.project(side.clone().add(V(0.004, -0.028, -0.06)));
  if (!hit) return;
  const f = frameAt(hit.p, hit.n, V(0, 1, 0));
  const g = new THREE.Group();
  g.add(mesh(new THREE.TorusGeometry(0.0062, 0.0019, 8, 24).rotateX(Math.PI / 2), ctx.m.metal, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0012, 0))));
  g.add(mesh(new THREE.CylinderGeometry(0.0048, 0.0048, 0.0012, 20), ctx.m.dark, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0008, 0))));
  g.add(mesh(new THREE.TorusGeometry(0.0034, 0.0008, 6, 20).rotateX(Math.PI / 2), ctx.m.neon, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0016, 0))));
  g.add(mesh(new THREE.BoxGeometry(0.0012, 0.0006, 0.004), ctx.m.neon, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0016, 0))));
  rigid(ctx, "Head", g);
}

/** Antennae rising behind both ears. */
function earAntenna(ctx: Ctx) {
  const g = new THREE.Group();
  for (const i of [234, 454]) {
    const side = ctx.lm(i);
    if (!side) continue;
    const hit = ctx.head.surface.project(side.clone().add(V(0, 0.04, -0.055)));
    if (!hit) continue;
    const dir = hit.n.clone().multiplyScalar(0.4).add(V(0, 1, -0.22)).normalize();
    const f = frameAt(hit.p, hit.n);
    g.add(mesh(new THREE.CylinderGeometry(0.0055, 0.0068, 0.0035, 16), ctx.m.metal, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0012, 0))));
    const len = 0.085;
    const rod = frameAt(hit.p.clone().addScaledVector(dir, len / 2 + 0.002), dir);
    g.add(mesh(new THREE.CylinderGeometry(0.0011, 0.0017, len, 8), ctx.m.metal, rod));
    g.add(mesh(new THREE.TorusGeometry(0.0024, 0.0007, 6, 14).rotateX(Math.PI / 2), ctx.m.neon, frameAt(hit.p.clone().addScaledVector(dir, len * 0.45), dir)));
    g.add(mesh(new THREE.SphereGeometry(0.0034, 12, 10), ctx.m.neon, frameAt(hit.p.clone().addScaledVector(dir, len + 0.003), dir)));
  }
  rigid(ctx, "Head", g);
}

/** A moulded mask over mouth and chin with two filters and a strap. */
function respirator(ctx: Ctx) {
  const { lm, head } = ctx;
  const nose = lm(2), chin = lm(152), l = lm(454), r = lm(234), mouth = lm(13);
  if (!nose || !chin || !l || !r || !mouth) return;
  const W = Math.abs(l.x - r.x) * 0.36;
  const yTop = nose.y + 0.002, yBot = chin.y + 0.006;
  const cols = 15, rows = 9;
  const grid: THREE.Vector3[] = [];
  const zs: number[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = -W + (2 * W * i) / (cols - 1);
      const y = yBot + ((yTop - yBot) * j) / (rows - 1);
      let z = surfaceZ(head.frontPts, x, y, 0.007);
      if (!Number.isFinite(z)) z = mouth.z - 0.02;
      zs.push(z);
      grid.push(V(x, y, z));
    }
  }
  // Smooth the skin height (lips and nostrils are bumps a mask spans over).
  const zMax = (j: number, i: number) => zs[j * cols + i];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      let s = -Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const jj = j + dj, ii = i + di;
        if (jj < 0 || ii < 0 || jj >= rows || ii >= cols) continue;
        s = Math.max(s, zMax(jj, ii));
      }
      const u = (2 * i) / (cols - 1) - 1, v = j / (rows - 1);
      const bulge = 0.011 * Math.pow(Math.max(0, 1 - u * u), 0.6) * Math.pow(Math.sin(Math.PI * (0.15 + 0.7 * v)), 0.5);
      grid[j * cols + i].z = s + 0.005 + bulge;
    }
  }
  const pos: number[] = [], idx: number[] = [];
  grid.forEach((p) => pos.push(p.x, p.y, p.z));
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const a = j * cols + i;
    idx.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
  }
  const shell = new THREE.BufferGeometry();
  shell.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  shell.setIndex(idx);
  shell.computeVertexNormals();
  const g = new THREE.Group();
  const shellMat = ctx.m.metal.clone();
  shellMat.side = THREE.DoubleSide;
  shellMat.color.multiplyScalar(0.55);
  ctx.geos.push(shell);
  const shellMesh = mesh(shell, shellMat);
  shellMesh.userData.ownMaterial = true;
  g.add(shellMesh);
  // Rim.
  const loop: THREE.Vector3[] = [];
  for (let i = 0; i < cols; i++) loop.push(grid[i]);
  for (let j = 1; j < rows; j++) loop.push(grid[j * cols + cols - 1]);
  for (let i = cols - 2; i >= 0; i--) loop.push(grid[(rows - 1) * cols + i]);
  for (let j = rows - 2; j > 0; j--) loop.push(grid[j * cols]);
  g.add(mesh(tube(loop, 0.0018, true, 96), ctx.m.dark));
  // Neon slits at the front.
  const mid = grid[Math.floor(rows / 2) * cols + Math.floor(cols / 2)];
  for (const dy of [-0.006, 0, 0.006]) {
    g.add(mesh(new THREE.BoxGeometry(0.016, 0.0015, 0.0015), ctx.m.neon, new THREE.Matrix4().makeTranslation(mid.x, mid.y + dy - 0.004, mid.z + 0.0008)));
  }
  // Filters on the lower cheeks.
  for (const s of [-1, 1]) {
    const p = grid[Math.floor(rows * 0.35) * cols + (s < 0 ? 2 : cols - 3)].clone();
    const n = V(s * 0.75, -0.15, 1).normalize();
    const f = frameAt(p.clone().addScaledVector(n, 0.004), n);
    g.add(mesh(new THREE.CylinderGeometry(0.0115, 0.0125, 0.014, 20), ctx.m.metal, f));
    g.add(mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.0025, 20), ctx.m.dark, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0075, 0))));
    g.add(mesh(new THREE.TorusGeometry(0.0095, 0.0011, 6, 24).rotateX(Math.PI / 2), ctx.m.neon, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0075, 0))));
  }
  // Strap round the back of the head (hidden under the shell at the front).
  const sideL = grid[Math.floor(rows * 0.6) * cols + cols - 1], sideR = grid[Math.floor(rows * 0.6) * cols];
  const back = V(0, (sideL.y + sideR.y) / 2 + 0.045, head.back);
  const axis = new THREE.Vector3().crossVectors(sideL.clone().sub(sideR), back.clone().sub(sideR)).normalize();
  const center = sideL.clone().add(sideR).multiplyScalar(0.5).lerp(back, 0.5);
  const ring = hullRing(mergePoints([{ cloud: ctx.rig.skin, idx: headIdx(ctx) }, ...ctx.rig.hair.map((cloud) => ({ cloud }))]), center, axis, { halfWidth: 0.008, samples: 64, offset: 0.002 });
  const strap = ring.filter((p) => p.z < Math.min(sideL.z, sideR.z) + 0.004);
  if (strap.length > 4) {
    strap.sort((a, b) => Math.atan2(a.x, -(a.z - center.z)) - Math.atan2(b.x, -(b.z - center.z)));
    strap.unshift(sideR.clone());
    strap.push(sideL.clone());
    g.add(mesh(bandGeometry(strap, axis, ringOutward(strap, center, axis), 0.011, 0.002, false), ctx.m.dark));
  }
  rigid(ctx, "Head", g);
}

let headIdxCache: { rig: HumanRig; idx: number[] } | null = null;
function headIdx(ctx: Ctx): number[] {
  if (headIdxCache?.rig === ctx.rig) return headIdxCache.idx;
  const idx = selectByJoints(ctx.rig.skin, ctx.joints(["Head"]), 0.5);
  headIdxCache = { rig: ctx.rig, idx };
  return idx;
}

/** Thin metal band round the head at the forehead, with a gem at the front. */
function circlet(ctx: Ctx) {
  const top = ctx.lm(10), brow = ctx.lm(9);
  if (!top) return;
  const front = top.clone().lerp(brow ?? top, 0.35);
  const back = V(0, front.y + 0.035, ctx.head.back);
  const axis = new THREE.Vector3().crossVectors(V(1, 0, 0), back.clone().sub(front)).normalize();
  if (axis.y < 0) axis.negate();
  const center = front.clone().lerp(back, 0.5);
  center.x = 0;
  const pts = mergePoints([{ cloud: ctx.rig.skin, idx: headIdx(ctx) }, ...ctx.rig.hair.map((cloud) => ({ cloud }))]);
  const ring = hullRing(pts, center, axis, { halfWidth: 0.006, samples: 72, offset: 0.0026, maxRadius: 0.16, smooth: 3 });
  const g = new THREE.Group();
  g.add(mesh(tube(ring, 0.0022, true, 120), ctx.m.accent));
  const tip = ring.reduce((a, b) => (b.z > a.z ? b : a));
  g.add(mesh(new THREE.OctahedronGeometry(0.0055), ctx.m.neon, new THREE.Matrix4().makeTranslation(tip.x, tip.y, tip.z + 0.003)));
  rigid(ctx, "Head", g);
}

/** Small hoops hanging from both earlobes. */
function earrings(ctx: Ctx) {
  const g = new THREE.Group();
  for (const i of [234, 454]) {
    const side = ctx.lm(i);
    if (!side) continue;
    const s = Math.sign(side.x) || 1;
    // Ear vertices: lateral, behind the face edge, around ear height.
    const c = ctx.rig.skin;
    let lobe: THREE.Vector3 | null = null;
    let maxX = 0;
    for (const v of headIdx(ctx)) {
      const x = c.pos[v * 3] * s, y = c.pos[v * 3 + 1], z = c.pos[v * 3 + 2];
      if (y > side.y + 0.02 || y < side.y - 0.06 || z > side.z + 0.0 || z < side.z - 0.07) continue;
      maxX = Math.max(maxX, x);
    }
    for (const v of headIdx(ctx)) {
      const x = c.pos[v * 3] * s, y = c.pos[v * 3 + 1], z = c.pos[v * 3 + 2];
      if (x < maxX - 0.014 || z > side.z || z < side.z - 0.07 || y > side.y + 0.02) continue;
      if (!lobe || y < lobe.y) lobe = V(c.pos[v * 3], y, z);
    }
    if (!lobe) continue;
    const r = 0.0075;
    g.add(mesh(new THREE.TorusGeometry(r, 0.0009, 8, 28).rotateY(Math.PI / 2), ctx.m.accent, new THREE.Matrix4().makeTranslation(lobe.x + s * 0.001, lobe.y - r + 0.0025, lobe.z)));
    g.add(mesh(new THREE.SphereGeometry(0.0018, 10, 8), ctx.m.neon, new THREE.Matrix4().makeTranslation(lobe.x + s * 0.001, lobe.y - 2 * r + 0.0025, lobe.z)));
  }
  rigid(ctx, "Head", g);
}

/** A tinted glass band across the eyes with arms round to the back of the head. */
function visor(ctx: Ctx) {
  const { lm, head } = ctx;
  const er = lm(33), el = lm(263), r = lm(234), l = lm(454);
  if (!er || !el || !r || !l) return;
  const yE = (er.y + el.y) / 2 + 0.003;
  const W = Math.abs(l.x - r.x) * 0.5 + 0.004;
  const cols = 25, H = 0.032;
  const row = (dy: number) => {
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < cols; i++) {
      const x = -W + (2 * W * i) / (cols - 1);
      let z = -Infinity;
      for (const yy of [-0.016, -0.008, 0, 0.008, 0.016]) {
        const zz = surfaceZ(head.frontPts, x, yE + yy, 0.007);
        if (Number.isFinite(zz)) z = Math.max(z, zz);
      }
      out.push(V(x, yE + dy, z));
    }
    // Smooth + clear the face: stand off more in the middle (lashes, brow).
    const zs = out.map((p) => p.z);
    return out.map((p, i) => {
      const nb = [zs[i - 1] ?? zs[i], zs[i], zs[i + 1] ?? zs[i]];
      const u = (2 * i) / (cols - 1) - 1;
      p.z = Math.max(...nb) + 0.006 + 0.008 * (1 - u * u);
      return p;
    });
  };
  const lo = row(-H / 2), hi = row(H / 2);
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < cols; i++) pos.push(lo[i].x, lo[i].y, lo[i].z, hi[i].x, hi[i].y, hi[i].z);
  for (let i = 0; i < cols - 1; i++) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
  const glass = new THREE.BufferGeometry();
  glass.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  glass.setIndex(idx);
  glass.computeVertexNormals();
  const g = new THREE.Group();
  const glassMesh = mesh(glass, ctx.m.glass);
  glassMesh.renderOrder = 2;
  g.add(glassMesh);
  g.add(mesh(tube(hi, 0.0016, false, 48), ctx.m.metal), mesh(tube(lo, 0.0016, false, 48), ctx.m.metal));
  const midRow = lo.map((p, i) => p.clone().lerp(hi[i], 0.5).add(V(0, 0, 0.0006)));
  g.add(mesh(tube(midRow.slice(3, -3), 0.0007, false, 48), ctx.m.neon));
  // Arms: the head's hull at eye height, behind the glass ends.
  const center = V(0, yE, (r.z + l.z) / 2 - 0.04);
  const pts = mergePoints([{ cloud: ctx.rig.skin, idx: headIdx(ctx) }, ...ctx.rig.hair.map((cloud) => ({ cloud }))]);
  const ring = hullRing(pts, center, V(0, 1, 0), { halfWidth: 0.008, samples: 72, offset: 0.002, ref: V(1, 0, 0), maxRadius: 0.16 });
  const zEnd = Math.min(lo[0].z, lo[cols - 1].z);
  const arc = ring.filter((p) => p.z < zEnd);
  if (arc.length > 4) {
    arc.sort((a, b) => Math.atan2(a.x, -(a.z - center.z)) - Math.atan2(b.x, -(b.z - center.z)));
    arc.unshift(lo[0].clone().lerp(hi[0], 0.5));
    arc.push(lo[cols - 1].clone().lerp(hi[cols - 1], 0.5));
    g.add(mesh(bandGeometry(arc, V(0, 1, 0), ringOutward(arc, center, V(0, 1, 0)), 0.009, 0.002, false), ctx.m.dark));
  }
  rigid(ctx, "Head", g);
}

function haloRing(ctx: Ctx) {
  const c = ctx.head.center;
  const g = new THREE.Group();
  g.add(mesh(new THREE.TorusGeometry(0.1, 0.0045, 8, 64).rotateX(Math.PI / 2 - 0.18), ctx.m.halo, new THREE.Matrix4().makeTranslation(0, ctx.head.top + 0.07, c.z - 0.03)));
  rigid(ctx, "Head", g);
}

/** Point on the skull's midline at `angle` from straight up (positive towards the back). */
function skullPoint(ctx: Ctx, angle: number): { p: THREE.Vector3; n: THREE.Vector3 } | null {
  const c = V(0, ctx.head.top - 0.095, ctx.head.center.z);
  const dir = V(0, Math.cos(angle), -Math.sin(angle));
  const cl = ctx.rig.skin;
  let best = -1;
  for (const v of headIdx(ctx)) {
    const x = cl.pos[v * 3], y = cl.pos[v * 3 + 1] - c.y, z = cl.pos[v * 3 + 2] - c.z;
    if (Math.abs(x) > 0.012) continue;
    const r = Math.hypot(y, z);
    const cos = (y * dir.y + z * dir.z) / Math.max(1e-6, r);
    if (cos < Math.cos(0.08)) continue;
    best = Math.max(best, r * cos);
  }
  if (best < 0) return null;
  return { p: c.clone().addScaledVector(dir, best), n: dir };
}

/** Mohawk crest: a row of blades from the brow line to the crown, tipped with neon. */
function mohawk(ctx: Ctx) {
  const g = new THREE.Group();
  const top = ctx.lm(10);
  const n = 11;
  const start = top ? Math.atan2(-(top.z - ctx.head.center.z), top.y - (ctx.head.top - 0.095)) + 0.12 : -0.7;
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1);
    const a = start + (2.15 - start) * t;
    const hit = skullPoint(ctx, a);
    if (!hit) continue;
    const h = 0.05 + 0.035 * Math.sin(Math.PI * Math.min(1, t * 1.15));
    const lean = hit.n.clone().applyAxisAngle(V(1, 0, 0), 0.45).normalize();
    const base = hit.p.clone().addScaledVector(hit.n, -0.004);
    const f = frameAt(base.clone().addScaledVector(lean, h / 2), lean, V(1, 0, 0));
    const blade = new THREE.ConeGeometry(0.019, h, 10, 1);
    blade.scale(1, 1, 0.42);
    g.add(mesh(blade, ctx.m.hair, f));
    const tipH = h * 0.26;
    const tip = new THREE.ConeGeometry(0.019 * 0.27, tipH, 10, 1);
    tip.scale(1, 1, 0.45);
    g.add(mesh(tip, ctx.m.neon, frameAt(base.clone().addScaledVector(lean, h - tipH / 2 + 0.0004), lean, V(1, 0, 0))));
  }
  rigid(ctx, "Head", g);
}

/** Hair bun at the crown with a neon-tipped pin through it. */
function bun(ctx: Ctx) {
  const hit = skullPoint(ctx, 1.45);
  if (!hit) return;
  const pts = mergePoints(ctx.rig.hair.map((cloud) => ({ cloud })));
  // Sit on the hair (not the scalp): push out to the hair's surface along the normal.
  let out = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const d = V(pts[i], pts[i + 1], pts[i + 2]).sub(hit.p);
    if (d.clone().addScaledVector(hit.n, -d.dot(hit.n)).length() < 0.02) out = Math.max(out, d.dot(hit.n));
  }
  const c = hit.p.clone().addScaledVector(hit.n, Math.min(0.02, out) + 0.016);
  const f = frameAt(c, hit.n, V(1, 0, 0));
  const g = new THREE.Group();
  const ball = new THREE.SphereGeometry(0.027, 24, 16);
  ball.scale(1, 0.78, 1);
  const hairMat = ctx.m.hair.clone();
  hairMat.color.multiplyScalar(0.6);
  ctx.extra.push(hairMat);
  g.add(mesh(ball, hairMat, f));
  g.add(mesh(new THREE.TorusGeometry(0.025, 0.0075, 10, 32).rotateX(Math.PI / 2), hairMat, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.01, 0))));
  const pin = new THREE.Matrix4().makeRotationZ(Math.PI / 2 - 0.35);
  g.add(mesh(new THREE.CylinderGeometry(0.0013, 0.0013, 0.1, 8), ctx.m.metal, f.clone().multiply(pin)));
  for (const s of [-1, 1]) {
    const tipM = f.clone().multiply(pin).multiply(new THREE.Matrix4().makeTranslation(0, s * 0.05, 0));
    g.add(mesh(new THREE.SphereGeometry(0.003, 10, 8), ctx.m.neon, tipM));
  }
  rigid(ctx, "Head", g);
}

// ---------------------------------------------------------------------------
// Neck, torso, arms, legs
// ---------------------------------------------------------------------------

function neckRing(ctx: Ctx, height: number) {
  const n1 = ctx.bone("Neck1"), n0 = ctx.bone("Neck"), hd = ctx.bone("Head");
  if (!n1 || !n0 || !hd) return null;
  const axis = hd.rest.clone().sub(n0.rest).normalize();
  const center = n0.rest.clone().lerp(n1.rest, height);
  const neckIdx = selectByJoints(ctx.rig.skin, ctx.joints(["Neck", "Neck1"]), 0.3);
  const pts = mergePoints([{ cloud: ctx.rig.skin, idx: neckIdx }]);
  return { axis, center, pts };
}

function ledCollar(ctx: Ctx, grid: PointGrid) {
  const r = neckRing(ctx, 0.75);
  if (!r) return;
  const ring = hullRing(r.pts, r.center, r.axis, { halfWidth: 0.01, samples: 56, offset: 0.0025, maxRadius: 0.09, smooth: 3 });
  const out = ringOutward(ring, r.center, r.axis);
  skinned(ctx, bandGeometry(ring, r.axis, out, 0.02, 0.0045), ctx.m.metal, grid);
  const strip = ring.map((p, i) => p.clone().addScaledVector(out[i], 0.0049));
  skinned(ctx, bandGeometry(strip, r.axis, out, 0.0045, 0.0008), ctx.m.neon, grid);
  // LED dots on the upper and lower edges.
  const dots: THREE.BufferGeometry[] = [];
  for (let i = 0; i < ring.length; i += 4) {
    for (const s of [-1, 1]) {
      const p = ring[i].clone().addScaledVector(out[i], 0.0048).addScaledVector(r.axis, s * 0.0068);
      dots.push(new THREE.SphereGeometry(0.0011, 6, 4).translate(p.x, p.y, p.z));
    }
  }
  const merged = mergeGeometries(dots);
  if (merged) skinned(ctx, merged, ctx.m.neon, grid);
}

function choker(ctx: Ctx, grid: PointGrid) {
  const r = neckRing(ctx, 0.95);
  if (!r) return;
  const ring = hullRing(r.pts, r.center, r.axis, { halfWidth: 0.008, samples: 56, offset: 0.0018, maxRadius: 0.09, smooth: 3 });
  const out = ringOutward(ring, r.center, r.axis);
  skinned(ctx, bandGeometry(ring, r.axis, out, 0.011, 0.0025), ctx.m.accent, grid);
  const front = ring.reduce((a, b) => (b.z > a.z ? b : a));
  const gem = new THREE.OctahedronGeometry(0.0045);
  gem.scale(0.8, 1.3, 0.6);
  gem.translate(front.x, front.y - 0.011, front.z + 0.004);
  skinned(ctx, gem, ctx.m.neon, grid);
}

function scarf(ctx: Ctx, grid: PointGrid) {
  const n0 = ctx.bone("Neck"), s1 = ctx.bone("Spine1"), hd = ctx.bone("Head");
  if (!n0 || !s1 || !hd) return;
  const axis = hd.rest.clone().sub(s1.rest).normalize();
  const center = n0.rest.clone().add(V(0, 0.012, 0));
  const idx = selectByJoints(ctx.rig.skin, ctx.joints(["Neck", "Neck1", "Spine1", "LeftShoulder", "RightShoulder"]), 0.3);
  const pts = mergePoints([{ cloud: ctx.rig.skin, idx }, ...ctx.rig.clothes.map((cloud) => ({ cloud }))]);
  const ring = hullRing(pts, center, axis, { halfWidth: 0.012, samples: 48, offset: 0.011, maxRadius: 0.12, smooth: 4 });
  const knit = ctx.m.cloth.clone();
  knit.color.set(ctx.config.outfit.accent);
  ctx.extra.push(knit);
  const flat = tube(ring, 0.013, true, 72);
  skinned(ctx, flat, knit, grid);
}

function shoulderPlates(ctx: Ctx) {
  for (const side of ["Left", "Right"] as const) {
    // On the clavicle bone, so lowering / swinging the arm doesn't tip the plate.
    const arm = ctx.bone(`${side}Arm`);
    if (!arm || !ctx.bone(`${side}Shoulder`)) continue;
    const s = side === "Left" ? 1 : -1;
    const J = arm.rest.clone().add(V(-s * 0.01, 0.005, 0));
    const dir = V(s * 0.55, 1, 0.02).normalize();
    // Radius: everything (skin + clothes) around the joint in the cap's cone.
    let R = 0.06;
    const scan = (c: RestCloud) => {
      for (let i = 0; i < c.count; i++) {
        const d = V(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]).sub(J);
        const len = d.length();
        if (len > 0.12 || len < 1e-4) continue;
        if (d.dot(dir) / len > Math.cos(0.9)) R = Math.max(R, len);
      }
    };
    scan(ctx.rig.skin);
    ctx.rig.clothes.forEach(scan);
    R += 0.006;
    const f = frameAt(J, dir, V(0, 0, 1));
    const g = new THREE.Group();
    const cap = new THREE.SphereGeometry(R, 28, 12, 0, Math.PI * 2, 0, 1.0);
    cap.scale(1.05, 0.7, 1.15);
    g.add(mesh(cap, ctx.m.accent, f));
    const lame = new THREE.SphereGeometry(R + 0.004, 28, 4, 0, Math.PI * 2, 0.95, 0.22);
    lame.scale(1.05, 0.7, 1.15);
    g.add(mesh(lame, ctx.m.metal, f));
    const rim = new THREE.TorusGeometry((R + 0.004) * Math.sin(1.17), 0.0012, 6, 48).rotateX(Math.PI / 2);
    rim.scale(1.05, 1, 1.15);
    g.add(mesh(rim, ctx.m.neon, f.clone().multiply(new THREE.Matrix4().makeTranslation(0, (R + 0.004) * Math.cos(1.17) * 0.7, 0))));
    rigid(ctx, `${side}Shoulder`, g);
  }
}

/** Radius of a limb around a bone segment (90th percentile of its skin). */
function limbRadius(ctx: Ctx, a: THREE.Vector3, b: THREE.Vector3, boneName: string, from = 0.2, to = 0.8): number {
  const j = ctx.joints([boneName]);
  const ab = b.clone().sub(a);
  const L = ab.length();
  ab.normalize();
  const rs: number[] = [];
  const c = ctx.rig.skin;
  for (let i = 0; i < c.count; i++) {
    if (jointWeight(c, i, j) < 0.5) continue;
    const d = V(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]).sub(a);
    const t = d.dot(ab) / L;
    if (t < from || t > to) continue;
    rs.push(d.addScaledVector(ab, -d.dot(ab)).length());
  }
  if (!rs.length) return 0.035;
  rs.sort((x, y) => x - y);
  return rs[Math.floor(rs.length * 0.9)];
}

/** Rigid hardware of the cyber arm (the plating itself is in the skin). */
function cyberArmHardware(ctx: Ctx) {
  const fa = ctx.bone("RightForeArm"), hand = ctx.bone("RightHand");
  if (!fa || !hand) return;
  const a = fa.rest, b = hand.rest;
  const dir = b.clone().sub(a).normalize();
  const L = a.distanceTo(b);
  const r = limbRadius(ctx, a, b, "RightForeArm", 0.25, 0.75);
  const g = new THREE.Group();
  // Pistons along the outer (top) side of the forearm.
  const [u, v] = basisAround(dir, V(0, 1, 0));
  for (const ang of [-0.5, 0.5]) {
    const off = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang)).multiplyScalar(r + 0.0035);
    const p0 = a.clone().addScaledVector(dir, L * 0.18).add(off), p1 = a.clone().addScaledVector(dir, L * 0.82).add(off);
    const mid = p0.clone().lerp(p1, 0.5);
    g.add(mesh(new THREE.CylinderGeometry(0.0024, 0.0024, L * 0.64, 8), ctx.m.metal, frameAt(mid, dir)));
    g.add(mesh(new THREE.CylinderGeometry(0.0034, 0.0034, L * 0.22, 8), ctx.m.dark, frameAt(p0.clone().addScaledVector(dir, L * 0.11), dir)));
    g.add(mesh(new THREE.SphereGeometry(0.0022, 8, 6), ctx.m.neon, frameAt(p1, dir)));
  }
  rigid(ctx, "RightForeArm", g);
}

function torsoGrid(ctx: Ctx): PointGrid {
  const torso = ctx.joints(["Hips", "LowerBack", "Spine", "Spine1", "Neck", "LeftShoulder", "RightShoulder", "LHipJoint", "RHipJoint"]);
  return new PointGrid(ctx.rig.skin, 0.03, (i) => jointWeight(ctx.rig.skin, i, torso) > 0.5);
}

function torsoPoints(ctx: Ctx): Float32Array {
  const limbs = ctx.joints([
    "LeftArm", "LeftForeArm", "LeftHand", "LThumb", "LeftFingerBase", "LeftHandFinger1",
    "RightArm", "RightForeArm", "RightHand", "RThumb", "RightFingerBase", "RightHandFinger1",
    "Neck1", "Head",
  ]);
  const keep = (c: RestCloud) => {
    const idx: number[] = [];
    for (let i = 0; i < c.count; i++) if (jointWeight(c, i, limbs) < 0.3) idx.push(i);
    return idx;
  };
  return mergePoints([{ cloud: ctx.rig.skin, idx: keep(ctx.rig.skin) }, ...ctx.rig.clothes.map((cloud) => ({ cloud, idx: keep(cloud) }))]);
}

/** Techwear: crossed harness straps, a belt with neon trim and a chest buckle. */
function techwear(ctx: Ctx, grid: PointGrid) {
  const hips = ctx.bone("Hips"), sp1 = ctx.bone("Spine1"), la = ctx.bone("LeftArm"), ra = ctx.bone("RightArm");
  if (!hips || !sp1 || !la || !ra) return;
  const pts = torsoPoints(ctx);
  const torsoZ = (hips.rest.z + sp1.rest.z) / 2;
  const fronts: THREE.Vector3[] = [];
  for (const s of [1, -1]) {
    const shoulderX = (s > 0 ? la : ra).rest.x * 0.62;
    const shoulderTop = V(shoulderX, (s > 0 ? la : ra).rest.y + 0.04, torsoZ);
    const hip = V(-s * 0.12, hips.rest.y + 0.06, torsoZ);
    const along = shoulderTop.clone().sub(hip).normalize();
    const axis = new THREE.Vector3().crossVectors(along, V(0, 0, 1)).normalize();
    const center = shoulderTop.clone().lerp(hip, 0.5);
    const ring = hullRing(pts, center, axis, { halfWidth: 0.01, samples: 96, offset: 0.0035, maxRadius: 0.4, smooth: 3 });
    const out = ringOutward(ring, center, axis);
    skinned(ctx, bandGeometry(ring, axis, out, 0.03, 0.003), ctx.m.dark, grid);
    const edge = ring.map((p, i) => p.clone().addScaledVector(out[i], 0.0032).addScaledVector(axis, 0.0135));
    skinned(ctx, ribbonStrip(edge, out, 0.002), ctx.m.neon, grid);
    fronts.push(...ring.filter((p) => p.z > torsoZ && Math.abs(p.x) < 0.03 && p.y > hips.rest.y + 0.15));
  }
  // Buckle where the straps cross on the chest.
  if (fronts.length) {
    const c = fronts.reduce((a, b) => a.add(b), V()).multiplyScalar(1 / fronts.length);
    const z = surfaceZ(pts, c.x, c.y, 0.02);
    const p = V(c.x, c.y, (Number.isFinite(z) ? z : c.z) + 0.009);
    const plate = new THREE.BoxGeometry(0.048, 0.048, 0.008).rotateZ(Math.PI / 4).translate(p.x, p.y, p.z);
    skinned(ctx, plate, ctx.m.metal, grid);
    skinned(ctx, new THREE.TorusGeometry(0.012, 0.0016, 6, 28).translate(p.x, p.y, p.z + 0.0045), ctx.m.neon, grid);
  }
  belt(ctx, grid, pts, hips.rest.y + 0.075);
}

function ribbonStrip(points: THREE.Vector3[], out: THREE.Vector3[], width: number): THREE.BufferGeometry {
  const across = points.map((p, i) => {
    const t = points[(i + 1) % points.length].clone().sub(points[(i - 1 + points.length) % points.length]);
    return new THREE.Vector3().crossVectors(t, out[i]).normalize();
  });
  return bandGeometry(points, across, out, width, 0.0006);
}

function belt(ctx: Ctx, grid: PointGrid, pts: Float32Array, y: number) {
  const center = V(0, y, 0.02);
  const ring = hullRing(pts, center, V(0, 1, 0), { halfWidth: 0.012, samples: 72, offset: 0.003, maxRadius: 0.3, ref: V(0, 0, 1), smooth: 3 });
  const out = ringOutward(ring, center, V(0, 1, 0));
  skinned(ctx, bandGeometry(ring, V(0, 1, 0), out, 0.038, 0.004), ctx.m.accent, grid);
  const trim = ring.map((p, i) => p.clone().addScaledVector(out[i], 0.0043).add(V(0, -0.012, 0)));
  skinned(ctx, bandGeometry(trim, V(0, 1, 0), out, 0.003, 0.0006), ctx.m.neon, grid);
  const front = ring.reduce((a, b) => (b.z > a.z ? b : a));
  skinned(ctx, new THREE.BoxGeometry(0.05, 0.03, 0.007).translate(front.x, front.y, front.z + 0.006), ctx.m.metal, grid);
}

/** Hoodie: the hood bunched behind the neck, and drawstrings. */
function hood(ctx: Ctx, grid: PointGrid) {
  const n0 = ctx.bone("Neck"), hd = ctx.bone("Head"), s1 = ctx.bone("Spine1");
  if (!n0 || !hd || !s1) return;
  const axis = hd.rest.clone().sub(s1.rest).normalize();
  const center = n0.rest.clone().add(V(0, 0.005, 0));
  const pts = torsoPoints(ctx);
  const neckIdx = selectByJoints(ctx.rig.skin, ctx.joints(["Neck", "Neck1"]), 0.3);
  const all = new Float32Array([...pts, ...mergePoints([{ cloud: ctx.rig.skin, idx: neckIdx }])]);
  const ring = hullRing(all, center, axis, { halfWidth: 0.015, samples: 48, offset: 0.012, maxRadius: 0.13, smooth: 3 });
  const backArc = ring.filter((p) => p.z < center.z + 0.025);
  backArc.sort((a, b) => Math.atan2(a.x, -(a.z - center.z)) - Math.atan2(b.x, -(b.z - center.z)));
  if (backArc.length > 4) {
    // The hood: a thick roll behind the neck, rising at the back.
    const roll = backArc.map((p) => {
      const back = Math.max(0, center.z - p.z) / 0.08;
      return p.clone().add(V(0, 0.02 + 0.035 * back, -0.012 * back));
    });
    const tg = tube(roll, 0.028, false, 48);
    tg.scale(1, 1, 1);
    skinned(ctx, tg, ctx.m.cloth, grid);
  }
  // Drawstrings hanging from the collar front.
  const front = ring.filter((p) => p.z > center.z + 0.03);
  for (const s of [-1, 1]) {
    const top = front.reduce<THREE.Vector3 | null>((a, b) => (Math.abs(b.x - s * 0.035) < Math.abs((a?.x ?? 1e3) - s * 0.035) ? b : a), null);
    if (!top) continue;
    const zc = surfaceZ(pts, top.x, top.y - 0.15, 0.025);
    const end = V(top.x + s * 0.004, top.y - 0.15, (Number.isFinite(zc) ? zc : top.z) + 0.004);
    const mid = top.clone().lerp(end, 0.5).add(V(0, 0, 0.006));
    skinned(ctx, tube([top, mid, end], 0.0018, false, 16), ctx.m.accent, grid);
    skinned(ctx, new THREE.CylinderGeometry(0.0028, 0.0028, 0.014, 8).translate(end.x, end.y - 0.007, end.z), ctx.m.metal, grid);
  }
}

/** Cargo pockets on the outer thighs. */
function cargoPockets(ctx: Ctx) {
  for (const side of ["Left", "Right"] as const) {
    const up = ctx.bone(`${side}UpLeg`), knee = ctx.bone(`${side}Leg`);
    if (!up || !knee) continue;
    const s = side === "Left" ? 1 : -1;
    const axis = knee.rest.clone().sub(up.rest).normalize();
    const mid = up.rest.clone().lerp(knee.rest, 0.45);
    const lateral = V(s, 0, 0.15).normalize();
    let best: THREE.Vector3 | null = null, bd = -Infinity;
    const scan = (c: RestCloud) => {
      for (let i = 0; i < c.count; i++) {
        const d = V(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]).sub(mid);
        if (Math.abs(d.dot(axis)) > 0.03 || d.length() > 0.15) continue;
        const k = d.dot(lateral);
        if (k > bd) { bd = k; best = d.add(mid); }
      }
    };
    scan(ctx.rig.skin);
    ctx.rig.clothes.forEach(scan);
    if (!best) continue;
    const p = best as THREE.Vector3;
    const n = lateral.clone().addScaledVector(axis, -lateral.dot(axis)).normalize();
    // Local frame: y up the leg, z out of the thigh.
    const yAx = axis.clone().negate();
    const xAx = new THREE.Vector3().crossVectors(yAx, n).normalize();
    const frame = new THREE.Matrix4().makeBasis(xAx, yAx, n).setPosition(p.clone().addScaledVector(n, 0.012));
    const g = new THREE.Group();
    g.add(mesh(roundedBox(0.085, 0.11, 0.022, 0.006), ctx.m.cloth, frame));
    g.add(mesh(roundedBox(0.09, 0.036, 0.026, 0.005), ctx.m.accent, frame.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.042, 0.002))));
    g.add(mesh(new THREE.BoxGeometry(0.07, 0.0025, 0.002), ctx.m.neon, frame.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.0235, 0.0152))));
    g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.003, 12).rotateX(Math.PI / 2), ctx.m.metal, frame.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.034, 0.0158))));
    rigid(ctx, `${side}UpLeg`, g);
  }
}

function roundedBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 2, curveSegments: 4 });
  g.translate(0, 0, -d / 2);
  return g;
}

/** Concatenate non-indexed or indexed geometries with the same attributes (position + normal). */
function mergeGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (!list.length) return null;
  const pos: number[] = [], nrm: number[] = [];
  for (const g0 of list) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    const p = g.getAttribute("position"), n = g.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) nrm.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    if (g !== g0) g.dispose();
    g0.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  if (nrm.length === pos.length) out.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  else out.computeVertexNormals();
  return out;
}

// ---------------------------------------------------------------------------

/** Scalp hairline in rest space from the face map (or the head box). */
function scalpParams(ctx: Ctx): CyberSkinParams["scalp"] {
  const plan = hairPlan(ctx.config.hair.style);
  const top = ctx.lm(10);
  // Under a hair asset only the crown is tinted (its own hairline varies per
  // asset and must not show as a band); the mohawk shaves down to the brow line.
  const lift = plan.asset ? 0.02 : -0.004;
  const frontY = top ? top.y + lift : ctx.head.top - 0.075;
  const frontZ = top ? top.z : ctx.head.center.z + 0.09;
  // Roots read darker than the hair's average colour.
  const color = new THREE.Color(ctx.config.hair.color).multiplyScalar(plan.asset ? 0.5 : 0.8);
  return { frontY, frontZ, slope: 0.42, color, strength: plan.asset ? 0.92 : 0.5 };
}

/**
 * Build everything `config` asks for on a realistic vessel. `rig` from
 * `humanRig(root, faceMap)`; the result's pieces are not mounted yet.
 */
export function buildCyberware(rig: HumanRig, config: VesselConfig): CyberBuild {
  const m = materials(config);
  const pieces: Piece[] = [];
  const geos: THREE.BufferGeometry[] = [];
  const jointsOf = (names: string[]) => new Set(names.map((n) => rig.bones.get(n)?.index).filter((i): i is number => i !== undefined));
  const headJ = jointsOf(["Head"]);
  const headIdxs = selectByJoints(rig.skin, headJ, 0.5);
  const headPts = mergePoints([{ cloud: rig.skin, idx: headIdxs }]);
  const box = new THREE.Box3();
  for (let i = 0; i < headPts.length; i += 3) box.expandByPoint(V(headPts[i], headPts[i + 1], headPts[i + 2]));
  // Front-facing cloud for height fields: face skin + eyes/lashes are part of the body or tiny; skin is enough.
  const face = rig.face;
  const ctx: Ctx = {
    rig,
    config,
    m,
    pieces,
    geos,
    extra: [],
    joints: jointsOf,
    bone: (n) => rig.bones.get(n),
    lm: (i) => {
      const p = face?.[i];
      return p ? V(p[0], p[1], p[2]) : null;
    },
    head: {
      center: box.getCenter(V()),
      top: box.max.y,
      back: box.min.z,
      pts: headPts,
      surface: new Surface(rig.skin, (i) => jointWeight(rig.skin, i, headJ) > 0.3, 0.015),
      frontPts: headPts,
    },
  };
  headIdxCache = { rig, idx: headIdxs };

  const has = (a: string) => config.accessories.includes(a);
  const segs: CyberSkinParams["faceSegments"] = [];
  const plan = hairPlan(config.hair.style);
  let grid: PointGrid | null = null;
  const bodyGrid = () => (grid ??= new PointGrid(rig.skin, 0.03));
  let tGrid: PointGrid | null = null;
  const tg = () => (tGrid ??= torsoGrid(ctx));

  if (has("face-implants")) faceImplants(ctx, segs);
  if (has("neon-tattoos")) faceTattoo(ctx, segs);
  if (has("data-jack")) dataJack(ctx);
  if (has("ear-antenna")) earAntenna(ctx);
  if (has("respirator")) respirator(ctx);
  if (has("circlet")) circlet(ctx);
  if (has("earrings")) earrings(ctx);
  if (has("visor")) visor(ctx);
  if (has("halo-ring")) haloRing(ctx);
  if (plan.addon === "mohawk") mohawk(ctx);
  if (plan.addon === "bun") bun(ctx);
  if (has("led-collar")) ledCollar(ctx, bodyGrid());
  if (has("choker")) choker(ctx, bodyGrid());
  if (has("scarf")) scarf(ctx, bodyGrid());
  if (has("shoulder-plates")) shoulderPlates(ctx);
  if (has("cyber-arm")) cyberArmHardware(ctx);
  if (config.outfit.top === "techwear") techwear(ctx, tg());
  if (config.outfit.top === "hoodie") hood(ctx, tg());
  if (config.outfit.bottom === "cargo") cargoPockets(ctx);

  // Skin-level effects.
  const arm = ["RightArm", "RightForeArm", "RightHand"].map((n) => rig.bones.get(n));
  const tip = rig.bones.get("RightHandFinger1");
  const tat = ["LeftForeArm", "LeftHand"].map((n) => rig.bones.get(n));
  let skin: CyberSkinParams | null = null;
  const wantArm = has("cyber-arm") && arm.every(Boolean);
  const wantTat = has("neon-tattoos") && tat.every(Boolean);
  if (wantArm || wantTat || segs.length || plan.asset || plan.addon === "mohawk") {
    const hand = arm[2]?.rest ?? V();
    const tipP = tip ? tip.rest.clone().add(tip.rest.clone().sub(hand).normalize().multiplyScalar(0.07)) : hand.clone();
    skin = {
      armJoints: wantArm ? [...jointsOf(["RightArm", "RightForeArm", "RightHand", "RThumb", "RightFingerBase", "RightHandFinger1"])] : [],
      armChain: [arm[0]?.rest ?? V(), arm[1]?.rest ?? V(), hand, tipP],
      armStart: 0.075,
      tattooJoints: wantTat ? [...jointsOf(["LeftForeArm"])] : [],
      tattooAxis: [tat[0]?.rest ?? V(), tat[1]?.rest ?? V()],
      headJoints: [...headJ],
      faceSegments: segs,
      scalp: scalpParams(ctx),
      chrome: new THREE.Color(0.5, 0.53, 0.58).lerp(new THREE.Color(config.outfit.accent), 0.2),
      neon: new THREE.Color(neonOf(config)),
      glow: 1.6 + config.effects.glow * 1.4,
    };
  }

  const own = Object.values(m);
  const extra: THREE.Material[] = ctx.extra;
  for (const p of pieces) p.object.traverse((o) => {
    if (isMesh(o) && o.userData.ownMaterial) extra.push(o.material as THREE.Material);
  });
  return {
    pieces,
    skin,
    neonMaterials: [m.neon, m.halo],
    dispose: () => {
      geos.forEach((g) => g.dispose());
      own.forEach((x) => x.dispose());
      extra.forEach((x) => x.dispose());
    },
  };
}
