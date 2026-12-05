/**
 * Living face for the realistic (MakeHuman) vessels: blinks, eyes that look
 * at you, and small eye darts (saccades). Idea from Project AIRI's VRM driver
 * (MIT); this is our own code for our bodies.
 *
 * The body GLBs have no face bones or shape keys, so the shapes are built on
 * the device from the face map the GLB already carries (MediaPipe landmark
 * positions, see faceFit):
 *
 * - `blinkDeltas`: the upper lid skin (and lashes) slides down over the eye;
 * - `eyeTurnDeltas`: each eyeball turns about its own centre (yaw / pitch);
 * - `EyeLife`: when to blink and where the eyes dart, from a seeded random;
 * - `gazeAngles`: yaw / pitch toward a point, clamped to what eyes can do.
 *
 * Pure maths on plain arrays (positions in the body's rest space, metres,
 * +y up, +z out of the face), so it is unit-tested without WebGL.
 */
import { EYE_OPENINGS, type FaceMap } from "./faceFit";

export type V3 = [number, number, number];

/** One eye's opening in rest space. */
export type EyeShape = {
  /** Centre of the opening (x between the corners, y between the lids). */
  cx: number;
  /** Half the corner-to-corner width. */
  halfWidth: number;
  /** Height of the corners (where the lids meet). */
  cornerY: number;
  /** Top of the opening (upper lid edge, middle). */
  upperY: number;
  /** Bottom of the opening (lower lid edge, middle). */
  lowerY: number;
  /** Depth of the lid edge: shapes only move skin in front of this. */
  frontZ: number;
};

/** The two eye openings from the face map, or null when the map lacks them. */
export function eyeShapes(map: FaceMap): [EyeShape, EyeShape] | null {
  const out: EyeShape[] = [];
  for (const ids of EYE_OPENINGS) {
    const pts = ids.map((i) => map[i]).filter((p): p is V3 => !!p);
    if (pts.length < ids.length - 3) return null;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const corners = pts.filter((p) => p[0] === left || p[0] === right);
    // Depth: the median, since single landmarks can sit off the surface.
    const zs = pts.map((p) => p[2]).sort((a, b) => a - b);
    const shape: EyeShape = {
      cx: (left + right) / 2,
      halfWidth: (right - left) / 2,
      cornerY: corners.reduce((s, p) => s + p[1], 0) / corners.length,
      upperY: Math.max(...ys),
      lowerY: Math.min(...ys),
      frontZ: zs[Math.floor(zs.length / 2)],
    };
    if (!(shape.halfWidth > 0.004) || !(shape.upperY - shape.lowerY > 0.002)) return null;
    out.push(shape);
  }
  return [out[0], out[1]];
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * How far each vertex moves (rest space) to close both eyes. The upper lid
 * edge drops to just below the corner line; skin above it follows less and
 * less up to the crease. Vertices that do not move get 0.
 */
export function blinkDeltas(positions: ArrayLike<number>, eyes: readonly EyeShape[]): Float32Array {
  const n = Math.floor(positions.length / 3);
  const out = new Float32Array(n * 3);
  for (const e of eyes) {
    const open = e.upperY - e.lowerY;
    const closedY = e.lowerY + 0.05 * open;
    for (let i = 0; i < n; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      const u = (x - e.cx) / e.halfWidth;
      if (Math.abs(u) >= 1.15 || z < e.frontZ - 0.6 * e.halfWidth) continue;
      const arch = Math.sqrt(Math.max(0, 1 - u * u));
      const edge = e.cornerY + (e.upperY - e.cornerY) * arch; // open upper lid edge here
      const closed = e.cornerY + (closedY - e.cornerY) * arch; // where it ends up
      const drop = edge - closed;
      if (drop <= 0) continue;
      // Above the edge: full at the margin, none at the crease. The lid margin
      // that curls in just below the edge moves fully too; the lower lid not at all.
      const h = y - edge;
      const w = h >= 0 ? 1 - smooth(0.15 * open, 1.4 * open, h) : 1 - smooth(0.3 * open, 0.55 * open, -h);
      if (w <= 0) continue;
      const side = 1 - smooth(0.85, 1.15, Math.abs(u));
      const k = w * side;
      out[i * 3 + 1] -= drop * k;
      // Slide over the eyeball, not through it.
      out[i * 3 + 2] += 0.12 * open * k;
    }
  }
  return out;
}

/** Largest eye turn the shapes hold, radians (influence ±1). */
export const EYE_MAX_YAW = 0.5;
export const EYE_MAX_PITCH = 0.32;

/**
 * Eyeball turn shapes: `yaw` turns both eyes toward +x by EYE_MAX_YAW, `pitch`
 * turns them up by EYE_MAX_PITCH, each about its own centre. `side[i]` says
 * which pivot vertex i belongs to.
 */
export function eyeTurnDeltas(
  positions: ArrayLike<number>,
  side: ArrayLike<number>,
  pivots: readonly V3[],
): { yaw: Float32Array; pitch: Float32Array } {
  const n = Math.floor(positions.length / 3);
  const yaw = new Float32Array(n * 3);
  const pitch = new Float32Array(n * 3);
  const cy = Math.cos(EYE_MAX_YAW);
  const sy = Math.sin(EYE_MAX_YAW);
  const cp = Math.cos(EYE_MAX_PITCH);
  const sp = Math.sin(EYE_MAX_PITCH);
  for (let i = 0; i < n; i++) {
    const p = pivots[side[i]];
    if (!p) continue;
    const x = positions[i * 3] - p[0];
    const y = positions[i * 3 + 1] - p[1];
    const z = positions[i * 3 + 2] - p[2];
    // About +y: the front (+z) swings toward +x.
    yaw[i * 3] = x * cy + z * sy - x;
    yaw[i * 3 + 2] = -x * sy + z * cy - z;
    // About -x: the front swings up.
    pitch[i * 3 + 1] = y * cp + z * sp - y;
    pitch[i * 3 + 2] = -y * sp + z * cp - z;
  }
  return { yaw, pitch };
}

/**
 * Yaw / pitch (radians) from an eye at `from` to `to` in rest space, or null
 * when the point is behind, beside or too far for eye contact.
 */
export function gazeAngles(from: V3, to: V3, maxDistance = 6): { yaw: number; pitch: number } | null {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const flat = Math.hypot(dx, dz);
  if (!(dz > 0) || Math.hypot(flat, dy) > maxDistance) return null;
  const yaw = Math.atan2(dx, dz);
  if (Math.abs(yaw) > 1.1) return null;
  return { yaw, pitch: Math.atan2(dy, flat) };
}

/** Share of the turn shapes actually used. */
export const EYE_REACH = 0.65;

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

/** Shape influences (-1..1) that turn the eyes by `yaw` / `pitch` radians. */
export function eyeInfluences(yaw: number, pitch: number): { yaw: number; pitch: number } {
  // Past ~0.65 of the shape the back of the eyeball shows at the corners.
  const lim = (v: number) => Math.max(-EYE_REACH, Math.min(EYE_REACH, v));
  return { yaw: lim(clamp1(yaw / EYE_MAX_YAW)), pitch: lim(clamp1(pitch / EYE_MAX_PITCH)) };
}

/** Blink timing: close fast, open a little slower (seconds). */
const CLOSE = 0.07;
const HOLD = 0.03;
const OPEN = 0.11;
export const BLINK_SECONDS = CLOSE + HOLD + OPEN;

/** How closed the lids are `t` seconds into a blink (0 open … 1 shut). */
export function blinkCurve(t: number): number {
  if (t <= 0 || t >= BLINK_SECONDS) return 0;
  if (t < CLOSE) return smooth(0, CLOSE, t);
  if (t < CLOSE + HOLD) return 1;
  return 1 - smooth(CLOSE + HOLD, BLINK_SECONDS, t);
}

/** Small seeded random (mulberry32) so every resident blinks on its own beat. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type EyeFrame = {
  /** 0 open … 1 shut. */
  blink: number;
  /** Dart offset added to the gaze, radians. */
  dartYaw: number;
  dartPitch: number;
};

