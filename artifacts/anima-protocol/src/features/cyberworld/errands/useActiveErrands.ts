/**
 * Polls every companion's running errands (one request, all companions) so
 * residents can walk to the Errand Desk while one runs. Off unless the tools
 * UI is on; pauses while the tab is hidden. A network blip keeps the last
 * known errands; a lasting refusal (signed out, tools off or killed) clears them.
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import { toolsUiEnabled } from "@/lib/tools/toolFrames";
import { listToolActions } from "@/lib/tools/toolsApi";
import { activeErrandsFrom, type ActiveErrand } from "./activeErrands";

export const ERRAND_POLL_MS = 15_000;
export const ERRAND_WINDOW = 100;
/** Signed out, forbidden, no route, killed, tools disabled: not worth waiting out. */
const LASTING_REFUSALS: ReadonlySet<number | string> = new Set([401, 403, 404, 423, 501, 503]);

export function useActiveErrands(enabled = toolsUiEnabled()): MutableRefObject<ReadonlyMap<string, ActiveErrand>> {
  const errands = useRef<ReadonlyMap<string, ActiveErrand>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (stopped) return;
      if (document.visibilityState !== "hidden") {
        // The server's widest window; live errands are few, so 100 latest actions covers them in practice.
        const res = await listToolActions(null, ERRAND_WINDOW).catch(() => null);
        if (stopped) return;
        if (res?.ok) errands.current = activeErrandsFrom(res.actions);
        // Keep the last known state on a blip so residents don't wander off mid-errand,
        // but not when the server says tools are off for this person.
        else if (res && LASTING_REFUSALS.has(res.status)) errands.current = new Map();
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
