/**
 * Polls every companion's running errands (one request, all companions) so
 * residents can walk to the Errand Desk while one runs. Off unless the tools
 * UI is on; pauses while the tab is hidden; silent on errors (the world just
 * shows no errands).
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import { toolsUiEnabled } from "@/lib/tools/toolFrames";
import { listToolActions } from "@/lib/tools/toolsApi";
import { activeErrandsFrom, type ActiveErrand } from "./activeErrands";

export const ERRAND_POLL_MS = 15_000;

export function useActiveErrands(enabled = toolsUiEnabled()): MutableRefObject<ReadonlyMap<string, ActiveErrand>> {
  const errands = useRef<ReadonlyMap<string, ActiveErrand>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (stopped) return;
      if (document.visibilityState !== "hidden") {
        const res = await listToolActions(null, 50).catch(() => null);
        if (stopped) return;
        // Keep the last known state on an error so residents don't wander off mid-errand.
        if (res?.ok) errands.current = activeErrandsFrom(res.actions);
      }
      timer = setTimeout(poll, ERRAND_POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
  return errands;
}
