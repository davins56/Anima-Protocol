/**
 * Talking mouth for the realistic (MakeHuman) vessels. Like the eyes
 * (./faceLife), the shapes are built on the device from the GLB face map,
 * because the bodies have no jaw bone or mouth shape keys:
 *
 * - `mouthDeltas`: `open` (the jaw turns down about a hinge near the ears),
 *   `wide` (corners out, as in "ee") and `round` (corners in, lips forward,
 *   as in "oo");
 * - `MouthDriver`: shape weights from the voice audio (an AnalyserNode's
 *   spectrum: loudness opens the jaw, bright sound widens, dark sound rounds)
 *   with smoothing and a silence gate, or a syllable rhythm when there is no
 *   audio to read. Idea from Project AIRI's wLipSync vowel driver (MIT); our
 *   own, much lighter code.
 *
 * Pure maths on plain arrays, rest space (metres, +y up, +z out of the face).
 */
import type { FaceMap } from "./faceFit";

export type MouthShape = {
  /** Mouth line (where the lips meet), x = 0 at the centre. */
  y: number;
  z: number;
  /** Half the corner-to-corner width. */
  halfWidth: number;
  chinY: number;
  /** Jaw hinge (below the ears). */
  hingeY: number;
  hingeZ: number;
};

const LIP_TOP = 13;
const LIP_BOTTOM = 14;
const CORNERS = [61, 291] as const;
const CHIN = 152;

export function mouthShape(map: FaceMap): MouthShape | null {
  const top = map[LIP_TOP];
  const bottom = map[LIP_BOTTOM];
  const a = map[CORNERS[0]];
  const b = map[CORNERS[1]];
  const chin = map[CHIN];
  if (!top || !bottom || !a || !b || !chin) return null;
  const y = (top[1] + bottom[1]) / 2;
  const halfWidth = Math.abs(b[0] - a[0]) / 2;
  if (!(halfWidth > 0.01) || !(y - chin[1] > 0.02)) return null;
  return {
    y,
    z: (top[2] + bottom[2]) / 2,
    halfWidth,
    chinY: chin[1],
    hingeY: y + 0.03,
    hingeZ: chin[2] - 0.09,
  };
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Jaw turn of the `open` shape, radians. Kept small: the body's lips are
 * sealed (no mouth interior), so a wide-open jaw only stretches the lips.
 * A real mouth needs face shape keys in the body build (scripts/vessel-humans).
 */
export const JAW_MAX = 0.06;

export type MouthDeltas = { open: Float32Array; wide: Float32Array; round: Float32Array };

export function mouthDeltas(positions: ArrayLike<number>, m: MouthShape): MouthDeltas {
  const n = Math.floor(positions.length / 3);
  const open = new Float32Array(n * 3);
  const wide = new Float32Array(n * 3);
  const round = new Float32Array(n * 3);
  const c = Math.cos(JAW_MAX);
  const s = Math.sin(JAW_MAX);
  const w = m.halfWidth;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (z < m.hingeZ || y > m.hingeY + 0.02 || y < m.chinY - 0.05) continue;

    // Jaw: everything under the mouth line in front of the hinge, fading
    // toward the jaw's sides, the back and the neck under the chin.
    const below = 1 - smooth(m.y - 0.004, m.y + 0.0005, y);
    const sides = 1 - smooth(1.6 * w, 3.2 * w, Math.abs(x));
    const front = smooth(m.hingeZ, m.hingeZ + 0.04, z);
    const neck = smooth(m.chinY - 0.035, m.chinY - 0.004, y);
    const kj = below * sides * front * neck;
    if (kj > 0) {
      const ry = y - m.hingeY;
      const rz = z - m.hingeZ;
      open[i * 3 + 1] = kj * (ry * c - rz * s - ry);
      open[i * 3 + 2] = kj * (ry * s + rz * c - rz);
    }

    // Lips: only near the mouth, in front.
    if (z < m.z - 0.02) continue;
    const dy = Math.abs(y - m.y);
    const lips = (1 - smooth(0.006, 0.016, dy)) * (1 - smooth(1.05 * w, 1.6 * w, Math.abs(x)));
    if (lips <= 0) continue;
    // Corners carry the sideways move; the middle of the lips barely moves sideways.
    const side = Math.sign(x) * smooth(0.2 * w, 1.0 * w, Math.abs(x));
    wide[i * 3] = lips * side * 0.18 * w;
    wide[i * 3 + 2] = -lips * Math.abs(side) * 0.08 * w;
    round[i * 3] = -lips * side * 0.3 * w;
    round[i * 3 + 2] = lips * (1 - 0.5 * Math.abs(side)) * 0.14 * w;
  }
  return { open, wide, round };
}

