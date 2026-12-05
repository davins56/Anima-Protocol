/**
 * Errand Desk: one companion's action log. Loads the latest frame per action
 * from GET /tools/actions, folds them into the same state the chat uses
 * (useToolActions), and keeps live actions streaming. Decisions (confirm, no,
 * stop) go through useToolActions, so the desk never starts anything.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { TERMINAL_EVENTS, parseToolFrame } from "@/lib/tools/toolFrames";
import { listToolActions } from "@/lib/tools/toolsApi";
import { useToolActions } from "@/lib/tools/useToolActions";

export type ErrandLogStatus = "idle" | "loading" | "ready" | "error";

export function useErrandLog(characterId: string | null, enabled: boolean) {
  const tools = useToolActions(enabled && characterId ? `errand-desk:${characterId}` : null);
  const { onFrame, adoptDone } = tools;
  const [status, setStatus] = useState<ErrandLogStatus>("idle");
  const [note, setNote] = useState<string | null>(null);
  const [listServer, setListServer] = useState({ killed: false, disabled: false });
  /** Action ids newest first, as the server listed them. */
  const [order, setOrder] = useState<string[]>([]);
  const gen = useRef(0);
  const pendingAdopt = useRef<string[]>([]);
  // Bumped by each successful refresh so adoption runs even if no frame changed.
  const [adoptTick, setAdoptTick] = useState(0);

  const refresh = useCallback(async () => {
    if (!enabled || !characterId) return;
    const my = ++gen.current;
    setStatus("loading");
    const res = await listToolActions(characterId, 20);
    if (my !== gen.current) return;
    if (!res.ok) {
      setStatus("error");
      setNote((res as { message?: string }).message ?? "Couldn't load the log.");
      const r = res as { killed?: boolean; disabled?: boolean };
      setListServer({ killed: r.killed === true, disabled: r.disabled === true });
      return;
    }
    const ids: string[] = [];
    // Oldest first so a later frame of the same action wins in applyToolFrame.
    for (const raw of [...res.actions].reverse()) {
      const f = parseToolFrame(raw);
      if (!f) continue;
      onFrame(raw);
      ids.unshift(f.action_id);
    }
    setOrder(ids);
    setNote(null);
    setListServer({ killed: false, disabled: false });
    setStatus("ready");
    // Keep following anything still running or waiting, so the log is live.
    // Adopted after the frames above are in state (see the effect below).
    pendingAdopt.current = res.actions
      .map((raw) => parseToolFrame(raw))
      .filter((f): f is NonNullable<typeof f> => !!f && !TERMINAL_EVENTS.has(f.event))
      .map((f) => f.action_id);
    setAdoptTick((n) => n + 1);
  }, [enabled, characterId, onFrame]);

  useEffect(() => {
    if (!pendingAdopt.current.length) return;
    const ids = pendingAdopt.current;
    pendingAdopt.current = [];
    adoptDone(ids);
  }, [tools.actions, adoptTick, adoptDone]);

  useEffect(() => {
    setOrder([]);
    setStatus("idle");
    setNote(null);
    setListServer({ killed: false, disabled: false });
    void refresh();
    return () => {
      // Closing the desk or switching companion drops any late list response,
      // so it can't refill the log or start following after the desk is off.
      gen.current += 1;
      pendingAdopt.current = [];
    };
  }, [refresh]);

  const server = {
    killed: tools.server.killed || listServer.killed,
    disabled: tools.server.disabled || listServer.disabled,
  };
  return { ...tools, server, status, note, order, refresh };
}
