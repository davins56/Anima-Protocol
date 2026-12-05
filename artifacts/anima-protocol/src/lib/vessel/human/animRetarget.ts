/**
 * Retarget the shared locomotion clips (public/vessels/humans/anims.json,
 * built by scripts/vessel-humans/build_anims.py from CMU motion capture) onto
 * a cmu_mb body.
 *
 * The asset stores, per frame and bone, the bone's world-space rotation away
 * from the CMU rest pose (a T-pose) plus that subject's rest bone directions.
 * Our bodies rest in an A-pose with different proportions, so per bone:
 *
 *   A   = shortest rotation from the CMU rest direction to this body's rest
 *         direction (bones point along their local +Y in the export)
 *   W   = G · A⁻¹ · T0          (T0: this body's rest world rotation)
 *   q   = W(parent)⁻¹ · W       (the bone's local quaternion track)
 *
 * so every bone points where the mocap bone points, with the body's own twist
 * and lengths (a few structural bones keep their own rest relation, see
 * KEEP_REST). The hips get a position track: horizontal sway and vertical bob
 * in "hip heights" (hips above the ball of the foot, legs straight) scaled to
 * this body.
 * Rotations only + scaled hips: works for the female and male bodies alike.
 */
import * as THREE from "three";

export type AnimClipData = {
  name: string;
  frames: number;
  duration: number;
  /** Natural ground speed in hip heights per second (0 = in place). */
  speed: number;
  speedMps?: number;
  source?: string;
  /** base64 int16 LE, frames × bones × (x, y, z, w) / 32767. */
  rot: string;
  /** base64 int16 LE, frames × (x, y, z) / 10000, in hip heights. */
  hips: string;
  /** CMU rest direction of each bone (same order as `bones`). */
  restDirs: [number, number, number][];
};

export type AnimData = {
  version: number;
  fps: number;
  credit?: string;
  bones: string[];
  clips: AnimClipData[];
};

export type RetargetedClip = {
  clip: THREE.AnimationClip;
  /** Natural ground speed in the body's own (unscaled) units per second. */
  speed: number;
  duration: number;
};

export function decodeInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    out[i] = v >= 0x8000 ? v - 0x10000 : v;
  }
  return out;
}

export function isAnimData(x: unknown): x is AnimData {
  const d = x as AnimData | null;
  return !!d && d.version === 1 && Array.isArray(d.bones) && Array.isArray(d.clips) && typeof d.fps === "number";
}

type Rest = {
  bone: THREE.Object3D;
  /** Rest rotation in root space. */
  world: THREE.Quaternion;
  pos: THREE.Vector3;
  /** Rest direction (local +Y) in root space. */
  dir: THREE.Vector3;
};

const Y = new THREE.Vector3(0, 1, 0);

/**
 * Structural bones that keep this body's own rest relation to their parent:
 * the CMU clavicles / hip joints are (nearly) fixed and sit differently from
 * MakeHuman's (copying their direction shrugs the shoulders), and the mocap
 * hand / finger channels are coarse.
 */
export const KEEP_REST = new Set([
  "LHipJoint",
  "RHipJoint",
  "LeftShoulder",
  "RightShoulder",
  "LeftFingerBase",
  "LeftHandFinger1",
  "LThumb",
  "RightFingerBase",
  "RightHandFinger1",
  "RThumb",
]);

/** Rest transforms of the rig bones relative to `root` (root must be at rest). */
function readRest(root: THREE.Object3D, names: string[]): Map<string, Rest> {
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();
  const out = new Map<string, Rest>();
  const m = new THREE.Matrix4();
  const s = new THREE.Vector3();
  for (const name of names) {
    const bone = root.getObjectByName(name);
    if (!bone) continue;
    m.multiplyMatrices(rootInv, bone.matrixWorld);
    const pos = new THREE.Vector3();
    const world = new THREE.Quaternion();
    m.decompose(pos, world, s);
    out.set(name, { bone, world, pos, dir: Y.clone().applyQuaternion(world).normalize() });
  }
  return out;
}

function parentWorld(node: THREE.Object3D, root: THREE.Object3D): { quat: THREE.Quaternion; inv: THREE.Matrix4 } {
  const p = node.parent;
  const m = new THREE.Matrix4();
  if (p && p !== root) {
    root.updateMatrixWorld(true);
    m.multiplyMatrices(root.matrixWorld.clone().invert(), p.matrixWorld);
  }
  const q = new THREE.Quaternion();
  m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return { quat: q, inv: m.clone().invert() };
}

const LEG = ["Hips", "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase"];

/**
 * Hips above the ball-of-foot joint with the legs straight down (thigh and
 * shin vertical), in the body's own units: the same measure the clip builder
 * uses for the mocap skeleton, so splayed rest legs don't lift the body.
 */
function legHeight(rest: Map<string, Rest>): number {
  const [hips, upLeg, leg, foot, toe] = LEG.map((n) => rest.get(n));
  if (!hips || !upLeg || !leg || !foot || !toe) return 0;
  return hips.pos.y - upLeg.pos.y + upLeg.pos.distanceTo(leg.pos) + leg.pos.distanceTo(foot.pos) + foot.pos.y - toe.pos.y;
}

/** Hip height (see legHeight) of a cmu_mb body at rest. */
export function restHipHeight(root: THREE.Object3D): number {
  return legHeight(readRest(root, LEG));
}

/**
 * Build three.js clips for `root` (a cmu_mb body in its rest pose: the
 * untouched source scene, not a posed clone). Tracks are bound by bone name, so
 * the clips play on any clone of it. Bones the body lacks are skipped.
 */
