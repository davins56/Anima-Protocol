/**
 * three.js side of the living face (maths in ./faceLife, ./mouthLife): adds
 * blink and mouth shapes to the body, a blink shape to the lashes and
 * eye-turn shapes to the eyeballs, as morph
 * targets on cloned geometry (the shared GLB cache is never touched), and
 * drives them each frame.
 *
 * Positions are taken in the body's root space at build time (root not yet
 * parented or posed), the same space as the GLB face map.
 */
import * as THREE from "three";
import { evaluateFaceFit, insideFitBounds, type FaceFit, type FaceMap } from "./faceFit";
import type { HumanParts } from "./humanFace";
import { mouthDeltas, mouthShape, type MouthWeights } from "./mouthLife";
import { blinkDeltas, eyeInfluences, eyeShapes, eyeTurnDeltas, gazeAngles, seededRandom, EyeLife, type V3 } from "./faceLife";

type Morphed = { mesh: THREE.Mesh; index: number };

export type FaceRig = {
  /**
   * Look toward `target` (world space; null = straight ahead), blink and
   * dart; `mouth` = talking shape weights (null = closed). `still`
   * (reduced motion): blinks and talking only, eyes stay ahead.
   */
  update: (dt: number, target: THREE.Vector3 | null, mouth?: MouthWeights | null, still?: boolean) => void;
  /** Whether the body got mouth shapes. */
  canTalk: boolean;
  /** Frees what the rig made besides cloned geometry (mouth interior). */
  dispose: () => void;
};

/** Root-space positions of a mesh (rest pose). */
function rootPositions(mesh: THREE.Mesh): Float32Array {
  const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
  const out = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  return out;
}

/** Adds root-space deltas as relative morph targets (mesh-local); returns their indices. */
function addMorphs(mesh: THREE.Mesh, owned: Set<THREE.BufferGeometry>, deltas: Float32Array[]): number[] {
  if (!owned.has(mesh.geometry)) {
    mesh.geometry = mesh.geometry.clone();
    owned.add(mesh.geometry);
  }
  const g = mesh.geometry;
  const linear = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
  const v = new THREE.Vector3();
  const list = (g.morphAttributes.position ??= []);
  g.morphTargetsRelative = true;
  const first = list.length;
  for (const d of deltas) {
    const local = new Float32Array(d.length);
    for (let i = 0; i < d.length; i += 3) {
      v.set(d[i], d[i + 1], d[i + 2]).applyMatrix3(linear);
      local[i] = v.x;
      local[i + 1] = v.y;
      local[i + 2] = v.z;
    }
    list.push(new THREE.BufferAttribute(local, 3));
  }
  mesh.updateMorphTargets();
  return deltas.map((_, k) => first + k);
}

const moves = (d: Float32Array) => d.some((x) => x !== 0);

function fittedShapes(map: FaceMap, fit: FaceFit | null): FaceMap {
  if (!fit) return map;
  const out = new Float64Array(8);
  return map.map((p) => {
    if (!p || !insideFitBounds(fit, p[0], p[1], p[2])) return p;
    evaluateFaceFit(fit, p[0], p[1], p[2], out);
    return [p[0] + out[0], p[1] + out[1], p[2] + out[2]] as V3;
  });
}

/**
 * Build the face shapes. Call after the photo fit (pass the same `fit`) and
 * before posing; returns null when the body has no usable face map. Geometry
 * it clones is added to `ownedGeometries` for the caller to dispose.
 */
