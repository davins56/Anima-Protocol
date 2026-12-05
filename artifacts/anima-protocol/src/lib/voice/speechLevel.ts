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

function connect(c: AudioContext, audio: HTMLMediaElement): (() => void) | null {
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
      // Each utterance uses a fresh element, so free its nodes once it is done.
      try {
        src.disconnect();
        analyser.disconnect();
      } catch {
        // Already disconnected.
      }
    };
  } catch {
    return null;
  }
}

/**
 * Route `audio` through an analyser so a body can lip-sync to it. Call right
 * before `audio.play()`. Returns a release function: call it when playback
 * ends, fails or is stopped. Safe to call more than once.
 */
export function tapSpeechAudio(audio: HTMLMediaElement): () => void {
  const c = context();
  if (!c || tapped.has(audio)) return () => {};
  let released = false;
  let undo: (() => void) | null = null;
  const release = () => {
    if (released) return;
    released = true;
    undo?.();
  };
  if (c.state === "running") {
    undo = connect(c, audio);
    return release;
  }
  // Asleep: try to wake it (works inside a click). If it wakes while this line
  // is still playing, tap then; routing mid-play keeps the sound going.
  void c
    .resume()
    .then(() => {
      if (!released && c.state === "running" && !audio.ended && !tapped.has(audio)) undo = connect(c, audio);
    })
    .catch(() => {});
  return release;
}

/** The analyser of the voice playing now, if any. */
export function speechAnalyser(): AnalyserNode | null {
  return voicePlayback.getAnalyser() ?? current;
}
