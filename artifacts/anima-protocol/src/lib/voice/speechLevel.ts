/**
 * Where a talking body reads the companion's voice from, for lip sync.
 *
 * - Streamed local voice already exposes an AnalyserNode on the voice bus.
 * - Plain `<audio>` playback (ElevenLabs and the other TTS hooks) can be
 *   tapped with `tapSpeechAudio(audio)`: the element is routed through one
 *   shared AudioContext with an analyser on the way to the speakers.
 *
 * Tapping is careful: a media element routed into a suspended AudioContext
 * goes silent, so we only tap while the context is running, and never twice.
 * Anything that fails leaves the audio playing as before, just without lip sync.
 */
import { voicePlayback } from "./voiceBus";

let ctx: AudioContext | null = null;
let current: AnalyserNode | null = null;
const tapped = new WeakSet<HTMLMediaElement>();

function context(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
    ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

/**
 * Route `audio` through an analyser so a body can lip-sync to it. Call right
 * before `audio.play()`. Returns a release function (call on end / stop).
 */
export function tapSpeechAudio(audio: HTMLMediaElement): () => void {
  const c = context();
  if (!c || tapped.has(audio)) return () => {};
  if (c.state !== "running") {
    // Try to wake it (works inside a click); tap next time if it stays asleep.
    void c.resume().catch(() => {});
    return () => {};
  }
  try {
    const src = c.createMediaElementSource(audio);
    const analyser = c.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.5;
    src.connect(analyser);
    analyser.connect(c.destination);
    tapped.add(audio);
    current = analyser;
    return () => {
      if (current === analyser) current = null;
    };
  } catch {
    return () => {};
  }
}

/** The analyser of the voice playing now, if any. */
export function speechAnalyser(): AnalyserNode | null {
  return voicePlayback.getAnalyser() ?? current;
}