/**
 * When to blink and where the eyes dart. Blinks every 2–6 s (sometimes a
 * double blink); darts every 0.4–2.6 s, a few degrees, often back to centre.
 * `still` (reduced motion) keeps the blinks and drops the darts.
 */
export class EyeLife {
  private t = 0;
  private nextBlink: number;
  private blinkStart = -1;
  private queued = false;
  private nextDart: number;
  private dart = { yaw: 0, pitch: 0 };

  constructor(
    private readonly rand: () => number = Math.random,
    /** Reduced motion: blinks only, no darts. Can change at any time. */
    public still = false,
  ) {
    this.nextBlink = 0.5 + rand() * 4;
    this.nextDart = 0.4 + rand() * 2;
  }

  /** Start a blink now (e.g. on a big gaze shift), unless one is running. */
  blinkNow(): void {
    if (this.blinkStart < 0) this.blinkStart = this.t;
  }

  update(dt: number): EyeFrame {
    this.t += Math.max(0, Math.min(dt, 0.25));
    const r = this.rand;
    if (this.blinkStart < 0 && this.t >= this.nextBlink) this.blinkStart = this.t;
    let blink = 0;
    if (this.blinkStart >= 0) {
      const into = this.t - this.blinkStart;
      blink = blinkCurve(into);
      if (into >= BLINK_SECONDS) {
        this.blinkStart = -1;
        if (!this.queued && r() < 0.15) {
          this.queued = true;
          this.nextBlink = this.t + 0.08;
        } else {
          this.queued = false;
          this.nextBlink = this.t + 2 + r() * 4;
        }
      }
    }
    if (this.still) this.dart = { yaw: 0, pitch: 0 };
    else if (this.t >= this.nextDart) {
      this.nextDart = this.t + 0.4 + r() * 2.2;
      if (r() < 0.3) this.dart = { yaw: 0, pitch: 0 };
      else this.dart = { yaw: (r() * 2 - 1) * 0.09, pitch: (r() * 2 - 1) * 0.05 };
    }
    return { blink, dartYaw: this.dart.yaw, dartPitch: this.dart.pitch };
  }
}
