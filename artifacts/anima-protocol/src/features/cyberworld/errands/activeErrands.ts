/**
 * Which companions are running an errand right now, from the latest-frame
 * list of GET /tools/actions (all companions). Pure: the world only shows
 * this; it never starts, confirms or stops anything.
 */
import { parseToolFrame, TERMINAL_EVENTS } from "@/lib/tools/toolFrames";

export type ActiveErrand = {
  actionId: string;
  tool: string;
  summary: string;
  /** Waiting for the person's confirmation (nothing runs until they say yes). */
  waiting: boolean;
};

/** Newest-first frames → one live errand per companion (the newest one). */
export function activeErrandsFrom(raw: readonly unknown[]): Map<string, ActiveErrand> {
  const out = new Map<string, ActiveErrand>();
  for (const item of raw) {
    const f = parseToolFrame(item);
    if (!f || TERMINAL_EVENTS.has(f.event)) continue;
    const characterId = item && typeof item === "object" ? (item as Record<string, unknown>).character_id : null;
    if (typeof characterId !== "string" || !characterId || out.has(characterId)) continue;
    out.set(characterId, { actionId: f.action_id, tool: f.tool, summary: f.summary, waiting: f.event === "confirmation_required" });
  }
  return out;
}

/** Short in-world thought for a resident on an errand. */
export function errandThought(e: Pick<ActiveErrand, "summary" | "waiting">): string {
  const what = e.summary.length > 40 ? `${e.summary.slice(0, 39)}…` : e.summary;
  return e.waiting ? `⏸ Needs your OK: ${what}` : `⌨ On your errand: ${what}`;
}
