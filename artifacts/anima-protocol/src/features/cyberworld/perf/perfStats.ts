/**
 * Frame-time bookkeeping for the cyberworld stats overlay and the session
 * performance event (pure, unit-tested; no React / three).
 *
 * Budgets come from the flagship-quality roadmap: 60 fps (16.7 ms) on a
 * mid-range laptop, 30 fps (33.3 ms) as the floor on a recent iPad.
 */

export const BUDGET_MS = 1000 / 60;
export const FLOOR_MS = 1000 / 30;
/** Frames kept for the live overlay (about two seconds at 60 fps). */
export const WINDOW = 120;
/** Frame gaps longer than this are tab switches / stalls, not rendering: ignored. */
export const MAX_FRAME_MS = 1000;

export const STATS_STORAGE_KEY = "anima.cyberworld.stats";

export type FrameSnapshot = { fps: number; avgMs: number; p95Ms: number; worstMs: number; frames: number };

export type SessionSummary = {
  frames: number;
  seconds: number;
  avgFps: number;
  avgMs: number;
  /** Share of frames over the 60 fps budget / over the 30 fps floor (0..1). */
  overBudget: number;
  overFloor: number;
};

export class FrameStats {
  private readonly ring: Float32Array;
  private head = 0;
  private filled = 0;
  private total = 0;
  private sumMs = 0;
  private slow = 0;
  private verySlow = 0;

  constructor(readonly size = WINDOW) {
    this.ring = new Float32Array(size);
  }

  push(ms: number): void {
    if (!(ms > 0) || ms > MAX_FRAME_MS) return;
    this.ring[this.head] = ms;
    this.head = (this.head + 1) % this.size;
    this.filled = Math.min(this.size, this.filled + 1);
    this.total += 1;
    this.sumMs += ms;
    if (ms > BUDGET_MS + 0.5) this.slow += 1;
    if (ms > FLOOR_MS + 0.5) this.verySlow += 1;
  }

  /** Live numbers over the recent window. */
  snapshot(): FrameSnapshot {
    const n = this.filled;
    if (n === 0) return { fps: 0, avgMs: 0, p95Ms: 0, worstMs: 0, frames: 0 };
    const xs = Array.from(this.ring.subarray(0, n)).sort((a, b) => a - b);
    const sum = xs.reduce((s, x) => s + x, 0);
    const avgMs = sum / n;
    const p95Ms = xs[Math.min(n - 1, Math.ceil(n * 0.95) - 1)];
    return { fps: round1(1000 / avgMs), avgMs: round1(avgMs), p95Ms: round1(p95Ms), worstMs: round1(xs[n - 1]), frames: n };
  }

  /** Whole-session numbers for analytics. */
  summary(): SessionSummary {
    const n = this.total;
    if (n === 0) return { frames: 0, seconds: 0, avgFps: 0, avgMs: 0, overBudget: 0, overFloor: 0 };
    const avgMs = this.sumMs / n;
    return {
      frames: n,
      seconds: Math.round(this.sumMs / 1000),
      avgFps: round1(1000 / avgMs),
      avgMs: round1(avgMs),
      overBudget: round3(this.slow / n),
      overFloor: round3(this.verySlow / n),
    };
  }
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** "ok" within 60 fps budget, "warn" between 60 and 30 fps, "bad" under 30 fps. */
export function budgetLevel(ms: number): "ok" | "warn" | "bad" {
  if (ms <= BUDGET_MS + 0.5) return "ok";
  if (ms <= FLOOR_MS + 0.5) return "warn";
  return "bad";
}

/** Overlay on with `?stats` in the URL, else the stored toggle (backquote key). */
export function initialStatsOpen(search: string, stored: string | null | undefined): boolean {
  if (/[?&]stats(=1|=true)?(&|$)/.test(search)) return true;
  if (/[?&]stats=(0|false)(&|$)/.test(search)) return false;
  return stored === "1";
}

/** Session event worth sending: enough frames to mean something. */
export function shouldReportSession(s: SessionSummary): boolean {
  return s.frames >= 120;
}

/** Renderer counters the overlay shows (from three's WebGLRenderer.info). */
export type RenderCounters = { calls: number; triangles: number; geometries: number; textures: number; programs: number; heapMb: number | null };

// Thresholds sit where rounding would roll over (999,950 → "1M", not "1000k").
export const fmtCount = (n: number) => (n >= 999_950 ? `${round1(n / 1e6)}M` : n >= 999.5 ? `${round1(n / 1e3)}k` : String(n));
