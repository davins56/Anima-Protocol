/**
 * Which companions are running an errand right now, from the latest-frame
 * list of GET /tools/actions (all companions). Pure: the world only shows
 * this; it never starts, confirms or stops anything.
 */
import { isWaitingForUser, parseToolFrame, TERMINAL_EVENTS, type ToolAction } from "@/lib/tools/toolFrames";

export type ActiveErrand = {
  actionId: string;
  tool: string;
  summary: string;
  /** Waiting for the person's confirmation (nothing runs until they say yes). */
  waiting: boolean;
};

/**
 * Newest-first frames → one live errand per companion. One waiting for the
 * person's OK wins over a running one (as on the Errand Desk); otherwise the
 * newest wins.
 */
export function activeErrandsFrom(raw: readonly unknown[], now = Date.now()): Map<string, ActiveErrand> {
  const out = new Map<string, ActiveErrand>();
  for (const item of raw) {
    const f = parseToolFrame(item);
    if (!f || TERMINAL_EVENTS.has(f.event)) continue;
    const characterId = item && typeof item === "object" ? (item as Record<string, unknown>).character_id : null;
    if (typeof characterId !== "string" || !characterId) continue;
    // A confirmation past its expiry is over (the Talk panel shows "Expired"), not an errand in progress.
    const waiting = f.event === "confirmation_required";
    if (waiting && !isWaitingForUser(f as ToolAction, now)) continue;
    const seen = out.get(characterId);
    if (seen && (seen.waiting || !waiting)) continue;
    out.set(characterId, { actionId: f.action_id, tool: f.tool, summary: f.summary, waiting });
  }
  return out;
}

/** Short in-world thought for a resident on an errand. */
export function errandThought(e: Pick<ActiveErrand, "summary" | "waiting">): string {
  const chars = Array.from(e.summary); // code points, so an emoji is never split
  const what = chars.length > 40 ? `${chars.slice(0, 39).join("")}…` : e.summary;
  return e.waiting ? `⏸ Needs your OK: ${what}` : `⌨ On your errand: ${what}`;
}
