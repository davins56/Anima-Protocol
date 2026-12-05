/** Errand Desk: one companion's past web searches, read-only. */
import { useCallback, useEffect, useRef, useState } from "react";
import { listPastSearches, type PastSearch } from "@/lib/search/searchHistory";

type Status = "idle" | "loading" | "ready" | "error";
type Loaded = { who: string | null; searches: PastSearch[]; status: Status; note: string | null };

const EMPTY: Omit<Loaded, "who"> = { searches: [], status: "idle", note: null };

export function usePastSearches(characterId: string | null, enabled: boolean) {
  // State remembers which companion it belongs to, so the render right after a
  // switch shows nothing instead of the previous companion's searches.
  const [loaded, setLoaded] = useState<Loaded>({ who: null, ...EMPTY });
  const gen = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || !characterId) return;
    const my = ++gen.current;
    setLoaded((l) => ({ who: characterId, searches: l.who === characterId ? l.searches : [], status: "loading", note: null }));
    const res = await listPastSearches(characterId, 20);
    if (my !== gen.current) return;
    if (!res.ok) {
      const note = "message" in res ? res.message : "Couldn't load past searches.";
      setLoaded({ who: characterId, searches: [], status: "error", note });
      return;
    }
    setLoaded({ who: characterId, searches: "searches" in res ? res.searches : [], status: "ready", note: null });
  }, [enabled, characterId]);

  useEffect(() => {
    void refresh();
    return () => {
      // A late answer for another companion, or after the desk closed, is dropped.
      gen.current += 1;
    };
  }, [refresh]);

  const current = enabled && characterId && loaded.who === characterId ? loaded : EMPTY;
  return { searches: current.searches, status: current.status, note: current.note, refresh };
}