export type MouthWeights = { open: number; wide: number; round: number };

export const MOUTH_REST: MouthWeights = { open: 0, wide: 0, round: 0 };

/** Vowel → mouth weights (open, wide, round). */
export const VOWEL_SHAPES: Record<"A" | "E" | "I" | "O" | "U", MouthWeights> = {
  A: { open: 1, wide: 0.2, round: 0 },
  E: { open: 0.45, wide: 0.8, round: 0 },
  I: { open: 0.3, wide: 1, round: 0 },
  O: { open: 0.65, wide: 0, round: 0.8 },
  U: { open: 0.3, wide: 0, round: 1 },
};

/**
 * One frame of mouth weights from a byte spectrum (AnalyserNode
 * getByteFrequencyData). `binHz` = sampleRate / fftSize.
 */
export function mouthFromSpectrum(bins: ArrayLike<number>, binHz: number): MouthWeights {
  let low = 0;
  let high = 0;
  let total = 0;
  let count = 0;
  for (let i = 0; i < bins.length; i++) {
    const f = i * binHz;
    if (f < 120 || f > 5000) continue;
    const v = bins[i] / 255;
    total += v * v;
    count++;
    if (f < 900) low += v;
    else if (f > 1600) high += v;
  }
  if (!count) return MOUTH_REST;
  const level = Math.sqrt(total / count);
  // Silence gate: room noise and reverb tails keep the mouth shut.
  if (level < 0.12) return MOUTH_REST;
  const open = Math.min(1, (level - 0.12) * 2.6);
  const bright = high / Math.max(1e-6, low + high); // 0 dark … 1 bright
  return {
    open,
    wide: Math.min(1, Math.max(0, (bright - 0.35) * 3)) * open,
    round: Math.min(1, Math.max(0, (0.25 - bright) * 4)) * open,
  };
}

const SYLLABLE = ["A", "E", "O", "A", "I", "U"] as const;

/** A talking rhythm for when there is no audio to read (e.g. browser speech). */
export function mouthFromRhythm(tSeconds: number, seed = 0): MouthWeights {
  const step = 0.12;
  const k = Math.floor(tSeconds / step + seed);
  const vowel = VOWEL_SHAPES[SYLLABLE[((k % SYLLABLE.length) + SYLLABLE.length) % SYLLABLE.length]];
  // Each syllable opens and closes once; every fourth one is a short pause.
  const phase = (tSeconds / step + seed) % 1;
  const env = k % 4 === 3 ? 0.15 : Math.sin(Math.PI * phase);
  return { open: vowel.open * env * 0.8, wide: vowel.wide * env, round: vowel.round * env };
}

/** Eases weights toward a target: fast to open, a little slower to close. */
export class MouthDriver {
  private w: MouthWeights = { ...MOUTH_REST };

  update(target: MouthWeights, dt: number): MouthWeights {
    const out = this.w;
    for (const key of ["open", "wide", "round"] as const) {
      const rate = target[key] > out[key] ? 30 : 16;
      out[key] += (target[key] - out[key]) * (1 - Math.exp(-rate * Math.max(0, dt)));
    }
    return out;
  }

  get weights(): MouthWeights {
    return this.w;
  }
}
