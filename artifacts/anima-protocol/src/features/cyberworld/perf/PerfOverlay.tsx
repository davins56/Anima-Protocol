/**
 * Cyberworld stats overlay (backquote key or `?stats` in the URL) and the
 * once-per-visit `cyberworld_session_ended` analytics event with load time
 * and frame-rate numbers (consent-gated by lib/analytics).
 */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { track } from "@/lib/analytics";
import { budgetLevel, fmtCount, FrameStats, initialStatsOpen, shouldReportSession, STATS_STORAGE_KEY, type FrameSnapshot, type RenderCounters } from "./perfStats";
import type { PerfShared } from "./PerfProbe";

/** The page load (not an in-app navigation) was for the cyberworld itself. */
function openedHere(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return !!nav && new URL(nav.name).pathname.replace(/\/+$/, "").endsWith("/cyberworld");
  } catch {
    return false;
  }
}

const EMPTY_COUNTERS: RenderCounters = { calls: 0, triangles: 0, geometries: 0, textures: 0, programs: 0, heapMb: null };

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STATS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Shared perf state for one visit + the overlay toggle + the session event. */
export function usePerfSession(meta: { tier: () => string; area: () => string }) {
  const mountedAt = useRef(performance.now());
  const shared = useRef<PerfShared>({ stats: new FrameStats(), counters: EMPTY_COUNTERS, firstFrameAt: null, dpr: 1 });
  const [open, setOpen] = useState(() => (typeof window === "undefined" ? false : initialStatsOpen(window.location.search, readStored())));
  const metaRef = useRef(meta);
  metaRef.current = meta;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.code !== "Backquote" || e.repeat || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) return;
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const firstOpen = useRef(true);
  useEffect(() => {
    // Persist only real toggles, not the initial value (which may come from ?stats).
    if (firstOpen.current) {
      firstOpen.current = false;
      return;
    }
    try {
      window.localStorage.setItem(STATS_STORAGE_KEY, open ? "1" : "0");
    } catch {
      /* storage off: toggle still works for this visit */
    }
  }, [open]);

  useEffect(() => {
    let sent = false;
    const report = () => {
      if (sent) return;
      const s = shared.current;
      const sum = s.stats.summary();
      if (!shouldReportSession(sum)) return;
      sent = true;
      track("cyberworld_session_ended", {
        first_frame_ms: s.firstFrameAt == null ? null : Math.round(s.firstFrameAt - mountedAt.current),
        // Only when the document itself was loaded at the world's URL; after in-app navigation it would count time spent elsewhere.
        page_load_ms: s.firstFrameAt == null || !openedHere() ? null : Math.round(s.firstFrameAt),
        avg_fps: sum.avgFps,
        avg_frame_ms: sum.avgMs,
        over_budget_share: sum.overBudget,
        under_30fps_share: sum.overFloor,
        seconds: sum.seconds,
        gl_tier: metaRef.current.tier(),
        dpr: s.dpr,
        draw_calls: s.counters.calls,
        last_area: metaRef.current.area(),
        is_touch: typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches,
      });
    };
    // pagehide covers closing the tab; unmount covers navigating away in the SPA.
    window.addEventListener("pagehide", report);
    return () => {
      window.removeEventListener("pagehide", report);
      report();
    };
  }, []);

  return { shared, open, setOpen };
}

const LEVEL_CLASS = { ok: "text-emerald-300", warn: "text-amber-300", bad: "text-rose-400" } as const;

export function PerfOverlay({ shared, className = "" }: { shared: MutableRefObject<PerfShared>; className?: string }) {
  const [snap, setSnap] = useState<{ f: FrameSnapshot; c: RenderCounters; dpr: number } | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const s = shared.current;
      setSnap({ f: s.stats.snapshot(), c: s.counters, dpr: s.dpr });
    }, 500);
    return () => clearInterval(id);
  }, [shared]);
  if (!snap) return null;
  const { f, c } = snap;
  return (
    <div data-testid="cyberworld-stats" className={`pointer-events-none border border-cyan-300/30 bg-black/75 px-2 py-1 font-mono text-[10px] leading-4 text-cyan-100 ${className}`}>
      <p>
        <span className={LEVEL_CLASS[budgetLevel(f.avgMs)]}>{f.fps} fps</span> · {f.avgMs} ms · p95 <span className={LEVEL_CLASS[budgetLevel(f.p95Ms)]}>{f.p95Ms}</span>
      </p>
      <p>
        {c.calls} draws · {fmtCount(c.triangles)} tris · dpr {snap.dpr}
      </p>
      <p>
        {c.geometries} geo · {c.textures} tex · {c.programs} prog{c.heapMb != null ? ` · ${c.heapMb} MB` : ""}
      </p>
    </div>
  );
}
