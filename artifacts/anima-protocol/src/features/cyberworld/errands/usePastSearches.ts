/** Errand Desk: one companion's past web searches, read-only. */
import { useCallback, useEffect, useRef, useState } from "react";
import { listPastSearches, type PastSearch } from "@/lib/search/searchHistory";

export function usePastSearches(characterId: string | null, enabled: boolean) {
  const [searches, setSearches] = useState<PastSearch[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [note, setNote] = useState<string | null>(null);
  const gen = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || !characterId) return;
    const my = ++gen.current;
    setStatus("loading");
    const res = await listPastSearches(characterId, 20);
    if (my !== gen.current) return;
    if (!res.ok) {
      setStatus("error");
      setNote("message" in res ? res.message : "Couldn't load past searches.");
      return;
    }
    setSearches("searches" in res ? res.searches : []);
    setNote(null);
    setStatus("ready");
  }, [enabled, characterId]);

  useEffect(() => {
    setSearches([]);
    setStatus("idle");
    setNote(null);
    void refresh();
    return () => {
      // A late answer for another companion, or after the desk closed, is dropped.
      gen.current += 1;
    };
  }, [refresh]);

  return { searches, status, note, refresh };
}
