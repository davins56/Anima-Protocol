/**
 * Which residents are saying a line right now, so their mouths move with the
 * procedural voice (audio.ts `voice`): same syllable count and timing, so
 * each syllable opens the mouth once. Pure apart from a small module store.
 */
import { syllablesFor, VOICE_STEP, VOICE_SYLLABLE } from "./audio";
import { VOWEL_SHAPES, type MouthWeights } from "@/lib/vessel/human/mouthLife";

const lines = new Map<string, { start: number; syllables: number; seed: number }>();
const VOWELS = ["A", "E", "O", "I", "U"] as const;

/** Record that `id` started saying `text` at `nowMs` (performance.now()). */
export function markTalking(id: string, text: string, nowMs: number): void {
  let seed = 0;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  lines.set(id, { start: nowMs, syllables: syllablesFor(text), seed });
}

/** Mouth shape for `id` at `nowMs`, or null when it is not talking. */
export function residentMouth(id: string, nowMs: number): MouthWeights | null {
  const line = lines.get(id);
  if (!line) return null;
  const t = (nowMs - line.start) / 1000;
  if (t < 0) return null;
  if (t > line.syllables * VOICE_STEP + 0.1) {
    lines.delete(id);
    return null;
  }
  const k = Math.floor(t / VOICE_STEP);
  const into = t - k * VOICE_STEP;
  if (k >= line.syllables || into > VOICE_SYLLABLE) return { open: 0, wide: 0, round: 0 };
  // Quick open, close over the syllable, like the voice's gain envelope.
  const env = into < 0.015 ? into / 0.015 : 1 - (into - 0.015) / (VOICE_SYLLABLE - 0.015);
  const v = VOWEL_SHAPES[VOWELS[(line.seed + k) % VOWELS.length]];
  return { open: v.open * env, wide: v.wide * env, round: v.round * env };
}

/** Test hook. */
export function clearTalking(): void {
  lines.clear();
}

/** True while `id` is saying a line (same window as residentMouth). */
export function isTalking(id: string, nowMs: number): boolean {
  const line = lines.get(id);
  if (!line || nowMs < line.start) return false;
  if (nowMs - line.start > (line.syllables * VOICE_STEP + 0.1) * 1000) {
    lines.delete(id); // Keep the store bounded for residents whose mouth is never read.
    return false;
  }
  return true;
}