export function buildFaceRig(
  root: THREE.Object3D,
  parts: HumanParts,
  map: FaceMap,
  fit: FaceFit | null,
  ownedGeometries: Set<THREE.BufferGeometry>,
  opts: { seed: number },
): FaceRig | null {
  root.updateMatrixWorld(true);
  const shapes = eyeShapes(fittedShapes(map, fit));
  if (!shapes) return null;

  const blinks: Morphed[] = [];
  for (const mesh of [parts.body, ...parts.lashes]) {
    const d = blinkDeltas(rootPositions(mesh), shapes);
    if (!moves(d)) continue;
    blinks.push({ mesh, index: addMorphs(mesh, ownedGeometries, [d])[0] });
  }

  // Eyeballs: split by side, pivot = centre of each eyeball's vertices.
  const turns: { mesh: THREE.Mesh; yaw: number; pitch: number }[] = [];
  const pivots: V3[] = [];
  for (const mesh of parts.eyes) {
    const p = rootPositions(mesh);
    const n = p.length / 3;
    const side = new Uint8Array(n);
    // Pivot = centre of each eyeball's bounding box (the mesh is denser at the front).
    const lo = [
      [Infinity, Infinity, Infinity],
      [Infinity, Infinity, Infinity],
    ];
    const hi = [
      [-Infinity, -Infinity, -Infinity],
      [-Infinity, -Infinity, -Infinity],
    ];
    for (let i = 0; i < n; i++) {
      const s = p[i * 3] >= 0 ? 0 : 1;
      side[i] = s;
      for (let k = 0; k < 3; k++) {
        lo[s][k] = Math.min(lo[s][k], p[i * 3 + k]);
        hi[s][k] = Math.max(hi[s][k], p[i * 3 + k]);
      }
    }
    const piv = [0, 1].map((s) => (Number.isFinite(lo[s][0]) ? ([0, 1, 2].map((k) => (lo[s][k] + hi[s][k]) / 2) as V3) : null));
    if (!piv[0] || !piv[1]) continue;
    pivots.push(piv[0], piv[1]);
    const { yaw, pitch } = eyeTurnDeltas(p, side, piv as V3[]);
    const [iy, ip] = addMorphs(mesh, ownedGeometries, [yaw, pitch]);
    turns.push({ mesh, yaw: iy, pitch: ip });
  }
  // Mouth: jaw open, wide and round on the body.
  let mouthIdx: { open: number; wide: number; round: number } | null = null;
  const mouth = mouthShape(fittedShapes(map, fit));
  if (mouth) {
    const d = mouthDeltas(rootPositions(parts.body), mouth);
    if (moves(d.open)) {
      const [open, wide, round] = addMorphs(parts.body, ownedGeometries, [d.open, d.wide, d.round]);
      mouthIdx = { open, wide, round };
    }
  }
  if (!blinks.length && !turns.length && !mouthIdx) return null;

  // Gaze is measured in the head's rest frame: world → head (now) → rest.
  const head = root.getObjectByName("Head") ?? null;
  const headRest = head ? head.matrixWorld.clone() : null;
  const mid: V3 = pivots.length
    ? ([0, 1, 2].map((k) => pivots.reduce((sum, p) => sum + p[k], 0) / pivots.length) as V3)
    : [(shapes[0].cx + shapes[1].cx) / 2, (shapes[0].upperY + shapes[1].lowerY) / 2, shapes[0].frontZ];
  const toRest = new THREE.Matrix4();
  const local = new THREE.Vector3();
  const life = new EyeLife(seededRandom(opts.seed || 1));
  const gaze = { yaw: 0, pitch: 0 };

  return {
    canTalk: !!mouthIdx,
    dispose: () => {},
    update(dt, target, talk, still = false) {
      life.still = still;
      const f = life.update(dt);
      let want = { yaw: 0, pitch: 0 };
      if (target && !still && head && headRest) {
        toRest.copy(head.matrixWorld).invert().premultiply(headRest);
        local.copy(target).applyMatrix4(toRest);
        want = gazeAngles(mid, [local.x, local.y, local.z]) ?? want;
      }
      const goalYaw = want.yaw + f.dartYaw;
      const goalPitch = want.pitch + f.dartPitch;
      // A big gaze shift comes with a blink, as it does in people.
      if (Math.abs(goalYaw - gaze.yaw) > 0.35) life.blinkNow();
      const k = 1 - Math.exp(-28 * Math.min(dt, 0.1));
      gaze.yaw += (goalYaw - gaze.yaw) * k;
      gaze.pitch += (goalPitch - gaze.pitch) * k;
      const inf = eyeInfluences(gaze.yaw, gaze.pitch);
      for (const t of turns) {
        const m = t.mesh.morphTargetInfluences;
        if (!m) continue;
        m[t.yaw] = inf.yaw;
        m[t.pitch] = inf.pitch;
      }
      // Upper lids follow the eyes down a little.
      const lid = Math.min(1, f.blink + Math.max(0, -inf.pitch) * 0.3);
      for (const b of blinks) {
        const m = b.mesh.morphTargetInfluences;
        if (m) m[b.index] = lid;
      }
      const bm = parts.body.morphTargetInfluences;
      if (mouthIdx && bm) {
        bm[mouthIdx.open] = talk?.open ?? 0;
        bm[mouthIdx.wide] = talk?.wide ?? 0;
        bm[mouthIdx.round] = talk?.round ?? 0;
      }
    },
  };
}
