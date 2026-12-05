/**
 * Inside the Canvas: feeds every frame's time into the shared FrameStats and,
 * twice a second, copies three's renderer counters into the shared ref the
 * HUD overlay reads. Records the first rendered frame for load time.
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import type { FrameStats, RenderCounters } from "./perfStats";

export type PerfShared = {
  stats: FrameStats;
  counters: RenderCounters;
  /** performance.now() when the first frame starts (scene built, about to draw), or null until then. */
  firstFrameAt: number | null;
  dpr: number;
};

type MemoryPerf = Performance & { memory?: { usedJSHeapSize?: number } };

export function PerfProbe({ shared }: { shared: MutableRefObject<PerfShared> }) {
  const gl = useThree((s) => s.gl);
  const dpr = useThree((s) => s.viewport.dpr);
  const acc = useRef(0);
  const last = useRef<number | null>(null);
  useEffect(() => {
    shared.current.dpr = dpr;
  }, [dpr, shared]);
  // Bloom renders several passes a frame; count them all by resetting the counters ourselves.
  useEffect(() => {
    const prev = gl.info.autoReset;
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = prev;
    };
  }, [gl]);
  // Measure wall-clock between frames (dt from the clock is clamped by R3F on some paths).
  useFrame((_, dt) => {
    const now = performance.now();
    const s = shared.current;
    if (s.firstFrameAt == null) s.firstFrameAt = now;
    if (last.current != null) s.stats.push(now - last.current);
    last.current = now;
    acc.current += dt;
    const info = gl.info;
    // Runs before this frame renders, so the counters hold the whole previous frame.
    if (acc.current < 0.5) {
      info.reset();
      return;
    }
    acc.current = 0;
    const heap = (performance as MemoryPerf).memory?.usedJSHeapSize;
    s.counters = {
      calls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      heapMb: typeof heap === "number" ? Math.round(heap / 1048576) : null,
    };
    info.reset();
  });
  // Pause the frame clock while the tab is hidden so the first frame back isn't a "stall".
  useEffect(() => {
    const onVis = () => {
      last.current = null;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  return null;
}