export function retargetClips(data: AnimData, root: THREE.Object3D): RetargetedClip[] {
  const rest = readRest(root, data.bones);
  const hipsRest = rest.get("Hips");
  const toeRest = rest.get("LeftToeBase");
  const hipHeight = legHeight(rest);
  if (!hipsRest || !toeRest || !(hipHeight > 0)) return [];
  const index = new Map(data.bones.map((b, i) => [b, i]));
  const hipsParent = parentWorld(hipsRest.bone, root);

  // Leg chains for the floor check (world positions from the animated rotations).
  const chains = [["Hips", "LHipJoint", "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase"], ["Hips", "RHipJoint", "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"]].map((names) =>
    names.map((n) => ({ i: index.get(n) ?? -1, offset: rest.get(n)?.bone.position.clone() ?? new THREE.Vector3() })),
  );
  const fk = new THREE.Vector3();
  const off = new THREE.Vector3();
  /** Lowest ball-of-foot joint (root space) for hips at `hipsAt` and these bone rotations. */
  const lowestToe = (hipsAt: THREE.Vector3, world: THREE.Quaternion[]) => {
    let low = Infinity;
    for (const chain of chains) {
      if (chain.some((c) => c.i < 0)) continue;
      fk.copy(hipsAt);
      for (let k = 1; k < chain.length; k++) fk.add(off.copy(chain[k].offset).applyQuaternion(world[chain[k - 1].i]));
      low = Math.min(low, fk.y);
    }
    return low;
  };

  // Parent rotation used when a bone's parent isn't animated (the armature).
  const staticParent = new Map<string, THREE.Quaternion>();
  for (const [name, r] of rest) {
    const p = r.bone.parent;
    if (!p || !index.has(p.name) || !rest.has(p.name)) staticParent.set(name, parentWorld(r.bone, root).quat);
  }

  return data.clips.map((c) => {
    const rot = decodeInt16(c.rot);
    const hips = decodeInt16(c.hips);
    const nb = data.bones.length;
    const frames = c.frames;
    // Per bone: A⁻¹ · T0 (constant across frames).
    const post = data.bones.map((name, j) => {
      const r = rest.get(name);
      if (!r) return null;
      const d = c.restDirs[j];
      const src = new THREE.Vector3(d[0], d[1], d[2]);
      const a = src.lengthSq() > 1e-8 ? new THREE.Quaternion().setFromUnitVectors(src.normalize(), r.dir) : new THREE.Quaternion();
      return a.invert().multiply(r.world);
    });
    const times = new Float32Array(frames + 1);
    for (let f = 0; f <= frames; f++) times[f] = f / data.fps;
    const values = data.bones.map(() => new Float32Array((frames + 1) * 4));
    const hipsPos = new Float32Array((frames + 1) * 3);
    const world: THREE.Quaternion[] = data.bones.map(() => new THREE.Quaternion());
    const g = new THREE.Quaternion();
    const local = new THREE.Quaternion();
    const prevLocal: THREE.Quaternion[] = data.bones.map(() => new THREE.Quaternion());
    const p = new THREE.Vector3();
    const toeLow = new Float32Array(frames);
    // Bones listed parent-first in the asset (Hips first), so parents resolve first.
    for (let f = 0; f <= frames; f++) {
      const src = f % frames;
      for (let j = 0; j < nb; j++) {
        const k = (src * nb + j) * 4;
        g.set(rot[k] / 32767, rot[k + 1] / 32767, rot[k + 2] / 32767, rot[k + 3] / 32767).normalize();
        const pj = post[j];
        if (!pj) continue;
        world[j].copy(g).multiply(pj);
      }
      for (let j = 0; j < nb; j++) {
        const name = data.bones[j];
        const r = rest.get(name);
        if (!r) continue;
        const parentName = r.bone.parent?.name ?? "";
        const pi = index.get(parentName);
        const pw = pi != null && rest.has(parentName) ? world[pi] : staticParent.get(name)!;
        if (KEEP_REST.has(name)) {
          local.copy(r.bone.quaternion);
          world[j].copy(pw).multiply(local);
        } else {
          local.copy(pw).invert().multiply(world[j]);
        }
        // Sign-continuous over time so interpolation takes the short way.
        if (f > 0 && local.dot(prevLocal[j]) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
        prevLocal[j].copy(local);
        values[j].set([local.x, local.y, local.z, local.w], f * 4);
      }
      const h = src * 3;
      p.set(hipsRest.pos.x + (hips[h] / 10000) * hipHeight, toeRest.pos.y + (hips[h + 1] / 10000) * hipHeight, hipsRest.pos.z + (hips[h + 2] / 10000) * hipHeight);
      hipsPos.set([p.x, p.y, p.z], f * 3);
      if (f < frames) toeLow[f] = lowestToe(p, world);
    }
    // Feet on the floor: the planted ball-of-foot joint sits at its rest height
    // (bone proportions and foot pitch differ from the mocap subject's).
    const sorted = Array.from(toeLow).sort((a, b) => a - b);
    const ground = sorted[Math.floor(sorted.length * 0.05)] ?? toeRest.pos.y;
    const lift = Number.isFinite(ground) ? toeRest.pos.y - ground : 0;
    for (let f = 0; f <= frames; f++) {
      p.set(hipsPos[f * 3], hipsPos[f * 3 + 1] + lift, hipsPos[f * 3 + 2]).applyMatrix4(hipsParent.inv);
      hipsPos.set([p.x, p.y, p.z], f * 3);
    }
    const tracks: THREE.KeyframeTrack[] = [];
    data.bones.forEach((name, j) => {
      if (rest.has(name)) tracks.push(new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, values[j]));
    });
    tracks.push(new THREE.VectorKeyframeTrack("Hips.position", times, hipsPos));
    const duration = frames / data.fps;
    return { clip: new THREE.AnimationClip(c.name, duration, tracks), speed: c.speed * hipHeight, duration };
  });
}
