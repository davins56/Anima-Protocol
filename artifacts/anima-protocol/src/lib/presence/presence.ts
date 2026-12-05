/**
 * One shared "what is this companion doing right now" signal, after Project
 * AIRI's presence bubble. Any surface can publish a state for a companion
 * (chat: listening / thinking / speaking), and the world adds what it knows
 * itself (a resident saying a line, an errand running or waiting for the
 * person's OK). `resolvePresence` picks the one to show.
 *
 * Use it to SHOW state only. Nothing here starts, confirms or stops anything.
 * Published states expire, so a closed tab or a missed "done" never leaves a
 * companion stuck on "thinking".
 */

export type PresenceState = "idle" | "listening" | "thinking" | "speaking" | "errand" | "waiting";

/** States another surface may publish. Errand states come from the tool log only. */
export type PublishedPresence = Extract<PresenceState, "listening" | "thinking" | "speaking">;

export interface PresenceBadge {
  label: string;
  /** Dot and text colour. */
  color: string;
  /** Whether the dot pulses (skipped with reduced motion). */
  pulse: boolean;
}

export const PRESENCE_BADGES: Record<Exclude<PresenceState, "idle">, PresenceBadge> = {
  waiting: { label: "Needs your OK", color: "#FBBF24", pulse: true },
  speaking: { label: "Talking", color: "#F472B6", pulse: true },
  listening: { label: "Listening", color: "#34D399", pulse: true },
  thinking: { label: "Thinking", color: "#A78BFA", pulse: true },
  errand: { label: "On your errand", color: "#38BDF8", pulse: false },
};

/** Highest first: the person's OK is always shown, then live conversation, then background work. */
const PRIORITY: readonly PresenceState[] = ["waiting", "speaking", "listening", "thinking", "errand", "idle"];

export const DEFAULT_PRESENCE_TTL_MS = 30_000;

const published = new Map<string, { state: PublishedPresence; until: number }>();
const PUBLISHABLE: ReadonlySet<string> = new Set(["listening", "thinking", "speaking"]);

/**
 * Publish (or clear, with null) a companion's state. `ttlMs` bounds how long
 * it stays without a refresh. `nowMs` is Date.now() unless a test passes one.
 */
export function publishPresence(characterId: string, state: PublishedPresence | null, ttlMs = DEFAULT_PRESENCE_TTL_MS, nowMs = Date.now()): void {
  if (!characterId) return;
  if (state === null) {
    published.delete(characterId);
    return;
  }
  // Anything else (e.g. errand states, which only the tool log sets) is ignored and changes nothing.
  if (!PUBLISHABLE.has(state)) return;
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.min(ttlMs, 5 * 60_000) : DEFAULT_PRESENCE_TTL_MS;
  published.set(characterId, { state, until: nowMs + ttl });
}

export function publishedPresence(characterId: string, nowMs = Date.now()): PublishedPresence | null {
  const p = published.get(characterId);
  if (!p) return null;
  if (nowMs >= p.until) {
    published.delete(characterId);
    return null;
  }
  return p.state;
}

export interface PresenceSignals {
  published?: PublishedPresence | null;
  /** Saying a line out loud right now. */
  talking?: boolean;
  /** A live errand; `waiting` when it needs the person's OK. */
  errand?: { waiting: boolean } | null;
}

export function resolvePresence(s: PresenceSignals): PresenceState {
  const on = new Set<PresenceState>();
  if (s.published) on.add(s.published);
  if (s.talking) on.add("speaking");
  if (s.errand) on.add(s.errand.waiting ? "waiting" : "errand");
  return PRIORITY.find((p) => on.has(p)) ?? "idle";
}

/** Test hook. */
export function clearPresence(): void {
  published.clear();
}
