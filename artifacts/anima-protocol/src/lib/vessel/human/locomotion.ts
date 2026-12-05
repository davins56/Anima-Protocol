/**
 * Game-style locomotion maths for the realistic vessel bodies (pure, no three).
 *
 * - speed → idle / walk / run blend weights (smooth crossfades);
 * - one shared gait phase for walk + run, advanced by distance travelled over
 *   the blended stride length, so feet stay planted at any speed (no sliding)
 *   and the two cycles stay in step while they blend;
 * - controller helpers: acceleration-limited velocity, smooth turning.
 *
 * Speeds are in whatever units the caller moves the body in; clip speeds must
 * be in the same units (see animRetarget: clip speed × hip height × scale).
 */

export type Gait = {
  /** Natural ground speed of the walk clip (units/s). */
  walkSpeed: number;
  /** Walk cycle length (s, one full left-right cycle). */
  walkDuration: number;
  /** Natural ground speed of the run clip (units/s). */
  runSpeed: number;
  runDuration: number;
};

export type GaitWeights = { idle: number; walk: number; run: number };

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Below this fraction of walk speed the body stands. */
export const IDLE_BELOW = 0.06;
/** Fully walking from this fraction of walk speed. */
export const WALK_FROM = 0.55;

/** Idle → walk → run weights for a ground speed (always sum to 1). */
export function gaitWeights(speed: number, gait: Gait): GaitWeights {
  const s = Math.max(0, Number.isFinite(speed) ? speed : 0);
  const moving = smoothstep(gait.walkSpeed * IDLE_BELOW, gait.walkSpeed * WALK_FROM, s);
  // Walk ↔ run crossfade between a brisk walk and an easy jog.
  const running = smoothstep(gait.walkSpeed * 1.35, gait.runSpeed * 0.9, s);
  return { idle: 1 - moving, walk: moving * (1 - running), run: moving * running };
}

/** Distance covered in one walk/run cycle, blended by the run share. */
export function blendedStride(weights: GaitWeights, gait: Gait): number {
  const moving = weights.walk + weights.run;
  const runShare = moving > 1e-6 ? weights.run / moving : 0;
  const walkStride = gait.walkSpeed * gait.walkDuration;
  const runStride = gait.runSpeed * gait.runDuration;
  return walkStride + (runStride - walkStride) * runShare;
}

/** Slowest cadence while easing in/out of a walk, as a fraction of natural. */
export const MIN_CADENCE = 0.55;

/**
 * Advance the shared gait phase (0..1) for one frame. Cadence = speed / stride,
 * so a pure walk or run plays at exactly speed / naturalSpeed (no foot slide).
 * While blending in from idle it never drops below MIN_CADENCE of natural so
 * the legs don't moonwalk in slow motion.
 */
export function advancePhase(phase: number, dt: number, speed: number, weights: GaitWeights, gait: Gait): number {
  const stride = blendedStride(weights, gait);
  if (!(stride > 0) || !(dt > 0)) return phase;
  const moving = weights.walk + weights.run;
  if (moving < 1e-4) return phase;
  const natural = gait.walkDuration + (gait.runDuration - gait.walkDuration) * (moving > 0 ? weights.run / moving : 0);
  const rate = Math.max(Math.max(0, speed) / stride, MIN_CADENCE / natural);
  const next = phase + rate * dt;
  return next - Math.floor(next);
}

/** Playback rate a clip needs to match a ground speed (clamped to look natural). */
export function timeScaleFor(speed: number, naturalSpeed: number, min = 0.5, max = 2): number {
  if (!(naturalSpeed > 0)) return 1;
  const k = Math.max(0, speed) / naturalSpeed;
  return Math.min(max, Math.max(min, k));
}

/** Frame-rate independent exponential approach (k = per-second rate). */
export function damp(current: number, target: number, k: number, dt: number): number {
  return target + (current - target) * Math.exp(-k * Math.max(0, dt));
}

/** Smallest signed difference b − a between two angles (radians). */
export function angleDelta(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

/** Turn `current` toward `target` at most `rate` rad/s, easing near the end. */
export function turnToward(current: number, target: number, rate: number, dt: number): number {
  const d = angleDelta(current, target);
  const eased = d * (1 - Math.exp(-10 * Math.max(0, dt)));
  const cap = rate * Math.max(0, dt);
  const step = Math.abs(eased) > cap ? Math.sign(d) * cap : eased;
  return current + step;
}

export type Vec2 = { x: number; z: number };

/**
 * Acceleration-limited velocity: move `v` toward `desired`, gaining speed at
 * `accel` and shedding it at `decel` (units/s²), so starts and stops ease.
 */
export function approachVelocity(v: Vec2, desired: Vec2, accel: number, decel: number, dt: number): Vec2 {
  const dx = desired.x - v.x;
  const dz = desired.z - v.z;
  const gap = Math.hypot(dx, dz);
  if (gap < 1e-6) return { x: desired.x, z: desired.z };
  const speeding = Math.hypot(desired.x, desired.z) >= Math.hypot(v.x, v.z);
  const max = (speeding ? accel : decel) * Math.max(0, dt);
  if (gap <= max) return { x: desired.x, z: desired.z };
  return { x: v.x + (dx / gap) * max, z: v.z + (dz / gap) * max };
}

/**
 * Desired velocity from a stick / key vector (x right, z forward, any length)
 * already turned into world axes: magnitude ≤ 1 scales between 0 and the walk
 * speed (or the run speed when `run`).
 */
export function desiredVelocity(input: Vec2, run: boolean, walkSpeed: number, runSpeed: number): Vec2 {
  const mag = Math.hypot(input.x, input.z);
  if (mag < 0.05) return { x: 0, z: 0 };
  const top = run ? runSpeed : walkSpeed;
  const k = (Math.min(1, mag) * top) / mag;
  return { x: input.x * k, z: input.z * k };
}
